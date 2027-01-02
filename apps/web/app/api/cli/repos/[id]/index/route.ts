import "server-only";
import { randomUUID } from "node:crypto";
import { createAbortController } from "@/lib/indexing-abort";
import { authenticateApiToken } from "@/lib/api-auth";
import { prisma } from "@octopus/db";
import { hasOrgPermission } from "@/lib/org-permissions";
import { runIndexingInBackground } from "@/lib/indexing-runner";
import { NextRequest } from "next/server";

export async function POST(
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
  if (!hasOrgPermission(member, "repos:manage")) {
    return Response.json({ error: "Repository management permission required" }, { status: 403 });
  }

  const { id } = await params;

  const repo = await prisma.repository.findFirst({
    where: { id, organizationId: result.org.id, isActive: true, dismissedAt: null },
  });

  if (!repo) {
    return Response.json({ error: "Repository not found" }, { status: 404 });
  }

  if (repo.indexStatus === "indexing") {
    return Response.json({ error: "Indexing already in progress" }, { status: 409 });
  }

  if (!repo.installationId) {
    return Response.json({ error: "Repository has no installation ID" }, { status: 400 });
  }

  // Mark indexing in-progress synchronously so the CLI's status poll observes
  // the transition, then hand off to the SAME canonical background runner the
  // web path uses. It persists the terminal status plus all stats (counts,
  // contributors, duration, resolved default branch) and generates the repo
  // summary/purpose — so a CLI-triggered index leaves the repo in the exact
  // same shape as a web-triggered one. A fresh AbortController + a no-op log
  // sink are fine here: the CLI polls status rather than subscribing to the
  // pubby channel (its events simply have no listener).
  const indexAttemptId = randomUUID();
  const claim = await prisma.repository.updateMany({
    where: { id: repo.id, organizationId: result.org.id, isActive: true, dismissedAt: null, indexStatus: repo.indexStatus, indexedAt: repo.indexedAt },
    data: { indexStatus: "indexing", indexAttemptId },
  });
  if (!claim.count) {
    return Response.json({ error: "Repository state changed or work is already in progress" }, { status: 409 });
  }

  runIndexingInBackground(
    repo.id,
    repo.fullName,
    repo.defaultBranch,
    result.org.id,
    repo.installationId,
    `repo-index-${repo.id}`,
    () => {},
    createAbortController(indexAttemptId),
    indexAttemptId,
    repo.provider,
  );

  return Response.json({ message: "Indexing started", repoId: repo.id });
}
