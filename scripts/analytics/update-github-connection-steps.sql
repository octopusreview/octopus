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
  IF NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'audit_logs' AND c.relkind IN ('r','p')
  ) THEN
    RAISE EXCEPTION 'Source table public.audit_logs missing; check the application schema before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.audit_logs') AND a.attname = 'id'
      AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Source column public.audit_logs."id" missing; check the application schema before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.audit_logs') AND a.attname = 'organizationId'
      AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Source column public.audit_logs."organizationId" missing; check the application schema before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.audit_logs') AND a.attname = 'action'
      AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Source column public.audit_logs."action" missing; check the application schema before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.audit_logs') AND a.attname = 'metadata'
      AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Source column public.audit_logs."metadata" missing; check the application schema before this update';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.audit_logs') AND a.attname = 'createdAt'
      AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Source column public.audit_logs."createdAt" missing; check the application schema before this update';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'octopus_analytics' AND c.relname = 'github_connection_steps_v1' AND c.relkind <> 'v'
  ) THEN
    RAISE EXCEPTION 'Analytics github_connection_steps_v1 already exists and is not a view; no changes applied';
  END IF;
END $$;

CREATE OR REPLACE VIEW octopus_analytics.github_connection_steps_v1
WITH (security_barrier = true) AS
WITH parsed AS (
  SELECT a.id, a."organizationId", a.action, a."createdAt",
    -- json can contain values jsonb rejects; keep every conversion inside CASE.
    CASE WHEN a.metadata::text IS JSON OBJECT AND pg_input_is_valid(a.metadata::text, 'jsonb')
      THEN a.metadata::text::jsonb ELSE '{}'::jsonb END AS m
  FROM public.audit_logs a
  JOIN public.organizations o ON o.id = a."organizationId"
  WHERE a.action IN ('integration.install_started','integration.install_failed','integration.connected')
)
SELECT 'octopus:audit:' || id AS audit_entry_id,
  'octopus:org:' || "organizationId" AS organization_id,
  CASE WHEN action = 'integration.install_started' THEN 'started'
    WHEN action = 'integration.connected' THEN 'connected'
    WHEN m->>'reason' = 'installation_pending_approval' THEN 'pending_approval'
    ELSE 'failed' END AS step,
  CASE WHEN action <> 'integration.install_failed' THEN 'none'
    WHEN m->>'reason' IN (
      'installation_pending_approval','github_authorization_denied','installation_already_bound','not_a_member',
      'invalid_state_malformed','invalid_state_bad_signature','invalid_state_expired',
      'state_user_mismatch','state_browser_mismatch','replay_detected','state_store_unavailable',
      'github_verification_not_configured','github_authorization_failed','installation_not_accessible',
      'invalid_installation_id','no_org_selected') THEN m->>'reason'
    WHEN m->>'reason' IS NULL THEN 'not_recorded'
    ELSE 'other' END AS reason,
  CASE WHEN action <> 'integration.install_failed' OR m->>'githubError' IS NULL THEN 'none'
    WHEN m->>'githubError' = 'access_denied' THEN 'access_denied'
    ELSE 'other' END AS github_error,
  CASE WHEN action <> 'integration.install_started' THEN 'not_applicable'
    WHEN m->>'returnTo' = '/dashboard' THEN 'dashboard'
    WHEN m->>'returnTo' = '/repositories' THEN 'repositories'
    WHEN m->>'returnTo' = '/settings/integrations' THEN 'settings_integrations'
    WHEN m->>'returnTo' IS NULL THEN 'not_recorded'
    ELSE 'other' END AS start_page,
  "createdAt" AS recorded_at
FROM parsed WHERE m->>'provider' = 'github';

REVOKE ALL ON octopus_analytics.github_connection_steps_v1 FROM PUBLIC;
GRANT SELECT ON octopus_analytics.github_connection_steps_v1 TO octopus_analytics_reader;
COMMIT;
