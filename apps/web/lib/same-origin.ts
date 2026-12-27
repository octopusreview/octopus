// Hosted Cloud answers on both hosts while it moves to mergwell.ai.
const CLOUD_HOSTS = ["mergwell.ai", "octopus-review.ai"];

/**
 * Origins the app trusts for its configured canonical URL. A hosted Cloud URL
 * trusts both Cloud hosts; any other (self-hosted) URL trusts only itself.
 */
export function appOrigins(canonical: string | undefined): string[] {
  if (!canonical) return [];
  try {
    const url = new URL(canonical);
    return CLOUD_HOSTS.includes(url.host.toLowerCase())
      ? CLOUD_HOSTS.map((h) => `https://${h}`)
      : [url.origin];
  } catch {
    return [];
  }
}

/**
 * Same-origin check for state-changing browser requests (CSRF defence-in-depth).
 * Better Auth session cookies are SameSite=Lax (so a cross-site POST already
 * carries no cookie → 401), but an explicit Origin/Referer host check guards
 * against a future cookie-policy change and hostile-extension script POSTs.
 *
 * The Origin/Referer host is validated against the app's CONFIGURED canonical
 * host (BETTER_AUTH_URL / NEXT_PUBLIC_APP_URL) — the same source middleware uses
 * for redirect bases. Behind a reverse proxy the request `Host` header may be
 * rewritten to an internal value, so comparing a browser Origin against the raw
 * Host gives false negatives (every legitimate same-origin request rejected).
 * The request Host is trusted only when NO canonical URL is configured
 * (self-hosted / dev). In a configured deployment the Host header may be a
 * proxy-rewritten or spoofable value, so we pin strictly to the canonical host.
 */
export function isSameOrigin(
  host: string | null,
  origin: string | null,
  referer: string | null,
): boolean {
  const allowed = new Set<string>();
  const canonical =
    process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
  // A malformed configured URL yields nothing; fall back to the request host below.
  for (const o of appOrigins(canonical)) allowed.add(new URL(o).host);
  // Only trust the request Host when we couldn't derive a canonical host —
  // never widen the accepted set beyond our own domain in configured deploys.
  if (allowed.size === 0 && host) allowed.add(host.toLowerCase());
  if (allowed.size === 0) return false;

  const hostOf = (value: string): string | null => {
    try {
      return new URL(value).host.toLowerCase();
    } catch {
      return null;
    }
  };

  if (origin) {
    const h = hostOf(origin);
    return h !== null && allowed.has(h);
  }
  // No Origin — fall back to Referer for the small legacy-client window.
  if (referer) {
    const h = hostOf(referer);
    return h !== null && allowed.has(h);
  }
  return false;
}
