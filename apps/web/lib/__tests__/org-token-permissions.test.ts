import { beforeEach, describe, expect, it, mock } from "bun:test";

// Organization API tokens: minting through CLI approval needs tokens:manage,
// every token follows its creator's ban and membership, and the CLI repository
// connect/index routes need repos:manage like their web actions.

type Member = { id: string; role: string; scopes: string[] };
let members: Record<string, Member | undefined>;
let tokenRow: Record<string, unknown> | null;
let deviceSession: Record<string, unknown> | null;

const orgApiTokenCreate = mock(async () => ({}));
const cliUserTokenCreate = mock(async () => ({}));
const repoUpdateMany = mock(async () => ({ count: 1 }));
const runIndexing = mock(() => {});
const connectCliRepository = mock(async () => ({ state: "connected" }));

const org = { id: "org1", name: "Org", slug: "org", bannedAt: null, deletedAt: null, welcomeRiskScore: null, githubInstallationId: 1 };
const client = {
  orgApiToken: { findUnique: mock(async () => tokenRow), update: mock(async () => ({})), create: orgApiTokenCreate },
  organizationMember: {
    findFirst: mock(async (args: { where: { userId: string } }) => {
      const m = members[args.where.userId];
      return m ? { ...m, organization: org } : null;
    }),
  },
  cliAuthSession: { findUnique: mock(async () => deviceSession), updateMany: mock(async () => ({ count: 1 })) },
  cliUserToken: { create: cliUserTokenCreate },
  user: { findUnique: mock(async () => ({ bannedAt: null })) },
  repository: {
    findFirst: mock(async () => ({ id: "repo1", fullName: "o/r", defaultBranch: "main", installationId: 1, indexStatus: "idle", indexedAt: null, provider: "github" })),
    updateMany: repoUpdateMany,
  },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
};

let sessionUserId = "plain";
mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: client }));
mock.module("next/headers", () => ({ headers: async () => new Headers() }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: sessionUserId, name: "U", email: "u@example.test" } }) } } }));
mock.module("@/lib/account-standing", () => ({ getAccountStanding: async () => ({ held: false }), ACCOUNT_HOLD_MESSAGE: "held", isHeldRiskBand: () => false, orgHasProductSignal: async () => true }));
mock.module("@/lib/indexing-runner", () => ({ runIndexingInBackground: runIndexing }));
mock.module("@/lib/indexing-abort", () => ({ createAbortController: () => new AbortController() }));
mock.module("@/lib/cli-repo-connect", () => ({ connectCliRepository, parseConnectRepository: (b: { fullName?: string } | null) => b?.fullName ?? null }));
mock.module("@/lib/github-app-config", () => ({ getGithubAppConfig: async () => ({ slug: "app" }) }));
mock.module("@/lib/github", () => ({ getInstallationSettingsUrl: () => "", listInstallationRepos: async () => [] }));
mock.module("@/lib/repo-sync", () => ({ applyRepositoryEvent: async () => {} }));

const { authenticateApiToken } = await import("@/lib/api-auth");
const approve = await import("@/app/api/cli/auth/approve/route");
const connect = await import("@/app/api/cli/repos/connect/route");
const indexRoute = await import("@/app/api/cli/repos/[id]/index/route");

const token = (createdById: string, bannedAt: Date | null = null) => ({
  id: "tok1", organizationId: "org1", createdById, expiresAt: null, cliUserTokenId: null, cliUserToken: null,
  organization: org, createdBy: { id: createdById, bannedAt },
});
const bearer = (path: string, body?: unknown) =>
  new Request(`http://localhost${path}`, { method: "POST", headers: { authorization: "Bearer oct_0123456789abcdef" }, body: JSON.stringify(body ?? {}) });
const approval = (body: Record<string, string>) =>
  new Request("http://localhost/api/cli/auth/approve", { method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(body) });

beforeEach(() => {
  members = { plain: { id: "m1", role: "member", scopes: [] }, admin: { id: "m2", role: "admin", scopes: [] }, granted: { id: "m3", role: "member", scopes: ["tokens:manage", "repos:manage"] } };
  tokenRow = null;
  deviceSession = { id: "s1", status: "pending", scope: "organization", expiresAt: new Date(Date.now() + 60_000) };
  process.env.BETTER_AUTH_URL = "http://localhost";
  for (const m of [orgApiTokenCreate, cliUserTokenCreate, repoUpdateMany, runIndexing, connectCliRepository]) m.mockClear();
});

describe("CLI device approval", () => {
  const code = "a".repeat(40);

  it("refuses an organization token to a member without tokens:manage", async () => {
    sessionUserId = "plain";
    const res = await approve.POST(approval({ deviceCode: code, organizationId: "org1" }));
    expect(res.status).toBe(403);
    expect(orgApiTokenCreate).not.toHaveBeenCalled();
  });

  it("mints an organization token for admins and members granted tokens:manage", async () => {
    for (const user of ["admin", "granted"]) {
      sessionUserId = user;
      expect((await approve.POST(approval({ deviceCode: code, organizationId: "org1" }))).status).toBe(200);
    }
    expect(orgApiTokenCreate).toHaveBeenCalledTimes(2);
  });

  it("still approves a plain member's user-level login", async () => {
    sessionUserId = "plain";
    deviceSession = { ...deviceSession, scope: "user" };
    expect((await approve.POST(approval({ deviceCode: code }))).status).toBe(200);
    expect(cliUserTokenCreate).toHaveBeenCalledTimes(1);
  });
});

describe("authenticateApiToken follows the creator", () => {
  it("accepts a token whose creator is a current, unbanned member", async () => {
    tokenRow = token("admin");
    const result = await authenticateApiToken(bearer("/api/cli/me"));
    expect(result && !(result instanceof Response) && result.user.id).toBe("admin");
  });

  it("rejects a token whose creator left the organization", async () => {
    tokenRow = token("admin");
    members.admin = undefined;
    expect(await authenticateApiToken(bearer("/api/cli/me"))).toBeNull();
  });

  it("rejects a token whose creator is banned", async () => {
    tokenRow = token("admin", new Date());
    expect(await authenticateApiToken(bearer("/api/cli/me"))).toBeNull();
  });
});

describe("CLI repository routes require repos:manage", () => {
  it("connect: refuses a plain member, allows an admin", async () => {
    tokenRow = token("plain");
    expect((await connect.POST(bearer("/api/cli/repos/connect", { fullName: "o/r" }))).status).toBe(403);
    expect(connectCliRepository).not.toHaveBeenCalled();
    tokenRow = token("admin");
    expect((await connect.POST(bearer("/api/cli/repos/connect", { fullName: "o/r" }))).status).toBe(200);
  });

  it("index: refuses a plain member, allows a member granted repos:manage", async () => {
    const params = { params: Promise.resolve({ id: "repo1" }) };
    tokenRow = token("plain");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await indexRoute.POST(bearer("/api/cli/repos/repo1/index") as any, params)).status).toBe(403);
    expect(runIndexing).not.toHaveBeenCalled();
    tokenRow = token("granted");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await indexRoute.POST(bearer("/api/cli/repos/repo1/index") as any, { params: Promise.resolve({ id: "repo1" }) })).status).toBe(200);
    expect(runIndexing).toHaveBeenCalledTimes(1);
  });
});
