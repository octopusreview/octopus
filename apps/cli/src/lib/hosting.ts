/**
 * Where Mergwell runs for this user: Cloud (Mergwell hosted, mergwell.ai)
 * or a self-hosted instance. Cloud is the default and is not stored in prefs.
 */
export const HOSTED_BASE_URL = "https://mergwell.ai";
/** Cloud's address before the rename. Sessions saved with it are still Cloud. */
const PREVIOUS_HOSTED_BASE_URL = "https://octopus-review.ai";

export function isCloudBaseUrl(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return true;
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed === HOSTED_BASE_URL || trimmed === PREVIOUS_HOSTED_BASE_URL;
}

/** Point a session saved with Cloud's previous address at the current one. */
export function currentBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "") === PREVIOUS_HOSTED_BASE_URL ? HOSTED_BASE_URL : baseUrl;
}

/**
 * Prefs patch for the chosen base URL. Cloud explicitly clears
 * `selfHostedBaseUrl` so a value seeded by `mergwell onboard --reset` from an
 * earlier self-hosted run cannot survive a switch back to Cloud.
 */
export function buildHostingPatch(baseUrl: string): { selfHostedBaseUrl?: string } {
  return baseUrl && !isCloudBaseUrl(baseUrl) ? { selfHostedBaseUrl: baseUrl } : { selfHostedBaseUrl: undefined };
}
