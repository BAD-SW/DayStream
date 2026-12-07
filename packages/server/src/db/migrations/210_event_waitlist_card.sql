-- Spec 51, gap 6, part 5b-2 (owner, Dec 2026): a card chosen for a person who goes on the waiting list
-- of an event that takes a card is kept with their entry, not charged, and used when they accept an offer.
BEGIN;
ALTER TABLE evt_waitlist
  ADD COLUMN IF NOT EXISTS payment_method_id UUID REFERENCES pay_payment_methods(id) ON DELETE SET NULL;
COMMIT;
