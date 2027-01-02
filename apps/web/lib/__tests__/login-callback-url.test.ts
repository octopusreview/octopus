import { describe, expect, it } from "bun:test";
import { safeReturnPath } from "@/lib/safe-return-path";

// The login page resolves `callbackUrl` with safeReturnPath(value, "/dashboard").
const loginCallback = (value: string | null) => safeReturnPath(value, "/dashboard");

describe("login callbackUrl", () => {
  it("keeps the same-site paths the app itself sends to /login", () => {
    expect(loginCallback("/api/invitations/tok_1/accept")).toBe("/api/invitations/tok_1/accept");
    expect(loginCallback("/api/github/install?returnTo=%2Fsettings%2Fintegrations")).toBe(
      "/api/github/install?returnTo=%2Fsettings%2Fintegrations",
    );
    expect(loginCallback("/settings/sessions")).toBe("/settings/sessions");
  });

  it("falls back to /dashboard for anything off-site or missing", () => {
    for (const value of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "javascript:alert(1)"]) {
      expect(loginCallback(value)).toBe("/dashboard");
    }
  });

  it("keeps the old default fallback for the GitHub install flow", () => {
    expect(safeReturnPath("https://evil.example")).toBe("/settings/integrations");
  });
});
