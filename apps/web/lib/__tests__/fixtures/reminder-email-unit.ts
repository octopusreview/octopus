import { mock } from "bun:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";

mock.module("server-only", () => ({}));
const scenario = process.argv[2];
const key = randomBytes(48).toString("base64url");
const unsubscribeKey = createHmac("sha256", key).update("octopus:marketing-unsubscribe:v1").digest();
process.env.BETTER_AUTH_SECRET = key;
delete process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED;
delete process.env.OCTOPUS_SELF_HOSTED;
const base = "https://example.com";

async function tokens() {
  const { signMarketingUnsubscribeToken: sign, verifyMarketingUnsubscribeToken: verify } = await import("../../marketing-unsubscribe-token");
  const token = sign("synthetic-user", "synthetic-send");
  assert.deepEqual(verify(token), { ok: true, userId: "synthetic-user", sendId: "synthetic-send" });
  assert.deepEqual(verify(`${token}x`), { ok: false });
  const [encoded, signature] = token.split(".");
  const legacySignature = createHmac("sha256", key).update(encoded).digest("base64url");
  assert.deepEqual(verify(`${encoded}.${legacySignature}`), { ok: false });
  const changed = Buffer.from(JSON.stringify({ version: 1, userId: "other-user", sendId: "synthetic-send", purpose: "marketing_unsubscribe" })).toString("base64url");
  assert.deepEqual(verify(`${changed}.${signature}`), { ok: false });
  const signed = (payload: unknown) => {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${body}.${createHmac("sha256", unsubscribeKey).update(body).digest("base64url")}`;
  };
  for (const payload of [
    { version: 1, userId: "synthetic-user", sendId: "synthetic-send", purpose: "another_purpose" },
    { version: 2, userId: "synthetic-user", sendId: "synthetic-send", purpose: "marketing_unsubscribe" },
    { version: 1, userId: "synthetic-user", purpose: "marketing_unsubscribe" }, null, [],
  ]) assert.equal(verify(signed(payload)).ok, false);
  for (const invalid of ["", ".", "a.b.c", "a.a", `${encoded}.AA`, "a".repeat(4097)]) assert.equal(verify(invalid).ok, false);
  for (const value of [undefined, "short"]) {
    if (value === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = value;
    assert.throws(() => sign("synthetic-user", "synthetic-send"));
    assert.equal(verify(token).ok, false);
  }
  process.env.BETTER_AUTH_SECRET = key;
  // No replay or expiry state: the same link remains verifiable.
  assert.equal(verify(token).ok, true);
  assert.equal(verify(token).ok, true);
}

async function configuration() {
  mock.module("@octopus/db", () => ({ prisma: {} }));
  mock.module("@/lib/email", () => ({ sendEmail: () => { throw new Error("unexpected SMTP"); } }));
  mock.module("@/lib/email-renderer", () => ({ renderEmailTemplate: () => { throw new Error("unexpected render"); } }));
  const { resolveReminderEmailConfig: resolve, reconcileReminderEmailSchedule: reconcile } = await import("../../reminder-email-config");
  const { runReminderEmails } = await import("../../reminder-emails");
  const calls: string[] = [];
  const boss = {
    schedule: async (name: string, cron: string, _data?: object, options?: { tz?: string }) => {
      assert.equal(name, "reminder-emails"); assert.equal(cron, "0 * * * *"); assert.equal(options?.tz, "UTC"); calls.push("schedule");
    },
    unschedule: async (name: string) => { assert.equal(name, "reminder-emails"); calls.push("unschedule"); },
  };
  const start = "2026-12-01T00:00:00Z";
  process.env.REMINDER_EMAILS_START_AT = start;
  for (const value of [undefined, "false", "TRUE", "1", " true", "true ", ""]) {
    if (value === undefined) delete process.env.REMINDER_EMAILS_ENABLED;
    else process.env.REMINDER_EMAILS_ENABLED = value;
    assert.equal(resolve(), null); await reconcile(boss); await runReminderEmails();
    assert.equal(calls.pop(), "unschedule");
  }
  process.env.REMINDER_EMAILS_ENABLED = "true";
  for (const value of [undefined, "invalid", "2026-12-01", "2026-12-01T00:00:00", "2026-02-30T00:00:00Z", "2026-12-01T24:00:00Z"]) {
    if (value === undefined) delete process.env.REMINDER_EMAILS_START_AT;
    else process.env.REMINDER_EMAILS_START_AT = value;
    assert.equal(resolve(), null); await reconcile(boss); await runReminderEmails();
    assert.equal(calls.pop(), "unschedule");
  }
  process.env.REMINDER_EMAILS_START_AT = start;
  assert.equal(resolve()?.startAt.toISOString(), new Date(start).toISOString());
  await reconcile(boss); assert.equal(calls.pop(), "schedule");
  process.env.REMINDER_EMAILS_START_AT = "2026-12-01T02:00:00+02:00";
  assert.equal(resolve()?.startAt.toISOString(), new Date(start).toISOString());
  for (const flag of ["OCTOPUS_SELF_HOSTED", "NEXT_PUBLIC_OCTOPUS_SELF_HOSTED"]) {
    process.env[flag] = "true";
    assert.equal(resolve(), null); await reconcile(boss); await runReminderEmails();
    assert.equal(calls.pop(), "unschedule"); delete process.env[flag];
  }
  assert.equal(calls.length, 0);
}

async function route() {
  process.env.BETTER_AUTH_URL = base;
  const sends = new Map([
    ["send-a", { userId: "user-a", unsubscribedAt: null as Date | null }],
    ["send-b", { userId: "user-a", unsubscribedAt: null as Date | null }],
    ["send-c", { userId: "user-b", unsubscribedAt: null as Date | null }],
  ]);
  const users = new Map([["user-a", true], ["user-b", true]]);
  let writes = 0;
  let failReads = false;
  const tx = {
    reminderSend: {
      findFirst: async ({ where }: { where: { id: string; userId: string } }) => {
        if (failReads) throw new Error("Synthetic read failure");
        return sends.get(where.id)?.userId === where.userId ? { id: where.id } : null;
      },
      updateMany: async ({ where, data }: { where: { id: string; userId: string }; data: { unsubscribedAt: Date } }) => {
        const row = sends.get(where.id);
        if (row && row.userId === where.userId && row.unsubscribedAt === null) { row.unsubscribedAt = data.unsubscribedAt; writes++; return { count: 1 }; }
        return { count: 0 };
      },
    },
    user: {
      updateMany: async ({ where }: { where: { id: string } }) => {
        if (users.get(where.id) === true) { users.set(where.id, false); writes++; return { count: 1 }; }
        return { count: 0 };
      },
      findUnique: async ({ where }: { where: { id: string } }) => users.has(where.id) ? { id: where.id } : null,
    },
  };
  mock.module("@octopus/db", () => ({ prisma: { reminderSend: tx.reminderSend, $transaction: async (fn: (value: typeof tx) => Promise<boolean>) => fn(tx) } }));
  const { signMarketingUnsubscribeToken: sign } = await import("../../marketing-unsubscribe-token");
  const { GET, POST } = await import("../../../app/api/marketing/unsubscribe/route");
  const request = (userId: string, sendId: string, method = "GET") => new Request(`${base}/api/marketing/unsubscribe?token=${sign(userId, sendId)}`, {
    method, ...(method === "POST" ? { body: "List-Unsubscribe=One-Click", headers: { "Content-Type": "application/x-www-form-urlencoded" } } : {}),
  });
  function securePage(response: Response, html: string) {
    assert.equal(response.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    const csp = response.headers.get("Content-Security-Policy")!;
    const directives = new Map(csp.split(";").map(part => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values.join(" ")];
    }));
    assert.equal(directives.get("default-src"), "'none'");
    assert.equal(directives.get("frame-ancestors"), "'none'");
    assert.equal(directives.get("base-uri"), "'none'");
    assert.equal(directives.get("form-action"), "'self'");
    assert.equal(directives.has("script-src"), false);
    assert.equal(csp.includes("'unsafe-inline'"), false);
    assert.equal(directives.get("img-src"), "https://octopus-review.ai/logo.png");
    const images = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)];
    assert.equal(images.length, 1);
    assert.equal(directives.get("img-src"), new URL(images[0][1]).href);
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)];
    assert.equal(styles.length, 1);
    const hash = createHash("sha256").update(styles[0][1]).digest("base64");
    assert.equal(directives.get("style-src"), `'sha256-${hash}'`);
    assert.equal(/<script\b|\sstyle\s*=|\son\w+\s*=/i.test(html), false);
    assert.ok(html.includes('src="https://octopus-review.ai/logo.png"'));
    for (const privateText of ["user-a", "user-b", "send-a", "send-b", "@", "token="]) assert.equal(html.includes(privateText), false);
  }
  const get = await GET(request("user-a", "send-a"));
  const html = await get.text();
  assert.equal(get.status, 200); assert.equal(writes, 0);
  assert.equal((html.match(/<button\b/g) ?? []).length, 1);
  for (const privateText of ["user-a", "send-a", "@", "token="]) assert.equal(html.includes(privateText), false);
  assert.equal(get.headers.get("Cache-Control"), "no-store");
  assert.equal(get.headers.get("Referrer-Policy"), "no-referrer");
  securePage(get, html);
  assert.ok(html.includes("<h1>Unsubscribe from Octopus tips and reminders</h1>"));
  assert.ok(html.includes("You'll stop receiving product tips and reminder emails from Octopus. Emails about your account and your reviews aren't affected."));
  assert.ok(html.includes('type="submit">Unsubscribe</button>'));
  assert.equal(/<form[^>]*\baction\s*=/i.test(html), false);
  const post = await POST(request("user-a", "send-a", "POST"));
  assert.equal(post.status, 200);
  const done = await post.text();
  securePage(post, done);
  assert.ok(done.includes("<h1>You're unsubscribed</h1>"));
  assert.ok(done.includes("You won't receive Octopus tips and reminder emails anymore. Changed your mind? Turn Product Updates back on in your"));
  assert.ok(done.includes(`<a href="${base}/settings/notifications">notification settings</a>.`));
  assert.ok(done.includes(`href="${base}">Back to Octopus</a>`));
  const first = sends.get("send-a")!.unsubscribedAt;
  assert.ok(first); assert.equal(users.get("user-a"), false); assert.equal(writes, 2);
  assert.equal(sends.get("send-b")!.unsubscribedAt, null);
  assert.equal(sends.get("send-c")!.unsubscribedAt, null);
  assert.equal((await POST(request("user-a", "send-a", "POST"))).status, 200);
  assert.equal(sends.get("send-a")!.unsubscribedAt, first); assert.equal(writes, 2);
  assert.equal((await POST(request("user-b", "send-a", "POST"))).status, 400);
  assert.equal((await GET(request("user-b", "send-a"))).status, 400);
  assert.equal(users.get("user-b"), true); assert.equal(writes, 2);
  assert.equal((await POST(request("user-a", "missing", "POST"))).status, 400);
  const invalid = new Request(`${base}/api/marketing/unsubscribe?token=invalid`, { method: "POST" });
  for (const response of [await POST(invalid), await GET(invalid)]) {
    assert.equal(response.status, 400);
    const errorPage = await response.text();
    securePage(response, errorPage);
    assert.ok(errorPage.includes("<p>This unsubscribe link is invalid.</p>"));
  }
  assert.equal(writes, 2);
  const wrongPurpose = Buffer.from(JSON.stringify({ version: 1, userId: "user-a", sendId: "send-a", purpose: "another_purpose" })).toString("base64url");
  const wrongPurposeToken = `${wrongPurpose}.${createHmac("sha256", unsubscribeKey).update(wrongPurpose).digest("base64url")}`;
  for (const token of [`${sign("user-a", "send-a")}x`, wrongPurposeToken]) {
    const request = new Request(`${base}/api/marketing/unsubscribe?token=${token}`, { method: "POST" });
    assert.equal((await POST(request)).status, 400);
    assert.equal((await GET(request)).status, 400);
  }
  assert.equal(writes, 2);
  failReads = true;
  try {
    for (const response of [await GET(request("user-a", "send-a")), await POST(request("user-a", "send-a", "POST"))]) {
      assert.equal(response.status, 503);
      const errorPage = await response.text();
      securePage(response, errorPage);
      assert.ok(errorPage.includes("<p>Please try again later.</p>"));
    }
  } finally { failReads = false; }
  assert.equal(writes, 2);
  for (const url of ["not-a-url", "javascript:alert(1)", "https://preview:synthetic@example.com/path?private=example"]) {
    process.env.BETTER_AUTH_URL = url;
    const response = await POST(request("user-a", "send-a", "POST"));
    assert.equal(response.status, 200);
    const html = await response.text();
    securePage(response, html);
    assert.equal(html.includes("private=example"), false);
    assert.equal(html.includes("preview:synthetic"), false);
    assert.equal(html.includes("javascript:"), false);
    const expected = url.startsWith("https:") ? base : "https://octopus-review.ai";
    assert.ok(html.includes(`href="${expected}/settings/notifications"`));
  }
  process.env.BETTER_AUTH_URL = base;
  assert.equal(writes, 2);
}

async function renderer() {
  let enabled = true, available = true, optedIn = true;
  let category = "marketing";
  mock.module("@octopus/db", () => ({ prisma: {
    emailTemplate: { findUnique: async () => available ? {
      enabled, category, fromName: "Synthetic", fromEmail: "synthetic@example.com",
      subject: "Hello {{firstName}}", body: "Hello {{firstName}}", buttonText: null, buttonUrl: null,
      signatureName: null, signatureTitle: null,
    } : null },
    user: { findUnique: async () => ({ marketingEmailsEnabled: optedIn }) },
  } }));
  const { renderEmailTemplate: render } = await import("../../email-renderer");
  const variables = { firstName: "Synthetic", appUrl: base, unsubscribeUrl: `${base}/api/marketing/unsubscribe?token=synthetic` };
  const reasons: string[] = [];
  const options = { userId: "synthetic-user", onSkipped: (reason: string) => { reasons.push(reason); } };
  const rendered = await render("connect-repo-reminder", variables, options);
  assert.ok(rendered?.html.includes(variables.unsubscribeUrl));
  assert.ok(rendered?.html.includes(">Unsubscribe</a>"));
  const legacy = await render("connect-repo-reminder", { firstName: "Synthetic", appUrl: base });
  assert.ok(legacy?.html.includes("/settings/notifications"));
  optedIn = false;
  for (const [slug, value] of [["magic-link", "transactional"], ["review-completed", "notification"]]) {
    category = value;
    assert.ok(await render(slug, variables, { userId: "synthetic-user" }));
  }
  category = "marketing";
  assert.equal(await render("connect-repo-reminder", variables, options), null); assert.equal(reasons.pop(), "opted_out");
  available = false;
  assert.equal(await render("connect-repo-reminder", variables, options), null); assert.equal(reasons.pop(), "opted_out");
  optedIn = true;
  assert.equal(await render("connect-repo-reminder", variables, options), null); assert.equal(reasons.pop(), "template_unavailable");
  available = true; enabled = false;
  assert.equal(await render("first-review-nudge", variables, options), null); assert.equal(reasons.pop(), "template_unavailable");
}

try {
  if (scenario === "tokens") await tokens();
  else if (scenario === "configuration") await configuration();
  else if (scenario === "route") await route();
  else if (scenario === "renderer") await renderer();
  else throw new Error("Unknown scenario");
  console.log("REMINDER_OK");
} catch (error) {
  // Stack locations help diagnose assertions without printing values or signed links.
  console.error("REMINDER_FAILED", scenario);
  if (error instanceof Error) console.error(error.stack?.split("\n").filter(line => /^\s+at /.test(line)).join("\n"));
  process.exitCode = 1;
}
