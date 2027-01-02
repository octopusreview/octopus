import { describe, expect, it, mock } from "bun:test";
import crypto from "node:crypto";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: {} }));
mock.module("@/lib/github-app-config", () => ({
  getGithubAppConfig: async () => ({ appId: "1", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString() }),
}));
const { getCommentReactions, hasRepoWriteAccess } = await import("@/lib/github");

describe("review feedback trust", () => {
  it("grants write access only on a 200 with admin or write permission, one lookup per person per run", async () => {
    const lookups: string[] = [];
    const answers: Record<string, () => Response> = {
      owner: () => Response.json({ permission: "admin" }),
      writer: () => Response.json({ permission: "write" }),
      reader: () => Response.json({ permission: "read" }),
      gone: () => new Response(null, { status: 404 }),
      broken: () => new Response("not json", { status: 200 }),
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/access_tokens")) return Response.json({ token: "test-only-token" });
      if (url.includes("/reactions")) {
        return Response.json([
          { content: "-1", user: { login: "reader" } },
          { content: "-1", user: { login: "reader" } },
          { content: "+1", user: { login: "writer" } },
          { content: "eyes", user: { login: "owner" } },
          { content: "-1", user: null },
        ]);
      }
      const match = url.match(/\/repos\/acme\/app\/collaborators\/([^/]+)\/permission$/);
      if (!match) throw new Error(`unexpected request ${url}`);
      lookups.push(match[1]);
      return answers[match[1]]();
    }) as typeof fetch;
    try {
      const cache = new Map<string, Promise<boolean>>();
      const access = (login: string) => hasRepoWriteAccess(1, "acme", "app", login, cache);
      expect(await Promise.all(["owner", "writer", "reader", "gone", "broken"].map(access))).toEqual([true, true, false, false, false]);
      expect(await access("Owner")).toBe(true);
      expect(await getCommentReactions(1, "acme", "app", 5, cache)).toEqual({ thumbsUp: 1, thumbsDown: 0 });
      expect(await getCommentReactions(1, "acme", "app", 6, cache)).toEqual({ thumbsUp: 1, thumbsDown: 0 });
      expect(lookups.sort()).toEqual(["broken", "gone", "owner", "reader", "writer"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses only base-ref rules and repository people's feedback in a hosted review", async () => {
    const child = Bun.spawn(["bun", "lib/__tests__/fixtures/review-trust-harness.ts"], {
      cwd: import.meta.dir + "/../..", stdout: "pipe", stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    expect(stdout).toContain("PASS review trusts only repository people and base-ref rules");
  });
});
