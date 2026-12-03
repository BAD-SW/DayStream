import type { PoolClient } from 'pg';
import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';
import { localParts, localToUtc } from '../utils/business-time';
import * as events from './event.service';
import type { EventInput, EventStaffInput, EventSettings } from './event.service';
import { assertCategory } from './event-categories.service';
import { eventClashes } from './busy-times.service';
import type { Clash } from './busy-times.service';

/**
 * Repeating events (spec 51, gap 6, stage 2; criterion 10; design 6.7).
 *
 * A schedule repeats an event on chosen weekdays every N weeks, from a start date, never ending,
 * until a date or after a number of sessions. Each session is an ordinary event (evt_events) made
 * ahead of time, up to 12 weeks, in the business's time zone, with the schedule's settings, staff,
 * resources and ticket prices. A session changed, cancelled or deleted on its own is marked
 * changed_from_schedule: later schedule changes leave it, and a deleted one is not made again.
 * "This and later" changes the schedule from a session's date (splitting the schedule in two when
 * it has earlier sessions): later sessions nobody registered for are remade to the new pattern;
 * sessions with people registered keep their date, take the new details and their people are told.
 */

export const HORIZON_DAYS = 84;
export const MAX_PREVIEW = 100;

export type Ends = 'never' | 'on' | 'after';
export interface RepeatInput {
  /** 0 Sunday … 6 Saturday */
  weekdays: number[];
  every_weeks?: number;
  ends: Ends;
  ends_on?: string | null;
  ends_after?: number | null;
}
export interface Rule {
  weekdays: number[]; every_weeks: number; starts_on: string; ends: Ends; ends_on: string | null; ends_after: number | null;
}
export interface TierInput {
  name: string; description?: string | null; price: number; quantity_available?: number | null;
  eligibility_type?: 'all' | 'members_only' | 'first_time';
}
/** The event settings every session gets (an event's own fields without its times, staff and resources). */
export type SessionSettings = Omit<EventInput, 'start_time' | 'end_time' | 'staff' | 'resource_ids'>;
const SETTING_KEYS = [
  'title', 'description', 'category_id', 'place_kind', 'location_id', 'place_name', 'place_address', 'capacity',
  'registration_required', 'check_in_required', 'is_free', 'tax_category_id', 'cover_image_path', 'tags', 'cancellation_policy',
] as const;

export interface Schedule extends Rule {
  id: string; tenant_id: string; business_id: string;
  settings: SessionSettings; staff: EventStaffInput[]; resource_ids: string[]; tiers: TierInput[];
  /** "HH:MM" in the business's time zone */
  start_time: string; duration_minutes: number;
  made_until: string | null; publish: boolean; status: 'active' | 'ended' | 'cancelled';
}

export interface SessionPreview { occurs_on: string; start_time: string; end_time: string; clashes: Clash[] }

// ─── Dates (pure) ──────────────────────────────────────────────────────────────────────────

export const addDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
const dayOfWeek = (ymd: string): number => new Date(`${ymd}T12:00:00Z`).getUTCDay();
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
/** The Monday of the week holding `ymd` (weeks are counted Monday to Sunday for "every N weeks"). */
const mondayOf = (ymd: string): string => addDays(ymd, -((dayOfWeek(ymd) + 6) % 7));

/** Whether a date is one of the rule's days, ignoring its ending. */
function onPattern(rule: Rule, ymd: string): boolean {
  if (ymd < rule.starts_on || !rule.weekdays.includes(dayOfWeek(ymd))) return false;
  const weeks = Math.floor(daysBetween(mondayOf(rule.starts_on), mondayOf(ymd)) / 7);
  return weeks % rule.every_weeks === 0;
}

/**
 * The rule's session dates from `from` to `until` (inclusive), in order. "After N sessions" counts
 * from the rule's start, so the same dates come out whenever this is asked.
 */
export function sessionDates(rule: Rule, from: string, until: string): string[] {
  const last = rule.ends === 'on' && rule.ends_on && rule.ends_on < until ? rule.ends_on : until;
  const out: string[] = [];
  if (rule.ends === 'after') {
    let n = 0;
    for (let d = rule.starts_on; d <= last && n < (rule.ends_after ?? 0); d = addDays(d, 1)) {
      if (!onPattern(rule, d)) continue;
      n += 1;
      if (d >= from) out.push(d);
    }
    return out;
  }
  for (let d = from > rule.starts_on ? from : rule.starts_on; d <= last; d = addDays(d, 1)) {
    if (onPattern(rule, d)) out.push(d);
  }
  return out;
}

/** How many of the rule's sessions fall before `before`. */
export function sessionsBefore(rule: Rule, before: string): number {
  return sessionDates({ ...rule, ends: rule.ends === 'after' ? 'after' : 'on', ends_on: rule.ends === 'after' ? null : addDays(before, -1) }, rule.starts_on, addDays(before, -1)).length;
}

/** A repeat as given, checked. */
export function checkRepeat(repeat: RepeatInput, startsOn: string): Omit<Rule, 'starts_on'> {
  const weekdays = [...new Set((repeat.weekdays || []).map(Number))].sort();
  if (weekdays.length === 0 || weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new events.EventChangeError(msg('errors:eventSchedule.chooseWeekdays'));
  const every = repeat.every_weeks === undefined ? 1 : Number(repeat.every_weeks);
  if (!Number.isInteger(every) || every < 1 || every > 52) throw new events.EventChangeError(msg('errors:eventSchedule.everyWeeksInvalid'));
  if (repeat.ends === 'on') {
    if (!repeat.ends_on || !/^\d{4}-\d{2}-\d{2}$/.test(repeat.ends_on) || repeat.ends_on < startsOn) throw new events.EventChangeError(msg('errors:eventSchedule.endDateInvalid'));
    return { weekdays, every_weeks: every, ends: 'on', ends_on: repeat.ends_on, ends_after: null };
  }
  if (repeat.ends === 'after') {
    const n = Number(repeat.ends_after);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new events.EventChangeError(msg('errors:eventSchedule.sessionsInvalid'));
    return { weekdays, every_weeks: every, ends: 'after', ends_on: null, ends_after: n };
  }
  if (repeat.ends !== 'never') throw new events.EventChangeError(msg('errors:eventSchedule.endsInvalid'));
  return { weekdays, every_weeks: every, ends: 'never', ends_on: null, ends_after: null };
}

// ─── Reading ───────────────────────────────────────────────────────────────────────────────

const COLUMNS = `id, tenant_id, business_id, settings, staff, resource_ids::text[] AS resource_ids, tiers, weekdays::int[] AS weekdays,
  every_weeks, to_char(start_time, 'HH24:MI') AS start_time, duration_minutes, starts_on::text AS starts_on, ends,
  ends_on::text AS ends_on, ends_after, made_until::text AS made_until, publish, status`;

type Db = Pick<PoolClient, 'query'>;

export async function loadSchedule(id: string, businessId: string, db: Db = adminPool): Promise<Schedule | null> {
  const { rows } = await db.query<Schedule>(`SELECT ${COLUMNS} FROM evt_schedules WHERE id = $1 AND business_id = $2`, [id, businessId]);
  return rows[0] ?? null;
}

async function timezoneOf(businessId: string, db: Db = adminPool): Promise<string> {
  const { rows } = await db.query<{ timezone: string | null }>('SELECT timezone FROM sys_businesses WHERE id = $1', [businessId]);
  return rows[0]?.timezone || 'UTC';
}

/** The last day sessions are made for: 12 weeks from today where the business is. */
export function horizonFor(timezone: string, now = new Date()): string {
  return addDays(localParts(now, timezone).date, HORIZON_DAYS);
}

export interface SessionSummary {
  id: string; occurs_on: string; start_time: string; end_time: string; status: string;
  changed_from_schedule: boolean; deleted: boolean; registered: number;
}

/** A schedule with its sessions, for the event window. */
export async function getSchedule(id: string, businessId: string) {
  const schedule = await loadSchedule(id, businessId);
  if (!schedule) return null;
  const { rows } = await adminPool.query<SessionSummary>(
    `SELECT e.id, e.occurs_on::text AS occurs_on, e.start_time, e.end_time, e.status, e.changed_from_schedule,
            (e.deleted_at IS NOT NULL) AS deleted,
            (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending')) AS registered
       FROM evt_events e WHERE e.schedule_id = $1 AND e.business_id = $2 ORDER BY e.occurs_on, e.start_time`, [id, businessId]);
  return { ...schedule, sessions: rows };
}

// ─── Making sessions ───────────────────────────────────────────────────────────────────────

const pickSettings = (input: EventInput | Record<string, unknown>): SessionSettings => {
  const out: Record<string, unknown> = {};
  for (const k of SETTING_KEYS) if ((input as Record<string, unknown>)[k] !== undefined) out[k] = (input as Record<string, unknown>)[k];
  return out as SessionSettings;
};

const timesFor = (date: string, startTime: string, minutes: number, timezone: string) => {
  const start = localToUtc(date, startTime, timezone);
  return { start_time: start.toISOString(), end_time: new Date(start.getTime() + minutes * 60000).toISOString() };
};

async function writeTiers(db: Db, eventId: string, tiers: TierInput[]): Promise<void> {
  let order = 0;
  for (const t of tiers) {
    await db.query(
      `INSERT INTO evt_ticket_tiers (event_id, name, description, price, quantity_available, eligibility_type, display_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [eventId, t.name, t.description || null, Math.round(Number(t.price) || 0), t.quantity_available ?? null, t.eligibility_type || 'all', order++]);
  }
}

/** Dates of the schedule already taken by a session (one still there, or one changed or deleted on its own). */
async function takenDates(db: Db, scheduleId: string): Promise<Set<string>> {
  const { rows } = await db.query<{ d: string }>(
    `SELECT occurs_on::text AS d FROM evt_events WHERE schedule_id = $1 AND (deleted_at IS NULL OR changed_from_schedule)`, [scheduleId]);
  return new Set(rows.map((r) => r.d));
}

/**
 * Make the schedule's sessions that are not made yet, up to `until` (default: 12 weeks ahead), and
 * move made_until forward. Returns the new sessions' ids.
 */
export async function makeSessions(schedule: Schedule, opts: { until?: string; db?: Db; userId?: string | null } = {}): Promise<string[]> {
  const db = opts.db ?? adminPool;
  const timezone = await timezoneOf(schedule.business_id, db);
  const until = opts.until ?? horizonFor(timezone);
  const from = schedule.made_until ? addDays(schedule.made_until, 1) : schedule.starts_on;
  const dates = schedule.status === 'active' && from <= until ? sessionDates(schedule, from, until) : [];
  const taken = await takenDates(db, schedule.id);
  const made: string[] = [];
  for (const date of dates) {
    if (taken.has(date)) continue;
    const input: EventInput = { ...schedule.settings, ...timesFor(date, schedule.start_time, schedule.duration_minutes, timezone), staff: schedule.staff, resource_ids: schedule.resource_ids };
    const s = await events.resolveSettings(schedule.business_id, input);
    const id = await events.insertEvent(db, schedule.tenant_id, schedule.business_id, s, input, opts.userId ?? null,
      { scheduleId: schedule.id, occursOn: date, status: schedule.publish ? 'published' : 'draft' });
    if (!s.is_free) await writeTiers(db, id, schedule.tiers);
    made.push(id);
  }
  if (!schedule.made_until || until > schedule.made_until) {
    await db.query('UPDATE evt_schedules SET made_until = $2, updated_at = NOW() WHERE id = $1', [schedule.id, until]);
  }
  return made;
}

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

// ─── Clash warnings before saving ──────────────────────────────────────────────────────────

/**
 * The sessions a repeat would make in the next 12 weeks, each with what it would clash with
 * (criterion 14 for every session): staff and resources taken, the location closed.
 */
export async function previewSessions(businessId: string, input: { event: EventInput; repeat: RepeatInput; excludeScheduleId?: string | null; excludeEventId?: string | null }): Promise<{ sessions: SessionPreview[]; more: boolean }> {
  const timezone = await timezoneOf(businessId);
  const first = timesOfEvent(input.event, timezone);
  const rule: Rule = { ...checkRepeat(input.repeat, first.date), starts_on: first.date };
  const dates = sessionDates(rule, first.date, horizonFor(timezone));
  const shown = dates.slice(0, MAX_PREVIEW);
  const staffIds = (input.event.staff || []).map((s) => s.user_id);
  const resourceIds = input.event.place_kind === 'outside' ? [] : (input.event.resource_ids || []);
  const locationId = input.event.place_kind === 'outside' ? null : input.event.location_id || null;
  const sessions: SessionPreview[] = [];
  for (const date of shown) {
    const t = timesFor(date, first.time, first.minutes, timezone);
    const clashes = await eventClashes({ businessId, start: t.start_time, end: t.end_time, staffIds, resourceIds, locationId, excludeEventId: input.excludeEventId, excludeScheduleId: input.excludeScheduleId });
    sessions.push({ occurs_on: date, ...t, clashes });
  }
  return { sessions, more: dates.length > shown.length || rule.ends === 'never' };
}

/** An event's local start date, start time and length. */
function timesOfEvent(event: { start_time?: string | Date; end_time?: string | Date }, timezone: string) {
  if (!event.start_time || !event.end_time) throw new events.EventChangeError(msg('errors:event.timesRequired'));
  const start = new Date(event.start_time); const end = new Date(event.end_time);
  const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
  if (!(minutes > 0)) throw new events.EventChangeError(msg('errors:event.theEventMustEndAfterIt'));
  const local = localParts(start, timezone);
  const time = `${String(Math.floor(local.minutes / 60)).padStart(2, '0')}:${String(local.minutes % 60).padStart(2, '0')}`;
  return { date: local.date, time, minutes };
}

// ─── Creating a schedule ───────────────────────────────────────────────────────────────────

interface ScheduleRow { settings: SessionSettings; staff: EventStaffInput[]; resource_ids: string[]; tiers: TierInput[]; rule: Rule; start_time: string; duration_minutes: number; publish: boolean }

async function insertSchedule(db: Db, tenantId: string, businessId: string, row: ScheduleRow, userId: string | null, madeUntil: string | null = null): Promise<Schedule> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO evt_schedules (tenant_id, business_id, settings, staff, resource_ids, tiers, weekdays, every_weeks, start_time,
       duration_minutes, starts_on, ends, ends_on, ends_after, made_until, publish, created_by)
     VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7::smallint[], $8, $9::time, $10, $11::date, $12, $13::date, $14, $15::date, $16, $17) RETURNING id`,
    [tenantId, businessId, JSON.stringify(row.settings), JSON.stringify(row.staff), row.resource_ids, JSON.stringify(row.tiers),
      row.rule.weekdays, row.rule.every_weeks, row.start_time, row.duration_minutes, row.rule.starts_on, row.rule.ends,
      row.rule.ends_on, row.rule.ends_after, madeUntil, row.publish, userId]);
  return (await loadSchedule(rows[0].id, businessId, db))!;
}

const tiersOf = async (db: Db, eventId: string): Promise<TierInput[]> => (await db.query<TierInput>(
  `SELECT name, description, price, quantity_available, eligibility_type FROM evt_ticket_tiers WHERE event_id = $1 ORDER BY display_order, created_at`, [eventId])).rows;

/**
 * Make an event repeat. From a saved event (`fromEventId`): it becomes the first session and its settings,
 * staff, resources and ticket prices are copied. Or from the details given (`event`, with `tiers`). The
 * first sessions are made at once; the daily job makes the rest as the weeks go by.
 */
export async function createSchedule(tenantId: string, businessId: string, input: {
  event?: EventInput; repeat: RepeatInput; tiers?: TierInput[]; fromEventId?: string | null;
}, userId: string) {
  const timezone = await timezoneOf(businessId);
  let base: EventInput; let tiers: TierInput[]; let publish = false;
  let from: { id: string; status: string } | null = null;
  if (input.fromEventId) {
    const ev = await events.getEventById(input.fromEventId, businessId);
    if (!ev || ev.deleted_at) throw new events.EventChangeError(msg('errors:event.eventNotFound'), 404, 'NOT_FOUND');
    if (ev.schedule_id) throw new events.EventChangeError(msg('errors:eventSchedule.alreadyRepeats'));
    if (ev.status !== 'draft' && ev.status !== 'published') throw new events.EventChangeError(msg('errors:eventSchedule.cannotRepeatThisEvent'));
    base = {
      ...pickSettings(ev), start_time: ev.start_time, end_time: ev.end_time,
      staff: (ev.staff as Array<{ user_id: string; role: 'lead' | 'assistant' }>).map((s) => ({ user_id: s.user_id, role: s.role })),
      resource_ids: (ev.resources as Array<{ resource_id: string }>).map((r) => r.resource_id),
    };
    tiers = await tiersOf(adminPool, ev.id);
    publish = ev.status === 'published';
    from = { id: ev.id, status: ev.status };
  } else {
    if (!input.event) throw new events.EventChangeError(msg('errors:event.titleRequired'));
    base = input.event;
    tiers = (input.tiers || []).filter((t) => t.name && t.name.trim());
  }
  const s: EventSettings = await events.resolveSettings(businessId, base);
  await assertCategory(base.category_id, businessId);
  await events.checkPeopleAndResources(businessId, base.staff, s.place_kind === 'location' ? base.resource_ids : []);
  await events.assertCapacityFitsResources(businessId, s.capacity, s.place_kind === 'location' ? base.resource_ids : []);
  const first = timesOfEvent(base, timezone);
  const rule: Rule = { ...checkRepeat(input.repeat, first.date), starts_on: first.date };
  const settings = pickSettings({ ...base, ...s, check_in_required: s.check_in_required });
  const row: ScheduleRow = {
    settings, staff: base.staff || [], resource_ids: s.place_kind === 'location' ? (base.resource_ids || []) : [],
    tiers: s.is_free ? [] : tiers, rule, start_time: first.time, duration_minutes: first.minutes, publish,
  };

  const out = await inTransaction(async (client) => {
    const schedule = await insertSchedule(client, tenantId, businessId, row, userId);
    if (from) {
      await client.query('UPDATE evt_events SET schedule_id = $2, occurs_on = $3::date, updated_at = NOW() WHERE id = $1', [from.id, schedule.id, first.date]);
    }
    const made = await makeSessions(schedule, { db: client, userId });
    return { schedule, made };
  });
  await logAudit({ tenantId, userId, action: 'event_schedule.created', resourceType: 'event_schedule', resourceId: out.schedule.id,
    details: { title: settings.title, weekdays: rule.weekdays, every_weeks: rule.every_weeks, ends: rule.ends, sessions: out.made.length + (from ? 1 : 0) } });
  const full = await getSchedule(out.schedule.id, businessId);
  const firstSession = from?.id ?? full?.sessions[0]?.id ?? null;
  return { schedule: full, first_event_id: firstSession, clashes: await sessionClashes(out.schedule.id, businessId) };
}

/** What each of a schedule's coming sessions clashes with (only those that clash). */
async function sessionClashes(scheduleId: string, businessId: string): Promise<Array<{ event_id: string; occurs_on: string; clashes: Clash[] }>> {
  const full = await getSchedule(scheduleId, businessId);
  if (!full) return [];
  const out: Array<{ event_id: string; occurs_on: string; clashes: Clash[] }> = [];
  for (const sess of full.sessions.filter((x) => !x.deleted && x.status !== 'cancelled').slice(0, MAX_PREVIEW)) {
    const clashes = await eventClashes({
      businessId, start: sess.start_time, end: sess.end_time, staffIds: full.staff.map((x) => x.user_id),
      resourceIds: full.resource_ids, locationId: full.settings.place_kind === 'outside' ? null : full.settings.location_id || null,
      excludeScheduleId: scheduleId,
    });
    if (clashes.length) out.push({ event_id: sess.id, occurs_on: sess.occurs_on, clashes });
  }
  return out;
}

// ─── One session or this and later ─────────────────────────────────────────────────────────

export type Scope = 'this' | 'later';

interface SessionRow { id: string; schedule_id: string | null; occurs_on: string | null; status: string; deleted_at: string | null }
async function sessionOf(eventId: string, businessId: string): Promise<SessionRow> {
  const { rows } = await adminPool.query<SessionRow>(
    `SELECT id, schedule_id, occurs_on::text AS occurs_on, status, deleted_at FROM evt_events WHERE id = $1 AND business_id = $2`, [eventId, businessId]);
  if (!rows[0]) throw new events.EventChangeError(msg('errors:event.eventNotFound'), 404, 'NOT_FOUND');
  return rows[0];
}
const markChanged = (eventId: string) => adminPool.query('UPDATE evt_events SET changed_from_schedule = true WHERE id = $1 AND schedule_id IS NOT NULL', [eventId]);

async function held(eventId: string): Promise<boolean> {
  const { rows } = await adminPool.query<{ n: number }>(
    `SELECT ((SELECT COUNT(*) FROM evt_registrations WHERE event_id = $1 AND status IN ('confirmed', 'pending'))
           + (SELECT COUNT(*) FROM evt_waitlist WHERE event_id = $1 AND status IN ('waiting', 'notified')))::int AS n`, [eventId]);
  return rows[0].n > 0;
}

export interface LaterChange {
  /** The session that now stands for the one changed (it may have been remade on a new day). */
  event_id: string | null;
  schedule_id: string;
  /** Sessions changed in place (people registered), remade, and removed from the pattern. */
  changed: number; remade: number; removed: number;
  /** Sessions with people registered whose date, time or place changed: tell them (decision 14). */
  material_changes: Array<{ event_id: string; occurs_on: string | null; registrations: number; refund_until: string; refund_days: number }>;
  clashes: Array<{ event_id: string; occurs_on: string; clashes: Clash[] }>;
}

/**
 * Change a session. "This session" changes only it (marked as changed from the schedule).
 * "This and later" changes the schedule from the session's date (design 6.7).
 */
export async function changeSession(eventId: string, tenantId: string, businessId: string, body: {
  scope: Scope; input: EventInput; repeat?: RepeatInput; tiers?: TierInput[];
}, userId: string) {
  const sess = await sessionOf(eventId, businessId);
  if (body.scope === 'this' || !sess.schedule_id || !sess.occurs_on) {
    const updated = await events.updateEvent(eventId, tenantId, businessId, body.input, userId);
    if (sess.schedule_id) await markChanged(eventId);
    return { scope: 'this' as const, event: updated };
  }
  return { scope: 'later' as const, ...(await changeLater(sess, tenantId, businessId, body, userId)) };
}

async function changeLater(sess: SessionRow, tenantId: string, businessId: string, body: { input: EventInput; repeat?: RepeatInput; tiers?: TierInput[] }, userId: string): Promise<LaterChange> {
  const old = (await loadSchedule(sess.schedule_id!, businessId))!;
  const timezone = await timezoneOf(businessId);
  const current = await events.getEventById(sess.id, businessId);
  // The new pattern: the session's (new) start and length, the settings given over the schedule's.
  const startGiven = body.input.start_time ?? current.start_time;
  const endGiven = body.input.end_time ?? (body.input.start_time
    ? new Date(new Date(body.input.start_time).getTime() + old.duration_minutes * 60000).toISOString() : current.end_time);
  const t = timesOfEvent({ start_time: startGiven, end_time: endGiven }, timezone);
  const settings = { ...old.settings, ...pickSettings(body.input) };
  const staff = body.input.staff ?? old.staff;
  const outside = (settings.place_kind ?? 'location') === 'outside';
  const resourceIds = outside ? [] : (body.input.resource_ids ?? old.resource_ids);
  const sample: EventInput = { ...settings, ...timesFor(t.date, t.time, t.minutes, timezone), staff, resource_ids: resourceIds };
  const s = await events.resolveSettings(businessId, sample);
  if (body.input.category_id !== undefined) await assertCategory(body.input.category_id, businessId);
  await events.checkPeopleAndResources(businessId, staff, resourceIds);
  await events.assertCapacityFitsResources(businessId, s.capacity, resourceIds);
  const split = sess.occurs_on! < t.date ? sess.occurs_on! : t.date;
  const startsOn = t.date;
  let ruleBase: Omit<Rule, 'starts_on'>;
  if (body.repeat) ruleBase = checkRepeat(body.repeat, startsOn);
  else if (old.ends === 'after') ruleBase = { weekdays: old.weekdays, every_weeks: old.every_weeks, ends: 'after', ends_on: null, ends_after: Math.max(1, (old.ends_after ?? 1) - sessionsBefore(old, split)) };
  else ruleBase = { weekdays: old.weekdays, every_weeks: old.every_weeks, ends: old.ends, ends_on: old.ends_on, ends_after: null };
  if (ruleBase.ends === 'on' && ruleBase.ends_on! < startsOn) throw new events.EventChangeError(msg('errors:eventSchedule.endDateInvalid'));
  const rule: Rule = { ...ruleBase, starts_on: startsOn };
  const row: ScheduleRow = {
    settings: pickSettings({ ...settings, check_in_required: s.check_in_required }), staff, resource_ids: resourceIds,
    tiers: s.is_free ? [] : (body.tiers ?? old.tiers), rule, start_time: t.time, duration_minutes: t.minutes,
    // Remade sessions come as the session changed is: published when it is.
    publish: old.publish || current.status === 'published',
  };

  // Split when the schedule has sessions before the change; otherwise change it in place.
  const { rows: earlier } = await adminPool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM evt_events WHERE schedule_id = $1 AND occurs_on < $2::date AND (deleted_at IS NULL OR changed_from_schedule)`, [old.id, split]);
  const target = await inTransaction(async (client) => {
    if (earlier[0].n > 0) {
      await client.query(
        `UPDATE evt_schedules SET ends = 'on', ends_on = $2::date, ends_after = NULL, status = 'ended', updated_at = NOW() WHERE id = $1`,
        [old.id, addDays(split, -1)]);
      const next = await insertSchedule(client, tenantId, businessId, row, userId, addDays(split, -1));
      await client.query('UPDATE evt_events SET schedule_id = $2 WHERE schedule_id = $1 AND occurs_on >= $3::date', [old.id, next.id, split]);
      return next;
    }
    await client.query(
      `UPDATE evt_schedules SET settings = $2, staff = $3, resource_ids = $4::uuid[], tiers = $5, weekdays = $6::smallint[], every_weeks = $7,
         start_time = $8::time, duration_minutes = $9, starts_on = $10::date, ends = $11, ends_on = $12::date, ends_after = $13,
         made_until = $14::date, status = 'active', updated_at = NOW() WHERE id = $1`,
      [old.id, JSON.stringify(row.settings), JSON.stringify(row.staff), row.resource_ids, JSON.stringify(row.tiers), rule.weekdays,
        rule.every_weeks, row.start_time, row.duration_minutes, rule.starts_on, rule.ends, rule.ends_on, rule.ends_after, addDays(split, -1)]);
    return (await loadSchedule(old.id, businessId, client))!;
  });

  // The later sessions that follow the schedule: changed in place (people registered, or still on the
  // pattern), or removed when nobody is registered and their day is no longer on it.
  const horizon = horizonFor(timezone);
  const onNewPattern = new Set(sessionDates(rule, split, horizon));
  const { rows: later } = await adminPool.query<{ id: string; occurs_on: string }>(
    `SELECT id, occurs_on::text AS occurs_on FROM evt_events
      WHERE schedule_id = $1 AND occurs_on >= $2::date AND deleted_at IS NULL AND NOT changed_from_schedule AND status IN ('draft', 'published')
      ORDER BY occurs_on`, [target.id, split]);
  const result: LaterChange = { event_id: null, schedule_id: target.id, changed: 0, remade: 0, removed: 0, material_changes: [], clashes: [] };
  const fields: EventInput = { ...row.settings, staff, resource_ids: resourceIds };
  for (const l of later) {
    const people = await held(l.id);
    if (!people && !onNewPattern.has(l.occurs_on)) {
      await adminPool.query('UPDATE evt_events SET deleted_at = NOW(), deleted_by = $2, updated_at = NOW() WHERE id = $1', [l.id, userId]);
      result.removed += 1;
      continue;
    }
    const updated = await events.updateEvent(l.id, tenantId, businessId, { ...fields, ...timesFor(l.occurs_on, t.time, t.minutes, timezone) }, userId);
    if (!people) {
      await adminPool.query('DELETE FROM evt_ticket_tiers WHERE event_id = $1', [l.id]);
      if (!row.settings.is_free && row.tiers.length) await writeTiers(adminPool, l.id, row.tiers);
    }
    result.changed += 1;
    const material = (updated as { material_change?: { registrations: number; refund_until: string; refund_days: number } } | null)?.material_change;
    if (material) result.material_changes.push({ event_id: l.id, occurs_on: l.occurs_on, ...material });
  }
  const made = await makeSessions(target, { userId });
  result.remade = made.length;
  // The session that stands for the one changed: on the new day if it moved, else where it was.
  const { rows: stands } = await adminPool.query<{ id: string }>(
    `SELECT id FROM evt_events WHERE schedule_id = $1 AND occurs_on = $2::date AND deleted_at IS NULL LIMIT 1`, [target.id, startsOn]);
  result.event_id = stands[0]?.id ?? (later.some((l) => l.id === sess.id) ? sess.id : null);
  result.clashes = await sessionClashes(target.id, businessId);
  await logAudit({ tenantId, userId, action: 'event_schedule.changed', resourceType: 'event_schedule', resourceId: target.id,
    details: { from: split, split: earlier[0].n > 0 ? old.id : null, changed: result.changed, remade: result.remade, removed: result.removed } });
  return result;
}

/** The sessions on and after a session's date that "this and later" acts on. */
async function laterSessions(sess: SessionRow, statuses: string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT id FROM evt_events WHERE schedule_id = $1 AND occurs_on >= $2::date AND deleted_at IS NULL AND status = ANY($3::text[]) ORDER BY occurs_on`,
    [sess.schedule_id, sess.occurs_on, statuses]);
  return rows.map((r) => r.id);
}

/** What cancelling this session, or it and all later ones, will do (the refund preview of a cancelled event, added up). */
export async function cancelPreview(eventId: string, businessId: string, scope: Scope) {
  const sess = await sessionOf(eventId, businessId);
  if (scope === 'this' || !sess.schedule_id) return { ...(await events.cancelPreview(eventId, businessId)), sessions: 1 };
  const ids = await laterSessions(sess, ['draft', 'published']);
  const total = { status: sess.status, registrations: 0, waiting: 0, paid_tickets: 0, refund_amount: 0, currency: 'EUR', refund_to: 'card' as 'card' | 'credit', sessions: ids.length };
  for (const id of ids) {
    const p = await events.cancelPreview(id, businessId);
    total.registrations += p.registrations; total.waiting += p.waiting; total.paid_tickets += p.paid_tickets;
    total.refund_amount += p.refund_amount; total.currency = p.currency; total.refund_to = p.refund_to as 'card' | 'credit';
  }
  return total;
}

/**
 * Cancel a session, or it and every later one: the schedule stops the day before (or is cancelled when
 * nothing came before), and each session is cancelled with the refunds of a cancelled event.
 */
export async function cancelSessions(eventId: string, tenantId: string, businessId: string, scope: Scope, userId: string) {
  const sess = await sessionOf(eventId, businessId);
  if (scope === 'this' || !sess.schedule_id || !sess.occurs_on) {
    const ev = await events.cancelEvent(eventId, tenantId, businessId, userId);
    if (sess.schedule_id) await markChanged(eventId);
    return { scope: 'this' as const, event: ev, cancelled: 1 };
  }
  const { rows: earlier } = await adminPool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM evt_events WHERE schedule_id = $1 AND occurs_on < $2::date AND deleted_at IS NULL`, [sess.schedule_id, sess.occurs_on]);
  if (earlier[0].n > 0) {
    await adminPool.query(`UPDATE evt_schedules SET ends = 'on', ends_on = $2::date, ends_after = NULL, status = 'ended', updated_at = NOW() WHERE id = $1`,
      [sess.schedule_id, addDays(sess.occurs_on, -1)]);
  } else {
    await adminPool.query(`UPDATE evt_schedules SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [sess.schedule_id]);
  }
  const ids = await laterSessions(sess, ['draft', 'published']);
  const failed: string[] = [];
  for (const id of ids) {
    try { await events.cancelEvent(id, tenantId, businessId, userId); } catch (e: unknown) { failed.push((e as Error).message); }
  }
  await logAudit({ tenantId, userId, action: 'event_schedule.cancelled', resourceType: 'event_schedule', resourceId: sess.schedule_id,
    details: { from: sess.occurs_on, sessions: ids.length, failed: failed.length } });
  if (failed.length) throw new events.EventChangeError(msg('errors:eventSchedule.someNotCancelled', { count: failed.length, total: ids.length, reason: failed[0] }));
  return { scope: 'later' as const, event: await events.getEventById(eventId, businessId), cancelled: ids.length };
}

/** Publish a session, or it and every later one (and the sessions made from now on). */
export async function publishSessions(eventId: string, tenantId: string, businessId: string, scope: Scope, userId: string) {
  const sess = await sessionOf(eventId, businessId);
  if (scope === 'this' || !sess.schedule_id) return { event: await events.publishEvent(eventId, tenantId, businessId, userId), published: 1 };
  const ids = await laterSessions(sess, ['draft']);
  for (const id of ids) await events.publishEvent(id, tenantId, businessId, userId);
  await adminPool.query('UPDATE evt_schedules SET publish = true, updated_at = NOW() WHERE id = $1', [sess.schedule_id]);
  return { event: await events.getEventById(eventId, businessId), published: ids.length };
}

/** Back to draft: a session, or it and every later one nobody is registered for or waiting on. */
export async function unpublishSessions(eventId: string, tenantId: string, businessId: string, scope: Scope, userId: string) {
  const sess = await sessionOf(eventId, businessId);
  if (scope === 'this' || !sess.schedule_id) return { event: await events.unpublishEvent(eventId, tenantId, businessId, userId), unpublished: 1, kept: 0 };
  const ids = await laterSessions(sess, ['published']);
  let done = 0; let kept = 0;
  for (const id of ids) {
    if (await held(id)) { kept += 1; continue; }
    await events.unpublishEvent(id, tenantId, businessId, userId); done += 1;
  }
  await adminPool.query('UPDATE evt_schedules SET publish = false, updated_at = NOW() WHERE id = $1', [sess.schedule_id]);
  return { event: await events.getEventById(eventId, businessId), unpublished: done, kept };
}

/** Delete one session (archived; it is not made again). */
export async function archiveSession(eventId: string, tenantId: string, businessId: string, userId: string) {
  const ev = await events.archiveEvent(eventId, tenantId, businessId, userId);
  await markChanged(eventId);
  return ev;
}

/** Bring a deleted session back, unless another session now stands on its date. */
export async function restoreSession(eventId: string, tenantId: string, businessId: string, userId: string) {
  const sess = await sessionOf(eventId, businessId);
  if (sess.schedule_id && sess.occurs_on) {
    const { rows } = await adminPool.query(
      `SELECT 1 FROM evt_events WHERE schedule_id = $1 AND occurs_on = $2::date AND deleted_at IS NULL AND id <> $3`, [sess.schedule_id, sess.occurs_on, eventId]);
    if (rows.length) throw new events.EventChangeError(msg('errors:eventSchedule.dateTakenOnRestore'), 409, 'DATE_TAKEN');
  }
  return events.restoreEvent(eventId, tenantId, businessId, userId);
}

// ─── The daily job ─────────────────────────────────────────────────────────────────────────

/** Make every active schedule's sessions up to 12 weeks ahead; end schedules with nothing left to make. */
export async function runEventSchedules(now = new Date()): Promise<{ schedules: number; sessions: number; ended: number; failed: number }> {
  const { rows } = await adminPool.query<{ id: string; business_id: string }>(`SELECT id, business_id FROM evt_schedules WHERE status = 'active' ORDER BY created_at`);
  let sessions = 0; let ended = 0; let failed = 0;
  for (const r of rows) {
    try {
      const schedule = (await loadSchedule(r.id, r.business_id))!;
      const timezone = await timezoneOf(r.business_id);
      const until = horizonFor(timezone, now);
      sessions += (await makeSessions(schedule, { until })).length;
      const lastDate = schedule.ends === 'never' ? null : (sessionDates(schedule, schedule.starts_on, addDays(until, 3650)).slice(-1)[0] ?? schedule.starts_on);
      if (lastDate && lastDate < localParts(now, timezone).date) {
        await adminPool.query(`UPDATE evt_schedules SET status = 'ended', updated_at = NOW() WHERE id = $1`, [r.id]);
        ended += 1;
      }
    } catch {
      failed += 1;
    }
  }
  return { schedules: rows.length, sessions, ended, failed };
}
