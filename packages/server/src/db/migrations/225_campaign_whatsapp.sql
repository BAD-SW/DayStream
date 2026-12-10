-- Phase 43 part 7b (owner, 10 Dec 2026; design 5.2b): WhatsApp campaign messages through the business's Twilio
-- account. Each WhatsApp version is submitted to Meta as a template; only an approved one is sent. Not submitted is
-- an empty approval_status (as before).
BEGIN;

ALTER TABLE cmp_template_versions
  -- DayStream's named placeholders in the order WhatsApp numbers them: ["customer_first_name", ...] for {{1}}, {{2}}.
  ADD COLUMN IF NOT EXISTS provider_variables    JSONB,
  ADD COLUMN IF NOT EXISTS approval_reason       TEXT,
  ADD COLUMN IF NOT EXISTS approval_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_checked_at   TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_cmp_template_versions_pending
  ON cmp_template_versions (approval_checked_at) WHERE approval_status = 'pending';

COMMIT;
