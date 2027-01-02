import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, readdir, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { getInstallationToken, getFileContent as ghGetFileContent, getRepositoryDetails } from "@/lib/github";
import { githubIndexRateScope } from "@/lib/github-index-rate-scope";
import { githubIndexFetch, GitHubIndexDeferredError, GitHubIndexUnavailableError } from "@/lib/github-index-fetch";
import * as bitbucketLib from "@/lib/bitbucket";
import * as gitlabLib from "@/lib/gitlab";
import * as forgejoLib from "@/lib/forgejo";
import { ForgejoResponseTooLargeError } from "@/lib/forgejo-http";
import { ensureCollection, upsertChunks, deleteRepoFileChunks } from "@/lib/qdrant";
import { PROVIDER_BLOCK_INDEX_LOG } from "@/lib/index-log-safety";
import { generateSparseVectors } from "@/lib/sparse-vector";
import { IGNORE_FILES, parseIgnoreFiles, type Ignore } from "@/lib/octopus-ignore";
import { shouldIndex, chunkText, treeBlobs, MAX_FILE_SIZE, exceedsMaxFileSize } from "@/lib/index-chunking";

const execFileAsync = promisify(execFile);

const GITHUB_API = "https://api.github.com";

interface TreeItem {
  path: string;
  type: string;
  sha: string;
  size?: number;
}

export type LogLevel = "info" | "success" | "error" | "warning";

export type OnLog = (message: string, level?: LogLevel) => void;

export interface Contributor {
  login: string;
  avatarUrl: string;
  contributions: number;
}

export interface IndexStats {
  totalFiles: number;
  indexedFiles: number;
  totalChunks: number;
  totalVectors: number;
  contributorCount: number;
  contributors: Contributor[];
  durationMs: number;
  /** Set when GitHub reported a different default branch than the caller passed in. */
  resolvedDefaultBranch?: string;
}

export async function indexRepository(
  attempt: { repoId: string; indexAttemptId: string },
  fullName: string,
  defaultBranch: string,
  installationId: number,
  onLog: OnLog = () => {},
  signal?: AbortSignal,
  provider: string = "github",
  organizationId?: string,
  /** Pre-resolved token (e.g. GITHUB_TOKEN from Actions). Skips getInstallationToken when provided. */
  providedToken?: string,
  allowPausedProbe = false,
): Promise<IndexStats> {
  const { repoId } = attempt;
  const owner = { ...attempt, signal };
  const startTime = Date.now();

  const allChunks: {
    text: string;
    filePath: string;
    startLine: number;
    endLine: number;
  }[] = [];

  let totalFileCount = 0;
  let processed = 0;
  let skipped = 0;
  let failedFiles = 0;
  let contributorCount = 0;
  let contributors: Contributor[] = [];
  let resolvedDefaultBranch: string | undefined;
  let emptyRepository = false;

  if (provider === "forgejo") {
    if (!organizationId) throw new Error("Forgejo indexing requires an organization");
    // Use the validated API transport for user-supplied hosts. A git subprocess
    // would resolve the host independently and bypass its network restrictions.
    await forgejoLib.runWithForgejoRepository(repoId, async () => {
      onLog(`Fetching Forgejo repository ${fullName}@${defaultBranch}...`);
      const head = await forgejoLib.getBranchHead(organizationId, fullName, defaultBranch);
      if (!head) throw new Error("Forgejo did not return a repository revision");
      const paths = await forgejoLib.getRepositoryTree(organizationId, fullName, head);
      totalFileCount = paths.length;
      emptyRepository = paths.length === 0;
      const ignoreContents: string[] = [];
      for (const ignoreFile of IGNORE_FILES) {
        if (paths.includes(ignoreFile)) ignoreContents.push(await forgejoLib.getFileContent(organizationId, fullName, head, ignoreFile, { strict: true }));
      }
      const ig = parseIgnoreFiles(ignoreContents);
      for (const filePath of paths.filter(p => shouldIndex(p, undefined, ig))) {
        signal?.throwIfAborted();
        let content: string;
        try {
          content = await forgejoLib.getFileContent(organizationId, fullName, head, filePath, { strict: true });
        } catch (error) {
          if (!(error instanceof ForgejoResponseTooLargeError)) throw error;
          skipped++;
          continue;
        }
        if (exceedsMaxFileSize(content) || content.includes("\0")) {
          skipped++;
          continue;
        }
        allChunks.push(...chunkText(content, filePath).map(chunk => ({ ...chunk, filePath })));
        processed++;
      }
      onLog(`Processed ${processed} files, skipped ${skipped}`, "success");
    });
  } else if ((provider === "bitbucket" || provider === "gitlab") && organizationId) {
    // ── Bitbucket / GitLab indexing flow (clone-based) ──
    const isGl = provider === "gitlab";
    onLog(`Authenticating with ${isGl ? "GitLab" : "Bitbucket"}...`);
    const token = isGl
      ? await gitlabLib.getAccessToken(organizationId)
      : await bitbucketLib.getAccessToken(organizationId);
    onLog(`${isGl ? "GitLab" : "Bitbucket"} authentication successful`, "success");

    // 1. Shallow clone the repo
    const cloneDir = join(tmpdir(), `octopus-${isGl ? "gl" : "bb"}-${repoId}-${Date.now()}`);
    let cloneUrl: string;
    let cloneConfig: string[] = [];
    if (isGl) {
      const target = await gitlabLib.getCloneTarget(organizationId);
      cloneUrl = `${target.origin}/${fullName}.git`;
      cloneConfig = target.gitArgs;
    } else {
      const [workspace, repoSlug] = fullName.split("/");
      cloneUrl = `https://bitbucket.org/${workspace}/${repoSlug}.git`;
    }
    // GitLab's git smart-http server requires Basic auth (Bearer is rejected);
    // Bitbucket accepts a Bearer header. Build the auth header per provider —
    // never embed the token in the URL, since git surfaces the cmd in error logs.
    const gitAuthHeader = isGl
      ? `Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`
      : `Bearer ${token}`;

    try {
      onLog(`Cloning ${fullName}@${defaultBranch}...`);
      const cloneController = new AbortController();
      if (signal) {
        signal.addEventListener("abort", () => cloneController.abort(), { once: true });
      }
      try {
        await execFileAsync("git", [
          ...cloneConfig,
          "clone",
          "--depth", "1",
          "--branch", defaultBranch,
          "--single-branch",
          cloneUrl,
          cloneDir,
        ], {
          timeout: 120_000,
          signal: cloneController.signal,
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.extraHeader",
            GIT_CONFIG_VALUE_0: `Authorization: ${gitAuthHeader}`,
          },
        });
      } catch (err) {
        const stderr = (err as { stderr?: string }).stderr ?? "";
        const msg = err instanceof Error ? err.message : String(err);
        const combined = `${stderr}\n${msg}`.toLowerCase();
        const looksEmpty =
          combined.includes("remote branch") && combined.includes("not found") ||
          combined.includes("couldn't find remote ref") ||
          combined.includes("you appear to have cloned an empty repository") ||
          combined.includes("warning: you appear to have cloned an empty");
        if (looksEmpty) {
          onLog(
            `Repository '${fullName}' appears to be empty: there are no files on branch '${defaultBranch}' to index. Push some code to the repository and try again.`,
            "error",
          );
          throw new Error(
            `Repository is empty: no files to index on branch '${defaultBranch}'. Push some code and retry indexing.`,
          );
        }
        throw err;
      }
      onLog("Repository cloned successfully", "success");

      // 2. Walk the cloned directory to get all file paths
      onLog(`Scanning repository files...`);
      const allPaths: string[] = [];

      const MAX_DEPTH = 50;
      async function walkDir(dir: string, prefix: string, depth = 0) {
        if (depth > MAX_DEPTH) throw new Error("Repository exceeds the supported directory depth");
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === ".git") continue;
          if (entry.isSymbolicLink()) continue; // skip symlinks to avoid infinite loops
          const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            await walkDir(join(dir, entry.name), relPath, depth + 1);
          } else if (entry.isFile()) {
            allPaths.push(relPath);
          }
        }
      }

      await walkDir(cloneDir, "");

      // Check for the ignore files
      const ignoreContents: string[] = [];
      for (const ignoreFile of IGNORE_FILES) {
        if (!allPaths.includes(ignoreFile)) continue;
        try {
          ignoreContents.push(await readFile(join(cloneDir, ignoreFile), "utf-8"));
          onLog(`Found ${ignoreFile} — applying custom ignore rules`, "info");
        } catch {
          throw new Error(`Indexing incomplete: could not read ${ignoreFile}`);
        }
      }
      const ig = parseIgnoreFiles(ignoreContents);

      const filePaths = allPaths.filter((p) => shouldIndex(p, undefined, ig));
      totalFileCount = allPaths.length;

      onLog(`Found ${allPaths.length} total files, ${filePaths.length} eligible for indexing`, "success");

      // 3. Read file contents from disk
      onLog("Processing file contents...");

      for (let i = 0; i < filePaths.length; i++) {
        signal?.throwIfAborted();

        const filePath = filePaths[i];
        try {
          const fullPath = join(cloneDir, filePath);
          const fileStat = await stat(fullPath);

          if (fileStat.size > MAX_FILE_SIZE) {
            skipped++;
            continue;
          }

          const content = await readFile(fullPath, "utf-8");

          if (content.includes("\0")) {
            skipped++;
            continue;
          }

          const chunks = chunkText(content, filePath);
          for (const chunk of chunks) {
            allChunks.push({
              text: chunk.text,
              filePath,
              startLine: chunk.startLine,
              endLine: chunk.endLine,
            });
          }
          processed++;
        } catch {
          failedFiles++;
        }

        if (processed > 0 && i % 100 === 0) {
          onLog(`Processing files... ${processed}/${filePaths.length}`);
        }
      }

      onLog(`Processed ${processed} files, skipped ${skipped}, created ${allChunks.length} chunks`, "success");
    } finally {
      // Clean up cloned directory
      try {
        await rm(cloneDir, { recursive: true, force: true });
      } catch {
        console.warn(`[indexer] Failed to clean up clone dir: ${cloneDir}`);
      }
    }
  } else {
    // ── GitHub indexing flow ──
    onLog("Authenticating with GitHub...");
    const token = providedToken ?? await getInstallationToken(installationId, signal,
      (url, init) => githubIndexFetch("github-index-app", url, init, allowPausedProbe));
    let rateScope: string;
    try { rateScope = await githubIndexRateScope({ installationId, providedToken }); }
    catch {
      signal?.throwIfAborted();
      throw new GitHubIndexUnavailableError();
    }
    const indexFetch = (url: string, init?: RequestInit, returnTree451 = false) => {
      const mayProbe = allowPausedProbe;
      allowPausedProbe = false;
      return githubIndexFetch(rateScope, url, init, mayProbe, returnTree451);
    };
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    };
    onLog("GitHub authentication successful", "success");

    // 1. Get repo tree. The stored default branch can be stale (e.g. webhook
    // payload omitted it and we fell back to "main" on a master repo), so on
    // 404 we re-resolve the branch from the repo metadata before giving up.
    let activeBranch = defaultBranch;

    onLog(`Fetching repository tree for ${fullName}@${activeBranch}...`);
    let treeRes = await indexFetch(
      `${GITHUB_API}/repos/${fullName}/git/trees/${encodeURIComponent(activeBranch)}?recursive=1`,
      { headers, signal }, true,
    );

    let branchExists = false;
    if (!treeRes.ok && treeRes.status === 404) {
      const [owner, repoName] = fullName.split("/");
      const details = await getRepositoryDetails(installationId, owner, repoName, token, signal, indexFetch);
      if (!details) {
        onLog(`Repository not found or GitHub App lacks access to ${fullName}`, "error");
        onLog("Go to GitHub Settings → Applications → Configure to grant access", "warning");
        throw new Error(`GitHub App does not have access to ${fullName}`);
      }
      if (details.default_branch !== activeBranch) {
        onLog(`Default branch mismatch: stored '${activeBranch}', actual '${details.default_branch}' — retrying`, "warning");
        activeBranch = details.default_branch;
        resolvedDefaultBranch = details.default_branch;
        treeRes = await indexFetch(
          `${GITHUB_API}/repos/${fullName}/git/trees/${encodeURIComponent(activeBranch)}?recursive=1`,
          { headers, signal }, true,
        );
      }
    }

    // GitHub can return 404 for an existing branch whose commit references
    // Git's empty tree. Verify the commit instead of calling it a missing branch.
    if (!treeRes.ok && treeRes.status === 404) {
      const commitRes = await indexFetch(
        `${GITHUB_API}/repos/${fullName}/commits/${encodeURIComponent(activeBranch)}`,
        { headers, signal },
      );
      if (commitRes.ok) {
        branchExists = true;
        const commit = await commitRes.json();
        emptyRepository = commit.commit?.tree?.sha === "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
      } else if (commitRes.status !== 404 && commitRes.status !== 422) {
        throw new Error(`Failed to verify branch '${activeBranch}': HTTP ${commitRes.status}`);
      }
    }
    if (!treeRes.ok && treeRes.status === 409) {
      const error = await treeRes.json();
      emptyRepository = error.message === "Git Repository is empty.";
    }
    if (!treeRes.ok && !emptyRepository) {
      if (treeRes.status === 404) {
        if (branchExists) throw new Error(`GitHub returned no tree for existing branch '${activeBranch}' on ${fullName}`);
        onLog(`Branch '${activeBranch}' not found on ${fullName}`, "error");
        throw new Error(`Branch '${activeBranch}' not found on ${fullName}`);
      }
      onLog(treeRes.status === 451 ? PROVIDER_BLOCK_INDEX_LOG : `Failed to fetch tree: HTTP ${treeRes.status}`, "error");
      throw Object.assign(new Error(`Failed to fetch tree: ${treeRes.status}`), { status: treeRes.status, providerBlock: treeRes.status === 451 });
    }

    const treeData = emptyRepository ? { tree: [] } : await treeRes.json();
    if (!Array.isArray(treeData.tree)) throw new Error("Invalid repository tree response from GitHub");
    if (treeData.truncated) throw new Error("GitHub returned a partial repository tree; indexing was not completed");
    const allItems = treeData.tree as TreeItem[];
    emptyRepository = allItems.length === 0;
    if (emptyRepository) {
      onLog(`Branch '${activeBranch}' has no files yet. Pull requests can still be reviewed.`, "info");
    }

    // Check for the ignore files
    const ignoreContents: string[] = [];
    for (const ignoreFile of IGNORE_FILES) {
      if (!allItems.some((item) => item.type === "blob" && item.path === ignoreFile)) continue;
      try {
        const [owner, repoName] = fullName.split("/");
        const ignoreContent = await ghGetFileContent(installationId, owner, repoName, activeBranch, ignoreFile, token, signal, indexFetch);
        if (ignoreContent === null) throw new Error(`Missing ${ignoreFile} content`);
        if (ignoreContent) {
          ignoreContents.push(ignoreContent);
          onLog(`Found ${ignoreFile} — applying custom ignore rules`, "info");
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof GitHubIndexDeferredError || error instanceof GitHubIndexUnavailableError) throw error;
        throw new Error(`Indexing incomplete: could not read ${ignoreFile}`);
      }
    }
    const ig = parseIgnoreFiles(ignoreContents);

    const blobs = treeBlobs(allItems);
    const files: TreeItem[] = blobs.filter((item) => shouldIndex(item.path, item.size, ig));
    totalFileCount = blobs.length;

    onLog(`Found ${blobs.length} total files, ${files.length} eligible for indexing`, "success");

    // 1b. Fetch contributors
    try {
      const contribRes = await indexFetch(
        `${GITHUB_API}/repos/${fullName}/contributors?per_page=30`,
        { headers, signal },
      );
      if (contribRes.ok) {
        const contribData = await contribRes.json();
        if (Array.isArray(contribData)) {
          contributors = contribData.map((c: { login: string; avatar_url: string; contributions: number }) => ({
            login: c.login,
            avatarUrl: c.avatar_url,
            contributions: c.contributions,
          }));
          const linkHeader = contribRes.headers.get("link");
          if (linkHeader) {
            const match = linkHeader.match(/page=(\d+)>; rel="last"/);
            contributorCount = match ? parseInt(match[1], 10) * 30 : contributors.length;
          } else {
            contributorCount = contributors.length;
          }
        }
      }
      onLog(`Found ${contributorCount} contributors`, "success");
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof GitHubIndexDeferredError || error instanceof GitHubIndexUnavailableError) throw error;
      onLog("Could not fetch contributor count", "warning");
    }

    // 2. Fetch file contents and chunk
    onLog("Fetching and chunking file contents...");
    const CONCURRENCY = 10;

    // Per-blob fetch timeout. Without this, a stalled GitHub blob response hangs
    // the whole Promise.all batch indefinitely (see tgoskits incident).
    const BLOB_FETCH_TIMEOUT_MS = 30_000;

    async function fetchWithTimeout(url: string): Promise<Response> {
      const timeout = AbortSignal.timeout(BLOB_FETCH_TIMEOUT_MS);
      return indexFetch(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    }

    function skip(filePath: string, reason: string, failed = true) {
      if (failed) failedFiles++;
      else skipped++;
      onLog(`Skipped ${filePath}: ${reason}`, "warning");
    }

    let deniedBlobStatus: number | undefined;
    let deferred: GitHubIndexDeferredError | GitHubIndexUnavailableError | undefined;

    async function fetchBlob(file: TreeItem): Promise<void> {
      try {
        const url = `${GITHUB_API}/repos/${fullName}/git/blobs/${file.sha}`;
        let blobRes = await fetchWithTimeout(url);
        if (blobRes.status === 403) {
          await delay(5_000, undefined, { signal });
          blobRes = await fetchWithTimeout(url);
        }

        if (!blobRes.ok) {
          if (blobRes.status === 403 || blobRes.status === 429) {
            deniedBlobStatus ??= blobRes.status;
            skip(file.path, `HTTP ${blobRes.status}`);
            return;
          }
          skip(file.path, `HTTP ${blobRes.status}`);
          return;
        }

        const blobData = await blobRes.json();
        processBlob(blobData, file.path);
      } catch (err) {
        signal?.throwIfAborted();
        if (err instanceof GitHubIndexDeferredError || err instanceof GitHubIndexUnavailableError) { deferred ??= err; return; }
        const msg = err instanceof Error ? err.message : String(err);
        skip(file.path, msg);
      }
    }

    function processBlob(blobData: { encoding: string; content?: string }, filePath: string) {
      if (blobData.encoding !== "base64") {
        skip(filePath, `unsupported encoding '${blobData.encoding}'`);
        return;
      }
      if (!blobData.content) {
        skip(filePath, "empty blob content", false);
        return;
      }

      const content = Buffer.from(blobData.content, "base64").toString("utf-8");

      if (content.includes("\0")) {
        skip(filePath, "binary content (null byte)", false);
        return;
      }

      const chunks = chunkText(content, filePath);
      for (const chunk of chunks) {
        allChunks.push({
          text: chunk.text,
          filePath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
        });
      }
      processed++;
    }

    for (let i = 0; i < files.length; i += CONCURRENCY) {
      signal?.throwIfAborted();
      const batch = files.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(batch.map(fetchBlob));
      signal?.throwIfAborted();
      const rejected = settled.find(result => result.status === "rejected");
      if (rejected?.status === "rejected") throw rejected.reason;
      if (deferred) throw deferred;
      if (deniedBlobStatus !== undefined) {
        throw Object.assign(new Error("GitHub denied blob requests"), { status: deniedBlobStatus });
      }
      if (processed > 0) {
        onLog(`Processing files... ${processed}/${files.length}`);
      }
    }

    onLog(`Processed ${processed} files, skipped ${skipped}, created ${allChunks.length} chunks`, "success");
  }

  signal?.throwIfAborted();
  if (failedFiles > 0) {
    throw new Error(`Indexing incomplete: ${failedFiles} eligible file(s) could not be read`);
  }

  if (allChunks.length === 0) {
    if (emptyRepository) {
      signal?.throwIfAborted();
      await ensureCollection(signal);
    }
    signal?.throwIfAborted();
    onLog("No indexable content found", "warning");
    return {
      totalFiles: totalFileCount,
      indexedFiles: processed,
      totalChunks: 0,
      totalVectors: 0,
      contributorCount,
      contributors,
      durationMs: Date.now() - startTime,
      resolvedDefaultBranch,
    };
  }

  // 3. Ensure Qdrant collection exists
  onLog("Preparing vector database...");
  await ensureCollection(signal);
  onLog("Vector database ready", "success");

  // 5. Create embeddings in batches
  const texts = allChunks.map((c) => c.text);
  const totalBatches = Math.ceil(texts.length / 512);
  onLog(`Generating embeddings for ${texts.length} chunks (${totalBatches} batch${totalBatches > 1 ? "es" : ""})...`);

  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 512) {
    signal?.throwIfAborted();

    const batch = texts.slice(i, i + 512);
    const batchNum = Math.floor(i / 512) + 1;
    if (totalBatches > 1) {
      onLog(`Processing embedding batch ${batchNum}/${totalBatches}...`);
    }

    const { createEmbeddings: embed } = await import("@/lib/embeddings");
    const batchVectors = await embed(batch, undefined, signal);
    if (batchVectors.length !== batch.length || batchVectors.some(vector => vector.length === 0)) {
      throw new Error("Indexing incomplete: embedding results do not cover every chunk");
    }
    vectors.push(...batchVectors);
  }

  onLog(`Generated ${vectors.length} embeddings`, "success");

  signal?.throwIfAborted();

  // 6. Upsert to Qdrant
  const sparseVectors = generateSparseVectors(texts);

  const indexedAt = new Date().toISOString();
  const points = allChunks.map((chunk, i) => ({
    id: crypto.randomUUID(),
    vector: vectors[i],
    sparseVector: sparseVectors[i],
    payload: {
      repoId,
      fullName,
      filePath: chunk.filePath,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      text: chunk.text,
      language: chunk.filePath.split(".").pop() ?? "unknown",
      indexedAt,
    },
  }));

  const qdrantBatches = Math.ceil(points.length / 100);
  onLog(`Storing ${points.length} vectors in database (${qdrantBatches} batch${qdrantBatches > 1 ? "es" : ""})...`);
  await upsertChunks(points, owner);
  signal?.throwIfAborted();
  onLog(`Successfully stored ${points.length} vectors`, "success");

  return {
    totalFiles: totalFileCount,
    indexedFiles: processed,
    totalChunks: allChunks.length,
    totalVectors: points.length,
    contributorCount,
    contributors,
    durationMs: Date.now() - startTime,
    resolvedDefaultBranch,
  };
}

/**
 * Load the ignore files from the default branch for the incremental path. Only
 * a confirmed absence (the provider answers 404) means "no rules" for that
 * file. Any other failed read throws, so nothing is indexed without the rules;
 * the webhook then marks the repository stale for a full re-index.
 */
async function loadIncrementalIgnore(
  provider: string,
  fullName: string,
  defaultBranch: string,
  installationId: number,
  organizationId?: string,
): Promise<Ignore | undefined> {
  const contents: (string | null)[] = [];
  for (const ignoreFile of IGNORE_FILES) {
    try {
      if (provider === "github") {
        const [owner, repoName] = fullName.split("/");
        contents.push(await ghGetFileContent(installationId, owner, repoName, defaultBranch, ignoreFile, undefined, undefined, undefined, { failOnError: true }));
      } else if (provider === "bitbucket" && organizationId) {
        const [workspace, repoSlug] = fullName.split("/");
        contents.push(await bitbucketLib.getFileContent(organizationId, workspace, repoSlug, defaultBranch, ignoreFile));
      } else if (provider === "gitlab" && organizationId) {
        contents.push(await gitlabLib.getFileContent(organizationId, fullName, defaultBranch, ignoreFile));
      }
    } catch (error) {
      if ((error as { status?: number }).status === 404) continue;
      throw new Error(`Indexing incomplete: could not read ${ignoreFile}`, { cause: error });
    }
  }
  return parseIgnoreFiles(contents);
}

/**
 * Update the active index generation in place for files changed by a merged PR.
 */
export async function incrementalIndex(
  owner: { repoId: string; activeIndexGeneration: string | null },
  fullName: string,
  defaultBranch: string,
  installationId: number,
  changedFiles: { filename: string; status: string }[],
  provider: string = "github",
  organizationId?: string,
): Promise<{ updatedFiles: number; removedFiles: number; newVectors: number }> {
  const { repoId } = owner;
  const removed = changedFiles
    .filter((f) => f.status === "removed")
    .map((f) => f.filename);
  // Extension/path rules first (no I/O); only fetch .octopusignore when something survives them.
  const candidates = changedFiles.filter((f) => f.status !== "removed" && shouldIndex(f.filename));
  const ig = candidates.length > 0
    ? await loadIncrementalIgnore(provider, fullName, defaultBranch, installationId, organizationId)
    : undefined;
  const addedOrModified = candidates
    .filter((f) => shouldIndex(f.filename, undefined, ig))
    .map((f) => f.filename);

  // GitHub: read ahead until one changed file is readable, normally a single
  // read. A renamed branch and a PR merged into another branch can both leave
  // every file unreadable; only a confirmed branch change stops the update,
  // before anything is deleted. The caller then marks the repository stale and
  // the full index resolves the new name.
  const readAhead = new Map<string, string | null>();
  if (provider === "github" && addedOrModified.length > 0) {
    const [ownerName, repoName] = fullName.split("/");
    for (const filePath of addedOrModified) {
      const content = await ghGetFileContent(installationId, ownerName, repoName, defaultBranch, filePath).catch(() => {
        console.warn(`[indexer:incremental] Failed to fetch ${filePath}, skipping`);
        return null;
      });
      readAhead.set(filePath, content);
      if (content !== null) break;
    }
    if (![...readAhead.values()].some((content) => content !== null)) {
      const details = await getRepositoryDetails(installationId, ownerName, repoName);
      if (details && details.default_branch !== defaultBranch) {
        throw new Error("Indexing incomplete: the default branch changed");
      }
    }
  }

  // 1. Delete chunks for all changed files (removed + modified + added that had old version)
  const allChangedPaths = [...new Set([...removed, ...addedOrModified])];
  if (allChangedPaths.length > 0) {
    await ensureCollection();
    await deleteRepoFileChunks(owner, allChangedPaths);
  }

  // 2. Fetch and chunk only added/modified files
  if (addedOrModified.length === 0) {
    return { updatedFiles: 0, removedFiles: removed.length, newVectors: 0 };
  }

  const allChunks: { text: string; filePath: string; startLine: number; endLine: number }[] = [];

  if (provider === "github") {
    for (const filePath of addedOrModified) {
      try {
        const [owner, repoName] = fullName.split("/");
        const content = readAhead.has(filePath)
          ? readAhead.get(filePath)!
          : await ghGetFileContent(installationId, owner, repoName, defaultBranch, filePath);
        if (!content || content.includes("\0")) continue;
        if (exceedsMaxFileSize(content)) {
          console.warn(`[indexer:incremental] Skipping ${filePath}: exceeds ${MAX_FILE_SIZE} bytes`);
          continue;
        }
        const chunks = chunkText(content, filePath);
        for (const chunk of chunks) {
          allChunks.push({ text: chunk.text, filePath, startLine: chunk.startLine, endLine: chunk.endLine });
        }
      } catch {
        console.warn(`[indexer:incremental] Failed to fetch ${filePath}, skipping`);
      }
    }
  } else if (provider === "bitbucket" && organizationId) {
    const [workspace, repoSlug] = fullName.split("/");
    for (const filePath of addedOrModified) {
      try {
        const content = await bitbucketLib.getFileContent(organizationId, workspace, repoSlug, defaultBranch, filePath);
        if (!content || content.includes("\0")) continue;
        if (exceedsMaxFileSize(content)) {
          console.warn(`[indexer:incremental] Skipping ${filePath}: exceeds ${MAX_FILE_SIZE} bytes`);
          continue;
        }
        const chunks = chunkText(content, filePath);
        for (const chunk of chunks) {
          allChunks.push({ text: chunk.text, filePath, startLine: chunk.startLine, endLine: chunk.endLine });
        }
      } catch {
        console.warn(`[indexer:incremental] Failed to fetch ${filePath}, skipping`);
      }
    }
  } else if (provider === "gitlab" && organizationId) {
    for (const filePath of addedOrModified) {
      try {
        const content = await gitlabLib.getFileContent(organizationId, fullName, defaultBranch, filePath);
        if (!content || content.includes("\0")) continue;
        if (exceedsMaxFileSize(content)) {
          console.warn(`[indexer:incremental] Skipping ${filePath}: exceeds ${MAX_FILE_SIZE} bytes`);
          continue;
        }
        const chunks = chunkText(content, filePath);
        for (const chunk of chunks) {
          allChunks.push({ text: chunk.text, filePath, startLine: chunk.startLine, endLine: chunk.endLine });
        }
      } catch {
        console.warn(`[indexer:incremental] Failed to fetch ${filePath}, skipping`);
      }
    }
  }

  if (allChunks.length === 0) {
    return { updatedFiles: addedOrModified.length, removedFiles: removed.length, newVectors: 0 };
  }

  // 3. Generate embeddings & upsert
  const texts = allChunks.map((c) => c.text);
  const { createEmbeddings } = await import("@/lib/embeddings");
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 512) {
    const batch = texts.slice(i, i + 512);
    const batchVectors = await createEmbeddings(batch);
    vectors.push(...batchVectors);
  }

  const sparseVectors = generateSparseVectors(texts);
  const indexedAt = new Date().toISOString();
  const points = allChunks.map((chunk, i) => ({
    id: crypto.randomUUID(),
    vector: vectors[i],
    sparseVector: sparseVectors[i],
    payload: {
      repoId,
      fullName,
      filePath: chunk.filePath,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      text: chunk.text,
      language: chunk.filePath.split(".").pop() ?? "unknown",
      indexedAt,
    },
  }));

  await upsertChunks(points, owner);

  return { updatedFiles: addedOrModified.length, removedFiles: removed.length, newVectors: points.length };
}
