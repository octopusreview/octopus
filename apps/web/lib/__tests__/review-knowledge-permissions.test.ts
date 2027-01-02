import { beforeEach, describe, expect, it, mock } from "bun:test";

// Review and knowledge write actions need reviews:configure; a plain member
// may still read, but not delete/cancel reviews, start analysis or change
// knowledge documents.

let member: { role: string; scopes: string[] };
const writes: string[] = [];
const record = (name: string) => async () => { writes.push(name); return { id: "doc", count: 1 }; };
const memberRow = () => [member];

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: "org" }) }) }));
mock.module("next/navigation", () => ({ redirect: () => { throw new Error("Unexpected redirect"); } }));
mock.module("next/cache", () => ({ revalidatePath() {} }));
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
    findFirst: async () => null,
    create: record("knowledgeDocument.create"),
    update: record("knowledgeDocument.update"),
  },
  knowledgeAuditLog: { create: record("knowledgeAuditLog.create") },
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
});
