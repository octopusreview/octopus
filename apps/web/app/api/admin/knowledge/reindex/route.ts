import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@octopus/db";
import { isAdminApiAuthorized } from "@/lib/admin-auth";
import { indexKnowledgeDocument } from "@/lib/knowledge-indexer";
import { countKnowledgeDocumentChunks, ensureKnowledgeCollection } from "@/lib/qdrant";

// Re-embeds knowledge documents that have no vectors in the search store, for
// example after the store was rebuilt. Safe to repeat: documents that already
// have vectors are skipped. Call again with nextCursor until it is null.
export async function POST(request: NextRequest) {
  if (!isAdminApiAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body?.limit) || 25, 1), 100);
  const cursor = typeof body?.cursor === "string" ? body.cursor : undefined;
  const dryRun = body?.dryRun === true;

  await ensureKnowledgeCollection();
  const docs = await prisma.knowledgeDocument.findMany({
    where: { deletedAt: null, status: "ready", organization: { deletedAt: null } },
    orderBy: { id: "asc" },
    take: limit,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: { id: true, title: true, content: true, organizationId: true },
  });

  let present = 0;
  let missing = 0;
  let indexed = 0;
  const failed: string[] = [];
  for (const doc of docs) {
    try {
      if ((await countKnowledgeDocumentChunks(doc.id)) > 0) {
        present++;
        continue;
      }
      missing++;
      if (dryRun) continue;
      await indexKnowledgeDocument(doc.id, doc.organizationId, doc.title, doc.content);
      indexed++;
    } catch (err) {
      console.error(`[knowledge-reindex] ${doc.id} failed:`, err instanceof Error ? err.message : err);
      failed.push(doc.id);
    }
  }

  return NextResponse.json({
    checked: docs.length,
    present,
    missing,
    indexed,
    failed,
    nextCursor: docs.length === limit ? docs[docs.length - 1].id : null,
    dryRun,
  });
}
