-- Phase 43 part 7d with Phase 51 gap 4 (owner, 10 Dec 2026; design 5.2c): texts and WhatsApp messages in the Inbox.
-- Twilio's message id on each message, so a delivery status updates it and a message Twilio sends again is added once;
-- a message can now be 'delivered' (Twilio's status callback, or WhatsApp's read receipt).
BEGIN;

ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(100);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_messages_provider_message ON inbox_messages (provider_message_id) WHERE provider_message_id IS NOT NULL;

ALTER TABLE inbox_messages DROP CONSTRAINT IF EXISTS inbox_messages_status_check;
ALTER TABLE inbox_messages ADD CONSTRAINT inbox_messages_status_check CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'received'));

COMMIT;
