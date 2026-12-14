-- Eligible organisations by signup source, one row per channel.
-- Fixed UTC cohort window; change both dates together for a reproducible report.
WITH params AS (
  SELECT toDateTime('2026-01-01 00:00:00', 'UTC') AS cohort_start,
         toDateTime('2026-12-14 00:00:00', 'UTC') AS cutoff
),
classified AS (
  SELECT o.organization_id,
    CASE
      WHEN s.organization_id = '' THEN 'not_recorded'
      WHEN s.utm_medium IN ('cpc', 'ppc', 'paid', 'paid_search', 'paid_social', 'display') THEN 'paid'
      WHEN s.referrer_host IN ('chatgpt.com', 'l.meta.ai', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com') THEN 'ai_assistant'
      WHEN match(s.referrer_host, '(^|\\.)google\\.[a-z]{2,}(\\.[a-z]{2,})?$')
        OR match(s.referrer_host, '(^|\\.)yandex\\.[a-z]{2,}(\\.[a-z]{2,})?$')
        OR s.referrer_host IN ('bing.com', 'duckduckgo.com', 'ecosia.org') THEN 'search'
      WHEN s.referrer_host = 'github.com' THEN 'github'
      WHEN s.referrer_host IS NOT NULL THEN 'other_referral'
      WHEN s.utm_source IS NOT NULL OR s.utm_campaign IS NOT NULL THEN 'tagged_other'
      WHEN s.source_status = 'none_seen' THEN 'no_source_seen'
      WHEN s.source_status IN ('not_recorded', 'no_creator') OR s.organization_id IS NULL THEN 'not_recorded'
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
