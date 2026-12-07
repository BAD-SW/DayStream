-- Spec 51, gap 6, stage 4 (criteria 7 and 9; design 6.9): paying for an event stays simple.
-- One registration fee per person in place of ticket tiers; who can register is a setting of the
-- event; a membership plan can include event admission. Existing events and tiers are test data.
BEGIN;

-- 1. The event's registration fee (cents, per person) and who can register.
ALTER TABLE evt_events
  ADD COLUMN IF NOT EXISTS fee_cents INTEGER,
  ADD COLUMN IF NOT EXISTS who_can_register VARCHAR(12) NOT NULL DEFAULT 'everyone';
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_fee_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_fee_check CHECK (fee_cents IS NULL OR fee_cents > 0);
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_who_can_register_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_who_can_register_check CHECK (who_can_register IN ('everyone', 'members', 'first_time'));

-- From the tiers: a paid event's fee is its lowest tier price above 0; who can register is members
-- or first-time when every tier of the event had that rule.
UPDATE evt_events e
   SET fee_cents = t.fee
  FROM (SELECT event_id, MIN(price) FILTER (WHERE price > 0) AS fee FROM evt_ticket_tiers GROUP BY event_id) t
 WHERE e.id = t.event_id AND e.is_free = false AND t.fee IS NOT NULL;
UPDATE evt_events e
   SET who_can_register = CASE WHEN t.all_members THEN 'members' ELSE 'first_time' END
  FROM (SELECT event_id,
               bool_and(COALESCE(eligibility_type, 'all') = 'members_only') AS all_members,
               bool_and(COALESCE(eligibility_type, 'all') = 'first_time') AS all_first
          FROM evt_ticket_tiers GROUP BY event_id) t
 WHERE e.id = t.event_id AND (t.all_members OR t.all_first);
-- A free event has no fee.
UPDATE evt_events SET fee_cents = NULL WHERE is_free = true;

-- 2. Repeating events copy the fee with their other settings, not a list of tiers.
UPDATE evt_schedules s
   SET settings = s.settings || jsonb_build_object('fee_cents', t.fee)
  FROM (SELECT id, (SELECT MIN((x->>'price')::int) FROM jsonb_array_elements(tiers) x WHERE (x->>'price')::int > 0) AS fee
          FROM evt_schedules) t
 WHERE s.id = t.id AND t.fee IS NOT NULL AND COALESCE((s.settings->>'is_free')::boolean, true) = false;
ALTER TABLE evt_schedules DROP COLUMN IF EXISTS tiers;

-- 3. A membership plan can include event admission: its members register for the business's paid
--    events without paying for themselves.
ALTER TABLE mbr_plans ADD COLUMN IF NOT EXISTS includes_event_admission BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE evt_registrations
  ADD COLUMN IF NOT EXISTS member_enrollment_id UUID REFERENCES mbr_enrollments(id) ON DELETE SET NULL;

-- 4. Ticket tiers removed.
ALTER TABLE evt_registrations DROP COLUMN IF EXISTS ticket_tier_id;
ALTER TABLE evt_waitlist DROP COLUMN IF EXISTS ticket_tier_id;
DROP TABLE IF EXISTS evt_ticket_tiers;

-- 5. The event emails name the registration fee, never a ticket: the placeholder and the starter wording.
UPDATE sys_document_templates
   SET body_template = REPLACE(REPLACE(body_template, '{{event_ticket}}', '{{event_fee}}'), 'Ticket: {{event_fee}}', 'Registration fee: {{event_fee}}')
 WHERE body_template LIKE '%{{event_ticket}}%';
UPDATE pay_document_branding
   SET body_template = REPLACE(body_template, '{{event_ticket}}', '{{event_fee}}')
 WHERE body_template LIKE '%{{event_ticket}}%';

COMMIT;
