-- Spec 51, gap 6, part 5c (owner, Dec 2026): the late-cancel and no-show fees are for paid events only, and
-- the no-show fee only for a paid event whose Reservation Payment Rule takes a card without charging it
-- (card_required): the person paid nothing up front and their card is held.
BEGIN;
UPDATE evt_events SET late_cancel_fee_cents = NULL, late_cancel_hours = NULL, no_show_fee_cents = NULL
 WHERE is_free = true AND (late_cancel_fee_cents IS NOT NULL OR no_show_fee_cents IS NOT NULL);
UPDATE evt_events SET no_show_fee_cents = NULL
 WHERE no_show_fee_cents IS NOT NULL AND payment_rule <> 'card_required';
COMMIT;
