-- Spec 51, gap 6, part 5b-2 (owner, Dec 2026): a paid event always has registration and check-in; a free
-- event may have both, either or neither. Checking in someone whose registration fee is still to pay opens
-- Checkout, and paying it checks them in.
BEGIN;
UPDATE evt_events SET registration_required = true, check_in_required = true
 WHERE is_free = false AND (registration_required = false OR check_in_required = false);
-- Checkout opened from Check in: once the fee is paid the person is checked in (Pay now leaves it false).
ALTER TABLE evt_registrations ADD COLUMN IF NOT EXISTS check_in_on_payment BOOLEAN NOT NULL DEFAULT false;
COMMIT;
