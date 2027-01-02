import { mock } from "bun:test";
import assert from "node:assert/strict";

const scenario = process.argv[2];
const githubDiff = "diff --git a/src/real.ts b/src/real.ts\n+from-github\n";
let reviewed: { diff?: string; title?: string; author?: string } | null = null;
let persisted: { prTitle?: string | null; prAuthor?: string | null } | null = null;
const counts: Array<string | undefined> = [];
if (scenario.startsWith("secret")) process.env.MERGWELL_ACTION_SECRET = "synthetic-action-secret";
mock.module("server-only", () => ({}));
mock.module("@/lib/external-review-activity", () => ({ withExternalReviewActivity: async (_: unknown, fn: () => Promise<Response>) => fn() }));
mock.module("@/lib/repository-index-completion", () => ({ runRepositoryIndex: async () => {} }));
mock.module("@/lib/api-auth", () => ({ authenticateApiToken: async () => null }));
mock.module("@octopus/db", () => ({ prisma: {
  organization: { upsert: async () => scenario === "slug-taken"
    ? { id: "user-org", type: 1, creationSource: "user_created", communityDailyReviewLimit: 5, _count: { members: 1 } }
    : { id: "community-org", type: 2, creationSource: "community_bot", communityDailyReviewLimit: 5, _count: { members: 0 } } },
  repository: { upsert: async () => ({ id: "repo", externalId: "1", defaultBranch: "main", indexStatus: "indexed", indexedAt: null }) },
  aiUsage: { count: async ({ where }: { where: { organizationId?: string } }) => {
    counts.push(where.organizationId);
    return scenario === "daily-cap-all-owners" && !where.organizationId ? 100 : 0;
  } },
  pullRequest: { count: async () => 1 },
} }));
mock.module("@/lib/review-core", () => ({ generateLocalReview: async (params: typeof reviewed) => {
  reviewed = params; return { findings: [], summary: "synthetic", model: "synthetic", usage: {} };
} }));
mock.module("@/lib/cost", () => ({ isOrgOverSpendLimit: async () => false }));
mock.module("@/lib/github", () => ({
  fetchOpenPr: async (token: string) => {
    assert.equal(token, "workflow-token");
    if (scenario === "pr-closed") return null;
    return { headSha: scenario === "head-moved" ? "newer-sha" : "head-sha", title: "Title from GitHub", author: "github-author", baseBranch: "main" };
  },
  getPullRequestDiff: async (_id: number, _owner: string, _repo: string, _pr: number, token: string) => {
    assert.equal(token, "workflow-token"); return githubDiff;
  },
  getRepositoryTree: async () => [],
  getFileContent: async () => null,
}));
mock.module("@/lib/events/bus", () => ({ eventBus: { emit: () => {} } }));
mock.module("@/lib/queue", () => ({ enqueue: async () => {} }));
mock.module("@/lib/community-pr-persist", () => ({ CommunityRepositoryChangedError: class extends Error {},
  persistCommunityReviewToPR: async (params: typeof persisted) => { persisted = params; } }));
mock.module("@/lib/crypto", () => ({ encryptString: () => "synthetic" }));
globalThis.fetch = (async () => Response.json({ id: 1, default_branch: "main", private: false, full_name: "owner/repo" })) as typeof fetch;
console.log = () => {};
console.error = () => {};
const { NextRequest } = await import("next/server");
const { POST } = await import("../../../app/api/github-action/review/route");
const headers: Record<string, string> = {};
if (scenario === "secret-wrong") headers["x-octopus-action-secret"] = "synthetic-action-secreT";
if (scenario === "secret-right") headers["x-octopus-action-secret"] = "synthetic-action-secret";
const response = await POST(new NextRequest("http://localhost/api/github-action/review", { method: "POST", headers, body: JSON.stringify({
  owner: "owner", repo: "repo", prNumber: 7, headSha: scenario === "no-head" ? undefined : "head-sha",
  prTitle: "Title from body", prAuthor: "body-author", diff: "diff --git a/x b/x\n+from-body\n", githubToken: "workflow-token",
}) }));
const body = await response.json();

if (scenario === "github-facts" || scenario === "secret-right") {
  // The review and the stored record use GitHub's diff, title and author, not the request body's.
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(reviewed?.diff, githubDiff);
  assert.equal(reviewed?.title, "Title from GitHub");
  assert.equal(reviewed?.author, "github-author");
  assert.equal(persisted?.prTitle, "Title from GitHub");
  assert.equal(persisted?.prAuthor, "github-author");
} else if (scenario === "slug-taken") {
  assert.equal(response.status, 403);
  assert.equal(reviewed, null);
} else if (scenario === "daily-cap-all-owners") {
  assert.equal(response.status, 429);
  assert.equal(reviewed, null);
  assert.ok(counts.includes(undefined), "counts community reviews across all owners");
} else if (scenario === "secret-wrong") {
  assert.equal(response.status, 401);
  assert.equal(reviewed, null);
} else {
  // head-moved, pr-closed, no-head: nothing is reviewed or stored.
  assert.equal(response.status, 409);
  assert.equal(reviewed, null);
  assert.equal(persisted, null);
}
