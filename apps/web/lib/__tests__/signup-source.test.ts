import { describe, expect, it } from "bun:test";
import { marketingScriptsAllowed } from "../marketing-consent";
import { browserSource, loginSource, newUserClaim, claimNext, collectSource, decodeSource, encodeSource, entryPath, referrerHost, safeNext } from "../signup-source";

describe("signup source", () => {
  it("only collects permitted fields and public entry paths", () => {
    expect(collectSource(new URL("https://octopus-review.ai/docs?utm_source=search&utm_medium=organic&utm_campaign=launch&gclid=ignored&utm_content=ignored"), "https://example.com/private?q=secret")).toEqual({ source: "search", medium: "organic", campaign: "launch", referrer: "example.com", entryPath: "/docs", captureRoute: "url" });
    expect(entryPath("/blog/a-valid-post")).toBe("/blog/a-valid-post");
    expect(entryPath("/blog/INVALID")).toBe("other");
    expect(entryPath("/invitation/token")).toBe("other");
  });
  it("normalizes tags and replaces invalid values", () => {
    const result = collectSource(new URL("https://octopus-review.ai/?utm_source=Reddit&utm_medium=paid%20social&utm_campaign=%3Cinvalid%3E"), "");
    expect([result.source, result.medium, result.campaign]).toEqual(["reddit", "paid_social", "other"]);
    expect(decodeSource(encodeSource({ ...result, captureRoute: "invalid" } as never))).toBeNull();
  });
  it("removes internal referrers and marks private hosts", () => {
    expect(referrerHost("https://www.octopus-review.ai/path")).toBeNull();
    expect(referrerHost("http://localhost:3000/path")).toBe("private");
    expect(referrerHost("https://127.0.0.1/path")).toBe("private");
    expect(referrerHost("https://example.com:8443/path")).toBe("private");
    expect(referrerHost("https://example.com:443/path")).toBe("private");
  });
  it("round trips through magic-link verify's additional decodeURIComponent", () => {
    const source = collectSource(new URL("https://octopus-review.ai/?utm_source=newsletter"), "https://example.com/path");
    const callback = `/api/signup-source/claim?${new URLSearchParams({ src: encodeSource(source), next: encodeURIComponent("/cli/authorize?code=a%2Fb&scope=user") })}`;
    const verify = new URL("https://octopus-review.ai/api/auth/magic-link/verify");
    verify.searchParams.set("newUserCallbackURL", callback);
    const verified = new URL(decodeURIComponent(verify.searchParams.get("newUserCallbackURL")!), verify.origin);
    expect(decodeSource(verified.searchParams.get("src"))).toEqual(source);
    expect(claimNext(verified.searchParams.get("next"))).toBe("/cli/authorize?code=a%2Fb&scope=user");
    const oauth = new URL(callback, verify.origin);
    expect(claimNext(oauth.searchParams.get("next"))).toBe("/cli/authorize?code=a%2Fb&scope=user");
  });
  it("rejects tampered records and unsafe redirect paths", () => {
    expect(decodeSource(btoa(JSON.stringify({ source: "x", medium: null, campaign: null, referrer: "127.0.0.1", entryPath: "/", captureRoute: "url" })))).toBeNull();
    expect(safeNext("//evil.example/path")).toBe("/dashboard");
    expect(safeNext("/\\evil.example")).toBe("/dashboard");
    expect(safeNext("/cli/authorize?code=a%2Fb")).toBe("/cli/authorize?code=a%2Fb");
  });
});

it("claims recent accounts without blocking redirects when capture is unavailable", async () => {
  const child = Bun.spawn(["bun", "lib/__tests__/fixtures/signup-source-claim-harness.ts"], { cwd: `${import.meta.dir}/../..`, stdout: "pipe", stderr: "pipe" });
  const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
});

it("stores first touch when attribution is granted and respects refusal", () => {
  const keys = ["localStorage", "sessionStorage", "location", "document"] as const;
  const old = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (map: Map<string, string>) => ({ getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } });
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage(local) });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage(session) });
    Object.defineProperty(globalThis, "location", { configurable: true, value: { href: "https://octopus-review.ai/?utm_source=search" } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: { referrer: "" } });
    expect(browserSource()).not.toBeNull();
    expect(session.size).toBe(0);
    local.set("octopus-consent-v1", JSON.stringify({ analytics: false, attribution: true }));
    expect(browserSource()).toBeNull();
    expect(session.size).toBe(1);
    const first = loginSource(null, { href: "https://octopus-review.ai/login", referrer: "" });
    expect(decodeSource(first)?.captureRoute).toBe("session");
    expect(decodeSource(first)?.source).toBe("search");
    expect(newUserClaim("/dashboard", first)).toStartWith("/api/signup-source/claim?");
    local.set("octopus-consent-v1", JSON.stringify({ analytics: true, attribution: false }));
    expect(browserSource()).toBeNull();
    const declined = loginSource(first, { href: "https://octopus-review.ai/login", referrer: "" });
    expect(declined).toBeNull();
    expect(newUserClaim("/dashboard", declined)).toBeUndefined();
    expect(session.size).toBe(0);
  } finally {
    keys.forEach((key, i) => { const descriptor = old[i]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
});

it("retains the first page's source across client navigation", async () => {
  const child = Bun.spawn(["bun", "lib/__tests__/fixtures/signup-source-provider-harness.tsx"], { cwd: `${import.meta.dir}/../..`, stdout: "pipe", stderr: "pipe" });
  const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
});

it("wraps only safe non-invitation new-user callbacks", () => {
  const source = encodeSource(collectSource(new URL("https://octopus-review.ai/?utm_source=newsletter"), ""));
  expect(newUserClaim("/dashboard", null)).toBeUndefined();
  expect(newUserClaim("/dashboard#section", source)).toBeUndefined();
  expect(newUserClaim("/invitation/test", source)).toBeUndefined();
  expect(newUserClaim("/api/invitations/test", source)).toBeUndefined();
  expect(newUserClaim("/dashboard", source)).toStartWith("/api/signup-source/claim?");
  expect(safeNext("/中")).toBe("/dashboard");
  expect(safeNext("/%2fexample")).toBe("/dashboard");
});

it("passes source only as a safe new-user callback and strips login src", async () => {
  const child = Bun.spawn(["bun", "lib/__tests__/fixtures/signup-source-login-harness.tsx"], { cwd: `${import.meta.dir}/../..`, stdout: "pipe", stderr: "pipe" });
  const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
});

it("holds marketing scripts until login src is removed", () => {
  expect(marketingScriptsAllowed("/login", "src=encoded")).toBe(false);
  expect(marketingScriptsAllowed("/login", "callbackUrl=%2Fdashboard")).toBe(true);
  expect(marketingScriptsAllowed("/docs", "src=unrelated")).toBe(true);
});
