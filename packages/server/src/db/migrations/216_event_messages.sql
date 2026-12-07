-- Spec 51, gap 6, part 5d (criterion 20; design 6.10): event messages. Reminders at the business's
-- Appointment reminders times, the check-in link in the confirmation and reserved emails, staff messages
-- (and change notices) really sent, and the repeating-events job at each business's local night.
BEGIN;
-- 1. The reminders a registration has been sent (hours before the start), so each is sent once.
ALTER TABLE evt_registrations ADD COLUMN IF NOT EXISTS reminded_hours INTEGER[] NOT NULL DEFAULT '{}';
-- 2. Starter wording: the event reminder and a staff message (loaded not active, as the other starters).
INSERT INTO sys_document_templates (artifact_type, name, language, is_active, subject_template, body_template, footer_text)
SELECT v.artifact_type, v.name, 'en', false, v.subject_template, v.body_template, NULL
  FROM (VALUES
  ('event.reminder', 'Starter: Event Reminder',
   $s$Reminder: {{event_name}}$s$,
   $b$<div>Hi {{customer_first_name}},</div><div><br></div><div>This is a reminder that you are registered for {{event_name}}.</div><div><br></div><div>When: {{event_when}}</div><div>Where: {{event_location}}</div><div>Reference: {{booking_reference}}</div><div><br></div><div>Check in from your phone when you arrive: {{check_in_link}}</div><div><br></div><div>If you can no longer come, please let us know by replying to this email.</div><div><br></div><div>See you there,</div><div>{{business_name}}</div>$b$),
  ('event.message', 'Starter: Event Message',
   $s${{message_subject}}$s$,
   $b$<div>Hi {{customer_first_name}},</div><div><br></div><div>{{message_body}}</div><div><br></div><div>Event: {{event_name}}</div><div>When: {{event_when}}</div><div><br></div><div>Kind regards,</div><div>{{business_name}}</div>$b$)
  ) AS v(artifact_type, name, subject_template, body_template)
 WHERE NOT EXISTS (SELECT 1 FROM sys_document_templates s WHERE s.artifact_type = v.artifact_type);
-- 3. The confirmation and reserved starters show the personal check-in link (still starters, untouched by an administrator).
UPDATE sys_document_templates
   SET body_template = REPLACE(body_template, '<div>If you can no longer come,', '<div>Check in from your phone when you arrive: {{check_in_link}}</div><div><br></div><div>If you can no longer come,')
 WHERE artifact_type IN ('event.registration_confirmed', 'event.registration_reserved')
   AND name LIKE 'Starter:%' AND body_template NOT LIKE '%{{check_in_link}}%';
-- 4. Every 15 minutes: event reminders that are due.
INSERT INTO sys_scheduled_jobs (scope_level, business_id, tenant_id, job_type, schedule_time, schedule_timezone, frequency, enabled, next_run_at)
VALUES ('platform', NULL, NULL, 'event_reminders', '00:00', 'UTC', 'every_15min', true, NOW())
ON CONFLICT (job_type) WHERE scope_level = 'platform' DO NOTHING;
-- 5. The repeating-events job runs hourly and makes a business's sessions from 02:00 in its own time zone,
--    once a night: the business-local date it last made a schedule's sessions.
UPDATE sys_scheduled_jobs SET frequency = 'hourly', next_run_at = LEAST(next_run_at, NOW() + INTERVAL '1 hour')
 WHERE job_type = 'event_schedules' AND scope_level = 'platform';
ALTER TABLE evt_schedules ADD COLUMN IF NOT EXISTS nightly_run_on DATE;
-- 6. How many people a staff message went to (shown under Messages sent).
ALTER TABLE evt_communications ADD COLUMN IF NOT EXISTS recipient_count INTEGER NOT NULL DEFAULT 0;
COMMIT;
