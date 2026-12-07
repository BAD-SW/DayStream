import { adminPool } from '../db/pool';
import { CheckInRefused, contactMatch } from './checkin.service';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * Event places at self check-in (spec 51, gap 6, stage 5a; criterion 17; design 6.10): a person
 * registered for one of today's events with check-in finds it on the front-desk kiosk (by phone,
 * email or their customer QR code) and on their phone (the registration's personal link), beside
 * their appointments. A place with its registration fee still to pay is paid at the front desk first.
 */

/** A registration found for self check-in. */
export interface RegistrationRef {
  id: string;
  customer_id: string;
  business_id: string;
  status: string;
  start_time: string;
  checked_in: boolean;
}

/**
 * Today's events (the business's own day) that check people in and have not ended; the places that
 * can come to check in: confirmed, or held with the fee to pay (they are told to see the desk).
 */
const TODAYS_PLACE = `e.check_in_required = true AND e.status = 'published' AND e.deleted_at IS NULL
  AND (e.start_time AT TIME ZONE bus.timezone)::date = (NOW() AT TIME ZONE bus.timezone)::date
  AND e.end_time > NOW() AND r.status IN ('confirmed', 'pending')`;

const SELECT_REF = `SELECT r.id, r.customer_id, e.business_id, r.status, e.start_time, (r.checked_in_at IS NOT NULL) AS checked_in
   FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id JOIN sys_businesses bus ON bus.id = e.business_id`;

/** The person's place at today's events with check-in: not yet checked in first, then the earliest. */
export async function todaysRegistrationFor(customerId: string, tenantId: string, businessId: string): Promise<RegistrationRef | null> {
  const { rows } = await adminPool.query(
    `${SELECT_REF}
      WHERE r.customer_id = $1 AND bus.tenant_id = $2 AND e.business_id = $3 AND ${TODAYS_PLACE}
      ORDER BY (r.checked_in_at IS NULL) DESC, e.start_time ASC LIMIT 1`,
    [customerId, tenantId, businessId],
  );
  return rows[0] ?? null;
}

/** At the kiosk, by the phone number or email address of the customer. Never by a name. */
export async function todaysRegistrationByContact(
  input: { phone?: string; email?: string }, tenantId: string, businessId: string,
): Promise<{ registration: RegistrationRef | null; ambiguous: boolean }> {
  const params: unknown[] = [tenantId, businessId];
  const contact = contactMatch(input, params);
  if (!contact) return { registration: null, ambiguous: false };
  const { rows: people } = await adminPool.query(
    `SELECT DISTINCT c.id
       FROM cus_customers c
       JOIN evt_registrations r ON r.customer_id = c.id
       JOIN evt_events e ON e.id = r.event_id
       JOIN sys_businesses bus ON bus.id = e.business_id
      WHERE bus.tenant_id = $1 AND e.business_id = $2 AND ${TODAYS_PLACE} AND (${contact})
      LIMIT 2`,
    params,
  );
  if (people.length > 1) return { registration: null, ambiguous: true };
  if (people.length === 0) return { registration: null, ambiguous: false };
  return { registration: await todaysRegistrationFor(people[0].id, tenantId, businessId), ambiguous: false };
}

/** A registration of this tenant, by id (the personal link). */
export async function registrationById(registrationId: string, tenantId: string): Promise<RegistrationRef | null> {
  const { rows } = await adminPool.query(`${SELECT_REF} WHERE r.id = $1 AND bus.tenant_id = $2`, [registrationId, tenantId]);
  return rows[0] ?? null;
}

/** What the kiosk or phone shows for the place: the event in place of the service. */
export async function registrationVisit(registrationId: string, customerId: string, tenantId: string, businessId: string) {
  const { rows } = await adminPool.query(
    `SELECT r.status, r.checked_in_at, e.title, e.start_time, c.first_name, c.preferred_language, bus.timezone, bus.name AS business_name
       FROM evt_registrations r
       JOIN evt_events e ON e.id = r.event_id
       JOIN sys_businesses bus ON bus.id = e.business_id
       JOIN cus_customers c ON c.id = r.customer_id
      WHERE r.id = $1 AND r.customer_id = $2 AND bus.tenant_id = $3 AND e.business_id = $4`,
    [registrationId, customerId, tenantId, businessId],
  );
  const r = rows[0];
  if (!r) return null;
  const checkedIn = !!r.checked_in_at;
  return {
    first_name: r.first_name as string,
    service_name: r.title as string,
    business_name: r.business_name as string,
    start_time: r.start_time as string,
    timezone: (r.timezone as string) || 'UTC',
    status: checkedIn ? 'checked_in' : (r.status as string),
    checked_in: checkedIn,
    ready: false,
    started: false,
    preferred_language: r.preferred_language as string | null,
  };
}

/**
 * Check the person in at their event. Already checked in is fine (they came back to the screen).
 * Refused, with a message for the customer: a place with its registration fee still to pay (paid at
 * the front desk), a cancelled place, or an event that has ended or is not today.
 */
export async function selfCheckInRegistration(
  registrationId: string, customerId: string, tenantId: string, method: 'kiosk' | 'qr_self',
): Promise<{ checkedInNow: boolean }> {
  const { rows } = await adminPool.query(
    `SELECT r.id, r.status, r.checked_in_at, e.tenant_id,
            (e.check_in_required = true AND e.status = 'published' AND e.deleted_at IS NULL
             AND (e.start_time AT TIME ZONE bus.timezone)::date = (NOW() AT TIME ZONE bus.timezone)::date
             AND e.end_time > NOW()) AS today
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id JOIN sys_businesses bus ON bus.id = e.business_id
      WHERE r.id = $1 AND r.customer_id = $2 AND e.tenant_id = $3`,
    [registrationId, customerId, tenantId],
  );
  const r = rows[0];
  if (!r) throw new CheckInRefused(msg('errors:eventCheckin.selfNotFound'));
  if (r.checked_in_at) return { checkedInNow: false };
  if (r.status === 'pending') throw new CheckInRefused(msg('errors:eventCheckin.selfFeeToPay'));
  if (r.status !== 'confirmed' || !r.today) throw new CheckInRefused(msg('errors:eventCheckin.selfNotToday'));
  const { rowCount } = await adminPool.query(
    `UPDATE evt_registrations SET checked_in_at = NOW(), check_in_method = $2
      WHERE id = $1 AND status = 'confirmed' AND checked_in_at IS NULL`,
    [registrationId, method],
  );
  if (rowCount) {
    await logAudit({
      tenantId, action: 'event_registration.checked_in', resourceType: 'event_registration',
      resourceId: registrationId, details: { method },
    });
  }
  return { checkedInNow: !!rowCount };
}
