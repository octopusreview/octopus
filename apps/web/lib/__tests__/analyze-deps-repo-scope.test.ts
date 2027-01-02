import { beforeEach, describe, expect, it, mock } from "bun:test";
import { NextRequest } from "next/server";

// The caller's org owns repo_own (team/repo); repo_other belongs to another org.
const repos = [
  { id: "repo_own", organizationId: "org_1", fullName: "team/repo", provider: "github", isActive: true, installationId: 7 },
  { id: "repo_other", organizationId: "org_2", fullName: "other/secret", provider: "github", isActive: true, installationId: 9 },
];
let authHeaders: (string | null)[];

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => null } } }));
mock.module("@/lib/api-auth", () => ({
  authenticateApiToken: async () => ({ org: { id: "org_1", githubInstallationId: 7 }, user: { id: "user_1" } }),
}));
mock.module("@/lib/github", () => ({ getInstallationToken: async (id: number) => `token-${id}` }));
mock.module("@octopus/package-analyzer", () => ({ LOCKFILE_NAMES: [], analyzeRepositoryDependencies: async () => [] }));
mock.module("@octopus/db", () => ({
  prisma: {
    repository: {
      findUnique: async ({ where }: { where: { id: string } }) => repos.find((r) => r.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { id?: string; organizationId: string; fullName?: { equals: string } } }) =>
        repos.find(
          (r) =>
            r.organizationId === where.organizationId &&
            (!where.id || r.id === where.id) &&
            (!where.fullName || r.fullName.toLowerCase() === where.fullName.equals.toLowerCase()),
        ) ?? null,
    },
    // The caller is a member of both orgs.
    organizationMember: { findFirst: async () => ({ id: "m" }) },
    packageAnalysis: {
      findFirst: async () => null,
      create: async () => ({ id: "a_1" }),
      update: async () => ({}),
    },
    safePackage: { findMany: async () => [] },
  },
}));
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  authHeaders.push(new Headers(init?.headers).get("authorization"));
  return Response.json({ default_branch: "main", sha: "c", tree: [] });
}) as typeof fetch;

const { POST } = await import("@/app/api/analyze-deps/route");
const call = async (body: unknown) => {
  const res = await POST(new NextRequest("https://app.test/api/analyze-deps", { method: "POST", body: JSON.stringify(body) }));
  await res.text();
  return res.status;
};

beforeEach(() => {
  authHeaders = [];
});

describe("POST /api/analyze-deps repository scope", () => {
  it("refuses a repositoryId whose repository is not the URL's", async () => {
    expect(await call({ repoUrl: "https://github.com/other/secret", repositoryId: "repo_own" })).toBe(404);
    expect(authHeaders).toHaveLength(0);
  });

  it("refuses a repositoryId from another organization", async () => {
    expect(await call({ repoUrl: "https://github.com/other/secret", repositoryId: "repo_other" })).toBe(404);
    expect(authHeaders).toHaveLength(0);
  });

  it("reads an unconnected repository without the installation token", async () => {
    expect(await call({ repoUrl: "https://github.com/someone/public-lib" })).toBe(200);
    expect(authHeaders.length).toBeGreaterThan(0);
    expect(authHeaders.every((h) => h === null)).toBe(true);
  });

  it("uses the installation token for the org's own repository", async () => {
    expect(await call({ repoUrl: "https://github.com/Team/Repo", repositoryId: "repo_own" })).toBe(200);
    expect(authHeaders[0]).toBe("token token-7");
    authHeaders = [];
    expect(await call({ repoUrl: "https://github.com/team/repo" })).toBe(200);
    expect(authHeaders[0]).toBe("token token-7");
  });
});
