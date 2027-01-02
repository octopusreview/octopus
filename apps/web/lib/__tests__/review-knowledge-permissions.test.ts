import { beforeEach, describe, expect, it, mock } from "bun:test";

// Review and knowledge write actions need reviews:configure; a plain member
// may still read, but not delete/cancel reviews, start analysis or change
// knowledge documents.

let member: { role: string; scopes: string[] };
const writes: string[] = [];
const audits: Record<string, unknown>[] = [];
let foundDoc: { id: string; title: string } | null = null;
const record = (name: string) => async () => { writes.push(name); return { id: "doc", count: 1 }; };
const memberRow = () => [member];

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: "org" }) }) }));
mock.module("next/navigation", () => ({ redirect: () => { throw new Error("Unexpected redirect"); } }));
mock.module("next/cache", () => ({ revalidatePath() {} }));
mock.module("@/lib/analyzer", () => ({ analyzeRepository: async () => "analysis" }));
mock.module("@/lib/api-auth", () => ({ authenticateApiToken: async () => ({ org: { id: "org" }, user: { id: "user" } }) }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user" } }) } } }));
mock.module("@/lib/pubby", () => ({ pubby: { trigger: async () => {} } }));
mock.module("@/lib/events", () => ({ eventBus: { emit() {} } }));
mock.module("@/lib/events/bus", () => ({ eventBus: { emit() {} } }));
mock.module("@/lib/qdrant", () => ({
  deleteKnowledgeDocumentChunks: record("qdrant.knowledge"),
  deleteReviewChunksByPR: record("qdrant.review"),
  deleteDiagramChunksByPR: record("qdrant.diagram"),
}));
mock.module("@octopus/db", () => ({ prisma: {
  organizationMember: { findFirst: async () => member },
  repository: {
    findUnique: async () => ({ id: "repo", fullName: "team/project", indexStatus: "indexed", analysisStatus: "none", analyzedAt: null, organizationId: "org", organization: { members: memberRow() } }),
    updateMany: record("repository.updateMany"),
    update: record("repository.update"),
  },
  pullRequest: {
    findUnique: async () => ({ id: "pr", number: 1, title: "t", status: "reviewing", headSha: "sha", repository: { fullName: "team/project", installationId: null, provider: "github", organizationId: "org", organization: { githubInstallationId: null, members: memberRow() } } }),
    delete: record("pullRequest.delete"),
    update: record("pullRequest.update"),
    updateMany: record("pullRequest.updateMany"),
  },
  reviewIssue: { deleteMany: record("reviewIssue.deleteMany") },
  knowledgeDocument: {
    findUnique: async () => ({ id: "doc", title: "t", content: "c", organizationId: "org", deletedAt: new Date(), organization: { members: memberRow() } }),
    findFirst: async () => foundDoc,
    create: record("knowledgeDocument.create"),
    update: record("knowledgeDocument.update"),
  },
  knowledgeAuditLog: { create: record("knowledgeAuditLog.create") },
  auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); return {}; } },
} }));

const repoActions = await import("@/app/(app)/repositories/actions");
const knowledge = await import("@/app/(app)/knowledge/actions");

const form = () => { const fd = new FormData(); fd.set("title", "Rules"); fd.set("content", "Be strict."); return fd; };
const actions: [string, () => Promise<{ error?: string }>][] = [
  ["analyzeRepository", () => repoActions.analyzeRepository("repo")],
  ["deletePullRequestReview", () => repoActions.deletePullRequestReview("pr")],
  ["cancelPullRequestReview", () => repoActions.cancelPullRequestReview("pr")],
  ["createKnowledgeDocument", () => knowledge.createKnowledgeDocument({}, form())],
  ["addKnowledgeTemplate", () => knowledge.addKnowledgeTemplate("no-such-template")],
  ["updateKnowledgeDocument", () => knowledge.updateKnowledgeDocument("doc", form())],
  ["deleteKnowledgeDocument", () => knowledge.deleteKnowledgeDocument("doc")],
  ["restoreKnowledgeDocument", () => knowledge.restoreKnowledgeDocument("doc")],
  ["setKnowledgeAlwaysInclude", () => knowledge.setKnowledgeAlwaysInclude("doc", true)],
  ["cancelAnalysis", () => repoActions.cancelAnalysis("repo")],
];

describe("review and knowledge write actions require reviews:configure", () => {
  beforeEach(() => { writes.length = 0; });

  for (const [name, run] of actions) {
    it(`${name} refuses a plain member and writes nothing`, async () => {
      member = { role: "member", scopes: [] };
      expect((await run()).error).toMatch(/owners and admins/);
      expect(writes).toEqual([]);
    });

    it(`${name} passes the permission check for a member granted reviews:configure`, async () => {
      member = { role: "member", scopes: ["reviews:configure"] };
      const result = await run().catch((e: Error) => ({ error: e.message }));
      expect(result.error ?? "").not.toMatch(/owners and admins/);
    });
  }

  it("lets an admin delete a review", async () => {
    member = { role: "admin", scopes: [] };
    expect(await repoActions.deletePullRequestReview("pr")).toEqual({});
    expect(writes).toContain("pullRequest.delete");
  });

  it("records who deleted a review in the audit log", async () => {
    member = { role: "admin", scopes: [] };
    audits.length = 0;
    expect(await repoActions.deletePullRequestReview("pr")).toEqual({});
    expect(audits).toContainEqual(expect.objectContaining({
      action: "review.deleted",
      category: "review",
      actorId: "user",
      organizationId: "org",
      targetType: "pr",
      targetId: "pr",
    }));
  });
});

// The CLI reaches the same operations through its own routes.
const cliKnowledge = await import("@/app/api/cli/knowledge/route");
const cliKnowledgeDoc = await import("@/app/api/cli/knowledge/[id]/route");
const cliAnalyze = await import("@/app/api/cli/repos/[id]/analyze/route");
const req = (method: string, body?: unknown) => new Request("http://localhost/api/cli", { method, body: body ? JSON.stringify(body) : undefined }) as never;
const params = { params: Promise.resolve({ id: "doc" }) };
const cliRoutes: [string, () => Promise<Response>][] = [
  ["POST /api/cli/knowledge", () => cliKnowledge.POST(req("POST", { title: "Rules", content: "Be strict." }))],
  ["DELETE /api/cli/knowledge/[id]", () => cliKnowledgeDoc.DELETE(req("DELETE"), params)],
  ["POST /api/cli/repos/[id]/analyze", () => cliAnalyze.POST(req("POST"), params)],
];

describe("CLI review and knowledge write routes require reviews:configure", () => {
  beforeEach(() => { writes.length = 0; });

  for (const [name, run] of cliRoutes) {
    it(`${name} refuses a plain member with 403 and writes nothing`, async () => {
      member = { role: "member", scopes: [] };
      expect((await run()).status).toBe(403);
      expect(writes).toEqual([]);
    });

    it(`${name} passes the permission check for a member granted reviews:configure`, async () => {
      member = { role: "member", scopes: ["reviews:configure"] };
      const status = await run().then((r) => r.status, () => 500);
      expect(status).not.toBe(403);
    });
  }

  it("removes a deleted document's stored search data", async () => {
    member = { role: "admin", scopes: [] };
    foundDoc = { id: "doc", title: "t" };
    const response = await cliKnowledgeDoc.DELETE(req("DELETE"), params);
    foundDoc = null;
    expect(response.status).toBe(200);
    expect(writes.indexOf("qdrant.knowledge")).toBe(0);
  });
});
