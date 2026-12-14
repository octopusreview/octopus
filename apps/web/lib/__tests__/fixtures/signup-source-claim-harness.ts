import { mock } from "bun:test";
import assert from "node:assert/strict";
import { encodeSource } from "../../signup-source";

let session: object | null = { user: { id: "test-user" } };
let createdAt = new Date();
let writes = 0;
let fail = false;
let slow = false;
mock.module("server-only", () => ({}));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => { if (slow) await new Promise(resolve => setTimeout(resolve, 1200)); return session; } } } }));
mock.module("@octopus/db", () => ({ prisma: {
  user: { findUnique: async () => { if (fail) throw new Error("synthetic failure"); return { createdAt }; } },
  signupSource: { createMany: async (args: { skipDuplicates: boolean }) => { assert.equal(args.skipDuplicates, true); writes++; } },
} }));
const { GET } = await import("../../../app/api/signup-source/claim/route");
const src = encodeSource({ source: "search", medium: null, campaign: null, referrer: null, entryPath: "/", captureRoute: "url" });
const next = "/cli/authorize?code=synthetic%2Fcode&scope=user";
function request(source = src, host = "octopus-review.ai") {
  const query = new URLSearchParams({ src: source, next: encodeURIComponent(next) });
  return new Request(`https://octopus-review.ai/api/signup-source/claim?${query}`, { headers: { host } });
}
process.env.BETTER_AUTH_URL = "https://octopus-review.ai";
process.env.NEXT_PUBLIC_APP_URL = "https://octopus-review.ai";
process.env.SIGNUP_SOURCE_CAPTURE_DISABLED = "false";
process.env.OCTOPUS_SELF_HOSTED = "false";
process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
const { signupSourceEnabled } = await import("../../signup-source-server");
delete process.env.BETTER_AUTH_URL;
assert.equal(signupSourceEnabled(), true);
process.env.BETTER_AUTH_URL = "invalid";
assert.equal(signupSourceEnabled(), false);
process.env.BETTER_AUTH_URL = "https://octopus-review.ai";
let response = await GET(request(src, "internal-proxy:3000"));
assert.equal(response.headers.get("location"), next);
assert.equal(writes, 1);
session = null;
response = await GET(request());
assert.equal(response.headers.get("location"), next);
assert.equal(writes, 1);
session = { user: { id: "test-user" } };
createdAt = new Date(Date.now() - 61 * 60_000);
await GET(request());
assert.equal(writes, 1);
createdAt = new Date();
await GET(request("invalid"));
// The configured URL, not a proxy-rewritten Host, gates capture.
process.env.BETTER_AUTH_URL = "https://example.com";
await GET(request());
process.env.BETTER_AUTH_URL = "https://octopus-review.ai";
process.env.SIGNUP_SOURCE_CAPTURE_DISABLED = "true";
await GET(request());
process.env.SIGNUP_SOURCE_CAPTURE_DISABLED = "false";
process.env.OCTOPUS_SELF_HOSTED = "true";
await GET(request());
assert.equal(writes, 1);
process.env.OCTOPUS_SELF_HOSTED = "false";
fail = true;
response = await GET(request());
assert.equal(response.headers.get("location"), next);

fail = false;
slow = true;
const started = Date.now();
response = await GET(request());
assert.equal(response.headers.get("location"), next);
assert.ok(Date.now() - started < 1500);
await new Promise(resolve => setTimeout(resolve, 250));
assert.equal(writes, 1);

const invalid = await GET(new Request("https://octopus-review.ai/api/signup-source/claim?next=%2F%E4%B8%AD"));
assert.equal(invalid.headers.get("location"), "/dashboard");
