import type { PoolClient } from 'pg';
import { adminPool } from '../db/pool';
import { promoteFromWaitlist, LIVE_OFFER_PLACES } from './event-waitlist.service';
import { logAudit } from './audit.service';
import crypto from 'crypto';
import { msg } from '../i18n';

interface RegisterInput {
  customerId: string;
  attendeeInfo?: Record<string, unknown>;
  groupSize?: number;
  /**
   * How a registration fee is paid (THE-20): 'online' holds the place for a few minutes while the
   * card is confirmed; 'reception' holds it until the event starts. Default 'reception'.
   */
  payAt?: 'online' | 'reception';
  /**
   * 'door': a person staff record at an event without registration, as they arrive (criterion 7);
   * they are checked in at once when the event checks in.
   */
  source?: 'registered' | 'door';
  /** The waiting-list entry whose offer (or place given) this registration takes; its places are not counted twice. */
  waitlistEntryId?: string;
  /** The customer's saved card held for the place (Reservation Payment Rule card_required); not charged. */
  paymentMethodId?: string | null;
}

/** A registration that takes a place: confirmed, or pending and still held. */
const HOLDS_PLACE = `(status = 'confirmed' OR (status = 'pending' AND (hold_expires_at IS NULL OR hold_expires_at > NOW())))`;
const ONLINE_HOLD_MS = 10 * 60 * 1000;

interface RegistrationFilters {
  status?: string;
  customerId?: string;
  page?: number;
  limit?: number;
}

/**
 * Generate a unique reference number for a registration.
 */
export function generateReferenceNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `EVT-${timestamp}-${random}`;
}

/** Whether the event has room now for this many people (live waiting-list offers count, except the one given). */
export async function hasRoomFor(eventId: string, groupSize: number, waitlistEntryId: string | null): Promise<boolean> {
  const { rows } = await adminPool.query(
    `SELECT e.capacity,
            (SELECT COALESCE(SUM(group_size), 0)::int FROM evt_registrations WHERE event_id = $1 AND ${HOLDS_PLACE}) + ${LIVE_OFFER_PLACES} AS taken
       FROM evt_events e WHERE e.id = $1`,
    [eventId, waitlistEntryId],
  );
  if (!rows[0]) return false;
  return rows[0].capacity === null || rows[0].taken + groupSize <= rows[0].capacity;
}

/** People a registration pays for: all of them, less the member admitted by their membership. */
export function chargedPeople(groupSize: number, memberEnrollmentId: string | null | undefined): number {
  return Math.max(groupSize - (memberEnrollmentId ? 1 : 0), 0);
}

/**
 * The customer's active enrollment, at the event's business, in a plan that includes event
 * admission (design 6.9); null when they have none.
 */
export async function admissionEnrollment(
  db: Pick<PoolClient, 'query'>, customerId: string, businessId: string,
): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT en.id FROM mbr_enrollments en JOIN mbr_plans p ON p.id = en.plan_id
      WHERE en.customer_id = $1 AND en.business_id = $2 AND en.status = 'active' AND p.includes_event_admission = true
      ORDER BY en.created_at ASC LIMIT 1`,
    [customerId, businessId],
  );
  return (rows[0]?.id as string | undefined) ?? null;
}

/**
 * Register for an event. A free registration is confirmed at once. One with a fee to pay is 'pending'
 * until it is paid: paying online holds the place for 10 minutes, paying at reception
 * holds it until the event starts. Places are counted by group size.
 */
export async function registerForEvent(
  eventId: string,
  input: RegisterInput,
) {
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');

    // Check event capacity
    const { rows: eventRows } = await client.query(
      `SELECT e.*, e.tenant_id FROM evt_events e WHERE e.id = $1 AND e.status = 'published' AND e.deleted_at IS NULL FOR UPDATE`,
      [eventId],
    );
    if (eventRows.length === 0) throw new Error(msg('errors:eventRegistration.eventNotFoundOrNotOpen'));

    const event = eventRows[0];
    const groupSize = input.groupSize || 1;

    // Places taken: a group of 3 takes 3 places (it used to count as 1), and a payment
    // hold that ran out no longer takes one.
    // Places held by waiting-list offers count too (stage 5b), except the offer this registration takes.
    const { rows: countRows } = await client.query(
      `SELECT (SELECT COALESCE(SUM(group_size), 0)::int FROM evt_registrations
                WHERE event_id = $1 AND ${HOLDS_PLACE}) + ${LIVE_OFFER_PLACES} AS count`,
      [eventId, input.waitlistEntryId ?? null],
    );
    // No capacity: no limit on the number of people (criterion 6).
    if (event.capacity !== null && countRows[0].count + groupSize > event.capacity) {
      await client.query('ROLLBACK');
      throw new Error(msg('errors:eventRegistration.eventIsAtCapacity'));
    }

    // A paid event costs its registration fee per person (criterion 9; design 6.9). A member whose
    // plan includes event admission does not pay for themselves; the people they bring do.
    const paidEvent = !event.is_free && Number(event.fee_cents) > 0;
    const memberEnrollmentId = paidEvent ? await admissionEnrollment(client, input.customerId, event.business_id) : null;
    const isFree = !paidEvent || chargedPeople(groupSize, memberEnrollmentId) === 0;

    const referenceNumber = generateReferenceNumber();
    const status = isFree ? 'confirmed' : 'pending';
    const payAt = isFree ? null : (input.payAt || 'reception');
    const holdExpiresAt = isFree ? null
      : payAt === 'online' ? new Date(Date.now() + ONLINE_HOLD_MS).toISOString()
      : new Date(event.start_time).toISOString();

    const source = input.source === 'door' ? 'door' : 'registered';
    const checkedInNow = source === 'door' && event.check_in_required;
    const { rows } = await client.query(
      `INSERT INTO evt_registrations (
         event_id, customer_id, member_enrollment_id, reference_number,
         status, group_size, attendee_info, hold_expires_at, pay_at, source, checked_in_at, check_in_method,
         payment_method_id, card_saved_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        eventId,
        input.customerId,
        memberEnrollmentId,
        referenceNumber,
        status,
        groupSize,
        input.attendeeInfo ? JSON.stringify(input.attendeeInfo) : null,
        holdExpiresAt,
        payAt,
        source,
        checkedInNow ? new Date().toISOString() : null,
        checkedInNow ? 'manual' : null,
        input.paymentMethodId || null,
        input.paymentMethodId ? new Date().toISOString() : null,
      ],
    );

    // Taking a waiting-list offer (or a place given from the list): the entry is done.
    if (input.waitlistEntryId) {
      await client.query(`UPDATE evt_waitlist SET status = 'confirmed' WHERE id = $1 AND event_id = $2`, [input.waitlistEntryId, eventId]);
    }

    await client.query('COMMIT');

    await logAudit({
      tenantId: event.tenant_id,
      action: 'event_registration.created',
      resourceType: 'event_registration',
      resourceId: rows[0].id,
      details: { eventId, customerId: input.customerId, status, referenceNumber },
    });

    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Confirm a pending registration (after payment). Increments quantity_sold.
 */
export async function confirmRegistration(id: string) {
  const { rows } = await adminPool.query(
    `UPDATE evt_registrations
     SET status = 'confirmed', hold_expires_at = NULL
     WHERE id = $1 AND status = 'pending' RETURNING *`,
    [id],
  );
  if (!rows[0]) throw new Error(msg('errors:eventRegistration.registrationNotFoundOrNotIn'));
  return rows[0];
}

/**
 * Cancel a registration.
 */
export async function cancelRegistration(id: string, tenantId: string) {
  const { rows } = await adminPool.query(
    `UPDATE evt_registrations er
     SET status = 'cancelled'
     FROM evt_events e
     WHERE er.id = $1 AND er.event_id = e.id AND e.tenant_id = $2
       AND er.status IN ('confirmed','pending')
     RETURNING er.*`,
    [id, tenantId],
  );
  if (!rows[0]) throw new Error(msg('errors:eventRegistration.registrationNotFoundOrCannotBe'));
  await promoteFromWaitlist(rows[0].event_id).catch(() => undefined);

  await logAudit({
    tenantId,
    action: 'event_registration.cancelled',
    resourceType: 'event_registration',
    resourceId: id,
  });

  return rows[0];
}

/**
 * Get registrations for an event with optional filters.
 */
export async function getRegistrations(eventId: string, filters: RegistrationFilters = {}) {
  const conditions = ['er.event_id = $1'];
  const params: any[] = [eventId];
  let idx = 2;

  if (filters.status) {
    conditions.push(`er.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.customerId) {
    conditions.push(`er.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }

  const page = filters.page || 1;
  const limit = Math.min(filters.limit || 50, 200);
  const offset = (page - 1) * limit;

  const where = conditions.join(' AND ');

  const { rows } = await adminPool.query(
    `SELECT er.*,
            c.first_name, c.last_name, c.email,
            e.fee_cents, o.status AS order_status
     FROM evt_registrations er
     JOIN evt_events e ON e.id = er.event_id
     LEFT JOIN cus_customers c ON c.id = er.customer_id
     LEFT JOIN fin_orders o ON o.id = er.order_id
     WHERE ${where}
     ORDER BY er.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset],
  );

  const { rows: countRows } = await adminPool.query(
    `SELECT COUNT(*)::int AS total FROM evt_registrations er WHERE ${where}`,
    params,
  );

  return { registrations: rows, total: countRows[0].total, page, limit };
}
