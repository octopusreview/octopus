import { describe, it, expect, mock, beforeEach } from "bun:test";

mock.module("server-only", () => ({}));

// A CLI-supplied review model is honoured only when it is an active, priced catalogue model,
// and the spend gate is asked about the model that will actually run.
type Row = { modelId: string; provider: string; isActive: boolean; inputPrice: number; outputPrice: number };
let catalogue: Row[] = [];
let org: Record<string, unknown>;
const generated: Array<string | undefined> = [];

mock.module("@octopus/db", () => ({ prisma: {
  availableModel: {
    findFirst: async ({ where }: { where: { modelId?: string; isActive?: boolean; isPlatformDefault?: boolean } }) =>
      catalogue.find((m) => (where.modelId === undefined || m.modelId === where.modelId) && (where.isActive === undefined || m.isActive === where.isActive) && !where.isPlatformDefault) ?? null,
    findMany: async () => catalogue,
  },
  organization: { findUnique: async () => org },
  repository: { findUnique: async () => null },
  creditTransaction: { aggregate: async () => ({ _sum: { amount: 0 } }) },
} }));
mock.module("@/lib/api-auth", () => ({ authenticateApiToken: async () => ({ org: { id: "org_1" }, user: null }) }));
mock.module("@/lib/audit", () => ({ writeAuditLog: async () => {} }));
mock.module("@/lib/external-review-activity", () => ({ withExternalReviewActivity: async (_i: unknown, fn: () => Promise<Response>) => fn() }));
mock.module("next/headers", () => ({ headers: async () => new Headers() }));
const review = async ({ modelOverride }: { modelOverride?: string }) => {
  generated.push(modelOverride);
  return { findings: [], summary: "ok", model: modelOverride, usage: {} };
};
mock.module("@/lib/review-core", () => ({ ReviewConfigError: class extends Error {}, generateBareLocalReview: review, generateLocalReview: review }));

const { resolveReviewModel } = await import("@/lib/review-routing");
const { NextRequest } = await import("next/server");
const bare = await import("../../app/api/cli/review-local/route");

const DIFF = "diff --git a/src/a.ts b/src/a.ts\n" + Array.from({ length: 30 }, (_, i) => `+line ${i}`).join("\n")
  + "\ndiff --git a/src/b.ts b/src/b.ts\n" + Array.from({ length: 30 }, (_, i) => `+line ${i}`).join("\n");
const row = (modelId: string, provider: string, isActive = true): Row => ({ modelId, provider, isActive, inputPrice: 1, outputPrice: 2 });
const post = (model: string) => bare.POST(new NextRequest("http://localhost/api/cli/review-local", { method: "POST", body: JSON.stringify({ diff: DIFF, model }) }));

beforeEach(() => {
  catalogue = [row("claude-sonnet-5", "anthropic"), row("gpt-fixture-paid", "openai"), row("claude-retired", "anthropic", false)];
  org = {
    type: 1, defaultModelId: "claude-sonnet-5", anthropicApiKey: "enc", openaiApiKey: null, googleApiKey: null, cohereApiKey: null,
    grokApiKey: null, openrouterApiKey: null, alibabaApiKey: null, claudeCodeApiKey: null, claudeCodeAuthMode: null,
    monthlySpendLimitUsd: null, creditBalance: 0, freeCreditBalance: 0,
  };
  generated.length = 0;
});

describe("resolveReviewModel override", () => {
  it("accepts an active catalogue model", async () => {
    expect(await resolveReviewModel({ orgId: "org_1", modelOverride: "gpt-fixture-paid", diff: DIFF })).toBe("gpt-fixture-paid");
  });

  it("uses the org's configured model for an id outside the catalogue or an inactive one", async () => {
    expect(await resolveReviewModel({ orgId: "org_1", modelOverride: "claude-not-in-catalogue", diff: DIFF })).toBe("claude-sonnet-5");
    expect(await resolveReviewModel({ orgId: "org_1", modelOverride: "claude-retired", diff: DIFF })).toBe("claude-sonnet-5");
  });
});

describe("POST /api/cli/review-local", () => {
  it("gates on the override's provider: an org keyed only for its default provider is refused a platform-paid override without credits", async () => {
    const res = await post("gpt-fixture-paid");
    expect(res.status).toBe(402);
    expect(generated).toEqual([]);
  });

  it("runs an unknown override on the org's configured model instead", async () => {
    const res = await post("claude-not-in-catalogue");
    expect(res.status).toBe(200);
    expect(generated).toEqual(["claude-sonnet-5"]);
  });
});
