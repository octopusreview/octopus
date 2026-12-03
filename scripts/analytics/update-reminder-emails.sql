\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $$
DECLARE source text; column_name text;
BEGIN
  IF to_regnamespace('octopus_analytics') IS NULL THEN
    RAISE EXCEPTION 'Analytics schema missing; install access.sql before this update';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'octopus_analytics_reader') THEN
    RAISE EXCEPTION 'Analytics reader role missing; install access.sql before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'octopus_analytics' AND c.relname = 'organizations_v1' AND c.relkind = 'v'
  ) THEN
    RAISE EXCEPTION 'Analytics organizations_v1 view missing; install access.sql before this update';
  END IF;
  FOREACH source IN ARRAY ARRAY['reminder_assignments', 'reminder_sends'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = source AND c.relkind IN ('r','p')
    ) THEN
      RAISE EXCEPTION 'Source table public.% missing; apply the reminder emails migration before this update', source;
    END IF;
    FOREACH column_name IN ARRAY CASE WHEN source = 'reminder_assignments'
      THEN ARRAY['organizationId','arm','assignedAt']
      ELSE ARRAY['organizationId','reminder','status','triggeredAt','sentAt','unsubscribedAt'] END LOOP
      IF NOT EXISTS (
        SELECT FROM pg_attribute a
        WHERE a.attrelid = to_regclass('public.' || source) AND a.attname = column_name
          AND a.attnum > 0 AND NOT a.attisdropped
      ) THEN
        RAISE EXCEPTION 'Source column public.%."%" missing; apply the reminder emails migration before this update', source, column_name;
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'octopus_analytics' AND c.relname = 'reminder_emails_v1' AND c.relkind <> 'v'
  ) THEN
    RAISE EXCEPTION 'Analytics reminder_emails_v1 already exists and is not a view; no changes applied';
  END IF;
END $$;

CREATE OR REPLACE VIEW octopus_analytics.reminder_emails_v1
WITH (security_barrier = true) AS
WITH sends AS (
  SELECT "organizationId", reminder,
    CASE WHEN bool_or(status = 'sent') THEN 'sent'
      WHEN count(DISTINCT status) = 1 THEN min(status)
      ELSE 'mixed' END AS status,
    min("triggeredAt") AS triggered_at, min("sentAt") AS sent_at,
    min("unsubscribedAt") AS unsubscribed_at
  FROM public.reminder_sends GROUP BY "organizationId", reminder
)
SELECT 'octopus:org:' || a."organizationId" AS organization_id,
  a.arm, a."assignedAt" AS assigned_at, r.reminder,
  coalesce(s.status, 'not_triggered') AS status,
  s.triggered_at, s.sent_at, s.unsubscribed_at
FROM public.reminder_assignments a
CROSS JOIN (VALUES ('connect_repository'::text), ('first_review'::text)) r(reminder)
LEFT JOIN sends s ON s."organizationId" = a."organizationId" AND s.reminder = r.reminder;

COMMENT ON COLUMN octopus_analytics.reminder_emails_v1.status IS
  'not_triggered, claimed, sent, failed, held_out, skipped_opted_out, skipped_template_unavailable, expired, cancelled or mixed. Any sent recipient takes precedence; otherwise shared status or mixed.';
REVOKE ALL ON octopus_analytics.reminder_emails_v1 FROM PUBLIC;
GRANT SELECT ON octopus_analytics.reminder_emails_v1 TO octopus_analytics_reader;
COMMIT;
