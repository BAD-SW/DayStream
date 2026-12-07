import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * The waiting list of an event (spec 51, gap 6, stage 5b; criterion 18; design 6.10).
 *
 * When a place opens, the next people in line are given it in turn, as long as their whole group fits:
 * - on a **paid** event the person is offered it: the entry becomes 'notified' and holds the places until
 *   `expires_at` (now + the event's offer hold, never past the start). They take it by registering
 *   (paying online, choosing to pay at reception, or admitted by their membership). An offer not taken
 *   expires and the next person is offered the place.
 * - on a **free** event the person is registered at once (confirmed) and told; there is nothing to accept.
 *
 * A live offer takes places like a registration does, so nobody else can take them meanwhile.
 */

/** Places held by live offers of the event (alias-free SQL, one parameter: the event; a second: an entry left out). */
export const LIVE_OFFER_PLACES = `(SELECT COALESCE(SUM(w.group_size), 0)::int FROM evt_waitlist w
  WHERE w.event_id = $1 AND w.status = 'notified' AND w.expires_at > NOW() AND w.id IS DISTINCT FROM $2::uuid)`;

/**
 * Add a customer to the waitlist for an event, for the people they are registering.
 */
/** `paymentMethodId`: a card chosen for them (an event that takes a card), kept with the entry and not charged. */
export async function addToWaitlist(eventId: string, customerId: string, groupSize = 1, paymentMethodId: string | null = null) {
  const { rows: posRows } = await adminPool.query(
    `SELECT COALESCE(MAX(position), 0) + 1 AS next_position
     FROM evt_waitlist WHERE event_id = $1`,
    [eventId],
  );
  const { rows } = await adminPool.query(
    `INSERT INTO evt_waitlist (event_id, customer_id, position, status, group_size, payment_method_id)
     VALUES ($1, $2, $3, 'waiting', $4, $5)
     ON CONFLICT (event_id, customer_id) DO UPDATE
       SET status = 'waiting', position = EXCLUDED.position, group_size = EXCLUDED.group_size, payment_method_id = EXCLUDED.payment_method_id,
           notified_at = NULL, expires_at = NULL, created_at = NOW()
       WHERE evt_waitlist.status IN ('expired', 'cancelled', 'confirmed')
     RETURNING *`,
    [eventId, customerId, posRows[0].next_position, Math.max(1, Math.min(20, groupSize)), paymentMethodId],
  );
  if (!rows[0]) throw new Error(msg('errors:eventWaitlist.alreadyOnTheWaitlist'));
  return rows[0];
}

/**
 * Get the waitlist for an event.
 */
export async function getWaitlist(eventId: string) {
  const { rows } = await adminPool.query(
    `SELECT ew.*,
            c.first_name, c.last_name, c.email
     FROM evt_waitlist ew
     LEFT JOIN cus_customers c ON c.id = ew.customer_id
     WHERE ew.event_id = $1
     ORDER BY ew.position ASC`,
    [eventId],
  );
  return rows;
}

/** Offers not taken in time expire (the places go back to the event). Returns the events they were for. */
export async function expireOffers(eventId?: string): Promise<string[]> {
  const { rows } = await adminPool.query(
    `UPDATE evt_waitlist SET status = 'expired'
      WHERE status = 'notified' AND expires_at IS NOT NULL AND expires_at <= NOW() ${eventId ? 'AND event_id = $1' : ''}
      RETURNING event_id`,
    eventId ? [eventId] : [],
  );
  return Array.from(new Set(rows.map((r: { event_id: string }) => r.event_id)));
}

export interface Promotion { entryId: string; customerId: string; kind: 'offered' | 'registered'; registrationId?: string }

/**
 * Give the places that are free to the next people in line, in order, while their group fits; stops at
 * the first person whose group does not fit (nobody jumps the line). Only before the event starts.
 * Paid events offer; free events register at once. One run at a time per event.
 */
export async function promoteFromWaitlist(eventId: string): Promise<Promotion[]> {
  const client = await adminPool.connect();
  const done: Promotion[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [`evt-waitlist:${eventId}`]);
    await expireOffers(eventId);
    for (let guard = 0; guard < 50; guard++) {
      const { rows: ev } = await client.query(
        `SELECT e.capacity, e.start_time, e.is_free, e.fee_cents, e.offer_hold_hours, e.tenant_id,
                (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r
                  WHERE r.event_id = e.id AND (r.status = 'confirmed' OR (r.status = 'pending' AND (r.hold_expires_at IS NULL OR r.hold_expires_at > NOW())))) AS taken,
                ${LIVE_OFFER_PLACES} AS offered
           FROM evt_events e
          WHERE e.id = $1 AND e.status = 'published' AND e.deleted_at IS NULL AND e.start_time > NOW()`,
        [eventId, null],
      );
      const e = ev[0];
      if (!e || e.capacity === null) break;
      const free = e.capacity - e.taken - e.offered;
      const { rows: next } = await client.query(
        `SELECT id, customer_id, group_size FROM evt_waitlist WHERE event_id = $1 AND status = 'waiting' ORDER BY position ASC LIMIT 1`,
        [eventId],
      );
      const entry = next[0];
      if (!entry || entry.group_size > free) break;
      const paid = !e.is_free && Number(e.fee_cents) > 0;
      if (paid) {
        const holdMs = Math.max(1, Number(e.offer_hold_hours) || 4) * 3600000;
        const until = new Date(Math.min(Date.now() + holdMs, new Date(e.start_time).getTime()));
        await client.query(
          `UPDATE evt_waitlist SET status = 'notified', notified_at = NOW(), expires_at = $2 WHERE id = $1`,
          [entry.id, until.toISOString()],
        );
        done.push({ entryId: entry.id, customerId: entry.customer_id, kind: 'offered' });
        await logAudit({ tenantId: e.tenant_id, action: 'event_waitlist.offered', resourceType: 'event_waitlist', resourceId: entry.id, details: { eventId, until: until.toISOString() } });
      } else {
        // A free place: the person is registered at once (nothing to accept).
        const { registerForEvent } = await import('./event-registration.service');
        const reg = await registerForEvent(eventId, { customerId: entry.customer_id, groupSize: entry.group_size, waitlistEntryId: entry.id });
        done.push({ entryId: entry.id, customerId: entry.customer_id, kind: 'registered', registrationId: reg.id });
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`evt-waitlist:${eventId}`]).catch(() => undefined);
    client.release();
  }
  // Tell them: an offer to take, or the place given (outside the lock; never fails the promotion).
  const customerEvents = await import('./customer-events.service');
  const offers = await import('./event-offers.service');
  for (const p of done) {
    if (p.kind === 'registered' && p.registrationId) await customerEvents.queueEventEmail(p.registrationId, 'confirmed');
    else await offers.queueWaitlistEmail(p.entryId, 'offer');
  }
  return done;
}

/** The job: offers not taken in time expire and the places go to the next people; started events close their lists. */
export async function runWaitlistOffers(): Promise<{ expired: number; promoted: number; closed: number }> {
  const { releaseExpiredOnlineHolds } = await import('./customer-events.service');
  await releaseExpiredOnlineHolds();
  const events = await expireOffers();
  let promoted = 0;
  for (const id of events) promoted += (await promoteFromWaitlist(id).catch(() => [])).length;
  // Events that have started close their waiting list and tell those still on it (part 5b-2).
  const { closeStartedWaitlists } = await import('./event-offers.service');
  const closed = await closeStartedWaitlists();
  return { expired: events.length, promoted, closed };
}

/**
 * Get a customer's position on the waitlist for an event.
 */
export async function getWaitlistPosition(eventId: string, customerId: string) {
  const { rows } = await adminPool.query(
    `SELECT position, status FROM evt_waitlist
     WHERE event_id = $1 AND customer_id = $2 AND status IN ('waiting','notified')`,
    [eventId, customerId],
  );
  if (rows.length === 0) return null;
  return { position: rows[0].position, status: rows[0].status };
}
