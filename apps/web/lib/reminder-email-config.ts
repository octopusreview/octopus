import "server-only";
import type { PgBoss } from "pg-boss";
import { isSelfHosted } from "./self-hosted";

export const REMINDER_EMAIL_QUEUE = "reminder-emails";

export function resolveReminderEmailConfig(
  env: NodeJS.ProcessEnv = process.env,
): { startAt: Date } | null {
  if (isSelfHosted() || env.REMINDER_EMAILS_ENABLED !== "true") return null;
  const value = env.REMINDER_EMAILS_START_AT;
  // Require an explicit timezone and a real calendar date, not Date.parse's rollover.
  const match = value?.match(/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/);
  if (!match) return null;
  const date = new Date(value!);
  const calendar = new Date(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== match[1]) return null;
  return { startAt: date };
}

export async function reconcileReminderEmailSchedule(
  boss: Pick<PgBoss, "schedule" | "unschedule">,
): Promise<void> {
  if (resolveReminderEmailConfig()) {
    await boss.schedule(REMINDER_EMAIL_QUEUE, "0 * * * *", {}, { tz: "UTC" });
  } else {
    await boss.unschedule(REMINDER_EMAIL_QUEUE);
    if (!isSelfHosted() && process.env.REMINDER_EMAILS_ENABLED === "true") {
      console.warn("[reminder-emails] Disabled: a valid ISO start time is required");
    }
  }
}
