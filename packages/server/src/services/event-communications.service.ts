import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';

/**
 * Event messages (spec 51, gap 6, part 5d; criterion 20; design 6.10). The confirmation, place-reserved and
 * cancellation emails are queued where the registration changes (`queueEventEmail`); this file has the staff
 * messages (also the change notices after a new date, time or place) and the reminders before the event.
 * All of them go through the email queue with the event email templates, and none for an event without
 * registration.
 */

/** Staff messages are 'ad_hoc'; the older kinds stay allowed in the table for its history. */
async function logCommunication(eventId: string, subject: string, content: string, recipientCount: number) {
  const { rows } = await adminPool.query(
    `INSERT INTO evt_communications (event_id, communication_type, recipient_type, recipient_id, subject, content, recipient_count, sent_at)
     VALUES ($1, 'ad_hoc', 'all', NULL, $2, $3, $4, NOW())
     RETURNING *`,
    [eventId, subject, content, recipientCount],
  );
  return rows[0];
}

/**
 * A message from staff to everyone registered (confirmed, or holding a place to pay at reception): one
 * Event Message email each, with the subject and message they wrote. Returns the record kept under
 * Messages sent, with how many it went to.
 */
export async function sendAdHoc(eventId: string, subject: string, content: string) {
  const { rows: registrants } = await adminPool.query<{ id: string }>(
    `SELECT r.id FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id
      WHERE r.event_id = $1 AND r.status IN ('confirmed', 'pending') AND e.registration_required
      ORDER BY r.created_at`,
    [eventId],
  );
  const { queueEventEmail } = await import('./customer-events.service');
  let sent = 0;
  for (const r of registrants) {
    if (await queueEventEmail(r.id, 'message', null, null, { subject, body: content })) sent += 1;
  }
  return logCommunication(eventId, subject, content, sent);
}

/** Get communication history for an event. */
export async function getCommunicationHistory(eventId: string) {
  const { rows } = await adminPool.query(
    `SELECT * FROM evt_communications
     WHERE event_id = $1
     ORDER BY sent_at DESC`,
    [eventId],
  );
  return rows;
}

const HOUR_MS = 3600 * 1000;

/**
 * The reminders that are due for a registration: each of the business's reminder times (hours before the
 * start) that has come, that it has not been sent, and that was still ahead when the person registered (as
 * an appointment booked inside a reminder time does not get that reminder).
 */
export function dueReminderHours(hours: number[], start: Date, registeredAt: Date, sent: number[], now: Date): number[] {
  if (now >= start) return [];
  return hours.filter((h) => {
    const at = start.getTime() - h * HOUR_MS;
    return !sent.includes(h) && now.getTime() >= at && registeredAt.getTime() < at;
  });
}

/**
 * The event reminders job (every 15 minutes): for each registration of an upcoming event with
 * registration, a reminder at each of the hosting business's Appointment reminders times (Settings →
 * System). One email even when several times have come at once; each time is sent once
 * (`evt_registrations.reminded_hours`). Someone who switched reminders off gets none.
 */
export async function runEventReminders(now = new Date(), opts: { eventIds?: string[] } = {}): Promise<{ checked: number; sent: number; skipped: number }> {
  const { reminderHoursFor } = await import('./booking-notifications.service');
  const { canContact } = await import('./contactability.service');
  const { queueEventEmail } = await import('./customer-events.service');
  const { rows } = await adminPool.query<{
    id: string; customer_id: string; created_at: Date; reminded_hours: number[]; start_time: Date;
    business_id: string; tenant_id: string; customer_business_id: string;
  }>(
    `SELECT r.id, r.customer_id, r.created_at, r.reminded_hours, e.start_time, e.business_id, e.tenant_id,
            c.business_id AS customer_business_id
       FROM evt_registrations r
       JOIN evt_events e ON e.id = r.event_id
       JOIN cus_customers c ON c.id = r.customer_id
      WHERE r.status IN ('confirmed', 'pending') AND r.checked_in_at IS NULL AND e.status = 'published' AND e.deleted_at IS NULL
        AND e.registration_required AND e.start_time > $1 AND e.start_time <= $1::timestamptz + INTERVAL '400 days'
        AND ($2::uuid[] IS NULL OR e.id = ANY($2::uuid[]))`,
    [now.toISOString(), opts.eventIds ?? null],
  );
  const hoursOf = new Map<string, number[]>();
  let sent = 0; let skipped = 0;
  for (const r of rows) {
    let hours = hoursOf.get(r.business_id);
    if (!hours) { hours = await reminderHoursFor(r.business_id, r.tenant_id); hoursOf.set(r.business_id, hours); }
    const due = dueReminderHours(hours, new Date(r.start_time), new Date(r.created_at), (r.reminded_hours || []).map(Number), now);
    if (due.length === 0) continue;
    // Marked first, so two runs at once never send the same reminder twice.
    const { rowCount } = await adminPool.query(
      `UPDATE evt_registrations SET reminded_hours = ARRAY(SELECT DISTINCT unnest(reminded_hours || $2::int[]) ORDER BY 1)
        WHERE id = $1 AND NOT (reminded_hours && $2::int[])`,
      [r.id, due],
    );
    if (!rowCount) continue;
    const decision = await canContact(r.customer_id, r.customer_business_id, 'email', 'transactional', { reminder: true });
    if (!decision.allowed) { skipped += 1; continue; }
    if (await queueEventEmail(r.id, 'reminder')) sent += 1;
  }
  if (sent > 0) logger.info('Event reminders queued', { count: sent });
  return { checked: rows.length, sent, skipped };
}
