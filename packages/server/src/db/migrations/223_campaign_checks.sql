-- Phase 43 part 5 (owner, 8 Dec 2026): a send that reaches nobody is not recorded as a run; the campaign keeps when
-- it last checked instead. Recurring campaigns run at most every 15 minutes.
BEGIN;
ALTER TABLE cmp_campaigns ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;

-- Empty sends already recorded (nobody matched, nothing prepared) go; the time of the latest is kept as the check.
UPDATE cmp_campaigns m SET last_checked_at = e.latest
  FROM (SELECT campaign_id, max(started_at) AS latest FROM cmp_runs r
         WHERE r.matched = 0 AND NOT EXISTS (SELECT 1 FROM cmp_deliveries d WHERE d.run_id = r.id) GROUP BY campaign_id) e
 WHERE e.campaign_id = m.id;
DELETE FROM cmp_runs r WHERE r.matched = 0 AND r.status <> 'running' AND NOT EXISTS (SELECT 1 FROM cmp_deliveries d WHERE d.run_id = r.id);

-- The 15-minute minimum for campaigns already scheduled more often.
UPDATE cmp_campaigns SET every_value = 15, updated_at = NOW() WHERE every_unit = 'minutes' AND every_value < 15;
ALTER TABLE cmp_campaigns DROP CONSTRAINT IF EXISTS cmp_campaigns_every_minimum;
ALTER TABLE cmp_campaigns ADD CONSTRAINT cmp_campaigns_every_minimum CHECK (every_unit IS DISTINCT FROM 'minutes' OR every_value >= 15);
COMMIT;
