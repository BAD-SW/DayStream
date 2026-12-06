import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';
import * as checkout from '../src/services/checkout.service';
import * as customerEvents from '../src/services/customer-events.service';

// Events (spec 51, gap 6): every event belongs to one business; its category, staff, place, capacity,
// registration, check-in and payment are set event by event. Staff routes need ?business_id= and the
// Bookings permissions. Two test businesses of the same tenant check that one cannot see the other's.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const PERMS = ['bookings:*', 'customers:*', 'settings:*'];

interface TestBusiness { id: string; locationId: string; ownerId: string; token: string; staffId: string; resourceId: string; customerIds: string[] }
let A: TestBusiness;
let B: TestBusiness;

let CATEGORY_ID: string;
let EVENT_ID: string;        // free event
let PAID_EVENT_ID: string;   // paid event with a registration fee
let REG_ID: string;
let DAY = 0;

function request(method: string, path: string, body?: any, token?: string): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as any;
      const data = body ? JSON.stringify(body) : undefined;
      const options: http.RequestOptions = {
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      };
      const req = http.request(options, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close();
          try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); }
          catch { resolve({ statusCode: res.statusCode!, body: d }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}

/** An address with the business the request works in (as the client always sends it). */
const u = (path: string, biz: TestBusiness = A) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${biz.id}`;

async function makeBusiness(slug: string, name: string): Promise<TestBusiness> {
  const { rows: biz } = await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, $2, $3, 'active')
     ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, name, slug]);
  const id = biz[0].id as string;
  const { rows: loc } = await adminPool.query(
    `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Main Studio', $2, 'active') RETURNING id`, [id, `${slug}-studio`]);
  const user = async (suffix: string, role: string) => (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, $4, 'Tester', 'hashed', $5, 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`,
    [TENANT_ID, id, `${slug}-${suffix}@example.com`, suffix, role])).rows[0].id as string;
  const ownerId = await user('owner', 'business_owner');
  const staffId = await user('staff', 'business_staff');
  const { rows: res } = await adminPool.query(
    `INSERT INTO res_resources (tenant_id, business_id, name, capacity) VALUES ($1, $2, 'Studio room', 15) RETURNING id`, [TENANT_ID, id]);
  const customerIds: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const { rows: c } = await adminPool.query(
      `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
       VALUES ($1, $2, $3, $4, 'Person', $5)
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`,
      [id, TENANT_ID, `${slug}-c${i}@example.com`, i === 1 ? 'Event' : `Guest${i}`, `${slug}-${i}`.toUpperCase().slice(0, 30)]);
    customerIds.push(c[0].id);
  }
  return {
    id, locationId: loc[0].id, ownerId, staffId, resourceId: res[0].id, customerIds,
    token: authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', PERMS),
  };
}

/** Create an event of business A (or `biz`) through the API; the caller checks the answer. */
async function makeEvent(fields: Record<string, unknown> = {}, biz: TestBusiness = A) {
  DAY += 1;
  const start = new Date(Date.now() + (30 + DAY) * 86400000);
  return request('POST', u('', biz), {
    title: 'Test Event', place_kind: 'location', location_id: biz.locationId,
    start_time: start.toISOString(), end_time: new Date(start.getTime() + 3 * 3600000).toISOString(),
    ...fields,
  }, biz.token);
}

async function makePublished(fields: Record<string, unknown> = {}, biz: TestBusiness = A) {
  const created = await makeEvent(fields, biz);
  expect(created.statusCode).toBe(201);
  const pub = await request('PUT', u(`/${created.body.data.id}/publish`, biz), undefined, biz.token);
  expect(pub.statusCode).toBe(200);
  return created.body.data.id as string;
}

describe('Events & Workshops', () => {
  afterAll(() => removeTestData({ businessIds: [A?.id, B?.id] }));
  beforeAll(async () => {
    A = await makeBusiness('events-test-biz', 'Events Test Biz');
    B = await makeBusiness('events-test-biz-b', 'Events Test Biz B');
  });

  describe('Categories', () => {
    it('creates a category', async () => {
      const { statusCode, body } = await request('POST', u('/categories'), { name: 'Workshops', colour: '#336699', description: 'Hands-on' }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.name).toBe('Workshops');
      expect(body.data.business_id).toBe(A.id);
      expect(body.data.status).toBe('active');
      CATEGORY_ID = body.data.id;
    });

    it('refuses a name the business already uses, whatever the case', async () => {
      const { statusCode, body } = await request('POST', u('/categories'), { name: 'WORKSHOPS' }, A.token);
      expect(statusCode).toBe(409);
      expect(body.code).toBe('DUPLICATE');
    });

    it('lets another business use the same name', async () => {
      const { statusCode } = await request('POST', u('/categories', B), { name: 'Workshops' }, B.token);
      expect(statusCode).toBe(201);
    });

    it('refuses a bad colour', async () => {
      const { statusCode } = await request('POST', u('/categories'), { name: 'Odd colour', colour: 'blue' }, A.token);
      expect(statusCode).toBe(400);
    });

    it('lists the categories of the business', async () => {
      const { statusCode, body } = await request('GET', u('/categories'), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.map((c: any) => c.id)).toContain(CATEGORY_ID);
      expect(body.data.every((c: any) => c.business_id === A.id)).toBe(true);
    });

    it('renames a category', async () => {
      const { statusCode, body } = await request('PUT', u(`/categories/${CATEGORY_ID}`), { name: 'Breath Workshops' }, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.name).toBe('Breath Workshops');
    });

    it('refuses to rename a category to the name of another one', async () => {
      const other = await request('POST', u('/categories'), { name: 'Retreats' }, A.token);
      expect(other.statusCode).toBe(201);
      const { statusCode } = await request('PUT', u(`/categories/${other.body.data.id}`), { name: 'breath workshops' }, A.token);
      expect(statusCode).toBe(409);
    });

    it('archives a category: it leaves the list but stays with its events', async () => {
      const made = await request('POST', u('/categories'), { name: 'Temporary' }, A.token);
      const id = made.body.data.id;
      const { statusCode, body } = await request('PUT', u(`/categories/${id}`), { status: 'archived' }, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.status).toBe('archived');
      const active = await request('GET', u('/categories'), undefined, A.token);
      expect(active.body.data.some((c: any) => c.id === id)).toBe(false);
      const all = await request('GET', u('/categories?archived=true'), undefined, A.token);
      expect(all.body.data.some((c: any) => c.id === id)).toBe(true);
      // An archived category cannot be given to an event.
      const ev = await makeEvent({ category_id: id });
      expect(ev.statusCode).toBe(404);
    });
  });

  describe('Event CRUD', () => {
    it('creates an event', async () => {
      const { statusCode, body } = await makeEvent({
        category_id: CATEGORY_ID, title: 'Breath & Ice Workshop',
        description: 'Learn Wim Hof breathing techniques', capacity: 20, tags: ['wellness', 'breathing'],
      });
      expect(statusCode).toBe(201);
      expect(body.data.title).toBe('Breath & Ice Workshop');
      expect(body.data.status).toBe('draft');
      expect(body.data.slug).toContain('breath');
      expect(body.data.business_id).toBe(A.id);
      expect(body.data.category_name).toBe('Breath Workshops');
      expect(body.data.location_name).toBe('Main Studio');
      expect(body.data.is_free).toBe(true);
      EVENT_ID = body.data.id;
    });

    it('gets an event by ID', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.title).toBe('Breath & Ice Workshop');
      expect(body.data.registrations_count).toBe(0);
    });

    it('updates an event', async () => {
      const { statusCode, body } = await request('PUT', u(`/${EVENT_ID}`), { description: 'New text', capacity: 25 }, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.description).toBe('New text');
      expect(body.data.capacity).toBe(25);
    });

    it('needs a business', async () => {
      const { statusCode } = await request('GET', '/api/v1/events', undefined, A.token);
      expect(statusCode).toBe(400);
    });

    it('needs a title and times', async () => {
      expect((await makeEvent({ title: undefined })).statusCode).toBe(400);
      expect((await makeEvent({ end_time: new Date(Date.now() - 86400000).toISOString() })).statusCode).toBe(400);
    });

    it('takes a place of the business, or an outside place that is only named', async () => {
      const outside = await makeEvent({ place_kind: 'outside', location_id: undefined, place_name: 'Retiro Park', place_address: 'Madrid' });
      expect(outside.statusCode).toBe(201);
      expect(outside.body.data.place_kind).toBe('outside');
      expect(outside.body.data.place_name).toBe('Retiro Park');
      expect(outside.body.data.location_id).toBeNull();
      expect((await makeEvent({ place_kind: 'outside', location_id: undefined })).statusCode).toBe(400);
      expect((await makeEvent({ location_id: undefined })).statusCode).toBe(400);
      // A location of another business is not found.
      expect((await makeEvent({ location_id: B.locationId })).statusCode).toBe(400);
    });

    it('refuses a category of another business', async () => {
      const mine = await request('GET', u('/categories', B), undefined, B.token);
      const { statusCode } = await makeEvent({ category_id: mine.body.data[0].id });
      expect(statusCode).toBe(404);
    });

    it('lists events with filters', async () => {
      const draft = await request('GET', u('/?status=draft'), undefined, A.token);
      expect(draft.statusCode).toBe(200);
      expect(draft.body.data.some((e: any) => e.id === EVENT_ID)).toBe(true);
      const byCategory = await request('GET', u(`/?category_id=${CATEGORY_ID}`), undefined, A.token);
      expect(byCategory.body.data.map((e: any) => e.id)).toEqual([EVENT_ID]);
    });

    it('a free event can be published', async () => {
      const { statusCode, body } = await request('PUT', u(`/${EVENT_ID}/publish`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.status).toBe('published');
      const listed = await request('GET', u('/?status=published'), undefined, A.token);
      expect(listed.body.data.some((e: any) => e.id === EVENT_ID)).toBe(true);
    });

    it('a staff member who may only read cannot change events', async () => {
      const reader = authService.generateAccessToken(A.staffId, TENANT_ID, 'business_staff', ['bookings:read']);
      expect((await request('GET', u(`/${EVENT_ID}`), undefined, reader)).statusCode).toBe(200);
      expect((await request('PUT', u(`/${EVENT_ID}`), { description: 'x' }, reader)).statusCode).toBe(403);
      expect((await makeEvent({}, { ...A, token: reader })).statusCode).toBe(403);
      const oldPermission = authService.generateAccessToken(A.staffId, TENANT_ID, 'business_staff', ['events:*']);
      expect((await request('GET', u(`/${EVENT_ID}`), undefined, oldPermission)).statusCode).toBe(403);
    });
  });

  describe('Registration fee', () => {
    it('a paid event needs its registration fee before it is published', async () => {
      const { statusCode, body } = await makeEvent({ title: 'Paid Workshop', is_free: false, capacity: 20 });
      expect(statusCode).toBe(201);
      expect(body.data.is_free).toBe(false);
      expect(body.data.fee_cents).toBeNull();
      PAID_EVENT_ID = body.data.id;
      const noFee = await request('PUT', u(`/${PAID_EVENT_ID}/publish`), undefined, A.token);
      expect(noFee.statusCode).toBe(400);
    });

    it('refuses a fee of 0 or less', async () => {
      expect((await request('PUT', u(`/${PAID_EVENT_ID}`), { fee_cents: 0 }, A.token)).statusCode).toBe(400);
      expect((await request('PUT', u(`/${PAID_EVENT_ID}`), { fee_cents: -100 }, A.token)).statusCode).toBe(400);
    });

    it('publishes the paid event once it has its fee', async () => {
      const saved = await request('PUT', u(`/${PAID_EVENT_ID}`), { fee_cents: 2500 }, A.token);
      expect(saved.statusCode).toBe(200);
      expect(saved.body.data.fee_cents).toBe(2500);
      const { statusCode, body } = await request('PUT', u(`/${PAID_EVENT_ID}/publish`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.status).toBe('published');
    });

    it('a free event keeps no fee', async () => {
      const { body } = await makeEvent({ title: 'Free With Fee Given', is_free: true, fee_cents: 900 });
      expect(body.data.fee_cents).toBeNull();
    });

    it('has no price list of its own any more', async () => {
      expect((await request('GET', u(`/${PAID_EVENT_ID}/tickets`), undefined, A.token)).statusCode).toBe(404);
    });
  });

  describe('Registration', () => {
    it('registers for a free event (immediately confirmed)', async () => {
      const { statusCode, body } = await request('POST', u(`/${EVENT_ID}/register`), {
        customer_id: A.customerIds[0], attendee_info: { dietary: 'none' },
      }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.status).toBe('confirmed');
      expect(body.data.source).toBe('registered');
      expect(body.data.member_enrollment_id).toBeNull();
      expect(body.data.reference_number).toMatch(/^EVT-/);
      REG_ID = body.data.id;
    });

    it('a registration with a fee is held until it is paid; its order charges the fee for each person', async () => {
      const { statusCode, body } = await request('POST', u(`/${PAID_EVENT_ID}/register`), {
        customer_id: A.customerIds[1], group_size: 2, pay_at: 'reception',
      }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.status).toBe('pending');
      const pay = await request('POST', u(`/registrations/${body.data.id}/checkout`), undefined, A.token);
      expect(pay.statusCode).toBe(200);
      const { rows: lines } = await adminPool.query(
        `SELECT item_type, quantity, unit_price FROM fin_order_items WHERE order_id = $1`, [pay.body.data.order_id]);
      expect(lines).toEqual([expect.objectContaining({ item_type: 'event', quantity: 2, unit_price: 2500 })]);
      const confirmed = await request('PUT', u(`/registrations/${body.data.id}/confirm`), undefined, A.token);
      expect(confirmed.statusCode).toBe(200);
      expect(confirmed.body.data.status).toBe('confirmed');
    });

    it('checking in a registration with its fee unpaid sends it to Checkout first', async () => {
      const reg = await request('POST', u(`/${PAID_EVENT_ID}/register`), { customer_id: A.customerIds[2], pay_at: 'reception' }, A.token);
      expect(reg.body.data.status).toBe('pending');
      const checkIn = await request('PUT', u(`/registrations/${reg.body.data.id}/check-in`), undefined, A.token);
      expect(checkIn.statusCode).toBe(409);
      expect(checkIn.body.code).toBe('FEE_UNPAID');
      await request('PUT', u(`/registrations/${reg.body.data.id}/cancel`), undefined, A.token);
    });

    it("a member whose plan includes event admission pays nothing alone, and for the others in a group", async () => {
      const plan = (await adminPool.query(
        `INSERT INTO mbr_plans (business_id, name, billing_frequency, price, includes_event_admission)
         VALUES ($1, 'Events Included', 'monthly', 5000, true) RETURNING id`, [A.id])).rows[0].id;
      const enrollment = (await adminPool.query(
        `INSERT INTO mbr_enrollments (plan_id, business_id, customer_id, status, start_date, current_period_start, current_period_end)
         VALUES ($1, $2, $3, 'active', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE + 30) RETURNING id`, [plan, A.id, A.customerIds[3]])).rows[0].id;
      const alone = await request('POST', u(`/${PAID_EVENT_ID}/register`), { customer_id: A.customerIds[3] }, A.token);
      expect(alone.statusCode).toBe(201);
      expect(alone.body.data.status).toBe('confirmed');
      expect(alone.body.data.member_enrollment_id).toBe(enrollment);
      await request('PUT', u(`/registrations/${alone.body.data.id}/cancel`), undefined, A.token);
      const group = await request('POST', u(`/${PAID_EVENT_ID}/register`), { customer_id: A.customerIds[3], group_size: 3 }, A.token);
      expect(group.body.data.status).toBe('pending');
      const pay = await request('POST', u(`/registrations/${group.body.data.id}/checkout`), undefined, A.token);
      const { rows: lines } = await adminPool.query(`SELECT quantity, unit_price FROM fin_order_items WHERE order_id = $1`, [pay.body.data.order_id]);
      expect(lines).toEqual([expect.objectContaining({ quantity: 2, unit_price: 2500 })]);
      await request('PUT', u(`/registrations/${group.body.data.id}/cancel`), undefined, A.token);
      // A plan without event admission admits nobody.
      await adminPool.query('UPDATE mbr_plans SET includes_event_admission = false WHERE id = $1', [plan]);
      const notIncluded = await request('POST', u(`/${PAID_EVENT_ID}/register`), { customer_id: A.customerIds[3] }, A.token);
      expect(notIncluded.body.data.status).toBe('pending');
      expect(notIncluded.body.data.member_enrollment_id).toBeNull();
      await request('PUT', u(`/registrations/${notIncluded.body.data.id}/cancel`), undefined, A.token);
      await adminPool.query('DELETE FROM mbr_enrollments WHERE id = $1', [enrollment]);
      await adminPool.query('DELETE FROM mbr_plans WHERE id = $1', [plan]);
    });

    it('a promo code applies to the event line; cancelling refunds what was paid', async () => {
      await adminPool.query(
        `INSERT INTO prm_promotions (business_id, name, type, value, promo_code, status) VALUES ($1, 'Events 10%', 'discount_percentage', 10, 'EVENTS10', 'active')`, [A.id]);
      const reg = await request('POST', u(`/${PAID_EVENT_ID}/register`), { customer_id: A.customerIds[2], group_size: 2, pay_at: 'reception' }, A.token);
      const pay = await request('POST', u(`/registrations/${reg.body.data.id}/checkout`), undefined, A.token);
      const orderId = pay.body.data.order_id as string;
      await checkout.applyPromoCode(orderId, A.id, 'EVENTS10');
      const { rows: line } = await adminPool.query(`SELECT discount_amount FROM fin_order_items WHERE order_id = $1 AND item_type = 'event'`, [orderId]);
      expect(line[0].discount_amount).toBe(500); // 10% of 2 × 2500
      await checkout.completeOrder(orderId, A.id, { paymentMethod: 'cash', checkedOutBy: A.ownerId });
      const paid = await customerEvents.markRegistrationPaid(reg.body.data.id);
      expect(paid.status).toBe('confirmed');
      expect(paid.amount_paid).toBeGreaterThan(0);
      // Staff cancelling refund through the same path as a customer (stage 5a).
      const out = await request('PUT', u(`/registrations/${reg.body.data.id}/cancel`), undefined, A.token);
      expect(out.statusCode).toBe(200);
      expect(out.body.data.status).toBe('cancelled');
      expect(out.body.data.refund?.amount).toBe(paid.amount_paid);
      expect(out.body.data.refund_amount).toBe(paid.amount_paid);
    });

    it('who can register: a customer who may not is told why; staff can still register them', async () => {
      const membersOnly = await makePublished({ title: 'Members Evening', who_can_register: 'members' });
      const email = 'events-test-biz-newcomer@example.com';
      const newcomer = (await adminPool.query(
        `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
         VALUES ($1, $2, $3, 'New', 'Comer', 'EVENTS-TEST-BIZ-NEW')
         ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`, [A.id, TENANT_ID, email])).rows[0].id as string;
      const userId = (await adminPool.query(
        `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
         VALUES ($1, $2, $3, 'New', 'Comer', 'hashed', 'customer', 'active', 'customer')
         ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`,
        [TENANT_ID, A.id, email])).rows[0].id as string;
      const customerToken = authService.generateAccessToken(userId, TENANT_ID, 'customer', []);
      const refused = await request('POST', u(`/${membersOnly}/register`), { customer_id: newcomer }, customerToken);
      expect(refused.statusCode).toBe(403);
      expect(refused.body.code).toBe('MEMBERS_ONLY');
      const shown = await request('GET', `/api/v1/events/customer/events/${membersOnly}?business_id=${A.id}`, undefined, customerToken);
      expect(shown.body.data.can_register).toBe(false);
      expect(shown.body.data.cannot_register_reason).toMatch(/members/i);
      const byStaff = await request('POST', u(`/${membersOnly}/register`), { customer_id: newcomer }, A.token);
      expect(byStaff.statusCode).toBe(201);
      // First-time customers only: a customer with an earlier purchase there may not register themselves.
      const firstTime = await makePublished({ title: 'Taster Session', who_can_register: 'first_time' });
      const open = await request('POST', u(`/${firstTime}/register`), { customer_id: newcomer }, customerToken);
      expect(open.statusCode).toBe(201);
      await request('PUT', u(`/registrations/${open.body.data.id}/cancel`), undefined, A.token);
      await adminPool.query(
        `INSERT INTO fin_orders (business_id, customer_id, status, subtotal, total_amount)
         VALUES ($1, $2, 'completed', 1000, 1000)`, [A.id, newcomer]);
      const notFirst = await request('POST', u(`/${firstTime}/register`), { customer_id: newcomer }, customerToken);
      expect(notFirst.statusCode).toBe(403);
      expect(notFirst.body.code).toBe('FIRST_TIME_ONLY');
    });

    it('refuses the same person twice', async () => {
      const { statusCode } = await request('POST', u(`/${EVENT_ID}/register`), { customer_id: A.customerIds[0] }, A.token);
      expect(statusCode).toBeGreaterThanOrEqual(400);
      expect(statusCode).toBeLessThan(500);
    });

    it('lists registrations', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}/registrations`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.length).toBe(1);
      expect(body.data[0].first_name).toBe('Event');
    });

    it('enforces capacity: the person after the last place goes on the waiting list', async () => {
      const tinyId = await makePublished({ title: 'Tiny Event', capacity: 1 });
      const first = await request('POST', u(`/${tinyId}/register`), { customer_id: A.customerIds[0] }, A.token);
      expect(first.statusCode).toBe(201);
      const { statusCode, body } = await request('POST', u(`/${tinyId}/register`), { customer_id: A.customerIds[1] }, A.token);
      expect(statusCode).toBe(202);
      expect(body.data.waitlisted).toBe(true);
      const waiting = await request('GET', u(`/${tinyId}/waitlist`), undefined, A.token);
      expect(waiting.body.data.length).toBe(1);
      expect(waiting.body.data[0].customer_id).toBe(A.customerIds[1]);
    });

    it('counts places by group size', async () => {
      const id = await makePublished({ title: 'Group Event', capacity: 3 });
      const group = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[0], group_size: 2 }, A.token);
      expect(group.statusCode).toBe(201);
      const tooBig = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[1], group_size: 2 }, A.token);
      expect(tooBig.statusCode).toBe(202);
      const one = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[2], group_size: 1 }, A.token);
      expect(one.statusCode).toBe(201);
      const event = await request('GET', u(`/${id}`), undefined, A.token);
      expect(event.body.data.registered).toBe(3);
      expect((await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[3], group_size: 0 }, A.token)).statusCode).toBe(400);
    });

    it('capacity null means no limit', async () => {
      const created = await makeEvent({ title: 'Open Door Event', capacity: null });
      expect(created.statusCode).toBe(201);
      expect(created.body.data.capacity).toBeNull();
      const id = created.body.data.id;
      expect((await request('PUT', u(`/${id}/publish`), undefined, A.token)).statusCode).toBe(200);
      for (const customerId of A.customerIds.slice(0, 3)) {
        const { statusCode, body } = await request('POST', u(`/${id}/register`), { customer_id: customerId, group_size: 20 }, A.token);
        expect(statusCode).toBe(201);
        expect(body.data.status).toBe('confirmed');
      }
      const event = await request('GET', u(`/${id}`), undefined, A.token);
      expect(event.body.data.registered).toBe(60);
      expect(event.body.data.capacity).toBeNull();
      // An event made without a capacity has no limit either.
      const unset = await makeEvent({ title: 'No Capacity Given' });
      expect(unset.body.data.capacity).toBeNull();
    });
  });

  describe('Events without registration', () => {
    it('staff add a person at the door; they are checked in when the event checks in', async () => {
      const id = await makePublished({ title: 'Open Run', registration_required: false, check_in_required: true });
      const { statusCode, body } = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[0], source: 'door' }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.source).toBe('door');
      expect(body.data.status).toBe('confirmed');
      expect(body.data.checked_in_at).toBeTruthy();
      const event = await request('GET', u(`/${id}`), undefined, A.token);
      expect(event.body.data.checked_in).toBe(1);
    });

    it('a door person is not checked in when the event does not check in', async () => {
      const id = await makePublished({ title: 'Open Park Run', registration_required: false });
      const { statusCode, body } = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[0], source: 'door' }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.source).toBe('door');
      expect(body.data.checked_in_at).toBeNull();
    });

    it('sets and clears a headcount', async () => {
      const id = await makePublished({ title: 'Counted Run', registration_required: false });
      const set = await request('PUT', u(`/${id}/headcount`), { headcount: 42 }, A.token);
      expect(set.statusCode).toBe(200);
      expect(set.body.data.headcount).toBe(42);
      expect((await request('PUT', u(`/${id}/headcount`), { headcount: -1 }, A.token)).statusCode).toBe(400);
      expect((await request('PUT', u(`/${id}/headcount`), { headcount: 1.5 }, A.token)).statusCode).toBe(400);
      const cleared = await request('PUT', u(`/${id}/headcount`), { headcount: null }, A.token);
      expect(cleared.body.data.headcount).toBeNull();
      // Another business cannot set it.
      expect((await request('PUT', u(`/${id}/headcount`, B), { headcount: 5 }, B.token)).statusCode).toBe(404);
    });
  });

  describe('Check-in setting', () => {
    const checkIn = async (fields: Record<string, unknown>) => {
      const { statusCode, body } = await makeEvent(fields);
      return { statusCode, checkIn: body.data?.check_in_required, body };
    };

    it('starts on when registration is required', async () => {
      expect((await checkIn({ registration_required: true })).checkIn).toBe(true);
      expect((await checkIn({})).checkIn).toBe(true);
    });

    it('starts on when payment is required, even without registration', async () => {
      expect((await checkIn({ registration_required: false, is_free: false })).checkIn).toBe(true);
    });

    it('starts off for a free event without registration', async () => {
      expect((await checkIn({ registration_required: false, is_free: true })).checkIn).toBe(false);
    });

    it('can be set on or off by hand for a free event', async () => {
      expect((await checkIn({ registration_required: true, check_in_required: false })).checkIn).toBe(false);
      expect((await checkIn({ registration_required: false, check_in_required: true })).checkIn).toBe(true);
    });

    it('refuses a paid event without check-in', async () => {
      const created = await checkIn({ is_free: false, check_in_required: false });
      expect(created.statusCode).toBe(400);
      // ... also when an event is changed to paid with check-in off.
      const free = await makeEvent({ registration_required: false });
      expect(free.body.data.check_in_required).toBe(false);
      const changed = await request('PUT', u(`/${free.body.data.id}`), { is_free: false, check_in_required: false }, A.token);
      expect(changed.statusCode).toBe(400);
      const autoOn = await request('PUT', u(`/${free.body.data.id}`), { is_free: false }, A.token);
      expect(autoOn.statusCode).toBe(200);
      expect(autoOn.body.data.check_in_required).toBe(true);
    });
    it('keeps a check-in set by hand when other details change', async () => {
      const made = await makeEvent({ registration_required: true, check_in_required: false });
      const id = made.body.data.id;
      const renamed = await request('PUT', u(`/${id}`), { title: 'Renamed, still no check-in', capacity: 20 }, A.token);
      expect(renamed.statusCode).toBe(200);
      expect(renamed.body.data.check_in_required).toBe(false);
    });
    it('follows registration again when registration is changed', async () => {
      const id = (await makeEvent({ registration_required: true })).body.data.id;
      const open = await request('PUT', u(`/${id}`), { registration_required: false }, A.token);
      expect(open.body.data.registration_required).toBe(false);
      expect(open.body.data.check_in_required).toBe(false);
      const closed = await request('PUT', u(`/${id}`), { registration_required: true }, A.token);
      expect(closed.body.data.check_in_required).toBe(true);
    });
    it('refuses turning check-in off on a paid event', async () => {
      const id = (await makeEvent({ is_free: false })).body.data.id;
      const off = await request('PUT', u(`/${id}`), { check_in_required: false }, A.token);
      expect(off.statusCode).toBe(400);
      expect((await request('GET', u(`/${id}`), undefined, A.token)).body.data.check_in_required).toBe(true);
    });
    it('staff check a registered person in from the list of who is coming', async () => {
      const id = await makePublished({ title: 'Check-in From List', registration_required: true });
      const reg = await request('POST', u(`/${id}/register`), { customer_id: A.customerIds[1] }, A.token);
      expect(reg.statusCode).toBe(201);
      expect(reg.body.data.checked_in_at).toBeNull();
      const checked = await request('PUT', u(`/registrations/${reg.body.data.id}/check-in`), undefined, A.token);
      expect(checked.statusCode).toBe(200);
      expect(checked.body.data.checked_in_at).toBeTruthy();
      const event = await request('GET', u(`/${id}`), undefined, A.token);
      expect(event.body.data.checked_in).toBe(1);
      expect(event.body.data.registered).toBe(1);
    });
  });

  describe('Staff and resources', () => {
    it('takes at most as many people as its room holds, and never no limit in a room', async () => {
      // The Studio room holds 15.
      const noLimit = await makeEvent({ title: 'No limit in a room', resource_ids: [A.resourceId] });
      expect(noLimit.statusCode).toBe(400);
      expect(noLimit.body.error).toContain('Studio room holds 15');
      expect((await makeEvent({ title: 'Too many', capacity: 16, resource_ids: [A.resourceId] })).statusCode).toBe(400);
      const fits = await makeEvent({ title: 'Fits', capacity: 15, resource_ids: [A.resourceId] });
      expect(fits.statusCode).toBe(201);
      // Raising it above the room, or taking the limit off, is refused; a smaller number is fine.
      const id = fits.body.data.id;
      expect((await request('PUT', u(`/${id}`), { capacity: 20 }, A.token)).statusCode).toBe(400);
      expect((await request('PUT', u(`/${id}`), { capacity: null }, A.token)).statusCode).toBe(400);
      expect((await request('PUT', u(`/${id}`), { capacity: 8 }, A.token)).statusCode).toBe(200);
      // Without the room, no limit is allowed again.
      const free = await request('PUT', u(`/${id}`), { resource_ids: [], capacity: null }, A.token);
      expect(free.statusCode).toBe(200);
      expect(free.body.data.capacity).toBeNull();
      // Adding the room back to a no-limit event is refused until it has a capacity.
      expect((await request('PUT', u(`/${id}`), { resource_ids: [A.resourceId] }, A.token)).statusCode).toBe(400);
    });

    it('with several resources, is limited by the one that holds the most', async () => {
      const speaker = (await adminPool.query(
        `INSERT INTO res_resources (tenant_id, business_id, name, capacity) VALUES ($1, $2, 'Speaker', 1) RETURNING id`, [TENANT_ID, A.id])).rows[0].id;
      const both = await makeEvent({ title: 'Room and speaker', capacity: 15, resource_ids: [A.resourceId, speaker] });
      expect(both.statusCode).toBe(201);
      expect((await makeEvent({ title: 'Speaker only', capacity: 2, resource_ids: [speaker] })).statusCode).toBe(400);
    });

    it('saves staff and resources of the business and returns them', async () => {
      const { statusCode, body } = await makeEvent({
        title: 'Staffed Event', capacity: 12,
        staff: [{ user_id: A.staffId, role: 'lead' }, { user_id: A.ownerId, role: 'assistant' }],
        resource_ids: [A.resourceId],
      });
      expect(statusCode).toBe(201);
      expect(body.data.staff.map((s: any) => s.user_id).sort()).toEqual([A.staffId, A.ownerId].sort());
      expect(body.data.staff.find((s: any) => s.user_id === A.staffId).role).toBe('lead');
      expect(body.data.staff.find((s: any) => s.user_id === A.ownerId).role).toBe('assistant');
      expect(body.data.resources).toEqual([{ resource_id: A.resourceId, name: 'Studio room' }]);

      const read = await request('GET', u(`/${body.data.id}`), undefined, A.token);
      expect(read.body.data.staff).toHaveLength(2);
      const byStaff = await request('GET', u(`/?staff_id=${A.staffId}`), undefined, A.token);
      expect(byStaff.body.data.some((e: any) => e.id === body.data.id)).toBe(true);

      // Saving again replaces them.
      const changed = await request('PUT', u(`/${body.data.id}`), { staff: [{ user_id: A.staffId }], resource_ids: [] }, A.token);
      expect(changed.statusCode).toBe(200);
      expect(changed.body.data.staff).toHaveLength(1);
      expect(changed.body.data.staff[0].role).toBe('lead');
      expect(changed.body.data.resources).toEqual([]);
    });

    it('refuses a staff member of another business', async () => {
      const created = await makeEvent({ staff: [{ user_id: B.staffId }] });
      expect(created.statusCode).toBe(400);
      const ok = await makeEvent({ title: 'Plain Event' });
      const changed = await request('PUT', u(`/${ok.body.data.id}`), { staff: [{ user_id: B.staffId }] }, A.token);
      expect(changed.statusCode).toBe(400);
    });

    it('refuses a resource of another business', async () => {
      expect((await makeEvent({ resource_ids: [B.resourceId] })).statusCode).toBe(400);
      const ok = await makeEvent({ title: 'Plain Event 2' });
      const changed = await request('PUT', u(`/${ok.body.data.id}`), { resource_ids: [B.resourceId] }, A.token);
      expect(changed.statusCode).toBe(400);
    });
  });

  describe("Another business's staff", () => {
    it('get 404 for the event, and 403 when they name the other business', async () => {
      expect((await request('GET', u(`/${EVENT_ID}`, B), undefined, B.token)).statusCode).toBe(404);
      expect((await request('PUT', u(`/${EVENT_ID}`, B), { description: 'x' }, B.token)).statusCode).toBe(404);
      expect((await request('PUT', u(`/${EVENT_ID}/publish`, B), undefined, B.token)).statusCode).toBe(404);
      expect((await request('DELETE', u(`/${EVENT_ID}`, B), undefined, B.token)).statusCode).toBe(404);
      // Naming business A with a business B login is refused outright.
      expect((await request('GET', u(`/${EVENT_ID}`, A), undefined, B.token)).statusCode).toBe(403);
    });

    it('get 404 for its registrations', async () => {
      expect((await request('GET', u(`/${EVENT_ID}/registrations`, B), undefined, B.token)).statusCode).toBe(404);
      expect((await request('PUT', u(`/registrations/${REG_ID}/cancel`, B), undefined, B.token)).statusCode).toBe(404);
      expect((await request('PUT', u(`/registrations/${REG_ID}/check-in`, B), undefined, B.token)).statusCode).toBe(404);
      expect((await request('POST', u(`/${EVENT_ID}/register`, B), { customer_id: B.customerIds[0] }, B.token)).statusCode).toBe(404);
    });

    it('get 404 for its categories', async () => {
      expect((await request('PUT', u(`/categories/${CATEGORY_ID}`, B), { name: 'Stolen' }, B.token)).statusCode).toBe(404);
      const list = await request('GET', u('/categories', B), undefined, B.token);
      expect(list.body.data.some((c: any) => c.id === CATEGORY_ID)).toBe(false);
    });

    it("do not see its events in their list", async () => {
      const own = await makeEvent({ title: 'Business B Event' }, B);
      expect(own.statusCode).toBe(201);
      const listB = await request('GET', u('/?limit=200', B), undefined, B.token);
      const idsB = listB.body.data.map((e: any) => e.id);
      expect(idsB).toContain(own.body.data.id);
      expect(idsB).not.toContain(EVENT_ID);
      expect(listB.body.data.every((e: any) => e.business_id === B.id)).toBe(true);
      const listA = await request('GET', u('/?limit=200'), undefined, A.token);
      expect(listA.body.data.map((e: any) => e.id)).not.toContain(own.body.data.id);
    });

    it("cannot register a customer of one business at an event of the other", async () => {
      const { statusCode } = await request('POST', u(`/${EVENT_ID}/register`), { customer_id: B.customerIds[0] }, A.token);
      expect(statusCode).toBe(404);
    });
  });

  describe('Check-In', () => {
    it('checks in by reference number', async () => {
      const { body: regBody } = await request('GET', u(`/${EVENT_ID}/registrations`), undefined, A.token);
      const ref = regBody.data[0].reference_number;
      const { statusCode, body } = await request('POST', u(`/${EVENT_ID}/check-in/qr`), { reference_number: ref }, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.checked_in_at).toBeTruthy();
    });

    it('cannot check in twice', async () => {
      const { body: regBody } = await request('GET', u(`/${EVENT_ID}/registrations`), undefined, A.token);
      const ref = regBody.data[0].reference_number;
      const { statusCode } = await request('POST', u(`/${EVENT_ID}/check-in/qr`), { reference_number: ref }, A.token);
      expect(statusCode).toBe(404); // already checked in
    });

    it('gets attendee list', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}/attendees`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.length).toBeGreaterThanOrEqual(1);
      expect(body.data[0].checked_in_at).toBeTruthy();
    });
  });

  describe('Communications', () => {
    it('sends an ad-hoc message', async () => {
      const { statusCode, body } = await request('POST', u(`/${EVENT_ID}/communications`), {
        subject: 'Important Update', content: 'Please bring a towel!',
      }, A.token);
      expect(statusCode).toBe(201);
      expect(body.data.subject).toBe('Important Update');
    });

    it('gets communication history', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}/communications`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Reports', () => {
    it('gets event report', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}/reports`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data).toHaveProperty('registrations');
      expect(body.data).toHaveProperty('attendanceRate');
      expect(body.data).toHaveProperty('revenue');
      expect(body.data).toHaveProperty('capacityUtilization');
    });

    it('exports attendee list', async () => {
      const { statusCode, body } = await request('GET', u(`/${EVENT_ID}/attendees/export`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data).toHaveProperty('headers');
      expect(body.data).toHaveProperty('rows');
      expect(body.data.totalRows).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Cancellation', () => {
    it('cancels a registration', async () => {
      const { statusCode, body } = await request('PUT', u(`/registrations/${REG_ID}/cancel`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.status).toBe('cancelled');
    });

    it('shows what cancelling an event will do, then cancels it', async () => {
      const preview = await request('GET', u(`/${EVENT_ID}/cancel-preview`), undefined, A.token);
      expect(preview.statusCode).toBe(200);
      expect(preview.body.data.registrations).toBe(0);
      const { statusCode, body } = await request('PUT', u(`/${EVENT_ID}/cancel`), undefined, A.token);
      expect(statusCode).toBe(200);
      expect(body.data.status).toBe('cancelled');
    });
  });
});
