import "server-only";
import { withExternalReviewActivity } from "@/lib/external-review-activity";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { runRepositoryIndex } from "@/lib/repository-index-completion";
import { authenticateApiToken } from "@/lib/api-auth";
import { prisma } from "@octopus/db";
import { generateLocalReview } from "@/lib/review-core";
import { isOrgOverSpendLimit } from "@/lib/cost";
import { AiProviderFailure, safeErrorDetails } from "@/lib/provider-failure";
import { ORG_TYPE } from "@/lib/org-types";
import { fetchOpenPr, getFileContent, getPullRequestDiff, getRepositoryTree } from "@/lib/github";
import { truncateDiff } from "@/lib/diff-truncate";
import { applyIgnoreFiles, NOTHING_TO_REVIEW } from "@/lib/octopus-ignore";
import { eventBus } from "@/lib/events/bus";
import { enqueue } from "@/lib/queue";
import { prepareCommunityReviewJob } from "@/lib/community-review-enqueue";
import { persistCommunityReviewToPR, CommunityRepositoryChangedError } from "@/lib/community-pr-persist";
import { encryptString } from "@/lib/crypto";
import { NextRequest } from "next/server";
import { mergwellEnv } from "@/lib/env-name";

const GITHUB_API = "https://api.github.com";
const COMMUNITY_JOB_TTL_HOURS = 25;
const COMMUNITY_DAILY_LIMIT_ALL_OWNERS = 100;
const MAX_DIFF_CHARS = 500_000;

const LOG = (msg: string, ...rest: unknown[]) =>
  console.log(`[github-action] ${msg}`, ...rest);
const ERR = (msg: string, ...rest: unknown[]) =>
  console.error(`[github-action] ${msg}`, ...rest);

// ─── Community org helpers ──────────────────────────────────────────────────

async function fetchGitHubRepoInfo(
  githubToken: string,
  owner: string,
  repo: string,
): Promise<{ id: number; defaultBranch: string; isPrivate: boolean; fullName: string } | null> {
  const res = await fetch(`${GITHUB_API}/repos/${owner}/${repo}`, {
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return {
    id: data.id,
    defaultBranch: data.default_branch,
    isPrivate: data.private,
    fullName: data.full_name,
  };
}

/** Returns null when the slug belongs to an organization this bot did not create; that one is never converted. */
async function getOrCreateCommunityOrg(githubOwner: string) {
  const slug = `community-${githubOwner.toLowerCase()}`;
  const org = await prisma.organization.upsert({
    where: { slug },
    create: {
      creationSource: "community_bot",
      name: `${githubOwner} (Community)`,
      slug,
      type: ORG_TYPE.COMMUNITY,
      freeCreditBalance: 0,
    },
    update: {},
    include: { _count: { select: { members: true } } },
  });
  // Bot orgs made before creationSource existed have it unset; they never have members.
  const madeByBot = org.creationSource === "community_bot" || (org.creationSource === null && org._count.members === 0);
  return org.type === ORG_TYPE.COMMUNITY && madeByBot ? org : null;
}

/** Without orgId: community reviews across all owners. */
async function getCommunityReviewCountToday(orgId?: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  return prisma.aiUsage.count({
    where: {
      ...(orgId ? { organizationId: orgId } : {}),
      operation: "community-review",
      createdAt: { gte: startOfDay },
    },
  });
}

// ─── Main handler ───────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  // Validate action secret (when configured)
  const actionSecret = mergwellEnv("ACTION_SECRET");
  if (actionSecret) {
    const headerSecret = request.headers.get("x-octopus-action-secret");
    const provided = Buffer.from(headerSecret ?? "");
    const expected = Buffer.from(actionSecret);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let {
    prTitle,
    prAuthor,
    baseBranch,
    diff,
  } = body as { prTitle?: string; prAuthor?: string; baseBranch?: string; diff?: string };
  const {
    owner,
    repo: repoName,
    prNumber,
    headSha,
    githubToken,
    forceReindex,
    reindexThresholdHours,
  } = body as {
    owner?: string;
    repo?: string;
    prNumber?: number;
    prTitle?: string;
    prAuthor?: string;
    headSha?: string;
    baseBranch?: string;
    diff?: string;
    githubToken?: string;
    forceReindex?: boolean;
    reindexThresholdHours?: number;
  };

  if (!owner || !repoName || !diff || !githubToken) {
    return Response.json(
      { error: "Missing required fields: owner, repo, diff, githubToken" },
      { status: 400 },
    );
  }

  if (typeof diff !== "string" || diff.length > MAX_DIFF_CHARS) {
    return Response.json({ error: "Diff too large (max 500KB)" }, { status: 413 });
  }

  // ── Dual auth ─────────────────────────────────────────────────────────────

  const apiAuth = await authenticateApiToken(request);
  if (apiAuth instanceof Response) return apiAuth; // account-standing hold (403), pass through
  const hasAuthHeader = request.headers.get("authorization")?.startsWith("Bearer ") ?? false;
  let orgId: string;
  let isCommunityMode = false;
  let communityDailyLimit = 5;

  if (apiAuth) {
    orgId = apiAuth.org.id;
  } else if (hasAuthHeader) {
    return Response.json(
      { error: "Invalid or expired octopus-api-key" },
      { status: 401 },
    );
  } else {
    const repoInfo = await fetchGitHubRepoInfo(githubToken, owner, repoName);
    if (!repoInfo) {
      return Response.json(
        { error: "Failed to fetch repository info. Check that the GitHub token is valid." },
        { status: 401 },
      );
    }
    if (repoInfo.isPrivate) {
      return Response.json(
        { error: "Private repos require octopus-api-key" },
        { status: 401 },
      );
    }
    // Community mode reviews what GitHub says is the open pull request at that head, not what the body says.
    const pr = typeof prNumber === "number" && typeof headSha === "string" && headSha
      ? await fetchOpenPr(githubToken, owner, repoName, prNumber) : null;
    if (!pr || pr.headSha !== headSha) {
      return Response.json(
        { error: "Community mode requires prNumber and headSha of an open pull request at its current head" },
        { status: 409 },
      );
    }
    try {
      diff = truncateDiff(await getPullRequestDiff(0, owner, repoName, prNumber as number, githubToken), MAX_DIFF_CHARS);
    } catch (err) {
      ERR("pull request diff fetch failed:", safeErrorDetails(err));
      return Response.json({ error: "Failed to fetch the pull request diff from GitHub" }, { status: 502 });
    }
    prTitle = pr.title;
    prAuthor = pr.author;
    baseBranch = pr.baseBranch;
    const communityOrg = await getOrCreateCommunityOrg(owner);
    if (!communityOrg) {
      return Response.json({ error: "Community mode is not available for this owner. Add an octopus-api-key." }, { status: 403 });
    }
    orgId = communityOrg.id;
    communityDailyLimit = communityOrg.communityDailyReviewLimit;
    isCommunityMode = true;
  }

  // ── Fetch repo info from GitHub ───────────────────────────────────────────

  const ghRepoInfo = await fetchGitHubRepoInfo(githubToken, owner, repoName);
  if (!ghRepoInfo) {
    return Response.json({ error: "Repository not found on GitHub" }, { status: 404 });
  }

  // ── Find or create repository ─────────────────────────────────────────────

  const fullName = `${owner}/${repoName}`;
  const externalId = String(ghRepoInfo.id);

  const repo = await prisma.repository.upsert({
    where: {
      provider_externalId_organizationId: { provider: "github", externalId, organizationId: orgId },
    },
    create: {
      name: repoName,
      fullName,
      provider: "github",
      externalId,
      defaultBranch: ghRepoInfo.defaultBranch,
      organizationId: orgId,
      isActive: true,
    },
    update: {
      defaultBranch: ghRepoInfo.defaultBranch,
    },
  });

  // ── Community rate limit ─────────────────────────────────────────────────

  if (isCommunityMode) {
    const todayCount = await getCommunityReviewCountToday(orgId);
    if (todayCount >= communityDailyLimit || await getCommunityReviewCountToday() >= COMMUNITY_DAILY_LIMIT_ALL_OWNERS) {
      return Response.json(
        {
          error:
            "Daily review limit reached (community tier). Add an octopus-api-key for unlimited reviews, or see pricing to upgrade: https://mergwell.ai/docs/pricing",
          upgradeUrl: "https://mergwell.ai/docs/pricing",
        },
        { status: 429 },
      );
    }
  }

  if (!isCommunityMode && (await isOrgOverSpendLimit(orgId))) {
    return Response.json({ error: "Monthly spend limit reached" }, { status: 402 });
  }

  return withExternalReviewActivity(isCommunityMode ? null : {
    source: "github_action", organizationId: orgId, repositoryId: repo.id, reportedPrNumber: prNumber,
  }, async () => {
    // ── Decide flow: queued (community + not indexed) vs sync ────────────────

    const thresholdHours = reindexThresholdHours ?? 24;
    const stale =
      repo.indexedAt != null &&
      Date.now() - repo.indexedAt.getTime() > thresholdHours * 60 * 60 * 1000;
    const needsIndex = repo.indexStatus !== "indexed" || forceReindex === true || stale;

    // For community mode without an existing index → enqueue + poll.
    // Authenticated orgs keep the legacy sync flow (they can have higher CF
    // timeouts or the action runs internally), and indexed community repos are
    // fast enough to stay sync.
    if (isCommunityMode && needsIndex) {
      return await enqueueCommunityReview({
        repo,
        orgId,
        fullName,
        prNumber,
        prTitle,
        prAuthor,
        headSha,
        baseBranch,
        diff,
        githubToken,
      });
    }

    // ── Sync flow (indexed already, or paid org) ─────────────────────────────

    let indexed = false;
    if (needsIndex) {
      LOG(`[sync] indexing ${fullName} inline (paid org)`);
      // Paid org sync indexing — keep legacy behavior since they're not on the
      // public Cloudflare 100s timeout path.
      try {
        const { indexRepository } = await import("@/lib/indexer");
        const { summarizeRepository } = await import("@/lib/summarizer");
        const { analyzeRepository } = await import("@/lib/analyzer");

        const indexAttemptId = randomUUID();
        const claim = await prisma.repository.updateMany({
          where: { id: repo.id, indexStatus: { not: "indexing" } },
          data: { indexStatus: "indexing", indexAttemptId },
        });
        if (!claim.count) throw new Error("Repository indexing is already in progress");
        await runRepositoryIndex(repo.id, indexAttemptId, () => indexRepository(
          { repoId: repo.id, indexAttemptId }, fullName, ghRepoInfo.defaultBranch, 0, () => {},
          undefined, "github", orgId, githubToken,
        ));

        try {
          const { summary, purpose } = await summarizeRepository(repo.id, fullName, orgId);
          await prisma.repository.update({ where: { id: repo.id }, data: { summary, purpose } });
        } catch {
          ERR("summarize failed");
        }
        try {
          const analysis = await analyzeRepository(repo.id, fullName, orgId);
          await prisma.repository.update({
            where: { id: repo.id },
            data: { analysis, analysisStatus: "analyzed", analyzedAt: new Date() },
          });
          eventBus.emit({ type: "repo-analyzed", orgId, repoFullName: fullName });
        } catch {
          ERR("analyze failed");
        }
        indexed = true;
      } catch {
        ERR("inline indexing failed");
      }
    }

    let fileTree: string[] | undefined;
    try {
      const [ownerPart, repoPart] = fullName.split("/");
      fileTree = await getRepositoryTree(0, ownerPart, repoPart, ghRepoInfo.defaultBranch, githubToken);
    } catch {
      // ignore
    }

    // The repository's ignore files apply to this diff as they do to an app review:
    // what they list is not sent to a model. They are read from the default branch,
    // which GitHub named above, not from anything the request supplied.
    let reviewable: Awaited<ReturnType<typeof applyIgnoreFiles>>;
    try {
      const [ownerPart, repoPart] = fullName.split("/");
      reviewable = await applyIgnoreFiles(diff, fileTree, (file) =>
        getFileContent(0, ownerPart, repoPart, ghRepoInfo.defaultBranch, file, githubToken, undefined, undefined, { failOnError: true }));
    } catch (err) {
      ERR("ignore file read failed:", safeErrorDetails(err));
      return Response.json({ error: "Review stopped: could not read the repository's ignore file" }, { status: 502 });
    }

    try {
      const reviewResult = reviewable.nothingLeft ? NOTHING_TO_REVIEW : await generateLocalReview({
        diff: reviewable.diff,
        repoId: repo.id,
        orgId,
        title: typeof prTitle === "string" ? prTitle : undefined,
        author: typeof prAuthor === "string" ? prAuthor : undefined,
        fileTree: reviewable.fileTree,
        operation: isCommunityMode ? "community-review" : "local-review",
        prNumber: typeof prNumber === "number" ? prNumber : undefined,
      });

      let firstCommunityReview = false;
      if (isCommunityMode) {
        const existingPRCount = await prisma.pullRequest.count({ where: { repositoryId: repo.id } });
        firstCommunityReview = existingPRCount === 0;

        if (typeof prNumber === "number") {
          try {
            await persistCommunityReviewToPR({
              repositoryId: repo.id,
              organizationId: orgId,
              externalId: repo.externalId,
              fullName,
              prNumber,
              prTitle: typeof prTitle === "string" ? prTitle : null,
              prAuthor: typeof prAuthor === "string" ? prAuthor : null,
              headSha: typeof headSha === "string" ? headSha : null,
              summary: reviewResult.summary,
              findings: reviewResult.findings,
            });
          } catch (persistErr) {
            if (persistErr instanceof CommunityRepositoryChangedError) throw persistErr;
            ERR("persist community PR failed (non-fatal):", safeErrorDetails(persistErr));
          }
        }

        eventBus.emit({
          type: "community-review",
          orgId,
          repoFullName: fullName,
          prNumber: typeof prNumber === "number" ? prNumber : undefined,
          findingsCount: reviewResult.findings.length,
        });
      }

      return Response.json({
        status: "completed",
        findings: reviewResult.findings,
        summary: reviewResult.summary,
        model: reviewResult.model,
        indexed,
        community: isCommunityMode,
        firstCommunityReview,
        usage: reviewResult.usage,
      });
    } catch (err) {
      ERR("review generation failed:", safeErrorDetails(err instanceof AiProviderFailure ? err.details : err));
      return Response.json({ error: "Review generation failed" }, { status: 500 });
    }
  });
}

// ─── Queued path helpers ────────────────────────────────────────────────────

async function enqueueCommunityReview(params: {
  repo: { id: string; defaultBranch: string; externalId: string };
  orgId: string;
  fullName: string;
  prNumber?: number;
  prTitle?: string;
  prAuthor?: string;
  headSha?: string;
  baseBranch?: string;
  diff: string;
  githubToken: string;
}) {
  const {
    repo,
    orgId,
    fullName,
    prNumber,
    prTitle,
    prAuthor,
    headSha,
    baseBranch,
    diff,
    githubToken,
  } = params;

  const expiresAt = new Date(Date.now() + COMMUNITY_JOB_TTL_HOURS * 60 * 60 * 1000);
  const prepared = await prepareCommunityReviewJob({
    repositoryId: repo.id, organizationId: orgId, externalId: repo.externalId, fullName,
    prNumber, headSha, // Not shared: a job's result goes only to the caller that started it; a retry gets its own job.
    postMode: "action_client", deduplicate: false, reuseCompleted: false,
    data: () => ({
      status: "indexing",
      prTitle: prTitle ?? null,
      prAuthor: prAuthor ?? null,
      baseBranch: baseBranch ?? null,
      diff,
      // Token is short-lived (1h GitHub Actions token) but still encrypted
      // at rest so it doesn't leak via DB exports / backups / read replicas.
      // Decrypted in lib/community-review.ts when the worker runs.
      githubToken: encryptString(githubToken),
      expiresAt,
    }),
  });
  if (prepared.kind === "conflict") {
    return Response.json({ error: "Review cannot be queued right now. Please try again later." }, { status: 409 });
  }
  const job = prepared.job;

  LOG(`[queue] created jobId=${job.id} repo=${fullName} PR=${prNumber ?? "?"} sha=${headSha ?? "?"}`);

  await prisma.auditLog.create({
    data: {
      action: "community_review.queued",
      category: "review",
      targetType: "community_review_job",
      targetId: job.id,
      organizationId: orgId,
      metadata: {
        repoFullName: fullName,
        prNumber: prNumber ?? null,
        headSha: headSha ?? null,
        diffSize: diff.length,
      },
    },
  }).catch((err) => ERR("audit log create failed (non-fatal):", safeErrorDetails(err)));

  await enqueue("community-review", { jobId: job.id });

  return Response.json({
    status: "queued",
    jobId: job.id,
    existing: false,
    community: true,
    message: "Repository is not indexed yet. Indexing in background; poll the job for results.",
  });
}
