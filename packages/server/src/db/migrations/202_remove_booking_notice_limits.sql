-- Spec 51, gap 21 (owner, 3 Dec 2026): no minimum notice and no limit on how far ahead a customer
-- can book online. The two service settings (default 2 hours and 30 days) were never on a screen in
-- use; every service of the real businesses had the defaults. A customer can now book any free time
-- from now on, like staff.
BEGIN;
ALTER TABLE svc_services
  DROP COLUMN IF EXISTS min_advance_booking_hours,
  DROP COLUMN IF EXISTS max_advance_booking_days;
COMMIT;
