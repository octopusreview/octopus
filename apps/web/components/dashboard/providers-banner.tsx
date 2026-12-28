"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  IconBrandGithub,
  IconBrandBitbucket,
  IconBrandGitlab,
  IconCircleCheck,
  IconCircle,
  IconX,
  IconArrowRight,
  IconGitPullRequest,
  IconGitFork,
  IconShieldCheck,
  IconCopy,
  IconCheck,
} from "@tabler/icons-react";
import { startGitlabOAuth } from "@/app/(app)/settings/integrations/actions";
import { trackEvent } from "@/lib/analytics";
import { WELCOME_FREE_CREDITS } from "@/lib/constants";

const DEFAULT_GITLAB_HOST = "https://gitlab.com";
const GITLAB_REQUIRED_SCOPES =
  "api read_api read_user read_repository write_repository";

// Bottom sheet on mobile (pinned edge-to-edge so content can't overflow
// sideways), centered dialog on sm+ screens.
const SHEET_CONTENT_CLASS =
  "inset-x-0 bottom-0 top-auto max-h-[85vh] max-w-full translate-x-0 translate-y-0 gap-4 overflow-y-auto overflow-x-hidden rounded-b-none rounded-t-2xl sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl";

function setCookie(name: string, value: string, days: number) {
  const expires = new Date(Date.now() + days * 864e5).toUTCString();
  document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/`;
}

export function ProvidersBanner({
  githubConnected,
  bitbucketConnected,
  gitlabConnected,
  forgejoConnected,
  githubAppSlug,
  gitlabRedirectUri,
  hero = false,
  welcomePending = false,
}: {
  githubConnected: boolean;
  bitbucketConnected: boolean;
  gitlabConnected: boolean;
  forgejoConnected: boolean;
  githubAppSlug: string | undefined;
  gitlabRedirectUri: string | null;
  /** Connect-first empty state: bigger headline, not dismissible. */
  hero?: boolean;
  welcomePending?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [bbDialogOpen, setBbDialogOpen] = useState(false);
  const [glDialogOpen, setGlDialogOpen] = useState(false);
  const [workspaceSlug, setWorkspaceSlug] = useState("");
  const [glHost, setGlHost] = useState(DEFAULT_GITLAB_HOST);
  const [glCopied, setGlCopied] = useState<string | null>(null);

  if (dismissed) return null;

  const githubInstallUrl = githubAppSlug ? "/api/github/install?returnTo=/dashboard" : null;
  const isGlSelfHosted =
    glHost.trim() !== "" && glHost.replace(/\/+$/, "") !== DEFAULT_GITLAB_HOST;

  const copyGl = (value: string, key: string) => {
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setGlCopied(key);
        setTimeout(() => setGlCopied(null), 1500);
      })
      .catch(() => {
        // Clipboard unavailable (page not focused, older browser) — skip the
        // success feedback so the UI doesn't claim a copy that didn't happen.
      });
  };

  // Authoritative value used in the OAuth flow; falls back to the current
  // origin when the server env isn't exposed to the client.
  const glEffectiveRedirectUri =
    gitlabRedirectUri ??
    (typeof window !== "undefined"
      ? `${window.location.origin}/api/gitlab/callback`
      : "");

  return (
    <>
      <Card className={hero ? "mt-6 px-5 py-6 sm:px-6" : "mt-6 px-5 py-5"}>
        <div className="flex items-start justify-between">
          <div>
            <p className={hero ? "text-lg font-semibold tracking-tight" : "text-sm font-semibold"}>
              {hero ? "Connect your code to start reviewing" : "Connect your code providers"}
            </p>
            <p className={hero ? "text-muted-foreground mt-1 text-sm" : "text-muted-foreground mt-0.5 text-xs"}>
              Link your repositories to get AI-powered code reviews on every pull request.
            </p>
            {hero && welcomePending && (
              <p className="text-muted-foreground mt-1 text-sm">
                Connect GitHub, GitLab or Bitbucket to unlock your ${WELCOME_FREE_CREDITS} in free credits.
              </p>
            )}
          </div>
          {!hero && (
            <button
              onClick={() => {
                setCookie("providers_banner_dismissed", "1", 365);
                setDismissed(true);
              }}
              className="text-muted-foreground hover:text-foreground transition-colors rounded-sm p-0.5 shrink-0"
              aria-label="Dismiss"
            >
              <IconX className="size-4" />
            </button>
          )}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {/* GitHub Card */}
          <div className="border-border/60 bg-muted/30 flex flex-col rounded-lg border p-4">
            <div className="flex items-center gap-2.5">
              {githubConnected ? (
                <IconCircleCheck className="size-4 shrink-0 text-emerald-500" />
              ) : (
                <IconCircle className="size-4 shrink-0 text-muted-foreground" />
              )}
              <IconBrandGithub className="size-5 shrink-0" />
              <span className="text-sm font-medium">GitHub</span>
            </div>
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              Install the GitHub App to automatically review pull requests with inline comments and severity levels.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconGitPullRequest className="size-3" />
                <span>Auto-review PRs</span>
              </div>
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconShieldCheck className="size-3" />
                <span>Read-only access</span>
              </div>
            </div>
            <div className="mt-auto pt-3">
              {githubConnected ? (
                githubInstallUrl ? (
                  <Button size="sm" variant="outline" className="h-8 w-full text-xs" asChild>
                    <a href={githubInstallUrl}>
                      Manage Repos &rarr;
                    </a>
                  </Button>
                ) : (
                  <div className="flex h-8 items-center justify-center text-xs font-medium text-emerald-500">
                    Connected
                  </div>
                )
              ) : (
                githubInstallUrl && (
                  <Button size="sm" variant="cta" className="h-8 w-full text-xs" asChild>
                    <a
                      href={githubInstallUrl}
                      onClick={() =>
                        trackEvent("cta_click", {
                          location: hero ? "dashboard_connect_hero" : "dashboard_providers_banner",
                          label: "connect_github",
                        })
                      }
                    >
                      Connect GitHub &rarr;
                    </a>
                  </Button>
                )
              )}
            </div>
          </div>

          {/* Bitbucket Card */}
          <div className="border-border/60 bg-muted/30 flex flex-col rounded-lg border p-4">
            <div className="flex items-center gap-2.5">
              {bitbucketConnected ? (
                <IconCircleCheck className="size-4 shrink-0 text-emerald-500" />
              ) : (
                <IconCircle className="size-4 shrink-0 text-muted-foreground" />
              )}
              <IconBrandBitbucket className="size-5 shrink-0 text-[#0052CC] dark:text-[#79B8FF]" />
              <span className="text-sm font-medium">Bitbucket</span>
            </div>
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              Connect your Bitbucket workspace via OAuth to review pull requests and sync repositories.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconGitPullRequest className="size-3" />
                <span>Auto-review PRs</span>
              </div>
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconShieldCheck className="size-3" />
                <span>OAuth 2.0</span>
              </div>
            </div>
            <div className="mt-auto pt-3">
              {bitbucketConnected ? (
                <div className="flex h-8 items-center justify-center text-xs font-medium text-emerald-500">
                  Connected
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="cta"
                  className="h-8 w-full text-xs"
                  onClick={() => setBbDialogOpen(true)}
                >
                  Connect Bitbucket &rarr;
                </Button>
              )}
            </div>
          </div>

          {/* GitLab Card */}
          <div className="border-border/60 bg-muted/30 flex flex-col rounded-lg border p-4">
            <div className="flex items-center gap-2.5">
              {gitlabConnected ? (
                <IconCircleCheck className="size-4 shrink-0 text-emerald-500" />
              ) : (
                <IconCircle className="size-4 shrink-0 text-muted-foreground" />
              )}
              <IconBrandGitlab className="size-5 shrink-0 text-[#FC6D26]" />
              <span className="text-sm font-medium">GitLab</span>
            </div>
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              Connect a GitLab group via OAuth — supports gitlab.com and self-hosted instances.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconGitPullRequest className="size-3" />
                <span>Auto-review MRs</span>
              </div>
              <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                <IconShieldCheck className="size-3" />
                <span>OAuth 2.0</span>
              </div>
            </div>
            <div className="mt-auto pt-3">
              {gitlabConnected ? (
                <div className="flex h-8 items-center justify-center text-xs font-medium text-emerald-500">
                  Connected
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="cta"
                  className="h-8 w-full text-xs"
                  onClick={() => setGlDialogOpen(true)}
                >
                  Connect GitLab &rarr;
                </Button>
              )}
            </div>
          </div>

          <div className="border-border/60 bg-muted/30 flex min-w-0 flex-col rounded-lg border p-4">
            <div className="flex items-center gap-2.5">
              {forgejoConnected ? <IconCircleCheck className="size-4 shrink-0 text-emerald-500" /> : <IconCircle className="size-4 shrink-0 text-muted-foreground" />}
              <IconGitFork className="size-5 shrink-0 text-orange-500" />
              <span className="text-sm font-medium">Forgejo</span>
            </div>
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">Use Cloud with public HTTPS or a local connector for private LAN/VPN access. Self-hosted Mergwell can connect directly.</p>
            <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-2 text-[10px]">
              <span className="flex items-center gap-1"><IconGitPullRequest className="size-3" />Auto-review PRs</span>
              <span className="flex items-center gap-1"><IconShieldCheck className="size-3" />Self-hosted</span>
            </div>
            <div className="mt-auto pt-3">
              <Button size="sm" variant={forgejoConnected ? "outline" : "cta"} className="h-8 w-full text-xs" asChild>
                <a href="/settings/integrations#forgejo" onClick={() => trackEvent("cta_click", { location: hero ? "dashboard_connect_hero" : "dashboard_providers_banner", label: "connect_forgejo" })}>
                  {forgejoConnected ? "Manage Forgejo" : "Connect Forgejo"} &rarr;
                </a>
              </Button>
            </div>
          </div>
        </div>

        <p className="mt-3 text-[11px] text-muted-foreground">
          You can always manage integrations from{" "}
          <a
            href="/settings/integrations"
            className="underline hover:text-foreground transition-colors"
          >
            Settings
          </a>
          .
        </p>
      </Card>

      <Dialog open={bbDialogOpen} onOpenChange={setBbDialogOpen}>
        <DialogContent className={SHEET_CONTENT_CLASS}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IconBrandBitbucket className="size-5 text-[#0052CC] dark:text-[#79B8FF]" />
              Connect Bitbucket
            </DialogTitle>
            <DialogDescription>
              Connect your Bitbucket workspace for automated code reviews.
            </DialogDescription>
          </DialogHeader>

          <div className="min-w-0 pt-2">
            <p className="text-sm font-medium mb-3">How it works</p>
            <ol className="text-sm text-muted-foreground space-y-1.5 list-decimal list-inside mb-5">
              <li>Enter your workspace slug below</li>
              <li>Authorize Mergwell on Bitbucket</li>
              <li>Your repositories will be synced automatically</li>
            </ol>

            <div className="space-y-3">
              <Input
                placeholder="Workspace slug (e.g. my-team)"
                value={workspaceSlug}
                onChange={(e) => setWorkspaceSlug(e.target.value.toLowerCase())}
                onBlur={(e) => setWorkspaceSlug(e.target.value.trim())}
              />
              <p className="text-muted-foreground text-xs">
                Find it in your Bitbucket URL: bitbucket.org/<span className="font-medium text-foreground">{workspaceSlug || "your-workspace"}</span>
              </p>

              <Button
                className="w-full"
                size="lg"
                disabled={!workspaceSlug}
                onClick={() => {
                  if (workspaceSlug) {
                    window.location.href = `/api/bitbucket/oauth?workspace=${encodeURIComponent(workspaceSlug)}`;
                  }
                }}
              >
                <IconBrandBitbucket className="mr-2 size-4" />
                Connect Bitbucket workspace
                <IconArrowRight className="ml-2 size-4" />
              </Button>

              <p className="text-muted-foreground text-center text-xs">
                Mergwell accesses repository content for indexing and posts review comments.
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={glDialogOpen} onOpenChange={setGlDialogOpen}>
        <DialogContent className={SHEET_CONTENT_CLASS}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IconBrandGitlab className="size-5 text-[#FC6D26]" />
              Connect GitLab
            </DialogTitle>
            <DialogDescription>
              Connect a GitLab group or your self-hosted instance.
            </DialogDescription>
          </DialogHeader>

          <form action={startGitlabOAuth} className="min-w-0 space-y-3 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="gl-banner-host">GitLab host</Label>
              <Input
                id="gl-banner-host"
                name="host"
                placeholder={DEFAULT_GITLAB_HOST}
                value={glHost}
                onChange={(e) => setGlHost(e.target.value)}
                onBlur={(e) => setGlHost(e.target.value.trim() || DEFAULT_GITLAB_HOST)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gl-banner-namespace">Namespace (group, subgroup or username)</Label>
              <Input
                id="gl-banner-namespace"
                name="namespace"
                placeholder="my-group or my-group/team"
                required
              />
            </div>

            {isGlSelfHosted && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950">
                <p className="text-amber-800 dark:text-amber-200 text-xs font-medium mb-2">
                  Self-hosted instance — paste your GitLab OAuth application credentials
                </p>
                <p className="text-amber-700 dark:text-amber-300 text-xs mb-3">
                  Create one at <span className="font-mono">{glHost.replace(/\/+$/, "")}/admin/applications</span>{" "}
                  (or User Settings → Applications) with the exact Redirect URI and scopes below.
                </p>

                <div className="mb-3 space-y-2">
                  <div>
                    <p className="text-amber-700 dark:text-amber-300 text-[11px] font-medium mb-1">
                      Redirect URI
                    </p>
                    <div className="flex items-center gap-1.5">
                      <code className="min-w-0 flex-1 truncate rounded bg-amber-100 dark:bg-amber-900/50 px-2 py-1 text-[11px] text-amber-900 dark:text-amber-100">
                        {glEffectiveRedirectUri}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyGl(glEffectiveRedirectUri, "uri")}
                        className="shrink-0 rounded p-1 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/50"
                        aria-label="Copy redirect URI"
                      >
                        {glCopied === "uri" ? (
                          <IconCheck className="size-3.5" />
                        ) : (
                          <IconCopy className="size-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <p className="text-amber-700 dark:text-amber-300 text-[11px] font-medium mb-1">
                      Scopes
                    </p>
                    <code className="block rounded bg-amber-100 dark:bg-amber-900/50 px-2 py-1 text-[11px] leading-relaxed text-amber-900 dark:text-amber-100 break-words">
                      {GITLAB_REQUIRED_SCOPES}
                    </code>
                  </div>
                </div>

                <div className="space-y-2">
                  <Input
                    name="clientId"
                    placeholder="Application ID (Client ID)"
                    autoComplete="off"
                    required
                  />
                  <Input
                    name="clientSecret"
                    type="password"
                    placeholder="Secret (Client Secret)"
                    autoComplete="off"
                    required
                  />
                </div>
              </div>
            )}

            <Button className="w-full" size="lg" type="submit">
              <IconBrandGitlab className="mr-2 size-4" />
              Connect GitLab
              <IconArrowRight className="ml-2 size-4" />
            </Button>

            <p className="text-muted-foreground text-center text-xs">
              Mergwell accesses repository content for indexing and posts review comments.
            </p>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
