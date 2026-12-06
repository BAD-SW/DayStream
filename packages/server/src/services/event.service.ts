import type { PoolClient } from 'pg';
import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';
import { assertCategory } from './event-categories.service';
import { eventClashes } from './busy-times.service';
import type { Clash } from './busy-times.service';

/**
 * Events (spec 51, gap 6; design 6.2-6.6): something the business schedules and invites customers to.
 * Every event belongs to one business. Its category, staff, place (one of the business's locations,
 * optionally with resources, or an outside place that is only named), capacity (or no limit), and
 * whether it needs registration, check-in and payment are set event by event.
 */

function generateSlug(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').substring(0, 80);
}

/** A change the server refuses (shown to the user as it is). */
export class EventChangeError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); }
}

export type PlaceKind = 'location' | 'outside';
export type WhoCanRegister = 'everyone' | 'members' | 'first_time';
const WHO_CAN_REGISTER: WhoCanRegister[] = ['everyone', 'members', 'first_time'];
/** The Reservation Payment Rule of a paid event (part 5b-2), with the service options. */
export type EventPaymentRule = 'no_card' | 'card_required' | 'charge_at_booking';
const PAYMENT_RULES: EventPaymentRule[] = ['no_card', 'card_required', 'charge_at_booking'];
export interface EventStaffInput { user_id: string; role?: 'lead' | 'assistant' }

export interface EventInput {
  title?: string;
  description?: string | null;
  category_id?: string | null;
  start_time?: string;
  end_time?: string;
  place_kind?: PlaceKind;
  location_id?: string | null;
  place_name?: string | null;
  place_address?: string | null;
  /** null: no limit on the number of people. */
  capacity?: number | null;
  registration_required?: boolean;
  /** Left out: on when registration or payment is required (criterion 8). */
  check_in_required?: boolean;
  is_free?: boolean;
  /** The registration fee per person, in cents (a paid event; stage 4). */
  fee_cents?: number | null;
  /** Who can register: everyone, members (an active membership at the business) or first-time customers. */
  who_can_register?: WhoCanRegister;
  /** Hours a waiting-list offer holds the place on a paid event (stage 5b); never past the start. */
  offer_hold_hours?: number;
  /** What registering asks of the customer's card on a paid event (part 5b-2). */
  payment_rule?: EventPaymentRule;
  /** Late-cancel fee (cents) and from how many hours before the start it applies; no-show fee (cents). Null: none (part 5c). */
  late_cancel_fee_cents?: number | null;
  late_cancel_hours?: number | null;
  no_show_fee_cents?: number | null;
  tax_category_id?: string | null;
  cover_image_path?: string | null;
  tags?: string[] | null;
  cancellation_policy?: string | null;
  staff?: EventStaffInput[];
  resource_ids?: string[];
}

export interface EventFilters {
  categoryId?: string;
  status?: string;
  from?: string;
  to?: string;
  search?: string;
  staffId?: string;
  /** true: only deleted (archived) events; otherwise deleted events are left out. */
  deleted?: boolean;
  page?: number;
  limit?: number;
}

const EVENT_COLUMNS = `
  e.*,
  c.name AS category_name, c.colour AS category_colour,
  l.name AS location_name,
  (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r
    WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending')) AS registered,
  (SELECT COUNT(*)::int FROM evt_registrations r
    WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending')) AS registrations_count,
  (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r
    WHERE r.event_id = e.id AND r.checked_in_at IS NOT NULL) AS checked_in,
  (SELECT COUNT(*)::int FROM evt_waitlist w WHERE w.event_id = e.id AND w.status IN ('waiting', 'notified')) AS waiting,
  COALESCE((SELECT json_agg(json_build_object('user_id', s.user_id, 'role', s.role,
              'name', NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), '')) ORDER BY s.role, u.first_name)
              FROM evt_event_staff s JOIN usr_users u ON u.id = s.user_id WHERE s.event_id = e.id), '[]') AS staff,
  COALESCE((SELECT json_agg(json_build_object('resource_id', er.resource_id, 'name', rr.name) ORDER BY rr.name)
              FROM evt_event_resources er JOIN res_resources rr ON rr.id = er.resource_id WHERE er.event_id = e.id), '[]') AS resources`;
const EVENT_FROM = `
  FROM evt_events e
  LEFT JOIN evt_categories c ON c.id = e.category_id
  LEFT JOIN sys_locations l ON l.id = e.location_id`;

/** The settings an event ends up with after `input` is applied to `current`, checked (criteria 3-9). */
export async function resolveSettings(businessId: string, input: EventInput, current?: Record<string, unknown>) {
  const pick = <K extends keyof EventInput>(k: K, fallback: unknown) => (input[k] !== undefined ? input[k] : fallback);
  const s = {
    title: String(pick('title', current?.title ?? '')).trim(),
    start_time: pick('start_time', current?.start_time) as string | Date | undefined,
    end_time: pick('end_time', current?.end_time) as string | Date | undefined,
    place_kind: (pick('place_kind', current?.place_kind ?? 'location') as PlaceKind),
    location_id: pick('location_id', current?.location_id ?? null) as string | null,
    place_name: (pick('place_name', current?.place_name ?? null) as string | null)?.trim() || null,
    place_address: (pick('place_address', current?.place_address ?? null) as string | null)?.trim() || null,
    capacity: pick('capacity', current?.capacity ?? null) as number | null,
    registration_required: pick('registration_required', current?.registration_required ?? true) as boolean,
    is_free: pick('is_free', current?.is_free ?? true) as boolean,
    check_in_required: input.check_in_required as boolean | undefined,
    fee_cents: pick('fee_cents', current?.fee_cents ?? null) as number | null,
    who_can_register: pick('who_can_register', current?.who_can_register ?? 'everyone') as WhoCanRegister,
    offer_hold_hours: Number(pick('offer_hold_hours', current?.offer_hold_hours ?? 4)),
    payment_rule: pick('payment_rule', current?.payment_rule ?? 'no_card') as EventPaymentRule,
    late_cancel_fee_cents: pick('late_cancel_fee_cents', current?.late_cancel_fee_cents ?? null) as number | null,
    late_cancel_hours: pick('late_cancel_hours', current?.late_cancel_hours ?? null) as number | null,
    no_show_fee_cents: pick('no_show_fee_cents', current?.no_show_fee_cents ?? null) as number | null,
  };
  // A paid event charges one registration fee per person (stage 4); a free one has none. A paid draft may
  // be saved without its fee, but cannot be published without it.
  if (s.is_free) s.fee_cents = null;
  else if (s.fee_cents !== null && s.fee_cents !== undefined && (!Number.isInteger(Number(s.fee_cents)) || Number(s.fee_cents) < 1)) throw new EventChangeError(msg('errors:event.feeInvalid'));
  if (!WHO_CAN_REGISTER.includes(s.who_can_register)) throw new EventChangeError(msg('errors:event.whoCanRegisterInvalid'));
  if (!Number.isInteger(s.offer_hold_hours) || s.offer_hold_hours < 1 || s.offer_hold_hours > 168) throw new EventChangeError(msg('errors:event.offerHoldInvalid'));
  if (!PAYMENT_RULES.includes(s.payment_rule)) throw new EventChangeError(msg('errors:event.paymentRuleInvalid'));
  // A free event asks nothing of the customer's card.
  if (s.is_free) s.payment_rule = 'no_card';
  // The fees of the event (part 5c): fixed amounts, both optional. A late-cancel fee says from when it applies.
  const cents = (v: number | null | undefined) => (v === null || v === undefined || Number(v) === 0 ? null : Number(v));
  s.late_cancel_fee_cents = cents(s.late_cancel_fee_cents);
  s.no_show_fee_cents = cents(s.no_show_fee_cents);
  for (const v of [s.late_cancel_fee_cents, s.no_show_fee_cents]) if (v !== null && (!Number.isInteger(v) || v < 1)) throw new EventChangeError(msg('errors:event.cancelFeeInvalid'));
  // Paid events only (owner): a free event has neither fee. The no-show fee only when the rule takes a card
  // without charging it, so a no-show paid nothing up front and their card is held.
  if (s.is_free) { s.late_cancel_fee_cents = null; s.no_show_fee_cents = null; }
  if (s.payment_rule !== 'card_required') s.no_show_fee_cents = null;
  // The late-cancel fee needs a rule that takes a card: "Not required for reservation" cannot charge it (owner).
  if (s.payment_rule === 'no_card') s.late_cancel_fee_cents = null;
  if (s.late_cancel_fee_cents === null) s.late_cancel_hours = null;
  else if (!Number.isInteger(Number(s.late_cancel_hours)) || Number(s.late_cancel_hours) < 1 || Number(s.late_cancel_hours) > 720) throw new EventChangeError(msg('errors:event.lateCancelHoursInvalid'));
  else s.late_cancel_hours = Number(s.late_cancel_hours);
  // A paid event always has registration (owner, Dec 2026; and check-in, below); a free one may go without.
  if (!s.is_free) s.registration_required = true;
  if (!s.title) throw new EventChangeError(msg('errors:event.titleRequired'));
  if (!s.start_time || !s.end_time) throw new EventChangeError(msg('errors:event.timesRequired'));
  if (!(new Date(s.end_time) > new Date(s.start_time))) throw new EventChangeError(msg('errors:event.theEventMustEndAfterIt'));
  if (s.capacity !== null && (!Number.isInteger(Number(s.capacity)) || Number(s.capacity) < 1)) throw new EventChangeError(msg('errors:event.capacityInvalid'));
  if (s.place_kind === 'outside') {
    if (!s.place_name) throw new EventChangeError(msg('errors:event.placeNameRequired'));
    s.location_id = null;
  } else {
    if (!s.location_id) throw new EventChangeError(msg('errors:event.locationRequired'));
    const { rows } = await adminPool.query(
      `SELECT 1 FROM sys_locations WHERE id::text = $1 AND business_id = $2 AND status = 'active'`, [s.location_id, businessId]);
    if (!rows.length) throw new EventChangeError(msg('errors:event.locationNotFound'));
    s.place_name = null; s.place_address = null;
  }
  // Check-in starts on when registration or payment is required, and a paid event, whose people may
  // pay at the door, always checks in (criterion 8).
  const checkIn = s.check_in_required ?? (input.registration_required !== undefined || input.is_free !== undefined || !current
    ? (s.registration_required || !s.is_free)
    : (current?.check_in_required as boolean));
  if (!s.is_free && !checkIn) throw new EventChangeError(msg('errors:event.paidEventNeedsCheckIn'));
  return { ...s, check_in_required: checkIn };
}

/** Staff must work in the business; resources must be the business's (criteria 4 and 5). */
/**
 * An event held in a resource takes at most as many people as the resource holds, and cannot be "no limit"
 * (owner, Dec 2026): a Zumba class in the Gym (10) takes up to 10. With several resources (the Gym and a sound
 * system) the space is the one that holds the most.
 */
export async function resourceLimit(businessId: string, resourceIds?: string[] | null): Promise<{ capacity: number; name: string } | null> {
  const ids = [...new Set((resourceIds ?? []).filter(Boolean))];
  if (ids.length === 0) return null;
  const { rows } = await adminPool.query<{ capacity: number; name: string }>(
    `SELECT capacity, name FROM res_resources WHERE id::text = ANY($1::text[]) AND business_id = $2 ORDER BY capacity DESC, name LIMIT 1`,
    [ids, businessId]);
  return rows[0] ?? null;
}

export async function assertCapacityFitsResources(businessId: string, capacity: number | null, resourceIds?: string[] | null): Promise<void> {
  const limit = await resourceLimit(businessId, resourceIds);
  if (!limit) return;
  if (capacity === null || capacity === undefined || Number(capacity) > limit.capacity) {
    throw new EventChangeError(msg('errors:event.capacityOverResource', { name: limit.name, capacity: limit.capacity }));
  }
}

export async function checkPeopleAndResources(businessId: string, staff?: EventStaffInput[], resourceIds?: string[]): Promise<void> {
  if (staff?.length) {
    const ids = [...new Set(staff.map((s) => s.user_id))];
    const { rows } = await adminPool.query(
      `SELECT id FROM usr_users WHERE id::text = ANY($1::text[]) AND business_id = $2 AND status = 'active' AND persona <> 'customer'`,
      [ids, businessId]);
    if (rows.length !== ids.length) throw new EventChangeError(msg('errors:event.chooseAStaffMemberOfThis'));
  }
  if (resourceIds?.length) {
    const ids = [...new Set(resourceIds)];
    const { rows } = await adminPool.query(
      `SELECT id FROM res_resources WHERE id::text = ANY($1::text[]) AND business_id = $2 AND status = 'active'`, [ids, businessId]);
    if (rows.length !== ids.length) throw new EventChangeError(msg('errors:event.resourceNotFound'));
  }
}

export async function writeStaff(client: Pick<PoolClient, 'query'>, tenantId: string, businessId: string, eventId: string, staff: EventStaffInput[]): Promise<void> {
  await client.query('DELETE FROM evt_event_staff WHERE event_id = $1', [eventId]);
  for (const s of staff) {
    await client.query(
      `INSERT INTO evt_event_staff (tenant_id, business_id, event_id, user_id, role) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (event_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = NOW()`,
      [tenantId, businessId, eventId, s.user_id, s.role === 'assistant' ? 'assistant' : 'lead']);
  }
}

export async function writeResources(client: Pick<PoolClient, 'query'>, tenantId: string, businessId: string, eventId: string, resourceIds: string[]): Promise<void> {
  await client.query('DELETE FROM evt_event_resources WHERE event_id = $1', [eventId]);
  for (const id of [...new Set(resourceIds)]) {
    await client.query(
      `INSERT INTO evt_event_resources (tenant_id, business_id, event_id, resource_id) VALUES ($1, $2, $3, $4)`,
      [tenantId, businessId, eventId, id]);
  }
}

export type EventSettings = Awaited<ReturnType<typeof resolveSettings>>;

/**
 * Write one event row with its staff and resources, inside the caller's transaction. A schedule's
 * sessions are written here too, with their schedule, date and status (a single event starts as a draft).
 */
export async function insertEvent(
  client: Pick<PoolClient, 'query'>, tenantId: string, businessId: string, s: EventSettings, input: EventInput, userId: string | null,
  session?: { scheduleId: string; occursOn: string; status: 'draft' | 'published' },
): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO evt_events (
       tenant_id, business_id, category_id, title, slug, description, start_time, end_time,
       place_kind, location_id, place_name, place_address, capacity,
       registration_required, check_in_required, is_free, tax_category_id, cover_image_path, tags,
       cancellation_policy, created_by, status, schedule_id, occurs_on, fee_cents, who_can_register, offer_hold_hours, payment_rule,
       late_cancel_fee_cents, late_cancel_hours, no_show_fee_cents
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31) RETURNING id`,
    [tenantId, businessId, input.category_id || null, s.title, `${generateSlug(s.title)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      input.description || null, s.start_time, s.end_time, s.place_kind, s.location_id, s.place_name, s.place_address,
      s.capacity, s.registration_required, s.check_in_required, s.is_free, input.tax_category_id || null,
      input.cover_image_path || null, input.tags || null, input.cancellation_policy || null, userId,
      session?.status ?? 'draft', session?.scheduleId ?? null, session?.occursOn ?? null, s.fee_cents ?? null, s.who_can_register, s.offer_hold_hours, s.payment_rule,
      s.late_cancel_fee_cents, s.late_cancel_hours, s.no_show_fee_cents]);
  const id = rows[0].id as string;
  if (input.staff?.length) await writeStaff(client, tenantId, businessId, id, input.staff);
  if (s.place_kind === 'location' && input.resource_ids?.length) await writeResources(client, tenantId, businessId, id, input.resource_ids);
  return id;
}

/** Create an event (as a draft). */
export async function createEvent(tenantId: string, businessId: string, input: EventInput, userId: string) {
  const s = await resolveSettings(businessId, input);
  await assertCategory(input.category_id, businessId);
  await checkPeopleAndResources(businessId, input.staff, s.place_kind === 'location' ? input.resource_ids : []);
  await assertCapacityFitsResources(businessId, s.capacity, s.place_kind === 'location' ? input.resource_ids : []);
  const client = await adminPool.connect();
  let id: string;
  try {
    await client.query('BEGIN');
    id = await insertEvent(client, tenantId, businessId, s, input, userId);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  const clashes = await clashesOf(id, businessId);
  await logAudit({ tenantId, userId, action: 'event.created', resourceType: 'event', resourceId: id, details: { title: s.title, ...(clashes.length ? { clashes } : {}) } });
  return { ...(await getEventById(id, businessId)), clashes };
}

/**
 * What a saved event clashes with (criterion 14): its staff's and resources' appointments and other events,
 * and its location's opening hours. A warning only: the event is saved anyway.
 */
async function clashesOf(eventId: string, businessId: string): Promise<Clash[]> {
  const ev = await getEventById(eventId, businessId);
  if (!ev || ev.status === 'cancelled' || ev.deleted_at) return [];
  return eventClashes({
    businessId, start: ev.start_time, end: ev.end_time, locationId: ev.location_id, excludeEventId: eventId,
    staffIds: (ev.staff as Array<{ user_id: string }>).map((s) => s.user_id),
    resourceIds: (ev.resources as Array<{ resource_id: string }>).map((r) => r.resource_id),
  });
}

/** A business's events with filters and pagination (soonest first). */
export async function getEvents(businessId: string, filters: EventFilters = {}) {
  const conditions = ['e.business_id = $1', filters.deleted ? 'e.deleted_at IS NOT NULL' : 'e.deleted_at IS NULL'];
  const params: unknown[] = [businessId];
  const add = (sql: string, value: unknown) => { params.push(value); conditions.push(sql.replace('?', `$${params.length}`)); };
  if (filters.categoryId) add('e.category_id::text = ?', filters.categoryId);
  if (filters.status) add('e.status = ?', filters.status);
  if (filters.from) add('e.end_time > ?::timestamptz', filters.from);
  if (filters.to) add('e.start_time < ?::timestamptz', filters.to);
  if (filters.staffId) add('EXISTS (SELECT 1 FROM evt_event_staff s WHERE s.event_id = e.id AND s.user_id::text = ?)', filters.staffId);
  if (filters.search) {
    params.push(`%${filters.search}%`);
    conditions.push(`(e.title ILIKE $${params.length} OR e.description ILIKE $${params.length})`);
  }
  const page = filters.page || 1;
  const limit = Math.min(filters.limit || 50, 200);
  const where = conditions.join(' AND ');
  const { rows } = await adminPool.query(
    `SELECT ${EVENT_COLUMNS} ${EVENT_FROM} WHERE ${where} ORDER BY e.start_time ASC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params);
  const { rows: count } = await adminPool.query(`SELECT COUNT(*)::int AS total FROM evt_events e WHERE ${where}`, params);
  return { events: rows, total: count[0].total, page, limit };
}

/** One event of the business, with its category, staff, resources and counts. */
export async function getEventById(id: string, businessId: string) {
  const { rows } = await adminPool.query(`SELECT ${EVENT_COLUMNS} ${EVENT_FROM} WHERE e.id = $1 AND e.business_id = $2`, [id, businessId]);
  return rows[0] || null;
}

/**
 * Change an event. Changes to a published event stay live (decision 14). Capacity cannot go below the
 * places already taken. When the date, time or place changes while people are registered, the refund
 * window opens (`change_refund_until`, events.change_refund_days of the business) and the result says
 * so in `material_change`, so the window can offer to tell them.
 */
export async function updateEvent(id: string, tenantId: string, businessId: string, input: EventInput, userId: string) {
  const { rows: before } = await adminPool.query(
    `SELECT e.*,
            (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending')) AS taken,
            (SELECT COUNT(*)::int FROM evt_registrations r WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending')) AS registrations
       FROM evt_events e WHERE e.id = $1 AND e.business_id = $2`,
    [id, businessId]);
  const old = before[0];
  if (!old) return null;
  const s = await resolveSettings(businessId, input, old);
  if (s.capacity !== null && Number(s.capacity) < old.taken) {
    throw new EventChangeError(msg('errors:event.capacityCannotBeLowerThanThe', { taken: old.taken, value: old.taken === 1 ? 'place' : 'places' }));
  }
  if (input.category_id !== undefined) await assertCategory(input.category_id, businessId);
  await checkPeopleAndResources(businessId, input.staff, s.place_kind === 'location' ? input.resource_ids : []);
  // The resources it will use: those given, else those it has.
  const usesIds = s.place_kind !== 'location' ? [] : input.resource_ids !== undefined ? input.resource_ids
    : (await adminPool.query<{ resource_id: string }>('SELECT resource_id::text AS resource_id FROM evt_event_resources WHERE event_id = $1', [id])).rows.map((r) => r.resource_id);
  await assertCapacityFitsResources(businessId, s.capacity, usesIds);

  const changedTime = (k: 'start_time' | 'end_time') => new Date(s[k] as string).getTime() !== new Date(old[k]).getTime();
  const material = changedTime('start_time') || changedTime('end_time')
    || s.place_kind !== old.place_kind || (s.location_id || null) !== (old.location_id || null) || (s.place_name || null) !== (old.place_name || null);

  const columns: Record<string, unknown> = {
    title: s.title, start_time: s.start_time, end_time: s.end_time, place_kind: s.place_kind, location_id: s.location_id,
    place_name: s.place_name, place_address: s.place_address, capacity: s.capacity,
    registration_required: s.registration_required, check_in_required: s.check_in_required, is_free: s.is_free,
    fee_cents: s.fee_cents ?? null, who_can_register: s.who_can_register, offer_hold_hours: s.offer_hold_hours, payment_rule: s.payment_rule,
    late_cancel_fee_cents: s.late_cancel_fee_cents, late_cancel_hours: s.late_cancel_hours, no_show_fee_cents: s.no_show_fee_cents,
  };
  for (const k of ['description', 'category_id', 'tax_category_id', 'cover_image_path', 'tags', 'cancellation_policy'] as const) {
    if (input[k] !== undefined) columns[k] = input[k] === '' ? null : input[k];
  }
  const keys = Object.keys(columns);
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE evt_events SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = NOW() WHERE id = $${keys.length + 1} AND business_id = $${keys.length + 2}`,
      [...keys.map((k) => columns[k]), id, businessId]);
    if (input.staff !== undefined) await writeStaff(client, tenantId, businessId, id, input.staff);
    if (input.resource_ids !== undefined || s.place_kind === 'outside') {
      await writeResources(client, tenantId, businessId, id, s.place_kind === 'location' ? (input.resource_ids ?? []) : []);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  const clashes = await clashesOf(id, businessId);
  await logAudit({ tenantId, userId, action: 'event.updated', resourceType: 'event', resourceId: id, details: { ...(input as Record<string, unknown>), ...(clashes.length ? { clashes } : {}) } });

  const updated = { ...(await getEventById(id, businessId)), clashes };
  if (material && old.registrations > 0) {
    const { getCancelSettings } = await import('./customer-cancellation.service');
    const days = (await getCancelSettings(businessId, 'events')).change_refund_days;
    const { rows: opened } = await adminPool.query(
      `UPDATE evt_events SET change_refund_until = LEAST(NOW() + make_interval(days => $2::int), start_time) WHERE id = $1 RETURNING change_refund_until`,
      [id, days]);
    return { ...updated, change_refund_until: opened[0].change_refund_until,
      material_change: { registrations: old.registrations, refund_until: opened[0].change_refund_until, refund_days: days } };
  }
  return updated;
}

/** Take a published event back to draft (decision 14): only while nobody is registered or waiting. */
export async function unpublishEvent(id: string, tenantId: string, businessId: string, userId?: string) {
  const { rows: held } = await adminPool.query(
    `SELECT (SELECT COUNT(*)::int FROM evt_registrations r WHERE r.event_id = $1 AND r.status IN ('confirmed', 'pending')) AS registrations,
            (SELECT COUNT(*)::int FROM evt_waitlist w WHERE w.event_id = $1 AND w.status IN ('waiting', 'notified')) AS waiting`, [id]);
  if (held[0].registrations > 0 || held[0].waiting > 0) throw new EventChangeError(msg('errors:event.peopleAreRegisteredOrWaitingIt'));
  const { rows } = await adminPool.query(
    `UPDATE evt_events SET status = 'draft', updated_at = NOW() WHERE id = $1 AND business_id = $2 AND status = 'published' RETURNING id`, [id, businessId]);
  if (!rows[0]) throw new EventChangeError(msg('errors:event.onlyAPublishedEventCanBe'));
  await logAudit({ tenantId, userId, action: 'event.unpublished', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

/** Publish an event: customers can see it (and register, when it takes registrations). A paid event needs its registration fee. */
export async function publishEvent(id: string, tenantId: string, businessId: string, userId?: string) {
  const ev = await getEventById(id, businessId);
  if (!ev) throw new EventChangeError(msg('errors:event.eventNotFound'), 404, 'NOT_FOUND');
  // A paid event needs its registration fee before customers can see it (stage 4).
  if (!ev.is_free && !(Number(ev.fee_cents) > 0)) throw new EventChangeError(msg('errors:event.addTheRegistrationFee'));
  const { rows } = await adminPool.query(
    `UPDATE evt_events SET status = 'published', updated_at = NOW() WHERE id = $1 AND business_id = $2 AND status = 'draft' RETURNING id`, [id, businessId]);
  if (!rows[0]) throw new EventChangeError(msg('errors:event.eventNotFoundOrNotIn'));
  await logAudit({ tenantId, userId, action: 'event.published', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

/**
 * What cancelling an event will do (David, 2026-10-29), shown before the person confirms: how many
 * registrations are cancelled, how many paid registrations are refunded and for how much, where the money
 * goes (the business's event setting: card or account credit), and how many leave the waiting list.
 */
export async function cancelPreview(id: string, businessId: string) {
  const { rows: ev } = await adminPool.query('SELECT id, status FROM evt_events WHERE id = $1 AND business_id = $2', [id, businessId]);
  if (!ev[0]) throw new EventChangeError(msg('errors:event.eventNotFound'), 404, 'NOT_FOUND');
  const { rows: [counts] } = await adminPool.query(
    `SELECT (SELECT COUNT(*)::int FROM evt_registrations WHERE event_id = $1 AND status IN ('confirmed', 'pending')) AS registrations,
            (SELECT COUNT(*)::int FROM evt_waitlist WHERE event_id = $1 AND status IN ('waiting', 'notified')) AS waiting`, [id]);
  // Paid = the registration fee's order is completed (or partly refunded) and still has event lines to refund.
  const { rows: paid } = await adminPool.query(
    `SELECT COUNT(DISTINCT r.id)::int AS paid, COALESCE(SUM(oi.line_left), 0)::int AS amount, MAX(b.currency) AS currency
       FROM evt_registrations r
       JOIN fin_orders o ON o.id = r.order_id AND o.status IN ('completed', 'partially_refunded')
       LEFT JOIN sys_businesses b ON b.id = o.business_id
       JOIN LATERAL (
         SELECT SUM(ROUND((oi.quantity - oi.refunded_quantity)::numeric / NULLIF(oi.quantity, 0) * (oi.unit_price * oi.quantity - COALESCE(oi.discount_amount, 0) + COALESCE(oi.tax_amount, 0))))::int AS line_left
           FROM fin_order_items oi WHERE oi.order_id = o.id AND oi.item_type = 'event' AND oi.quantity > oi.refunded_quantity
       ) oi ON oi.line_left > 0
      WHERE r.event_id = $1 AND r.status IN ('confirmed', 'pending')`, [id]);
  const { getCancelSettings } = await import('./customer-cancellation.service');
  const settings = await getCancelSettings(businessId, 'events');
  return {
    status: ev[0].status, registrations: counts.registrations, waiting: counts.waiting,
    paid_registrations: paid[0]?.paid || 0, refund_amount: paid[0]?.amount || 0, currency: paid[0]?.currency || 'EUR',
    refund_to: settings?.cancel_refund_to === 'credit' ? 'credit' : 'card',
  };
}

/** Cancel an event: the waiting list goes, each registration is cancelled (refunded and told), then the event. */
export async function cancelEvent(id: string, tenantId: string, businessId: string, userId: string) {
  const { rows: ev } = await adminPool.query(
    `SELECT id FROM evt_events WHERE id = $1 AND business_id = $2 AND status IN ('draft','published')`, [id, businessId]);
  if (!ev[0]) throw new EventChangeError(msg('errors:event.eventNotFoundOrCannotBe'));
  await adminPool.query(`UPDATE evt_waitlist SET status = 'expired' WHERE event_id = $1 AND status IN ('waiting', 'notified')`, [id]);
  const { cancelOwnRegistration } = await import('./customer-events.service');
  const { rows: regs } = await adminPool.query(
    `SELECT id FROM evt_registrations WHERE event_id = $1 AND status IN ('confirmed', 'pending') ORDER BY created_at`, [id]);
  const failed: string[] = [];
  for (const r of regs) {
    try { await cancelOwnRegistration({ registrationId: r.id, tenantId, userId, byCustomer: false }); }
    catch (err: unknown) { failed.push((err as Error)?.message || 'not cancelled'); }
  }
  if (failed.length > 0) {
    throw new EventChangeError(msg('errors:event.theEventWasNotCancelledOf', { length: failed.length, length2: regs.length, value: failed[0] }));
  }
  const { rows } = await adminPool.query(
    `UPDATE evt_events SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND business_id = $2 AND status IN ('draft','published') RETURNING id`,
    [id, businessId]);
  if (!rows[0]) throw new EventChangeError(msg('errors:event.eventNotFoundOrCannotBe'));
  await logAudit({ tenantId, userId, action: 'event.cancelled', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

export class EventArchiveError extends EventChangeError {}

/**
 * Delete an event (David, 2026-10-28): it is archived, not erased, and can be restored. Only an event
 * with no registrations and nobody on its waiting list can be deleted; one that has them is cancelled first.
 */
export async function archiveEvent(id: string, tenantId: string, businessId: string, userId: string) {
  const { rows: ev } = await adminPool.query('SELECT id, deleted_at FROM evt_events WHERE id = $1 AND business_id = $2', [id, businessId]);
  if (!ev[0]) throw new EventArchiveError(msg('errors:event.eventNotFound'), 404, 'NOT_FOUND');
  if (ev[0].deleted_at) throw new EventArchiveError(msg('errors:event.thisEventIsAlreadyDeleted'), 409, 'ALREADY_DELETED');
  const { rows: [held] } = await adminPool.query(
    `SELECT (SELECT COUNT(*)::int FROM evt_registrations WHERE event_id = $1 AND status IN ('pending', 'confirmed', 'waitlisted')) AS registrations,
            (SELECT COUNT(*)::int FROM evt_waitlist WHERE event_id = $1 AND status IN ('waiting', 'notified')) AS waiting`, [id]);
  if (held.registrations > 0 || held.waiting > 0) {
    const parts = [held.registrations ? `${held.registrations} ${held.registrations === 1 ? 'registration' : 'registrations'}` : '',
      held.waiting ? `${held.waiting} on the waiting list` : ''].filter(Boolean).join(' and ');
    throw new EventArchiveError(msg('errors:event.thisEventHasCancelTheEvent', { parts }), 409, 'HAS_REGISTRATIONS');
  }
  await adminPool.query('UPDATE evt_events SET deleted_at = NOW(), deleted_by = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2', [id, businessId, userId]);
  await logAudit({ tenantId, userId, action: 'event.deleted', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

/** Bring a deleted event back, with the status it had. */
export async function restoreEvent(id: string, tenantId: string, businessId: string, userId: string) {
  const { rows } = await adminPool.query(
    'UPDATE evt_events SET deleted_at = NULL, deleted_by = NULL, updated_at = NOW() WHERE id = $1 AND business_id = $2 AND deleted_at IS NOT NULL RETURNING id',
    [id, businessId]);
  if (!rows[0]) throw new EventArchiveError(msg('errors:event.deletedEventNotFound'), 404, 'NOT_FOUND');
  await logAudit({ tenantId, userId, action: 'event.restored', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

/** Mark an event as completed. */
export async function completeEvent(id: string, tenantId: string, businessId: string) {
  const { rows } = await adminPool.query(
    `UPDATE evt_events SET status = 'completed', updated_at = NOW() WHERE id = $1 AND business_id = $2 AND status = 'published' RETURNING id`,
    [id, businessId]);
  if (!rows[0]) throw new EventChangeError(msg('errors:event.eventNotFoundOrNotIn2'));
  await logAudit({ tenantId, action: 'event.completed', resourceType: 'event', resourceId: id });
  return getEventById(id, businessId);
}

export interface EventHistoryEntry {
  id: string; at: string; action: string; who: string | null;
  details: Record<string, unknown> | null;
}

/**
 * What happened to an event, newest first (design 6.6, History): created, changed (with any clash
 * warnings), published, unpublished, cancelled, deleted, restored and completed, with who did it.
 * No one named means the system did it.
 */
export async function eventHistory(id: string, businessId: string): Promise<EventHistoryEntry[] | null> {
  const { rows: own } = await adminPool.query('SELECT 1 FROM evt_events WHERE id = $1 AND business_id = $2', [id, businessId]);
  if (!own[0]) return null;
  const { rows } = await adminPool.query<EventHistoryEntry>(
    `SELECT a.id, a.created_at AS at, a.action,
            NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), '') AS who, a.details
       FROM usr_audit_log a LEFT JOIN usr_users u ON u.id = a.user_id
      WHERE a.resource_type = 'event' AND a.resource_id = $1
      ORDER BY a.created_at DESC LIMIT 200`, [id]);
  return rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
}

/** People counted at an event without registration (criterion 7). */
export async function setHeadcount(id: string, businessId: string, headcount: number | null) {
  if (headcount !== null && (!Number.isInteger(headcount) || headcount < 0)) throw new EventChangeError(msg('errors:event.headcountInvalid'));
  const { rowCount } = await adminPool.query(
    'UPDATE evt_events SET headcount = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2', [id, businessId, headcount]);
  return rowCount ? getEventById(id, businessId) : null;
}

/** The business an event belongs to (null when there is no such event). */
export async function eventBusinessId(eventId: string): Promise<string | null> {
  const { rows } = await adminPool.query('SELECT business_id FROM evt_events WHERE id = $1', [eventId]);
  return rows[0]?.business_id ?? null;
}
