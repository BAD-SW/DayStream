-- Spec 51, gap 6, part 5c (owner, Dec 2026): a late-cancel fee needs a Reservation Payment Rule that takes a
-- card (a card held, or the fee charged at reservation); "Not required for reservation" has no way to charge it.
BEGIN;
UPDATE evt_events SET late_cancel_fee_cents = NULL, late_cancel_hours = NULL
 WHERE late_cancel_fee_cents IS NOT NULL AND payment_rule = 'no_card';
COMMIT;
