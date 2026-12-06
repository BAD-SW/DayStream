import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { queueEventEmail } from '../src/services/customer-events.service';
import { dueReminderHours, runEventReminders } from '../src/services/event-communications.service';
import { setBusinessReminderHours } from '../src/services/booking-notifications.service';
import { substituteBodyHtml } from '../src/services/document-branding-resolver.service';
import { runEventSchedules } from '../src/services/event-schedules.service';

// Part 5d (spec 51, gap 6; criterion 20; design 6.10): event messages through the email queue, and the
// repeating-events job at each business's local night.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const H = 3600 * 1000;
interface Biz { id: string; ownerId: string; token: string }
let A: Biz; let TOKYO: Biz; let NEW_YORK: Biz;
let N = 0;

function request(method: string, path: string, body?: unknown, token?: string): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: d }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
const u = (path: string, biz: Biz = A) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${biz.id}`;

async function makeBiz(slug: string, timezone: string): Promise<Biz> {
  const id = (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency) VALUES ($1, $2, $2, 'active', $3, 'EUR')
     ON CONFLICT (tenant_id, slug) DO UPDATE SET timezone = EXCLUDED.timezone RETURNING id`, [TENANT_ID, slug, timezone])).rows[0].id as string;
  const ownerId = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Owner', 'Messages', 'hashed', 'business_owner', 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
    [TENANT_ID, id, `${slug}-owner@example.com`])).rows[0].id as string;
  const token = authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*', 'settings:*']);
  return { id, ownerId, token };
}
async function customer() {
  N += 1;
  return (await adminPool.query(
    `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
     VALUES ($1, $2, $3, $4, 'Messages', $5) RETURNING id`,
    [A.id, TENANT_ID, `emsg-${N}@example.test`, `Emsg${N}`, `EMSG-${String(N).padStart(4, '0')}`],
  )).rows[0].id as string;
}
/** A free published event of business A, starting in the given time. */
async function event(opts: { startsIn?: string; registration?: boolean; checkIn?: boolean } = {}) {
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status,
                             is_free, registration_required, check_in_required, created_by)
     VALUES ($1, $2, 'outside', 'EMSG Park', 'Messages Test', 'emsg-' || floor(random() * 1e9)::text,
             NOW() + $3::interval, NOW() + $3::interval + INTERVAL '1 hour', 20, 'published', true, $4, $5, $6)
     RETURNING id`,
    [TENANT_ID, A.id, opts.startsIn ?? '3 days', opts.registration ?? true, opts.checkIn ?? true, A.ownerId],
  )).rows[0].id as string;
}
async function register(ev: string) {
  const res = await request('POST', u(`/${ev}/register`), { customer_id: await customer() }, A.token);
  expect(res.statusCode).toBe(201);
  return res.body.data as { id: string; customer_id: string };
}
const queued = async (customerId: string, type: string) => (await adminPool.query(
  `SELECT data FROM apt_notification_queue WHERE recipient_id = $1 AND type = $2 AND status <> 'cancelled' ORDER BY created_at`,
  [customerId, type])).rows.map((r) => r.data as Record<string, unknown>);

describe('Event reminder times', () => {
  const start = new Date('2026-12-10T18:00:00Z');
  const early = new Date('2026-12-01T10:00:00Z');
  it('a reminder time is due once it has come, before the start', () => {
    expect(dueReminderHours([24, 2], start, early, [], new Date(start.getTime() - 30 * H))).toEqual([]);
    expect(dueReminderHours([24, 2], start, early, [], new Date(start.getTime() - 23 * H))).toEqual([24]);
    expect(dueReminderHours([24, 2], start, early, [24], new Date(start.getTime() - 1 * H))).toEqual([2]);
    expect(dueReminderHours([24, 2], start, early, [], new Date(start.getTime() - 1 * H))).toEqual([24, 2]);
    expect(dueReminderHours([24, 2], start, early, [24, 2], new Date(start.getTime() - 1 * H))).toEqual([]);
    expect(dueReminderHours([24, 2], start, early, [], new Date(start.getTime() + H))).toEqual([]);
  });
  it('a time that had already passed when the person registered is not sent (as an appointment booked late)', () => {
    const late = new Date(start.getTime() - 5 * H);
    expect(dueReminderHours([24, 2], start, late, [], new Date(start.getTime() - 1 * H))).toEqual([2]);
  });
});

describe('The check-in link line and staff text in a template', () => {
  const body = '<div>Hi</div><div><br></div><div>Check in from your phone when you arrive: {{check_in_link}}</div><div><br></div><div>If you can no longer come, reply.</div>';
  it('shows the link as a link, or drops its line when the event has no check-in', () => {
    expect(substituteBodyHtml(body, { check_in_link: 'https://app.test/check-in/X' })).toContain('<a href="https://app.test/check-in/X">');
    expect(substituteBodyHtml(body, { check_in_link: '' })).toBe('<div>Hi</div><div><br></div><div>If you can no longer come, reply.</div>');
  });
  it('writes what staff typed as text, line breaks kept', () => {
    expect(substituteBodyHtml('<div>{{message_body}}</div>', { message_body: 'Studio <b>2</b>\nat 19:00' })).toBe('<div>Studio &lt;b&gt;2&lt;/b&gt;<br>at 19:00</div>');
  });
});

describe('Event messages (spec 51, gap 6, part 5d)', () => {
  beforeAll(async () => {
    A = await makeBiz('evt-messages-test', 'Europe/Madrid');
    TOKYO = await makeBiz('evt-messages-tokyo', 'Asia/Tokyo');
    NEW_YORK = await makeBiz('evt-messages-newyork', 'America/New_York');
  });
  afterAll(() => removeTestData({ businessIds: [A.id, TOKYO.id, NEW_YORK.id] }));

  it('registering queues one confirmation, with the check-in link on an event with check-in', async () => {
    const withCheckIn = await register(await event());
    const mails = await queued(withCheckIn.customer_id, 'event.registration_confirmed');
    expect(mails.length).toBe(1);
    expect(String(mails[0].check_in_link)).toMatch(/^https?:\/\/.+\/check-in\//);
    const without = await register(await event({ checkIn: false }));
    const plain = await queued(without.customer_id, 'event.registration_confirmed');
    expect(plain.length).toBe(1);
    expect(plain[0].check_in_link).toBeNull();
  });

  it('an event without registration sends nothing: no confirmation, reminder or message', async () => {
    const ev = await event({ registration: false, checkIn: false, startsIn: '3 hours' });
    const customerId = await customer();
    const reg = (await adminPool.query(
      `INSERT INTO evt_registrations (event_id, customer_id, reference_number, status, group_size, created_at)
       VALUES ($1, $2, 'EMSG-DOOR-' || floor(random() * 1e6)::text, 'confirmed', 1, NOW() - INTERVAL '3 days') RETURNING id`,
      [ev, customerId])).rows[0].id as string;
    expect(await queueEventEmail(reg, 'confirmed')).toBe(false);
    await setBusinessReminderHours(A.id, TENANT_ID, [24, 2], null);
    expect((await runEventReminders(new Date(), { eventIds: [ev] })).sent).toBe(0);
    const out = await request('POST', u(`/${ev}/communications`), { subject: 'Hello', content: 'Nothing' }, A.token);
    expect(out.statusCode).toBe(201);
    expect(out.body.data.recipient_count).toBe(0);
    const { rows } = await adminPool.query('SELECT COUNT(*)::int AS n FROM apt_notification_queue WHERE recipient_id = $1', [customerId]);
    expect(rows[0].n).toBe(0);
  });

  it("reminders go at the business's reminder times, each once, with the check-in link", async () => {
    await setBusinessReminderHours(A.id, TENANT_ID, [24, 2], null);
    const ev = await event({ startsIn: '30 hours' });
    const reg = await register(ev);
    await adminPool.query(`UPDATE evt_registrations SET created_at = NOW() - INTERVAL '3 days' WHERE id = $1`, [reg.id]);
    const start = (await adminPool.query('SELECT start_time FROM evt_events WHERE id = $1', [ev])).rows[0].start_time as Date;
    // Not yet: 30 hours before.
    expect((await runEventReminders(new Date(), { eventIds: [ev] })).sent).toBe(0);
    // 23 hours before: the 24-hour reminder, once.
    const day = new Date(start.getTime() - 23 * H);
    expect((await runEventReminders(day, { eventIds: [ev] })).sent).toBe(1);
    expect((await runEventReminders(day, { eventIds: [ev] })).sent).toBe(0);
    // An hour before: the 2-hour reminder.
    expect((await runEventReminders(new Date(start.getTime() - H), { eventIds: [ev] })).sent).toBe(1);
    const mails = await queued(reg.customer_id, 'event.reminder');
    expect(mails.length).toBe(2);
    expect(String(mails[0].check_in_link)).toMatch(/\/check-in\//);
    expect(mails[0].event_title).toBe('Messages Test');
    const { rows } = await adminPool.query('SELECT reminded_hours FROM evt_registrations WHERE id = $1', [reg.id]);
    expect(rows[0].reminded_hours).toEqual([2, 24]);
  });

  it('someone who switched reminders off gets none', async () => {
    await setBusinessReminderHours(A.id, TENANT_ID, [24], null);
    const ev = await event({ startsIn: '30 hours' });
    const reg = await register(ev);
    await adminPool.query(`UPDATE evt_registrations SET created_at = NOW() - INTERVAL '3 days' WHERE id = $1`, [reg.id]);
    await adminPool.query(
      `INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source)
       VALUES ($1, $2, $3, 'email', 'reminders', false, 'test')
       ON CONFLICT (tenant_id, customer_id, channel, category) DO UPDATE SET opted_in = false`,
      [TENANT_ID, A.id, reg.customer_id]);
    const start = (await adminPool.query('SELECT start_time FROM evt_events WHERE id = $1', [ev])).rows[0].start_time as Date;
    const out = await runEventReminders(new Date(start.getTime() - 23 * H), { eventIds: [ev] });
    expect(out).toMatchObject({ sent: 0, skipped: 1 });
    expect((await queued(reg.customer_id, 'event.reminder')).length).toBe(0);
  });

  it('a staff message goes to each person registered, with the subject and message they wrote', async () => {
    const ev = await event();
    const one = await register(ev);
    const two = await register(ev);
    const cancelled = await register(ev);
    await adminPool.query(`UPDATE evt_registrations SET status = 'cancelled' WHERE id = $1`, [cancelled.id]);
    expect((await request('POST', u(`/${ev}/communications`), { subject: ' ', content: 'x' }, A.token)).statusCode).toBe(400);
    const out = await request('POST', u(`/${ev}/communications`), { subject: 'New room', content: 'We meet in Studio 2.\nSee you!' }, A.token);
    expect(out.statusCode).toBe(201);
    expect(out.body.data.recipient_count).toBe(2);
    for (const r of [one, two]) {
      const mails = await queued(r.customer_id, 'event.message');
      expect(mails.length).toBe(1);
      expect(mails[0]).toMatchObject({ message_subject: 'New room', message_body: 'We meet in Studio 2.\nSee you!', event_title: 'Messages Test' });
    }
    expect((await queued(cancelled.customer_id, 'event.message')).length).toBe(0);
    const history = await request('GET', u(`/${ev}/communications`), undefined, A.token);
    expect(history.body.data[0]).toMatchObject({ subject: 'New room', recipient_count: 2 });
  });

  it('the repeating-events job makes each business\'s sessions once a night, from 02:00 where it is', async () => {
    const schedule = async (biz: Biz) => {
      const s = new Date(Date.now() + 8 * 86400000);
      const res = await request('POST', u('/schedules', biz), {
        event: { title: 'Nightly', place_kind: 'outside', place_name: 'Park', start_time: s.toISOString(), end_time: new Date(s.getTime() + H).toISOString() },
        repeat: { weekdays: [s.getUTCDay()], ends: 'never' },
      }, biz.token);
      expect(res.statusCode).toBe(201);
      return res.body.data.schedule.id as string;
    };
    const tokyo = await schedule(TOKYO);
    const newYork = await schedule(NEW_YORK);
    const ids = [tokyo, newYork];
    const runOn = async (id: string) => (await adminPool.query(`SELECT to_char(nightly_run_on, 'YYYY-MM-DD') AS d FROM evt_schedules WHERE id = $1`, [id])).rows[0].d as string | null;
    // Both already ran the night before (a schedule never run yet catches up on the first run after 02:00).
    await adminPool.query(`UPDATE evt_schedules SET nightly_run_on = '2027-02-01' WHERE id = $1`, [tokyo]);
    await adminPool.query(`UPDATE evt_schedules SET nightly_run_on = '2027-02-01' WHERE id = $1`, [newYork]);
    // 16:30 UTC on 1 Feb: 01:30 on 2 Feb in Tokyo, too early; New York already done that day. Nothing runs.
    expect(await runEventSchedules(new Date('2027-02-01T16:30:00Z'), { nightly: true, scheduleIds: ids })).toMatchObject({ schedules: 0, waiting: 2 });
    // 17:30 UTC on 1 Feb 2027: 02:30 on 2 Feb in Tokyo, 12:30 on 1 Feb in New York (already done that day).
    const t1 = new Date('2027-02-01T17:30:00Z');
    expect(await runEventSchedules(t1, { nightly: true, scheduleIds: ids })).toMatchObject({ schedules: 1, waiting: 1, failed: 0 });
    expect(await runOn(tokyo)).toBe('2027-02-02');
    expect(await runOn(newYork)).toBe('2027-02-01');
    // An hour later: nothing again for Tokyo tonight, still daytime in New York.
    expect(await runEventSchedules(new Date(t1.getTime() + H), { nightly: true, scheduleIds: ids })).toMatchObject({ schedules: 0, waiting: 2 });
    // 07:30 UTC on 2 Feb: 02:30 in New York (16:30 in Tokyo, already done today).
    const t2 = new Date('2027-02-02T07:30:00Z');
    expect(await runEventSchedules(t2, { nightly: true, scheduleIds: ids })).toMatchObject({ schedules: 1, waiting: 1 });
    expect(await runOn(newYork)).toBe('2027-02-02');
    // The next Tokyo night: done again.
    expect(await runEventSchedules(new Date('2027-02-02T17:30:00Z'), { nightly: true, scheduleIds: ids })).toMatchObject({ schedules: 1 });
    expect(await runOn(tokyo)).toBe('2027-02-03');
  });
});
