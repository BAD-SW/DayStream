-- Phase 43 part 7b-2 (owner, 10 Dec 2026; design 5.1a): Marketing and Non-marketing campaigns.
-- Marketing (promotions) by email or post, with marketing consent; Non-marketing (service messages) on every channel,
-- to everyone who has not stopped service messages there (consent category 'service', given unless switched off).
BEGIN;

ALTER TABLE cmp_campaigns
  ADD COLUMN IF NOT EXISTS purpose VARCHAR(20) NOT NULL DEFAULT 'marketing';
ALTER TABLE cmp_campaigns DROP CONSTRAINT IF EXISTS cmp_campaigns_purpose_check;
ALTER TABLE cmp_campaigns ADD CONSTRAINT cmp_campaigns_purpose_check CHECK (purpose IN ('marketing', 'service'));

COMMIT;
