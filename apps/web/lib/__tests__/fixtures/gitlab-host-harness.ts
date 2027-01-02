import { mock, spyOn } from "bun:test";
import assert from "node:assert/strict";
import * as dns from "node:dns/promises";
import * as https from "node:https";
import type { RequestOptions } from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

// Nothing leaves the process: DNS, node:https and fetch are all replaced.
mock.module("server-only", () => ({}));
process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
delete process.env.MERGWELL_SELF_HOSTED;
delete process.env.OCTOPUS_SELF_HOSTED;
delete process.env.GITLAB_ALLOWED_PRIVATE_ORIGINS;
process.env.GITLAB_REDIRECT_URI = "https://mergwell.example.test/api/gitlab/callback";

let integration = { id: "integration", gitlabHost: "https://gitlab.example.com", accessToken: "fixture-token", refreshToken: "fixture-refresh", tokenExpiresAt: new Date(Date.now() + 3_600_000), oauthClientId: null, oauthClientSecretEnc: null };
mock.module("@octopus/db", () => ({ prisma: {
  gitlabIntegration: { findUnique: async () => integration },
  organizationMember: { findFirst: async () => ({ role: "owner", organizationId: "org" }) },
} }));
mock.module("@/lib/crypto", () => ({ encryptJson: JSON.stringify, decryptJson: JSON.parse, encryptString: (v: string) => v, decryptString: (v: string) => v, decryptStringMaybeLegacy: (v: string) => v }));
mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: "org" }), set() {}, delete() {} }) }));
class Redirect extends Error {}
mock.module("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
mock.module("next/cache", () => ({ revalidatePath() {} }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user" } }) } } }));
mock.module("@/lib/repo-sync", () => ({ syncOrgRepos: async () => ({ synced: 0 }), syncForgejoRepos: async () => ({ synced: 0 }) }));
mock.module("@/lib/forgejo", () => ({ validateForgejoConnection() {} }));

const answers = new Map<string, string[]>([["gitlab.example.com", ["8.8.8.8"]], ["localhost", ["127.0.0.1"]]]);
const lookups: string[] = [];
spyOn(dns, "lookup").mockImplementation((async (hostname: string) => {
  lookups.push(hostname);
  return (answers.get(hostname) ?? ["8.8.4.4"]).map(address => ({ address, family: address.includes(":") ? 6 : 4 }));
}) as typeof dns.lookup);

type Reply = { status?: number; headers?: Record<string, string>; body?: unknown };
let replies: Reply[] = [];
const requests: { url: URL; options: RequestOptions; pinned?: unknown }[] = [];
spyOn(https, "request").mockImplementation(((url: URL, options: RequestOptions, callback: (res: Readable) => void) => {
  const recorded: typeof requests[number] = { url, options };
  requests.push(recorded);
  options.lookup!(url.hostname, {}, (_error, address) => { recorded.pinned = address; });
  const req = Object.assign(new EventEmitter(), { end() {
    queueMicrotask(() => {
      const reply = replies.shift() ?? { body: {} };
      const body = reply.body === undefined ? "" : JSON.stringify(reply.body);
      callback(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: reply.status ?? 200, headers: reply.headers ?? {} }));
    });
  } });
  return req;
}) as unknown as typeof https.request);
const fetched: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
  fetched.push(String(input));
  return Response.json({ iid: 1, sha: "a" });
}) as typeof fetch;

const reset = () => { requests.length = 0; fetched.length = 0; lookups.length = 0; replies = []; };
const gitlab = await import("@/lib/gitlab");

const checks: Record<string, () => Promise<void>> = {
  // rf69 / m7qr: the host is checked when it is saved.
  async save() {
    const { startGitlabOAuth } = await import("../../../app/(app)/settings/integrations/actions");
    const start = async (host: string) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ namespace: "group", host, clientId: "fixture-id", clientSecret: "fixture-secret" })) form.set(key, value);
      try { await startGitlabOAuth(form); } catch (error) { if (error instanceof Redirect) return new URL(error.message, "https://mergwell.example.test"); throw error; }
      throw new Error("expected a redirect");
    };
    for (const host of ["http://gitlab.example.com", "https://127.0.0.1", "https://169.254.169.254", "https://[::1]", "https://10.0.0.5", "https://100.100.100.200", "localhost:8080"]) {
      const target = await start(host);
      assert.equal(target.searchParams.get("error"), "invalid_gitlab_host", host);
    }
    const accepted = await start("gitlab.example.com/");
    assert.equal(`${accepted.origin}${accepted.pathname}`, "https://gitlab.example.com/oauth/authorize");
    process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "true";
    process.env.GITLAB_ALLOWED_PRIVATE_ORIGINS = "https://10.0.0.5";
    assert.equal((await start("https://10.0.0.5")).origin, "https://10.0.0.5");
    assert.equal((await start("https://127.0.0.1")).searchParams.get("error"), "invalid_gitlab_host");
    process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
    delete process.env.GITLAB_ALLOWED_PRIVATE_ORIGINS;
  },
  // rf69 / m7qr / q74f / xxxm: the stored host is checked on every request, DNS included.
  async use() {
    for (const [host, resolved] of [["https://internal.example", ["8.8.8.8", "127.0.0.1"]], ["https://metadata.example", ["169.254.169.254"]], ["https://private.example", ["10.1.2.3"]], ["http://gitlab.example.com", ["8.8.8.8"]], ["https://127.0.0.1", []]] as const) {
      reset();
      answers.set(new URL(host).hostname, [...resolved]);
      integration = { ...integration, gitlabHost: host };
      await assert.rejects(gitlab.getPullRequestDetails("org", "group/project", 1), /GitLab must be reached over public HTTPS/, host);
      assert.equal(requests.length + fetched.length, 0, `${host} must not be contacted`);
    }
    reset();
    integration = { ...integration, gitlabHost: "https://gitlab.example.com" };
    replies = [{ body: { iid: 7, title: "Title", sha: "a".repeat(40), author: { name: "Dev" } } }];
    const details = await gitlab.getPullRequestDetails("org", "group/project", 7);
    assert.equal(details.number, 7);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.origin, "https://gitlab.example.com");
    assert.equal(requests[0].pinned, "8.8.8.8", "connection is pinned to the checked address");
  },
  // q74f: a redirect is returned as an error, never followed.
  async redirect() {
    reset();
    integration = { ...integration, gitlabHost: "https://gitlab.example.com" };
    replies = [{ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }];
    await assert.rejects(gitlab.getPullRequestDetails("org", "group/project", 1), /302/);
    assert.equal(requests.length, 1);
    assert.equal(fetched.length, 0);
    assert.deepEqual(lookups, ["gitlab.example.com"]);
  },
  // xxxm: pagination never leaves the connected origin.
  async pagination() {
    reset();
    integration = { ...integration, gitlabHost: "https://gitlab.example.com" };
    replies = [{ headers: { link: '<https://elsewhere.example/api/v4/groups/group/projects?page=2>; rel="next"' }, body: [{ id: 1 }] }];
    await assert.rejects(gitlab.listNamespaceProjects("org", "group"), /outside the connected host/);
    assert.equal(requests.length, 1);
    assert.equal(fetched.length, 0);
    assert.ok(!lookups.includes("elsewhere.example"));
    reset();
    replies = [{ headers: { link: '<https://gitlab.example.com/api/v4/groups/group/projects?page=2>; rel="next"' }, body: [{ id: 1 }] }, { body: [{ id: 2 }] }];
    assert.deepEqual((await gitlab.listNamespaceProjects("org", "group")).map(p => p.id), [1, 2]);
  },
  // xxxm: the clone host is checked right before cloning; git pins it and refuses redirects.
  async clone() {
    integration = { ...integration, gitlabHost: "https://gitlab.example.com" };
    answers.set("gitlab.example.com", ["8.8.8.8"]);
    assert.deepEqual(await gitlab.getCloneTarget("org"), {
      origin: "https://gitlab.example.com",
      gitArgs: ["-c", "http.followRedirects=false", "-c", "http.curloptResolve=gitlab.example.com:443:8.8.8.8"],
    });
    answers.set("gitlab.example.com", ["127.0.0.1"]);
    await assert.rejects(gitlab.getCloneTarget("org"), /GitLab must be reached over public HTTPS/);
    answers.set("gitlab.example.com", ["8.8.8.8"]);
  },
};

const name = process.argv[2];
assert.ok(name && checks[name], `unknown check ${name}`);
await checks[name]();
console.log(`gitlab host check passed: ${name}`);
