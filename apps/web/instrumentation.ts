import * as Sentry from "@sentry/nextjs";

export async function register() {
  // Sentry init per runtime (DSN read at runtime; no-op when unset — self-host safe).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }

  // Only start queue workers on the server (not during build or edge runtime)
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Fail before queue startup if retention is misconfigured; otherwise the
    // daily cleanup could remain broken while delivery telemetry keeps growing.
    const { resolveWebhookDeliveryRetentionDays } = await import(
      "./lib/webhook-tenant"
    );
    resolveWebhookDeliveryRetentionDays();

    // Fail before queue startup when the GitHub App lacks the OAuth client
    // credentials the install verification needs (cloud throws, self-host logs).
    const { getGithubAppConfig, assertGithubAppVerificationConfig } = await import(
      "./lib/github-app-config"
    );
    const { isSelfHosted } = await import("./lib/self-hosted");
    assertGithubAppVerificationConfig({
      selfHosted: isSelfHosted(),
      appConfig: await getGithubAppConfig(),
    });

    const { reconcileStaleRepoStates } = await import("./lib/boot-reconciler");
    await reconcileStaleRepoStates();

    // Self-hosted only: seed a default admin if the user table is empty.
    // The seeded account is forced to change its password on first sign-in.
    // No-op on the hosted SaaS (flag unset).
    if (process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED === "true") {
      const { bootstrapDefaultAdmin } = await import("./lib/bootstrap-admin");
      await bootstrapDefaultAdmin();
    }

    const { startQueue } = await import("./lib/queue");
    const boss = await startQueue();
    const { reconcileReminderEmailSchedule } = await import("./lib/reminder-email-config");
    await reconcileReminderEmailSchedule(boss);

    // Recover orphaned community-review jobs (server restart, worker death, etc.)
    // Must run after startQueue so enqueue() works.
    const { recoverCommunityReviewJobs, cleanupExpiredCommunityReviewJobs } = await import(
      "./lib/community-review-recovery"
    );
    if (process.env.ENABLE_REVIEW_WORKERS === "true") {
      await recoverCommunityReviewJobs();
      await cleanupExpiredCommunityReviewJobs();

      // Periodic TTL cleanup (every hour)
      const cleanupTimer = setInterval(() => {
        cleanupExpiredCommunityReviewJobs().catch((err) =>
          console.error("[community-review/recovery] periodic cleanup failed:", err),
        );
      }, 60 * 60 * 1000);
      cleanupTimer.unref?.();

      // Daily provider-catalog discovery, independent of admin page visits.
      await boss.schedule("discover-models", "0 7 * * *", {}, { tz: "UTC" });
      await boss.schedule("cleanup-forgejo-connector", "* * * * *");

      // Daily audit-log retention enforcement (03:00 UTC). pg-boss dedups the
      // schedule across instances; the worker in queue-workers.ts runs the
      // deletion. Self-hosters tune the window via AUDIT_LOG_RETENTION_DAYS.
      await boss.schedule("enforce-audit-retention", "0 3 * * *");

      // Daily ActivityEvent (live-telemetry) retention (04:00 UTC — offset from
      // the audit job to avoid simultaneous deleteMany load). Window tunable via
      // ACTIVITY_RETENTION_DAYS (default 30).
      await boss.schedule("enforce-activity-retention", "0 4 * * *");

      // Verified webhook-delivery telemetry retention (04:30 UTC). The default
      // 30-day window is configurable via WEBHOOK_DELIVERY_RETENTION_DAYS.
      await boss.schedule("enforce-webhook-delivery-retention", "30 4 * * *");

      // Reap reviews orphaned mid-flight (engine restart on deploy, crash, OOM,
      // or a hang past the timeout) every 5 min: mark them failed with a real
      // message and auto-retry recent ones. pg-boss dedups the cron across
      // instances; the worker in queue-workers.ts does the work.
      await boss.schedule("reap-stuck-reviews", "*/5 * * * *");

      // Automatic repository discovery sweep. Default :17 past every hour
      // (offset from the other crons); REPO_DISCOVERY_CRON overrides, "off"
      // disables it (and clears a previously stored schedule). Runs on cloud
      // and self-hosted alike; the worker in queue-workers.ts does the work.
      const discoveryCron = process.env.REPO_DISCOVERY_CRON?.trim() || "17 * * * *";
      if (discoveryCron.toLowerCase() === "off") {
        await boss.unschedule("discover-repositories");
      } else {
        try {
          await boss.schedule("discover-repositories", discoveryCron);
        } catch (err) {
          // pg-boss parses the expression eagerly; name the knob so a typo is
          // obvious instead of an anonymous boot crash.
          throw new Error(
            `Invalid REPO_DISCOVERY_CRON "${discoveryCron}": ${err instanceof Error ? err.message : String(err)}. Use a 5-field cron expression or "off".`,
          );
        }
      }

      // Daily release-cache refresh (05:00 UTC — offset from the retention jobs).
      // Gated to self-hosted: the release-check/update panel only surfaces there
      // (same server-side flag the admin bootstrap above uses). pg-boss dedups
      // the cron across instances; the worker in queue-workers.ts does the fetch.
      if (process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED === "true") {
        await boss.schedule("refresh-release-cache", "0 5 * * *");
      }

      // Disabled by default. Existing schedules are removed on opt-out;
      // the worker rechecks the flag before reading any product facts.
      if (!isSelfHosted() && process.env.UNIFIED_ADS_ENABLED === "true") {
        await boss.schedule("marketing-conversions", "* * * * *");
      } else {
        await boss.unschedule("marketing-conversions");
      }

      if (!isSelfHosted() && process.env.UNIFIED_ADS_ENABLED === "true" && process.env.UNIFIED_ADS_TRACKING_ENABLED === "true") {
        await boss.schedule("marketing-contexts", "* * * * *");
      } else {
        await boss.unschedule("marketing-contexts");
      }

      // Off unless UNIFIED_ADS_RECONCILIATION_ENABLED is also true; an existing schedule is removed on opt-out.
      const { scheduleCashReconciliation } = await import("./lib/marketing-cash-reconcile");
      await scheduleCashReconciliation(boss);

      // Daily subscription renewals (06:00 UTC — offset from the jobs above).
      // Cloud-only: self-hosted installs have no billing path. Charges due
      // orgs' saved cards and grants the period's credits; failures retry
      // daily inside a grace window (see lib/subscription.ts).
      if (process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED !== "true") {
        await boss.schedule("subscription-renewals", "0 6 * * *");

        // Reclaim durable auto-reload attempts without waiting for another
        // deduction or page visit. pg-boss deduplicates this schedule across
        // review-engine replicas; self-hosted installs have no billing path.
        await boss.schedule("reconcile-auto-reloads", "* * * * *");
      }
    }
  }
}

// Capture errors thrown in nested React Server Components (Next 15+/16).
export const onRequestError = Sentry.captureRequestError;
