import { reviewPublicationSignal, type ReviewExecutionWindow } from "./review-capacity";
import { readReviewJson } from "@/lib/review-fetch";
import { fetchGitHubReviewInput } from "@/lib/github-review-input";
import crypto from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getGithubAppConfig } from "@/lib/github-app-config";
import { MAX_FETCH_DIFF_CHARS, truncateDiff, truncationNotice } from "@/lib/diff-truncate";
import { formatReviewInlinePipes } from "@/lib/review-comment-markdown";

const GITHUB_API = "https://api.github.com";
const RETRYABLE_STATUSES = new Set([502, 503, 504]);
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;
type GitHubRequest = (url: string, init?: RequestInit) => Promise<Response>;

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  retryFirst500 = false,
  request: GitHubRequest = fetch,
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    init?.signal?.throwIfAborted();
    const res = await request(url, init);
    if ((!RETRYABLE_STATUSES.has(res.status) && !(retryFirst500 && res.status === 500 && attempt === 0)) || attempt === MAX_RETRIES) {
      return res;
    }
    const backoffMs = RETRY_BASE_DELAY_MS * 2 ** attempt;
    console.warn(
      `[github] ${init?.method ?? "GET"} ${retryFirst500 ? "PR details" : url} returned ${res.status}, retrying in ${backoffMs}ms (attempt ${attempt + 1}/${retryFirst500 && res.status === 500 ? 1 : MAX_RETRIES})`,
    );
    try {
      await delay(backoffMs, undefined, { signal: init?.signal ?? undefined });
    } catch (error) {
      init?.signal?.throwIfAborted();
      throw error;
    }
  }
  // unreachable, but satisfies TS
  throw new Error("Exceeded max retries");
}

// Support base64-encoded keys (recommended for env vars) as well as raw PEM.
function normalizePrivateKey(raw: string): string {
  if (!raw.includes("-----BEGIN")) {
    return Buffer.from(raw, "base64").toString("utf-8");
  }
  return raw;
}

export async function createAppJwt(): Promise<string> {
  // App id + private key come from the resolver (DB-first for manifest-created
  // self-host apps, env fallback for cloud / manual self-host).
  const config = await getGithubAppConfig();
  if (!config) {
    throw new Error(
      "GitHub App is not configured (no manifest-created app and no GITHUB_APP_* env vars).",
    );
  }
  const now = Math.floor(Date.now() / 1000);

  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
  ).toString("base64url");

  const payload = Buffer.from(
    JSON.stringify({ iat: now - 60, exp: now + 600, iss: config.appId }),
  ).toString("base64url");

  const signature = crypto
    .createSign("RSA-SHA256")
    .update(`${header}.${payload}`)
    .sign(normalizePrivateKey(config.privateKey), "base64url");

  return `${header}.${payload}.${signature}`;
}

/** Browser settings URL for an installation belonging to this GitHub App. */
export async function getInstallationSettingsUrl(installationId: number): Promise<string> {
  const jwt = await createAppJwt();
  const res = await fetchWithRetry(`${GITHUB_API}/app/installations/${installationId}`, {
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error("Could not read GitHub installation settings");
  const data = await res.json();
  if (data.id !== installationId || typeof data.html_url !== "string") throw new Error("Invalid installation response");
  const url = new URL(data.html_url);
  const validPath = new RegExp(`^/(?:settings/installations/${installationId}|organizations/[A-Za-z0-9-]+/settings/installations/${installationId})$`);
  if (url.origin !== "https://github.com" || url.username || url.password || !validPath.test(url.pathname) || url.search || url.hash) {
    throw new Error("Invalid installation settings URL");
  }
  return url.href;
}

export async function getInstallationPermissions(
  installationId: number,
): Promise<Record<string, string>> {
  const jwt = await createAppJwt();
  const res = await fetchWithRetry(
    `${GITHUB_API}/app/installations/${installationId}`,
    {
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to get installation: ${res.status}`);
  }

  const data = await res.json();
  return (data.permissions ?? {}) as Record<string, string>;
}

/**
 * Thrown when GitHub rate-limited a request: 429, or 403 carrying rate-limit
 * headers. A bare 403 (suspended installation, missing scope) is NOT a rate
 * limit and keeps its plain error. Callers running sweeps stop on this.
 */
export class GithubRateLimitError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds: number | null,
  ) {
    super(`GitHub rate limited (${status})`);
    this.name = "GithubRateLimitError";
  }
}

function throwIfRateLimited(res: Response): void {
  const retryAfter = res.headers.get("retry-after");
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (res.status === 429 || (res.status === 403 && (retryAfter !== null || remaining === "0"))) {
    throw new GithubRateLimitError(res.status, retryAfter ? Number(retryAfter) : null);
  }
}

export async function getInstallationToken(
  installationId: number,
  signal?: AbortSignal,
  request?: GitHubRequest,
): Promise<string> {
  try {
    signal?.throwIfAborted();
    const jwt = await createAppJwt();
    signal?.throwIfAborted();
    const res = await fetchWithRetry(
      `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
        },
        signal,
      },
      false,
      request,
    );

    throwIfRateLimited(res);
    if (!res.ok) {
      throw new Error(`Failed to get installation token: ${res.status}`);
    }

    const data = await res.json();
    signal?.throwIfAborted();
    return data.token as string;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  default_branch: string;
  html_url: string;
}

export async function exchangeGithubAppUserCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<string> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(`Failed to exchange GitHub App user code: ${res.status}`);
  }

  const data = (await res.json()) as {
    access_token?: unknown;
    error?: unknown;
  };
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Error(
      `GitHub App user authorization failed${
        typeof data.error === "string" ? `: ${data.error}` : ""
      }`,
    );
  }
  return data.access_token;
}

/**
 * Prove that the GitHub user behind a GitHub App user token controls the
 * claimed installation (setup_url installation_id values are caller-controlled).
 * Seeing the installation in /user/installations is not enough: GitHub lists it
 * for anyone who can access a single repository it covers.
 */
export async function userCanAccessInstallation(
  userAccessToken: string,
  installationId: number,
): Promise<boolean> {
  const getJson = async (path: string) => {
    const res = await fetchWithRetry(`${GITHUB_API}${path}`, {
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Failed to verify GitHub installation access: ${res.status}`);
    }
    return (await res.json()) as Record<string, unknown>;
  };

  let installation: { account?: { id?: unknown; type?: unknown } | null } | undefined;
  for (let page = 1; !installation; page++) {
    const data = await getJson(`/user/installations?per_page=100&page=${page}`);
    if (!Array.isArray(data.installations)) {
      throw new Error("GitHub installation verification returned an invalid response");
    }
    installation = data.installations.find(
      (candidate) =>
        candidate !== null &&
        typeof candidate === "object" &&
        (candidate as { id?: unknown }).id === installationId,
    );
    if (!installation && data.installations.length < 100) return false;
  }

  const account = installation.account;
  if (account?.type === "User") {
    const user = await getJson("/user");
    return typeof user.id === "number" && user.id === account.id;
  }

  // The App has no Members permission, so an organization role cannot be read
  // with this token: require admin on every repository the installation covers.
  const covered = await listInstallationRepos(installationId);
  if (covered.length === 0) return false;
  const adminRepoIds = new Set<unknown>();
  for (let page = 1; ; page++) {
    const data = await getJson(
      `/user/installations/${installationId}/repositories?per_page=100&page=${page}`,
    );
    if (!Array.isArray(data.repositories)) {
      throw new Error("GitHub installation verification returned an invalid response");
    }
    for (const repo of data.repositories as Array<{ id?: unknown; permissions?: { admin?: unknown } } | null>) {
      if (repo?.permissions?.admin === true) adminRepoIds.add(repo.id);
    }
    if (data.repositories.length < 100) break;
  }
  return covered.every((repo) => adminRepoIds.has(repo.id));
}

export async function addCommentReaction(
  installationId: number,
  owner: string,
  repo: string,
  commentId: number,
  reaction: "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes",
): Promise<void> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/issues/comments/${commentId}/reactions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({ content: reaction }),
    },
  );

  if (!res.ok) {
    console.error(`Failed to add reaction: ${res.status}`);
  }
}

export interface PullRequestDetails {
  number: number;
  title: string;
  url: string;
  author: string;
  headSha: string;
  baseSha: string | null;
  /** PR description body (may be empty). Untrusted user content. */
  body: string;
}

export async function getPullRequestDetails(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
  signal?: AbortSignal,
): Promise<PullRequestDetails> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}`,
    {
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
    true,
  );

  if (!res.ok) {
    throw new Error(`Failed to get PR details: ${res.status}`);
  }

  const data = await res.json();
  return {
    number: data.number,
    title: data.title,
    url: data.html_url,
    author: data.user?.login ?? "unknown",
    headSha: data.head?.sha ?? "",
    baseSha: data.base?.sha ?? null,
    body: data.body ?? "",
  };
}

export async function createCheckRun(
  installationId: number,
  owner: string,
  repo: string,
  headSha: string,
  name: string,
  detailsUrl?: string,
  /** Identifies one review request, so a redelivered job continues its unfinished check run instead of adding another. */
  externalId?: string,
): Promise<number> {
  const token = await getInstallationToken(installationId);
  // A lookup that fails in any way creates a check run, as before.
  if (externalId) try {
    const config = await getGithubAppConfig();
    for (let page = 1; ; page++) {
      const existing = await fetchWithRetry(
        `${GITHUB_API}/repos/${owner}/${repo}/commits/${headSha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100&page=${page}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } },
      );
      // A failed lookup creates a check run, as before.
      const runs = existing.ok ? ((await existing.json()) as { check_runs?: { id: number; status: string; external_id?: string | null; app?: { id: number } | null }[] }).check_runs ?? [] : [];
      const unfinished = runs.find(run => config && String(run.app?.id) === String(config.appId) && run.external_id === externalId && run.status !== "completed");
      if (unfinished) return unfinished.id;
      if (runs.length < 100) break;
    }
  } catch { /* create below */ }
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/check-runs`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({
        name,
        head_sha: headSha,
        status: "in_progress",
        started_at: new Date().toISOString(),
        ...(detailsUrl ? { details_url: detailsUrl } : {}),
        ...(externalId ? { external_id: externalId } : {}),
      }),
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to create check run: ${res.status}`);
  }

  const data = await res.json();
  return data.id as number;
}

export async function updateCheckRun(
  installationId: number,
  owner: string,
  repo: string,
  checkRunId: number,
  conclusion: "success" | "failure" | "neutral",
  output: { title: string; summary: string },
  executionWindow?: ReviewExecutionWindow,
): Promise<void> {
  const token = await getInstallationToken(installationId);
  const signal = reviewPublicationSignal(executionWindow);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/check-runs/${checkRunId}`,
    {
      signal,
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({
        status: "completed",
        conclusion,
        completed_at: new Date().toISOString(),
        output,
      }),
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to update check run: ${res.status}`);
  }
}

export type ReviewComment = {
  path: string;
  line: number;
  side: "RIGHT";
  body: string;
  start_line?: number;
};

export async function createPullRequestReview(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
  body: string,
  event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE",
  comments: ReviewComment[],
  /** Pre-resolved token (bot-account mode). Skips getInstallationToken when provided. */
  providedToken?: string,
  commitId?: string,
): Promise<number> {
  // The review-record `body` is subject to the same 65,536-char limit as
  // issue/PR comments; without this the standard-pipeline review path can
  // 422 even when the issue-comment path is safe.
  const safeBody = truncateForGithubComment(body);
  const token = providedToken ?? await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}/reviews`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({
        body: safeBody,
        event,
        comments,
        ...(commitId ? { commit_id: commitId } : {}),
      }),
    },
  );

  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`Failed to create PR review: ${res.status}`), { status: res.status });
  }

  const data = await res.json();
  return data.id as number;
}

// Thrown when a PR's diff is too large for the standard reviewer path
// (>300 files for the .diff endpoint, or >30k chars from /files reconstruction).
// Caller should hand the PR off to the internal-cli worker which clones the
// repo and computes the diff via `git diff base..head`.
export class LargePrError extends Error {
  constructor(
    message: string,
    public readonly meta: {
      owner: string;
      repo: string;
      prNumber: number;
      reason: "too-many-files" | "diff-too-large";
      headSha?: string;
      baseSha?: string;
    },
  ) {
    super(message);
    this.name = "LargePrError";
  }
}

export async function getPullRequestReviewInput(
  installationId: number, owner: string, repo: string, prNumber: number, expectedHead: string | null,
) {
  const token = await getInstallationToken(installationId);
  return fetchGitHubReviewInput({
    expectedHead,
    onDiffError: (error, revision) => {
      if (error instanceof LargePrError) Object.assign(error.meta, revision);
    },
    maxPatchChars: MAX_FETCH_DIFF_CHARS,
    fetchDiff: () => getPullRequestDiff(installationId, owner, repo, prNumber, token),
    readJson: async (suffix) => {
      const res = await fetchWithRetry(`${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}${suffix}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      });
      if (!res.ok) throw new Error(`Failed to get review input: ${res.status}`);
      return readReviewJson(res);
    },
  });
}

/** Confirm the PR exists and is open (anti-spoof: never review closed/nonexistent PRs). */
export async function fetchOpenPr(
  token: string,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<{ headSha: string; title: string; author: string; baseBranch: string } | null> {
  const res = await fetch(`${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (data.state !== "open") return null;
  return {
    headSha: data.head?.sha ?? "",
    title: data.title ?? "",
    author: data.user?.login ?? "unknown",
    baseBranch: data.base?.ref ?? "main",
  };
}

export async function getPullRequestDiff(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
  /** Pre-resolved token (bot-account mode). Skips getInstallationToken when provided. */
  providedToken?: string,
): Promise<string> {
  const token = providedToken ?? await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.diff",
      },
    },
  );

  if (res.ok) {
    const diff = await res.text();
    // Intentional: the internal-cli (clone + git diff) handoff now triggers at
    // the raw-fetch ceiling (MAX_FETCH_DIFF_CHARS), not the review cap. Below the
    // ceiling the standard path fetches the whole diff, excludes generated /
    // ignored files, THEN caps to MAX_DIFF_CHARS — which reviews most large PRs
    // fully (better than the summary-only large-PR path). internal-cli is
    // reserved for genuinely enormous raw diffs.
    if (diff.length > MAX_FETCH_DIFF_CHARS) {
      if (isInternalCliEnabled()) {
        throw new LargePrError(
          `Diff exceeds ${MAX_FETCH_DIFF_CHARS} chars for ${owner}/${repo}#${prNumber}`,
          { owner, repo, prNumber, reason: "diff-too-large" },
        );
      }
      console.warn(
        `[github] Diff over ${MAX_FETCH_DIFF_CHARS} chars for ${owner}/${repo}#${prNumber} but ENABLE_INTERNAL_CLI is off — truncating for review engine`,
      );
      return truncateDiff(diff, MAX_FETCH_DIFF_CHARS);
    }
    return diff;
  }

  // GitHub returns 406 when the .diff endpoint can't render (>300 files).
  // Try the /files fallback; if it also overflows, escalate to LargePrError
  // (only when internal-cli routing is enabled — otherwise return the
  // truncated reconstruction and let the review engine handle it).
  if (res.status === 406) {
    console.warn(
      `[github] Diff too large for ${owner}/${repo}#${prNumber} (406), trying /files fallback`,
    );
    const { diff: reconstructed, truncated } = await getPullRequestDiffViaFiles(
      token,
      owner,
      repo,
      prNumber,
    );
    if (truncated && isInternalCliEnabled()) {
      throw new LargePrError(
        `/files fallback also truncated for ${owner}/${repo}#${prNumber}`,
        { owner, repo, prNumber, reason: "too-many-files" },
      );
    }
    return reconstructed;
  }

  throw new Error(`Failed to get PR diff: ${res.status}`);
}

// Gates the LargePrError → internal-cli handoff. When off, oversized diffs
// are truncated and handled by the standard review engine instead.
function isInternalCliEnabled(): boolean {
  return process.env.ENABLE_INTERNAL_CLI === "true";
}

async function getPullRequestDiffViaFiles(
  token: string,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<{ diff: string; truncated: boolean }> {
  const patches: string[] = [];
  let totalLength = 0;
  let page = 1;
  let hitCap = false; // set when we stop early due to the size cap (explicit,
  // so an exact-boundary length can't read as "not truncated")

  while (totalLength < MAX_FETCH_DIFF_CHARS) {
    const res = await fetchWithRetry(
      `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      },
    );

    if (!res.ok) {
      throw new Error(`Failed to get PR files: ${res.status}`);
    }

    const files: Array<{ filename: string; status: string; patch?: string }> =
      await res.json();

    if (files.length === 0) break;

    for (const file of files) {
      const header = `diff --git a/${file.filename} b/${file.filename}\n--- a/${file.filename}\n+++ b/${file.filename}\n`;
      const patch = file.patch ?? "(binary or too large)";
      const entry = header + patch + "\n";

      patches.push(entry);
      totalLength += entry.length;

      if (totalLength >= MAX_FETCH_DIFF_CHARS) {
        hitCap = true;
        break;
      }
    }

    if (files.length < 100) break;
    page++;
  }

  // Explicit cap-hit flag (not inferred from length) so an exact-boundary total
  // can't misread as complete, and a PR's own content can't false-positive.
  // Append the notice whenever we hit the cap (covers the exact-boundary case
  // truncateDiff's length check would miss).
  const joined = patches.join("");
  const diff = hitCap
    ? joined.slice(0, MAX_FETCH_DIFF_CHARS) + truncationNotice(MAX_FETCH_DIFF_CHARS)
    : joined;
  return { diff, truncated: hitCap };
}

// GitHub's issue / PR comment API rejects bodies larger than 65536 chars
// with HTTP 422 "Validation Failed" (the field is `body` and the reason is
// "too_long"). The error is opaque from the user side — it just looks like
// the bot failed to post — and the LLM spend behind the failed call is
// already paid. So clamp at a value below the limit, leaving room for the
// truncation marker we append.
export const MAX_GITHUB_COMMENT_BODY = 64_000;

function compactCoverageReference(body: string): string {
  // Read only the provider's coverage preamble, including previously stored
  // Markdown-link bodies and the publisher's fixed re-review banner. Finding
  // text and arbitrary links are not metadata.
  const header = /^(?:Review attempt:[^\r\n]*\r?\n\r?\n)?(?:> ✅ No new issues detected since the last review(?: \(commit `[0-9a-f]{7}`\))?\.\r?\n\r?\n)?### Review coverage\r?\n\r?\n\*\*([^\r\n]+)\*\*\r?\n\r?\n/.exec(body);
  if (!header) return "";
  const preamble = body.slice(header[0].length, header[0].length + 2048);
  const reference = /^(?:Attempt: ([A-Za-z0-9_-]+) (https?:\/\/[^\s<>()`]+)\.\r?\n|Attempt: \[`([A-Za-z0-9_-]+)`\]\((https?:\/\/[^\s<>()`]+)\)\. )Head: `(?:[0-9a-f]{40}|unknown)`\. Base: `(?:[0-9a-f]{40}|unknown)`\.(?=\r?\n|$)/i.exec(preamble);
  if (!reference) {
    const compact = /^(?:\*\*Overall: not assessed[^\n]+\n\n)?(?:\[Full coverage and review record\]\((https?:\/\/[^\s()]+\/api\/review-attempts\/[A-Za-z0-9_-]+)\)|Full coverage and review record: (https?:\/\/[^\s<>()`]+\/api\/review-attempts\/[A-Za-z0-9_-]+))(?: · Octopus sign-in required\.)?(?=\r?\n|$)/.exec(preamble);
    return compact ? `**${header[1]}**\n\n${compact[0]}` : "";
  }
  const attemptId = reference[1] ?? reference[3];
  try {
    const url = new URL(reference[2] ?? reference[4]);
    if (url.username || url.password || url.search || url.hash || url.pathname !== `/api/review-attempts/${attemptId}`) return "";
    return `**${header[1].slice(0, 600).replace(/[\uD800-\uDBFF]$/, "")}**\n\n${reference[0]}`;
  } catch {
    return "";
  }
}

/**
 * Truncate a comment body to GitHub's accepted size, appending a clear
 * marker so reviewers know there's more. The full review is still
 * available via the PR's review-record path; truncating only affects
 * what GitHub renders in the comment thread. Idempotent on bodies that
 * already fit. Exported for unit testing.
 */
export function truncateForGithubComment(body: string): string {
  if (body.length <= MAX_GITHUB_COMMENT_BODY) return body;
  // Cut to (MAX - marker length) so the final string fits exactly.
  const marker =
    "\n\n---\n\n> ⚠️ **Comment truncated** — this review exceeded GitHub's per-comment size cap. " +
    "Visit the dashboard for the full version.";
  const heading = /^## (?:Mergwell|🐙 Octopus) Review[ \t]*$/m.exec(body);
  const footer = /^Last reviewed commit: [0-9a-f]{40}[ \t]*$/im.exec(body);
  const score = /^### Score[ \t]*\r?\n([\s\S]*?)(?=^#{1,6} |^Last reviewed commit:|(?![\s\S]))/m.exec(body);
  if (heading && footer && score) {
    const prefix = /^Review attempt:[^\n]*\n\n/.exec(body)?.[0] ?? "";
    const attemptReference = compactCoverageReference(body);
    const history = /^Review history: https?:\/\/[^\s<>()`]+\/review-attempts\/[A-Za-z0-9_-]+[ \t]*$/m.exec(body)?.[0]
      ?? /^### Review history \(latest [1-5]\)\n\n(?:- (?:[0-9a-f]{7}|Unknown head) · [^\n]{1,30} · https?:\/\/[^\s<>()`]+\/api\/review-attempts\/[A-Za-z0-9_-]+\n?){1,5}\n\nReview records require Octopus organization access\./m.exec(body)?.[0] ?? "";
    const table = score[1].split("\n").filter(line => {
      const category = line.split("|")[1]?.trim().replaceAll("**", "");
      return category && ["Category", "Security", "Code Quality", "Performance", "Error Handling", "Consistency", "Overall"].includes(category);
    });
    const incomplete = /Overall: not assessed|Not assessed — incomplete review coverage/.test(body);
    const assessment = /^Assessment: [^\n]+/m.exec(body)?.[0] ?? "";
    const reason = assessment.slice(0, 600).replace(/[\uD800-\uDBFF]$/, "");
    const unassessed = /^\*{0,2}(Overall: not assessed[^\n]*?\.)(?:\*{2})?(?: |$)/m.exec(body)?.[1] ?? "Overall: not assessed — assessment unavailable.";
    const compactScore = incomplete ? unassessed : table.length > 0 ? table.map(line => {
      const cells = line.split("|");
      if (cells.length !== 5) return "";
      return `|${cells.slice(1, 4).map(cell => {
        if (cell.length <= 300) return cell;
        const shortened = cell.slice(0, 300).replace(/[\uD800-\uDBFF]$/, "");
        return `${shortened}…`;
      }).join("|")}|`;
    }).filter(Boolean).join("\n").replace(/^(.*)\n/, "$1\n| --- | --- | --- |\n") : "Not assessed — incomplete review coverage.";
    const compact = `${prefix}${heading[0]}\n\n### Score\n${compactScore}\n\n${reason}\n\n${attemptReference}${marker}\n\n${history.length <= 3000 ? history : ""}\n\n${footer[0]}`;
    if (compact.length <= MAX_GITHUB_COMMENT_BODY) return compact;
  }
  const room = MAX_GITHUB_COMMENT_BODY - marker.length;
  // Prefer cutting at a paragraph boundary near the limit so the truncation
  // doesn't land mid-codeblock or mid-finding.
  const hardCut = body.slice(0, room);
  const lastBoundary = Math.max(hardCut.lastIndexOf("\n\n"), hardCut.lastIndexOf("\n## "));
  // `lastIndexOf` returns -1 when no boundary exists; the numeric comparison
  // -1 > 0.8 * room is already false (room is positive), but the explicit
  // `>= 0` guard documents the intent and makes the fallthrough obvious.
  const cutAtBoundary = lastBoundary >= 0 && lastBoundary > room * 0.8;
  let cut = cutAtBoundary ? hardCut.slice(0, lastBoundary) : hardCut;
  // Never end on a lone high surrogate — `String.slice` operates on UTF-16
  // code units and can bisect a surrogate pair (emoji, including the
  // 🔴🟠🟡 severity markers Mergwell reviews are full of). The result is a
  // malformed string that `JSON.stringify` emits as an unpaired \ud83d
  // escape, which RFC 8259 leaves to the receiver's discretion — GitHub
  // may reject it, recreating the same silent-after-paid-LLM-call failure
  // mode this whole function exists to prevent.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut + marker;
}

/** GitHub shows the coverage decision; the immutable record owns the inventory. */
export function compactReviewCoverageComment(body: string): string {
  if (!compactCoverageReference(body)) return body;
  const header = /^(?:Review attempt:[^\r\n]*\r?\n\r?\n)?(?:> ✅ No new issues detected since the last review(?: \(commit `[0-9a-f]{7}`\))?\.\r?\n\r?\n)?### Review coverage\r?\n\r?\n\*\*[^\r\n]+\*\*\r?\n\r?\n/.exec(body);
  const end = /\nAssessment: [^\n]*\n\n/.exec(body);
  if (!header || !end || end.index < header[0].length) return body;
  const coverage = body.slice(header[0].length, end.index);
  const reference = compactCoverageReference(body);
  const url = /https?:\/\/[^\s<>()`]+/.exec(reference)?.[0]?.replace(/\.$/, "");
  if (!url) return body;
  const warning = /^\*\*Overall: not assessed[^\n]+/m.exec(coverage)?.[0];
  // Inventory rows and technical receipts stay in the archive, not the PR feed.
  return header[0] + (warning ? warning + "\n\n" : "")
    + `Full coverage and review record: ${url}\n`
    + body.slice(end.index);
}

function formatSummaryComment(body: string, marker?: string): string {
  const compact = truncateForGithubComment(formatReviewInlinePipes(compactReviewCoverageComment(body)));
  if (!marker) return compact;
  const footer = /\n*Last reviewed commit: [0-9a-f]{40}\s*$/i.exec(compact)?.[0] ?? "";
  return (footer ? compact.slice(0, -footer.length) : compact) + `\n\n${marker}` + footer;
}

export async function findPullRequestSummaryComment(
  owner: string, repo: string, prNumber: number, marker: string, token: string, signal: AbortSignal,
): Promise<number | null> {
  const config = await getGithubAppConfig();
  if (!config) throw new Error("GitHub App is not configured for summary reconciliation");
  for (let page = 1; ; page++) {
    const res = await fetchWithRetry(`${GITHUB_API}/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`, {
      signal, headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`Failed to reconcile PR summary: ${res.status}`);
    const comments = await res.json() as { id: number; body?: string; performed_via_github_app?: { id: number } | null }[];
    // Existing reservations may have been published by a pre-upgrade replica.
    // Match only the same opaque reference and App; never adopt by display text.
    const portable = /^Mergwell publication reference: ([A-Za-z0-9_-]+):([1-9][0-9]*)$/.exec(marker);
    // Two older forms of the same reference: the line used before the rename, and the HTML comment before that.
    const legacyMarkers = portable ? [`Octopus publication reference: ${portable[1]}:${portable[2]}`, `<!-- octopus-summary:${portable[1]}:${portable[2]} -->`] : [];
    const match = comments.find(comment => {
      if (String(comment.performed_via_github_app?.id) !== String(config.appId)) return false;
      const lines = comment.body?.split("\n") ?? [];
      return lines.includes(marker) || legacyMarkers.some(legacy => lines.includes(legacy));
    });
    if (match) return match.id;
    if (comments.length < 100) return null;
  }
}

export async function createPullRequestComment(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
  body: string,
  /** Pre-resolved token (bot-account mode). Skips getInstallationToken when provided. */
  providedToken?: string,
  signal?: AbortSignal,
  summaryMarker?: string,
): Promise<number> {
  const safeBody = formatSummaryComment(body, summaryMarker);
  const token = providedToken ?? await getInstallationToken(installationId);
  signal?.throwIfAborted();
  const res = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/issues/${prNumber}/comments`,
    {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({ body: safeBody }),
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to create PR comment: ${res.status}`);
  }

  const data = await res.json();
  return data.id as number;
}

export async function updatePullRequestComment(
  installationId: number,
  owner: string,
  repo: string,
  commentId: number,
  body: string,
  /** Pre-resolved token (bot-account mode). Skips getInstallationToken when provided. */
  providedToken?: string,
  signal?: AbortSignal,
  summaryMarker?: string,
): Promise<void> {
  const safeBody = formatSummaryComment(body, summaryMarker);
  const token = providedToken ?? await getInstallationToken(installationId);
  signal?.throwIfAborted();
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/issues/comments/${commentId}`,
    {
      method: "PATCH",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({ body: safeBody }),
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to update PR comment: ${res.status}`);
  }
}

export async function createGitHubIssue(
  installationId: number,
  owner: string,
  repo: string,
  title: string,
  body: string,
  labels?: string[],
): Promise<{ number: number; html_url: string }> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/issues`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      body: JSON.stringify({ title, body, labels }),
    },
  );

  if (!res.ok) {
    const errBody = await res.text();
    if (res.status === 404) {
      throw new Error(
        "GitHub App does not have permission to create issues. Please update the app's permissions: Settings → Developer settings → GitHub Apps → Permissions → Issues → Read & write.",
      );
    }
    throw new Error(`Failed to create GitHub issue: ${res.status} ${errBody}`);
  }

  const data = await res.json();
  return { number: data.number, html_url: data.html_url };
}

export type IssueReactions = {
  thumbsUp: number;
  thumbsDown: number;
  total: number;
};

export async function getIssueReactions(
  installationId: number,
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<IssueReactions> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/issues/${issueNumber}/reactions`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to fetch issue reactions: ${res.status}`);
    return { thumbsUp: 0, thumbsDown: 0, total: 0 };
  }

  const reactions = (await res.json()) as { content: string }[];
  let thumbsUp = 0;
  let thumbsDown = 0;
  for (const r of reactions) {
    if (r.content === "+1") thumbsUp++;
    if (r.content === "-1") thumbsDown++;
  }

  return { thumbsUp, thumbsDown, total: reactions.length };
}

export type ReviewCommentWithReactions = {
  id: number;
  path: string;
  line: number | null;
  body: string;
  thumbsUp: number;
  thumbsDown: number;
};

export async function listPullRequestReviews(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<{ id: number; body: string; user: string; submittedAt: string }[]> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}/reviews?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to list PR reviews: ${res.status}`);
    return [];
  }

  const reviews = (await res.json()) as { id: number; body: string; user: { login: string }; submitted_at: string }[];
  return reviews.map((r) => ({
    id: r.id,
    body: r.body,
    user: r.user.login,
    submittedAt: r.submitted_at,
  }));
}

export async function listReviewComments(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
  reviewId: number,
): Promise<ReviewCommentWithReactions[]> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}/reviews/${reviewId}/comments?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to list review comments: ${res.status}`);
    return [];
  }

  const comments = (await res.json()) as {
    id: number;
    path: string;
    line: number | null;
    original_line: number | null;
    body: string;
    reactions: { "+1": number; "-1": number };
  }[];

  return comments.map((c) => ({
    id: c.id,
    path: c.path,
    line: c.line ?? c.original_line,
    body: c.body,
    thumbsUp: c.reactions["+1"] ?? 0,
    thumbsDown: c.reactions["-1"] ?? 0,
  }));
}

export type PRReviewComment = {
  id: number;
  path: string;
  line: number | null;
  body: string;
  user: string;
  authorAssociation: string;
  inReplyToId: number | null;
  isOutdated: boolean;
};

export async function listPullRequestReviewComments(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<PRReviewComment[]> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/${prNumber}/comments?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to list PR review comments: ${res.status}`);
    return [];
  }

  const comments = (await res.json()) as {
    id: number;
    path: string;
    line: number | null;
    original_line: number | null;
    position: number | null;
    body: string;
    user: { login: string } | null;
    author_association?: string;
    in_reply_to_id?: number;
  }[];

  return comments.map((c) => ({
    id: c.id,
    path: c.path,
    line: c.line ?? c.original_line,
    body: c.body,
    user: c.user?.login ?? "",
    authorAssociation: c.author_association ?? "NONE",
    inReplyToId: c.in_reply_to_id ?? null,
    isOutdated: c.line === null && c.original_line !== null,
  }));
}

/**
 * List issue comments (general PR comments, NOT inline review comments).
 * These are the comments posted via issues/{number}/comments endpoint.
 */
export async function listPullRequestIssueComments(
  installationId: number,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<{ id: number; body: string; createdAt: string; user: string; authorAssociation: string }[]> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to list PR issue comments: ${res.status}`);
    return [];
  }

  const comments = (await res.json()) as { id: number; body: string; created_at: string; user: { login: string }; author_association?: string }[];
  return comments.map((c) => ({
    id: c.id,
    body: c.body,
    createdAt: c.created_at,
    user: c.user.login,
    authorAssociation: c.author_association ?? "NONE",
  }));
}

/**
 * True only when GitHub reports `admin` or `write` permission for `login` on the
 * repository; any error or other answer is false. Answers are cached in `cache`
 * by repository and login, so pass one map per run.
 */
export function hasRepoWriteAccess(
  installationId: number,
  owner: string,
  repo: string,
  login: string,
  cache: Map<string, Promise<boolean>>,
): Promise<boolean> {
  const key = `${owner}/${repo}/${login}`.toLowerCase();
  let answer = cache.get(key);
  if (!answer) {
    answer = (async () => {
      const token = await getInstallationToken(installationId);
      const res = await fetchWithRetry(
        `${GITHUB_API}/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
        { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } },
      );
      if (res.status !== 200) return false;
      const { permission } = (await res.json()) as { permission?: string };
      return permission === "admin" || permission === "write";
    })().catch(() => false);
    cache.set(key, answer);
  }
  return answer;
}

/** Counts 👍/👎 only from people with write access (see hasRepoWriteAccess). */
export async function getCommentReactions(
  installationId: number,
  owner: string,
  repo: string,
  commentId: number,
  collaborators: Map<string, Promise<boolean>> = new Map(),
): Promise<{ thumbsUp: number; thumbsDown: number }> {
  const token = await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/pulls/comments/${commentId}/reactions`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to fetch comment reactions: ${res.status}`);
    return { thumbsUp: 0, thumbsDown: 0 };
  }

  const reactions = (await res.json()) as { content: string; user: { login: string } | null }[];
  let thumbsUp = 0;
  let thumbsDown = 0;
  for (const r of reactions) {
    if ((r.content !== "+1" && r.content !== "-1") || !r.user?.login) continue;
    if (!(await hasRepoWriteAccess(installationId, owner, repo, r.user.login, collaborators))) continue;
    if (r.content === "+1") thumbsUp++;
    else thumbsDown++;
  }
  return { thumbsUp, thumbsDown };
}

/**
 * Fetch a single repository's metadata. Returns null on 404 (repo missing or
 * installation has no access). The `installation_repositories` webhook payload
 * does not include `default_branch`, so this is used to resolve it correctly.
 */
export async function getRepositoryDetails(
  installationId: number,
  owner: string,
  repo: string,
  providedToken?: string,
  signal?: AbortSignal,
  request?: GitHubRequest,
): Promise<GitHubRepo | null> {
  const token = providedToken ?? await getInstallationToken(installationId, signal);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      signal,
    }, false, request,
  );

  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Failed to get repo details: ${res.status}`);
  }

  const data = await res.json();
  return {
    id: data.id,
    name: data.name,
    full_name: data.full_name,
    private: data.private,
    default_branch: data.default_branch,
    html_url: data.html_url,
  };
}

export async function listInstallationRepos(
  installationId: number,
): Promise<GitHubRepo[]> {
  const token = await getInstallationToken(installationId);
  const repos: GitHubRepo[] = [];
  let page = 1;

  while (true) {
    const res = await fetchWithRetry(
      `${GITHUB_API}/installation/repositories?per_page=100&page=${page}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      },
    );

    throwIfRateLimited(res);
    if (!res.ok) {
      throw new Error(`Failed to list repos: ${res.status}`);
    }

    const data = await res.json();
    repos.push(...data.repositories);

    if (data.repositories.length < 100) break;
    page++;
  }

  return repos;
}

/** Fetch the full file tree of a repository (recursive, blob paths only). */
export async function getRepositoryTree(
  installationId: number,
  owner: string,
  repo: string,
  branch: string,
  /** Pre-resolved token. Skips getInstallationToken when provided. */
  providedToken?: string,
): Promise<string[]> {
  const token = providedToken ?? await getInstallationToken(installationId);
  const res = await fetchWithRetry(
    `${GITHUB_API}/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    },
  );

  if (!res.ok) {
    console.error(`[github] Failed to fetch tree: ${res.status}`);
    return [];
  }

  const data = await res.json();
  return (data.tree as { path: string; type: string }[])
    .filter((item) => item.type === "blob")
    .map((item) => item.path);
}

export async function getFileContent(
  installationId: number,
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  /** Pre-resolved token. Skips getInstallationToken when provided. */
  providedToken?: string,
  signal?: AbortSignal,
  request?: GitHubRequest,
  /**
   * failOnError: for a file whose absence carries meaning (.octopusignore).
   * Null then means GitHub answered 404; any other failed read throws, so an
   * outage or a permission error is never mistaken for "no such file".
   */
  options: { failOnError?: boolean } = {},
): Promise<string | null> {
  const token = providedToken ?? await getInstallationToken(installationId, signal);
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`${GITHUB_API}/repos/${owner}/${repo}/contents/${encodedPath}`);
  url.searchParams.set("ref", branch);
  const res = await fetchWithRetry(
    url.toString(),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.raw+json",
      },
      signal,
    }, false, request,
  );

  if (!res.ok) {
    if (options.failOnError && res.status !== 404) {
      throw Object.assign(new Error(`Failed to get GitHub file content: ${res.status}`), { status: res.status });
    }
    return null;
  }
  return res.text();
}
