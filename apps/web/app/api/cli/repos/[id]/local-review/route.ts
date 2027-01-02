import "server-only";
import { withExternalReviewActivity } from "@/lib/external-review-activity";
import { authenticateApiToken } from "@/lib/api-auth";
import { prisma } from "@octopus/db";
import { generateLocalReview, ReviewConfigError } from "@/lib/review-core";
import { AiProviderFailure, safeErrorDetails } from "@/lib/provider-failure";
import { embeddingConfigAdvice } from "@/lib/embedding-error";
import { isOrgOverSpendLimit } from "@/lib/cost";
import { writeAuditLog } from "@/lib/audit";
import { resolveReviewModel } from "@/lib/review-routing";
import { getProviderForModel } from "@/lib/ai-router";
import { MAX_LOCAL_REVIEW_DIFF_BYTES } from "@/lib/cli-limits";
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

  const { id } = await params;

  const repo = await prisma.repository.findFirst({
    where: { id, organizationId: result.org.id, isActive: true },
  });

  if (!repo) {
    return Response.json({ error: "Repository not found" }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { diff, title, author, fileTree, model } = body as {
    diff?: string;
    title?: string;
    author?: string;
    fileTree?: string[];
    /** Optional per-machine model override sent by `mergwell review`. */
    model?: string;
  };

  if (!diff || typeof diff !== "string") {
    return Response.json({ error: "Missing or invalid 'diff' field" }, { status: 400 });
  }

  if (diff.length > MAX_LOCAL_REVIEW_DIFF_BYTES) {
    return Response.json(
      { error: `Diff too large (max ${MAX_LOCAL_REVIEW_DIFF_BYTES} bytes)` },
      { status: 413 },
    );
  }

  // Gate on the model that will actually run (override, repo pin or downshift), not the org default.
  const reviewModel = await resolveReviewModel({ orgId: result.org.id, repoId: repo.id, modelOverride: typeof model === "string" ? model : undefined, diff });
  if (await isOrgOverSpendLimit(result.org.id, repo.id, { model: reviewModel, provider: await getProviderForModel(reviewModel) })) {
    return Response.json({ error: "Monthly spend limit reached" }, { status: 402 });
  }

  return withExternalReviewActivity({
    source: "cli_repo", organizationId: result.org.id, repositoryId: repo.id,
  }, async () => {
    try {
      const reviewResult = await generateLocalReview({
        diff,
        repoId: repo.id,
        orgId: result.org.id,
        title: typeof title === "string" ? title : undefined,
        author: typeof author === "string" ? author : undefined,
        fileTree: Array.isArray(fileTree) ? fileTree : undefined,
        modelOverride: reviewModel,
      });

      // Audit each CLI review (mirrors /api/cli/review-local). Powers
      // /settings/cli-usage. Best-effort, never blocks the response.
      await writeAuditLog({
        action: "cli.review_local",
        category: "review",
        actorId: result.user?.id ?? null,
        actorEmail: result.user?.email ?? null,
        organizationId: result.org.id,
        targetType: "Repository",
        targetId: repo.id,
        metadata: {
          mode: "with-context",
          diffBytes: diff.length,
          findingCount: reviewResult.findings.length,
          model: reviewResult.model,
          repoFullName: repo.fullName,
          title: typeof title === "string" ? title : null,
        },
        ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
        userAgent: request.headers.get("user-agent") ?? null,
      }).catch((e) => console.error("[local-review] audit log failed:", e));

      return Response.json({
        findings: reviewResult.findings,
        summary: reviewResult.summary,
        model: reviewResult.model,
        usage: reviewResult.usage,
      });
    } catch (err) {
      console.error("[local-review] Review generation failed:", safeErrorDetails(err instanceof AiProviderFailure
        ? err.details : err));
      if (err instanceof ReviewConfigError) {
        // Safe-to-surface actionable message; 422 lets the CLI handle this
        // case distinctly from generic 500s.
        return Response.json({ error: err.message }, { status: 422 });
      }
      return Response.json({ error: (process.env.NODE_ENV === "development" && embeddingConfigAdvice(err))
        || "Review generation failed" }, { status: 500 });
    }
  });
}
