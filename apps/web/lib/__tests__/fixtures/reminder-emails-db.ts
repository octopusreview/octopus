import { mock } from "bun:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { localQueueTestDatabaseUrl } from "../queue-test-database";

// Timestamp-without-time-zone fixture values use UTC, just like Prisma DateTimes.
process.env.TZ = "UTC";
const sourceUrl = localQueueTestDatabaseUrl(process.env.DATABASE_URL);
const admin = new Client({ connectionString: sourceUrl });
const database = `reminder_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(sourceUrl);
testUrl.pathname = `/${database}`;
const db = new Client({ connectionString: testUrl.toString() });
let created = false;
let stage = "setup";
let prisma: (typeof import("@octopus/db"))["prisma"] | undefined;
const messages: Array<{ html: string; headers: Record<string, string> }> = [];
let sendHook: (() => Promise<void>) | undefined;
let renderHook: (() => Promise<void>) | undefined;
let failSmtp = false;
const HOUR = 60 * 60 * 1000;
const start = new Date("2026-12-01T00:00:00Z");
const at = (hours: number) => new Date(start.getTime() + hours * HOUR);

try {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}"`);
  created = true;
  await db.connect();
  await db.query(`
    CREATE TABLE organizations (id TEXT PRIMARY KEY, type INT NOT NULL DEFAULT 1,
      "createdAt" TIMESTAMP(3) NOT NULL, "bannedAt" TIMESTAMP(3), "deletedAt" TIMESTAMP(3));
    CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
      "marketingEmailsEnabled" BOOLEAN NOT NULL DEFAULT true, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now());
    CREATE TABLE organization_members (id TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      "userId" TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'owner', "deletedAt" TIMESTAMP(3));
    CREATE TABLE repositories (id TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      "createdAt" TIMESTAMP(3) NOT NULL, provider TEXT, "externalId" TEXT, "dismissedAt" TIMESTAMP(3), "isActive" BOOLEAN DEFAULT true);
    CREATE TABLE pull_requests (id TEXT PRIMARY KEY, "repositoryId" TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, status TEXT);
    CREATE TABLE email_templates (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'marketing', "fromName" TEXT NOT NULL DEFAULT 'Synthetic',
      "fromEmail" TEXT NOT NULL DEFAULT 'synthetic@example.com', subject TEXT NOT NULL, body TEXT NOT NULL,
      "buttonText" TEXT, "buttonUrl" TEXT, "signatureName" TEXT, "signatureTitle" TEXT,
      variables TEXT[] NOT NULL DEFAULT '{}', system BOOLEAN NOT NULL DEFAULT false,
      enabled BOOLEAN NOT NULL DEFAULT true, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now());
  `);
  await db.query(await readFile(new URL("../../../../../packages/db/prisma/migrations/20261203120000_reminder_emails/migration.sql", import.meta.url), "utf8"));
  process.env.DATABASE_URL = testUrl.toString();
  process.env.REMINDER_EMAILS_ENABLED = "true";
  process.env.REMINDER_EMAILS_START_AT = start.toISOString();
  process.env.BETTER_AUTH_URL = "https://example.com";
  process.env.BETTER_AUTH_SECRET = randomBytes(48).toString("base64url");
  delete process.env.OCTOPUS_SELF_HOSTED;
  delete process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED;
  mock.module("server-only", () => ({}));
  mock.module("@/lib/email", () => ({ sendEmail: async (message: typeof messages[number]) => {
    const url = message.headers["List-Unsubscribe"].slice(1, -1);
    const { verifyMarketingUnsubscribeToken } = await import("../../marketing-unsubscribe-token");
    const token = verifyMarketingUnsubscribeToken(new URL(url).searchParams.get("token")!);
    assert.ok(token.ok);
    const claim = await db.query('SELECT status FROM reminder_sends WHERE id=$1 AND "userId"=$2', [token.sendId, token.userId]);
    assert.equal(claim.rows[0]?.status, "claimed");
    assert.equal(message.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.ok(message.html.includes(url.replaceAll("&", "&amp;")));
    assert.equal(message.html.includes("{{"), false);
    messages.push(message);
    await sendHook?.();
    if (failSmtp) throw new Error("Synthetic SMTP failure");
  } }));
  ({ prisma } = await import("@octopus/db"));
  const renderTemplate = (await import("../../email-renderer")).renderEmailTemplate;
  mock.module("@/lib/email-renderer", () => ({ renderEmailTemplate: async (...args: Parameters<typeof renderTemplate>) => {
    const rendered = await renderTemplate(...args);
    await renderHook?.();
    return rendered;
  } }));
  const { runReminderEmails: run, ensureReminderAssignment, claimReminder } = await import("../../reminder-emails");
  const tick = (hours = 49) => run({ now: () => at(hours) });
  async function reset() {
    await db.query("TRUNCATE organizations, users, organization_members, repositories, pull_requests, reminder_assignments, reminder_sends, email_templates CASCADE");
    messages.length = 0; sendHook = undefined; renderHook = undefined; failSmtp = false;
    process.env.REMINDER_EMAILS_ENABLED = "true";
    process.env.REMINDER_EMAILS_START_AT = start.toISOString();
    delete process.env.OCTOPUS_SELF_HOSTED;
    delete process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED;
    await db.query(`INSERT INTO email_templates (id,slug,name,subject,body) VALUES
      ('template-connect','connect-repo-reminder','Synthetic connect','Hello {{firstName}}','Hello {{firstName}}, Synthetic {{appUrl}}'),
      ('template-review','first-review-nudge','Synthetic review','Hello {{firstName}}','Hello {{firstName}}, Synthetic {{appUrl}}')`);
  }
  async function org(id = "org-a", arm: string | null = "reminded", createdAt = start) {
    await db.query('INSERT INTO organizations (id,"createdAt") VALUES ($1,$2)', [id, createdAt]);
    if (arm) await db.query('INSERT INTO reminder_assignments ("organizationId",arm,"assignedAt") VALUES ($1,$2,$3)', [id, arm, createdAt]);
  }
  async function owner(orgId = "org-a", userId = "user-a", role = "owner", removed = false) {
    await db.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [userId, "Synthetic", `synthetic-${userId}@example.com`]);
    await db.query('INSERT INTO organization_members (id,"organizationId","userId",role,"deletedAt") VALUES ($1,$2,$3,$4,$5)', [randomUUID(), orgId, userId, role, removed ? start : null]);
  }
  async function repo(id = "repo-a", orgId = "org-a", hours = 0, mode = "normal") {
    await db.query('INSERT INTO repositories (id,"organizationId","createdAt",provider,"externalId","dismissedAt","isActive") VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, orgId, at(hours), "github", mode === "cli" ? `cli:github:synthetic/${id}` : `synthetic-${id}`, mode === "dismissed" ? start : null, mode !== "inactive"]);
  }
  async function rows() { return (await db.query('SELECT * FROM reminder_sends ORDER BY id')).rows; }
  async function status(expected: string) {
    const result = await rows(); assert.equal(result.length, 1);
    if (result[0].status !== expected) {
      console.error("REMINDER_STATUS", expected, result[0].status);
    }
    assert.equal(result[0].status, expected);
  }

  stage = "connect trigger";
  await reset(); await org(); await owner(); await tick(47); assert.equal(messages.length, 0); assert.equal((await rows()).length, 0);
  await tick(49); assert.equal(messages.length, 1); await status("sent"); await tick(50); assert.equal(messages.length, 1);
  assert.equal((await rows())[0].triggeredAt.getTime(), at(48).getTime());

  stage = "handled reminders skip trigger and recipient queries";
  const organizationFindFirst = prisma.organization.findFirst.bind(prisma.organization);
  const repositoryFindFirst = prisma.repository.findFirst.bind(prisma.repository);
  const memberFindMany = prisma.organizationMember.findMany.bind(prisma.organizationMember);
  const sendFindMany = prisma.reminderSend.findMany.bind(prisma.reminderSend);
  const queries = { trigger: 0, repository: 0, recipients: 0, handled: 0 };
  prisma.organization.findFirst = (async (...args: Parameters<typeof organizationFindFirst>) => {
    if (args[0]?.select?.createdAt) queries.trigger++;
    return organizationFindFirst(...args);
  }) as typeof prisma.organization.findFirst;
  prisma.repository.findFirst = (async (...args: Parameters<typeof repositoryFindFirst>) => {
    queries.repository++; return repositoryFindFirst(...args);
  }) as typeof prisma.repository.findFirst;
  prisma.organizationMember.findMany = (async (...args: Parameters<typeof memberFindMany>) => {
    queries.recipients++; return memberFindMany(...args);
  }) as typeof prisma.organizationMember.findMany;
  prisma.reminderSend.findMany = (async (...args: Parameters<typeof sendFindMany>) => {
    queries.handled++; return sendFindMany(...args);
  }) as typeof prisma.reminderSend.findMany;
  try {
    for (const reminder of ["connect_repository", "first_review"] as const) {
      for (const existingStatus of ["claimed", "sent", "failed", "held_out", "skipped_opted_out", "skipped_template_unavailable", "expired", "cancelled"] as const) {
        await reset(); await org("org-a", existingStatus === "held_out" ? "holdout" : "reminded"); await owner();
        await owner("org-a", "user-b");
        // Keep the other reminder suppressed so only its trigger read is allowed.
        if (reminder === "first_review") await repo();
        const insertHandled = async (kind: string) => db.query(
          'INSERT INTO reminder_sends (id,"organizationId","userId",reminder,status,"triggeredAt") VALUES ($1,$2,$3,$4,$5,$6)',
          [randomUUID(), "org-a", existingStatus === "held_out" ? null : "user-a", kind, existingStatus, at(48)],
        );
        await insertHandled(reminder);
        Object.assign(queries, { trigger: 0, repository: 0, recipients: 0, handled: 0 });
        await tick();
        assert.deepEqual(queries, { trigger: 1, repository: 1, recipients: 0, handled: 1 });
        assert.equal(messages.length, 0); await status(existingStatus);
        await insertHandled(reminder === "connect_repository" ? "first_review" : "connect_repository");
        Object.assign(queries, { trigger: 0, repository: 0, recipients: 0, handled: 0 });
        await tick();
        assert.deepEqual(queries, { trigger: 0, repository: 0, recipients: 0, handled: 1 });
        assert.equal(messages.length, 0); assert.equal((await rows()).length, 2);
        assert.ok((await rows()).every(row => row.status === existingStatus));
      }
    }
  } finally {
    prisma.organization.findFirst = organizationFindFirst;
    prisma.repository.findFirst = repositoryFindFirst;
    prisma.organizationMember.findMany = memberFindMany;
    prisma.reminderSend.findMany = sendFindMany;
  }

  stage = "repository rows and earliest trigger";
  for (const mode of ["normal", "dismissed", "inactive", "cli"]) {
    await reset(); await org(); await owner(); await repo("repo-a", "org-a", 0, mode); await repo("repo-b", "org-a", 20);
    await tick(47); assert.equal(messages.length, 0); await tick(49); assert.equal(messages.length, 1);
    await status("sent"); const send = (await rows())[0]; assert.equal(send.reminder, "first_review"); assert.equal(send.triggeredAt.getTime(), at(48).getTime());
  }

  stage = "first review timing after delayed repository creation";
  await reset(); await org(); await owner(); await repo("repo-a", "org-a", 30);
  await tick(77); assert.equal(messages.length, 0); assert.equal((await rows()).length, 0);
  await tick(79); await status("sent"); assert.equal(messages.length, 1);
  const delayedReview = (await rows())[0];
  assert.equal(delayedReview.reminder, "first_review");
  assert.equal(delayedReview.triggeredAt.getTime(), at(78).getTime());
  assert.equal(delayedReview.sentAt.getTime(), at(79).getTime());
  assert.equal((await rows()).some(row => row.reminder === "connect_repository"), false);

  stage = "any PR suppresses";
  for (const prStatus of ["pending", "reviewing", "completed", "failed", "cancelled", "other"]) {
    await reset(); await org(); await owner(); await repo(); await repo("repo-b");
    await db.query('INSERT INTO pull_requests (id,"repositoryId",status) VALUES ($1,$2,$3)', ["pr-a", "repo-b", prStatus]);
    await tick(); assert.equal(messages.length, 0); assert.equal((await rows()).length, 0);
  }

  stage = "assignment persistence";
  await reset(); await org("org-a", null); await owner();
  await Promise.all([tick(47), tick(47)]);
  const initial = (await db.query('SELECT * FROM reminder_assignments')).rows[0]; assert.ok(initial);
  await tick(49); await ensureReminderAssignment("org-a", at(100));
  const assigned = (await db.query('SELECT * FROM reminder_assignments')).rows;
  assert.equal(assigned.length, 1); assert.equal(assigned[0].arm, initial.arm); assert.equal(assigned[0].assignedAt.getTime(), initial.assignedAt.getTime());
  await org("org-complete", null); await repo("repo-complete", "org-complete");
  await db.query('INSERT INTO pull_requests (id,"repositoryId",status) VALUES ($1,$2,$3)', ["pr-complete", "repo-complete", "completed"]);
  await tick(); assert.equal((await db.query('SELECT count(*)::int AS count FROM reminder_assignments')).rows[0].count, 2);

  stage = "holdout";
  for (const firstReview of [false, true]) {
    await reset(); await org("org-a", "holdout"); await owner(); if (firstReview) await repo();
    await Promise.all([tick(), tick()]); await tick(121);
    assert.equal(messages.length, 0); await status("held_out"); assert.equal((await rows())[0].userId, null);
  }
  await reset(); await org("org-a", "holdout"); await tick(121);
  await status("held_out"); await repo(); await tick(121);
  assert.equal((await rows()).length, 2); assert.ok((await rows()).every(row => row.status === "held_out"));
  assert.equal(messages.length, 0);

  stage = "skip reasons and precedence";
  await reset(); await org(); await owner(); await db.query('UPDATE users SET "marketingEmailsEnabled"=false');
  await tick(); await status("skipped_opted_out"); assert.equal(messages.length, 0);
  for (const missing of [false, true]) {
    await reset(); await org(); await owner();
    await db.query(missing ? "DELETE FROM email_templates" : "UPDATE email_templates SET enabled=false");
    await tick(); await status("skipped_template_unavailable"); assert.equal(messages.length, 0);
  }
  await reset(); await org(); await owner(); await db.query('UPDATE users SET "marketingEmailsEnabled"=false'); await db.query("DELETE FROM email_templates");
  await tick(); await status("skipped_opted_out");

  stage = "opt out after rendering before dispatch";
  for (const firstReview of [false, true]) {
    await reset(); await org(); await owner(); if (firstReview) await repo();
    let rendered = false;
    renderHook = async () => {
      await status("claimed"); assert.equal(messages.length, 0);
      rendered = true;
      await db.query('UPDATE users SET "marketingEmailsEnabled"=false WHERE id=$1', ["user-a"]);
    };
    await tick();
    assert.equal(rendered, true); await status("skipped_opted_out"); assert.equal(messages.length, 0);
    const skipped = (await rows())[0];
    assert.equal(skipped.reminder, firstReview ? "first_review" : "connect_repository");
    assert.equal(skipped.sentAt, null);
  }

  stage = "active owners";
  await reset(); await org(); await owner(); await owner("org-a", "user-admin", "admin"); await owner("org-a", "user-member", "member"); await owner("org-a", "user-removed", "owner", true);
  await tick(); assert.equal(messages.length, 1); assert.equal((await rows())[0].userId, "user-a");
  await reset(); await org(); await tick(121); assert.equal((await rows()).length, 0);
  await reset(); await org(); await owner(); await owner("org-a", "user-b");
  await tick(); assert.equal(messages.length, 2);
  assert.deepEqual(new Set((await rows()).map(row => row.userId)), new Set(["user-a", "user-b"]));
  assert.ok((await rows()).every(row => row.status === "sent"));
  await tick(); assert.equal(messages.length, 2);

  stage = "concurrent sends";
  await reset(); await org(); await owner();
  let entered!: () => void, release!: () => void;
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  sendHook = async () => { entered(); await released; };
  const first = tick(); await enteredPromise; await tick(); release(); await first;
  assert.equal(messages.length, 1); await status("sent");

  stage = "cancellation after claiming";
  for (const reason of ["repository", "pull_request", "switch", "owner", "abort"] as const) {
    await reset(); await org(); await owner();
    if (reason === "pull_request") await repo();
    const controller = new AbortController();
    renderHook = async () => {
      await status("claimed");
      if (reason === "repository") await repo("repo-a", "org-a", 49);
      else if (reason === "pull_request") await db.query("INSERT INTO pull_requests (id,\"repositoryId\",status) VALUES ('pr-a','repo-a','pending')");
      else if (reason === "switch") process.env.REMINDER_EMAILS_ENABLED = "false";
      else if (reason === "owner") await db.query('UPDATE organization_members SET "deletedAt"=$1', [at(49)]);
      else controller.abort();
    };
    await run({ now: () => at(49), signal: controller.signal });
    await status("cancelled"); assert.equal(messages.length, 0);
    const cancelled = (await rows())[0]; assert.equal(cancelled.sentAt, null);
    assert.equal(cancelled.reminder, reason === "pull_request" ? "first_review" : "connect_repository");
    renderHook = undefined; process.env.REMINDER_EMAILS_ENABLED = "true";
    if (reason === "repository") await db.query("DELETE FROM repositories");
    if (reason === "pull_request") await db.query("DELETE FROM pull_requests");
    if (reason === "owner") await db.query('UPDATE organization_members SET "deletedAt"=NULL');
    await tick(50); await status("cancelled"); assert.equal(messages.length, 0);
    assert.equal((await rows())[0].id, cancelled.id);
    assert.equal((await rows())[0].claimedAt.getTime(), cancelled.claimedAt.getTime());
    assert.equal(await claimReminder({ organizationId: "org-a", userId: "user-a", reminder: cancelled.reminder, triggeredAt: at(48), claimedAt: at(50) }), null);
  }

  stage = "cancellation directly before dispatch";
  for (const reason of ["switch", "abort"] as const) {
    await reset(); await org(); await owner();
    const controller = new AbortController();
    let rendered = false;
    renderHook = async () => { await status("claimed"); rendered = true; };
    const findMany = prisma.organizationMember.findMany.bind(prisma.organizationMember);
    prisma.organizationMember.findMany = (async (...args: Parameters<typeof findMany>) => {
      const recipients = await findMany(...args);
      if (rendered) {
        rendered = false;
        if (reason === "switch") process.env.REMINDER_EMAILS_ENABLED = "false";
        else controller.abort();
      }
      return recipients;
    }) as typeof prisma.organizationMember.findMany;
    try { await run({ now: () => at(49), signal: controller.signal }); }
    finally { prisma.organizationMember.findMany = findMany; renderHook = undefined; }
    await status("cancelled"); assert.equal(messages.length, 0);
    assert.equal((await rows())[0].sentAt, null);
    process.env.REMINDER_EMAILS_ENABLED = "true";
    await tick(50); await status("cancelled"); assert.equal(messages.length, 0);
  }

  stage = "global user deduplication";
  for (const firstReview of [false, true]) for (const concurrent of [false, true]) {
    await reset(); await org(); await org("org-b"); await owner(); await owner("org-b");
    if (firstReview) { await repo(); await repo("repo-b", "org-b"); }
    if (concurrent) await Promise.all([tick(), tick()]); else { await tick(); await tick(); }
    assert.equal(messages.length, 1); assert.equal((await rows()).length, 1);
  }

  stage = "expiry boundary and precedence";
  for (const hours of [119.999, 120, 120.001]) {
    await reset(); await org(); await owner(); await tick(hours);
    await status(hours > 120 ? "expired" : "sent"); assert.equal(messages.length, hours > 120 ? 0 : 1);
  }
  await reset(); await org(); await owner(); await db.query('UPDATE users SET "marketingEmailsEnabled"=false'); await db.query("DELETE FROM email_templates");
  await tick(121); await status("expired");

  stage = "first review expiry after delayed repository creation";
  for (const hours of [150, 150 + 1 / HOUR]) {
    await reset(); await org(); await owner(); await repo("repo-a", "org-a", 30);
    await tick(hours);
    const expired = hours > 150;
    await status(expired ? "expired" : "sent"); assert.equal(messages.length, expired ? 0 : 1);
    const send = (await rows())[0];
    assert.equal(send.reminder, "first_review");
    assert.equal(send.triggeredAt.getTime(), at(78).getTime());
    if (expired) assert.equal(send.sentAt, null);
    else assert.equal(send.sentAt.getTime(), at(150).getTime());
    assert.equal((await rows()).some(row => row.reminder === "connect_repository"), false);
  }

  stage = "abandoned and failed claims";
  await reset(); await org(); await owner();
  assert.ok(await claimReminder({ organizationId: "org-a", userId: "user-a", reminder: "connect_repository", triggeredAt: at(48), claimedAt: at(49) }));
  await tick(); assert.equal(messages.length, 0); await status("claimed");
  await reset(); await org(); await owner(); failSmtp = true;
  await tick(); await status("failed"); failSmtp = false; await tick(); assert.equal(messages.length, 1);

  stage = "persistence failure after SMTP";
  await reset(); await org(); await owner();
  const update = prisma.reminderSend.update.bind(prisma.reminderSend);
  prisma.reminderSend.update = (async (...args: Parameters<typeof update>) => {
    if (args[0].data.status === "sent") throw new Error("Synthetic persistence failure");
    return update(...args);
  }) as typeof prisma.reminderSend.update;
  try { await assert.rejects(tick()); } finally { prisma.reminderSend.update = update; }
  await status("claimed"); await tick(); assert.equal(messages.length, 1);

  stage = "ineligible and pre-start";
  await reset();
  for (const id of ["pre-start", "type-two", "type-three", "banned", "deleted"]) {
    await org(id, null, id === "pre-start" ? at(-0.001) : start); await owner(id);
  }
  await db.query("UPDATE organizations SET type=2 WHERE id='type-two'; UPDATE organizations SET type=3 WHERE id='type-three'; UPDATE organizations SET \"bannedAt\"=now() WHERE id='banned'; UPDATE organizations SET \"deletedAt\"=now() WHERE id='deleted'");
  await tick(); assert.equal((await db.query("SELECT count(*)::int AS count FROM reminder_assignments")).rows[0].count, 0); assert.equal((await rows()).length, 0); assert.equal(messages.length, 0);
  await org("exact-start", null); await tick(47); assert.equal((await db.query("SELECT count(*)::int AS count FROM reminder_assignments")).rows[0].count, 1);

  stage = "assigned organization banned before due tick";
  for (const firstReview of [false, true]) {
    await reset(); await org(); await owner(); if (firstReview) await repo();
    await db.query('UPDATE organizations SET "bannedAt"=$1 WHERE id=$2', [at(49), "org-a"]);
    await tick();
    assert.equal(messages.length, 0); assert.equal((await rows()).length, 0);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM reminder_assignments")).rows[0].count, 1);
  }

  stage = "disabled direct jobs";
  for (const value of [undefined, "false", "TRUE", "1"]) {
    await reset(); await org("org-a", null); await owner();
    if (value === undefined) delete process.env.REMINDER_EMAILS_ENABLED; else process.env.REMINDER_EMAILS_ENABLED = value;
    await tick(); assert.equal(messages.length, 0); assert.equal((await rows()).length, 0); assert.equal((await db.query("SELECT count(*)::int AS count FROM reminder_assignments")).rows[0].count, 0);
  }
  for (const flag of ["OCTOPUS_SELF_HOSTED", "NEXT_PUBLIC_OCTOPUS_SELF_HOSTED", "missing-start"]) {
    await reset(); await org("org-a", null); await owner();
    if (flag === "missing-start") delete process.env.REMINDER_EMAILS_START_AT; else process.env[flag] = "true";
    await tick(); assert.equal(messages.length, 0); assert.equal((await rows()).length, 0); assert.equal((await db.query("SELECT count(*)::int AS count FROM reminder_assignments")).rows[0].count, 0);
  }

  stage = "switch rechecked between recipients";
  await reset(); await org(); await owner(); await owner("org-a", "user-b");
  sendHook = async () => { process.env.REMINDER_EMAILS_ENABLED = "false"; };
  await tick(); assert.equal(messages.length, 1); assert.equal((await rows()).length, 1);

  stage = "unsubscribe attribution with real transactions";
  await reset(); await org(); await owner(); await tick();
  const send = (await rows())[0];
  await repo(); await tick(); assert.equal(messages.length, 2);
  await owner("org-a", "user-b");
  const { signMarketingUnsubscribeToken: sign } = await import("../../marketing-unsubscribe-token");
  const { GET, POST } = await import("../../../app/api/marketing/unsubscribe/route");
  const request = (userId: string, sendId: string, method: string) => new Request(`https://example.com/api/marketing/unsubscribe?token=${sign(userId, sendId)}`, { method });
  assert.equal((await GET(request("user-a", send.id, "GET"))).status, 200);
  assert.equal((await db.query('SELECT "marketingEmailsEnabled" FROM users WHERE id=$1', ["user-a"])).rows[0].marketingEmailsEnabled, true);
  assert.equal((await POST(request("user-b", send.id, "POST"))).status, 400);
  assert.equal((await GET(request("user-b", send.id, "GET"))).status, 400);
  assert.equal((await POST(request("user-a", send.id, "POST"))).status, 200);
  assert.equal((await db.query('SELECT "marketingEmailsEnabled" FROM users WHERE id=$1', ["user-a"])).rows[0].marketingEmailsEnabled, false);
  assert.equal((await db.query('SELECT "marketingEmailsEnabled" FROM users WHERE id=$1', ["user-b"])).rows[0].marketingEmailsEnabled, true);
  const after = await rows(); const stamp = after.find(r => r.id === send.id)!.unsubscribedAt;
  assert.ok(stamp); assert.equal(after.find(r => r.id !== send.id)!.unsubscribedAt, null);
  assert.equal((await POST(request("user-a", send.id, "POST"))).status, 200);
  assert.equal((await rows()).find(r => r.id === send.id)!.unsubscribedAt.getTime(), stamp.getTime());

  stage = "SQL constraints and cascading deletion";
  await reset(); await org(); await owner(); await tick();
  for (const sql of [
    "INSERT INTO reminder_assignments (\"organizationId\",arm) VALUES ('org-a','invalid')",
    "UPDATE reminder_sends SET reminder='invalid'", "UPDATE reminder_sends SET status='invalid'",
    "UPDATE reminder_sends SET \"userId\"=NULL", "UPDATE reminder_sends SET status='held_out'",
  ]) await assert.rejects(db.query(sql));
  await org("org-b"); await owner("org-b");
  await assert.rejects(db.query('INSERT INTO reminder_sends (id,"organizationId","userId",reminder,status,"triggeredAt") VALUES ($1,$2,$3,$4,$5,$6)', ["duplicate", "org-b", "user-a", "connect_repository", "claimed", at(48)]));
  await db.query('DELETE FROM organizations WHERE id=$1', ["org-a"]);
  assert.equal((await rows()).length, 0);
  await tick(); assert.equal(messages.length, 2);
  console.log("REMINDER_OK");
} catch (error) {
  console.error("REMINDER_DB_FAILED", stage);
  if (error instanceof Error) console.error(error.stack?.split("\n").filter(line => /^\s+at /.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  await prisma?.$disconnect();
  await db.end().catch(() => {});
  if (created) await admin.query(`DROP DATABASE "${database}"`).catch(() => { process.exitCode = 1; });
  await admin.end().catch(() => {});
}
