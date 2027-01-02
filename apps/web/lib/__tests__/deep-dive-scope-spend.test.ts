import { beforeEach, describe, expect, it, mock } from "bun:test";

let blocked: boolean;
let aiCalls: number;
let created: Array<Record<string, unknown>>;

mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user_1" } }) } } }));
mock.module("@/lib/cost", () => ({
  getOrgSpendLimitStatus: async () => (blocked ? { blocked: true, reason: "no_credits" } : { blocked: false }),
}));
mock.module("@/lib/ai-client", () => ({ getReviewModel: async () => "claude-test" }));
mock.module("@/lib/ai-usage", () => ({ logAiUsage: () => {} }));
mock.module("@/lib/ai-router", () => ({
  createAiMessage: async () => {
    aiCalls++;
    return { text: '{"verdict":"safe"}', model: "claude-test", provider: "anthropic", usage: { inputTokens: 1, outputTokens: 1 } };
  },
}));
mock.module("@octopus/package-analyzer", () => ({
  fetchPackageSource: async () => ({
    name: "left-pad", version: "1.0.0", files: [{ path: "index.js", size: 1, content: "x" }],
    totalSize: 1, truncated: false, packageJson: {},
  }),
}));
mock.module("@octopus/db", () => ({
  prisma: {
    organizationMember: { findFirst: async () => ({ organizationId: "org_1" }) },
    packageDeepDive: {
      count: async () => 0,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: "dd_1" };
      },
    },
    // Only analysis_own belongs to org_1.
    packageAnalysis: {
      findFirst: async ({ where }: { where: { id: string; organizationId: string } }) =>
        where.id === "analysis_own" && where.organizationId === "org_1" ? { id: "analysis_own" } : null,
    },
  },
}));

const { POST } = await import("@/app/api/analyze-deps/deep-dive/route");
const call = (body: unknown) =>
  POST(new Request("https://app.test", { method: "POST", body: JSON.stringify(body) }) as never);

beforeEach(() => {
  blocked = false;
  aiCalls = 0;
  created = [];
});

describe("POST /api/analyze-deps/deep-dive", () => {
  it("refuses an analysisId from another organization", async () => {
    expect((await call({ packageName: "left-pad", analysisId: "analysis_other" })).status).toBe(404);
    expect(aiCalls).toBe(0);
    expect(created).toHaveLength(0);
  });

  it("links a deep dive to the organization's own analysis", async () => {
    expect((await call({ packageName: "left-pad", analysisId: "analysis_own" })).status).toBe(200);
    expect(created[0].analysisId).toBe("analysis_own");
  });

  it("does not call the AI when the spend gate blocks", async () => {
    blocked = true;
    expect((await call({ packageName: "left-pad" })).status).toBe(402);
    expect(aiCalls).toBe(0);
  });
});
