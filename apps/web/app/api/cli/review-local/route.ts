import "server-only";
import { withExternalReviewActivity } from "@/lib/external-review-activity";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { authenticateApiToken } from "@/lib/api-auth";
import { generateBareLocalReview, ReviewConfigError } from "@/lib/review-core";
import { AiProviderFailure, safeErrorDetails } from "@/lib/provider-failure";
import { embeddingConfigAdvice } from "@/lib/embedding-error";
import { isOrgOverSpendLimit } from "@/lib/cost";
import { writeAuditLog } from "@/lib/audit";
import { resolveReviewModel } from "@/lib/review-routing";
import { getProviderForModel } from "@/lib/ai-router";
import { MAX_LOCAL_REVIEW_DIFF_BYTES } from "@/lib/cli-limits";

/**
 * POST /api/cli/review-local
 *
 * Bare-mode local review for `mergwell review` when the repo isn't (yet)
 * connected to Mergwell. Same LLM call + findings parser as the
 * canonical `/api/cli/repos/[id]/local-review`, but without:
 *
 *   - vector context search (needs an indexed repo)
 *   - repo-level review config (uses org defaults)
 *   - two-pass validation / conflict detection (need repo history)
 *
 * Quality is materially worse than the with-context path — that's the
 * trade-off. The CLI surfaces this to the user with a one-line note.
 *
 * Still gates on isOrgOverSpendLimit so a token can't run unlimited
 * paid reviews after the org has exceeded its cap. ai_usage rows get
 * the same `local-review` operation tag as the context-aware path so
 * billing/reporting groups them together.
 */
const MAX_DIFF_BYTES = MAX_LOCAL_REVIEW_DIFF_BYTES;

type Body = {
  diff?: string;
  title?: string;
  author?: string;
  /**
   * Optional model id the CLI passes from the wizard's saved config so the
   * server honours per-machine choices (eg. "ollama:qwen2.5-coder:32b"). Falls
   * back to the org default when absent.
   */
  model?: string;
};

export async function POST(request: Request) {
  const auth = await authenticateApiToken(request);
  if (auth instanceof Response) return auth; // account-standing hold (403), pass through
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as Body;
  if (typeof body.diff !== "string" || body.diff.length === 0) {
    return NextResponse.json({ error: "diff is required" }, { status: 400 });
  }
  if (body.diff.length > MAX_DIFF_BYTES) {
    return NextResponse.json(
      { error: `Diff too large (max ${MAX_DIFF_BYTES} bytes)` },
      { status: 413 },
    );
  }

  const diff = body.diff;
  // Gate on the model that will actually run, not the org default.
  const model = await resolveReviewModel({ orgId: auth.org.id, modelOverride: typeof body.model === "string" ? body.model : undefined, diff });
  if (await isOrgOverSpendLimit(auth.org.id, undefined, { model, provider: await getProviderForModel(model) })) {
    return NextResponse.json({ error: "Monthly spend limit reached" }, { status: 402 });
  }

  return withExternalReviewActivity({
    source: "cli_local", organizationId: auth.org.id, repositoryId: null,
  }, async () => {
    try {
      const result = await generateBareLocalReview({
        diff,
        orgId: auth.org.id,
        title: body.title,
        author: body.author,
        modelOverride: model,
      });

      // Audit each CLI review so admins have visibility into who's running
      // what against the server (powering /settings/cli-usage). Best-effort —
      // never block the response on the audit write.
      const reqHeaders = await headers();
      await writeAuditLog({
        action: "cli.review_local",
        category: "review",
        actorId: auth.user?.id ?? null,
        actorEmail: auth.user?.email ?? null,
        organizationId: auth.org.id,
        targetType: "local-diff",
        metadata: {
          mode: "bare",
          diffBytes: diff.length,
          findingCount: result.findings.length,
          model: result.model,
          title: body.title ?? null,
        },
        ipAddress: reqHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
        userAgent: reqHeaders.get("user-agent") ?? null,
      }).catch((e) => console.error("[review-local] audit log failed:", e));

      return NextResponse.json({
        findings: result.findings,
        summary: result.summary,
        model: result.model,
        usage: result.usage,
        bareMode: true,
      });
    } catch (err) {
      console.error("[review-local] Review generation failed:", safeErrorDetails(err instanceof AiProviderFailure
        ? err.details : err));
      // Recoverable config error — the message is safe to surface in
      // production because it tells the user how to fix the problem
      // (set an API key / pick a different model) without leaking
      // internal context. Return 422 so the CLI can distinguish from
      // generic 500s.
      if (err instanceof ReviewConfigError) {
        return NextResponse.json({ error: err.message }, { status: 422 });
      }
      return NextResponse.json({ error: (process.env.NODE_ENV === "development" && embeddingConfigAdvice(err))
        || "Review generation failed" }, { status: 500 });
    }
  });
}
