"use client";

import { useState, useTransition } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { IconBrandGitlab, IconArrowRight, IconCopy, IconCheck } from "@tabler/icons-react";
import { disconnectGitlab, startGitlabOAuth } from "./actions";
import { IntegrationSetupPanel } from "./integration-setup-panel";
import type { IntegrationSetupStatus } from "@/lib/integration-setup";

type GitlabData = {
  namespaceName: string;
  namespacePath: string;
  gitlabHost: string;
  setupStatus?: IntegrationSetupStatus;
} | null;

const DEFAULT_HOST = "https://gitlab.com";
const REQUIRED_SCOPES = "api read_api read_user read_repository write_repository";

export function GitlabIntegrationCard({
  data,
  redirectUri,
  canManage,
}: {
  data: GitlabData;
  redirectUri: string | null;
  canManage: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [host, setHost] = useState(DEFAULT_HOST);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isSelfHosted =
    host.trim() !== "" && host.replace(/\/+$/, "") !== DEFAULT_HOST;

  const copy = (value: string, key: string) => {
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(key);
        setTimeout(() => setCopied(null), 1500);
      })
      .catch(() => {
        // Clipboard unavailable (page not focused, older browser) — skip the
        // success feedback so the UI doesn't claim a copy that didn't happen.
      });
  };

  // Authoritative value used in the OAuth flow; falls back to the current
  // origin when the server env isn't exposed to the client.
  const effectiveRedirectUri =
    redirectUri ??
    (typeof window !== "undefined"
      ? `${window.location.origin}/api/gitlab/callback`
      : "");

  if (!data) {
    return (
      <Card id="gitlab" className="min-w-0 scroll-mt-6">
        <CardHeader>
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center">
              <IconBrandGitlab className="size-6 text-[#FC6D26]" />
            </div>
            <div className="min-w-0">
              <CardTitle className="text-base">GitLab</CardTitle>
              <CardDescription>
                Connect your GitLab group or self-hosted instance for code reviews.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="border-t pt-4">
            <p className="text-sm font-medium mb-3">How it works</p>
            <ol className="text-sm text-muted-foreground space-y-1.5 list-decimal list-inside mb-5">
              <li>Enter your GitLab host and group/user namespace</li>
              <li>Self-hosted instances: register an OAuth application on your GitLab and paste its credentials below</li>
              <li>Authorize Mergwell on GitLab, then check repository sync and webhook setup here</li>
            </ol>

            <form action={startGitlabOAuth} className="space-y-3">
              {!canManage && <p className="text-muted-foreground text-sm">An organization owner or admin can connect GitLab.</p>}
              <fieldset disabled={!canManage} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="gl-host">GitLab host</Label>
                <Input
                  id="gl-host"
                  name="host"
                  placeholder={DEFAULT_HOST}
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  onBlur={(e) => setHost(e.target.value.trim() || DEFAULT_HOST)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gl-namespace">Namespace (group, subgroup or username)</Label>
                <Input
                  id="gl-namespace"
                  name="namespace"
                  placeholder="my-group or my-group/team"
                  required
                />
              </div>

              {isSelfHosted && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950">
                  <p className="text-amber-800 dark:text-amber-200 text-xs font-medium mb-2">
                    Self-hosted instance — paste your GitLab OAuth application credentials
                  </p>
                  <p className="text-amber-700 dark:text-amber-300 text-xs mb-3">
                    Create one at <span className="font-mono">{host.replace(/\/+$/, "")}/admin/applications</span>{" "}
                    (or User Settings → Applications) with the exact Redirect URI and scopes below.
                  </p>

                  <div className="mb-3 space-y-2">
                    <div>
                      <p className="text-amber-700 dark:text-amber-300 text-[11px] font-medium mb-1">
                        Redirect URI
                      </p>
                      <div className="flex items-center gap-1.5">
                        <code className="min-w-0 flex-1 truncate rounded bg-amber-100 dark:bg-amber-900/50 px-2 py-1 text-[11px] text-amber-900 dark:text-amber-100">
                          {effectiveRedirectUri}
                        </code>
                        <button
                          type="button"
                          onClick={() => copy(effectiveRedirectUri, "uri")}
                          className="shrink-0 rounded p-1 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/50"
                          aria-label="Copy redirect URI"
                        >
                          {copied === "uri" ? (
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
                        {REQUIRED_SCOPES}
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

              <Button className="w-full" size="lg" type="submit" disabled={!canManage}>
                <IconBrandGitlab className="mr-2 size-4" />
                Connect GitLab
                <IconArrowRight className="ml-2 size-4" />
              </Button>

              <p className="text-muted-foreground text-center text-xs">
                Mergwell accesses repository content for indexing and posts review comments.
              </p>
              </fieldset>
            </form>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card id="gitlab" className="min-w-0 scroll-mt-6">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center">
              <IconBrandGitlab className="size-6 text-[#FC6D26]" />
            </div>
            <div>
              <CardTitle className="text-base">GitLab</CardTitle>
              <CardDescription className="break-all">
                Connected to <span className="font-medium">{data.namespaceName}</span>
                {" "}
                <span className="text-muted-foreground">({data.namespacePath})</span>
                {data.gitlabHost !== DEFAULT_HOST ? (
                  <span className="text-muted-foreground"> at {data.gitlabHost}</span>
                ) : null}
              </CardDescription>
            </div>
          </div>
          <Badge variant="secondary" className="text-green-700 bg-green-100">
            Access authorized
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <IntegrationSetupPanel provider="gitlab" setupStatus={data.setupStatus} canManage={canManage} />
        {canManage && <div className="border-t pt-4">
          <Button
            variant="destructive"
            size="sm"
            disabled={isPending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                try {
                  const result = await disconnectGitlab();
                  if (result?.error) setError(result.error);
                } catch { setError("GitLab could not be disconnected. Try again in a moment."); }
              });
            }}
          >
            Disconnect GitLab
          </Button>
        </div>}
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}
