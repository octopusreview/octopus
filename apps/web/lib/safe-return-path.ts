// Accepts only a same-site path; anything else (absolute URL, "//host", "/\host",
// control characters) falls back. No server-only imports: the login page uses it.
export function safeReturnPath(
  value: string | null | undefined,
  fallback = "/settings/integrations",
): string {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\x00-\x1f\x7f\\]/.test(value)
  ) {
    return fallback;
  }
  return value;
}
