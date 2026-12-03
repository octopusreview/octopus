BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE "reminder_assignments" (
  "organizationId" TEXT NOT NULL,
  "arm" TEXT NOT NULL,
  "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reminder_assignments_pkey" PRIMARY KEY ("organizationId"),
  CONSTRAINT "reminder_assignments_arm_check" CHECK ("arm" IN ('reminded', 'holdout')),
  CONSTRAINT "reminder_assignments_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "reminder_sends" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT,
  "reminder" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "triggeredAt" TIMESTAMP(3) NOT NULL,
  "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "unsubscribedAt" TIMESTAMP(3),
  CONSTRAINT "reminder_sends_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "reminder_sends_reminder_check"
    CHECK ("reminder" IN ('connect_repository', 'first_review')),
  CONSTRAINT "reminder_sends_status_check" CHECK ("status" IN (
    'claimed', 'sent', 'failed', 'held_out', 'skipped_opted_out',
    'skipped_template_unavailable', 'expired'
  )),
  CONSTRAINT "reminder_sends_userId_status_check"
    CHECK (("userId" IS NULL) = ("status" = 'held_out')),
  CONSTRAINT "reminder_sends_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "reminder_sends_organizationId_reminder_userId_key"
  ON "reminder_sends" ("organizationId", "reminder", "userId");
CREATE UNIQUE INDEX "reminder_sends_userId_reminder_key"
  ON "reminder_sends" ("userId", "reminder");
CREATE UNIQUE INDEX "reminder_sends_organizationId_reminder_null_user_key"
  ON "reminder_sends" ("organizationId", "reminder") WHERE "userId" IS NULL;
COMMIT;
