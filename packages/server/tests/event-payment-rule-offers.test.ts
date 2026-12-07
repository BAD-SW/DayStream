import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { resetBusinessData } from './helpers/test-business';
import { removeTestData } from './helpers/cleanup';
import { addToWaitlist, promoteFromWaitlist } from '../src/services/event-waitlist.service';
import { registerForEvent } from '../src/services/event-registration.service';
import { closeStartedWaitlists } from '../src/services/event-offers.service';

// Part 5b-2 (spec 51, gap 6; criteria 18, 18a; design 6.10): the Reservation Payment Rule of a paid event,
// the waiting-list emails, and accepting or declining an offer from its personal link without logging in.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const PERMS = ['bookings:*', 'customers:*', 'settings:*'];
let BUSINESS_ID: string;
let OWNER_ID: string;
let TOKEN: string;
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
const u = (path: string, biz = BUSINESS_ID) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${biz}`;
const pub = (path: string) => `/api/v1/public/event-offers${path}`;

async function customer() {
  N += 1;
  return (await adminPool.query(
    `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
     VALUES ($1, $2, $3, $4, 'Rule', $5) RETURNING id`,
    [BUSINESS_ID, TENANT_ID, `epr-${N}@example.test`, `Epr${N}`, `EPR-${String(N).padStart(4, '0')}`],
  )).rows[0].id as string;
}

async function event(rule: 'no_card' | 'card_required' | 'charge_at_booking', opts: { capacity?: number; startsIn?: string } = {}) {
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status,
                             is_free, fee_cents, payment_rule, check_in_required, created_by)
     VALUES ($1, $2, 'outside', 'EPR Park', 'Rule Test', 'epr-' || floor(random() * 1e9)::text,
             NOW() + $3::interval, NOW() + $3::interval + INTERVAL '2 hours', $4, 'published', false, 2000, $5, true, $6)
     RETURNING id`,
    [TENANT_ID, BUSINESS_ID, opts.startsIn ?? '3 days', opts.capacity ?? 10, rule, OWNER_ID],
  )).rows[0].id as string;
}

const queued = async (type: string, customerId: string) =>
  (await adminPool.query(`SELECT data FROM apt_notification_queue WHERE type = $1 AND recipient_id = $2 ORDER BY created_at`, [type, customerId])).rows;

/** A paid event of capacity 1 with its place offered to a waiting person; their offer link's code. */
async function offerFor(rule: 'no_card' | 'card_required' | 'charge_at_booking') {
  const ev = await event(rule, { capacity: 1 });
  const first = await registerForEvent(ev, { customerId: await customer() });
  const waiting = await customer();
  const entry = await addToWaitlist(ev, waiting);
  await adminPool.query(`UPDATE evt_registrations SET status = 'cancelled' WHERE id = $1`, [first.id]);
  await promoteFromWaitlist(ev);
  const mail = await queued('event.waitlist_offer', waiting);
  const link = String(mail[mail.length - 1].data.offer_link);
  return { ev, waiting, entry, code: link.split('/event-offer/')[1] };
}

describe('Reservation Payment Rule and waiting-list offers (spec 51, gap 6, part 5b-2)', () => {
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));
  beforeAll(async () => {
    const biz = async (slug: string) => {
      const id = (await adminPool.query(
        `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency) VALUES ($1, $2, $2, 'active', 'Europe/Madrid', 'EUR')
         ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, slug])).rows[0].id as string;
      await resetBusinessData(id);
      return id;
    };
    BUSINESS_ID = await biz('event-payment-rule-biz');
    // The test business takes payments online through the test processor.
    await adminPool.query(
      `INSERT INTO pay_processor_connections (tenant_id, business_id, owner_level, provider, status) VALUES ($1, $2, 'business', 'mock', 'active')
       ON CONFLICT DO NOTHING`, [TENANT_ID, BUSINESS_ID]);
    OWNER_ID = (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'epr-owner@example.com', 'Owner', 'Rule', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BUSINESS_ID])).rows[0].id;
    TOKEN = authService.generateAccessToken(OWNER_ID, TENANT_ID, 'business_owner', PERMS);
  });

  it('the card rules need the business to take payments online', async () => {
    const start = new Date(Date.now() + 5 * 86400000);
    const body = {
      title: 'No Processor', place_kind: 'outside', place_name: 'Park', is_free: false, fee_cents: 1000, payment_rule: 'card_required',
      start_time: start.toISOString(), end_time: new Date(start.getTime() + 3600000).toISOString(),
    };
    await adminPool.query(`UPDATE pay_processor_connections SET status = 'disabled' WHERE business_id = $1`, [BUSINESS_ID]);
    const refused = await request('POST', u(''), body, TOKEN);
    await adminPool.query(`UPDATE pay_processor_connections SET status = 'active' WHERE business_id = $1`, [BUSINESS_ID]);
    expect(refused.statusCode).toBe(400);
    const ok = await request('POST', u(''), body, TOKEN);
    expect(ok.statusCode).toBe(201);
    expect(ok.body.data.payment_rule).toBe('card_required');
  });

  it('a paid event always has registration and check-in', async () => {
    const start = new Date(Date.now() + 6 * 86400000);
    const res = await request('POST', u(''), {
      title: 'Paid Door', place_kind: 'outside', place_name: 'Park', is_free: false, fee_cents: 1000, registration_required: false,
      start_time: start.toISOString(), end_time: new Date(start.getTime() + 3600000).toISOString(),
    }, TOKEN);
    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({ registration_required: true, check_in_required: true });
  });

  it('Check in with the fee unpaid: paying at Checkout checks them in; Pay now only takes the fee', async () => {
    const checkout = await import('../src/services/checkout.service');
    const ev = await event('no_card');
    for (const checkIn of [true, false]) {
      const reg = await request('POST', u(`/${ev}/register`), { customer_id: await customer() }, TOKEN);
      const open = await request('POST', u(`/registrations/${reg.body.data.id}/checkout`), { check_in: checkIn }, TOKEN);
      expect(open.statusCode).toBe(200);
      await checkout.completeOrder(open.body.data.order_id, BUSINESS_ID, { paymentMethod: 'cash', checkedOutBy: OWNER_ID });
      const { rows } = await adminPool.query('SELECT status, checked_in_at FROM evt_registrations WHERE id = $1', [reg.body.data.id]);
      expect(rows[0].status).toBe('confirmed');
      expect(rows[0].checked_in_at !== null).toBe(checkIn);
    }
  });

  it('not required: registered with the fee to pay at reception', async () => {
    const res = await request('POST', u(`/${await event('no_card')}/register`), { customer_id: await customer() }, TOKEN);
    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'pending', pay_at: 'reception', payment_method_id: null });
  });

  it('a card taken: refused without a card; with one, it is held and not charged', async () => {
    const ev = await event('card_required');
    const c = await customer();
    const none = await request('POST', u(`/${ev}/register`), { customer_id: c }, TOKEN);
    expect(none.statusCode).toBe(400);
    expect(none.body.code).toBe('CARD_REQUIRED');
    const res = await request('POST', u(`/${ev}/register`), { customer_id: c, card_capture: {} }, TOKEN);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.status).toBe('pending');
    expect(res.body.data.payment_method_id).toBeTruthy();
    expect(res.body.data.order_id).toBeNull();
  });

  it('joining the waiting list takes no card and charges nothing, and tells the person they are waiting', async () => {
    const ev = await event('card_required', { capacity: 1 });
    await request('POST', u(`/${ev}/register`), { customer_id: await customer(), card_capture: {} }, TOKEN);
    const c = await customer();
    const res = await request('POST', u(`/${ev}/register`), { customer_id: c }, TOKEN);
    expect(res.statusCode).toBe(202);
    expect(res.body.data.waitlisted).toBe(true);
    const { rows: cards } = await adminPool.query(`SELECT 1 FROM pay_payment_methods WHERE customer_id = $1`, [c]);
    expect(cards.length).toBe(0);
    const joined = await queued('event.waitlist_joined', c);
    expect(joined.length).toBe(1);
    expect(joined[0].data.waitlist_position).toBe('1');
  });

  it('charged at reservation: staff take the fee at Checkout straight away', async () => {
    const res = await request('POST', u(`/${await event('charge_at_booking')}/register`), { customer_id: await customer() }, TOKEN);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.take_payment).toBe(true);
    expect(res.body.data.status).toBe('pending');
  });

  it('an offer link shows the offer; accepting with a card holds it and takes the place', async () => {
    const { entry, code } = await offerFor('card_required');
    const view = await request('GET', pub(`/${code}`));
    expect(view.statusCode).toBe(200);
    expect(view.body.data).toMatchObject({ status: 'offered', payment_rule: 'card_required', fee_cents: 2000, charged_people: 1, group_size: 1 });
    expect((await request('POST', pub(`/${code}/accept`), {})).body.code).toBe('CARD_REQUIRED');
    const accepted = await request('POST', pub(`/${code}/accept`), { card_capture: {} });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.body.data.registration.status).toBe('pending');
    const { rows } = await adminPool.query(`SELECT payment_method_id FROM evt_registrations WHERE id = $1`, [accepted.body.data.registration.id]);
    expect(rows[0].payment_method_id).toBeTruthy();
    expect((await adminPool.query('SELECT status FROM evt_waitlist WHERE id = $1', [entry.id])).rows[0].status).toBe('confirmed');
    expect((await request('GET', pub(`/${code}`))).body.data.status).toBe('taken');
    expect((await request('POST', pub(`/${code}/accept`), { card_capture: {} })).statusCode).toBe(410);
  });

  it('a card chosen when joining the waiting list is kept, offered first, and used to accept (no new card)', async () => {
    const ev = await event('card_required', { capacity: 1 });
    const first = await request('POST', u(`/${ev}/register`), { customer_id: await customer(), card_capture: {} }, TOKEN);
    const c = await customer();
    // A saved card for the customer, chosen for them by staff.
    const card = (await adminPool.query(
      `INSERT INTO pay_payment_methods (owner_level, tenant_id, business_id, customer_id, provider, provider_token, method_type, display_brand, display_last4, status, is_default)
       VALUES ('customer', $1, $2, $3, 'mock', 'mock_tok_' || floor(random() * 1e9)::text, 'card', 'Visa', '4242', 'active', true) RETURNING id`,
      [TENANT_ID, BUSINESS_ID, c])).rows[0].id as string;
    const joined = await request('POST', u(`/${ev}/register`), { customer_id: c, payment_method_id: card }, TOKEN);
    expect(joined.statusCode).toBe(202);
    expect((await adminPool.query('SELECT payment_method_id FROM evt_waitlist WHERE id = $1', [joined.body.data.id])).rows[0].payment_method_id).toBe(card);
    await request('PUT', u(`/registrations/${first.body.data.id}/cancel`), undefined, TOKEN);
    const code = String((await queued('event.waitlist_offer', c))[0].data.offer_link).split('/event-offer/')[1];
    const view = await request('GET', pub(`/${code}`));
    expect(view.body.data.saved_cards).toEqual([{ id: card, brand: 'Visa', last4: '4242', preferred: true }]);
    const accepted = await request('POST', pub(`/${code}/accept`), { payment_method_id: card });
    expect(accepted.statusCode).toBe(201);
    expect((await adminPool.query('SELECT payment_method_id FROM evt_registrations WHERE id = $1', [accepted.body.data.registration.id])).rows[0].payment_method_id).toBe(card);
    // Another person's card is refused.
    const { code: other } = await offerFor('card_required');
    expect((await request('POST', pub(`/${other}/accept`), { payment_method_id: card })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('charged at reservation: accepting starts the card payment, and paying confirms the place', async () => {
    const { code, waiting } = await offerFor('charge_at_booking');
    const accepted = await request('POST', pub(`/${code}/accept`), {});
    expect(accepted.statusCode).toBe(201);
    expect(accepted.body.data.payment).toBeTruthy();
    const paid = await request('POST', pub(`/${code}/pay`), { provider_reference: accepted.body.data.payment.provider_reference });
    expect(paid.statusCode).toBe(200);
    expect(paid.body.data.status).toBe('confirmed');
    expect((await queued('event.registration_confirmed', waiting)).length).toBe(1);
  });

  it('no thanks gives the place to the next person', async () => {
    const ev = await event('no_card', { capacity: 1 });
    const first = await registerForEvent(ev, { customerId: await customer() });
    const a = await customer(); const b = await customer();
    await addToWaitlist(ev, a);
    const next = await addToWaitlist(ev, b);
    await adminPool.query(`UPDATE evt_registrations SET status = 'cancelled' WHERE id = $1`, [first.id]);
    await promoteFromWaitlist(ev);
    const code = String((await queued('event.waitlist_offer', a))[0].data.offer_link).split('/event-offer/')[1];
    expect((await request('POST', pub(`/${code}/decline`))).statusCode).toBe(200);
    expect((await adminPool.query('SELECT status FROM evt_waitlist WHERE id = $1', [next.id])).rows[0].status).toBe('notified');
    expect((await request('GET', pub(`/${code}`))).body.data.status).toBe('ended');
  });

  it('a link after the offer ran out says so and cannot be accepted', async () => {
    const { entry, code } = await offerFor('no_card');
    await adminPool.query(`UPDATE evt_waitlist SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [entry.id]);
    expect((await request('GET', pub(`/${code}`))).body.data.status).toBe('ended');
    expect((await request('POST', pub(`/${code}/accept`), {})).statusCode).toBe(410);
    expect((await request('GET', pub('/DSCI-0000000000000000000000ff'))).statusCode).toBe(404);
  });

  it('when an event starts its waiting list is closed and those on it are told once', async () => {
    const ev = await event('no_card', { capacity: 1, startsIn: '-5 minutes' });
    const c = await customer();
    const entry = await addToWaitlist(ev, c);
    await closeStartedWaitlists();
    await closeStartedWaitlists();
    expect((await adminPool.query('SELECT status, closed_at FROM evt_waitlist WHERE id = $1', [entry.id])).rows[0]).toMatchObject({ status: 'expired' });
    expect((await queued('event.waitlist_closed', c)).length).toBe(1);
  });
});
