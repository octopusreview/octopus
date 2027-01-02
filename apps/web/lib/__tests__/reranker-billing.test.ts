import { describe, it, expect, mock } from "bun:test";

mock.module("server-only", () => ({}));

// Reranking always runs on the platform Cohere key, so a saved org Cohere key must not make it free.
const usageCreate = mock(async ({ data }: { data: Record<string, unknown> }) => ({ id: "u1", ...data }));
const deductCredits = mock(async (..._args: unknown[]) => {});
mock.module("@octopus/db", () => ({
  prisma: {
    organization: { findUnique: mock(async () => ({ cohereApiKey: "saved-org-cohere-key" })) },
    aiUsage: { create: usageCreate, update: mock(async () => ({})) },
    availableModel: { findMany: mock(async () => []) },
  },
}));
mock.module("@/lib/credits", () => ({ deductCredits }));
mock.module("cohere-ai", () => ({
  CohereClient: class {
    v2 = { rerank: async () => ({ results: [{ index: 1, relevanceScore: 0.9 }, { index: 0, relevanceScore: 0.8 }] }) };
  },
}));
process.env.COHERE_API_KEY = "platform-cohere-key";

const { rerankDocuments } = await import("@/lib/reranker");

describe("rerankDocuments billing", () => {
  it("records platform-key usage and charges credits even when the org saved a Cohere key", async () => {
    const out = await rerankDocuments("q", [{ text: "a" }, { text: "b" }], { organizationId: "org_1", operation: "chat-rerank" });
    expect(out).toEqual([{ text: "b" }, { text: "a" }]);
    expect(usageCreate.mock.calls[0][0].data.usedOwnKey).toBe(false);
    expect(deductCredits).toHaveBeenCalledTimes(1);
    expect(deductCredits.mock.calls[0][1]).toBeGreaterThan(0);
  });
});
