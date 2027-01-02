import { describe, it, expect, mock, beforeEach } from "bun:test";

mock.module("server-only", () => ({}));

// Billing and the spend gate must follow the key that served the request:
// chat runs on the platform Anthropic key, so a saved org key never makes it free.
let org: Record<string, unknown>;
const deductCredits = mock(async (..._args: unknown[]) => {});
const usageCreate = mock(async ({ data }: { data: Record<string, unknown> }) => ({ id: "u1", ...data }));

function baseOrg(overrides: Record<string, unknown> = {}) {
  return {
    type: 1,
    anthropicApiKey: null, openaiApiKey: null, googleApiKey: null, cohereApiKey: null,
    grokApiKey: null, openrouterApiKey: null, alibabaApiKey: null,
    claudeCodeApiKey: null, claudeCodeAuthMode: null,
    monthlySpendLimitUsd: null, creditBalance: 0, freeCreditBalance: 0,
    ...overrides,
  };
}

mock.module("@octopus/db", () => ({
  prisma: {
    organization: { findUnique: mock(async () => org) },
    aiUsage: { create: usageCreate, update: mock(async () => ({})) },
    creditTransaction: { aggregate: mock(async () => ({ _sum: { amount: 0 } })) },
    availableModel: { findMany: mock(async () => []), findFirst: mock(async () => null) },
  },
}));
mock.module("@/lib/credits", () => ({ deductCredits }));
mock.module("@/lib/ai-client", () => ({ getReviewModel: mock(async () => "claude-haiku-4-5-20251001") }));
mock.module("@/lib/ai-router", () => ({
  resolveProvider: mock(async () => "anthropic"),
  getProviderForModel: mock(async () => "anthropic"),
  createAiMessage: mock(async () => { throw new Error("not used"); }),
}));
mock.module("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      stream: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } };
        },
        finalMessage: async () => ({ usage: { input_tokens: 1000, output_tokens: 1000 } }),
      }),
    };
  },
}));

const { streamChat } = await import("@/lib/chat-stream");
const { logAiUsage } = await import("@/lib/ai-usage");
const { checkChatScope, CHAT_SPEND_ROUTE, chatSpendLimitMessage } = await import("@/lib/chat-guard");
const { getOrgSpendLimitStatus } = await import("@/lib/cost");

beforeEach(() => {
  org = baseOrg({ anthropicApiKey: "sk-ant-saved" });
  deductCredits.mockClear();
  usageCreate.mockClear();
});

describe("chat on the platform key is charged even when the org saved an Anthropic key", () => {
  it("streamChat reports the platform key and logAiUsage charges it", async () => {
    const result = await streamChat({
      orgId: "o", model: "claude-haiku-4-5-20251001", messages: [{ role: "user", content: "q" }], onDelta: () => {},
    });
    expect(result.usedOwnKey).toBe(false);

    // Same call the chat routes and the queue processor make.
    await logAiUsage({
      provider: result.provider, usedOwnKey: result.usedOwnKey, model: "claude-haiku-4-5-20251001",
      operation: "chat", ...result.usage, organizationId: "o",
    });
    expect(usageCreate.mock.calls[0][0].data.usedOwnKey).toBe(false);
    expect(deductCredits).toHaveBeenCalledTimes(1);
    expect(deductCredits.mock.calls[0][1] as number).toBeGreaterThan(0);
  });

  it("the chat scope guard's usage is charged", async () => {
    const client = {
      messages: {
        create: async () => ({ usage: { input_tokens: 1000, output_tokens: 1000 }, content: [{ type: "text", text: "ALLOW" }] }),
      },
    };
    expect(await checkChatScope(client as never, "why does my build fail", "o")).toBe(true);
    expect(deductCredits).toHaveBeenCalledTimes(1);
  });

  it("the chat spend gate blocks an org with a saved key and no credits", async () => {
    expect(await getOrgSpendLimitStatus("o", undefined, CHAT_SPEND_ROUTE)).toEqual({ blocked: true, reason: "no_credits" });
    expect(chatSpendLimitMessage("no_credits")).not.toContain("API key");
    expect(chatSpendLimitMessage("spend_limit")).not.toContain("API key");
  });

  it("the chat spend gate still passes an org with credits", async () => {
    org = baseOrg({ anthropicApiKey: "sk-ant-saved", creditBalance: 5 });
    expect(await getOrgSpendLimitStatus("o", undefined, CHAT_SPEND_ROUTE)).toEqual({ blocked: false });
  });
});

describe("reviews served by the org's own key stay unbilled", () => {
  it("review usage on the org's key is not charged", async () => {
    await logAiUsage({
      provider: "anthropic", model: "claude-haiku-4-5-20251001", operation: "review",
      inputTokens: 1000, outputTokens: 1000, organizationId: "o",
    });
    expect(usageCreate.mock.calls[0][0].data.usedOwnKey).toBe(true);
    expect(deductCredits).not.toHaveBeenCalled();
  });

  it("the review spend gate still exempts an org with its own key and no credits", async () => {
    expect(await getOrgSpendLimitStatus("o")).toEqual({ blocked: false });
    expect(await getOrgSpendLimitStatus("o", "r", { model: "claude-haiku-4-5-20251001", provider: "anthropic" })).toEqual({ blocked: false });
  });
});
