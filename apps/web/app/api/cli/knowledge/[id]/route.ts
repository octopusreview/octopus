import { deleteKnowledgeDocumentChunks } from "@/lib/qdrant";
import { hasOrgPermission } from "@/lib/org-permissions";
import { authenticateApiToken } from "@/lib/api-auth";
import { prisma } from "@octopus/db";
import { NextRequest } from "next/server";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const result = await authenticateApiToken(request);
  if (result instanceof Response) return result; // account-standing hold (403), pass through
  if (!result) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const member = await prisma.organizationMember.findFirst({
    where: { organizationId: result.org.id, userId: result.user.id, deletedAt: null },
    select: { role: true, scopes: true },
  });
  if (!member || !hasOrgPermission(member, "reviews:configure")) {
    return Response.json({ error: "Only organization owners and admins can change knowledge documents." }, { status: 403 });
  }

  const { id } = await params;

  const doc = await prisma.knowledgeDocument.findFirst({
    where: { id, organizationId: result.org.id, deletedAt: null },
  });

  if (!doc) {
    return Response.json({ error: "Document not found" }, { status: 404 });
  }

  // Same order as the web action: stored search data goes first, so a deleted document cannot be retrieved.
  await deleteKnowledgeDocumentChunks(id);

  // Soft delete
  await prisma.knowledgeDocument.update({
    where: { id },
    data: { deletedAt: new Date(), deletedById: result.user.id },
  });

  await prisma.knowledgeAuditLog.create({
    data: {
      action: "deleted",
      details: "Deleted via CLI",
      documentId: id,
      userId: result.user.id,
      organizationId: result.org.id,
    },
  });

  return Response.json({ message: "Document deleted" });
}
