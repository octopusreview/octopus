import "server-only";
import { reviewPublicationSignal, type ReviewExecutionWindow } from "./review-capacity";
import { readReviewJson } from "@/lib/review-fetch";
import { reviewFilePriority, type ReviewInput, type ReviewFileInput } from "@/lib/review-coverage";
import { prisma } from "@octopus/db";
import { truncateDiff, MAX_FETCH_DIFF_CHARS } from "@/lib/diff-truncate";
import { decryptString, encryptString, decryptStringMaybeLegacy } from "@/lib/crypto";
import { withWebhookSetupLock } from "@/lib/integration-setup-lock";
import { WebhookSetupError } from "@/lib/integration-setup";
import { safeErrorDetails } from "@/lib/provider-failure";
import { gitlabCloneOptions, gitlabFetch } from "@/lib/gitlab-http";

// ── Token Management ──

async function getIntegration(organizationId: string) {
  const integration = await prisma.gitlabIntegration.findUnique({
    where: { organizationId },
  });
  if (!integration) {
    throw new Error("No GitLab integration found for this organization");
  }
  return integration;
}

function apiBase(host: string): string {
  return `${host.replace(/\/+$/, "")}/api/v4`;
}

/**
 * Resolve OAuth app credentials. Per-integration creds (used by self-hosted
 * orgs) take precedence; fall back to env vars for gitlab.com.
 */
export function resolveOAuthCreds(integration: {
  oauthClientId: string | null;
  oauthClientSecretEnc: string | null;
}): { clientId: string; clientSecret: string } {
  if (integration.oauthClientId && integration.oauthClientSecretEnc) {
    return {
      clientId: integration.oauthClientId,
      clientSecret: decryptString(integration.oauthClientSecretEnc),
    };
  }
  const clientId = process.env.GITLAB_CLIENT_ID;
  const clientSecret = process.env.GITLAB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "No GitLab OAuth credentials configured. Set GITLAB_CLIENT_ID/GITLAB_CLIENT_SECRET env vars or attach per-integration credentials.",
    );
  }
  return { clientId, clientSecret };
}

export async function refreshAccessToken(
  integrationId: string,
  refreshToken: string,
  host: string,
): Promise<{ accessToken: string; refreshToken: string; expiresAt: Date }> {
  const integration = await prisma.gitlabIntegration.findUnique({
    where: { id: integrationId },
    select: { oauthClientId: true, oauthClientSecretEnc: true },
  });
  if (!integration) {
    throw new Error(`GitLab integration ${integrationId} not found`);
  }
  const { clientId, clientSecret } = resolveOAuthCreds(integration);

  const res = await gitlabFetch(host, `${host.replace(/\/+$/, "")}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Failed to refresh GitLab token: ${res.status} ${errBody}`);
  }

  const data = await res.json();
  const newAccessToken = data.access_token as string | undefined;
  const expiresIn = data.expires_in as number | undefined;

  if (!newAccessToken || !expiresIn) {
    throw new Error("Invalid token refresh response: missing access_token or expires_in");
  }

  const expiresAt = new Date(Date.now() + expiresIn * 1000);
  const newRefresh = (data.refresh_token as string) ?? refreshToken;

  await prisma.gitlabIntegration.update({
    where: { id: integrationId },
    data: {
      accessToken: encryptString(newAccessToken),
      refreshToken: encryptString(newRefresh),
      tokenExpiresAt: expiresAt,
    },
  });

  return {
    accessToken: newAccessToken,
    refreshToken: newRefresh,
    expiresAt,
  };
}

export async function getAccessToken(organizationId: string): Promise<string> {
  const integration = await getIntegration(organizationId);

  // Refresh if token expires within 5 minutes
  const bufferMs = 5 * 60 * 1000;
  if (integration.tokenExpiresAt.getTime() - Date.now() < bufferMs) {
    console.log(`[gitlab] Token expiring soon for org ${organizationId}, refreshing...`);
    const refreshed = await refreshAccessToken(
      integration.id,
      decryptStringMaybeLegacy(integration.refreshToken),
      integration.gitlabHost,
    );
    return refreshed.accessToken;
  }

  return decryptStringMaybeLegacy(integration.accessToken);
}

async function getHost(organizationId: string): Promise<string> {
  const integration = await getIntegration(organizationId);
  return integration.gitlabHost;
}

/** Checked host origin for git clone URLs, plus git options that pin it and refuse redirects. */
export async function getCloneTarget(organizationId: string): Promise<{ origin: string; gitArgs: string[] }> {
  return gitlabCloneOptions(await getHost(organizationId));
}

// ── Project Operations ──

export interface GitlabProject {
  id: number;
  name: string;
  path_with_namespace: string;
  default_branch: string | null;
  visibility: string;
  web_url: string;
}

export async function listNamespaceProjects(
  organizationId: string,
  namespacePath: string,
): Promise<GitlabProject[]> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const projects: GitlabProject[] = [];
  // groups endpoint covers groups & subgroups; if user enters a username, fall back to /users
  let url: string | null =
    `${apiBase(host)}/groups/${encodeURIComponent(namespacePath)}/projects?per_page=100&include_subgroups=true&archived=false`;

  let isFirst = true;
  while (url) {
    const pageRes: Response = await gitlabFetch(host, url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    // Fallback to /users on first 404 — namespace might be a personal user, not a group
    if (isFirst && pageRes.status === 404) {
      url = `${apiBase(host)}/users/${encodeURIComponent(namespacePath)}/projects?per_page=100&archived=false`;
      const userRes: Response = await gitlabFetch(host, url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!userRes.ok) {
        throw new Error(`Failed to list GitLab projects: ${userRes.status}`);
      }
      const userData = await userRes.json();
      projects.push(...(userData as GitlabProject[]));
      url = parseNextLink(userRes.headers.get("link"));
      isFirst = false;
      continue;
    }

    if (!pageRes.ok) {
      throw new Error(`Failed to list GitLab projects: ${pageRes.status}`);
    }

    const pageData = (await pageRes.json()) as GitlabProject[];
    projects.push(...pageData);
    url = parseNextLink(pageRes.headers.get("link"));
    isFirst = false;
  }

  return projects;
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const match = linkHeader.split(",").find((s) => /rel="next"/.test(s));
  if (!match) return null;
  const urlMatch = match.match(/<([^>]+)>/);
  return urlMatch?.[1] ?? null;
}

// ── Merge Request Operations ──

export interface MergeRequestDetails {
  number: number;
  title: string;
  url: string;
  author: string;
  headSha: string;
  baseSha: string | null;
  /** MR description body (may be empty). Untrusted user content. */
  body: string;
}

export async function getPullRequestDetails(
  organizationId: string,
  projectPath: string,
  mrIid: number,
  signal?: AbortSignal,
): Promise<MergeRequestDetails> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}`,
    { headers: { Authorization: `Bearer ${token}` }, signal },
  );

  if (!res.ok) {
    throw new Error(`Failed to get GitLab MR details: ${res.status}`);
  }

  const data = await res.json();
  return {
    number: data.iid,
    title: data.title,
    url: data.web_url ?? "",
    author: data.author?.name ?? data.author?.username ?? "unknown",
    headSha: data.sha ?? data.diff_refs?.head_sha ?? "",
    baseSha: data.diff_refs?.base_sha ?? null,
    body: data.description ?? "",
  };
}

export async function getPullRequestDiff(
  organizationId: string,
  projectPath: string,
  mrIid: number,
): Promise<string> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  // GitLab returns diffs as JSON entries — synthesise a unified diff.
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}/diffs?per_page=100`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!res.ok) {
    throw new Error(`Failed to get GitLab MR diff: ${res.status}`);
  }

  const entries = (await res.json()) as Array<{
    old_path: string;
    new_path: string;
    new_file: boolean;
    deleted_file: boolean;
    diff: string;
  }>;

  const parts: string[] = [];
  for (const e of entries) {
    const oldPath = e.deleted_file ? "/dev/null" : `a/${e.old_path}`;
    const newPath = e.new_file ? "/dev/null" : `b/${e.new_path}`;
    parts.push(`diff --git a/${e.old_path} b/${e.new_path}`);
    if (e.new_file) parts.push("new file mode 100644");
    if (e.deleted_file) parts.push("deleted file mode 100644");
    parts.push(`--- ${oldPath}`);
    parts.push(`+++ ${newPath}`);
    parts.push(e.diff.replace(/\n$/, ""));
  }

  const diff = parts.join("\n");
  // Raw-fetch ceiling; generated/ignored filtering + the review cap happen downstream.
  return truncateDiff(diff, MAX_FETCH_DIFF_CHARS);
}

export async function createPullRequestComment(
  organizationId: string,
  projectPath: string,
  mrIid: number,
  body: string,
  executionWindow?: ReviewExecutionWindow,
): Promise<number> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const signal = reviewPublicationSignal(executionWindow);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}/notes`,
    {
      signal,
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body }),
    },
  );

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Failed to create GitLab MR note: ${res.status} ${errBody}`);
  }

  const data = await res.json();
  return data.id as number;
}

/**
 * Set (post) a commit status on a GitLab commit. Shows on the MR as a
 * pipeline/status check; a project can require it to pass before merge
 * ("Merge checks → Pipelines must succeed" with an external status). This is
 * the GitLab equivalent of a GitHub check-run — the merge-gating primitive.
 * `state`: "running" | "success" | "failed" | "canceled".
 */
export async function setCommitStatus(
  organizationId: string,
  projectPath: string,
  sha: string,
  state: "running" | "success" | "failed" | "canceled",
  name: string,
  description: string,
  targetUrl?: string,
  executionWindow?: ReviewExecutionWindow,
): Promise<void> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const signal = reviewPublicationSignal(executionWindow);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/statuses/${sha}`,
    {
      signal,
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        state,
        name,
        description: description.slice(0, 255), // GitLab caps the field
        ...(targetUrl ? { target_url: targetUrl } : {}),
      }),
    },
  );

  if (!res.ok) {
    // GitLab 400s when the same (sha, name, state) is posted twice — that's a
    // benign no-op, not a failure worth throwing over.
    const errBody = await res.text();
    if (res.status === 400 && errBody.includes("Cannot transition status")) return;
    throw new Error(`Failed to set GitLab commit status: ${res.status} ${errBody}`);
  }
}

export async function updatePullRequestComment(
  organizationId: string,
  projectPath: string,
  mrIid: number,
  noteId: number,
  body: string,
  executionWindow?: ReviewExecutionWindow,
): Promise<void> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const signal = reviewPublicationSignal(executionWindow);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}/notes/${noteId}`,
    {
      signal,
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body }),
    },
  );

  if (!res.ok) {
    throw new Error(`Failed to update GitLab MR note: ${res.status}`);
  }
}

export async function createInlineComment(
  organizationId: string,
  projectPath: string,
  mrIid: number,
  filePath: string,
  line: number,
  body: string,
): Promise<number> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);

  // GitLab inline (positional) discussions need diff_refs from the MR.
  const mrRes = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!mrRes.ok) {
    throw new Error(`Failed to get MR for inline comment: ${mrRes.status}`);
  }
  const mrData = await mrRes.json();
  const refs = mrData.diff_refs as { base_sha: string; head_sha: string; start_sha: string } | undefined;
  if (!refs) {
    throw new Error("MR has no diff_refs — cannot create inline comment");
  }

  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}/discussions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        body,
        position: {
          base_sha: refs.base_sha,
          head_sha: refs.head_sha,
          start_sha: refs.start_sha,
          position_type: "text",
          new_path: filePath,
          old_path: filePath,
          new_line: line,
        },
      }),
    },
  );

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Failed to create GitLab inline comment: ${res.status} ${errBody}`);
  }

  const data = await res.json();
  return data.id as number;
}

// ── Repository Tree & Content ──

/**
 * Fetch the HEAD commit SHA of a branch in a single cheap request, used to
 * validate a cached file tree before re-walking it. Returns null on failure
 * so callers can fall back to walking the tree.
 */
export async function getBranchHead(
  organizationId: string,
  projectPath: string,
  branch: string,
): Promise<string | null> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/repository/branches/${encodeURIComponent(branch)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    console.warn(`[gitlab] Failed to get branch head for ${branch}: ${res.status}`);
    return null;
  }
  const data = await res.json();
  return data.commit?.id ?? null;
}

export async function getRepositoryTree(
  organizationId: string,
  projectPath: string,
  branch: string,
): Promise<string[]> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const paths: string[] = [];
  const TIMEOUT_MS = 15_000;
  const MAX_RETRIES = 3;

  async function fetchWithRetry(url: string): Promise<Response | null> {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const res = await gitlabFetch(host, url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });

        if (res.status === 429) {
          const retryAfter = res.headers.get("retry-after");
          const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : 2000 * (attempt + 1);
          console.warn(`[gitlab] Rate limited, waiting ${waitMs}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }

        return res;
      } catch (err) {
        if (attempt === MAX_RETRIES - 1) {
          console.warn(`[gitlab] Failed to fetch tree after ${MAX_RETRIES} attempts:`, safeErrorDetails(err));
          return null;
        }
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  // GitLab supports recursive tree traversal in a single endpoint with pagination.
  let url: string | null =
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/repository/tree?ref=${encodeURIComponent(branch)}&recursive=true&per_page=100&pagination=keyset`;

  while (url) {
    const res = await fetchWithRetry(url);
    if (!res || !res.ok) {
      if (res) console.warn(`[gitlab] Failed to fetch tree: ${res.status}`);
      break;
    }

    const items = (await res.json()) as Array<{ type: string; path: string }>;
    for (const item of items) {
      if (item.type === "blob") paths.push(item.path);
    }

    url = parseNextLink(res.headers.get("link"));
  }

  return paths;
}

export async function getFileContent(
  organizationId: string,
  projectPath: string,
  branch: string,
  filePath: string,
): Promise<string> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/repository/files/${encodeURIComponent(filePath)}/raw?ref=${encodeURIComponent(branch)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!res.ok) {
    throw Object.assign(new Error(`Failed to get GitLab file content: ${res.status}`), { status: res.status });
  }

  return res.text();
}

// ── Webhooks ──
//
// Group-level hooks are a Premium feature on gitlab.com. To stay on the free tier
// and remain self-hosted-friendly, we register one project hook per repo at sync
// time. Each hook carries the same shared secret stored on the integration.

export async function createProjectWebhook(
  organizationId: string,
  projectPath: string,
  callbackUrl: string,
  secret: string,
  expectedBinding?: { id: string; gitlabHost: string; namespacePath: string },
): Promise<number> {
  const integration = await getIntegration(organizationId);
  const binding = expectedBinding ?? integration;
  const checkBinding = (current: typeof integration | null) => {
    if (!current || current.id !== binding.id || current.gitlabHost !== binding.gitlabHost
      || current.namespacePath !== binding.namespacePath || current.webhookSecret !== secret) {
      throw new WebhookSetupError("GitLab connection changed during setup. Retry setup for the current connection.");
    }
  };
  checkBinding(integration);
  // Use the token and host from the same verified binding. Listing already refreshes
  // tokens; rereading either separately could target a newly reconnected instance.
  if (integration.tokenExpiresAt.getTime() - Date.now() < 60_000) {
    throw new WebhookSetupError("GitLab authorization expired during setup. Retry setup to refresh it.");
  }
  const token = decryptStringMaybeLegacy(integration.accessToken);
  const host = integration.gitlabHost;
  const endpoint = `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/hooks`;
  // Ownership marker only; the receiver still authenticates the secret header.
  const ownedUrl = new URL(callbackUrl);
  ownedUrl.searchParams.set("octopus_org", organizationId);
  ownedUrl.searchParams.set("octopus_connection", integration.id);
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  return withWebhookSetupLock([`binding:gitlab:${organizationId}`, `gitlab:${host}:${projectPath}`], async (tx) => {
    checkBinding(await tx.gitlabIntegration.findUnique({ where: { organizationId } }));
    const deadline = AbortSignal.timeout(45_000);
    type Hook = { id: number; url: string; merge_requests_events?: boolean; note_events?: boolean; enable_ssl_verification?: boolean; alert_status?: string; disabled_until?: string | null; token_present?: boolean };
    const hooks: Hook[] = [];
    for (let page = 1; ; page++) {
      if (page > 20) throw new WebhookSetupError("GitLab has too many project webhooks to check safely. Check the project's webhook settings.");
      const response = await gitlabFetch(host, `${endpoint}?per_page=100&page=${page}`, { headers, signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]) });
      if (!response.ok) throw new WebhookSetupError("Could not check GitLab project webhooks. Confirm Maintainer access and the API scope, then retry setup.");
      const data = await response.json() as Hook[];
      if (!Array.isArray(data)) throw new WebhookSetupError("GitLab returned an invalid webhook list. Retry setup.");
      hooks.push(...data);
      if (!response.headers.get("x-next-page") && data.length < 100) break;
    }
    const owned = hooks.find(h => h.url === ownedUrl.toString());
    if (owned) {
      if (!owned.merge_requests_events || !owned.note_events
        || owned.enable_ssl_verification === false || owned.token_present === false
        || (owned.alert_status && owned.alert_status !== "executable") || owned.disabled_until) {
        throw new WebhookSetupError("The existing Mergwell GitLab webhook needs attention. Check its URL, secret token, merge-request/comment events, TLS verification and enabled state in project settings, then retry setup.");
      }
      return owned.id;
    }
    if (hooks.some(h => {
      try {
        const url = new URL(h.url);
        const callback = new URL(callbackUrl);
        return url.origin === callback.origin && url.pathname === callback.pathname
          && (!url.searchParams.get("octopus_org") || url.searchParams.get("octopus_org") === organizationId);
      } catch { return false; }
    })) {
      throw new WebhookSetupError(`An existing GitLab webhook has no saved ownership evidence. Open “Repair an existing webhook” only after confirming it belongs to this organization. Use the current saved secret token and exact connection-specific callback URL from those details, verify its events, then retry. No duplicate was created.`);
    }
    checkBinding(await tx.gitlabIntegration.findUnique({ where: { organizationId } }));
    const response = await gitlabFetch(host, endpoint, {
      method: "POST", headers, signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]),
      body: JSON.stringify({ url: ownedUrl.toString(), token: secret, merge_requests_events: true, note_events: true, push_events: false, enable_ssl_verification: true }),
    });
    if (!response.ok) throw new WebhookSetupError("Could not create the GitLab project webhook. Confirm Maintainer access and the API scope, then retry setup.");
    const data = await response.json() as { id?: number };
    if (!Number.isSafeInteger(data.id) || !data.id) throw new WebhookSetupError("GitLab did not confirm the new webhook. Retry setup to check whether it was created.");
    return data.id;
  });
}

export async function deleteProjectWebhook(
  organizationId: string,
  projectPath: string,
  hookId: number,
): Promise<void> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const res = await gitlabFetch(host,
    `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/hooks/${hookId}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );

  if (!res.ok) {
    console.error(`[gitlab] Failed to delete webhook: ${res.status}`);
  }
}

/** Paginate metadata even when individual patches or the provider diff are limited. */
export async function getPullRequestReviewInput(organizationId: string, projectPath: string, mrIid: number, expectedHead: string | null): Promise<{ input: ReviewInput; rawDiff: string }> {
  const token = await getAccessToken(organizationId);
  const host = await getHost(organizationId);
  const base = `${apiBase(host)}/projects/${encodeURIComponent(projectPath)}/merge_requests/${mrIid}`;
  const read = async (suffix: string) => {
    const response = await gitlabFetch(host, base + suffix, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error(`Failed to get GitLab review input: ${response.status}`);
    return response;
  };
  type Metadata = { sha?: string; diff_refs?: { head_sha?: string; base_sha?: string }; changes_count?: string };
  const before = await readReviewJson<Metadata>(await read(""));
  const headSha = before.diff_refs?.head_sha ?? before.sha;
  const baseSha = before.diff_refs?.base_sha ?? null;
  if (!headSha || (expectedHead && headSha !== expectedHead)) throw new Error("MR revision changed before review input was fetched");
  const files: ReviewFileInput[] = [];
  let inventoryComplete = false;
  let sourceChars = 0, supportingChars = 0;
  for (let page = 1; page <= 30; page++) {
    const response = await read(`/diffs?per_page=100&page=${page}`);
    const entries = await readReviewJson(response);
    if (!Array.isArray(entries)) throw new Error("Invalid GitLab changed-file response");
    for (const e of entries) {
      if (typeof e.new_path !== "string" || typeof e.old_path !== "string") throw new Error("Invalid GitLab changed-file entry");
      const source = reviewFilePriority(e.new_path) === 0;
      const remaining = source ? MAX_FETCH_DIFF_CHARS * 2 - sourceChars : MAX_FETCH_DIFF_CHARS / 2 - supportingChars;
      const patch = typeof e.diff === "string" && e.diff.length <= Math.min(MAX_FETCH_DIFF_CHARS, remaining) ? e.diff : undefined;
      if (source) sourceChars += patch?.length ?? 0;
      else supportingChars += patch?.length ?? 0;
      files.push({ path: e.new_path, previousPath: e.old_path, change: e.new_file ? "added" : e.deleted_file ? "removed" : e.renamed_file ? "renamed" : "modified", patch, unavailable: e.collapsed || e.too_large ? "GitLab omitted or collapsed this patch" : typeof e.diff === "string" && patch === undefined ? "File exceeds retained patch budget" : undefined });
    }
    if (!response.headers.get("x-next-page")) { inventoryComplete = true; break; }
  }
  const after = await readReviewJson<Metadata>(await read(""));
  if ((after.diff_refs?.head_sha ?? after.sha) !== headSha || (after.diff_refs?.base_sha ?? null) !== baseSha) throw new Error("MR revision changed while review input was being fetched");
  const expectedFiles = /^\d+$/.test(String(before.changes_count)) ? Number(before.changes_count) : null;
  inventoryComplete = inventoryComplete && expectedFiles !== null && files.length === expectedFiles && Boolean(baseSha);
  const rawDiff = files.map(f => `diff --git a/${f.previousPath ?? f.path} b/${f.path}\n${f.patch ?? ""}\n`).join("");
  return { rawDiff, input: { provider: "gitlab", headSha, baseSha, files, expectedFiles, inventoryComplete, limitations: inventoryComplete ? [] : ["GitLab changed-file inventory could not be verified completely."] } };
}
