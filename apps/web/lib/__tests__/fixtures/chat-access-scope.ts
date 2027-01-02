import { mock } from "bun:test";
import assert from "node:assert/strict";

const scenario = process.argv[2];
mock.module("server-only", () => ({}));
const noop = async () => undefined;

if (scenario === "search-chunks") {
  // Stored chunks carry no share flag, so the search must be limited to conversations the asker may open.
  let conversationWhere: unknown;
  const visibleIds = ["conv_own", "conv_shared"];
  mock.module("@octopus/db", () => ({ prisma: { chatConversation: { findMany: async (args: { where: unknown }) => { conversationWhere = args.where; return visibleIds.map((id) => ({ id })); } } } }));
  const filters: unknown[] = [];
  class QdrantClient {
    async search(_collection: string, args: { filter: unknown }) { filters.push(args.filter); return []; }
  }
  mock.module("@qdrant/js-client-rest", () => ({ QdrantClient, QdrantClientTimeoutError: class extends Error {} }));
  process.env.QDRANT_URL = "http://qdrant.invalid";
  const { searchChatChunks } = await import("@/lib/qdrant");
  await searchChatChunks("org1", "user1", [0.1], 5, "conv_current");
  assert.deepEqual(conversationWhere, { organizationId: "org1", deletedAt: null, OR: [{ userId: "user1" }, { isShared: true }] });
  assert.deepEqual(filters, [{
    must: [{ key: "orgId", match: { value: "org1" } }, { key: "conversationId", match: { any: visibleIds } }],
    must_not: [{ key: "conversationId", match: { value: "conv_current" } }],
  }]);
  visibleIds.length = 0;
  assert.deepEqual(await searchChatChunks("org1", "user2", [0.1]), []);
  assert.equal(filters.length, 1);
} else if (scenario === "delete-conversation") {
  const deleted: string[] = [];
  mock.module("next/headers", () => ({ headers: async () => new Headers() }));
  mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user1" } }) } } }));
  mock.module("@octopus/db", () => ({ prisma: { chatConversation: { findFirst: async () => ({ id: "conv1" }), update: async () => ({}) } } }));
  mock.module("@/lib/qdrant", () => ({ deleteChatChunksByConversation: async (id: string) => { deleted.push(id); } }));
  const { DELETE } = await import("../../../app/api/chat/conversations/[id]/route");
  const { NextRequest } = await import("next/server");
  const res = await DELETE(new NextRequest("https://app.test/api/chat/conversations/conv1?orgId=org1", { method: "DELETE" }), { params: Promise.resolve({ id: "conv1" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(deleted, ["conv1"]);
} else if (scenario === "cli-chat-lookup") {
  let conversationWhere: unknown;
  let writes = 0;
  mock.module("@/lib/api-auth", () => ({ authenticateApiToken: async () => ({ org: { id: "org1" }, user: { id: "user1", name: "U" } }) }));
  mock.module("@octopus/db", () => ({ prisma: {
    chatConversation: { findFirst: async (args: { where: unknown }) => { conversationWhere = args.where; return null; } },
    chatMessage: { create: async () => { writes++; } },
  } }));
  mock.module("@/lib/cost", () => ({ getOrgSpendLimitStatus: async () => ({ blocked: false }) }));
  mock.module("@/lib/chat-guard", () => ({ CHAT_SPEND_ROUTE: {}, chatSpendLimitMessage: () => "", chatScopeGuardEnabled: () => false, checkChatScope: noop, checkFreeChatDailyCap: async () => ({ blocked: false }), dailyCapMessage: () => "", OUT_OF_SCOPE_MESSAGE: "" }));
  for (const name of ["embeddings", "qdrant", "ai-usage", "reranker", "agent-search", "ai-client", "cli-chat-prompt", "chat-stream"]) {
    mock.module(`@/lib/${name}`, () => ({ createEmbeddings: noop, searchCodeChunksAcrossRepos: noop, searchKnowledgeChunks: noop, searchReviewChunks: noop, logAiUsage: noop, rerankDocuments: noop, requestAgentSearch: noop, getReviewModel: noop, buildCliChatSystemPrompt: noop, streamChat: noop }));
  }
  const { POST } = await import("../../../app/api/cli/chat/route");
  const res = await POST(new Request("https://app.test/api/cli/chat", { method: "POST", body: JSON.stringify({ message: "hi", conversationId: "conv_other" }) }));
  assert.equal(res.status, 404);
  assert.deepEqual(conversationWhere, { id: "conv_other", organizationId: "org1", deletedAt: null, OR: [{ userId: "user1" }, { isShared: true }] });
  assert.equal(writes, 0);
} else if (scenario === "agent-search") {
  const agentWheres: unknown[] = [];
  const created: Record<string, unknown>[] = [];
  mock.module("@/lib/pubby", () => ({ pubby: { trigger: async () => undefined } }));
  mock.module("@octopus/db", () => ({ prisma: {
    localAgent: { findFirst: async (args: { where: unknown }) => { agentWheres.push(args.where); return { id: "agent_mine", name: "mine", repoFullNames: ["o/r"], capabilities: [] }; } },
    agentSearchTask: {
      create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return { id: `task${created.length}` }; },
      findFirst: async () => ({ status: "completed", resultSummary: "ok", agent: { name: "mine" } }),
    },
  } }));
  const { requestAgentSearch, findClaudeAgent, requestAgentAnswer } = await import("@/lib/agent-search");
  await requestAgentSearch({ orgId: "org1", userId: "user1", query: "q" });
  await findClaudeAgent("org1", "user1");
  await requestAgentAnswer({ orgId: "org1", systemPrompt: "", contextSections: "", conversationHistory: [], conversationId: "c", repoFullName: "o/r", agentId: "agent_mine" });
  for (const where of agentWheres) {
    assert.deepEqual((where as { apiToken?: unknown }).apiToken, { createdById: "user1", deletedAt: null });
  }
  assert.equal(agentWheres.length, 2);
  assert.deepEqual(created.map((d) => d.agentId), ["agent_mine", "agent_mine"]);
} else if (scenario === "slack-no-chat-chunks") {
  let chatSearches = 0;
  let systemPrompt = "";
  mock.module("@octopus/db", () => ({ prisma: {
    repository: { findMany: async () => [] }, organizationMember: { findMany: async () => [] },
    knowledgeDocument: { findMany: async () => [] }, pullRequest: { findMany: async () => [] },
  } }));
  mock.module("@/lib/embeddings", () => ({ createEmbeddings: async () => [[0.1]] }));
  mock.module("@/lib/qdrant", () => ({
    searchCodeChunksAcrossRepos: async () => [], searchKnowledgeChunks: async () => [], searchReviewChunks: async () => [], searchDiagramChunks: async () => [],
    searchChatChunks: async () => { chatSearches++; return [{ question: "PRIVATE_Q", answer: "PRIVATE_A", conversationId: "c", conversationTitle: "t", score: 1 }]; },
    ensureChatCollection: noop, upsertChatChunk: noop,
  }));
  mock.module("@/lib/ai-usage", () => ({ logAiUsage: noop }));
  mock.module("@/lib/sparse-vector", () => ({ generateSparseVector: () => ({ indices: [], values: [] }) }));
  mock.module("@anthropic-ai/sdk", () => ({ default: class {
    messages = { create: async (args: { system: string }) => { systemPrompt = args.system; return { content: [{ type: "text", text: "answer" }], usage: { input_tokens: 1, output_tokens: 1 } }; } };
  } }));
  globalThis.fetch = (async () => new Response("ok")) as unknown as typeof fetch;
  const { processSlackQuestion } = await import("@/lib/slack-responder");
  await processSlackQuestion({ question: "q", orgId: "org1", responseUrl: "https://slack.invalid/r", userName: "u", slackUserId: "S1" });
  assert.ok(systemPrompt.length > 0);
  assert.equal(chatSearches, 0);
  assert.ok(!systemPrompt.includes("PRIVATE_A"));
} else {
  throw new Error(`unknown scenario ${scenario}`);
}
