-- Phase 43 part 5 (design 3): campaigns are sent at their own times by one platform job that runs every minute.
-- The old business "Campaigns" process (campaign_dispatch, a placeholder that never sent anything) goes; each
-- business keeps a switch for campaign sending in general (sys_business_configurations 'campaigns.sending').
BEGIN;

-- 1. The scheduler learns "every minute".
ALTER TABLE sys_scheduled_jobs DROP CONSTRAINT IF EXISTS scheduled_jobs_frequency_check;
ALTER TABLE sys_scheduled_jobs ADD CONSTRAINT scheduled_jobs_frequency_check
  CHECK (frequency IN ('every_minute', 'every_15min', 'hourly', 'daily', 'weekly', 'monthly'));

-- 2. The old per-business process and its history go (its job only logged a line).
DELETE FROM sys_scheduled_jobs WHERE job_type = 'campaign_dispatch';

-- 3. One platform job: every campaign due is run, and deliveries are sent within each business's pace.
INSERT INTO sys_scheduled_jobs
  (scope_level, business_id, tenant_id, job_type, schedule_time, schedule_timezone, frequency, enabled, next_run_at)
VALUES ('platform', NULL, NULL, 'campaign_runs', '00:00', 'UTC', 'every_minute', true, NOW())
ON CONFLICT (job_type) WHERE scope_level = 'platform' DO NOTHING;

-- 4. A delivery not sent because its channel is not connected yet (SMS, WhatsApp and post until part 7), its
--    template version is missing, or the customer can no longer be reached, is recorded as skipped with why.
ALTER TABLE cmp_deliveries DROP CONSTRAINT IF EXISTS cmp_deliveries_status_check;
ALTER TABLE cmp_deliveries ADD CONSTRAINT cmp_deliveries_status_check
  CHECK (status IN ('pending', 'sent', 'delivered', 'failed', 'bounced', 'produced', 'skipped'));
ALTER TABLE cmp_runs ADD COLUMN IF NOT EXISTS skipped INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_cmp_deliveries_pending ON cmp_deliveries (business_id, created_at) WHERE status = 'pending';

COMMIT;
