/**
 * Shared helpers for OSS bot-account review mode.
 *
 * In this mode Mergwell reviews public PRs and posts as a dedicated GitHub bot user account,
 * triggered by a zero-permission workflow in the target repo (it only notifies our server;
 * it grants no write access and runs no privileged code). Consent is gated on a maintainer-
 * controlled file in the repo so a spoofed trigger can never make the bot comment on a repo
 * whose maintainers didn't opt in.
 */

import { getFileContent } from "@/lib/github";
import { mergwellEnv } from "@/lib/env-name";

/** Maintainer-controlled opt-in marker, under its current name and its earlier one. Either file on the default branch is consent. */
export const CONSENT_FILE_PATHS = [".github/mergwell.yml", ".github/octopus.yml"];

/** The shared bot account's GitHub token (a classic PAT with public_repo scope). */
export function getBotToken(): string {
  const token = mergwellEnv("BOT_GITHUB_TOKEN");
  if (!token) {
    throw new Error("MERGWELL_BOT_GITHUB_TOKEN is not configured");
  }
  return token;
}

export function isBotAccountConfigured(): boolean {
  return Boolean(mergwellEnv("BOT_GITHUB_TOKEN"));
}

/**
 * Returns true when the repo has opted into bot-account reviews by committing
 * the consent file to its default branch. installationId is 0 (unused) since
 * we authenticate with the bot token.
 */
export async function hasConsentFile(
  owner: string,
  repo: string,
  defaultBranch: string,
  botToken: string,
): Promise<boolean> {
  // installationId=0 is intentional and unused: botToken (providedToken) takes precedence
  // in getFileContent, so getInstallationToken(0) is never called. Keep botToken passed.
  for (const path of CONSENT_FILE_PATHS) {
    if (await getFileContent(0, owner, repo, defaultBranch, path, botToken) !== null) return true;
  }
  return false;
}
