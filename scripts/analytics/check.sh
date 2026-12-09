#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Default remains the pinned Docker fixture. The local backend creates its own
# socket-only cluster; it never accepts a connection URL or reuses a server.
if [[ "${ANALYTICS_TEST_BACKEND:-docker}" != local && "${ANALYTICS_TEST_BACKEND:-docker}" != docker ]]; then
  echo 'ANALYTICS_TEST_BACKEND must be local or docker' >&2; exit 1
fi
if [[ "${ANALYTICS_TEST_BACKEND:-docker}" == local ]]; then
  fixture_dir=$(mktemp -d /tmp/octp-analytics.XXXXXX)
  cleanup_fixture() {
    pg_ctl -D "$fixture_dir/data" -m immediate -w stop >/dev/null 2>&1 || true
    rm -rf "$fixture_dir"
  }
  trap cleanup_fixture EXIT
  initdb -D "$fixture_dir/data" -U postgres --auth-local=trust --auth-host=reject --no-locale >"$fixture_dir/init.log" 2>&1
  pg_ctl -D "$fixture_dir/data" -l "$fixture_dir/server.log" \
    -o "-c listen_addresses='' -c unix_socket_directories='$fixture_dir'" -w start >/dev/null 2>&1
  psql_fixture() {
    env -i PATH="$PATH" LC_ALL=C psql -X -h "$fixture_dir" -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
  }
  psql_fixture <<'SQL'
DO $$
DECLARE local_major int := current_setting('server_version_num')::int / 10000;
BEGIN
  IF local_major < 17 THEN RAISE EXCEPTION 'PostgreSQL 17 or newer required'; END IF;
  IF local_major <> 17 THEN
    RAISE WARNING 'Local PostgreSQL major version % differs from pinned PostgreSQL 17; this run does not validate the pinned Docker version', local_major;
  END IF;
END $$;
SQL
else
  image=postgres@sha256:7958605b474b3d264a969cb3a123d6aa00ad1e1fe9da8a69984dabb704d93317
  container=$(docker run --pull never --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
  trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
  for _ in {1..30}; do
    if docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then break; fi
    sleep 1
  done
  psql_fixture() { docker exec -i "$container" psql -X -U postgres -v ON_ERROR_STOP=1 "$@"; }
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF current_setting('server_version_num')::int / 10000 <> 17 THEN RAISE EXCEPTION 'PostgreSQL 17 required'; END IF;
END $$;
SQL
fi
psql_fixture <<'SQL'
CREATE TABLE organizations (id text PRIMARY KEY,"createdAt" timestamp NOT NULL DEFAULT now(),type int,"bannedAt" timestamp,"deletedAt" timestamp,"anthropicApiKey" text,"creationSource" text,"creatorFirstOrganization" boolean);
CREATE TABLE users (id text PRIMARY KEY,"createdAt" timestamp NOT NULL DEFAULT now(),"signupMethod" text,"arrivalSource" text);
CREATE TABLE organization_members (id text PRIMARY KEY,"organizationId" text NOT NULL,"userId" text NOT NULL,role text NOT NULL,"createdAt" timestamp NOT NULL DEFAULT now(),"deletedAt" timestamp, UNIQUE ("organizationId","userId"));
CREATE INDEX organization_members_userId_idx ON organization_members ("userId");
CREATE TABLE accounts (id text PRIMARY KEY,"userId" text NOT NULL,"providerId" text NOT NULL,"createdAt" timestamp NOT NULL DEFAULT now());
CREATE TABLE repositories (id text PRIMARY KEY,"organizationId" text,provider text,"createdAt" timestamp,"isActive" boolean,"autoReview" boolean,"indexStatus" text,"indexedAt" timestamp,"firstIndexedAt" timestamp);
CREATE TABLE pull_requests (id text PRIMARY KEY,"repositoryId" text,"createdAt" timestamp,"firstReviewCompletedAt" timestamp,status text,"reviewBody" text);
CREATE TABLE "review_attempt_outcomes" (
  "organizationId" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "pullRequestId" TEXT NOT NULL,
  "requestVersion" INTEGER NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('substantive', 'partial', 'incomplete', 'not_required', 'empty', 'not_assessed', 'unknown')),
  "outcome" TEXT CHECK ("outcome" IN ('published', 'partially_published', 'uncertain', 'failed', 'superseded')),
  "tries" INTEGER NOT NULL CHECK ("tries" >= 0),
  "firstTriedAt" TIMESTAMP(3) NOT NULL,
  "finishedAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "resultArchiveId" TEXT,
  CONSTRAINT "review_attempt_outcomes_pkey" PRIMARY KEY ("pullRequestId", "requestVersion"),
  CONSTRAINT "review_attempt_outcomes_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "review_attempt_outcomes_organizationId_publishedAt_idx" ON "review_attempt_outcomes"("organizationId", "publishedAt");
ALTER TABLE "review_attempt_outcomes" ADD COLUMN "generationAttempts" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE marketing_conversions ("organizationId" text,environment text,status text,kind text,payload text);
-- Prisma declares Json/DateTime without native annotations; exercise JSON and
-- JSONB explicitly instead of assuming the deployed audit table's SQL types.
CREATE TABLE audit_logs (
  id text PRIMARY KEY, action text NOT NULL, category text NOT NULL DEFAULT 'system',
  "actorId" text, "actorEmail" text, "targetType" text, "targetId" text,
  "organizationId" text, metadata json NOT NULL DEFAULT '{}', "ipAddress" text,
  "userAgent" text, "createdAt" timestamp(3) NOT NULL DEFAULT now()
);
INSERT INTO organizations (id,"createdAt",type,"bannedAt","deletedAt","anthropicApiKey") VALUES ('one','2026-09-01',1,null,null,'DO-NOT-EXPORT'),('banned','2026-09-01',1,now(),null,'PRIVATE');
INSERT INTO repositories VALUES ('repo','one','github','2026-09-02',true,true,'indexed','2026-09-09','2026-09-09');
INSERT INTO pull_requests VALUES ('pr','repo','2026-09-03','2026-09-04','completed','private source content');
INSERT INTO marketing_conversions VALUES ('one','live','delivered','purchase',json_build_object('schemaVersion',1,'eventId','payment_'||repeat('a',64),'eventType','purchase','currency','USD','amountMinor','1000','occurredAt','2026-09-05T00:00:00Z')::text);
INSERT INTO marketing_conversions SELECT * FROM marketing_conversions;
INSERT INTO marketing_conversions VALUES ('one','test','delivered','purchase','{}'),('one','live','pending','purchase','{}'),('one','live','delivered','purchase','bad json');
INSERT INTO marketing_conversions
SELECT 'one','live','delivered','purchase',payload FROM (VALUES
  ('[]'), ('null'), ('{"invalid":"\u0000"}'), ('{"invalid":1e1000000}'),
  (json_build_object('schemaVersion',1,'eventId','payment_'||repeat('b',64),'eventType','purchase','currency','USD','amountMinor','not money','occurredAt','2026-09-05T00:00:00Z')::text),
  (json_build_object('schemaVersion',1,'eventId','payment_'||repeat('c',64),'eventType','purchase','currency','USD','amountMinor','1000','occurredAt','not a date')::text)
) AS invalid(payload);
SQL
# The application gives an organisation and its owner membership one createdAt by
# inserting both in a single nested create (asserted in the creation-provenance test).
# This probe only checks that this fixture's own defaults agree within a transaction.
psql_fixture <<'SQL'
BEGIN;
INSERT INTO organizations (id) VALUES ('timestamp-probe');
DO $$ BEGIN PERFORM pg_sleep(0.01); END $$;
INSERT INTO organization_members (id,"organizationId","userId",role)
VALUES ('timestamp-probe','timestamp-probe','timestamp-probe','owner');
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM organizations o JOIN organization_members m ON m."organizationId"=o.id
    WHERE o.id='timestamp-probe' AND o."createdAt"=m."createdAt"
  ) THEN RAISE EXCEPTION 'creator birth timestamps differ'; END IF;
END $$;
ROLLBACK;
SQL
# Updates must refuse missing prerequisites without installing anything.
if output=$(psql_fixture < update-repositories-first-index.sql 2>&1); then
  echo 'Update unexpectedly accepted a missing schema' >&2; exit 1
fi
[[ "$output" == *'Analytics schema missing; install access.sql before this update'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; }
psql_fixture -c 'CREATE SCHEMA octopus_analytics'
if output=$(psql_fixture < update-repositories-first-index.sql 2>&1); then
  echo 'Update unexpectedly accepted a missing view' >&2; exit 1
fi
[[ "$output" == *'Analytics repositories_v1 view missing; install access.sql before this update'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; }
psql_fixture -c 'DROP SCHEMA octopus_analytics'
# Column grants must reject installation and roll back its role and schema.
psql_fixture -c 'GRANT SELECT ("anthropicApiKey") ON organizations TO PUBLIC'
if output=$(psql_fixture < access.sql 2>&1); then
  echo 'PUBLIC column grant unexpectedly accepted' >&2; exit 1
fi
[[ "$output" == *'Existing public privileges need operator review; no changes applied'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; }
psql_fixture <<'SQL'
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'octopus_analytics_reader')
    OR to_regnamespace('octopus_analytics') IS NOT NULL THEN RAISE EXCEPTION 'installation not rolled back'; END IF;
  IF NOT EXISTS (
    SELECT FROM pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) a
    WHERE att.attrelid = 'organizations'::regclass AND att.attname = 'anthropicApiKey'
      AND a.grantee = 0 AND a.privilege_type = 'SELECT'
  ) THEN RAISE EXCEPTION 'existing column grant changed'; END IF;
END $$;
REVOKE SELECT ("anthropicApiKey") ON organizations FROM PUBLIC;
SQL
psql_fixture < access.sql
check_reader() {
  psql_fixture <<'SQL'
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.organizations_v1 WHERE provisional_eligible) <> 1 THEN RAISE EXCEPTION 'cohort'; END IF;
  IF (SELECT first_index_at FROM octopus_analytics.repositories_v1 WHERE repository_id='octopus:repo:repo')
    IS DISTINCT FROM timestamp '2026-09-09' THEN RAISE EXCEPTION 'first index projection'; END IF;
  IF (SELECT count(*) FROM octopus_analytics.cash_events_v1) <> 1 THEN RAISE EXCEPTION 'dedup'; END IF;
  IF (SELECT amount_minor FROM octopus_analytics.cash_events_v1) <> 1000 THEN RAISE EXCEPTION 'cash'; END IF;
  IF (SELECT substantive_activation_at FROM octopus_analytics.review_milestones_v1) IS NOT NULL THEN RAISE EXCEPTION 'false activation'; END IF;
  BEGIN PERFORM "anthropicApiKey" FROM public.organizations; RAISE EXCEPTION 'secret readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE public.organizations SET type=2; RAISE EXCEPTION 'source writable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE octopus_analytics.organizations_v1 SET organization_type=2; RAISE EXCEPTION 'view writable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN EXECUTE 'CREATE TABLE public.analytics_escape(id int)'; RAISE EXCEPTION 'schema writable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='octopus_analytics' AND column_name IN ('anthropicApiKey','reviewBody','payload')) THEN RAISE EXCEPTION 'unsafe projection'; END IF;
END $$;
RESET ROLE;
SQL
}
# Fresh installs expose the new column and retain all deny checks.
check_reader
psql_fixture <<'SQL'
CREATE TABLE analytics_fixture_fresh_view AS
SELECT pg_get_viewdef(c.oid) AS definition, c.relowner, c.relacl, c.reloptions,
  (SELECT jsonb_agg(jsonb_build_array(a.attname, a.atttypid, a.atttypmod, a.attcollation) ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
FROM pg_class c WHERE c.oid='octopus_analytics.repositories_v1'::regclass;
-- Restore the previous installed view and its existing table-level reader grant.
DROP VIEW octopus_analytics.repositories_v1;
CREATE VIEW octopus_analytics.repositories_v1 WITH (security_barrier = true) AS
SELECT 'octopus:repo:' || id AS repository_id,
  'octopus:org:' || "organizationId" AS organization_id,
  CASE WHEN provider IN ('github','gitlab','bitbucket','forgejo') THEN provider ELSE 'other' END AS provider,
  "createdAt" AS connected_at, "isActive" AS is_active, "autoReview" AS auto_review,
  CASE WHEN "indexStatus" IN ('pending','indexing','indexed','failed') THEN "indexStatus" ELSE 'unknown' END AS index_status,
  "indexedAt" AS latest_index_at
FROM public.repositories;
GRANT SELECT ON octopus_analytics.repositories_v1 TO octopus_analytics_reader;
CREATE TABLE analytics_fixture_upgrade_view AS
SELECT oid AS view_oid, relowner, relacl, reloptions FROM pg_class
WHERE oid='octopus_analytics.repositories_v1'::regclass;
DO $$ BEGIN
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='octopus_analytics'
    AND table_name='repositories_v1' AND column_name='first_index_at') THEN
    RAISE EXCEPTION 'previous view already exposes first_index_at';
  END IF;
END $$;
SQL
for _ in 1 2; do
  psql_fixture < update-repositories-first-index.sql
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c CROSS JOIN analytics_fixture_fresh_view fresh
      CROSS JOIN analytics_fixture_upgrade_view previous
    WHERE c.oid='octopus_analytics.repositories_v1'::regclass AND c.oid=previous.view_oid
      AND c.relowner=previous.relowner AND c.relacl IS NOT DISTINCT FROM previous.relacl
      AND c.reloptions IS NOT DISTINCT FROM previous.reloptions
      AND c.relowner=fresh.relowner AND c.relacl IS NOT DISTINCT FROM fresh.relacl
      AND c.reloptions IS NOT DISTINCT FROM fresh.reloptions
      AND 'security_barrier=true'=ANY(c.reloptions)
      AND pg_get_viewdef(c.oid)=fresh.definition
      AND (SELECT jsonb_agg(jsonb_build_array(a.attname, a.atttypid, a.atttypmod, a.attcollation) ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=fresh.columns
  ) THEN RAISE EXCEPTION 'upgraded view differs or lost identity, owner, barrier or grants'; END IF;
END $$;
SQL
  check_reader
done
psql_fixture -c 'DROP TABLE analytics_fixture_fresh_view, analytics_fixture_upgrade_view'
psql_fixture <<'SQL'
-- Same event ID with conflicting facts must disappear rather than pick a row.
INSERT INTO marketing_conversions VALUES ('one','live','delivered','purchase',json_build_object('schemaVersion',1,'eventId','payment_'||repeat('a',64),'eventType','purchase','currency','USD','amountMinor','2000','occurredAt','2026-09-05T00:00:00Z')::text);
DO $$ BEGIN
 IF (SELECT count(*) FROM octopus_analytics.cash_events_v1) <> 0 THEN RAISE EXCEPTION 'conflicting cash accepted'; END IF;
END $$;
SQL
# A repeated install refuses collisions and cannot reset a provisioned role.
if psql_fixture < access.sql >/dev/null 2>&1; then echo 'Repeated setup unexpectedly succeeded' >&2; exit 1; fi
baseline=$(psql_fixture -q --csv -v as_of=2026-10-01T00:00:00Z -c 'SET ROLE octopus_analytics_reader' -f /dev/stdin < funnel.sql)
ANALYTICS_TEST_RESULT="$baseline" python3 - <<'PYTEST'
import csv, io, os
rows=list(csv.DictReader(io.StringIO(os.environ['ANALYTICS_TEST_RESULT'])))
assert len(rows)==1, rows
row=rows[0]
for key in ('provisional_organizations','repository_connected_observed','publication_observed','mature_7d_organizations','publication_within_7d_observed'):
    assert row[key]=='1', (key,row)
assert row['paid_observed']=='0', row
assert float(row['median_hours_to_observed_publication'])==72, row
assert float(row['p90_hours_to_observed_publication'])==72, row
PYTEST
psql_fixture <<'SQL'
INSERT INTO organizations (id,"createdAt",type,"bannedAt","deletedAt","anthropicApiKey")
SELECT 'scale-'||i, '2026-09-14', 1, NULL, NULL, 'PRIVATE' FROM generate_series(1,10000) i;
INSERT INTO organizations (id,"createdAt",type,"bannedAt","deletedAt","anthropicApiKey") VALUES
  ('immature','2026-09-28',1,NULL,NULL,'PRIVATE'),
  ('cutoff','2026-10-01',1,NULL,NULL,'PRIVATE'),
  ('future','2026-10-02',1,NULL,NULL,'PRIVATE'),
  ('deleted','2026-09-14',1,NULL,'2026-09-15','PRIVATE'),
  ('nonstandard','2026-09-14',2,NULL,NULL,'PRIVATE');
INSERT INTO repositories
SELECT 'scale-repo-'||i||'-'||j, 'scale-'||i, 'github',
  CASE WHEN j=1 THEN timestamp '2026-09-13'
    WHEN i%5 IN (0,4) THEN timestamp '2026-10-01' ELSE timestamp '2026-09-14' END,
  true, true, 'indexed', NULL, NULL
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,2) j;
INSERT INTO repositories VALUES ('immature-repo','immature','github','2026-09-28',true,true,'pending',NULL,NULL);
INSERT INTO pull_requests
SELECT 'scale-pr-'||i||'-'||j, 'scale-repo-'||i||'-2', '2026-09-14',
  CASE WHEN j=1 THEN timestamp '2026-09-13'
    WHEN j=3 THEN NULL
    WHEN j>3 THEN timestamp '2026-10-02'
    WHEN i%5=0 THEN timestamp '2026-09-13'
    WHEN i%5=1 THEN timestamp '2026-09-14'
    WHEN i%5=2 THEN timestamp '2026-09-17'
    WHEN i%5=3 THEN timestamp '2026-09-21'
    ELSE timestamp '2026-10-01' END,
  'completed', 'PRIVATE'
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,10) j;
INSERT INTO pull_requests VALUES ('immature-pr','immature-repo','2026-09-28','2026-09-29','completed','PRIVATE');
INSERT INTO marketing_conversions
SELECT 'scale-'||i, 'live', 'delivered', CASE WHEN j=4 THEN 'refund' ELSE 'purchase' END,
  json_build_object('schemaVersion',1,
    'eventId',CASE WHEN j=4 THEN 'refund_' ELSE 'payment_' END||repeat(md5(i||'-'||j),2),
    'eventType',CASE WHEN j=4 THEN 'refund' ELSE 'purchase' END,
    'currency','USD','amountMinor','1000',
    'occurredAt',CASE WHEN j=1 THEN '2026-09-13T00:00:00Z'
      WHEN j=3 THEN '2026-10-02T00:00:00Z'
      WHEN j=4 THEN '2026-09-14T00:00:00Z'
      WHEN i%5=0 THEN '2026-09-13T00:00:00Z'
      WHEN i%5=1 THEN '2026-09-13T20:00:00-04:00'
      WHEN i%5=2 THEN '2026-09-15T00:00:00Z'
      WHEN i%5=3 THEN '2026-09-22T00:00:00Z'
      ELSE '2026-09-30T20:00:00-04:00' END)::text
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,4) j;
INSERT INTO marketing_conversions SELECT * FROM marketing_conversions WHERE "organizationId" LIKE 'scale-%';
ANALYZE;
SQL
baseline=$(psql_fixture -q --csv -v as_of=2026-09-30T20:00:00-04:00 -c "SET ROLE octopus_analytics_reader; SET TIME ZONE 'Pacific/Honolulu'" -f /dev/stdin < funnel.sql)
ANALYTICS_TEST_RESULT="$baseline" python3 - <<'PYTEST'
import csv, io, os
rows = list(csv.DictReader(io.StringIO(os.environ['ANALYTICS_TEST_RESULT'])))
assert [row['signup_week'] for row in rows] == ['2026-08-31', '2026-09-14', '2026-09-28'], rows
row = rows[1]
expected = {
    'provisional_organizations': 10000,
    'repository_connected_observed': 6000,
    'publication_observed': 6000,
    'mature_7d_organizations': 10000,
    'publication_within_7d_observed': 4000,
    'paid_observed': 6000,
    'observed_payment_after_publication': 4000,
    'observed_payment_before_publication': 2000,
    'median_hours_to_observed_publication': 72,
    'p90_hours_to_observed_publication': 168,
}
for key, value in expected.items():
    assert float(row[key]) == value, (key, row)
row = rows[2]
for key in ('provisional_organizations', 'repository_connected_observed', 'publication_observed'):
    assert row[key] == '1', (key, row)
for key in ('mature_7d_organizations', 'publication_within_7d_observed', 'paid_observed',
            'observed_payment_after_publication', 'observed_payment_before_publication'):
    assert row[key] == '0', (key, row)
assert float(row['median_hours_to_observed_publication']) == 24, row
PYTEST
plan=$({ printf '%s\n' 'EXPLAIN (ANALYZE, FORMAT JSON)'; tail -n +2 funnel.sql; } |
  psql_fixture -qAt -v as_of=2026-10-01T00:00:00Z -c 'SET ROLE octopus_analytics_reader' -f /dev/stdin)
ANALYTICS_TEST_PLAN="$plan" python3 - <<'PYTEST'
import json, os
plan = json.loads(os.environ['ANALYTICS_TEST_PLAN'])[0]
def check(node):
    if node.get('Parent Relationship') == 'SubPlan':
        assert node['Actual Loops'] <= 1, node
    for child in node.get('Plans', []):
        check(child)
check(plan['Plan'])
print(f"PASS: synthetic scale plan, execution {plan['Execution Time']} ms")
PYTEST
printf '%s\n' 'PASS: PostgreSQL fresh and upgraded first-index projection, repeat update, retained grants and deny checks, cash safeguards, unknown activation, collision refusal and scaled UTC funnel'

# Provenance cases are synthetic identifiers and bounded categories only.
psql_fixture <<'SQL'
CREATE TABLE provenance_cases (
  id text PRIMARY KEY, source text, first_membership boolean, arrival text,
  expected_source text NOT NULL, expected_first text NOT NULL, expected_arrival text NOT NULL
);
INSERT INTO provenance_cases VALUES
 ('signup','auto_default',true,'signup','auto_default','yes','signup'),
 ('invite','user_created',false,'invite','user_created','no','invite'),
 ('system',NULL,NULL,'system','not_recorded','not_recorded','system'),
 ('legacy',NULL,NULL,NULL,'not_recorded','not_recorded','not_recorded'),
 ('null-arrival','auto_default',NULL,NULL,'auto_default','not_recorded','not_recorded'),
 ('other-arrival','user_created',true,'unexpected','user_created','yes','other'),
 ('removed','auto_default',false,'signup','auto_default','no','signup'),
 ('two-owners','auto_default',true,'invite','auto_default','yes','no_creator'),
 ('late-owner','user_created',false,'system','user_created','no','no_creator'),
 ('no-owner',NULL,NULL,NULL,'not_recorded','not_recorded','no_creator'),
 ('community','community_bot',NULL,'signup','community_bot','not_recorded','no_creator'),
 ('demo','demo_seed',NULL,'signup','demo_seed','not_recorded','no_creator'),
 ('other-source','auto-default',NULL,'signup','other','not_recorded','no_creator'),
 ('missing-user','auto_default',NULL,'signup','auto_default','not_recorded','no_creator');
INSERT INTO organizations (id,"createdAt",type,"creationSource","creatorFirstOrganization")
SELECT 'provenance-'||id, timestamp '2026-09-02', 1, source, first_membership FROM provenance_cases;
INSERT INTO users (id,"arrivalSource") SELECT 'provenance-'||id, arrival FROM provenance_cases WHERE id <> 'missing-user';
INSERT INTO organization_members
SELECT 'provenance-'||id, 'provenance-'||id, 'provenance-'||id, 'owner',
  timestamp '2026-09-02' + CASE WHEN id='late-owner' THEN interval '1 second' ELSE interval '0' END,
  CASE WHEN id='removed' THEN timestamp '2026-09-03' END
FROM provenance_cases WHERE id <> 'no-owner';
INSERT INTO organization_members VALUES
 ('provenance-second-owner','provenance-two-owners','provenance-signup','owner','2026-09-02',NULL),
 ('provenance-non-owner','provenance-signup','provenance-invite','member','2026-09-02',NULL);
CREATE TABLE provenance_fresh AS
SELECT pg_get_viewdef(c.oid) AS definition, c.relowner, c.relacl, c.reloptions,
  (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
FROM pg_class c WHERE c.oid='octopus_analytics.organization_provenance_v1'::regclass;
SQL
check_provenance() {
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF EXISTS (
    SELECT FROM provenance_cases c LEFT JOIN octopus_analytics.organization_provenance_v1 v
      ON v.organization_id='octopus:org:provenance-'||c.id
    WHERE v.creation_source IS DISTINCT FROM c.expected_source
      OR v.creator_first_membership IS DISTINCT FROM c.expected_first
      OR v.creator_arrival_source IS DISTINCT FROM c.expected_arrival
  ) THEN RAISE EXCEPTION 'provenance label or creator rules'; END IF;
  IF EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.oid='octopus_analytics.organization_provenance_v1'::regclass AND a.grantee=0)
    THEN RAISE EXCEPTION 'provenance PUBLIC access'; END IF;
END $$;
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT array_agg(column_name::text ORDER BY ordinal_position)
      FROM information_schema.columns WHERE table_schema='octopus_analytics'
        AND table_name='organization_provenance_v1') IS DISTINCT FROM
    ARRAY['organization_id','creation_source','creator_first_membership','creator_arrival_source']
    THEN RAISE EXCEPTION 'provenance column contract'; END IF;
  IF (SELECT count(*) FROM octopus_analytics.organization_provenance_v1)
      <> (SELECT count(*) FROM octopus_analytics.organizations_v1)
    OR (SELECT count(DISTINCT organization_id) FROM octopus_analytics.organization_provenance_v1)
      <> (SELECT count(*) FROM octopus_analytics.organizations_v1)
    THEN RAISE EXCEPTION 'provenance cardinality'; END IF;
  IF EXISTS (SELECT FROM octopus_analytics.organization_provenance_v1
    WHERE creation_source IS NULL OR creator_first_membership IS NULL OR creator_arrival_source IS NULL
      OR creation_source NOT IN ('auto_default','user_created','community_bot','demo_seed','not_recorded','other')
      OR creator_first_membership NOT IN ('yes','no','not_recorded')
      OR creator_arrival_source NOT IN ('signup','invite','system','not_recorded','other','no_creator'))
    THEN RAISE EXCEPTION 'provenance label allowlist'; END IF;
  BEGIN PERFORM id FROM public.organizations; RAISE EXCEPTION 'organizations readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM id FROM public.users; RAISE EXCEPTION 'users readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM id FROM public.organization_members; RAISE EXCEPTION 'members readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SQL
}
check_provenance
psql_fixture <<'SQL'
-- Removing only this new view simulates an existing pre-feature installation.
DROP VIEW octopus_analytics.organization_provenance_v1;
CREATE TABLE provenance_baseline AS
SELECT c.oid,c.relname,c.relowner,c.relacl,c.reloptions,pg_get_viewdef(c.oid) AS definition
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='octopus_analytics' AND c.relkind='v';
SQL
for prerequisite in schema role view creationSource creatorFirstOrganization arrivalSource; do
  case "$prerequisite" in
    schema) setup='ALTER SCHEMA octopus_analytics RENAME TO provenance_saved_schema;'; message='Analytics schema missing;' ;;
    role) setup='ALTER ROLE octopus_analytics_reader RENAME TO provenance_saved_role;'; message='Analytics reader role missing;' ;;
    view) setup='ALTER VIEW octopus_analytics.organizations_v1 RENAME TO provenance_saved_view;'; message='Analytics organizations_v1 view missing;' ;;
    creationSource|creatorFirstOrganization)
      setup="ALTER TABLE public.organizations RENAME COLUMN \"$prerequisite\" TO provenance_saved_column;"
      message="Source column public.organizations.\"$prerequisite\" missing;" ;;
    arrivalSource) setup='ALTER TABLE public.users RENAME COLUMN "arrivalSource" TO provenance_saved_column;'; message='Source column public.users."arrivalSource" missing;' ;;
  esac
  # Failure closes the session and rolls back the transaction-local rename too.
  if output=$({ printf 'BEGIN;\n%s\n' "$setup"; cat update-organization-provenance.sql; } | psql_fixture 2>&1); then
    echo "Provenance update unexpectedly accepted missing $prerequisite" >&2; exit 1
  fi
  [[ "$output" == *"$message"* ]] || { echo 'Expected refusal message not found' >&2; exit 1; }
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF to_regclass('octopus_analytics.organization_provenance_v1') IS NOT NULL
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='octopus_analytics_reader')
    OR EXISTS (
      SELECT FROM provenance_baseline b LEFT JOIN pg_class c ON c.oid=b.oid
      WHERE c.oid IS NULL OR c.relname IS DISTINCT FROM b.relname
        OR c.relowner IS DISTINCT FROM b.relowner OR c.relacl IS DISTINCT FROM b.relacl
        OR c.reloptions IS DISTINCT FROM b.reloptions OR pg_get_viewdef(c.oid) IS DISTINCT FROM b.definition
    ) OR (SELECT count(*) FROM pg_attribute
      WHERE attrelid='public.organizations'::regclass AND attname IN ('creationSource','creatorFirstOrganization')
        AND attnum>0 AND NOT attisdropped) <> 2
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
      AND attname='arrivalSource' AND attnum>0 AND NOT attisdropped)
    THEN RAISE EXCEPTION 'failed provenance update changed installed objects'; END IF;
END $$;
SQL
  printf 'PASS: provenance missing %s stops and rolls back\n' "$prerequisite"
done
for iteration in 1 2; do
  if [[ "$iteration" == 2 ]]; then
    psql_fixture -c "CREATE TABLE provenance_previous AS SELECT oid,relowner,relacl,reloptions FROM pg_class WHERE oid='octopus_analytics.organization_provenance_v1'::regclass"
    psql_fixture -c 'GRANT SELECT ON octopus_analytics.organization_provenance_v1 TO PUBLIC'
  fi
  psql_fixture < update-organization-provenance.sql
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c CROSS JOIN provenance_fresh f
    WHERE c.oid='octopus_analytics.organization_provenance_v1'::regclass
      AND c.relowner=f.relowner AND c.relacl IS NOT DISTINCT FROM f.relacl
      AND c.reloptions IS NOT DISTINCT FROM f.reloptions
      AND 'security_barrier=true'=ANY(c.reloptions)
      AND pg_get_viewdef(c.oid)=f.definition
      AND (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=f.columns
  ) THEN RAISE EXCEPTION 'provenance fresh/update definition, columns, owner, grants or barrier'; END IF;
END $$;
SQL
  if [[ "$iteration" == 2 ]]; then
    psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c CROSS JOIN provenance_previous p
    WHERE c.oid='octopus_analytics.organization_provenance_v1'::regclass AND c.oid=p.oid
      AND c.relowner=p.relowner AND c.relacl IS NOT DISTINCT FROM p.relacl
      AND c.reloptions IS NOT DISTINCT FROM p.reloptions)
    THEN RAISE EXCEPTION 'repeat provenance update changed identity, owner, grants or barrier'; END IF;
END $$;
DROP TABLE provenance_previous;
SQL
  fi
  check_provenance
  printf 'PASS: provenance update %s matches fresh install and retains contract/privileges\n' "$iteration"
done
psql_fixture <<'SQL'
-- Reuse the existing 10,000 synthetic organisations after all funnel assertions.
INSERT INTO users (id,"arrivalSource")
SELECT 'provenance-scale-user-'||i,
  CASE i%4 WHEN 0 THEN 'signup' WHEN 1 THEN 'invite' WHEN 2 THEN 'system' END
FROM generate_series(1,10000) i;
INSERT INTO organization_members
SELECT 'provenance-scale-member-'||i, 'scale-'||i, 'provenance-scale-user-'||i,
  'owner', timestamp '2026-09-14', NULL FROM generate_series(1,10000) i;
ANALYZE;
SQL
check_provenance
provenance_plan=$(psql_fixture -qAt -c "SET ROLE octopus_analytics_reader; SET statement_timeout = '15s'" -c 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM octopus_analytics.organization_provenance_v1')
ANALYTICS_TEST_PLAN="$provenance_plan" python3 - <<'PYTEST'
import json, os
p = json.loads(os.environ['ANALYTICS_TEST_PLAN'])[0]
scans = {}
def visit(n, depth=0):
    relation = n.get('Relation Name')
    if relation in ('organizations', 'organization_members', 'users'):
        assert n['Actual Loops'] == 1, 'repeated source scan'
        scans[relation] = scans.get(relation, 0) + 1
    if n.get('Parent Relationship') == 'SubPlan':
        assert n['Actual Loops'] <= 1, 'per-organisation subplan'
    print('  '*depth + f"{n['Node Type']} {relation or ''}: rows={n['Actual Rows']}, loops={n['Actual Loops']}")
    for child in n.get('Plans', []): visit(child, depth+1)
visit(p['Plan'])
assert scans.get('organization_members') == 1, scans
assert scans.get('users') == 1, scans
assert p['Execution Time'] < 15000, p['Execution Time']
print(f"PASS: synthetic provenance plan, execution {p['Execution Time']} ms / 15000 ms timeout")
PYTEST
psql_fixture <<'SQL'
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.organization_provenance_v1
    WHERE organization_id LIKE 'octopus:org:scale-%') <> 10000
    OR (SELECT count(DISTINCT creator_arrival_source) FROM octopus_analytics.organization_provenance_v1
      WHERE organization_id LIKE 'octopus:org:scale-%') <> 4
    OR EXISTS (SELECT FROM octopus_analytics.organization_provenance_v1
      WHERE organization_id LIKE 'octopus:org:scale-%'
      GROUP BY creator_arrival_source HAVING count(*)<>2500)
    THEN RAISE EXCEPTION 'scaled provenance labels'; END IF;
END $$;
RESET ROLE;
DROP TABLE provenance_fresh, provenance_baseline, provenance_cases;
SQL
printf '%s\n' 'PASS: provenance labels, creator rules, four-column contract, all-organisation cardinality, source denials, PUBLIC denial, fresh/update parity, repeat update and 10000-organisation plan'

# Remove provenance-only scale owners before measuring the signup cohorts.
psql_fixture <<'SQL'
DELETE FROM organization_members WHERE id LIKE 'provenance-scale-member-%';
DELETE FROM users WHERE id LIKE 'provenance-scale-user-%';
SQL

# Signup-method cases contain synthetic identifiers and bounded categories only.
psql_fixture <<'SQL'
CREATE TABLE signup_cases (
  id text PRIMARY KEY, recorded text, provider text, offset_seconds int,
  expected_method text, expected_evidence text, expected_inferred text
);
INSERT INTO signup_cases VALUES
 ('recorded-disagrees','google','github',5,'google','recorded','github'),
 ('recorded-no-account','magic_link',NULL,NULL,'magic_link','recorded','magic_link_or_unknown'),
 ('recorded-password','password','google',5,'password','recorded','google'),
 ('recorded-github','github','credential',5,'github','recorded','password'),
 ('recorded-microsoft','microsoft','github',5,'microsoft','recorded','github'),
 ('invalid-recorded','unlisted','microsoft',5,'microsoft','inferred','microsoft'),
 ('five',NULL,'github',5,'github','inferred','github'),
 ('zero',NULL,'microsoft',0,'microsoft','inferred','microsoft'),
 ('sixty',NULL,'google',60,'google','inferred','google'),
 ('late',NULL,'github',120,'magic_link_or_unknown','no_login_method','magic_link_or_unknown'),
 ('negative',NULL,'github',-1,'magic_link_or_unknown','no_login_method','magic_link_or_unknown'),
 ('credential',NULL,'credential',5,'password','inferred','password'),
 ('ambiguous',NULL,'github',5,'magic_link_or_unknown','no_login_method','unknown'),
 ('recorded-ambiguous','google','github',5,'google','recorded','unknown'),
 ('same-provider',NULL,'google',5,'google','inferred','google'),
 ('no-account',NULL,NULL,NULL,'magic_link_or_unknown','no_login_method','magic_link_or_unknown'),
 ('earliest-outside',NULL,'github',-1,'magic_link_or_unknown','no_login_method','magic_link_or_unknown'),
 ('earliest-unlisted',NULL,'unlisted',1,'magic_link_or_unknown','no_login_method','magic_link_or_unknown'),
 ('soft-owner',NULL,'github',5,'github','inferred','github'),
 ('two-owners','google','github',5,'unknown','no_creator','unknown'),
 ('owner-late','google','github',5,'unknown','no_creator','unknown'),
 ('owner-before','google','github',5,'unknown','no_creator','unknown'),
 ('community','google','github',5,'unknown','no_creator','unknown'),
 ('seed','google','github',5,'unknown','no_creator','unknown'),
 ('other-source','google','github',5,'unknown','no_creator','unknown'),
 ('no-owner','google','github',5,'unknown','no_creator','unknown');
INSERT INTO users (id,"createdAt","signupMethod")
SELECT 'signup-'||id, timestamp '2026-09-01', recorded FROM signup_cases;
INSERT INTO organizations (id,"createdAt","creationSource")
SELECT 'signup-'||id, timestamp '2026-09-02',
  CASE id WHEN 'community' THEN 'community_bot' WHEN 'seed' THEN 'demo_seed'
    WHEN 'other-source' THEN 'unlisted' WHEN 'five' THEN 'auto_default'
    WHEN 'zero' THEN 'user_created' END
FROM signup_cases;
INSERT INTO organization_members
SELECT 'signup-'||id, 'signup-'||id, 'signup-'||id, 'owner',
  timestamp '2026-09-02' + CASE id WHEN 'owner-late' THEN interval '6 seconds'
    WHEN 'owner-before' THEN interval '-1 second' ELSE interval '0' END,
  CASE WHEN id='soft-owner' THEN timestamp '2026-09-03' END
FROM signup_cases WHERE id <> 'no-owner';
INSERT INTO organization_members VALUES
 ('signup-second-owner','signup-two-owners','signup-five','owner','2026-09-02',NULL);
INSERT INTO accounts
SELECT 'signup-'||id, 'signup-'||id, provider,
  timestamp '2026-09-01' + offset_seconds * interval '1 second'
FROM signup_cases WHERE provider IS NOT NULL;
INSERT INTO accounts VALUES
 ('signup-tie','signup-ambiguous','google','2026-09-01 00:00:05'),
 ('signup-recorded-tie','signup-recorded-ambiguous','google','2026-09-01 00:00:05'),
 ('signup-same','signup-same-provider','google','2026-09-01 00:00:05'),
 ('signup-outside-later','signup-earliest-outside','google','2026-09-01 00:00:05'),
 ('signup-unlisted-later','signup-earliest-unlisted','google','2026-09-01 00:00:05');
CREATE TABLE signup_fresh AS
SELECT pg_get_viewdef(c.oid) AS definition, c.relowner, c.relacl, c.reloptions,
  (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
FROM pg_class c WHERE c.oid='octopus_analytics.organization_signup_method_v1'::regclass;
SQL
check_signup() {
  psql_fixture <<'SQL'
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF EXISTS (
    SELECT FROM public.signup_cases c
    LEFT JOIN octopus_analytics.organization_signup_method_v1 v ON v.organization_id='octopus:org:signup-'||c.id
    WHERE v.signup_method IS DISTINCT FROM c.expected_method
      OR v.signup_method_evidence IS DISTINCT FROM c.expected_evidence
      OR v.signup_method_inferred IS DISTINCT FROM c.expected_inferred
  ) THEN RAISE EXCEPTION 'signup value rules'; END IF;
  IF EXISTS (
    SELECT FROM octopus_analytics.organization_signup_method_v1
    WHERE signup_method IS NULL OR signup_method NOT IN
      ('github','google','microsoft','magic_link','password','magic_link_or_unknown','unknown')
      OR signup_method_evidence IS NULL OR signup_method_evidence NOT IN
      ('recorded','inferred','no_login_method','no_creator')
      OR signup_method_inferred IS NULL OR signup_method_inferred NOT IN
      ('github','google','microsoft','password','magic_link_or_unknown','unknown')
  ) THEN RAISE EXCEPTION 'signup allowlist'; END IF;
  IF (SELECT array_agg(column_name::text ORDER BY ordinal_position)
      FROM information_schema.columns WHERE table_schema='octopus_analytics'
        AND table_name='organization_signup_method_v1') IS DISTINCT FROM
    ARRAY['organization_id','signup_method','signup_method_evidence','signup_method_inferred']
    THEN RAISE EXCEPTION 'signup column contract'; END IF;
  BEGIN PERFORM id FROM public.users; RAISE EXCEPTION 'users readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM "providerId" FROM public.accounts; RAISE EXCEPTION 'accounts readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM "userId" FROM public.organization_members; RAISE EXCEPTION 'members readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM id FROM public.organizations; RAISE EXCEPTION 'organizations readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.organization_signup_method_v1) <> (SELECT count(*) FROM organizations)
    OR (SELECT count(DISTINCT organization_id) FROM octopus_analytics.organization_signup_method_v1) <> (SELECT count(*) FROM organizations)
    THEN RAISE EXCEPTION 'signup cardinality'; END IF;
END $$;
SQL
}
# Expected results are synthetic test data, never production grants or rows.
psql_fixture -c 'GRANT SELECT ON signup_cases TO octopus_analytics_reader'
check_signup
psql_fixture <<'SQL'
SELECT signup_method_evidence, count(*) AS synthetic_cases,
  round(100.0*count(*)/sum(count(*)) OVER (),2) AS percent
FROM octopus_analytics.organization_signup_method_v1
WHERE organization_id LIKE 'octopus:org:signup-%'
GROUP BY signup_method_evidence ORDER BY signup_method_evidence;
-- Simulate the pre-feature installation.
DROP VIEW octopus_analytics.organization_signup_method_v1;
SQL
for prerequisite in schema role view; do
  # Transaction-local renames leave every installed object intact on failure.
  case "$prerequisite" in
    schema) setup='ALTER SCHEMA octopus_analytics RENAME TO signup_saved_schema;' ;;
    role) setup='ALTER ROLE octopus_analytics_reader RENAME TO signup_saved_role;' ;;
    view) setup='ALTER VIEW octopus_analytics.organizations_v1 RENAME TO signup_saved_view;' ;;
  esac
  if output=$({ printf 'BEGIN;\n%s\n' "$setup"; cat update-organization-signup-method.sql; } | psql_fixture 2>&1); then
    echo 'Signup update unexpectedly accepted a missing prerequisite' >&2; exit 1
  fi
  case "$prerequisite" in
    schema) [[ "$output" == *'Analytics schema missing;'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; } ;;
    role) [[ "$output" == *'Analytics reader role missing;'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; } ;;
    view) [[ "$output" == *'Analytics organizations_v1 view missing;'* ]] || { echo 'Expected refusal message not found' >&2; exit 1; } ;;
  esac
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF to_regclass('octopus_analytics.organization_signup_method_v1') IS NOT NULL
    OR to_regclass('octopus_analytics.organizations_v1') IS NULL
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='octopus_analytics_reader')
  THEN RAISE EXCEPTION 'failed signup update changed installed objects'; END IF;
END $$;
SQL
done
for iteration in 1 2; do
  if [[ "$iteration" == 2 ]]; then
    psql_fixture -c "CREATE TABLE signup_previous AS SELECT oid,relowner,relacl,reloptions FROM pg_class WHERE oid='octopus_analytics.organization_signup_method_v1'::regclass"
    # An explicit PUBLIC grant is removed by the repeat update.
    psql_fixture -c 'GRANT SELECT ON octopus_analytics.organization_signup_method_v1 TO PUBLIC'
  fi
  psql_fixture < update-organization-signup-method.sql
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c CROSS JOIN signup_fresh f
    WHERE c.oid='octopus_analytics.organization_signup_method_v1'::regclass
      AND c.relowner=f.relowner AND c.relacl IS NOT DISTINCT FROM f.relacl
      AND c.reloptions IS NOT DISTINCT FROM f.reloptions
      AND 'security_barrier=true'=ANY(c.reloptions)
      AND pg_get_viewdef(c.oid)=f.definition
      AND (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=f.columns
      AND NOT EXISTS (SELECT FROM aclexplode(c.relacl) a WHERE a.grantee=0)
  ) THEN RAISE EXCEPTION 'signup fresh/update definition, owner, grants or barrier'; END IF;
END $$;
SQL
  if [[ "$iteration" == 2 ]]; then
    psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c CROSS JOIN signup_previous p
    WHERE c.oid='octopus_analytics.organization_signup_method_v1'::regclass
      AND c.oid=p.oid AND c.relowner=p.relowner
      AND c.relacl IS NOT DISTINCT FROM p.relacl
      AND c.reloptions IS NOT DISTINCT FROM p.reloptions
  ) THEN RAISE EXCEPTION 'repeat signup update lost identity or grants'; END IF;
END $$;
DROP TABLE signup_previous;
SQL
  fi
  check_signup
done
psql_fixture <<'SQL'
REVOKE SELECT ON signup_cases FROM octopus_analytics_reader;
-- Reuse the funnel's ten thousand synthetic organisations with four cohorts.
INSERT INTO users (id,"createdAt","signupMethod")
SELECT 'scale-user-'||i, timestamp '2026-09-01', CASE WHEN i%4=0 THEN 'github' END
FROM generate_series(1,10000) i;
INSERT INTO organization_members
SELECT 'scale-member-'||i, 'scale-'||i, 'scale-user-'||i, 'owner', '2026-09-14', NULL
FROM generate_series(1,10000) i WHERE i%4<>3;
INSERT INTO accounts
SELECT 'scale-account-'||i||'-'||j, 'scale-user-'||i,
  CASE WHEN j=1 THEN 'google' ELSE 'github' END,
  timestamp '2026-09-01' + j*interval '5 seconds'
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,3) j WHERE i%4 IN (0,1);
ANALYZE;
SET ROLE octopus_analytics_reader;
SELECT signup_method_evidence, count(*) AS synthetic_organizations,
  round(100.0*count(*)/sum(count(*)) OVER (),2) AS percent
FROM octopus_analytics.organization_signup_method_v1
WHERE organization_id LIKE 'octopus:org:scale-%'
GROUP BY signup_method_evidence ORDER BY signup_method_evidence;
RESET ROLE;
SQL
signup_plan=$(psql_fixture -qAt -c 'SET ROLE octopus_analytics_reader' -c 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM octopus_analytics.organization_signup_method_v1')
ANALYTICS_TEST_PLAN="$signup_plan" python3 - <<'PYTEST'
import json, os
p = json.loads(os.environ['ANALYTICS_TEST_PLAN'])[0]
def visit(n, depth=0):
    if n.get('Relation Name') in ('accounts','organization_members'):
        assert n['Actual Loops'] == 1, 'repeated source scan'
    if n.get('Parent Relationship') == 'SubPlan':
        assert n['Actual Loops'] <= 1, 'per-organisation subplan'
    print('  '*depth + f"{n['Node Type']} {n.get('Relation Name', '')}: rows={n['Actual Rows']}, loops={n['Actual Loops']}")
    for child in n.get('Plans', []): visit(child, depth+1)
visit(p['Plan'])
print(f"PASS: synthetic signup plan, execution {p['Execution Time']} ms")
PYTEST
psql_fixture <<'SQL'
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.organization_signup_method_v1) <> (SELECT count(*) FROM organizations)
    THEN RAISE EXCEPTION 'scaled signup cardinality'; END IF;
  IF EXISTS (
    SELECT FROM octopus_analytics.organization_signup_method_v1
    WHERE organization_id LIKE 'octopus:org:scale-%'
    GROUP BY signup_method_evidence HAVING count(*)<>2500
  ) THEN RAISE EXCEPTION 'scaled signup cohorts'; END IF;
END $$;
DROP TABLE signup_fresh, signup_cases;
SQL
printf '%s\n' 'PASS: signup rules, privacy allowlists, source denials, missing prerequisites, fresh/update parity, repeated update and scaled plan'


# Outcome fixtures are synthetic. Missing live PR/repository rows must not hide them.
psql_fixture <<'SQL'
CREATE TABLE outcome_cases AS
SELECT row_number() OVER (ORDER BY k.kind, o.outcome NULLS FIRST)::int AS version,
  k.kind, o.outcome
FROM (VALUES ('substantive'),('partial'),('incomplete'),('not_required'),
  ('empty'),('not_assessed'),('unknown')) k(kind)
CROSS JOIN (VALUES ('published'),('partially_published'),('uncertain'),('failed'),
  ('superseded'),(NULL::text)) o(outcome);
INSERT INTO review_attempt_outcomes
  ("organizationId","repositoryId","pullRequestId","requestVersion",kind,outcome,
   tries,"firstTriedAt","finishedAt","publishedAt","resultArchiveId")
SELECT 'one','outcomes-missing-repo','outcomes-missing-pr',version,kind,outcome,
  version-1,timestamp '2026-10-17 01:02:03.456',
  CASE WHEN outcome IS NOT NULL THEN timestamp '2026-10-18 02:03:04.567' END,
  CASE WHEN outcome='published' THEN timestamp '2026-10-18 03:04:05.678' END,
  'synthetic-archive-not-exported'
FROM outcome_cases;
CREATE TABLE outcomes_fresh AS
SELECT pg_get_viewdef(c.oid) AS definition,c.relowner,c.relacl,c.reloptions,
  (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
FROM pg_class c WHERE c.oid='octopus_analytics.review_attempt_outcomes_v1'::regclass;
-- Expected results may be read; the source itself must remain denied.
GRANT SELECT ON outcome_cases TO octopus_analytics_reader;
DO $$ BEGIN
  BEGIN
    INSERT INTO review_attempt_outcomes ("organizationId","repositoryId","pullRequestId","requestVersion",kind,tries,"firstTriedAt")
    VALUES ('one','synthetic','constraint-probe',1,NULL,0,now());
    RAISE EXCEPTION 'NULL kind accepted';
  EXCEPTION WHEN not_null_violation THEN NULL; END;
  BEGIN
    UPDATE review_attempt_outcomes SET kind='unexpected' WHERE "requestVersion"=1;
    RAISE EXCEPTION 'unexpected kind accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE review_attempt_outcomes SET outcome='unexpected' WHERE "requestVersion"=1;
    RAISE EXCEPTION 'unexpected outcome accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SQL
check_outcomes() {
  psql_fixture <<'SQL'
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT array_agg(column_name::text ORDER BY ordinal_position)
    FROM information_schema.columns WHERE table_schema='octopus_analytics'
      AND table_name='review_attempt_outcomes_v1') IS DISTINCT FROM
    ARRAY['pull_request_id','repository_id','organization_id','request_version','kind','outcome',
      'first_tried_at','finished_at','published_at','try_count']
    THEN RAISE EXCEPTION 'outcomes column order'; END IF;
  IF EXISTS (
    SELECT FROM public.outcome_cases c LEFT JOIN octopus_analytics.review_attempt_outcomes_v1 v
      ON v.pull_request_id='octopus:pr:outcomes-missing-pr' AND v.request_version=c.version
    WHERE v.repository_id IS DISTINCT FROM 'octopus:repo:outcomes-missing-repo'
      OR v.organization_id IS DISTINCT FROM 'octopus:org:one'
      OR v.kind IS DISTINCT FROM c.kind OR v.outcome IS DISTINCT FROM COALESCE(c.outcome,'no_outcome')
      OR v.try_count IS DISTINCT FROM c.version-1
      OR v.first_tried_at IS DISTINCT FROM timestamp '2026-10-17 01:02:03.456'
      OR v.finished_at IS DISTINCT FROM CASE WHEN c.outcome IS NOT NULL THEN timestamp '2026-10-18 02:03:04.567' END
      OR v.published_at IS DISTINCT FROM CASE WHEN c.outcome='published' THEN timestamp '2026-10-18 03:04:05.678' END
  ) THEN RAISE EXCEPTION 'outcomes projection or labels'; END IF;
  IF EXISTS (SELECT FROM octopus_analytics.review_attempt_outcomes_v1
    WHERE kind IS NULL OR kind NOT IN ('substantive','partial','incomplete','not_required','empty','not_assessed','unknown','other')
      OR outcome IS NULL OR outcome NOT IN ('published','partially_published','uncertain','failed','superseded','no_outcome','other'))
    THEN RAISE EXCEPTION 'outcomes label allowlists'; END IF;
  BEGIN PERFORM "pullRequestId" FROM public.review_attempt_outcomes; RAISE EXCEPTION 'outcomes source readable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE public.review_attempt_outcomes SET tries=0; RAISE EXCEPTION 'outcomes source writable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE octopus_analytics.review_attempt_outcomes_v1 SET try_count=0; RAISE EXCEPTION 'outcomes view writable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.review_attempt_outcomes_v1) <> (SELECT count(*) FROM public.review_attempt_outcomes)
    OR (SELECT count(DISTINCT (pull_request_id,request_version)) FROM octopus_analytics.review_attempt_outcomes_v1) <> (SELECT count(*) FROM public.review_attempt_outcomes)
    THEN RAISE EXCEPTION 'outcomes all-row cardinality or key'; END IF;
  IF (SELECT array_agg(format_type(a.atttypid,a.atttypmod) ORDER BY a.attnum)
    FROM pg_attribute a WHERE a.attrelid='octopus_analytics.review_attempt_outcomes_v1'::regclass
      AND a.attnum>0 AND NOT a.attisdropped) IS DISTINCT FROM
    ARRAY['text','text','text','integer','text','text','timestamp(3) without time zone',
      'timestamp(3) without time zone','timestamp(3) without time zone','integer']
    THEN RAISE EXCEPTION 'outcomes SQL types'; END IF;
  IF EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.oid IN ('octopus_analytics.review_attempt_outcomes_v1'::regclass,'public.review_attempt_outcomes'::regclass) AND a.grantee=0)
    OR EXISTS (SELECT FROM pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE att.attrelid IN ('octopus_analytics.review_attempt_outcomes_v1'::regclass,'public.review_attempt_outcomes'::regclass) AND a.grantee=0)
    OR EXISTS (SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
      WHERE n.nspname='octopus_analytics' AND a.grantee=0)
    THEN RAISE EXCEPTION 'outcomes PUBLIC access'; END IF;
END $$;
SQL
}
check_outcomes
printf '%s\n' 'PASS: outcomes fresh labels, ten-column contract/types, all-row cardinality and privileges'
# Only this disposable fixture is relaxed, within a transaction that always rolls back.
psql_fixture <<'SQL'
BEGIN;
ALTER TABLE review_attempt_outcomes ALTER COLUMN kind DROP NOT NULL;
ALTER TABLE review_attempt_outcomes DROP CONSTRAINT review_attempt_outcomes_kind_check;
ALTER TABLE review_attempt_outcomes DROP CONSTRAINT review_attempt_outcomes_outcome_check;
INSERT INTO review_attempt_outcomes ("organizationId","repositoryId","pullRequestId","requestVersion",kind,outcome,tries,"firstTriedAt")
VALUES ('one','synthetic','outcomes-relaxed',1,NULL,NULL,0,'2026-10-17'),
  ('one','synthetic','outcomes-relaxed',2,'','',0,'2026-10-17'),
  ('one','synthetic','outcomes-relaxed',3,'unexpected','unexpected',0,'2026-10-17');
SET LOCAL ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.review_attempt_outcomes_v1
    WHERE pull_request_id='octopus:pr:outcomes-relaxed' AND kind='other'
      AND outcome=CASE WHEN request_version=1 THEN 'no_outcome' ELSE 'other' END) <> 3
    THEN RAISE EXCEPTION 'outcomes defensive labels'; END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
  IF EXISTS (SELECT FROM review_attempt_outcomes WHERE "pullRequestId"='outcomes-relaxed')
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='review_attempt_outcomes'::regclass AND attname='kind' AND attnotnull)
    OR (SELECT count(*) FROM pg_constraint WHERE conrelid='review_attempt_outcomes'::regclass
      AND conname IN ('review_attempt_outcomes_kind_check','review_attempt_outcomes_outcome_check')) <> 2
    THEN RAISE EXCEPTION 'relaxed outcomes fixture not restored'; END IF;
END $$;
SQL
printf '%s\n' 'PASS: outcomes NULL/empty/unexpected defensive labels and restored source constraints'
psql_fixture <<'SQL'
DROP VIEW octopus_analytics.review_attempt_outcomes_v1;
CREATE TABLE outcomes_baseline AS
SELECT c.oid,c.relname,c.relowner,c.relacl,c.reloptions,pg_get_viewdef(c.oid) AS definition
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='octopus_analytics' AND c.relkind='v';
CREATE TABLE outcomes_source_baseline AS
SELECT a.attnum,a.attname,a.atttypid,a.atttypmod,a.attnotnull
FROM pg_attribute a WHERE a.attrelid='public.review_attempt_outcomes'::regclass AND a.attnum>0 AND NOT a.attisdropped;
SQL
for prerequisite in schema role view table source_kind pullRequestId repositoryId organizationId requestVersion kind outcome firstTriedAt finishedAt publishedAt tries target; do
  case "$prerequisite" in
    schema) setup='ALTER SCHEMA octopus_analytics RENAME TO outcomes_saved_schema;'; message='Analytics schema missing;' ;;
    role) setup='ALTER ROLE octopus_analytics_reader RENAME TO outcomes_saved_role;'; message='Analytics reader role missing;' ;;
    view) setup='ALTER VIEW octopus_analytics.organizations_v1 RENAME TO outcomes_saved_view;'; message='Analytics organizations_v1 view missing;' ;;
    table) setup='ALTER TABLE public.review_attempt_outcomes RENAME TO outcomes_saved_table;'; message='Source table public.review_attempt_outcomes missing;' ;;
    source_kind) setup='ALTER TABLE public.review_attempt_outcomes RENAME TO outcomes_saved_table; CREATE VIEW public.review_attempt_outcomes AS SELECT * FROM public.outcomes_saved_table;'; message='Source table public.review_attempt_outcomes missing;' ;;
    target) setup='CREATE TABLE octopus_analytics.review_attempt_outcomes_v1 (id int);'; message='Analytics review_attempt_outcomes_v1 already exists and is not a view;' ;;
    *) setup="ALTER TABLE public.review_attempt_outcomes RENAME COLUMN \"$prerequisite\" TO outcomes_saved_column;"
       message="Source column public.review_attempt_outcomes.\"$prerequisite\" missing;" ;;
  esac
  if output=$({ printf 'BEGIN;\n%s\n' "$setup"; cat update-review-attempt-outcomes.sql; } | psql_fixture 2>&1); then
    echo "Outcomes update unexpectedly accepted missing/invalid $prerequisite" >&2; exit 1
  fi
  [[ "$output" == *"$message"* ]] || { echo 'Expected outcomes refusal message not found' >&2; exit 1; }
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF to_regclass('octopus_analytics.review_attempt_outcomes_v1') IS NOT NULL
    OR to_regnamespace('octopus_analytics') IS NULL
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='octopus_analytics_reader')
    OR EXISTS (SELECT FROM outcomes_baseline b LEFT JOIN pg_class c ON c.oid=b.oid
      WHERE c.oid IS NULL OR c.relname IS DISTINCT FROM b.relname OR c.relowner IS DISTINCT FROM b.relowner
        OR c.relacl IS DISTINCT FROM b.relacl OR c.reloptions IS DISTINCT FROM b.reloptions
        OR pg_get_viewdef(c.oid) IS DISTINCT FROM b.definition)
    OR EXISTS (SELECT FROM outcomes_source_baseline b LEFT JOIN pg_attribute a
      ON a.attrelid='public.review_attempt_outcomes'::regclass AND a.attnum=b.attnum
      WHERE a.attname IS DISTINCT FROM b.attname OR a.atttypid IS DISTINCT FROM b.atttypid
        OR a.atttypmod IS DISTINCT FROM b.atttypmod OR a.attnotnull IS DISTINCT FROM b.attnotnull)
    THEN RAISE EXCEPTION 'failed outcomes update changed installed objects'; END IF;
END $$;
SQL
  printf 'PASS: outcomes missing/invalid %s stops and rolls back\n' "$prerequisite"
done
for iteration in 1 2; do
  if [[ "$iteration" == 2 ]]; then
    psql_fixture -c "CREATE TABLE outcomes_previous AS SELECT oid,relowner,relacl,reloptions FROM pg_class WHERE oid='octopus_analytics.review_attempt_outcomes_v1'::regclass"
    psql_fixture -c 'GRANT SELECT ON octopus_analytics.review_attempt_outcomes_v1 TO PUBLIC'
  fi
  psql_fixture < update-review-attempt-outcomes.sql
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c CROSS JOIN outcomes_fresh f
    WHERE c.oid='octopus_analytics.review_attempt_outcomes_v1'::regclass
      AND c.relowner=f.relowner AND c.relacl IS NOT DISTINCT FROM f.relacl
      AND c.reloptions IS NOT DISTINCT FROM f.reloptions AND 'security_barrier=true'=ANY(c.reloptions)
      AND pg_get_viewdef(c.oid)=f.definition
      AND (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=f.columns)
    THEN RAISE EXCEPTION 'outcomes fresh/update definition, columns, owner, grants or barrier'; END IF;
  IF to_regclass('outcomes_previous') IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM pg_class c CROSS JOIN outcomes_previous p
      WHERE c.oid='octopus_analytics.review_attempt_outcomes_v1'::regclass AND c.oid=p.oid
        AND c.relowner=p.relowner AND c.relacl IS NOT DISTINCT FROM p.relacl
        AND c.reloptions IS NOT DISTINCT FROM p.reloptions)
      THEN RAISE EXCEPTION 'repeat outcomes update changed identity or privileges'; END IF;
  END IF;
END $$;
SQL
  check_outcomes
  printf 'PASS: outcomes update %s matches fresh install, retains contract/privileges and removes PUBLIC grants\n' "$iteration"
done
# Excluded columns must not be prerequisites, even when neither exists.
psql_fixture -c 'ALTER TABLE review_attempt_outcomes DROP COLUMN "generationAttempts", DROP COLUMN "resultArchiveId"'
psql_fixture < update-review-attempt-outcomes.sql
check_outcomes
psql_fixture <<'SQL'
ALTER TABLE review_attempt_outcomes ADD COLUMN "generationAttempts" integer NOT NULL DEFAULT 0, ADD COLUMN "resultArchiveId" text;
INSERT INTO review_attempt_outcomes
  ("organizationId","repositoryId","pullRequestId","requestVersion",kind,outcome,tries,"firstTriedAt")
SELECT 'one','outcomes-scale-missing-repo','outcomes-scale-pr-'||i,j,
  'substantive',CASE WHEN j=1 THEN 'published' END,j,timestamp '2026-10-17'
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,10) j;
ANALYZE review_attempt_outcomes;
SQL
printf '%s\n' 'PASS: outcomes excluded columns are not prerequisites'
check_outcomes
outcomes_plan=$(psql_fixture -qAt -c "SET ROLE octopus_analytics_reader; SET statement_timeout = '15s'" -c 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM octopus_analytics.review_attempt_outcomes_v1')
ANALYTICS_TEST_PLAN="$outcomes_plan" python3 - <<'PYTEST'
import json, os
p = json.loads(os.environ['ANALYTICS_TEST_PLAN'])[0]
assert p['Plan']['Actual Rows'] == 100042, p['Plan']['Actual Rows']
scans = []
def visit(n):
    if n.get('Relation Name') == 'review_attempt_outcomes':
        scans.append(n)
        assert n['Actual Loops'] == 1, 'repeated outcomes source scan'
    for child in n.get('Plans', []): visit(child)
visit(p['Plan'])
assert len(scans) == 1, 'expected one outcomes source scan'
assert p['Execution Time'] < 15000, p['Execution Time']
print(f"PASS: synthetic outcomes plan, 100042 rows, execution {p['Execution Time']} ms / 15000 ms timeout")
PYTEST
psql_fixture <<'SQL'
REVOKE SELECT ON outcome_cases FROM octopus_analytics_reader;
DROP TABLE outcome_cases,outcomes_fresh,outcomes_previous,outcomes_baseline,outcomes_source_baseline;
SQL

# GitHub connection cases use synthetic inputs and independent expected labels.
psql_fixture <<'SQL'
CREATE TABLE github_connection_cases (
  name text PRIMARY KEY, organization_id text DEFAULT 'one',
  action text NOT NULL DEFAULT 'integration.install_failed',
  metadata json NOT NULL DEFAULT '{"provider":"github"}',
  expected_step text DEFAULT 'failed', expected_reason text DEFAULT 'not_recorded',
  expected_error text NOT NULL DEFAULT 'none', expected_page text NOT NULL DEFAULT 'not_applicable'
);
INSERT INTO github_connection_cases
  (name,action,metadata,expected_step,expected_reason,expected_page) VALUES
  ('github_started_mapping','integration.install_started','{"provider":"github","returnTo":"/dashboard"}','started','none','dashboard'),
  ('github_connected_mapping','integration.connected','{"provider":"github"}','connected','none','not_applicable'),
  ('github_failed_mapping','integration.install_failed','{"provider":"github","reason":"github_authorization_failed"}','failed','github_authorization_failed','not_applicable'),
  ('github_pending_approval_mapping','integration.install_failed','{"provider":"github","reason":"installation_pending_approval"}','pending_approval','installation_pending_approval','not_applicable');
INSERT INTO github_connection_cases (name,metadata,expected_step,expected_reason)
SELECT 'github_reason_allowlist['||reason||']', json_build_object('provider','github','reason',reason),
  CASE WHEN reason='installation_pending_approval' THEN 'pending_approval' ELSE 'failed' END, reason
FROM (VALUES ('installation_pending_approval'),('github_authorization_denied'),('installation_already_bound'),
  ('not_a_member'),('invalid_state_malformed'),('invalid_state_bad_signature'),('invalid_state_expired'),
  ('state_user_mismatch'),('state_browser_mismatch'),('replay_detected'),('state_store_unavailable'),
  ('github_verification_not_configured'),('github_authorization_failed'),('installation_not_accessible'),
  ('invalid_installation_id'),('no_org_selected')) r(reason);
INSERT INTO github_connection_cases (name,metadata) VALUES
  ('github_reason_not_recorded[missing]','{"provider":"github"}'),
  ('github_reason_not_recorded[json_null]','{"provider":"github","reason":null}');
INSERT INTO github_connection_cases (name,metadata,expected_reason)
SELECT 'github_reason_other['||label||']',
  json_build_object('provider','github','reason',value), 'other'
FROM (VALUES ('empty','""'::json),('unknown','"synthetic-unknown"'),('number','7'),
  ('boolean','true'),('object','{}'),('array','[]')) r(label,value);
INSERT INTO github_connection_cases
  (name,action,metadata,expected_step,expected_reason,expected_page) VALUES
  ('github_nonfailed_metadata_ignored[started]','integration.install_started',
    '{"provider":"github","reason":"installation_pending_approval","githubError":"access_denied","returnTo":"/dashboard"}','started','none','dashboard'),
  ('github_nonfailed_metadata_ignored[connected]','integration.connected',
    '{"provider":"github","reason":"installation_pending_approval","githubError":"access_denied","returnTo":"/dashboard"}','connected','none','not_applicable');
INSERT INTO github_connection_cases (name,metadata,expected_error)
SELECT 'github_error_mapping['||label||']',json_build_object('provider','github','githubError',value),expected
FROM (VALUES ('access_denied','access_denied'::text,'access_denied'),('unknown','synthetic-unknown','other'),
  ('empty','','other'),('json_null',NULL,'none')) e(label,value,expected);
INSERT INTO github_connection_cases (name) VALUES ('github_error_mapping[missing]');
INSERT INTO github_connection_cases
  (name,action,metadata,expected_step,expected_reason,expected_page)
SELECT 'github_start_page_mapping['||label||']','integration.install_started',
  json_build_object('provider','github','returnTo',value),'started','none',expected
FROM (VALUES ('dashboard','/dashboard'::text,'dashboard'),('repositories','/repositories','repositories'),
  ('settings_integrations','/settings/integrations','settings_integrations'),
  ('query_string','/repositories?synthetic=1','other'),('unknown','/synthetic','other'),
  ('empty','','other'),('json_null',NULL,'not_recorded')) p(label,value,expected);
INSERT INTO github_connection_cases
  (name,action,expected_step,expected_reason,expected_page)
VALUES ('github_start_page_mapping[missing]','integration.install_started','started','none','not_recorded');
INSERT INTO github_connection_cases (name,action,metadata,expected_step,expected_reason) VALUES
  ('github_start_page_not_applicable[failed]','integration.install_failed',
    '{"provider":"github","returnTo":"/dashboard"}','failed','not_recorded'),
  ('github_start_page_not_applicable[pending_approval]','integration.install_failed',
    '{"provider":"github","returnTo":"/dashboard","reason":"installation_pending_approval"}','pending_approval','installation_pending_approval'),
  ('github_start_page_not_applicable[connected]','integration.connected',
    '{"provider":"github","returnTo":"/dashboard"}','connected','none');
INSERT INTO github_connection_cases (name,action,metadata,expected_step)
SELECT 'github_provider_filter['||label||']','integration.connected',json_build_object('provider',value),NULL
FROM (VALUES ('jira','jira'::text),('linear','linear'),('unknown','synthetic-unknown'),
  ('json_null',NULL)) p(label,value);
INSERT INTO github_connection_cases (name,metadata,expected_step)
VALUES ('github_provider_filter[missing]','{}',NULL);
INSERT INTO github_connection_cases (name,action,expected_step)
VALUES ('github_action_filter','repo.discovered',NULL);
INSERT INTO github_connection_cases (name,organization_id,expected_step) VALUES
  ('github_missing_organization_excluded',NULL,NULL),
  ('github_unknown_organization_excluded','github-nonexistent-organization',NULL),
  ('github_existing_organization_included[soft_deleted]','deleted','failed'),
  ('github_existing_organization_included[banned]','banned','failed'),
  ('github_existing_organization_included[nonstandard]','nonstandard','failed');
INSERT INTO github_connection_cases (name,metadata,expected_step)
SELECT 'github_nonobject_metadata_excluded['||label||']',value,NULL
FROM (VALUES ('array','[{"provider":"github"}]'::json),('string','"github"'),
  ('number','1'),('boolean','true'),('json_null','null')) m(label,value);
INSERT INTO github_connection_cases (name,metadata,expected_step) VALUES
  ('github_json_unrepresentable_values_excluded[nul]','{"provider":"github","ignored":"\u0000"}',NULL),
  ('github_json_unrepresentable_values_excluded[oversized_number]','{"provider":"github","ignored":1e1000000}',NULL);
-- The view must retain repeated starts even when org, metadata and time coincide.
INSERT INTO github_connection_cases (name,action,metadata,expected_step,expected_reason,expected_page)
SELECT 'github_repeated_started_entry',action,metadata,expected_step,expected_reason,expected_page
FROM github_connection_cases WHERE name='github_started_mapping';
INSERT INTO audit_logs
  (id,"organizationId",action,metadata,"createdAt","actorId","actorEmail","ipAddress","userAgent","targetType","targetId")
SELECT name,organization_id,action,
  CASE WHEN metadata::text IS JSON OBJECT AND pg_input_is_valid(metadata::text,'jsonb')
    THEN (metadata::text::jsonb || '{"installationId":"synthetic-not-exported"}')::json
    ELSE metadata END,
  timestamp '2026-10-17 01:02:03.456','synthetic-not-exported','synthetic-not-exported',
  'synthetic-not-exported','synthetic-not-exported','synthetic-not-exported','synthetic-not-exported'
FROM github_connection_cases;
CREATE TABLE github_connections_fresh AS
SELECT pg_get_viewdef(c.oid) AS definition,c.relowner,c.relacl,c.reloptions,
  (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
FROM pg_class c WHERE c.oid='octopus_analytics.github_connection_steps_v1'::regclass;
-- Only expected synthetic results are granted; the source itself remains denied.
GRANT SELECT ON github_connection_cases TO octopus_analytics_reader;
SQL
check_github_connections() {
  psql_fixture <<'SQL'
SET ROLE octopus_analytics_reader;
DO $$
DECLARE test_case record; actual record;
BEGIN
  IF (SELECT array_agg(column_name::text ORDER BY ordinal_position)
    FROM information_schema.columns WHERE table_schema='octopus_analytics'
      AND table_name='github_connection_steps_v1') IS DISTINCT FROM
    ARRAY['audit_entry_id','organization_id','step','reason','github_error','start_page','recorded_at']
    THEN RAISE EXCEPTION 'github_column_contract'; END IF;
  FOR test_case IN SELECT * FROM public.github_connection_cases ORDER BY name LOOP
    SELECT * INTO actual FROM octopus_analytics.github_connection_steps_v1
      WHERE audit_entry_id='octopus:audit:'||test_case.name;
    IF test_case.expected_step IS NULL THEN
      IF FOUND THEN RAISE EXCEPTION '%: excluded row present',test_case.name; END IF;
    ELSIF NOT FOUND OR actual.organization_id IS DISTINCT FROM 'octopus:org:'||test_case.organization_id
      OR actual.step IS DISTINCT FROM test_case.expected_step
      OR actual.reason IS DISTINCT FROM test_case.expected_reason
      OR actual.github_error IS DISTINCT FROM test_case.expected_error
      OR actual.start_page IS DISTINCT FROM test_case.expected_page
      OR actual.recorded_at IS DISTINCT FROM timestamp '2026-10-17 01:02:03.456' THEN
      RAISE EXCEPTION '%: projection mismatch',test_case.name;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM octopus_analytics.github_connection_steps_v1)
      <> (SELECT count(*) FROM public.github_connection_cases WHERE expected_step IS NOT NULL)
    OR (SELECT count(DISTINCT audit_entry_id) FROM octopus_analytics.github_connection_steps_v1)
      <> (SELECT count(*) FROM public.github_connection_cases WHERE expected_step IS NOT NULL)
    THEN RAISE EXCEPTION 'github_row_grain_and_prefixes'; END IF;
  IF EXISTS (SELECT FROM octopus_analytics.github_connection_steps_v1
    WHERE step IS NULL OR step NOT IN ('started','pending_approval','failed','connected')
      OR reason IS NULL OR reason NOT IN (
        'installation_pending_approval','github_authorization_denied','installation_already_bound','not_a_member',
        'invalid_state_malformed','invalid_state_bad_signature','invalid_state_expired',
        'state_user_mismatch','state_browser_mismatch','replay_detected','state_store_unavailable',
        'github_verification_not_configured','github_authorization_failed','installation_not_accessible',
        'invalid_installation_id','no_org_selected','none','not_recorded','other')
      OR github_error IS NULL OR github_error NOT IN ('access_denied','other','none')
      OR start_page IS NULL OR start_page NOT IN
        ('dashboard','repositories','settings_integrations','other','not_recorded','not_applicable'))
    THEN RAISE EXCEPTION 'github_label_allowlists'; END IF;
  BEGIN PERFORM id FROM public.audit_logs; RAISE EXCEPTION 'github_reader_source_select_denied'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE public.audit_logs SET action='synthetic'; RAISE EXCEPTION 'github_reader_source_write_denied'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_table_privilege(current_user,'octopus_analytics.github_connection_steps_v1','INSERT,UPDATE,DELETE')
    THEN RAISE EXCEPTION 'github_reader_view_write_denied: write privilege present'; END IF;
  BEGIN UPDATE octopus_analytics.github_connection_steps_v1 SET recorded_at=now(); RAISE EXCEPTION 'github_reader_view_write_denied'; EXCEPTION WHEN insufficient_privilege OR object_not_in_prerequisite_state THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT array_agg(format_type(a.atttypid,a.atttypmod) ORDER BY a.attnum)
    FROM pg_attribute a WHERE a.attrelid='octopus_analytics.github_connection_steps_v1'::regclass
      AND a.attnum>0 AND NOT a.attisdropped) IS DISTINCT FROM
    ARRAY['text','text','text','text','text','text','timestamp(3) without time zone']
    THEN RAISE EXCEPTION 'github_column_types_and_timestamp'; END IF;
  IF EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.oid IN ('octopus_analytics.github_connection_steps_v1'::regclass,'public.audit_logs'::regclass) AND a.grantee=0)
    OR EXISTS (SELECT FROM pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE att.attrelid IN ('octopus_analytics.github_connection_steps_v1'::regclass,'public.audit_logs'::regclass) AND a.grantee=0)
    OR EXISTS (SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
      WHERE n.nspname='octopus_analytics' AND a.grantee=0)
    THEN RAISE EXCEPTION 'github_public_access_denied'; END IF;
END $$;
SQL
}
check_github_connections
printf '%s\n' 'PASS: github fresh JSON mapping cases, reader SELECT, seven-column contract/types, row grain, label allowlists, source/write denials and PUBLIC denial'
psql_fixture <<'SQL'
DROP VIEW octopus_analytics.github_connection_steps_v1;
CREATE TABLE github_connections_baseline AS
SELECT c.oid,c.relname,c.relowner,c.relacl,c.reloptions,pg_get_viewdef(c.oid) AS definition
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='octopus_analytics' AND c.relkind='v';
CREATE TABLE github_connections_source_baseline AS
SELECT a.attnum,a.attname,a.atttypid,a.atttypmod,a.attnotnull
FROM pg_attribute a WHERE a.attrelid='public.audit_logs'::regclass AND a.attnum>0 AND NOT a.attisdropped;
SQL
for prerequisite in schema role view table source_kind id organizationId action metadata createdAt target; do
  case "$prerequisite" in
    schema) setup='ALTER SCHEMA octopus_analytics RENAME TO github_saved_schema;'; message='Analytics schema missing;' ;;
    role) setup='ALTER ROLE octopus_analytics_reader RENAME TO github_saved_role;'; message='Analytics reader role missing;' ;;
    view) setup='ALTER VIEW octopus_analytics.organizations_v1 RENAME TO github_saved_view;'; message='Analytics organizations_v1 view missing;' ;;
    table) setup='ALTER TABLE public.audit_logs RENAME TO github_saved_table;'; message='Source table public.audit_logs missing;' ;;
    source_kind) setup='ALTER TABLE public.audit_logs RENAME TO github_saved_table; CREATE VIEW public.audit_logs AS SELECT * FROM public.github_saved_table;'; message='Source table public.audit_logs missing;' ;;
    target) setup='CREATE TABLE octopus_analytics.github_connection_steps_v1 (id int);'; message='Analytics github_connection_steps_v1 already exists and is not a view;' ;;
    *) setup="ALTER TABLE public.audit_logs RENAME COLUMN \"$prerequisite\" TO github_saved_column;"
       message="Source column public.audit_logs.\"$prerequisite\" missing;" ;;
  esac
  if output=$({ printf 'BEGIN;\n%s\n' "$setup"; cat update-github-connection-steps.sql; } | psql_fixture 2>&1); then
    echo "GitHub update unexpectedly accepted missing/invalid $prerequisite" >&2; exit 1
  fi
  [[ "$output" == *"$message"* ]] || { echo 'Expected GitHub refusal message not found' >&2; exit 1; }
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF to_regclass('octopus_analytics.github_connection_steps_v1') IS NOT NULL
    OR to_regnamespace('octopus_analytics') IS NULL
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='octopus_analytics_reader')
    OR EXISTS (SELECT FROM github_connections_baseline b LEFT JOIN pg_class c ON c.oid=b.oid
      WHERE c.oid IS NULL OR c.relname IS DISTINCT FROM b.relname OR c.relowner IS DISTINCT FROM b.relowner
        OR c.relacl IS DISTINCT FROM b.relacl OR c.reloptions IS DISTINCT FROM b.reloptions
        OR pg_get_viewdef(c.oid) IS DISTINCT FROM b.definition)
    OR EXISTS (SELECT FROM github_connections_source_baseline b LEFT JOIN pg_attribute a
      ON a.attrelid='public.audit_logs'::regclass AND a.attnum=b.attnum
      WHERE a.attname IS DISTINCT FROM b.attname OR a.atttypid IS DISTINCT FROM b.atttypid
        OR a.atttypmod IS DISTINCT FROM b.atttypmod OR a.attnotnull IS DISTINCT FROM b.attnotnull)
    THEN RAISE EXCEPTION 'github_update_prerequisite_failure: installed objects changed'; END IF;
END $$;
SQL
  printf 'PASS: github_update_prerequisite_failure[%s] stops and rolls back\n' "$prerequisite"
done
for iteration in 1 2; do
  if [[ "$iteration" == 2 ]]; then
    psql_fixture -c "CREATE TABLE github_connections_previous AS SELECT oid,relowner,relacl,reloptions FROM pg_class WHERE oid='octopus_analytics.github_connection_steps_v1'::regclass"
    psql_fixture -c 'GRANT SELECT ON octopus_analytics.github_connection_steps_v1 TO PUBLIC'
  fi
  psql_fixture < update-github-connection-steps.sql
  psql_fixture <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c CROSS JOIN github_connections_fresh f
    WHERE c.oid='octopus_analytics.github_connection_steps_v1'::regclass
      AND c.relowner=f.relowner AND c.relacl IS NOT DISTINCT FROM f.relacl
      AND c.reloptions IS NOT DISTINCT FROM f.reloptions AND 'security_barrier=true'=ANY(c.reloptions)
      AND pg_get_viewdef(c.oid)=f.definition
      AND (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attcollation) ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=f.columns)
    THEN RAISE EXCEPTION 'github_fresh_update_parity'; END IF;
  IF to_regclass('github_connections_previous') IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM pg_class c CROSS JOIN github_connections_previous p
      WHERE c.oid='octopus_analytics.github_connection_steps_v1'::regclass AND c.oid=p.oid
        AND c.relowner=p.relowner AND c.relacl IS NOT DISTINCT FROM p.relacl
        AND c.reloptions IS NOT DISTINCT FROM p.reloptions)
      THEN RAISE EXCEPTION 'github_repeat_update_preserves_identity'; END IF;
  END IF;
END $$;
SQL
  check_github_connections
  printf 'PASS: github update %s matches fresh install, retains identity/owner/barrier/grants and removes PUBLIC grants\n' "$iteration"
done
# The seven excluded columns must never become update prerequisites.
psql_fixture <<'SQL'
ALTER TABLE audit_logs DROP COLUMN category, DROP COLUMN "actorId", DROP COLUMN "actorEmail",
  DROP COLUMN "ipAddress", DROP COLUMN "userAgent", DROP COLUMN "targetType", DROP COLUMN "targetId";
SQL
psql_fixture < update-github-connection-steps.sql
check_github_connections
printf '%s\n' 'PASS: github_excluded_columns_not_prerequisites'
# JSON-only values have already been checked as excluded. Remove just those rows
# before changing this disposable source to JSONB, which cannot store them.
psql_fixture <<'SQL'
CREATE TABLE github_connections_json_results AS
SELECT * FROM octopus_analytics.github_connection_steps_v1;
DELETE FROM audit_logs WHERE NOT pg_input_is_valid(metadata::text,'jsonb');
DROP VIEW octopus_analytics.github_connection_steps_v1;
ALTER TABLE audit_logs ALTER COLUMN metadata TYPE jsonb USING metadata::text::jsonb;
SQL
psql_fixture < update-github-connection-steps.sql
check_github_connections
psql_fixture <<'SQL'
DO $$ BEGIN
  IF EXISTS (
    (SELECT * FROM octopus_analytics.github_connection_steps_v1 EXCEPT ALL SELECT * FROM github_connections_json_results)
    UNION ALL
    (SELECT * FROM github_connections_json_results EXCEPT ALL SELECT * FROM octopus_analytics.github_connection_steps_v1)
  ) THEN RAISE EXCEPTION 'github_json_storage_parity'; END IF;
END $$;
SQL
printf '%s\n' 'PASS: github_json_storage_parity[json,jsonb], including safe exclusion of JSON-only NUL and oversized-number values'
# Match the outcomes scale fixture exactly: keep 42 validated functional rows,
# then add 10,000 organisations x 10 entries, for 100,042 total source/output rows.
psql_fixture <<'SQL'
DELETE FROM audit_logs WHERE id NOT IN (
  SELECT name FROM github_connection_cases WHERE expected_step IS NOT NULL ORDER BY name LIMIT 42
);
INSERT INTO audit_logs (id,"organizationId",action,metadata,"createdAt")
SELECT 'github-scale-'||i||'-'||j,'scale-'||i,
  CASE j%4 WHEN 0 THEN 'integration.install_started' WHEN 1 THEN 'integration.connected'
    ELSE 'integration.install_failed' END,
  jsonb_build_object('provider','github','returnTo','/dashboard','reason',
    CASE WHEN j%4=2 THEN 'installation_pending_approval' ELSE 'github_authorization_failed' END),
  timestamp '2026-10-17 01:02:03.456'
FROM generate_series(1,10000) i CROSS JOIN generate_series(1,10) j;
ANALYZE audit_logs;
SET ROLE octopus_analytics_reader;
DO $$ BEGIN
  IF (SELECT count(*) FROM octopus_analytics.github_connection_steps_v1) <> 100042
    OR (SELECT count(*) FROM octopus_analytics.github_connection_steps_v1
    WHERE audit_entry_id LIKE 'octopus:audit:github-scale-%') <> 100000
    OR (SELECT count(DISTINCT audit_entry_id) FROM octopus_analytics.github_connection_steps_v1
      WHERE audit_entry_id LIKE 'octopus:audit:github-scale-%') <> 100000
    OR EXISTS (SELECT FROM octopus_analytics.github_connection_steps_v1
      WHERE audit_entry_id LIKE 'octopus:audit:github-scale-%' GROUP BY step
      HAVING count(*) <> CASE WHEN step IN ('connected','pending_approval') THEN 30000 ELSE 20000 END)
    THEN RAISE EXCEPTION 'github_scale_projection: cardinality or steps'; END IF;
END $$;
RESET ROLE;
SQL
github_connections_plan=$(psql_fixture -qAt -c "SET ROLE octopus_analytics_reader; SET statement_timeout = '15s'" -c 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM octopus_analytics.github_connection_steps_v1')
ANALYTICS_TEST_PLAN="$github_connections_plan" python3 - <<'PYTEST'
import json, os
p = json.loads(os.environ['ANALYTICS_TEST_PLAN'])[0]
assert p['Plan']['Actual Rows'] == 100042, p['Plan']['Actual Rows']
scans = []
def visit(n, workers=0):
    workers = n.get('Workers Planned', workers)
    if n.get('Relation Name') == 'audit_logs':
        scans.append(n)
        # A parallel scan reports one loop per participating worker/leader.
        allowed_loops = workers + 1 if n.get('Parallel Aware') else 1
        assert n['Actual Loops'] <= allowed_loops, 'repeated audit source scan'
    if n.get('Parent Relationship') == 'SubPlan':
        assert n['Actual Loops'] <= 1, 'per-entry subplan'
    for child in n.get('Plans', []):
        visit(child, workers)
visit(p['Plan'])
assert len(scans) == 1, 'expected one audit source scan'
assert p['Execution Time'] < 15000, p['Execution Time']
print(f"PASS: github_scale_projection, 100042 rows, execution {p['Execution Time']} ms / 15000 ms timeout")
PYTEST
psql_fixture <<'SQL'
REVOKE SELECT ON github_connection_cases FROM octopus_analytics_reader;
DROP TABLE github_connection_cases,github_connections_fresh,github_connections_previous,
  github_connections_baseline,github_connections_source_baseline,github_connections_json_results;
SQL
