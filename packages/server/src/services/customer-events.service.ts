import { languageLocale } from '@daystream/shared';
import { msgIn } from '../i18n';
import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';
import { findOrCreatePerson } from './person-identity.service';
import { getCancelSettings, customerCancelWindow } from './customer-cancellation.service';
import { promoteFromWaitlist, expireOffers } from './event-waitlist.service';
import { admissionEnrollment, chargedPeople } from './event-registration.service';
import { msg } from '../i18n';

/**
 * Events for customers (THE-20): the organisation's published events, registering and
 * paying for them (online by card or at reception), the customer's own registrations,
 * and cancelling within the limits the hosting business sets.
 *
 * Events belong to the organisation; money belongs to a business. A registration fee is sold
 * by the business that hosts the event: the business of the event's location, or, for
 * an event without a location, the business of the member of staff who created it. When
 * the customer belongs to another business of the organisation, a customer record is
 * found or created for them in the hosting business (matched by email), so the sale, the
 * receipt and any refund live there.
 */

export class CustomerEventError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); }
}

/** A registration that takes a place: confirmed, or pending and still held. */
export const HOLDS_PLACE = `(r.status = 'confirmed' OR (r.status = 'pending' AND (r.hold_expires_at IS NULL OR r.hold_expires_at > NOW())))`;

/** Minutes an online payment holds the place before it is released. */
export const ONLINE_HOLD_MINUTES = 10;

/**
 * Release online payments that were started but not finished in time: the registration
 * is cancelled, its open order voided, and the next person on the waitlist offered the
 * place. A place to be paid at reception stays held until the event starts (and after,
 * so reception can still take the payment at the door).
 */
export async function releaseExpiredOnlineHolds(eventId?: string): Promise<number> {
  const { rows } = await adminPool.query(
    `UPDATE evt_registrations SET status = 'cancelled', cancelled_at = NOW()
      WHERE status = 'pending' AND pay_at = 'online' AND hold_expires_at IS NOT NULL AND hold_expires_at <= NOW()
        ${eventId ? 'AND event_id = $1' : ''}
      RETURNING id, order_id, event_id`,
    eventId ? [eventId] : [],
  );
  for (const r of rows) {
    if (r.order_id) await adminPool.query(`UPDATE fin_orders SET status = 'voided', updated_at = NOW() WHERE id = $1 AND status = 'open'`, [r.order_id]);
  }
  // Waiting-list offers not taken in time expire too (stage 5b); the places go to the next people.
  const offered = await expireOffers(eventId);
  for (const id of new Set([...rows.map((r: any) => r.event_id as string), ...offered])) await promoteFromWaitlist(id).catch(() => undefined);
  return rows.length;
}

/** The business that hosts (and sells) an event; null when none can be told. */
export async function hostBusinessId(eventId: string): Promise<string | null> {
  const { rows } = await adminPool.query('SELECT business_id FROM evt_events WHERE id = $1', [eventId]);
  return rows[0]?.business_id ?? null;
}

export async function hostTaxRate(eventId: string, hostId: string | null): Promise<number> {
  const { rows } = await adminPool.query(
    `SELECT COALESCE(
        (SELECT tc.rate FROM evt_events e JOIN svc_tax_categories tc ON tc.id = e.tax_category_id WHERE e.id = $1),
        (SELECT rate FROM svc_tax_categories WHERE business_id = $2 AND is_default = true LIMIT 1),
        0) AS rate`,
    [eventId, hostId],
  );
  return Number(rows[0]?.rate || 0);
}

/** Customers with an active membership (any plan) at the hosting business may register for a members' event. */
async function hasActiveMembership(customerIds: string[], businessId: string | null): Promise<boolean> {
  if (!businessId || customerIds.length === 0) return false;
  const { rows } = await adminPool.query(
    `SELECT 1 FROM mbr_enrollments WHERE business_id = $1 AND customer_id = ANY($2) AND status = 'active' LIMIT 1`,
    [businessId, customerIds],
  );
  return rows.length > 0;
}

/**
 * First-time customers (David, 2026-10-22): no earlier completed visit (appointment) and no
 * earlier purchase (completed order) at the hosting business.
 */
async function isFirstTimeCustomer(customerIds: string[], businessId: string | null): Promise<boolean> {
  if (!businessId) return false;
  if (customerIds.length === 0) return true;
  const { rows } = await adminPool.query(
    `SELECT 1 FROM apt_bookings WHERE business_id = $1 AND customer_id = ANY($2) AND status = 'completed'
     UNION ALL
     SELECT 1 FROM fin_orders WHERE business_id = $1 AND customer_id = ANY($2) AND status IN ('completed', 'partially_refunded', 'refunded')
     LIMIT 1`,
    [businessId, customerIds],
  );
  return rows.length === 0;
}

/** What the customer qualifies for at the hosting business. */
interface Standing { member: boolean; firstTime: boolean; admitted: boolean }

/** Whether one of the customer's records has a membership at the business that includes event admission. */
async function hasEventAdmission(customerIds: string[], businessId: string | null): Promise<boolean> {
  if (!businessId || customerIds.length === 0) return false;
  for (const id of customerIds) if (await admissionEnrollment(adminPool, id, businessId)) return true;
  return false;
}

async function standingAt(customerIds: string[], businessId: string | null): Promise<Standing> {
  return {
    member: await hasActiveMembership(customerIds, businessId),
    firstTime: await isFirstTimeCustomer(customerIds, businessId),
    admitted: await hasEventAdmission(customerIds, businessId),
  };
}

/** Why the customer may not register themselves for the event (criterion 7); null when they may. */
function whoCanRegisterProblem(whoCanRegister: string | null | undefined, who: Standing): { message: string; code: string } | null {
  if (whoCanRegister === 'members' && !who.member) return { message: msg('errors:customerEvents.thisEventIsForMembersOnly'), code: 'MEMBERS_ONLY' };
  if (whoCanRegister === 'first_time' && !who.firstTime) return { message: msg('errors:customerEvents.thisEventIsForFirstTime'), code: 'FIRST_TIME_ONLY' };
  return null;
}

async function eventRows(where: string, params: any[]) {
  const { rows } = await adminPool.query(
    `SELECT e.id, e.slug, e.title, e.description, e.start_time, e.end_time, COALESCE(l.name, e.place_name) AS location_name,
            e.place_kind, e.place_address, e.capacity, e.registration_required, e.is_free, e.fee_cents, e.who_can_register, e.late_cancel_fee_cents, e.late_cancel_hours, e.payment_rule, e.schedule_id,
            e.status, e.cover_image_path, e.change_refund_until, c.name AS category_name,
            e.business_id AS host_business_id, b.name AS host_business_name, b.timezone AS host_timezone,
            b.currency AS currency,
            (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r WHERE r.event_id = e.id AND ${HOLDS_PLACE})
              + (SELECT COALESCE(SUM(w.group_size), 0)::int FROM evt_waitlist w WHERE w.event_id = e.id AND w.status = 'notified' AND w.expires_at > NOW()) AS taken
       FROM evt_events e
       LEFT JOIN evt_categories c ON c.id = e.category_id
       LEFT JOIN sys_locations l ON l.id = e.location_id
       LEFT JOIN sys_businesses b ON b.id = e.business_id
      WHERE ${where}
      ORDER BY e.start_time ASC`,
    params,
  );
  return rows;
}

async function myRegistrations(customerIds: string[], eventIds?: string[]) {
  if (customerIds.length === 0) return { regs: [] as any[], waits: [] as any[] };
  const { rows: regs } = await adminPool.query(
    `SELECT r.id, r.event_id, r.status, r.pay_at, r.group_size, r.amount_paid, r.reference_number, r.order_id,
            r.hold_expires_at, r.created_at, r.cancelled_at, r.refund_amount, r.member_enrollment_id, e.fee_cents,
            o.status AS order_status, o.total_amount AS order_total, o.order_number
       FROM evt_registrations r
       JOIN evt_events e ON e.id = r.event_id
       LEFT JOIN fin_orders o ON o.id = r.order_id
      WHERE r.customer_id = ANY($1) ${eventIds ? 'AND r.event_id = ANY($2)' : ''}
      ORDER BY r.created_at DESC`,
    eventIds ? [customerIds, eventIds] : [customerIds],
  );
  const { rows: waits } = await adminPool.query(
    `SELECT w.id, w.event_id, w.status, w.position, w.expires_at, w.created_at, w.group_size
       FROM evt_waitlist w
      WHERE w.customer_id = ANY($1) AND w.status IN ('waiting', 'notified') ${eventIds ? 'AND w.event_id = ANY($2)' : ''}`,
    eventIds ? [customerIds, eventIds] : [customerIds],
  );
  return { regs, waits };
}

function summary(e: any, who: Standing) {
  const problem = whoCanRegisterProblem(e.who_can_register, who);
  const fee = !e.is_free && e.fee_cents ? Number(e.fee_cents) : null;
  return {
    id: e.id, slug: e.slug, title: e.title, description: e.description,
    start_time: e.start_time, end_time: e.end_time, location_name: e.location_name, place_kind: e.place_kind, place_address: e.place_address,
    category_name: e.category_name, host_business_id: e.host_business_id, host_business_name: e.host_business_name,
    timezone: e.host_timezone || 'UTC', currency: e.currency || 'EUR',
    is_free: e.is_free, registration_required: e.registration_required,
    // null: no limit on the number of people (criterion 6)
    capacity: e.capacity, places_left: e.capacity === null ? null : Math.max(e.capacity - Number(e.taken || 0), 0),
    // The registration fee per person (design 6.9); null for a free event.
    fee_cents: fee,
    // What registering asks of the card on a paid event (part 5b-2); nothing on a free one.
    payment_rule: fee ? (e.payment_rule || 'no_card') : 'no_card',
    who_can_register: e.who_can_register || 'everyone',
    can_register: !problem,
    cannot_register_reason: problem?.message ?? null,
    // A membership that includes event admission: the customer does not pay for themselves.
    member_admission: !!fee && who.admitted,
  };
}

function registrationView(r: any, event: { start_time: string; change_refund_until?: string | null; late_cancel_fee_cents?: number | null; late_cancel_hours?: number | null }, settings: Awaited<ReturnType<typeof getCancelSettings>>) {
  // The event's late-cancel fee (part 5c): from when it applies, and what cancelling now would cost.
  const lateFrom = event.late_cancel_fee_cents && event.late_cancel_hours
    ? new Date(new Date(event.start_time).getTime() - Number(event.late_cancel_hours) * 3600000) : null;
  const lateFee = lateFrom && !r.member_enrollment_id && new Date() >= lateFrom ? Number(event.late_cancel_fee_cents) : 0;
  const active = r.status === 'confirmed' || r.status === 'pending';
  const window = customerCancelWindow(settings, event.start_time, new Date(), event.change_refund_until);
  const paid = r.order_status === 'completed' || r.order_status === 'partially_refunded';
  return {
    id: r.id, status: r.status, pay_at: r.pay_at, group_size: r.group_size,
    reference_number: r.reference_number, order_number: r.order_number, paid,
    member_admitted: !!r.member_enrollment_id,
    amount: paid ? r.order_total : (r.fee_cents || 0) * chargedPeople(r.group_size, r.member_enrollment_id),
    awaiting_payment: r.status === 'pending' ? (r.pay_at === 'online' ? 'online' : 'reception') : null,
    hold_expires_at: r.status === 'pending' && r.pay_at === 'online' ? r.hold_expires_at : null,
    can_cancel: active && window.allowed,
    cancel_until: active ? window.until : null,
    cancel_blocked_reason: active && !window.allowed ? window.reason : null,
    late_cancel_fee: active && !window.afterChange ? lateFee : 0,
    late_cancel_from: active && lateFrom && !r.member_enrollment_id ? lateFrom.toISOString() : null,
    // The event's date, time or place changed: a full refund to the card until cancel_until.
    changed_event: active && !!window.afterChange,
    refund_to: paid ? (window.afterChange ? 'card' : settings.cancel_refund_to) : null,
  };
}

/** Upcoming published events of the businesses the customer belongs to, with the customer's own status. */
export async function listForCustomer(tenantId: string, customerIds: string[]) {
  await releaseExpiredOnlineHolds();
  const events = await eventRows(
    `e.tenant_id = $1 AND e.status = 'published' AND e.start_time > NOW() AND e.deleted_at IS NULL
     AND e.business_id IN (SELECT business_id FROM cus_customers WHERE id = ANY($2::uuid[]))`, [tenantId, customerIds]);
  const { regs, waits } = await myRegistrations(customerIds, events.map((e) => e.id));
  const standing = new Map<string, Standing>();
  for (const hostId of new Set(events.map((e) => e.host_business_id).filter(Boolean))) {
    standing.set(hostId, await standingAt(customerIds, hostId));
  }
  return events.map((e) => {
    const mine = regs.find((r) => r.event_id === e.id && (r.status === 'confirmed' || r.status === 'pending'));
    const wait = waits.find((w) => w.event_id === e.id);
    return {
      ...summary(e, standing.get(e.host_business_id) || { member: false, firstTime: false, admitted: false }),
      my_status: mine ? (mine.status === 'pending' ? 'awaiting_payment' : 'registered') : wait ? 'waitlisted' : null,
    };
  });
}

/** One event as a customer sees it: its fee, whether they may register, totals with tax, and their own registration. */
export async function eventForCustomer(tenantId: string, eventId: string, customerIds: string[]) {
  await releaseExpiredOnlineHolds(eventId);
  const [e] = await eventRows(
    `e.tenant_id = $1 AND e.id = $2 AND e.status IN ('published', 'completed', 'cancelled') AND e.deleted_at IS NULL
     AND e.business_id IN (SELECT business_id FROM cus_customers WHERE id = ANY($3::uuid[]))`, [tenantId, eventId, customerIds]);
  if (!e) throw new CustomerEventError(msg('errors:customerEvents.eventNotFound'), 404, 'NOT_FOUND');
  const who = await standingAt(customerIds, e.host_business_id);
  const settings = await getCancelSettings(e.host_business_id, 'events');
  const { regs, waits } = await myRegistrations(customerIds, [e.id]);
  const taxRate = await hostTaxRate(e.id, e.host_business_id);
  const online = await canPayOnline(e.host_business_id);
  return {
    ...summary(e, who),
    status: e.status,
    open_for_registration: e.status === 'published' && new Date(e.start_time) > new Date(),
    is_member: who.member,
    is_first_time: who.firstTime,
    tax_rate: taxRate,
    pay_options: { online, reception: true },
    cancellation: {
      allowed: settings.customer_cancel_enabled,
      hours_before: settings.customer_cancel_enabled ? settings.customer_cancel_hours : null,
      refund_to: settings.cancel_refund_to,
    },
    my_registrations: regs.map((r) => registrationView(r, e, settings)),
    my_waitlist: waits.map((w) => ({ id: w.id, status: w.status, position: w.position, expires_at: w.expires_at, group_size: w.group_size })),
  };
}

/** What the booking widget's snippet opens (stage 6): all events, a category's, a repeating event's sessions, or one event. */
export interface WidgetEventsTarget { kind: 'all' | 'category' | 'schedule' | 'event'; id: string | null; name: string | null }

/** Resolve a snippet's id at a business; null when it names nothing of the business. */
export async function widgetEventsTarget(businessId: string, target: string | null | undefined): Promise<WidgetEventsTarget | null> {
  if (!target || target === 'events') return { kind: 'all', id: null, name: null };
  if (!/^[0-9a-f-]{36}$/i.test(target)) return null;
  const { rows } = await adminPool.query<{ kind: WidgetEventsTarget['kind']; name: string | null }>(
    `SELECT 'category' AS kind, name FROM evt_categories WHERE id = $1 AND business_id = $2
     UNION ALL SELECT 'schedule', settings->>'title' FROM evt_schedules WHERE id = $1 AND business_id = $2
     UNION ALL SELECT 'event', title FROM evt_events WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [target, businessId]);
  return rows[0] ? { kind: rows[0].kind, id: target, name: rows[0].name } : null;
}

/** An event as a visitor to the booking widget sees it, before signing in: nothing about the person. */
function visitorView(e: any) {
  const { can_register: _c, cannot_register_reason: _r, member_admission: _m, ...rest } = summary(e, { member: false, firstTime: true, admitted: false });
  return rest;
}

/**
 * The business's published upcoming events for the booking widget (stage 6): all of them, a category's, or a
 * repeating event's sessions; one event's snippet gives that event while it is open. Only the business's own.
 */
export async function eventsForVisitor(businessId: string, target: WidgetEventsTarget) {
  await releaseExpiredOnlineHolds();
  const filter = target.kind === 'category' ? 'AND e.category_id = $2'
    : target.kind === 'schedule' ? 'AND e.schedule_id = $2'
    : target.kind === 'event' ? 'AND e.id = $2' : '';
  const events = await eventRows(
    `e.business_id = $1 AND e.status = 'published' AND e.start_time > NOW() AND e.deleted_at IS NULL ${filter}`,
    target.id ? [businessId, target.id] : [businessId]);
  return events.map(visitorView);
}
/** The customer's own registrations and waitlist places, upcoming first. */
export async function myEvents(tenantId: string, customerIds: string[]) {
  await releaseExpiredOnlineHolds();
  const { regs, waits } = await myRegistrations(customerIds);
  const ids = Array.from(new Set([...regs.map((r) => r.event_id), ...waits.map((w) => w.event_id)]));
  if (ids.length === 0) return [];
  const events = await eventRows(`e.tenant_id = $1 AND e.id = ANY($2)`, [tenantId, ids]);
  const settingsOf = new Map<string, any>();
  for (const e of events) if (!settingsOf.has(e.host_business_id)) settingsOf.set(e.host_business_id, await getCancelSettings(e.host_business_id, 'events'));
  const out: any[] = [];
  for (const e of events) {
    const base = {
      event_id: e.id, title: e.title, start_time: e.start_time, end_time: e.end_time, location_name: e.location_name,
      host_business_name: e.host_business_name, timezone: e.host_timezone || 'UTC', currency: e.currency || 'EUR', event_status: e.status,
      upcoming: new Date(e.start_time) > new Date(),
    };
    for (const r of regs.filter((x) => x.event_id === e.id)) out.push({ ...base, kind: 'registration', ...registrationView(r, e, settingsOf.get(e.host_business_id)) });
    for (const w of waits.filter((x) => x.event_id === e.id)) out.push({ ...base, kind: 'waitlist', id: w.id, status: w.status, position: w.position, expires_at: w.expires_at, group_size: w.group_size });
  }
  // Upcoming first, soonest first; then past events, latest first.
  return out.sort((a, b) => {
    if (a.upcoming !== b.upcoming) return a.upcoming ? -1 : 1;
    const diff = new Date(a.start_time).getTime() - new Date(b.start_time).getTime();
    return a.upcoming ? diff : -diff;
  });
}

/** Whether the hosting business takes card payments online (a connected processor). */
export async function canPayOnline(businessId: string | null): Promise<boolean> {
  if (!businessId) return false;
  const { resolveConnectedAccount } = await import('./payment-methods.service');
  return !!(await resolveConnectedAccount({ ownerLevel: 'customer', businessId }).catch(() => null));
}

/**
 * The customer's record at the hosting business: one of their own records there, or a
 * new one made from the record they registered with (matched by email).
 */
export async function hostCustomerId(hostId: string, customerId: string, userId: string): Promise<string> {
  const { rows: src } = await adminPool.query(
    `SELECT c.id, c.business_id, c.tenant_id, c.first_name, c.last_name, c.email, c.phone FROM cus_customers c WHERE c.id = $1`, [customerId]);
  const me = src[0];
  if (!me) throw new CustomerEventError(msg('errors:customerEvents.customerNotFound'), 404, 'NOT_FOUND');
  if (me.business_id === hostId) return me.id;
  const { rows: there } = await adminPool.query(
    `SELECT id FROM cus_customers
      WHERE business_id = $1 AND status = 'active'
        AND (user_id = $2 OR (LOWER(email) = LOWER($3) AND $3 <> ''))
      ORDER BY (user_id = $2) DESC NULLS LAST LIMIT 1`,
    [hostId, userId, me.email || ''],
  );
  if (there[0]) return there[0].id;
  if (!me.email && !me.phone) throw new CustomerEventError(msg('errors:customerEvents.addAnEmailAddressToYour'), 400);
  const made = await findOrCreatePerson({
    businessId: hostId, tenantId: me.tenant_id, email: me.email, phone: me.phone,
    firstName: me.first_name, lastName: me.last_name, source: 'online_registration',
    sourceDetail: 'Event registration', userId, actorUserId: userId,
  });
  await adminPool.query('UPDATE cus_customers SET user_id = COALESCE(user_id, $2) WHERE id = $1', [made.person.id, userId]);
  return made.person.id;
}

/**
 * One person, one place per event (David, 2026-10-22): a person who already holds a place
 * (confirmed, or held for payment) or a waitlist place for the event cannot register again,
 * by themselves or through staff. To bring others, they choose more people when registering.
 * A person is matched across their customer records of the organisation by login or email.
 */
export async function assertNotAlreadyRegistered(eventId: string, customerId: string) {
  const { rows } = await adminPool.query(
    `WITH me AS (SELECT tenant_id, user_id, LOWER(NULLIF(email, '')) AS email FROM cus_customers WHERE id = $2),
          person AS (
            SELECT c.id FROM cus_customers c, me
             WHERE c.tenant_id = me.tenant_id
               AND (c.id = $2 OR (me.user_id IS NOT NULL AND c.user_id = me.user_id) OR (me.email IS NOT NULL AND LOWER(c.email) = me.email))
          )
     SELECT 'registered' AS what FROM evt_registrations r
      WHERE r.event_id = $1 AND r.customer_id IN (SELECT id FROM person) AND ${HOLDS_PLACE}
     UNION ALL
     SELECT 'waitlisted' FROM evt_waitlist w
      WHERE w.event_id = $1 AND w.customer_id IN (SELECT id FROM person) AND w.status = 'waiting'
     LIMIT 1`,
    [eventId, customerId],
  );
  if (rows[0]) {
    throw new CustomerEventError(rows[0].what === 'registered'
      ? 'Already registered for this event. To bring others, cancel and register again choosing more people, or contact the business.'
      : 'Already on the waitlist for this event', 409, 'ALREADY_REGISTERED');
  }
}

export type EventPaymentRule = 'no_card' | 'card_required' | 'charge_at_booking';

/** The event as a registration needs it: whether it is paid, its fee per person and its Reservation Payment Rule. */
export interface RegistrationTerms { paid: boolean; feeCents: number; paymentRule: EventPaymentRule }

async function termsOf(eventId: string): Promise<{ status: string; start_time: string; is_free: boolean; fee_cents: number | null; who_can_register: string; business_id: string; payment_rule: EventPaymentRule; registration_required: boolean } | null> {
  const { rows } = await adminPool.query(
    `SELECT start_time, status, is_free, fee_cents, who_can_register, business_id, payment_rule, registration_required FROM evt_events WHERE id = $1`, [eventId]);
  return rows[0] ?? null;
}

/** A paid event: not free and with a registration fee above 0 (design 6.9). A free event asks nothing of a card. */
export async function registrationTerms(eventId: string): Promise<RegistrationTerms> {
  const e = await termsOf(eventId);
  const feeCents = e && !e.is_free && e.fee_cents ? Number(e.fee_cents) : 0;
  return { paid: feeCents > 0, feeCents, paymentRule: feeCents > 0 ? (e?.payment_rule ?? 'no_card') : 'no_card' };
}

/**
 * Check a customer may register themselves for this event: open, not started, and one of the
 * people it is for (criterion 7: everyone, members, or first-time customers). Staff do not
 * go through this check: they can register anyone of the business.
 */
export async function assertCustomerMayRegister(eventId: string, customerIds: string[]): Promise<void> {
  const e = await termsOf(eventId);
  if (!e || e.status !== 'published') throw new CustomerEventError(msg('errors:customerEvents.thisEventIsNotOpenFor'), 409, 'CONFLICT');
  // No registration: people just come (stage 6).
  if (!e.registration_required) throw new CustomerEventError(msg('errors:customerEvents.noNeedToRegister'), 409, 'NO_REGISTRATION');
  if (new Date(e.start_time) <= new Date()) throw new CustomerEventError(msg('errors:customerEvents.thisEventHasAlreadyStarted'), 409, 'CONFLICT');
  if (e.who_can_register === 'everyone') return;
  const who: Standing = {
    member: e.who_can_register === 'members' ? await hasActiveMembership(customerIds, e.business_id) : false,
    firstTime: e.who_can_register === 'first_time' ? await isFirstTimeCustomer(customerIds, e.business_id) : false,
    admitted: false,
  };
  const problem = whoCanRegisterProblem(e.who_can_register, who);
  if (problem) throw new CustomerEventError(problem.message, 403, problem.code);
}

/**
 * The registration fee of a registration, sold by the hosting business: an open order with one
 * "event" line (unit price the fee, quantity the people charged, taxed at the event's tax),
 * linked to the registration. A member admitted by their membership is not charged.
 */
export async function createRegistrationOrder(registrationId: string, checkedOutBy: string) {
  const { rows } = await adminPool.query(
    `SELECT r.id, r.event_id, r.customer_id, r.group_size, r.order_id, r.member_enrollment_id, e.fee_cents, e.is_free, e.title
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id
      WHERE r.id = $1`,
    [registrationId],
  );
  const r = rows[0];
  if (!r) throw new CustomerEventError(msg('errors:customerEvents.registrationNotFound'), 404, 'NOT_FOUND');
  const people = chargedPeople(r.group_size, r.member_enrollment_id);
  if (r.is_free || !r.fee_cents || people === 0) {
    throw new CustomerEventError(msg('errors:customerEvents.thereIsNothingToPay'), 409, 'CONFLICT');
  }
  const hostId = await hostBusinessId(r.event_id);
  if (!hostId) throw new CustomerEventError(msg('errors:customerEvents.thisEventHasNoHostingBusiness'), 409, 'CONFLICT');
  if (r.order_id) {
    const { rows: o } = await adminPool.query(`SELECT id, status FROM fin_orders WHERE id = $1`, [r.order_id]);
    if (o[0]?.status === 'open') return { orderId: o[0].id as string, hostId };
  }
  const checkout = await import('./checkout.service');
  const order = await checkout.createOrder({ businessId: hostId, customerId: r.customer_id, checkedOutBy, notes: `Event: ${r.title}` });
  await checkout.addItem(order.id, {
    itemType: 'event', itemId: r.event_id, itemName: r.title, variantName: msg('email:event.registrationFee'),
    quantity: people, unitPrice: Number(r.fee_cents),
  });
  await adminPool.query(`UPDATE evt_registrations SET order_id = $2 WHERE id = $1`, [registrationId, order.id]);
  return { orderId: order.id as string, hostId };
}

/**
 * The person's live waiting-list offer for the event (stage 5b), matched across their customer records
 * of the organisation by login or email; null when they have none.
 */
export async function liveOfferFor(eventId: string, customerId: string): Promise<{ id: string; group_size: number; expires_at: string } | null> {
  const { rows } = await adminPool.query(
    `WITH me AS (SELECT tenant_id, user_id, LOWER(NULLIF(email, '')) AS email FROM cus_customers WHERE id = $2)
     SELECT w.id, w.group_size, w.expires_at FROM evt_waitlist w, me
      WHERE w.event_id = $1 AND w.status = 'notified' AND w.expires_at > NOW()
        AND w.customer_id IN (SELECT c.id FROM cus_customers c WHERE c.tenant_id = me.tenant_id
              AND (c.id = $2 OR (me.user_id IS NOT NULL AND c.user_id = me.user_id) OR (me.email IS NOT NULL AND LOWER(c.email) = me.email)))
      LIMIT 1`,
    [eventId, customerId],
  );
  return rows[0] ?? null;
}

/**
 * The registration's emails. 'reminder' is sent before the event at the business's reminder times and
 * 'message' carries what staff wrote to the people registered (part 5d).
 */
export type EventEmailKind = 'confirmed' | 'reserved' | 'cancelled' | 'reminder' | 'message';

/**
 * Event emails to the customer (David, 2026-10-22): registration confirmed, place reserved to
 * be paid at reception, registration cancelled. Transactional: queued like a booking
 * confirmation and covered by the "transactional emails" switch. Dates and times are
 * written in the hosting business's time zone. Never fails the action that sends it.
 */
export async function queueEventEmail(registrationId: string, kind: EventEmailKind, refund?: { amount: number; to: 'card' | 'credit' } | null, reason?: string | null,
  message?: { subject: string; body: string } | null): Promise<boolean> {
  try {
    const { rows } = await adminPool.query(
      `SELECT r.id, r.reference_number, r.group_size, r.customer_id, r.event_id, r.member_enrollment_id, e.is_free, e.fee_cents,
              e.registration_required, e.check_in_required, e.tenant_id,
              o.total_amount, o.status AS order_status,
              e.title, e.start_time, e.end_time, COALESCE((SELECT name FROM sys_locations WHERE id = e.location_id), e.place_name) AS location_name,
              c.business_id, c.email, c.first_name, c.last_name, c.preferred_language
         FROM evt_registrations r
         JOIN evt_events e ON e.id = r.event_id
         JOIN cus_customers c ON c.id = r.customer_id
         LEFT JOIN fin_orders o ON o.id = r.order_id
        WHERE r.id = $1`,
      [registrationId],
    );
    const r = rows[0];
    if (!r || !r.email) return false;
    // An event without registration sends nothing (people added at the door included).
    if (!r.registration_required) return false;
    const hostId = (await hostBusinessId(r.event_id)) || r.business_id;
    const { rows: biz } = await adminPool.query('SELECT timezone, currency FROM sys_businesses WHERE id = $1', [hostId]);
    const tz = biz[0]?.timezone || 'UTC';
    const currency = biz[0]?.currency || 'EUR';
    // In the customer's language (Phase 44, requirement 5): its wording and its date and amount format.
    const { customerLanguage } = await import('./recipient-language.service');
    const language = await customerLanguage(r.customer_id);
    const locale = languageLocale(language);
    const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: tz, ...o }).format(d);
    const start = new Date(r.start_time);
    const money = (c: number) => new Intl.NumberFormat(locale, { style: 'currency', currency }).format(c / 100);
    const fee = !r.is_free && r.fee_cents ? Number(r.fee_cents) : 0;
    const people = chargedPeople(r.group_size, r.member_enrollment_id);
    const toPay = r.total_amount ?? fee * people;
    // The registration fee and the people it is paid for; a member admitted by their membership says so.
    const feeText = fee > 0
      ? [people > 0 ? `${money(fee)}${people > 1 ? ` × ${people}` : ''}` : null,
         r.member_enrollment_id ? msgIn(language, 'email:event.memberAdmission') : null].filter(Boolean).join(' + ')
      : null;
    // The personal check-in link, on an event with check-in (confirmation, place reserved, reminder).
    let checkInLink: string | null = null;
    if (r.check_in_required && kind !== 'cancelled' && kind !== 'message') {
      const { getRegistrationLinkCode, checkInLinkUrl } = await import('./checkin-qr.service');
      checkInLink = await getRegistrationLinkCode(r.tenant_id, r.id).then(checkInLinkUrl).catch(() => null);
    }
    const { queueNotification } = await import('./booking-notifications.service');
    await queueNotification({
      businessId: r.business_id,
      type: kind === 'reminder' || kind === 'message' ? `event.${kind}` : `event.registration_${kind}`,
      recipientId: r.customer_id,
      recipientEmail: r.email,
      data: {
        language,
        check_in_link: checkInLink,
        customer_name: [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || null,
        event_title: r.title,
        when_text: `${fmt(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${fmt(start, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}–${fmt(new Date(r.end_time), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`,
        location: r.location_name || null,
        fee_text: feeText,
        booking_reference: r.reference_number,
        amount_text: kind === 'reserved' && toPay > 0 ? msgIn(language, 'email:event.payAtReception', { amount: money(toPay) }) : null,
        // Why staff cancelled it, as in an appointment's cancellation email (the Reason placeholder).
        reason: kind === 'cancelled' && reason ? reason : null,
        refund_text: kind === 'cancelled' && refund && refund.amount > 0
          ? msgIn(language, refund.to === 'credit' ? 'email:event.refundToCredit' : 'email:event.refundToCard', { amount: money(refund.amount) })
          : null,
        message_subject: kind === 'message' ? message?.subject ?? null : null,
        message_body: kind === 'message' ? message?.body ?? null : null,
      },
    });
    return true;
  } catch (e: any) {
    logger.warn(`Event email ${kind} for registration ${registrationId} not queued: ${e?.message || e}`);
    return false;
  }
}

/**
 * Finish an online payment of a registration fee (the card was confirmed in the browser): verify it at
 * the provider, complete the order and confirm the place. A place released while the card was being
 * confirmed is given back if one is free, else refunded. Used by the customer's events page and by the
 * public page of a waiting-list offer.
 */
export async function finishRegistrationPayment(registrationId: string, providerReference: string, actorUserId: string, tenantId: string) {
  const { rows } = await adminPool.query('SELECT id, event_id, order_id, status FROM evt_registrations WHERE id = $1', [registrationId]);
  const reg = rows[0];
  if (!reg) throw new CustomerEventError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  if (!providerReference) throw new CustomerEventError(msg('errors:events.providerReferenceRequired'));
  if (!reg.order_id) throw new CustomerEventError(msg('errors:events.thisRegistrationHasNoOnlinePayment'), 409, 'CONFLICT');
  const { rows: o } = await adminPool.query('SELECT business_id, status FROM fin_orders WHERE id = $1', [reg.order_id]);
  const checkout = await import('./checkout.service');
  const released = reg.status === 'cancelled';
  if (o[0]?.status === 'voided' && released) await adminPool.query(`UPDATE fin_orders SET status = 'open' WHERE id = $1`, [reg.order_id]);
  if (o[0]?.status !== 'completed') {
    try {
      await checkout.completeOrder(reg.order_id, o[0].business_id, { paymentMethod: 'card', oneTimeChargeRef: providerReference, checkedOutBy: actorUserId });
    } catch (e: any) { throw new CustomerEventError(e?.message || 'The payment was not completed', 402, e?.code || 'PAYMENT_DECLINED'); }
  }
  if (released) {
    const { rows: ev } = await adminPool.query(
      `SELECT e.capacity, (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r WHERE r.event_id = e.id AND ${HOLDS_PLACE}) AS taken,
              (SELECT group_size FROM evt_registrations WHERE id = $2) AS size
         FROM evt_events e WHERE e.id = $1`, [reg.event_id, reg.id]);
    if (ev[0] && (ev[0].capacity === null || ev[0].taken + ev[0].size <= ev[0].capacity)) {
      await adminPool.query(`UPDATE evt_registrations SET status = 'confirmed', cancelled_at = NULL, hold_expires_at = NULL WHERE id = $1`, [reg.id]);
    } else {
      await adminPool.query(`UPDATE evt_registrations SET status = 'pending' WHERE id = $1`, [reg.id]);
      await cancelOwnRegistration({ registrationId: reg.id, tenantId, userId: actorUserId, byCustomer: false });
      throw new CustomerEventError(msg('errors:events.thePlaceWasReleasedBeforeThe'), 409, 'PLACE_RELEASED');
    }
  }
  const paidReg = await markRegistrationPaid(reg.id);
  await queueEventEmail(reg.id, 'confirmed');
  return paidReg;
}

/** Once the registration fee's order is paid: the registration is confirmed and records what was paid. */
export async function markRegistrationPaid(registrationId: string) {
  const { rows } = await adminPool.query(
    `UPDATE evt_registrations r SET status = 'confirmed', hold_expires_at = NULL, amount_paid = o.total_amount
       FROM fin_orders o
      WHERE r.id = $1 AND o.id = r.order_id AND o.status = 'completed' AND r.status IN ('pending', 'confirmed')
      RETURNING r.*`,
    [registrationId],
  );
  if (!rows[0]) throw new CustomerEventError(msg('errors:customerEvents.thePaymentForThisRegistrationWas'), 409, 'CONFLICT');
  return rows[0];
}

/**
 * Cancel a registration and give the money back as the hosting business set it: to the
 * card, or as account credit. `byCustomer` applies the business's cancellation limits.
 *
 * The event's late-cancel fee (part 5c): a customer cancelling late has it applied; staff decide with
 * `lateFee` ('apply', or 'waive' for a full refund; waived unless they apply it, so a business cancelling
 * an event refunds everyone in full). After a date, time or place change it never applies (decision 14).
 * Paid: refunded less the fee. Nothing paid: the fee is charged (the card held, else an open order).
 */
export async function cancelOwnRegistration(args: {
  registrationId: string; tenantId: string; userId: string; byCustomer: boolean; lateFee?: 'apply' | 'waive';
  /** Staff, as for an appointment: where the refund goes (the setting's place by default), or no refund. */
  refundTo?: 'original' | 'account_credit' | 'none';
  /** Staff: why, told to the customer in the cancellation email. */
  reason?: string | null;
}) {
  const { rows } = await adminPool.query(
    `SELECT r.*, e.start_time, e.title, e.tenant_id, e.change_refund_until, o.status AS order_status, o.business_id AS order_business_id
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id LEFT JOIN fin_orders o ON o.id = r.order_id
      WHERE r.id = $1 AND e.tenant_id = $2`,
    [args.registrationId, args.tenantId],
  );
  const r = rows[0];
  if (!r) throw new CustomerEventError(msg('errors:customerEvents.registrationNotFound'), 404, 'NOT_FOUND');
  if (!['confirmed', 'pending'].includes(r.status)) throw new CustomerEventError(msg('errors:customerEvents.thisRegistrationIsAlreadyCancelled'), 409, 'CONFLICT');
  const hostId = await hostBusinessId(r.event_id);
  const settings = await getCancelSettings(hostId, 'events');
  // After a date, time or place change the money goes back to the card in full (decision 14).
  let afterChange = false;
  if (args.byCustomer) {
    const window = customerCancelWindow(settings, r.start_time, new Date(), r.change_refund_until);
    if (!window.allowed) throw new CustomerEventError(window.reason || 'It can no longer be cancelled online', 409, 'CANCEL_NOT_ALLOWED');
    afterChange = !!window.afterChange;
  }
  const chosen = !args.byCustomer && args.refundTo && args.refundTo !== 'none' ? (args.refundTo === 'account_credit' ? 'credit' : 'card') : null;
  const refundTo = afterChange ? 'card' : chosen ?? settings.cancel_refund_to;
  const noRefund = !args.byCustomer && args.refundTo === 'none';
  const { lateCancelTerms, chargeEventFee } = await import('./event-fees.service');
  const applyFee = !afterChange && (args.byCustomer || args.lateFee === 'apply');
  const terms = applyFee ? await lateCancelTerms(r.id) : null;
  const keepCents = terms?.keepCents ?? 0;

  // Money back first: if the refund fails, the place is kept and nothing changes.
  let refund: any = null;
  if (r.order_id && (r.order_status === 'completed' || r.order_status === 'partially_refunded')) {
    const { rows: lines } = await adminPool.query(
      `SELECT id, quantity - refunded_quantity AS left FROM fin_order_items WHERE order_id = $1 AND item_type = 'event' AND quantity > refunded_quantity`,
      [r.order_id],
    );
    // All of it kept as the late-cancel fee: nothing to refund.
    if (lines.length > 0 && terms && keepCents >= terms.paidCents) lines.length = 0;
    // Staff chose no refund: what was paid is kept.
    if (noRefund) lines.length = 0;
    if (lines.length > 0) {
      const { refundOrderLines } = await import('./order-refund.service');
      refund = await refundOrderLines({
        businessId: r.order_business_id, tenantId: args.tenantId, orderId: r.order_id,
        lines: lines.map((l: any) => ({ orderItemId: l.id, quantity: Number(l.left) })),
        reason: `Event registration cancelled${args.byCustomer ? ' by the customer' : ''}: ${r.title}${args.reason ? ` (${args.reason})` : ''}`,
        processedBy: args.userId,
        refundTo: refundTo === 'credit' ? 'account_credit' : 'original',
        keepCents,
      });
      if (refund.status === 'failed') throw new CustomerEventError(refund.failureReason || 'The refund failed', 502, 'REFUND_FAILED');
    }
  } else if (r.order_id && r.order_status === 'open') {
    await adminPool.query(`UPDATE fin_orders SET status = 'voided', updated_at = NOW() WHERE id = $1 AND status = 'open'`, [r.order_id]);
  }

  // Nothing was paid and the cancellation is late: the late-cancel fee is charged.
  let feeCharge: Awaited<ReturnType<typeof chargeEventFee>> | null = null;
  if (terms && terms.chargeCents > 0) feeCharge = await chargeEventFee(r.id, 'late_cancel', terms.chargeCents, args.userId);
  const lateFeeCents = keepCents + (feeCharge ? terms!.chargeCents : 0);
  const { rows: done } = await adminPool.query(
    `UPDATE evt_registrations SET status = 'cancelled', cancelled_at = NOW(), refund_amount = $2, late_cancel_fee_cents = $3
      WHERE id = $1 AND status IN ('confirmed', 'pending') RETURNING *`,
    [r.id, refund?.amountCents ?? 0, lateFeeCents || null],
  );
  await promoteFromWaitlist(r.event_id).catch((e) => logger.warn(`Waitlist not promoted after cancelling ${r.id}: ${e?.message || e}`));
  await queueEventEmail(r.id, 'cancelled', refund ? { amount: refund.amountCents, to: refundTo } : null, args.reason?.trim() || null);
  return {
    ...done[0],
    refund: refund ? { amount: refund.amountCents, to: refundTo, status: refund.status, reference: refund.referenceNumber } : null,
    // The late-cancel fee: kept from the refund, or charged (charged, or an open order to collect).
    late_cancel: lateFeeCents ? { kept: keepCents, charged: feeCharge ? terms!.chargeCents : 0, charge_status: feeCharge?.status ?? null } : null,
  };
}
