import { mock } from "bun:test";
import assert from "node:assert/strict";

// Runs the hosted GitHub review with external services replaced, to check which
// inputs from the pull request the reviewer trusts: the rules file ref, reply
// feedback, and the follow-up check decision.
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
let reReview = false;
let dismissed: typeof priorIssue[] = [];
let pendingFeedback: typeof priorIssue[] = [];
let reviewComments: Record<string, unknown>[] = [];
let issueComments: Record<string, unknown>[] = [];
const rulesRefs: string[] = [];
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
      args.where.feedback === "down" ? dismissed : args.where.feedback === null ? pendingFeedback : [],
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
mock.module("@/lib/review-follow-up", () => ({ canRestrictReviewToFollowUp: async () => reReview }));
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
  getCommentReactions: async () => ({ thumbsUp: 0, thumbsDown: 0 }),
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

  // Reply and comment feedback: only people tied to the repository count.
  pendingFeedback = [priorIssue];
  const reply = (authorAssociation: string) => ({ id: 6, user: "fixture", authorAssociation, body: "👎", inReplyToId: 5, path: "src/check.ts", line: 1, isOutdated: false });
  const comment = (authorAssociation: string) => ({ id: 7, user: "fixture", authorAssociation, createdAt: new Date().toISOString(), body: "**Missing null check** — 👎" });
  for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"]) {
    reviewComments = [reply(association)];
    issueComments = [comment(association)];
    feedbackUpdates.length = 0;
    await processReview("pr");
    assert.equal(feedbackUpdates.length, 0, `feedback from ${association} is ignored`);
  }
  reviewComments = [reply("COLLABORATOR")];
  issueComments = [];
  feedbackUpdates.length = 0;
  await processReview("pr");
  assert.equal(feedbackUpdates.length, 1, "a collaborator's reply is recorded");
  reviewComments = [];
  issueComments = [comment("OWNER")];
  feedbackUpdates.length = 0;
  await processReview("pr");
  assert.equal(feedbackUpdates.length, 1, "the owner's per-finding comment is recorded");
  pendingFeedback = [];
  reviewComments = [];
  issueComments = [];

  // Follow-up: a critical finding dropped only because it was already posted still fails the check.
  reReview = true;
  reviewComments = [{ id: 5, user: "fixture[bot]", authorAssociation: "NONE", path: "src/check.ts", line: 1, inReplyToId: null, isOutdated: false,
    body: "🔴 **Missing null check**\nA missing value causes this access to throw." }];
  await processReview("pr");
  assert.equal(lastDecision(), true, "an already-posted critical finding still fails the follow-up check");
  dismissed = [priorIssue];
  await processReview("pr");
  assert.equal(lastDecision(), false, "a critical finding dismissed by the team does not fail the follow-up check");

  originalLog("PASS review trusts only repository people and base-ref rules");
} finally {
  console.log = originalLog;
  console.warn = originalWarn;
  vectorStore.stop(true);
}
