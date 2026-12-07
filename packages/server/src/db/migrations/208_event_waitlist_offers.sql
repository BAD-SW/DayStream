-- Spec 51, gap 6, stage 5b (criterion 18; design 6.10): waiting-list offers.
-- On a paid event the next person is offered a place that opens and it is held for them for the
-- event's offer hold; on a free event they are given it at once. The waiting-list entry keeps how
-- many people it is for.
BEGIN;
ALTER TABLE evt_events
  ADD COLUMN IF NOT EXISTS offer_hold_hours INTEGER NOT NULL DEFAULT 4;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_offer_hold_hours_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_offer_hold_hours_check CHECK (offer_hold_hours BETWEEN 1 AND 168);
ALTER TABLE evt_waitlist
  ADD COLUMN IF NOT EXISTS group_size INTEGER NOT NULL DEFAULT 1;
ALTER TABLE evt_waitlist DROP CONSTRAINT IF EXISTS evt_waitlist_group_size_check;
ALTER TABLE evt_waitlist ADD CONSTRAINT evt_waitlist_group_size_check CHECK (group_size BETWEEN 1 AND 20);
-- Offers that are live are looked up by event and end time.
CREATE INDEX IF NOT EXISTS idx_evt_waitlist_offers ON evt_waitlist(event_id, expires_at) WHERE status = 'notified';
-- Every 15 minutes: offers not taken in time expire and the places are offered to the next people.
INSERT INTO sys_scheduled_jobs (scope_level, business_id, tenant_id, job_type, schedule_time, schedule_timezone, frequency, enabled, next_run_at)
VALUES ('platform', NULL, NULL, 'event_waitlist_offers', '00:00', 'UTC', 'every_15min', true, NOW())
ON CONFLICT (job_type) WHERE scope_level = 'platform' DO NOTHING;
COMMIT;
