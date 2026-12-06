-- Spec 51, gap 6, part 5c (criterion 19; design 6.10): late-cancel and no-show fees set on each event,
-- like a service variant's no-show fee, so a business applies them to some events and not others.
BEGIN;
-- 1. The fees of the event (cents, fixed amounts; null: none). The late-cancel fee applies from
--    late_cancel_hours before the start.
ALTER TABLE evt_events
  ADD COLUMN IF NOT EXISTS late_cancel_fee_cents INTEGER,
  ADD COLUMN IF NOT EXISTS late_cancel_hours INTEGER,
  ADD COLUMN IF NOT EXISTS no_show_fee_cents INTEGER;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_late_cancel_fee_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_late_cancel_fee_check
  CHECK ((late_cancel_fee_cents IS NULL OR late_cancel_fee_cents > 0) AND (late_cancel_hours IS NULL OR late_cancel_hours BETWEEN 1 AND 720)
         AND (late_cancel_fee_cents IS NULL OR late_cancel_hours IS NOT NULL));
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_no_show_fee_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_no_show_fee_check CHECK (no_show_fee_cents IS NULL OR no_show_fee_cents > 0);
-- 2. What a registration was charged or kept:
--    late_cancel_fee_cents  kept from the refund, or charged when nothing was paid
--    fee_order_id           the order of a fee charged (late-cancel or no-show)
--    no_show_fee_status     due (staff to charge or waive), charged, unpaid (an open order), waived
ALTER TABLE evt_registrations
  ADD COLUMN IF NOT EXISTS late_cancel_fee_cents INTEGER,
  ADD COLUMN IF NOT EXISTS fee_order_id UUID REFERENCES fin_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS no_show_fee_status VARCHAR(10);
ALTER TABLE evt_registrations DROP CONSTRAINT IF EXISTS evt_registrations_no_show_fee_status_check;
ALTER TABLE evt_registrations ADD CONSTRAINT evt_registrations_no_show_fee_status_check
  CHECK (no_show_fee_status IS NULL OR no_show_fee_status IN ('due', 'charged', 'unpaid', 'waived'));
-- 3. Every 15 minutes: the people not checked in at an event with check-in that has ended are no-shows.
INSERT INTO sys_scheduled_jobs (scope_level, business_id, tenant_id, job_type, schedule_time, schedule_timezone, frequency, enabled, next_run_at)
VALUES ('platform', NULL, NULL, 'event_no_shows', '00:00', 'UTC', 'every_15min', true, NOW())
ON CONFLICT (job_type) WHERE scope_level = 'platform' DO NOTHING;
COMMIT;
