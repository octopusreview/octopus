import { mock } from "bun:test";
import assert from "node:assert/strict";

// Runs the hosted GitHub review with external services replaced, to check which
// inputs from the pull request the reviewer trusts: the rules file ref and
// reply feedback.
const vectorStore = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/") return Response.json({ version: "1.18.0" });
    if (path === "/collections") return Response.json({ result: { collections: [{ name: "feedback_patterns" }] }, status: "ok" });
    return Response.json({ result: path.endsWith("/query") ? { points: [] } : path.includes("/points") ? [] : true, status: "ok" });
  },
});
process.env.QDRANT_URL = vectorStore.url.toString();
mock.module("server-only", () => ({}));
mock.module("@/lib/embed-config", () => ({ getEmbedConfig: () => ({ dim: 3 }) }));

const finding = {
  severity: "🔴", title: "Missing null check", filePath: "src/check.ts", startLine: 1, endLine: 1,
  category: "Bug", description: "A missing value causes this access to throw.", suggestion: "", confidence: 95,
};
const diff = "diff --git a/src/check.ts b/src/check.ts\n--- a/src/check.ts\n+++ b/src/check.ts\n@@ -1 +1 @@\n-return value;\n+return value.name;\n";
const baseSha = "b".repeat(40);
const org = { id: "org", defaultReviewConfig: {}, reviewLanguage: "en" };
const repo = {
  id: "repo", fullName: "fixture/repo", organization: org, reviewConfig: {},
  provider: "github", installationId: 1, indexStatus: "indexed", defaultBranch: "main",
  useRepoConfig: true, repoConfigFiles: [],
};
const pr = {
  id: "pr", repository: repo, number: 1, title: "Handle missing values", author: "fixture",
  headSha: "a".repeat(40), reviewRequestVersion: 1, status: "pending",
};
const priorIssue = {
  id: "issue", title: finding.title, description: finding.description, severity: "critical", filePath: finding.filePath,
  lineNumber: 1, githubCommentId: 5, createdAt: new Date(0), feedbackBy: null,
  pullRequest: { repositoryId: "repo", repository: { organizationId: "org" } },
};

// Scenario state
let pendingFeedback: typeof priorIssue[] = [];
let reviewComments: Record<string, unknown>[] = [];
let issueComments: Record<string, unknown>[] = [];
const rulesRefs: string[] = [];
const writers = new Set<string>();
const writeAccessLookups: string[] = [];
let reaction = false;
// Mirrors the real helper's per-run cache so the test sees how often the reviewer would ask GitHub.
const hasRepoWriteAccess = (_installationId: number, owner: string, repo: string, login: string, cache: Map<string, Promise<boolean>>) => {
  const key = `${owner}/${repo}/${login}`;
  if (!cache.has(key)) {
    writeAccessLookups.push(login);
    cache.set(key, Promise.resolve(writers.has(login)));
  }
  return cache.get(key)!;
};
const feedbackUpdates: unknown[] = [];

const outcomeTransaction = {
  pullRequest: { updateMany: async () => ({ count: 1 }) },
  $executeRawUnsafe: async () => 0,
  $executeRaw: async () => 0,
  $queryRaw: async () => [{ lock: "0", statement: "0" }],
};
mock.module("@octopus/db", () => ({ prisma: {
  $transaction: async (run: (tx: typeof outcomeTransaction) => Promise<unknown>) => run(outcomeTransaction),
  $queryRaw: async () => [{ generationAttempts: 1 }],
  repository: { findUnique: async () => repo, findMany: async () => [{ id: repo.id, activeIndexGeneration: null }] },
  systemConfig: { findUnique: async () => null },
  reviewIssue: {
    findMany: async (args: { where: { feedback?: unknown } }) =>
      args.where.feedback === null ? pendingFeedback : [],
    updateMany: async (args: unknown) => { feedbackUpdates.push(args); return { count: 1 }; },
  },
  reviewAttempt: { findFirst: async () => null },
  pullRequest: { findUnique: async () => pr, updateMany: async () => ({ count: 1 }) },
} }));
mock.module("@/lib/embeddings", () => ({ createEmbeddings: async (texts: string[]) => texts.map(() => [1, 0, 0]) }));
mock.module("@/lib/reranker", () => ({ rerankDocuments: async () => [] }));
mock.module("@/lib/knowledge-context", () => ({ getAlwaysIncludeKnowledge: async () => [], mergeKnowledgeChunks: () => [] }));
mock.module("@/lib/review-routing", () => ({ resolveReviewModel: async () => "fixture-model" }));
mock.module("@/lib/ai-usage", () => ({ logAiUsage: async () => {} }));
mock.module("@/lib/ai-router", () => ({ credentialRouteUnchanged: async () => true, getProviderForModel: async () => { throw new Error("unexpected capacity lookup"); }, createAiMessage: async () => ({
  provider: "fixture", text: `Summary\n<!-- OCTOPUS_FINDINGS_START -->\n${JSON.stringify([finding])}\n<!-- OCTOPUS_FINDINGS_END -->`,
  usage: { inputTokens: 1, outputTokens: 1 },
}) }));
mock.module("@/lib/review-validation", () => ({
  gatherCrossFileContext: async () => "",
  gatherVerificationContext: async () => new Map(),
  validateFindings: async (findings: unknown[]) => findings,
}));
mock.module("@/lib/review-follow-up", () => ({ canRestrictReviewToFollowUp: async () => false }));
const archived: { coverage: { nativeCheckDecision?: { fail: boolean } } }[] = [];
mock.module("@/lib/review-summary-comment", () => ({ publishReviewSummary: async () => 123 }));
mock.module("@/lib/review-attempt-delivery", () => ({ deliverReviewAttempt: async (_id: string, deliver: (progress: unknown, checkpoint: () => Promise<void>) => Promise<void>) => deliver({}, async () => {}) }));
mock.module("@/lib/review-attempt", () => ({
  recordInterruptedAttempt: async () => { throw new Error("Unexpected interrupted attempt"); },
  recordFirstReviewCompletion: async () => { throw new Error("Fixture must stop before completion"); },
  withForgejoReviewPublication: async () => { throw new Error("Unexpected Forgejo publication"); },
  createReviewAttemptComment: async (_id: string, _head: string, _version: number, create: () => Promise<number>) => create(),
  updateCurrentReview: async () => ({ count: 1 }),
  saveReviewAttempt: async (_id: string, _pr: string, coverage: { nativeCheckDecision?: { fail: boolean } }) => {
    archived.push({ coverage });
    return false;
  },
}));
mock.module("@/lib/github", () => ({
  LargePrError: class LargePrError extends Error {},
  getPullRequestReviewInput: async () => ({ rawDiff: diff, input: {
    provider: "github", headSha: pr.headSha, baseSha, inventoryComplete: true, expectedFiles: 1, limitations: [],
    files: [{ path: "src/check.ts", change: "modified", patch: "@@ -1 +1 @@\n-return value;\n+return value.name;\n", additions: 1, deletions: 1 }],
  } }),
  getPullRequestDetails: async () => ({ body: "Handle missing values" }),
  createPullRequestComment: async () => 123,
  updatePullRequestComment: async () => {},
  createPullRequestReview: async () => 456,
  createCheckRun: async () => 789,
  updateCheckRun: async () => {},
  getRepositoryTree: async () => ["src/check.ts"],
  getFileContent: async () => "return value.name;",
  listReviewComments: async () => [],
  listPullRequestReviewComments: async () => reviewComments,
  listPullRequestIssueComments: async () => issueComments,
  listPullRequestReviews: async () => [],
  getCommentReactions: async (installationId: number, owner: string, repo: string, _commentId: number, cache: Map<string, Promise<boolean>>) =>
    ({ thumbsUp: 0, thumbsDown: reaction && await hasRepoWriteAccess(installationId, owner, repo, "fixture", cache) ? 1 : 0 }),
  hasRepoWriteAccess,
}));
mock.module("@/lib/bitbucket", () => ({}));
mock.module("@/lib/gitlab", () => ({}));
mock.module("@/lib/github-app-config", () => ({ getGithubAppConfig: async () => ({ slug: "fixture" }) }));
mock.module("@/lib/queue", () => ({
  loadQueueConfig: async () => ({ reviewTimeoutSeconds: 60, largeReviewTimeoutSeconds: 60 }),
  computeStaleReclaimMs: () => 120000,
  enqueue: async () => {}, enqueueAfter: async () => {},
}));
mock.module("@/lib/cost", () => ({ getOrgSpendLimitStatus: async () => ({ blocked: false }), shouldGuardConcurrency: async () => false }));
mock.module("@/lib/pubby", () => ({ pubby: { trigger: async () => {} } }));
mock.module("@/lib/events", () => ({ eventBus: { emit: () => {} } }));
mock.module("@/lib/indexer", () => ({ indexRepository: async () => { throw new Error("unexpected indexing"); } }));
mock.module("@/lib/review-repository-preparation", () => ({ ensureRepositoryAnalysis: async () => "ready", deferReviewForRepository: async () => {} }));
mock.module("@/lib/elasticsearch", () => ({ writeSyncLog: () => {}, deleteSyncLogs: async () => {} }));
mock.module("@/lib/repo-config", () => ({
  fetchRepoConfigFile: async (args: { branch: string }) => { rulesRefs.push(args.branch); return null; },
  extractRepoConfigRules: async () => null,
  buildRepoConfigUserBlock: () => "", normalizeRepoConfigFiles: () => [".mergwell.md"],
}));

const originalLog = console.log;
const originalWarn = console.warn;
console.log = () => {};
console.warn = () => {};
try {
  const { processReview } = await import("@/lib/reviewer");
  const lastDecision = () => archived.at(-1)?.coverage.nativeCheckDecision?.fail;

  // Rules file: read from the base commit, never from the pull request head.
  await processReview("pr");
  assert.deepEqual(rulesRefs, [baseSha], "rules file is read from the base ref");
  assert.equal(lastDecision(), true, "a new critical finding fails the check");

  // Feedback counts only from people tied to the repository or with write access.
  pendingFeedback = [priorIssue];
  const reply = (authorAssociation: string) => ({ id: 6, user: "fixture", authorAssociation, body: "👎", inReplyToId: 5, path: "src/check.ts", line: 1, isOutdated: false });
  const comment = (authorAssociation: string) => ({ id: 7, user: "fixture", authorAssociation, createdAt: new Date().toISOString(), body: "**Missing null check** — 👎" });
  const run = async (setup: { replies?: string[]; comments?: string[]; react?: boolean; writer?: boolean }) => {
    reviewComments = (setup.replies ?? []).map(reply);
    issueComments = (setup.comments ?? []).map(comment);
    reaction = setup.react ?? false;
    if (setup.writer) writers.add("fixture"); else writers.clear();
    feedbackUpdates.length = 0;
    writeAccessLookups.length = 0;
    await processReview("pr");
    return { updates: feedbackUpdates.length, lookups: writeAccessLookups.length };
  };
  for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"]) {
    assert.deepEqual(await run({ replies: [association], comments: [association], react: true }), { updates: 0, lookups: 1 },
      `read-only ${association} feedback is ignored, with one lookup per person per run`);
  }
  assert.deepEqual(await run({ replies: ["CONTRIBUTOR"], writer: true }), { updates: 1, lookups: 1 }, "a reply from a person with write access is recorded");
  assert.deepEqual(await run({ comments: ["CONTRIBUTOR"], writer: true }), { updates: 1, lookups: 1 }, "a comment from a person with write access is recorded");
  assert.deepEqual(await run({ react: true, writer: true }), { updates: 1, lookups: 1 }, "a reaction from a person with write access is recorded");
  assert.deepEqual(await run({ replies: ["COLLABORATOR"] }), { updates: 1, lookups: 0 }, "a collaborator's reply needs no lookup");
  assert.deepEqual(await run({ comments: ["OWNER"] }), { updates: 1, lookups: 0 }, "the owner's per-finding comment needs no lookup");
  pendingFeedback = [];
  reviewComments = [];
  issueComments = [];
  reaction = false;

  originalLog("PASS review trusts only repository people and base-ref rules");
} finally {
  console.log = originalLog;
  console.warn = originalWarn;
  vectorStore.stop(true);
}
