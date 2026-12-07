-- Spec 51, gap 6, part 5c (owner, Dec 2026): nobody is marked a no-show automatically. As with an
-- appointment, staff press No-show for a person who did not check in once the event has ended, and choose
-- then whether to charge the no-show fee. The no-show job is removed; places it left "due" are left
-- marked without a fee decision.
BEGIN;
DELETE FROM sys_scheduled_jobs WHERE job_type = 'event_no_shows';
UPDATE evt_registrations SET no_show_fee_status = NULL WHERE no_show_fee_status = 'due';
ALTER TABLE evt_registrations DROP CONSTRAINT IF EXISTS evt_registrations_no_show_fee_status_check;
ALTER TABLE evt_registrations ADD CONSTRAINT evt_registrations_no_show_fee_status_check
  CHECK (no_show_fee_status IS NULL OR no_show_fee_status IN ('charged', 'unpaid', 'waived'));
COMMIT;
