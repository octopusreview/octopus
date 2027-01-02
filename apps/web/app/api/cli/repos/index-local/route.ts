import "server-only";
import { NextResponse } from "next/server";
import { prisma } from "@octopus/db";
import { authenticateApiToken } from "@/lib/api-auth";
import { writeAuditLog } from "@/lib/audit";
import { hasOrgPermission } from "@/lib/org-permissions";
import { isOrgOverSpendLimit } from "@/lib/cost";
import { normaliseRemoteUrl } from "@/app/api/cli/repos/by-remote/route";
import {
  IN_FLIGHT_WINDOW_MS,
  claimLocalIndexBatch,
  LocalIndexConflict,
  indexLocalBatch,
  markLocalIndexFailed,
  prepareRepoForLocalIndex,
  recordLocalIndexProgress,
  type LocalFile,
} from "@/lib/index-local";

/**
 * POST /api/cli/repos/index-local
 *
 * Server endpoint for `mergwell review` to index a local working tree against an
 * org when the repo isn't connected via the GitHub App / GitLab / Bitbucket
 * webhook flow. The CLI walks `git ls-files`, packs files into byte-budgeted
 * batches, and posts each batch as a separate request — one batch per HTTP
 * call so a slow embed API doesn't push the request over typical proxy timeouts
 * and so the user can see progress.
 *
 * Request fields are defined by FirstBatchBody and SubsequentBatchBody below.
 * Upload verification, generation activation and timestamp semantics are owned
 * by docs/product-analytics.md#first-successful-index.
 *
 * Hard limits to keep request size sane:
 *   - 5 MB total body (Next.js default proxy limits start to bite past this)
 *   - 200 files per batch
 *   - 100 KB per file (matches the existing skip threshold in indexer)
 *
 * Errors:
 *   - 401 unauth
 *   - 400 malformed input or invalid field values
 *   - 409 platform-managed repo, in-flight upload, stale/out-of-order batch,
 *     duplicate path or declared file-count mismatch
 *   - 412 repository identity changed before the upload could start
 *   - 500 on indexing failure — marks only the still-owned attempt failed.
 *
 * Audit log: one row per first-batch (cli.index_local_start) and one per
 * final-batch (cli.index_local_complete) so admins can see who triggered
 * indexing for which repo.
 */

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_FILES_PER_BATCH = 200;
const MAX_FILE_CONTENT_BYTES = 100_000;

type FirstBatchBody = {
  remoteUrl: string;
  defaultBranch?: string;
  totalBatches: number;
  totalFiles: number;
  batchIndex: 0;
  files: LocalFile[];
};

type SubsequentBatchBody = {
  uploadId?: string;
  repoId: string;
  totalBatches: number;
  batchIndex: number;
  files: LocalFile[];
};

type Body = FirstBatchBody | SubsequentBatchBody;

export async function POST(request: Request) {
  const auth = await authenticateApiToken(request);
  if (auth instanceof Response) return auth; // account-standing hold (403), pass through
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const member = await prisma.organizationMember.findFirst({
    where: { organizationId: auth.org.id, userId: auth.user.id, deletedAt: null },
    select: { role: true, scopes: true },
  });
  if (!member) return NextResponse.json({ error: "Organisation membership required" }, { status: 403 });
  if (!hasOrgPermission(member, "repos:manage")) return NextResponse.json({ error: "Repository management permission required" }, { status: 403 });

  const rawText = await request.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: `Batch too large (${rawText.length} bytes). Cap is ${MAX_BODY_BYTES}.` },
      { status: 413 },
    );
  }

  let body: Body;
  try {
    body = JSON.parse(rawText) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const validation = validateBatch(body);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const isFirstBatch = body.batchIndex === 0;
  const isLastBatch = body.batchIndex === body.totalBatches - 1;

  // Resolve / create repo row (first batch) or look up existing (later batches).
  let repoId: string;
  let fullName: string;
  let startedAt: number | null;
  let firstUploadId: string | undefined;
  if (isFirstBatch) {
    const first = body as FirstBatchBody;
    // Spend pre-check BEFORE prepareRepoForLocalIndex creates the row, so an
    // over-limit org doesn't materialize a phantom (failed) Repository row.
    // The post-resolution gate below still covers the mid-upload over-limit case.
    if (await isOrgOverSpendLimit(auth.org.id)) {
      return NextResponse.json({ error: "Monthly spend limit reached" }, { status: 402 });
    }
    const remote = normaliseRemoteUrl(first.remoteUrl);
    if (!remote) {
      return NextResponse.json(
        { error: "Could not parse remoteUrl into provider/owner/repo" },
        { status: 400 },
      );
    }
    const prep = await prepareRepoForLocalIndex(
      auth.org.id,
      remote.provider,
      remote.fullName,
      first.defaultBranch || "main",
      { totalBatches: first.totalBatches, totalFiles: first.totalFiles },
    );
    if (!prep.ok) {
      const message =
        prep.reason === "managed-by-platform"
          ? "This repo is connected via the platform installation. Use the dashboard to re-index it."
          : prep.reason === "repository-changed"
            ? "This repository changed while starting the upload. Refresh its connection and try again."
          : `Another local index for this repo is in-flight. Wait for it to complete or fail (status flips after ${Math.round(IN_FLIGHT_WINDOW_MS / 60_000)}min of no activity), then retry.`;
      return NextResponse.json(
        { error: message, ...("repoId" in prep ? { repoId: prep.repoId } : {}), reason: prep.reason },
        { status: prep.reason === "repository-changed" ? 412 : 409 },
      );
    }
    repoId = prep.repoId;
    firstUploadId = prep.uploadId;
    fullName = remote.fullName;
    startedAt = Date.now();
    await writeAuditLog({
      action: "cli.index_local_start",
      category: "repo",
      actorId: auth.user?.id ?? null,
      actorEmail: auth.user?.email ?? null,
      organizationId: auth.org.id,
      targetType: "repository",
      targetId: repoId,
      metadata: {
        fullName,
        provider: remote.provider,
        totalBatches: first.totalBatches,
        totalFiles: first.totalFiles,
        reIndex: prep.reIndex,
      },
    }).catch((e) => console.error("[cli.index-local] start audit failed:", e));
  } else {
    const sub = body as SubsequentBatchBody;
    const repo = await prisma.repository.findFirst({
      where: { id: sub.repoId, organizationId: auth.org.id, isActive: true },
      select: { id: true, fullName: true, indexStatus: true, updatedAt: true },
    });
    if (!repo) {
      return NextResponse.json({ error: "Repo not found or not in org" }, { status: 404 });
    }
    if (repo.indexStatus !== "indexing") {
      return NextResponse.json(
        { error: `Cannot continue: repo indexStatus is ${repo.indexStatus}` },
        { status: 409 },
      );
    }
    repoId = repo.id;
    fullName = repo.fullName;
    // Multi-batch: no reliable whole-index start across stateless batch
    // requests, so don't report a (misleading last-batch-only) duration.
    startedAt = null;
  }

  let claim: Awaited<ReturnType<typeof claimLocalIndexBatch>>;
  try {
    claim = await claimLocalIndexBatch(repoId, auth.org.id, body.batchIndex, body.totalBatches, body.files,
      isFirstBatch ? firstUploadId : (body as SubsequentBatchBody).uploadId);
  } catch (error) {
    if (error instanceof LocalIndexConflict) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }

  // Spend-limit gate — same invariant the sibling CLI review endpoints enforce.
  // Run AFTER repo resolution so that we have a repoId in hand. ALWAYS mark
  // the repo failed before returning, including on the first batch: by this
  // point `prepareRepoForLocalIndex` has already created / claimed the row at
  // indexStatus="indexing" (it runs above as part of the first-batch path),
  // so a 402 without cleanup would strand the row in the same way a
  // mid-upload 402 strands it. The CLI's retry loop and the dashboard's
  // re-index UI both rely on indexStatus="failed" to allow user-driven
  // recovery; "indexing" is treated as "in flight, do not touch."
  if (await isOrgOverSpendLimit(auth.org.id)) {
    await markLocalIndexFailed(repoId, claim).catch((e) =>
      console.error("[cli.index-local] failed to mark repo failed on 402:", e),
    );
    return NextResponse.json({ error: "Monthly spend limit reached" }, { status: 402 });
  }

  try {
    const result = await indexLocalBatch(repoId, fullName, auth.org.id, body.files, claim);
    await recordLocalIndexProgress(
      repoId,
      startedAt,
      {
        indexedFiles: result.indexedInBatch,
        totalChunks: result.chunksInBatch,
        totalVectors: result.chunksInBatch,
        ...(isFirstBatch ? { totalFiles: (body as FirstBatchBody).totalFiles } : {}),
      },
      isLastBatch,
      claim,
    );

    if (isLastBatch) {
      await writeAuditLog({
        action: "cli.index_local_complete",
        category: "repo",
        actorId: auth.user?.id ?? null,
        actorEmail: auth.user?.email ?? null,
        organizationId: auth.org.id,
        targetType: "repository",
        targetId: repoId,
        metadata: { fullName, totalBatches: body.totalBatches },
      }).catch((e) => console.error("[cli.index-local] complete audit failed:", e));
    }

    return NextResponse.json({
      repoId,
      uploadId: claim.upload.id,
      batchIndex: body.batchIndex,
      indexedInBatch: result.indexedInBatch,
      skippedInBatch: result.skippedInBatch,
      chunksInBatch: result.chunksInBatch,
      done: isLastBatch,
    });
  } catch (e) {
    await markLocalIndexFailed(repoId, claim).catch(() => {});
    const detail = e instanceof Error ? e.message : String(e);
    console.error(`[cli.index-local] batch ${body.batchIndex}/${body.totalBatches} for ${fullName} failed:`, detail);
    const isProd = process.env.NODE_ENV === "production";
    return NextResponse.json(
      { error: isProd ? "Indexing batch failed" : `Indexing batch failed: ${detail}` },
      { status: 500 },
    );
  }
}

function validateBatch(body: Body): { ok: true } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Empty body" };
  if (!Number.isSafeInteger(body.batchIndex) || body.batchIndex < 0) {
    return { ok: false, error: "batchIndex must be a non-negative integer" };
  }
  if (!Number.isSafeInteger(body.totalBatches) || body.totalBatches < 1) {
    return { ok: false, error: "totalBatches must be a positive integer" };
  }
  if (body.batchIndex >= body.totalBatches) {
    return { ok: false, error: "batchIndex must be < totalBatches" };
  }
  if (!Array.isArray(body.files) || body.files.length === 0) {
    return { ok: false, error: "files must be a non-empty array" };
  }
  if (body.files.length > MAX_FILES_PER_BATCH) {
    return { ok: false, error: `Too many files in batch (cap ${MAX_FILES_PER_BATCH})` };
  }
  for (const f of body.files) {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string") {
      return { ok: false, error: "each file must be { path: string, content: string }" };
    }
    if (f.content.length > MAX_FILE_CONTENT_BYTES) {
      return { ok: false, error: `file ${f.path} exceeds per-file cap of ${MAX_FILE_CONTENT_BYTES}` };
    }
  }
  if (body.batchIndex === 0) {
    const first = body as FirstBatchBody;
    if (typeof first.remoteUrl !== "string" || !first.remoteUrl.trim()) {
      return { ok: false, error: "first batch must include remoteUrl" };
    }
    if (!Number.isSafeInteger(first.totalFiles) || first.totalFiles < 1) {
      return { ok: false, error: "first batch must include totalFiles" };
    }
  } else {
    const sub = body as SubsequentBatchBody;
    if (sub.uploadId !== undefined && (typeof sub.uploadId !== "string" || !sub.uploadId)) {
      return { ok: false, error: "uploadId must be a non-empty string" };
    }
    if (typeof sub.repoId !== "string" || !sub.repoId.trim()) {
      return { ok: false, error: "subsequent batches must include repoId" };
    }
  }
  return { ok: true };
}

