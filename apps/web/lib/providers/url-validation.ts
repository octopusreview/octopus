import { isIP } from "node:net";
import { isPublicForgejoAddress as isPublicAddress } from "@octopus/forgejo-connector/http";
import { allowsPrivateDestinations } from "@/lib/self-hosted";

/**
 * URL validation for provider base URLs accepted from per-org configuration.
 *
 * Several providers (ollama, acp, opencode, claude-code, future custom
 * endpoints) let an org admin set a `<provider>BaseUrl` column that becomes
 * the target of a server-side fetch. Without validation this is a classic
 * SSRF primitive — an admin can point at:
 *
 *   - cloud metadata endpoints (169.254.169.254 on AWS / Azure / GCP)
 *   - internal services on the deployment's VPC
 *   - arbitrary external hosts (for exfiltration of prompt content, which
 *     in code-review can include source code from indexed repos)
 *
 * Use `validateProviderUrl(raw, { hosted })` at the boundary where the
 * org-supplied URL becomes a `fetch()` baseURL. Throws on any rejection so
 * the provider can surface a clear error rather than performing the request.
 *
 * This only checks the text of the URL. A name can still resolve to a private
 * address, so requests to an org-supplied URL must also go through
 * `customerFetch` (lib/public-fetch.ts), which checks the resolved address.
 *
 * In self-hosted mode we permit private / loopback / link-local hosts since
 * those are how operators connect to Ollama-on-the-same-machine or
 * acp-on-an-internal-LAN. The `hosted` flag flips the default behavior:
 * hosted=true → block private ranges; hosted=false (or absent) → allow.
 */

export type UrlValidationOptions = {
  /**
   * When true, block private / loopback / link-local hosts. Defaults to true
   * unless a self-hosted flag is set, so cloud deployments are protected by
   * default and self-hosted users can point at localhost / 10.x / 192.168.x.
   */
  hosted?: boolean;
};

/**
 * Normalize the hostname returned by `URL` for the checks below.
 * `URL.hostname` keeps brackets on IPv6 and a trailing dot on names.
 */
function canonicalHost(parsed: URL): string {
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

// WHATWG URL parsing already turned forms such as 127.1 or 0x7f000001 into a
// canonical IP address, so an address check covers every spelling.
function isPrivateHost(host: string): boolean {
  if (isIP(host)) return !isPublicAddress(host);
  return host === "localhost" || host.endsWith(".localhost");
}

/**
 * Validate and normalize a provider base URL. Returns the canonical origin
 * (scheme + host + port) with any path / query / fragment stripped and
 * trailing slashes removed. Throws on rejection.
 */
export function validateProviderUrl(
  raw: string,
  options: UrlValidationOptions = {},
): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Provider URL is empty");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Provider URL is not parseable: ${trimmed.slice(0, 80)}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Provider URL must use http(s); got ${parsed.protocol}`);
  }

  const host = canonicalHost(parsed);
  const hosted = options.hosted ?? !allowsPrivateDestinations();
  if (hosted) {
    if (isPrivateHost(host)) {
      throw new Error(
        `Provider URL host "${host}" is private/loopback/link-local; ` +
          "rejected in hosted mode (set SELF_HOSTED=true on the deployment if intentional).",
      );
    }
  }

  // Return origin only — drop any path / query / fragment that came in.
  return parsed.origin;
}
