import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';

// Stage 6 (spec 51, gap 6; criterion 21; design 6.11): events in the booking widget, opened from the
// "Copy widget snippet" button on the business's website; registering as on the customer's own event pages.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
interface Biz { id: string; ownerId: string }
let A: Biz; let B: Biz;
let CATEGORY_ID: string;
let SCHEDULE_ID: string;
let CUSTOMER_TOKEN: string;
let CUSTOMER_EMAIL: string;
const ev: Record<string, string> = {};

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

async function makeBiz(slug: string): Promise<Biz> {
  const id = (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency) VALUES ($1, $2, $2, 'active', 'Europe/Madrid', 'EUR')
     ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, slug])).rows[0].id as string;
  await adminPool.query(
    `INSERT INTO wgt_widget_configs (tenant_id, business_id, is_enabled, require_payment_before_confirmation) VALUES ($1, $2, true, false)
     ON CONFLICT (business_id) DO UPDATE SET is_enabled = true, allowed_origins = NULL`, [TENANT_ID, id]);
  await adminPool.query(
    `INSERT INTO pay_processor_connections (tenant_id, business_id, owner_level, provider, status) VALUES ($1, $2, 'business', 'mock', 'active')
     ON CONFLICT DO NOTHING`, [TENANT_ID, id]);
  const ownerId = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Owner', 'Widget', 'hashed', 'business_owner', 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
    [TENANT_ID, id, `${slug}-owner@example.com`])).rows[0].id as string;
  return { id, ownerId };
}

async function event(biz: Biz, title: string, opts: {
  startsIn?: string; status?: string; free?: boolean; rule?: string; capacity?: number | null; registration?: boolean;
  categoryId?: string | null; scheduleId?: string | null;
} = {}) {
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status,
                             is_free, fee_cents, payment_rule, registration_required, check_in_required, category_id, schedule_id, created_by)
     VALUES ($1, $2, 'outside', 'Widget Park', $3, 'ewg-' || floor(random() * 1e9)::text, NOW() + $4::interval, NOW() + $4::interval + INTERVAL '1 hour',
             $5, $6, $7, $8, $9, $10, $10, $11, $12, $13)
     RETURNING id`,
    [TENANT_ID, biz.id, title, opts.startsIn ?? '5 days', opts.capacity === undefined ? 20 : opts.capacity, opts.status ?? 'published',
     opts.free ?? true, opts.free === false ? 3000 : null, opts.rule ?? 'no_card', opts.registration ?? true,
     opts.categoryId ?? null, opts.scheduleId ?? null, biz.ownerId],
  )).rows[0].id as string;
}

const list = (biz: Biz, target: string) => request('GET', `/api/v1/widget/business/${biz.id}/events?target=${target}`);
const titles = (res: { body: any }) => (res.body.data.events as Array<{ title: string }>).map((e) => e.title).sort();

describe('Events in the booking widget (spec 51, gap 6, stage 6)', () => {
  beforeAll(async () => {
    A = await makeBiz('evt-widget-test-a');
    B = await makeBiz('evt-widget-test-b');
    CATEGORY_ID = (await adminPool.query(
      `INSERT INTO evt_categories (tenant_id, business_id, name) VALUES ($1, $2, 'Yoga') RETURNING id`, [TENANT_ID, A.id])).rows[0].id;
    SCHEDULE_ID = (await adminPool.query(
      `INSERT INTO evt_schedules (tenant_id, business_id, settings, weekdays, start_time, duration_minutes, starts_on, status)
       VALUES ($1, $2, '{"title":"Weekly run"}', '{2}', '18:00', 60, CURRENT_DATE, 'active') RETURNING id`, [TENANT_ID, A.id])).rows[0].id;
    ev.free = await event(A, 'Free talk');
    ev.yoga = await event(A, 'Morning yoga', { categoryId: CATEGORY_ID });
    ev.run1 = await event(A, 'Weekly run', { scheduleId: SCHEDULE_ID, startsIn: '2 days' });
    ev.run2 = await event(A, 'Weekly run', { scheduleId: SCHEDULE_ID, startsIn: '9 days' });
    ev.paid = await event(A, 'Paid workshop', { free: false, rule: 'charge_at_booking' });
    ev.card = await event(A, 'Card workshop', { free: false, rule: 'card_required' });
    ev.full = await event(A, 'Full class', { capacity: 1 });
    const taker = (await adminPool.query(
      `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
       VALUES ($1, $2, 'evt-widget-taker@example.test', 'Tom', 'Taker', 'EWG-TAKER') RETURNING id`, [A.id, TENANT_ID])).rows[0].id;
    await adminPool.query(
      `INSERT INTO evt_registrations (event_id, customer_id, reference_number, status, group_size) VALUES ($1, $2, 'EWG-FULL-1', 'confirmed', 1)`,
      [ev.full, taker]);
    ev.door = await event(A, 'Open day', { registration: false });
    ev.draft = await event(A, 'Draft event', { status: 'draft' });
    ev.past = await event(A, 'Past event', { startsIn: '-2 days' });
    ev.other = await event(B, 'Other business event');
    // A customer account of the tenant, signed in to the widget.
    CUSTOMER_EMAIL = 'evt-widget-visitor@example.test';
    const userId = (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, NULL, $2, 'Vera', 'Visitor', 'hashed', 'customer', 'active', 'customer')
       ON CONFLICT (tenant_id, email) DO UPDATE SET status = 'active' RETURNING id`, [TENANT_ID, CUSTOMER_EMAIL])).rows[0].id as string;
    CUSTOMER_TOKEN = authService.generateAccessToken(userId, TENANT_ID, 'Customer', []);
  });
  afterAll(async () => {
    await adminPool.query(`DELETE FROM usr_users WHERE email = $1`, [CUSTOMER_EMAIL]).catch(() => undefined);
    await removeTestData({ businessIds: [A.id, B.id] });
  });

  it("a visitor sees the business's published upcoming events only, nothing about themselves", async () => {
    const all = await list(A, 'events');
    expect(all.statusCode).toBe(200);
    expect(all.body.data.target).toMatchObject({ kind: 'all' });
    expect(titles(all)).toEqual(['Card workshop', 'Free talk', 'Full class', 'Morning yoga', 'Open day', 'Paid workshop', 'Weekly run', 'Weekly run']);
    expect(all.body.data.events.find((e: any) => e.title === 'Full class').places_left).toBe(0);
    const paid = all.body.data.events.find((e: any) => e.title === 'Paid workshop');
    expect(paid).toMatchObject({ fee_cents: 3000, payment_rule: 'charge_at_booking', registration_required: true, places_left: 20 });
    expect(paid).not.toHaveProperty('can_register');
    expect(paid).not.toHaveProperty('member_admission');
    expect(all.body.data.events.find((e: any) => e.title === 'Open day').registration_required).toBe(false);
    // Another business's event, or nothing of the business: not found.
    expect((await list(A, ev.other)).statusCode).toBe(404);
    expect((await list(A, 'not-an-id')).statusCode).toBe(404);
  });

  it("a category's snippet shows its events; a repeating event's its upcoming sessions; one event's that event", async () => {
    const yoga = await list(A, CATEGORY_ID);
    expect(yoga.body.data.target).toMatchObject({ kind: 'category', name: 'Yoga' });
    expect(titles(yoga)).toEqual(['Morning yoga']);
    const run = await list(A, SCHEDULE_ID);
    expect(run.body.data.target).toMatchObject({ kind: 'schedule', name: 'Weekly run' });
    expect(run.body.data.events.map((e: any) => e.id)).toEqual([ev.run1, ev.run2]);
    const one = await list(A, ev.free);
    expect(one.body.data.target).toMatchObject({ kind: 'event', name: 'Free talk' });
    expect(titles(one)).toEqual(['Free talk']);
    // A draft or past event's snippet: the event is not open, so nothing to show.
    expect((await list(A, ev.draft)).body.data.events).toEqual([]);
    expect((await list(A, ev.past)).body.data.events).toEqual([]);
  });

  it('a widget whose business has switched it off shows nothing', async () => {
    await adminPool.query('UPDATE wgt_widget_configs SET is_enabled = false WHERE business_id = $1', [B.id]);
    expect((await list(B, 'events')).statusCode).toBe(403);
  });

  it('signed in, the visitor registers for a free event and is confirmed, as on their event page', async () => {
    const me = await request('POST', '/api/v1/widget/customer', { business_id: A.id, phone: '+34600000000' }, CUSTOMER_TOKEN);
    expect([200, 201]).toContain(me.statusCode);
    const customerId = me.body.data.id as string;
    const shown = await request('GET', `/api/v1/events/customer/events/${ev.free}?business_id=${A.id}`, undefined, CUSTOMER_TOKEN);
    expect(shown.statusCode).toBe(200);
    expect(shown.body.data).toMatchObject({ can_register: true, payment_rule: 'no_card', registration_required: true });
    const reg = await request('POST', `/api/v1/events/${ev.free}/register?business_id=${A.id}`, { customer_id: customerId, group_size: 2 }, CUSTOMER_TOKEN);
    expect(reg.statusCode).toBe(201);
    expect(reg.body.data).toMatchObject({ status: 'confirmed', group_size: 2 });
    const mails = await adminPool.query(`SELECT 1 FROM apt_notification_queue WHERE recipient_id = $1 AND type = 'event.registration_confirmed'`, [customerId]);
    expect(mails.rows.length).toBe(1);
  });

  it('a paid event charged at reservation is paid online, then confirmed', async () => {
    const customerId = (await request('POST', '/api/v1/widget/customer', { business_id: A.id }, CUSTOMER_TOKEN)).body.data.id as string;
    const reg = await request('POST', `/api/v1/events/${ev.paid}/register?business_id=${A.id}`, { customer_id: customerId }, CUSTOMER_TOKEN);
    expect(reg.statusCode).toBe(201);
    expect(reg.body.data.status).toBe('pending');
    expect(reg.body.data.payment).toMatchObject({ amount: expect.any(Number) });
    const paid = await request('POST', `/api/v1/events/customer/registrations/${reg.body.data.id}/pay?business_id=${A.id}`, { provider_reference: reg.body.data.payment.provider_reference }, CUSTOMER_TOKEN);
    expect(paid.statusCode).toBe(200);
    const { rows } = await adminPool.query('SELECT status FROM evt_registrations WHERE id = $1', [reg.body.data.id]);
    expect(rows[0].status).toBe('confirmed');
  });

  it('a card is held for a place when the rule asks for one', async () => {
    const customerId = (await request('POST', '/api/v1/widget/customer', { business_id: A.id }, CUSTOMER_TOKEN)).body.data.id as string;
    const shown = await request('GET', `/api/v1/events/customer/events/${ev.card}?business_id=${A.id}`, undefined, CUSTOMER_TOKEN);
    expect(shown.body.data.payment_rule).toBe('card_required');
    const noCard = await request('POST', `/api/v1/events/${ev.card}/register?business_id=${A.id}`, { customer_id: customerId }, CUSTOMER_TOKEN);
    expect(noCard.statusCode).toBe(400);
    expect(noCard.body.code).toBe('CARD_REQUIRED');
    const withCard = await request('POST', `/api/v1/events/${ev.card}/register?business_id=${A.id}`, { customer_id: customerId, card_capture: {} }, CUSTOMER_TOKEN);
    expect(withCard.statusCode).toBe(201);
    expect(withCard.body.data.status).toBe('pending');
  });

  it('a full event puts the visitor on its waiting list', async () => {
    const customerId = (await request('POST', '/api/v1/widget/customer', { business_id: A.id }, CUSTOMER_TOKEN)).body.data.id as string;
    const out = await request('POST', `/api/v1/events/${ev.full}/register?business_id=${A.id}`, { customer_id: customerId }, CUSTOMER_TOKEN);
    expect(out.statusCode).toBe(202);
    expect(out.body.data.waitlisted).toBe(true);
  });

  it('an event without registration cannot be registered for: just come', async () => {
    const customerId = (await request('POST', '/api/v1/widget/customer', { business_id: A.id }, CUSTOMER_TOKEN)).body.data.id as string;
    const out = await request('POST', `/api/v1/events/${ev.door}/register?business_id=${A.id}`, { customer_id: customerId }, CUSTOMER_TOKEN);
    expect(out.statusCode).toBe(409);
    expect(out.body.code).toBe('NO_REGISTRATION');
  });
});
