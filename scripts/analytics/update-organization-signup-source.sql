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
  IF NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='signup_sources' AND c.relkind IN ('r','p')) THEN
    RAISE EXCEPTION 'Source table public.signup_sources missing; apply migration 20261214120000_signup_sources first';
  END IF;
  IF EXISTS (SELECT FROM unnest(ARRAY['userId','source','medium','campaign','referrer','entryPath','captureRoute','capturedAt']) AS required(name)
    WHERE NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=to_regclass('public.signup_sources')
      AND a.attname=required.name AND a.attnum>0 AND NOT a.attisdropped)) THEN
    RAISE EXCEPTION 'Source columns missing from public.signup_sources; apply migration 20261214120000_signup_sources first';
  END IF;
  IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='octopus_analytics' AND c.relname='organization_signup_source_v1' AND c.relkind <> 'v') THEN
    RAISE EXCEPTION 'Analytics organization_signup_source_v1 already exists and is not a view';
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
  CASE WHEN u.id IS NULL THEN 'no_creator'
       WHEN s."userId" IS NULL THEN 'not_recorded'
       WHEN s.source IS NOT NULL OR s.medium IS NOT NULL OR s.campaign IS NOT NULL OR s.referrer IS NOT NULL THEN 'recorded'
       ELSE 'none_seen' END AS source_status,
  s.source AS utm_source, s.medium AS utm_medium, s.campaign AS utm_campaign,
  s.referrer AS referrer_host, s."entryPath" AS entry_path,
  s."captureRoute" AS capture_route, s."capturedAt" AS captured_at
FROM creators c LEFT JOIN public.users u ON u.id = c.creator_id
LEFT JOIN public.signup_sources s ON s."userId" = u.id;

REVOKE ALL ON octopus_analytics.organization_signup_source_v1 FROM PUBLIC;
GRANT SELECT ON octopus_analytics.organization_signup_source_v1 TO octopus_analytics_reader;
COMMIT;
