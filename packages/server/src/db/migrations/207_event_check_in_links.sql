-- Spec 51, gap 6, stage 5a (criterion 17; design 6.10): an event registration can be checked in
-- from the customer's phone with a personal link, like an appointment. The link's code is kept
-- with the other check-in codes, for the registration.
BEGIN;
ALTER TABLE apt_check_in_qr_codes
  ADD COLUMN IF NOT EXISTS registration_id UUID REFERENCES evt_registrations(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_qr_codes_registration ON apt_check_in_qr_codes(registration_id);
-- The code types: a booking, a customer, and now an event registration.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'apt_check_in_qr_codes'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%code_type%'
  LOOP
    EXECUTE format('ALTER TABLE apt_check_in_qr_codes DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE apt_check_in_qr_codes ADD CONSTRAINT apt_check_in_qr_codes_code_type_check
  CHECK (code_type IN ('booking', 'customer', 'event_registration'));
COMMIT;
