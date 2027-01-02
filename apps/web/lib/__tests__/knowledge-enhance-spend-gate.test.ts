import { describe, it, expect, mock, beforeEach } from "bun:test";

mock.module("server-only", () => ({}));

// Knowledge "enhance" asks the credit and spend gate before it calls the AI, as chat does.
let org: Record<string, unknown>;
let providerCalls = 0;
mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: "org_1" }) }) }));
mock.module("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user_1" } }) } } }));
mock.module("@/lib/pubby", () => ({ pubby: { trigger: () => {} } }));
mock.module("@/lib/events", () => ({ eventBus: { emit: () => {} } }));
mock.module("@/lib/qdrant", () => ({ deleteKnowledgeDocumentChunks: async () => {} }));
mock.module("@/lib/crypto", () => ({ decryptStringMaybeLegacy: () => "decrypted" }));
mock.module("@/lib/ai-usage", () => ({ logAiUsage: async () => {} }));
mock.module("@anthropic-ai/sdk", () => ({ default: class {
  messages = { create: async () => { providerCalls++; return { content: [{ type: "text", text: "Enhanced" }], usage: { input_tokens: 1, output_tokens: 1 } }; } };
} }));
mock.module("@octopus/db", () => ({ prisma: {
  organizationMember: { findFirst: async () => ({ id: "member_1" }) },
  organization: { findUnique: async () => org },
  creditTransaction: { aggregate: async () => ({ _sum: { amount: 0 } }) },
  aiUsage: { aggregate: async () => ({ _sum: { chargedCostUsd: 0 } }) },
} }));

const { enhanceKnowledgeContent } = await import("@/app/(app)/knowledge/actions");

const baseOrg = (overrides: Record<string, unknown>) => ({
  type: 1, anthropicApiKey: null, openaiApiKey: null, googleApiKey: null, cohereApiKey: null, grokApiKey: null,
  openrouterApiKey: null, alibabaApiKey: null, claudeCodeApiKey: null, claudeCodeAuthMode: null,
  monthlySpendLimitUsd: null, creditBalance: 0, freeCreditBalance: 0, ...overrides,
});

beforeEach(() => { providerCalls = 0; });

describe("enhanceKnowledgeContent spend gate", () => {
  it("refuses without calling the AI when a platform-billed org has no credits", async () => {
    org = baseOrg({});
    const r = await enhanceKnowledgeContent("some rough notes");
    expect(r.error).toMatch(/out of credits/);
    expect(providerCalls).toBe(0);
  });

  it("still runs for an org with its own Anthropic key, which pays the provider directly", async () => {
    org = baseOrg({ anthropicApiKey: "enc" });
    expect(await enhanceKnowledgeContent("some rough notes")).toEqual({ content: "Enhanced" });
    expect(providerCalls).toBe(1);
  });

  it("runs for a platform-billed org with credits", async () => {
    org = baseOrg({ creditBalance: 5 });
    expect(await enhanceKnowledgeContent("some rough notes")).toEqual({ content: "Enhanced" });
  });
});
