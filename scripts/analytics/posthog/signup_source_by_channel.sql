-- Eligible organisations by recorded signup source. Missing capture is unknown.
SELECT coalesce(s.source, 'unknown') AS channel, count() AS eligible_signups
FROM octopus_analyticspostgres_organizations_v1 o
LEFT JOIN octopus_analyticspostgres_organization_signup_source_v1 s ON s.organization_id = o.organization_id
WHERE o.provisional_eligible
GROUP BY channel
ORDER BY eligible_signups DESC, channel
