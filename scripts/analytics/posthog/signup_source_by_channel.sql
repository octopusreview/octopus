-- Eligible organisations by signup source channel
-- Metric dictionary: docs/metric-dictionary.md
-- Language: PostHog HogQL. Cutoff: the most recent Monday 00:00 UTC.
-- To reproduce a documented result, replace the cutoff expression with that date.
-- Grain: one row per observed channel, with each eligible organisation counted once.
-- Check: sum channel counts and compare with eligible organisations in the window.
WITH params AS (
  -- Set cohort_start to the first full UTC day after the release.
  SELECT toDateTime('2026-12-15 00:00:00', 'UTC') AS cohort_start,
         toDateTime(toStartOfWeek(now(), 1), 'UTC') AS cutoff
),
classified AS (
  SELECT o.organization_id,
    CASE
      WHEN s.organization_id = '' THEN 'not_recorded'
      WHEN s.utm_medium IN ('cpc', 'ppc', 'paid', 'paid_search', 'paid_social', 'display') THEN 'paid'
      WHEN match(coalesce(s.referrer_host, ''), '(^|\\.)(chatgpt\\.com|chat\\.openai\\.com|l\\.meta\\.ai|perplexity\\.ai|claude\\.ai|gemini\\.google\\.com|copilot\\.microsoft\\.com)$') THEN 'ai_assistant'
      WHEN match(coalesce(s.referrer_host, ''), '^(www\\.)?(google|yandex)\\.[a-z]{2,}(\\.[a-z]{2,})?$')
        OR match(coalesce(s.referrer_host, ''), '(^|\\.)(bing\\.com|duckduckgo\\.com|ecosia\\.org)$') THEN 'search'
      WHEN match(coalesce(s.referrer_host, ''), '(^|\\.)github\\.com$') THEN 'github'
      WHEN coalesce(s.referrer_host, '') != '' THEN 'other_referral'
      WHEN coalesce(s.utm_source, '') != '' OR coalesce(s.utm_campaign, '') != '' THEN 'tagged_other'
      WHEN s.source_status = 'none_seen' THEN 'no_source_seen'
      WHEN s.source_status IN ('not_recorded', 'no_creator') THEN 'not_recorded'
      ELSE 'other'
    END AS channel
  FROM octopus_analyticspostgres_organizations_v1 o
  CROSS JOIN params p
  LEFT JOIN octopus_analyticspostgres_organization_signup_source_v1 s ON s.organization_id = o.organization_id
  WHERE o.provisional_eligible AND o.created_at >= p.cohort_start AND o.created_at < p.cutoff
)
SELECT channel, count() AS organisations
FROM classified
GROUP BY channel
ORDER BY organisations DESC, channel
