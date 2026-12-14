import { CONSENT_STORAGE, parseMarketingConsent } from "@/lib/marketing-consent";

export const FIRST_TOUCH_STORAGE = "octopus-first-touch-v1";
const pages = new Set(["/", "/brand", "/bug-bounty", "/coderabbit-alternatives", "/compare", "/editor", "/not-a-rabbit", "/self-hosted-ai-code-review", "/status", "/vs-coderabbit", "/vs-greptile", "/blog", "/login", ...["", "/about", "/changelog", "/choosing-a-model", "/cli", "/cli/ai-agents", "/cli/claude-code-integration", "/cookies", "/data-retention", "/dpa", "/faq", "/getting-started", "/github-action", "/github-app", "/glossary", "/integrations", "/oauth-setup", "/octopusignore", "/pricing", "/privacy", "/security", "/security/hall-of-fame", "/security-overview", "/self-hosting", "/skills", "/sub-processors", "/terms"].map(p => `/docs${p}`)]);
export type SignupSource = { source: string | null; medium: string | null; campaign: string | null; referrer: string | null; entryPath: string; captureRoute: "url" | "session" };
const tag = (s: string | null): string | null => {
  if (s === null) return null;
  const cleaned = s.trim().toLowerCase().replaceAll(" ", "_");
  return /^[a-z0-9][a-z0-9._+-]{0,99}$/.test(cleaned) ? cleaned : "other";
};
export function entryPath(path: string): string { return pages.has(path) || /^\/blog\/[a-z0-9-]{1,100}$/.test(path) ? path : "other"; }
export function referrerHost(input: string): string | null {
  if (!input) return null;
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === "octopus-review.ai" || host.endsWith(".octopus-review.ai")) return null;
    if (/^https?:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(input) || url.port || host === "localhost" || host.endsWith(".localhost") || host.includes(":") || /^\d+(?:\.\d+)*$/.test(host)) return "private";
    return /^(?=.{1,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : "private";
  } catch { return null; }
}
export function collectSource(url: URL, referrer: string): SignupSource {
  return { source: tag(url.searchParams.get("utm_source")), medium: tag(url.searchParams.get("utm_medium")), campaign: tag(url.searchParams.get("utm_campaign")), referrer: referrerHost(referrer), entryPath: entryPath(url.pathname), captureRoute: "url" };
}
export function encodeSource(value: SignupSource): string { return btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""); }
export function decodeSource(raw: string | null): SignupSource | null {
  try {
    if (!raw || raw.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const v: unknown = JSON.parse(atob(raw.replaceAll("-", "+").replaceAll("_", "/")));
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).sort().join(",") !== "campaign,captureRoute,entryPath,medium,referrer,source") return null;
    for (const k of ["source", "medium", "campaign"]) if (o[k] !== null && (typeof o[k] !== "string" || tag(o[k] as string) !== o[k])) return null;
    if (o.captureRoute !== "url" && o.captureRoute !== "session") return null;
    if (typeof o.entryPath !== "string" || (o.entryPath !== "other" && entryPath(o.entryPath) !== o.entryPath)) return null;
    if (o.referrer !== null && (typeof o.referrer !== "string" || (o.referrer !== "private" && referrerHost(`https://${o.referrer}`) !== o.referrer))) return null;
    return o as SignupSource;
  } catch { return null; }
}
export function browserSource(): string | null {
  try {
    const consent = parseMarketingConsent(localStorage.getItem(CONSENT_STORAGE));
    if (consent && !consent.attribution) { sessionStorage.removeItem(FIRST_TOUCH_STORAGE); return null; }
    const stored = consent?.analytics && consent.attribution ? decodeSource(sessionStorage.getItem(FIRST_TOUCH_STORAGE)) : null;
    const source = stored ? { ...stored, captureRoute: "session" as const } : collectSource(new URL(location.href), document.referrer);
    const encoded = encodeSource(source);
    if (consent?.analytics && consent.attribution && !stored) sessionStorage.setItem(FIRST_TOUCH_STORAGE, encoded);
    return encoded;
  } catch { return null; }
}
export function claimNext(value: string | null): string {
  // Better Auth magic-link verification decodes the callback once more than OAuth.
  // Accept either level so the original destination query survives both flows.
  if (value && /^%2f/i.test(value)) {
    try { return safeNext(decodeURIComponent(value)); } catch { return "/dashboard"; }
  }
  return safeNext(value);
}
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\x00-\x1f\x7f]/.test(value)) return "/dashboard";
  try { const u = new URL(value, "https://octopus-review.ai"); return u.origin === "https://octopus-review.ai" ? value : "/dashboard"; } catch { return "/dashboard"; }
}
