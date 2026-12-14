\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $$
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
END $$;

CREATE OR REPLACE VIEW octopus_analytics.organization_signup_source_v1
WITH (security_barrier = true) AS
WITH creators AS (
  SELECT o.id AS organization_id,
    CASE WHEN count(m.id) = 1 THEN min(m."userId") END AS creator_id
  FROM public.organizations o
  LEFT JOIN public.organization_members m
    ON m."organizationId" = o.id AND m.role = 'owner'
    AND m."createdAt" = o."createdAt"
    AND (o."creationSource" IS NULL OR o."creationSource" IN ('auto_default', 'user_created'))
  GROUP BY o.id
)
SELECT 'octopus:org:' || c.organization_id AS organization_id,
  s.source, s.medium, s.campaign, s.referrer, s."entryPath" AS entry_path
FROM creators c LEFT JOIN public.signup_sources s ON s."userId" = c.creator_id;

REVOKE ALL ON octopus_analytics.organization_signup_source_v1 FROM PUBLIC;
GRANT SELECT ON octopus_analytics.organization_signup_source_v1 TO octopus_analytics_reader;
COMMIT;
