import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';
import { localParts, localToUtc } from '../src/utils/business-time';
import { addDays, sessionDates, sessionsBefore, checkRepeat, runEventSchedules, horizonFor } from '../src/services/event-schedules.service';
import type { Rule } from '../src/services/event-schedules.service';

// Repeating events (spec 51, gap 6, stage 2; criterion 10; design 6.7).

describe('Session dates', () => {
  const rule = (over: Partial<Rule> = {}): Rule => ({ weekdays: [2, 4], every_weeks: 1, starts_on: '2026-12-01', ends: 'never', ends_on: null, ends_after: null, ...over });
  it('repeats on the chosen weekdays', () => {
    // 1 Dec 2026 is a Tuesday.
    expect(sessionDates(rule(), '2026-12-01', '2026-12-14')).toEqual(['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10']);
  });
  it('repeats every N weeks, counting weeks from the first', () => {
    expect(sessionDates(rule({ every_weeks: 2 }), '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-03', '2026-12-15', '2026-12-17', '2026-12-29', '2026-12-31']);
  });
  it('ends on a date or after a number of sessions, the same whenever it is asked', () => {
    expect(sessionDates(rule({ ends: 'on', ends_on: '2026-12-08' }), '2026-12-01', '2027-01-31')).toEqual(['2026-12-01', '2026-12-03', '2026-12-08']);
    const five = rule({ ends: 'after', ends_after: 5 });
    expect(sessionDates(five, '2026-12-01', '2027-01-31')).toEqual(['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10', '2026-12-15']);
    expect(sessionDates(five, '2026-12-09', '2027-01-31')).toEqual(['2026-12-10', '2026-12-15']);
    expect(sessionsBefore(five, '2026-12-09')).toBe(3);
  });
  it('does not start before the first day, even on a matching weekday', () => {
    expect(sessionDates(rule({ starts_on: '2026-12-02' }), '2026-11-24', '2026-12-08')).toEqual(['2026-12-03', '2026-12-08']);
  });
  it('checks the repeat', () => {
    expect(() => checkRepeat({ weekdays: [], ends: 'never' }, '2026-12-01')).toThrow();
    expect(() => checkRepeat({ weekdays: [7], ends: 'never' }, '2026-12-01')).toThrow();
    expect(() => checkRepeat({ weekdays: [1], every_weeks: 0, ends: 'never' }, '2026-12-01')).toThrow();
    expect(() => checkRepeat({ weekdays: [1], ends: 'on', ends_on: '2026-11-30' }, '2026-12-01')).toThrow();
    expect(() => checkRepeat({ weekdays: [1], ends: 'after', ends_after: 0 }, '2026-12-01')).toThrow();
    expect(checkRepeat({ weekdays: [4, 2, 2], ends: 'after', ends_after: 3 }, '2026-12-01')).toMatchObject({ weekdays: [2, 4], every_weeks: 1, ends_after: 3 });
  });
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const TZ = 'America/New_York';
interface Biz { id: string; locationId: string; ownerId: string; staffId: string; resourceId: string; customerId: string; token: string }
let A: Biz; let B: Biz;

interface Res { statusCode: number; body: { data?: unknown; error?: string } }
function request(method: string, path: string, body?: object, token?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({ hostname: 'localhost', port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: {} }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
const u = (path: string, biz: Biz = A) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${biz.id}`;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
const data = (r: Res): J => r.body.data as J;

async function makeBiz(slug: string): Promise<Biz> {
  const id = (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone) VALUES ($1, $2, $2, 'active', $3)
     ON CONFLICT (tenant_id, slug) DO UPDATE SET timezone = EXCLUDED.timezone RETURNING id`, [TENANT_ID, slug, TZ])).rows[0].id as string;
  const locationId = (await adminPool.query(
    `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Studio', $2, 'active') RETURNING id`, [id, `${slug}-studio`])).rows[0].id;
  const user = async (suffix: string, role: string) => (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, $4, 'Tester', 'hashed', $5, 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
    [TENANT_ID, id, `${slug}-${suffix}@example.com`, suffix, role])).rows[0].id as string;
  const ownerId = await user('owner', 'business_owner');
  const staffId = await user('coach', 'therapist');
  const resourceId = (await adminPool.query(
    `INSERT INTO res_resources (tenant_id, business_id, name, category, capacity, status) VALUES ($1, $2, 'Hall', 'room', 20, 'active') RETURNING id`, [TENANT_ID, id])).rows[0].id;
  const customerId = (await adminPool.query(
    `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
     VALUES ($1, $2, $3, $4, 'Rae', 'Peat') RETURNING id`, [TENANT_ID, id, `CUST-${slug.slice(0, 8)}`, `${slug}-cust@example.com`])).rows[0].id;
  const token = authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*']);
  return { id, locationId, ownerId, staffId, resourceId, customerId, token };
}

/** The next given weekday (0 Sunday … 6 Saturday) at least a week away, where the business is. */
function nextWeekday(dow: number): string {
  let d = addDays(localParts(new Date(), TZ).date, 7);
  while (new Date(`${d}T12:00:00Z`).getUTCDay() !== dow) d = addDays(d, 1);
  return d;
}
const at = (date: string, time: string, minutes = 60) => {
  const s = localToUtc(date, time, TZ);
  return { start_time: s.toISOString(), end_time: new Date(s.getTime() + minutes * 60000).toISOString() };
};
const yoga = (date: string, over: Record<string, unknown> = {}) => ({
  title: 'Evening yoga', place_kind: 'location', location_id: A.locationId, capacity: 12,
  staff: [{ user_id: A.staffId, role: 'lead' }], resource_ids: [A.resourceId], ...at(date, '18:00'), ...over,
});
const sessionsOf = async (scheduleId: string) => (await adminPool.query(
  `SELECT id, occurs_on::text AS occurs_on, start_time, end_time, status, title, capacity, changed_from_schedule, deleted_at, schedule_id
     FROM evt_events WHERE schedule_id = $1 AND deleted_at IS NULL ORDER BY occurs_on`, [scheduleId])).rows;

describe('Repeating events', () => {
  beforeAll(async () => {
    A = await makeBiz('evt-schedules-test-a');
    B = await makeBiz('evt-schedules-test-b');
  });
  afterAll(() => removeTestData({ businessIds: [A.id, B.id] }));

  it('makes weekly sessions 12 weeks ahead, at the same local time, with the event settings', async () => {
    const tue = nextWeekday(2);
    const res = await request('POST', u('/schedules'), { event: yoga(tue), repeat: { weekdays: [2, 4], ends: 'never' } }, A.token);
    expect(res.statusCode).toBe(201);
    const sid = data(res).schedule.id;
    const rows = await sessionsOf(sid);
    const horizon = horizonFor(TZ);
    expect(rows.length).toBe(sessionDates({ weekdays: [2, 4], every_weeks: 1, starts_on: tue, ends: 'never', ends_on: null, ends_after: null }, tue, horizon).length);
    expect(rows[0].occurs_on).toBe(tue);
    for (const r of rows) {
      const local = localParts(new Date(r.start_time), TZ);
      expect(local.date).toBe(r.occurs_on);
      expect(local.minutes).toBe(18 * 60);
      expect(r.status).toBe('draft');
      expect(r.capacity).toBe(12);
    }
    const staff = await adminPool.query('SELECT COUNT(*)::int AS n FROM evt_event_staff WHERE event_id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
    const rooms = await adminPool.query('SELECT COUNT(*)::int AS n FROM evt_event_resources WHERE event_id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
    expect(staff.rows[0].n).toBe(rows.length);
    expect(rooms.rows[0].n).toBe(rows.length);
    expect(data(res).first_event_id).toBe(rows[0].id);
  });

  it('ends after a number of sessions or on a date', async () => {
    const mon = nextWeekday(1);
    const after = data(await request('POST', u('/schedules'), { event: yoga(mon, { title: 'Five Mondays' }), repeat: { weekdays: [1], ends: 'after', ends_after: 5 } }, A.token));
    expect((await sessionsOf(after.schedule.id)).length).toBe(5);
    const until = addDays(mon, 14);
    const on = data(await request('POST', u('/schedules'), { event: yoga(mon, { title: 'Three Mondays' }), repeat: { weekdays: [1], ends: 'on', ends_on: until } }, A.token));
    expect((await sessionsOf(on.schedule.id)).map((r) => r.occurs_on)).toEqual([mon, addDays(mon, 7), until]);
  });

  it('makes a saved event repeat: it becomes the first session, with its registration fee copied; "this and later" changes the fee', async () => {
    const wed = nextWeekday(3);
    const ev = data(await request('POST', u(''), yoga(wed, { title: 'Paid pilates', is_free: false, fee_cents: 1500 }), A.token));
    const res = await request('POST', u('/schedules'), { from_event_id: ev.id, repeat: { weekdays: [3], ends: 'after', ends_after: 3 } }, A.token);
    expect(res.statusCode).toBe(201);
    const rows = await sessionsOf(data(res).schedule.id);
    expect(rows.map((r) => r.occurs_on)).toEqual([wed, addDays(wed, 7), addDays(wed, 14)]);
    expect(rows[0].id).toBe(ev.id);
    const fees = async () => (await adminPool.query(
      'SELECT fee_cents FROM evt_events WHERE id = ANY($1::uuid[]) ORDER BY start_time', [rows.map((r) => r.id)])).rows.map((r) => r.fee_cents);
    expect(await fees()).toEqual([1500, 1500, 1500]);
    const later = await request('PUT', u(`/${rows[1].id}`), { scope: 'later', fee_cents: 1800 }, A.token);
    expect(later.statusCode).toBe(200);
    expect(await fees()).toEqual([1500, 1800, 1800]);
    // An event that already repeats cannot be made to repeat again.
    expect((await request('POST', u('/schedules'), { from_event_id: ev.id, repeat: { weekdays: [3], ends: 'never' } }, A.token)).statusCode).toBe(400);
  });

  it('the daily job makes the sessions as the weeks go by, never twice, and not one deleted on its own', async () => {
    const thu = nextWeekday(4);
    const res = data(await request('POST', u('/schedules'), { event: yoga(thu, { title: 'Job yoga' }), repeat: { weekdays: [4], ends: 'never' } }, A.token));
    const sid = res.schedule.id;
    const before = await sessionsOf(sid);
    // Delete the second session on its own; then pretend only the first was made.
    expect((await request('DELETE', u(`/${before[1].id}`), undefined, A.token)).statusCode).toBe(200);
    await adminPool.query('UPDATE evt_schedules SET made_until = $2::date WHERE id = $1', [sid, thu]);
    await runEventSchedules();
    const after = await sessionsOf(sid);
    expect(after.length).toBe(before.length - 1);
    expect(after.some((r) => r.occurs_on === before[1].occurs_on)).toBe(false);
    await runEventSchedules();
    expect((await sessionsOf(sid)).length).toBe(after.length);
    // A session in the far future is made once the day comes within 12 weeks.
    const later = new Date(Date.now() + 21 * 86400000);
    await runEventSchedules(later);
    expect((await sessionsOf(sid)).length).toBe(after.length + 3);
  });

  it('changes one session only; later schedule changes leave it', async () => {
    const fri = nextWeekday(5);
    const res = data(await request('POST', u('/schedules'), { event: yoga(fri, { title: 'Friday flow' }), repeat: { weekdays: [5], ends: 'after', ends_after: 4 } }, A.token));
    const rows = await sessionsOf(res.schedule.id);
    const one = await request('PUT', u(`/${rows[1].id}`), { scope: 'this', capacity: 18 }, A.token);
    expect(one.statusCode).toBe(200);
    expect(data(one).capacity).toBe(18);
    const later = await request('PUT', u(`/${rows[0].id}`), { scope: 'later', title: 'Friday flow (new name)', capacity: 15 }, A.token);
    expect(later.statusCode).toBe(200);
    const now = await sessionsOf(res.schedule.id);
    expect(now.map((r) => r.title)).toEqual(['Friday flow (new name)', 'Friday flow', 'Friday flow (new name)', 'Friday flow (new name)']);
    expect(now[1].capacity).toBe(18);
    expect(now[1].changed_from_schedule).toBe(true);
  });

  it('changes this and later: the schedule splits, empty sessions move to the new days, registered ones keep their day and are flagged', async () => {
    const mon = nextWeekday(1);
    const res = data(await request('POST', u('/schedules'), { event: yoga(mon, { title: 'Split class' }), repeat: { weekdays: [1], ends: 'after', ends_after: 4 } }, A.token));
    const sid = res.schedule.id;
    const rows = await sessionsOf(sid);
    for (const r of rows) await request('PUT', u(`/${r.id}/publish`), {}, A.token);
    // Someone registered for the fourth session.
    expect((await request('POST', u(`/${rows[3].id}/register`), { customer_id: A.customerId }, A.token)).statusCode).toBe(201);
    // From the third session: Tuesdays at 19:00 instead.
    const change = await request('PUT', u(`/${rows[2].id}`), { scope: 'later', ...at(addDays(rows[2].occurs_on, 1), '19:00'), repeat: { weekdays: [2], ends: 'never' } }, A.token);
    expect(change.statusCode).toBe(200);
    const out = data(change);
    expect(out.schedule_id).not.toBe(sid);
    // The old schedule keeps the first two sessions and ends before the change.
    const old = await adminPool.query(`SELECT status, ends, ends_on::text AS ends_on FROM evt_schedules WHERE id = $1`, [sid]);
    expect(old.rows[0]).toMatchObject({ status: 'ended', ends: 'on', ends_on: addDays(rows[2].occurs_on, -1) });
    expect((await sessionsOf(sid)).map((r) => r.id)).toEqual([rows[0].id, rows[1].id]);
    const next = await sessionsOf(out.schedule_id);
    // The registered Monday stays on its day at the new time; the empty Monday is replaced by Tuesdays.
    const kept = next.find((r) => r.id === rows[3].id)!;
    expect(kept.occurs_on).toBe(rows[3].occurs_on);
    expect(localParts(new Date(kept.start_time), TZ).minutes).toBe(19 * 60);
    expect(next.some((r) => r.id === rows[2].id)).toBe(false);
    const tuesdays = next.filter((r) => new Date(`${r.occurs_on}T12:00:00Z`).getUTCDay() === 2);
    expect(tuesdays.length).toBeGreaterThan(2);
    expect(tuesdays[0].occurs_on).toBe(addDays(rows[2].occurs_on, 1));
    expect(tuesdays.every((r) => r.status === 'published')).toBe(true);
    expect(out.material_changes.map((m: { event_id: string }) => m.event_id)).toEqual([rows[3].id]);
    expect(out.event.id).toBe(tuesdays[0].id);
  });

  it('cancels this and later: the schedule stops, each later session is cancelled', async () => {
    const wed = nextWeekday(3);
    const res = data(await request('POST', u('/schedules'), { event: yoga(wed, { title: 'Cancel me later' }), repeat: { weekdays: [3], ends: 'never' } }, A.token));
    const sid = res.schedule.id;
    const rows = await sessionsOf(sid);
    const preview = await request('GET', u(`/${rows[2].id}/cancel-preview?scope=later`), undefined, A.token);
    expect(data(preview).sessions).toBe(rows.length - 2);
    const cancelled = await request('PUT', u(`/${rows[2].id}/cancel`), { scope: 'later' }, A.token);
    expect(cancelled.statusCode).toBe(200);
    expect(data(cancelled).cancelled).toBe(rows.length - 2);
    const after = await sessionsOf(sid);
    expect(after.slice(0, 2).every((r) => r.status === 'draft')).toBe(true);
    expect(after.slice(2).every((r) => r.status === 'cancelled')).toBe(true);
    const sched = await adminPool.query(`SELECT status, ends_on::text AS ends_on FROM evt_schedules WHERE id = $1`, [sid]);
    expect(sched.rows[0]).toMatchObject({ status: 'ended', ends_on: addDays(rows[2].occurs_on, -1) });
    // Nothing new is made after the end.
    await adminPool.query('UPDATE evt_schedules SET made_until = $2::date, status = $3 WHERE id = $1', [sid, rows[1].occurs_on, 'active']);
    await runEventSchedules();
    expect((await sessionsOf(sid)).length).toBe(after.length);
  });

  it('cancels one session only', async () => {
    const thu = nextWeekday(4);
    const res = data(await request('POST', u('/schedules'), { event: yoga(thu, { title: 'Skip one' }), repeat: { weekdays: [4], ends: 'after', ends_after: 3 } }, A.token));
    const rows = await sessionsOf(res.schedule.id);
    expect((await request('PUT', u(`/${rows[1].id}/cancel`), { scope: 'this' }, A.token)).statusCode).toBe(200);
    expect((await sessionsOf(res.schedule.id)).map((r) => r.status)).toEqual(['draft', 'cancelled', 'draft']);
  });

  it('publishes this and later, and the sessions made afterwards come published', async () => {
    const sat = nextWeekday(6);
    const res = data(await request('POST', u('/schedules'), { event: yoga(sat, { title: 'Saturday run', place_kind: 'outside', place_name: 'Riverside Park', location_id: null, resource_ids: [] }), repeat: { weekdays: [6], ends: 'never' } }, A.token));
    const sid = res.schedule.id;
    const rows = await sessionsOf(sid);
    const pub = await request('PUT', u(`/${rows[1].id}/publish`), { scope: 'later' }, A.token);
    expect(pub.statusCode).toBe(200);
    expect(data(pub).published).toBe(rows.length - 1);
    expect((await sessionsOf(sid)).map((r) => r.status)).toEqual(['draft', ...rows.slice(1).map(() => 'published')]);
    await runEventSchedules(new Date(Date.now() + 14 * 86400000));
    const after = await sessionsOf(sid);
    expect(after.length).toBe(rows.length + 2);
    expect(after.slice(-2).every((r) => r.status === 'published')).toBe(true);
  });

  it('warns before saving which sessions clash, leaving out the schedule itself', async () => {
    const tue = nextWeekday(2);
    // An appointment for the coach on the second Tuesday at 18:30.
    const cat = (await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Body') RETURNING id`, [A.id])).rows[0].id;
    const svc = (await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, created_by) VALUES ($1, $4, 'Massage', $2, 'active', 60, $3) RETURNING id`,
      [A.id, `evt-sched-massage-${Date.now().toString(36)}`, A.ownerId, cat])).rows[0].id;
    const variant = (await adminPool.query(`INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 5000, 'active') RETURNING id`, [svc])).rows[0].id;
    const t = at(addDays(tue, 7), '18:30');
    await adminPool.query(
      `INSERT INTO apt_bookings (business_id, customer_id, service_id, variant_id, staff_id, start_time, end_time, status, booking_type, price, booking_reference, participant_count)
       VALUES ($1, $2, $3, $8, $4, $5, $6, 'confirmed', 'individual', 5000, $7, 1)`,
      [A.id, A.customerId, svc, A.staffId, t.start_time, t.end_time, `SCHED-${Date.now().toString(36)}`, variant]);
    const res = await request('POST', u('/schedules/preview'), { event: yoga(tue, { title: 'Preview' }), repeat: { weekdays: [2], ends: 'after', ends_after: 3 } }, A.token);
    expect(res.statusCode).toBe(200);
    const sessions = data(res).sessions as Array<{ occurs_on: string; clashes: Array<{ kind: string }> }>;
    expect(sessions.map((s) => s.occurs_on)).toEqual([tue, addDays(tue, 7), addDays(tue, 14)]);
    expect(sessions[1].clashes.some((c) => c.kind === 'appointment')).toBe(true);
    // The earlier test's Tuesday schedule is at the same time with the same coach: it clashes as an event…
    expect(sessions[0].clashes.some((c) => c.kind === 'event')).toBe(true);
  });

  it('keeps schedules in their business', async () => {
    const tue = nextWeekday(2);
    const res = data(await request('POST', u('/schedules'), { event: yoga(tue, { title: 'Ours' }), repeat: { weekdays: [2], ends: 'after', ends_after: 2 } }, A.token));
    expect((await request('GET', u(`/schedules/${res.schedule.id}`), undefined, A.token)).statusCode).toBe(200);
    expect((await request('GET', u(`/schedules/${res.schedule.id}`, B), undefined, B.token)).statusCode).toBe(404);
    // A staff member of another business cannot be put on a schedule.
    const theirs = await request('POST', u('/schedules', B), { event: { ...yoga(tue), location_id: B.locationId, resource_ids: [] }, repeat: { weekdays: [2], ends: 'never' } }, B.token);
    expect(theirs.statusCode).toBe(400);
  });
});
