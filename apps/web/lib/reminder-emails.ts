import "server-only";
import { randomInt, randomUUID } from "node:crypto";
import { prisma } from "@octopus/db";
import { renderEmailTemplate, type EmailSkipReason } from "./email-renderer";
import { sendEmail } from "./email";
import { resolveReminderEmailConfig } from "./reminder-email-config";
import { getReminderOwnerRecipients } from "./reminder-email-recipients";
import { signMarketingUnsubscribeToken } from "./marketing-unsubscribe-token";

export type ReminderKind = "connect_repository" | "first_review";
export type ReminderArm = "reminded" | "holdout";
export type ReminderSendStatus = "claimed" | "sent" | "failed" | "held_out" | "skipped_opted_out"
  | "skipped_template_unavailable" | "expired" | "cancelled";
const HOUR = 60 * 60 * 1000;
const TEMPLATES: Record<ReminderKind, string> = {
  connect_repository: "connect-repo-reminder",
  first_review: "first-review-nudge",
};

export async function ensureReminderAssignment(organizationId: string, now: Date): Promise<ReminderArm> {
  const existing = await prisma.reminderAssignment.findUnique({ where: { organizationId }, select: { arm: true } });
  if (existing) return existing.arm as ReminderArm;
  const arm: ReminderArm = randomInt(2) === 0 ? "reminded" : "holdout";
  await prisma.$executeRaw`
    INSERT INTO reminder_assignments ("organizationId", arm, "assignedAt")
    VALUES (${organizationId}, ${arm}, ${now.toISOString()}::timestamp) ON CONFLICT DO NOTHING`;
  const row = await prisma.reminderAssignment.findUniqueOrThrow({ where: { organizationId }, select: { arm: true } });
  return row.arm as ReminderArm;
}

export async function claimReminder(input: {
  organizationId: string; userId: string; reminder: ReminderKind; triggeredAt: Date; claimedAt: Date;
}): Promise<{ id: string } | null> {
  const id = randomUUID();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO reminder_sends (id, "organizationId", "userId", reminder, status, "triggeredAt", "claimedAt")
    VALUES (${id}, ${input.organizationId}, ${input.userId}, ${input.reminder}, 'claimed', ${input.triggeredAt.toISOString()}::timestamp, ${input.claimedAt.toISOString()}::timestamp)
    ON CONFLICT DO NOTHING RETURNING id`;
  return rows[0] ?? null;
}

async function dueTrigger(organizationId: string, reminder: ReminderKind, startAt: Date, now: Date): Promise<Date | null> {
  const org = await prisma.organization.findFirst({
    where: { id: organizationId, type: 1, bannedAt: null, deletedAt: null, createdAt: { gte: startAt } },
    select: { createdAt: true },
  });
  if (!org) return null;
  // Any retained row counts, including dismissed, inactive and CLI repositories.
  const repo = await prisma.repository.findFirst({
    where: { organizationId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { createdAt: true },
  });
  if (reminder === "connect_repository" && repo) return null;
  if (reminder === "first_review") {
    if (!repo || await prisma.pullRequest.findFirst({
      where: { repository: { organizationId } }, select: { id: true },
    })) return null;
  }
  const trigger = new Date((repo?.createdAt ?? org.createdAt).getTime() + 48 * HOUR);
  return now >= trigger ? trigger : null;
}

function appUrl(): string {
  const configured = process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!configured) throw new Error("Reminder app URL is unavailable");
  const url = new URL(configured);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Reminder app URL must use HTTPS");
  return url.origin;
}

async function finish(id: string, status: Exclude<ReminderSendStatus, "claimed" | "sent" | "held_out">) {
  await prisma.reminderSend.update({ where: { id }, data: { status } });
}

async function processRecipient(
  organizationId: string, reminder: ReminderKind, userId: string,
  recipients: Awaited<ReturnType<typeof getReminderOwnerRecipients>>,
  now: () => Date, signal?: AbortSignal,
) {
  const config = resolveReminderEmailConfig();
  if (!config || signal?.aborted) return;
  const triggeredAt = await dueTrigger(organizationId, reminder, config.startAt, now());
  if (!triggeredAt) return;
  const recipient = recipients.find(r => r.userId === userId);
  if (!recipient) return;
  const claim = await claimReminder({ organizationId, userId, reminder, triggeredAt, claimedAt: now() });
  if (!claim) return;
  // Every claim is permanent. Neither failures nor abandoned claims are retried.
  if (now().getTime() > triggeredAt.getTime() + 72 * HOUR) return finish(claim.id, "expired");
  if (!recipient.marketingEmailsEnabled) return finish(claim.id, "skipped_opted_out");
  let rendered: Awaited<ReturnType<typeof renderEmailTemplate>>;
  let unsubscribeUrl: string;
  try {
    const base = appUrl();
    const token = signMarketingUnsubscribeToken(userId, claim.id);
    unsubscribeUrl = `${base}/api/marketing/unsubscribe?token=${encodeURIComponent(token)}`;
    const skipped: { reason: EmailSkipReason } = { reason: "template_unavailable" };
    rendered = await renderEmailTemplate(TEMPLATES[reminder], {
      firstName: recipient.name.trim().split(/\s+/)[0] || "there",
      appUrl: base, unsubscribeUrl,
    }, { userId, onSkipped: reason => { skipped.reason = reason; } });
    if (!rendered) return finish(claim.id, skipped.reason === "opted_out" ? "skipped_opted_out" : "skipped_template_unavailable");
  } catch {
    return finish(claim.id, "failed");
  }

  const currentConfig = resolveReminderEmailConfig();
  if (!currentConfig || signal?.aborted) return finish(claim.id, "cancelled");
  const currentTrigger = await dueTrigger(organizationId, reminder, currentConfig.startAt, now());
  if (!currentTrigger) return finish(claim.id, "cancelled");
  if (now().getTime() > Math.min(triggeredAt.getTime(), currentTrigger.getTime()) + 72 * HOUR) return finish(claim.id, "expired");
  const current = (await getReminderOwnerRecipients(organizationId)).find(r => r.userId === userId);
  if (!current) return finish(claim.id, "cancelled");
  if (!current.marketingEmailsEnabled) return finish(claim.id, "skipped_opted_out");
  // Recheck after the last asynchronous read, directly before dispatch.
  if (!resolveReminderEmailConfig() || signal?.aborted) return finish(claim.id, "cancelled");
  try {
    await sendEmail({
      to: current.email, subject: rendered.subject, html: rendered.html,
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
  } catch {
    return finish(claim.id, "failed");
  }
  // A persistence failure after SMTP leaves the claim; never retry the email.
  await prisma.reminderSend.update({ where: { id: claim.id }, data: { status: "sent", sentAt: now() } });
}

export async function runReminderEmails(options: { now?: () => Date; signal?: AbortSignal } = {}): Promise<void> {
  if (!resolveReminderEmailConfig() || options.signal?.aborted) return;
  const now = options.now ?? (() => new Date());
  let cursor: string | undefined;
  try {
    for (;;) {
      const config = resolveReminderEmailConfig();
      if (!config || options.signal?.aborted) return;
      const organizations = await prisma.organization.findMany({
        where: { type: 1, bannedAt: null, deletedAt: null, createdAt: { gte: config.startAt }, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: "asc" }, take: 100, select: { id: true },
      });
      if (!organizations.length) return;
      for (const org of organizations) {
        const active = resolveReminderEmailConfig();
        if (!active || options.signal?.aborted) return;
        // Recheck eligibility before assigning an organization found in a prior batch read.
        if (!await prisma.organization.findFirst({
          where: { id: org.id, type: 1, bannedAt: null, deletedAt: null, createdAt: { gte: active.startAt } }, select: { id: true },
        })) continue;
        const arm = await ensureReminderAssignment(org.id, now());
        const handled = new Set((await prisma.reminderSend.findMany({
          where: { organizationId: org.id }, select: { reminder: true }, distinct: ["reminder"],
        })).map(row => row.reminder));
        for (const reminder of Object.keys(TEMPLATES) as ReminderKind[]) {
          const current = resolveReminderEmailConfig();
          if (!current || options.signal?.aborted) return;
          if (handled.has(reminder)) continue;
          const triggeredAt = await dueTrigger(org.id, reminder, current.startAt, now());
          if (!triggeredAt) continue;
          if (arm === "holdout") {
            await prisma.$executeRaw`
              INSERT INTO reminder_sends (id, "organizationId", "userId", reminder, status, "triggeredAt", "claimedAt")
              VALUES (${randomUUID()}, ${org.id}, NULL, ${reminder}, 'held_out', ${triggeredAt.toISOString()}::timestamp, ${now().toISOString()}::timestamp)
              ON CONFLICT DO NOTHING`;
          } else {
            const recipients = await getReminderOwnerRecipients(org.id);
            for (const recipient of recipients) {
              await processRecipient(org.id, reminder, recipient.userId, recipients, now, options.signal);
            }
          }
        }
      }
      cursor = organizations.at(-1)!.id;
    }
  } catch {
    // Database and transport exceptions may contain identity or connection details.
    throw new Error("Reminder email sweep failed");
  }
}
