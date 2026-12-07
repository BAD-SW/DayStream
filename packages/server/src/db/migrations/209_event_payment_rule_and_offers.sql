-- Spec 51, gap 6, part 5b-2 (criteria 18, 18a; design 6.10): the Reservation Payment Rule on events,
-- accepting a waiting-list offer from a personal link, and the waiting-list emails.
BEGIN;
-- 1. The Reservation Payment Rule of a paid event, with the service options (migration 178):
--    no_card            not required for reservation: the fee is paid at reception or Checkout
--    card_required      a card is taken but not charged; the fee is paid at reception
--    charge_at_booking  the fee is charged at reservation (online when the customer registers)
ALTER TABLE evt_events
  ADD COLUMN IF NOT EXISTS payment_rule VARCHAR(20) NOT NULL DEFAULT 'no_card';
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_payment_rule_check;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_payment_rule_check
  CHECK (payment_rule IN ('no_card', 'card_required', 'charge_at_booking'));
-- 2. The card held for a registration (card_required), as for an appointment (migration 179).
ALTER TABLE evt_registrations
  ADD COLUMN IF NOT EXISTS payment_method_id UUID REFERENCES pay_payment_methods(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS card_saved_at TIMESTAMPTZ;
-- 3. The personal link of a waiting-list offer, kept with the other check-in codes.
ALTER TABLE apt_check_in_qr_codes
  ADD COLUMN IF NOT EXISTS waitlist_id UUID REFERENCES evt_waitlist(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_qr_codes_waitlist ON apt_check_in_qr_codes(waitlist_id);
ALTER TABLE apt_check_in_qr_codes DROP CONSTRAINT IF EXISTS apt_check_in_qr_codes_code_type_check;
ALTER TABLE apt_check_in_qr_codes ADD CONSTRAINT apt_check_in_qr_codes_code_type_check
  CHECK (code_type IN ('booking', 'customer', 'event_registration', 'waitlist_offer'));
-- 4. A waiting list closed when its event starts tells each person once.
ALTER TABLE evt_waitlist ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
-- 5. Starter wording of the waiting-list emails (loaded not active, as the other starters).
INSERT INTO sys_document_templates (artifact_type, name, language, is_active, subject_template, body_template, footer_text)
SELECT v.artifact_type, v.name, 'en', false, v.subject_template, v.body_template, NULL
  FROM (VALUES
  ('event.waitlist_joined', 'Starter: Event Waiting List Joined',
   $s$You are on the waiting list: {{event_name}}$s$,
   $b$<div>Hi {{customer_first_name}},</div><div><br></div><div>{{event_name}} is full, so you are on its waiting list. You are not registered yet.</div><div><br></div><div>When: {{event_when}}</div><div>Where: {{event_location}}</div><div>Your place in line: {{waitlist_position}}</div><div><br></div><div>If a place comes free, we will email you so you can take it.</div><div><br></div><div>Kind regards,</div><div>{{business_name}}</div>$b$),
  ('event.waitlist_offer', 'Starter: Event Waiting-List Offer',
   $s$A place is free for you: {{event_name}}$s$,
   $b$<div>Hi {{customer_first_name}},</div><div><br></div><div>Good news: a place at {{event_name}} has come free, and we are holding it for you until {{offer_held_until}}.</div><div><br></div><div>When: {{event_when}}</div><div>Where: {{event_location}}</div><div>Registration fee: {{event_fee}}</div><div><br></div><div>Accept your place here: {{offer_link}}</div><div><br></div><div>If you no longer want it, you can give it to the next person from the same page.</div><div><br></div><div>Kind regards,</div><div>{{business_name}}</div>$b$),
  ('event.waitlist_closed', 'Starter: Event Waiting List Closed',
   $s$No place came free: {{event_name}}$s$,
   $b$<div>Hi {{customer_first_name}},</div><div><br></div><div>{{event_name}} ({{event_when}}) has started, and no place came free for you on the waiting list. We are sorry.</div><div><br></div><div>We hope to see you at another event soon.</div><div><br></div><div>Kind regards,</div><div>{{business_name}}</div>$b$)
  ) AS v(artifact_type, name, subject_template, body_template)
 WHERE NOT EXISTS (SELECT 1 FROM sys_document_templates s WHERE s.artifact_type = v.artifact_type);
COMMIT;
