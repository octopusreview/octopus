import "server-only";
import { PgBoss } from "pg-boss";
import type { SendOptions } from "pg-boss";
import { prisma } from "@octopus/db";
import { installQueueShutdown } from "./queue-shutdown";
import { retireQueueDrainWorker, startQueueDrainWorker } from "./queue-drain-worker";

export interface QueueConfig {
  reviewTimeoutSeconds: number;
  reviewConcurrency: number;
  // Large reviews (>300 files / >30k diff) hand off to internal-cli, which
  // clones the repo and runs claude-cli — that's slower than an in-process
  // review, so it gets a longer timeout.
  largeReviewTimeoutSeconds: number;
}

export const QUEUE_CONFIG_DEFAULTS: QueueConfig = {
  reviewTimeoutSeconds: 900,
  reviewConcurrency: 2,
  largeReviewTimeoutSeconds: 1800,
};

// Buffer added on top of reviewTimeoutSeconds to decide when an in-flight
// review is "stuck" and can be claimed by another worker. Must exceed the
// pg-boss job timeout so we don't race with a still-running worker that
// pg-boss is about to kill.
export const STALE_RECLAIM_BUFFER_SECONDS = 300;

export function computeStaleReclaimMs(reviewTimeoutSeconds: number): number {
  return (reviewTimeoutSeconds + STALE_RECLAIM_BUFFER_SECONDS) * 1000;
}

const globalForQueue = globalThis as unknown as { pgBoss?: PgBoss };

function getBoss(): PgBoss {
  if (globalForQueue.pgBoss) return globalForQueue.pgBoss;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for pg-boss");
  }

  // No handler here is transactional, so the pool only serves polls and completions;
  // the default of 10 was held open by every worker. Budget: packages/db/src/index.ts.
  const instance = new PgBoss({ connectionString: databaseUrl, max: 4 });
  installQueueShutdown(instance, undefined, retireQueueDrainWorker);
  globalForQueue.pgBoss = instance;
  return instance;
}

export async function loadQueueConfig(): Promise<QueueConfig> {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { id: "singleton" } });
    const stored = (row?.queueConfig as Partial<QueueConfig>) ?? {};
    return { ...QUEUE_CONFIG_DEFAULTS, ...stored };
  } catch {
    return QUEUE_CONFIG_DEFAULTS;
  }
}

let started = false;

export async function startQueue(): Promise<PgBoss> {
  if (started) return getBoss();

  const boss = getBoss();
  await boss.start();
  started = true;

  const config = await loadQueueConfig();
  console.log(`[queue] Config: timeout=${config.reviewTimeoutSeconds}s, concurrency=${config.reviewConcurrency}`);

  await boss.createQueue("discover-models", { retryLimit: 0, expireInSeconds: 180 });

  // Create queues with retry/expiry config
  await boss.createQueue("welcome-email", {
    retryLimit: 3,
    expireInSeconds: 300, // 5 min timeout per attempt
  }).catch(() => {}); // ignore if already exists

  await boss.createQueue("process-review", {
    retryLimit: 2,
    expireInSeconds: config.reviewTimeoutSeconds,
  }).catch(() => {});

  // Large PRs (>30k diff or >300 files) are handed to the internal-cli worker
  // which clones the repo and runs claude-cli over the full git diff.
  await boss.createQueue("process-large-review", {
    retryLimit: 1,
    expireInSeconds: config.largeReviewTimeoutSeconds,
  }).catch(() => {});

  // internal-cli enqueues this back to the engine when it's done; the engine
  // worker then parses findings and posts the PR comment + inline review.
  await boss.createQueue("post-large-review-result", {
    retryLimit: 2,
    expireInSeconds: 300,
  }).catch(() => {});

  // Reaper for reviews orphaned mid-flight (engine restart on deploy, crash,
  // OOM, or a hang past the timeout). Scheduled every 5 min in instrumentation.ts.
  await boss.createQueue("reap-stuck-reviews", {
    retryLimit: 1,
    expireInSeconds: 300,
  }).catch(() => {});

  // Hourly repository discovery sweep (scheduled in instrumentation.ts).
  // Cursor-driven via Organization.reposSyncedAt, so no retry: the next tick
  // resumes where this one stopped.
  await boss.createQueue("discover-repositories", {
    retryLimit: 0,
    expireInSeconds: 1800,
  }).catch(() => {});

  await boss.createQueue("index-repository", {
    retryLimit: 2,
    retryDelay: 60,
    expireInSeconds: 1800,
  }).catch(() => {});

  // Community-tier (no API key) async review pipeline.
  // Indexing can take minutes for first-touch repos, so the action enqueues
  // and polls; the worker indexes + reviews and writes the result back to
  // the CommunityReviewJob row. Retry once on transient failure.
  await boss.createQueue("community-review", {
    retryLimit: 2,
    retryDelay: 30,
    expireInSeconds: 1800, // 30 min hard cap per attempt
  }).catch(() => {});

  await boss.createQueue("cleanup-forgejo-connector", {
    retryLimit: 1,
    expireInSeconds: 60,
  });

  // Daily audit-log retention (scheduled in instrumentation.ts, worked in
  // queue-workers.ts). pg-boss v12 requires the queue to exist before
  // schedule()/work() — without this the cron silently no-ops.
  await boss.createQueue("enforce-audit-retention", {
    retryLimit: 1,
    expireInSeconds: 600, // 10 min — a deleteMany shouldn't take long
  }).catch(() => {});

  // Daily ActivityEvent (live-telemetry) retention (scheduled in
  // instrumentation.ts, worked in queue-workers.ts). Same v12 requirement —
  // the queue must exist before schedule()/work() or the cron silently no-ops.
  await boss.createQueue("enforce-activity-retention", {
    retryLimit: 1,
    expireInSeconds: 600, // 10 min — a deleteMany shouldn't take long
  }).catch(() => {});

  // Daily verified-webhook delivery retention. The ledger is rollout telemetry,
  // not a permanent audit log, so its default window is intentionally shorter.
  await boss.createQueue("enforce-webhook-delivery-retention", {
    retryLimit: 1,
    expireInSeconds: 600,
  }).catch(() => {});

  // Daily self-hosted release-cache refresh (scheduled in instrumentation.ts,
  // worked in queue-workers.ts). Same pg-boss v12 requirement — the queue must
  // exist before schedule()/work() or the cron silently no-ops.
  await boss.createQueue("refresh-release-cache", {
    retryLimit: 1,
    expireInSeconds: 300, // 5 min — a single GitHub fetch + upsert
  }).catch(() => {});

  // Daily subscription renewals (scheduled in instrumentation.ts, worked in
  // queue-workers.ts). Same pg-boss v12 requirement — the queue must exist
  // before schedule()/work(); a missing queue crashed review-engine startup
  // in the 1.0.43 deploy. No auto-retry: renewDueSubscriptions is idempotent
  // and the next daily run re-sweeps anything unfinished.
  await boss.createQueue("subscription-renewals", {
    retryLimit: 1,
    expireInSeconds: 1800, // 30 min — one off-session charge per due org
  }).catch(() => {});

  // Hosted auto-reload reconciliation (scheduled every minute in
  // instrumentation.ts). The worker reclaims expired durable attempt leases;
  // retrying the job itself once covers a transient sweep-level DB failure.
  await boss.createQueue("reconcile-auto-reloads", {
    retryLimit: 1,
    retryDelay: 30,
    expireInSeconds: 300,
  }).catch(() => {});

  // Conversion delivery has its own durable leases and backoff. The next cron
  // recovers sweep-level failures without involving billing or review jobs.
  await boss.createQueue("marketing-contexts", { retryLimit: 0, expireInSeconds: 300 });
  await boss.createQueue("reminder-emails", { retryLimit: 0, expireInSeconds: 1800 });
  await boss.createQueue("marketing-conversions", {
    retryLimit: 0,
    expireInSeconds: 300,
  });
  // One declaration a day; a failed run is never repeated, the next day's run replaces it.
  await boss.createQueue("marketing-reconciliation", { retryLimit: 0, expireInSeconds: 300 });

  // Admin-triggered Ollama model downloads (self-hosted). Long expiry — a
  // large model is many GB. No auto-retry: runOllamaPull records failures in
  // the OllamaModelPull row itself and re-pulls are admin-driven from the UI.
  await boss.createQueue("pull-ollama-model", {
    retryLimit: 0,
    expireInSeconds: 7200, // 2 h hard cap per attempt
  }).catch(() => {});

  // Only review-engine containers should register workers. Web containers
  // still need pg-boss started so they can enqueue jobs, but must not consume.
  // The flag must be set explicitly: a missing value is a misconfiguration,
  // not a silent default, so throw rather than pick a side for the operator.
  const flag = process.env.ENABLE_REVIEW_WORKERS;
  if (flag !== "true" && flag !== "false") {
    throw new Error(
      "ENABLE_REVIEW_WORKERS must be set to \"true\" (review-engine replicas) or \"false\" (web replicas). See .env.example.",
    );
  }
  if (flag === "true") {
    const { registerWorkers } = await import("./queue-workers");
    // Workers are registered only while no rollout drain is in progress, and again after one ends.
    await startQueueDrainWorker(boss, async queues => { await registerWorkers(boss, config, queues); });
  } else {
    console.log("[queue] ENABLE_REVIEW_WORKERS=false — enqueue-only mode, skipping worker registration");
    await startQueueDrainWorker(boss);
  }

  console.log("[queue] pg-boss started");

  return boss;
}

export async function enqueue<T extends object>(
  name: string,
  data: T,
  options?: SendOptions,
): Promise<string | null> {
  if (!started) {
    await startQueue();
  }
  return getBoss().send(name, data, options);
}

export async function enqueueAfter<T extends object>(
  name: string,
  data: T,
  seconds: number,
  options?: SendOptions | null,
): Promise<string | null> {
  if (!started) {
    await startQueue();
  }
  return getBoss().sendAfter(name, data, options ?? null, seconds);
}
