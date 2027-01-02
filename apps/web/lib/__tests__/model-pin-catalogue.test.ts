import { describe, it, expect, mock, beforeEach } from "bun:test";

mock.module("server-only", () => ({}));

// A saved org or repository model pin runs, and can be saved, only if it is an active catalogue model.
type Row = { modelId: string; isActive: boolean; isPlatformDefault?: boolean; category?: string };
let catalogue: Row[] = [];
let orgPin: string | null = null;
let repoPin: string | null = null;
const orgUpdates: unknown[] = [];
const repoUpdates: unknown[] = [];

mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: "org_1" }) }) }));
mock.module("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user_1" } }) } } }));
mock.module("@octopus/db", () => ({ prisma: {
  availableModel: {
    findFirst: async ({ where }: { where: { modelId?: string; isActive?: boolean; isPlatformDefault?: boolean; category?: string } }) =>
      catalogue.find((m) => (where.modelId === undefined || m.modelId === where.modelId) && (where.isActive === undefined || m.isActive === where.isActive)
        && (where.isPlatformDefault === undefined || !!m.isPlatformDefault === where.isPlatformDefault) && (where.category === undefined || m.category === where.category)) ?? null,
  },
  organization: { findUnique: async () => ({ defaultModelId: orgPin }), update: async (args: unknown) => { orgUpdates.push(args); } },
  repository: {
    findUnique: async ({ select }: { select: Record<string, unknown> }) => select.organization
      ? { id: "repo_1", organization: { members: [{ role: "owner", scopes: [] }] } }
      : { reviewModelId: repoPin },
    update: async (args: unknown) => { repoUpdates.push(args); },
  },
  organizationMember: { findFirst: async () => ({ role: "owner", scopes: [] }) },
} }));

const { resolveReviewModelPin } = await import("@/lib/ai-client");
const { updateDefaultModels } = await import("@/app/(app)/actions");
const { updateRepoModels } = await import("@/app/(app)/repositories/actions");

const form = (model: string) => { const f = new FormData(); f.set("defaultModelId", model); f.set("defaultEmbedModelId", ""); f.set("reviewEffort", ""); return f; };

beforeEach(() => {
  catalogue = [
    { modelId: "claude-platform-default", isActive: true, isPlatformDefault: true, category: "llm" },
    { modelId: "gpt-own-key-model", isActive: true, category: "llm" },
    { modelId: "ollama:qwen-admin-pulled", isActive: true, category: "llm" },
    { modelId: "claude-retired", isActive: false, category: "llm" },
  ];
  orgPin = null; repoPin = null; orgUpdates.length = 0; repoUpdates.length = 0;
});

describe("resolveReviewModelPin", () => {
  it("keeps catalogue pins, including an admin-added Ollama model", async () => {
    orgPin = "gpt-own-key-model";
    expect(await resolveReviewModelPin("org_1")).toEqual({ model: "gpt-own-key-model", pinned: true });
    repoPin = "ollama:qwen-admin-pulled";
    expect(await resolveReviewModelPin("org_1", "repo_1")).toEqual({ model: "ollama:qwen-admin-pulled", pinned: true });
  });

  it("falls back at read time when a stored pin is outside the catalogue or inactive", async () => {
    orgPin = "opencode:not-in-catalogue";
    expect(await resolveReviewModelPin("org_1")).toEqual({ model: "claude-platform-default", pinned: false });
    orgPin = "gpt-own-key-model"; repoPin = "claude-retired";
    expect(await resolveReviewModelPin("org_1", "repo_1")).toEqual({ model: "gpt-own-key-model", pinned: true });
  });
});

describe("saving model pins", () => {
  it("refuses an org default outside the catalogue and saves a catalogue one", async () => {
    expect(await updateDefaultModels({}, form("acp:not-in-catalogue"))).toEqual({ error: "Invalid model selection." });
    expect(orgUpdates).toHaveLength(0);
    expect(await updateDefaultModels({}, form("ollama:qwen-admin-pulled"))).toEqual({ success: true });
    expect(orgUpdates).toHaveLength(1);
  });

  it("refuses a repository pin outside the catalogue and still allows clearing it", async () => {
    expect(await updateRepoModels("repo_1", "claude-undated-alias", null)).toEqual({ error: "Invalid model selection." });
    expect(repoUpdates).toHaveLength(0);
    expect((await updateRepoModels("repo_1", null, null)).error).toBeUndefined();
    expect((await updateRepoModels("repo_1", "gpt-own-key-model", null)).error).toBeUndefined();
    expect(repoUpdates).toHaveLength(2);
  });
});
