import "server-only";
import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { authenticateApiToken } from "@/lib/api-auth";
import { headers, cookies } from "next/headers";
import { prisma } from "@octopus/db";
import { analyzeRepositoryDependencies, LOCKFILE_NAMES } from "@octopus/package-analyzer";
import type { AnalysisProgressEvent } from "@octopus/package-analyzer";
import { getInstallationToken } from "@/lib/github";
import { resolveAnalyzerInstallation } from "@/lib/analyzer-install";

const GITHUB_API = "https://api.github.com/repos";
const CACHE_MAX_AGE_MS = 60 * 60 * 1000;
// Bounds on what one scan reads into memory.
const MAX_LOCKFILE_BYTES = 20 * 1024 * 1024;
const MAX_LOCKFILES = 20;

function parseGitHubUrl(url: string): { owner: string; repo: string; branch?: string } | null {
  try {
    const u = new URL(url);
    if (u.hostname !== "github.com") return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const branch = parts.length >= 4 && parts[2] === "tree" ? parts.slice(3).join("/") : undefined;
    return { owner: parts[0], repo: parts[1], branch };
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  // Accept either a CLI API token (Authorization: Bearer oct_…) or a browser
  // session. The token path is additive — `mergwell analyze-deps` works headlessly
  // while the web UI keeps using the session path below, unchanged.
  let orgId: string;
  let userId: string;
  let installationId: number | null;

  const tokenAuth = await authenticateApiToken(req);
  if (tokenAuth instanceof Response) return tokenAuth; // account-standing hold (403), pass through
  if (tokenAuth) {
    orgId = tokenAuth.org.id;
    userId = tokenAuth.user.id;
    installationId = tokenAuth.org.githubInstallationId;
  } else {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session) {
      return Response.json({ error: "Authentication required" }, { status: 401 });
    }

    const cookieStore = await cookies();
    const currentOrgId = cookieStore.get("current_org_id")?.value;

    const member = await prisma.organizationMember.findFirst({
      where: {
        userId: session.user.id,
        ...(currentOrgId ? { organizationId: currentOrgId } : {}),
        deletedAt: null,
      },
      select: {
        organizationId: true,
        organization: { select: { githubInstallationId: true } },
      },
    });

    if (!member) {
      return Response.json({ error: "No organization found" }, { status: 403 });
    }

    orgId = member.organizationId;
    userId = session.user.id;
    installationId = member.organization.githubInstallationId;
  }

  // Build auth headers for GitHub API (uses installation token if available)
  async function githubHeaders(): Promise<Record<string, string>> {
    const h: Record<string, string> = { Accept: "application/vnd.github.v3+json" };
    if (installationId) {
      try {
        const token = await getInstallationToken(installationId);
        h.Authorization = `token ${token}`;
      } catch (err) {
        // Don't silently fall back to unauthenticated — that turns a token
        // failure into a misleading "repository not found" for private repos
        // (this hid a broken analyzer for months). Log it; the caller still
        // gets the not-found error, but the real cause is now visible.
        console.error(
          `[analyze-deps] installation token failed for installation=${installationId}:`,
          err,
        );
      }
    }
    return h;
  }

  // Parse request
  let body: { repoUrl: string; repositoryId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { repoUrl, repositoryId } = body;
  if (!repoUrl || typeof repoUrl !== "string") {
    return Response.json({ error: "repoUrl is required" }, { status: 400 });
  }

  const parsed = parseGitHubUrl(repoUrl);
  if (!parsed) {
    return Response.json({ error: "Invalid GitHub repository URL" }, { status: 400 });
  }

  const { owner, repo, branch } = parsed;
  const repoName = `${owner}/${repo}`;

  if (repositoryId) {
    const own = await prisma.repository.findFirst({
      where: { id: repositoryId, organizationId: orgId },
      select: { fullName: true },
    });
    if (!own || own.fullName.toLowerCase() !== repoName.toLowerCase()) {
      return Response.json({ error: "Repository not found in this organization" }, { status: 404 });
    }
  }

  // Prefer the repository's own installation (live, webhook-populated — the
  // same source reviews use) over the current org's stored id, which can be
  // stale/null. Authorized to the repo's org inside the resolver.
  installationId = await resolveAnalyzerInstallation(prisma, {
    repositoryId,
    callerOrgId: orgId,
    callerUserId: userId,
    fallbackInstallationId: installationId,
  });

  if (!repositoryId) {
    const connected = await prisma.repository.findFirst({
      where: { organizationId: orgId, provider: "github", isActive: true, fullName: { equals: repoName, mode: "insensitive" } },
      select: { id: true },
    });
    // A repository the org has not connected is read without its installation token, so only public ones work.
    if (!connected) installationId = null;
  }

  // SSE stream
  const encoder = new TextEncoder();
  let disconnected = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (!disconnected) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const startTime = Date.now();
      let analysisId: string | null = null;

      try {
        // 1. Get default branch + HEAD commit
        let ref = branch;
        let commitHash: string | null = null;

        const ghHeaders = await githubHeaders();

        const repoResp = await fetch(`${GITHUB_API}/${owner}/${repo}`, { headers: ghHeaders });
        if (!repoResp.ok) {
          send("error", { message: `Repository not found or not accessible: ${repoName}` });
          return;
        }
        const repoData = await repoResp.json() as { default_branch?: string };
        if (!ref) ref = repoData.default_branch ?? "main";

        // Get HEAD commit hash
        try {
          const commitResp = await fetch(`${GITHUB_API}/${owner}/${repo}/commits/${ref}`, { headers: ghHeaders });
          if (commitResp.ok) {
            const commitData = await commitResp.json() as { sha?: string };
            commitHash = commitData.sha ?? null;
          }
        } catch { /* non-critical */ }

        // 2. Check cache — same repo + same commit hash, within the last hour:
        // new advisories are published against code that has not changed.
        if (commitHash) {
          const cached = await prisma.packageAnalysis.findFirst({
            where: {
              organizationId: orgId,
              repoUrl: `https://github.com/${repoName}`,
              commitHash,
              status: "completed",
              createdAt: { gte: new Date(Date.now() - CACHE_MAX_AGE_MS) },
            },
            orderBy: { createdAt: "desc" },
          });

          if (cached) {
            send("progress", { step: "started", message: "Found cached analysis for this commit" });
            send("complete", {
              analysisId: cached.id,
              reports: cached.results,
              repoName,
              analyzedFiles: cached.analyzedFiles,
              cached: true,
            });
            return;
          }
        }

        // 3. Create analysis record
        const analysis = await prisma.packageAnalysis.create({
          data: {
            repoUrl: `https://github.com/${repoName}`,
            repoName,
            commitHash,
            status: "running",
            organizationId: orgId,
            repositoryId: repositoryId ?? null,
            userId,
          },
        });
        analysisId = analysis.id;

        send("progress", { step: "started", message: `Analyzing ${repoName}@${ref?.slice(0, 7) ?? ref}...` });

        // 4. Fetch file tree
        const treeResp = await fetch(
          `${GITHUB_API}/${owner}/${repo}/git/trees/${ref}?recursive=1`,
          { headers: ghHeaders },
        );
        if (!treeResp.ok) {
          throw new Error("Failed to fetch repository tree");
        }
        const treeData = await treeResp.json() as { tree?: { type: string; path: string; size?: number }[] };
        const packageJsonPaths: string[] = (treeData.tree ?? [])
          .filter((f) => f.type === "blob" && (f.path === "package.json" || f.path.endsWith("/package.json")) && !f.path.includes("node_modules"))
          .map((f) => f.path);

        if (packageJsonPaths.length === 0) {
          await prisma.packageAnalysis.update({
            where: { id: analysisId },
            data: { status: "completed", results: [], analyzedFiles: [], durationMs: Date.now() - startTime },
          });
          send("complete", { analysisId, reports: [], repoName, analyzedFiles: [] });
          return;
        }

        send("progress", { step: "extracting", message: `Found ${packageJsonPaths.length} package.json file(s)` });

        // 5. Fetch contents (use Contents API for private repo support)
        const rawHeaders = { ...ghHeaders, Accept: "application/vnd.github.raw+json" };
        const packageJsonContents: { file: string; content: string }[] = [];
        for (const filePath of packageJsonPaths) {
          try {
            const rawResp = await fetch(
              `${GITHUB_API}/${owner}/${repo}/contents/${filePath}?ref=${ref}`,
              { headers: rawHeaders },
            );
            if (rawResp.ok) {
              packageJsonContents.push({ file: filePath, content: await rawResp.text() });
            }
          } catch { /* skip */ }
        }

        if (packageJsonContents.length === 0) {
          await prisma.packageAnalysis.update({
            where: { id: analysisId },
            data: { status: "completed", results: [], analyzedFiles: [], durationMs: Date.now() - startTime },
          });
          send("complete", { analysisId, reports: [], repoName, analyzedFiles: [] });
          return;
        }

        // Lockfiles give the installed version behind a range like "^15.1.0".
        const lockfiles: { file: string; content: string }[] = [];
        const lockfilePaths = (treeData.tree ?? [])
          .filter((f) => f.type === "blob" && LOCKFILE_NAMES.includes(f.path.split("/").pop() ?? "") && !f.path.includes("node_modules") && (f.size ?? 0) <= MAX_LOCKFILE_BYTES)
          .map((f) => f.path)
          .slice(0, MAX_LOCKFILES);
        for (const filePath of lockfilePaths) {
          try {
            const rawResp = await fetch(
              `${GITHUB_API}/${owner}/${repo}/contents/${filePath}?ref=${ref}`,
              { headers: rawHeaders },
            );
            if (rawResp.ok) lockfiles.push({ file: filePath, content: await rawResp.text() });
          } catch { /* without it, ranges in that folder are reported as not checked */ }
        }

        // 6. Fetch safe packages from DB (allowlist)
        const safePackages = await prisma.safePackage.findMany({ select: { name: true } });
        const allowlist = safePackages.map((p) => p.name);

        // 7. Run analysis
        const reports = await analyzeRepositoryDependencies({
          packageJsonContents,
          lockfiles,
          config: { allowlist },
          onProgress: (event: AnalysisProgressEvent) => {
            if (event.finding) {
              send("finding", event.finding);
            } else {
              send("progress", { step: event.step, message: event.message, package: event.package, progress: event.progress });
            }
          },
        });

        // 7. Save results
        const durationMs = Date.now() - startTime;
        await prisma.packageAnalysis.update({
          where: { id: analysisId },
          data: {
            status: "completed",
            results: JSON.parse(JSON.stringify(reports)),
            analyzedFiles: packageJsonPaths,
            totalPackages: reports.length,
            criticalCount: reports.filter((r) => r.overallRisk === "critical").length,
            highCount: reports.filter((r) => r.overallRisk === "high").length,
            mediumCount: reports.filter((r) => r.overallRisk === "medium").length,
            durationMs,
          },
        });

        send("complete", { analysisId, reports, repoName, analyzedFiles: packageJsonPaths });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Analysis failed";
        if (analysisId) {
          await prisma.packageAnalysis.update({
            where: { id: analysisId },
            data: { status: "failed", errorMessage: message, durationMs: Date.now() - startTime },
          }).catch(() => {});
        }
        send("error", { message });
      } finally {
        if (!disconnected) controller.close();
      }
    },
    cancel() {
      // Finish and save the analysis, but stop writing to a disconnected reader.
      disconnected = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
