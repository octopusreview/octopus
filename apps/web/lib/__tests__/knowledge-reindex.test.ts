import { beforeEach, describe, expect, it, mock } from "bun:test";

// The admin re-index embeds only knowledge documents that have no vectors.

const stored: Record<string, number> = {};
const indexedIds: string[] = [];
let findArgs: { take?: number; cursor?: { id: string } } = {};
const docs = ["a", "b", "c"].map((id) => ({ id, title: `T-${id}`, content: "text", organizationId: "org" }));

mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: { knowledgeDocument: {
  findMany: async (args: { take: number; cursor?: { id: string } }) => {
    findArgs = args;
    const from = args.cursor ? docs.findIndex((d) => d.id === args.cursor!.id) + 1 : 0;
    return docs.slice(from, from + args.take);
  },
} } }));
mock.module("@/lib/qdrant", () => ({
  ensureKnowledgeCollection: async () => {},
  countKnowledgeDocumentChunks: async (id: string) => stored[id] ?? 0,
}));
mock.module("@/lib/knowledge-indexer", () => ({
  indexKnowledgeDocument: async (id: string) => {
    if (id === "c") throw new Error("embedding failed");
    indexedIds.push(id);
    stored[id] = 1;
  },
}));

const { POST } = await import("@/app/api/admin/knowledge/reindex/route");
const call = (body: unknown, secret = "s3cret") =>
  POST(new Request("http://localhost/api/admin/knowledge/reindex", {
    method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body),
  }) as never);

describe("admin knowledge re-index", () => {
  beforeEach(() => {
    process.env.ADMIN_API_SECRET = "s3cret";
    for (const key of Object.keys(stored)) delete stored[key];
    indexedIds.length = 0;
    stored.a = 2;
  });

  it("refuses a wrong secret and touches nothing", async () => {
    expect((await call({}, "wrong!")).status).toBe(401);
    expect(indexedIds).toEqual([]);
  });

  it("embeds only documents without vectors and reports a failure without stopping", async () => {
    const result = await (await call({})).json();
    expect(indexedIds).toEqual(["b"]);
    expect(result).toMatchObject({ checked: 3, present: 1, missing: 2, indexed: 1, failed: ["c"], nextCursor: null });
  });

  it("a dry run counts what is missing and embeds nothing", async () => {
    const result = await (await call({ dryRun: true })).json();
    expect(indexedIds).toEqual([]);
    expect(result).toMatchObject({ present: 1, missing: 2, indexed: 0, dryRun: true });
  });

  it("pages with a cursor and is a no-op on a second pass", async () => {
    const first = await (await call({ limit: 2 })).json();
    expect(first.nextCursor).toBe("b");
    await call({ limit: 2, cursor: first.nextCursor });
    expect(findArgs.cursor).toEqual({ id: "b" });
    indexedIds.length = 0;
    await call({ limit: 2 });
    expect(indexedIds).toEqual([]);
  });
});
