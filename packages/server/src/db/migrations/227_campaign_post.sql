-- Phase 43 part 7c (owner, 10 Dec 2026; design 5.3): print-ready letters. Each post delivery keeps the letter as it
-- was made at the run (the message filled for the customer); the address is in cmp_deliveries.address. A send can be
-- marked as posted. Post becomes a consent channel: no prior agreement is needed, but a customer can switch letters off.
BEGIN;

ALTER TABLE cmp_deliveries ADD COLUMN IF NOT EXISTS letter_html TEXT;

ALTER TABLE cmp_runs
  ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS posted_by UUID;

ALTER TABLE mkt_communication_preferences DROP CONSTRAINT IF EXISTS communication_preferences_channel_check;
ALTER TABLE mkt_communication_preferences ADD CONSTRAINT communication_preferences_channel_check
  CHECK (channel IN ('email', 'sms', 'whatsapp', 'post', 'in_app', 'push'));

COMMIT;
