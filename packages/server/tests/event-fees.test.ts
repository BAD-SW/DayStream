import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import * as checkout from '../src/services/checkout.service';
import { resetBusinessData } from './helpers/test-business';
import { removeTestData } from './helpers/cleanup';
import { cancelOwnRegistration } from '../src/services/customer-events.service';
import { setCancelSettings } from '../src/services/customer-cancellation.service';

// Part 5c (spec 51, gap 6; criterion 19; design 6.10): late-cancel and no-show fees set on each event.
// Owner's example: a $50 fee and a $20 late-cancel fee: a late cancellation is refunded $30; a no-show
// who paid the $50 is only marked; the no-show fee is for someone who paid nothing up front.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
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
const u = (path: string) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${BUSINESS_ID}`;

async function customer() {
  N += 1;
  return (await adminPool.query(
    `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
     VALUES ($1, $2, $3, $4, 'Fees', $5) RETURNING id`,
    [BUSINESS_ID, TENANT_ID, `efe-${N}@example.test`, `Efe${N}`, `EFE-${String(N).padStart(4, '0')}`],
  )).rows[0].id as string;
}

/** An event of the test business: €50 (or free), with a €20 late-cancel fee from 24 hours before and a €15 no-show fee (charged at reservation unless said). */
async function event(opts: { startsIn?: string; free?: boolean; rule?: string; checkIn?: boolean; endsIn?: string } = {}) {
  const startsIn = opts.startsIn ?? '2 hours';
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status,
                             is_free, fee_cents, payment_rule, check_in_required, late_cancel_fee_cents, late_cancel_hours, no_show_fee_cents, created_by)
     VALUES ($1, $2, 'outside', 'EFE Park', 'Fees Test', 'efe-' || floor(random() * 1e9)::text,
             NOW() + $3::interval, NOW() + COALESCE($4::interval, $3::interval + INTERVAL '2 hours'), 20, 'published', $5, $6, $7, $8, 2000, 24, 1500, $9)
     RETURNING id`,
    [TENANT_ID, BUSINESS_ID, startsIn, opts.endsIn ?? null, !!opts.free, opts.free ? null : 5000, opts.rule ?? 'charge_at_booking', opts.checkIn ?? true, OWNER_ID],
  )).rows[0].id as string;
}

/** A registration paid in cash at Checkout. */
async function paidRegistration(ev: string) {
  const reg = await request('POST', u(`/${ev}/register`), { customer_id: await customer() }, TOKEN);
  const open = await request('POST', u(`/registrations/${reg.body.data.id}/checkout`), {}, TOKEN);
  await checkout.completeOrder(open.body.data.order_id, BUSINESS_ID, { paymentMethod: 'cash', checkedOutBy: OWNER_ID });
  return { id: reg.body.data.id as string, orderId: open.body.data.order_id as string };
}

describe('Late-cancel and no-show fees (spec 51, gap 6, part 5c)', () => {
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));
  beforeAll(async () => {
    BUSINESS_ID = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency) VALUES ($1, 'Event Fees Biz', 'event-fees-biz', 'active', 'Europe/Madrid', 'EUR')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    await resetBusinessData(BUSINESS_ID);
    await adminPool.query('SELECT seed_chart_of_accounts($1)', [BUSINESS_ID]).catch(() => undefined);
    await adminPool.query(
      `INSERT INTO pay_processor_connections (tenant_id, business_id, owner_level, provider, status) VALUES ($1, $2, 'business', 'mock', 'active')
       ON CONFLICT DO NOTHING`, [TENANT_ID, BUSINESS_ID]);
    OWNER_ID = (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'efe-owner@example.com', 'Owner', 'Fees', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BUSINESS_ID])).rows[0].id;
    TOKEN = authService.generateAccessToken(OWNER_ID, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*', 'settings:*']);
  });

  it('the fees are for paid events: a late-cancel fee needs its hours; the no-show fee needs Taken but not charged', async () => {
    const start = new Date(Date.now() + 4 * 86400000);
    const base = { title: 'Fee Settings', place_kind: 'outside', place_name: 'Park', start_time: start.toISOString(), end_time: new Date(start.getTime() + 3600000).toISOString() };
    const paid = { ...base, is_free: false, fee_cents: 3000, payment_rule: 'card_required' };
    expect((await request('POST', u(''), { ...paid, late_cancel_fee_cents: 1000 }, TOKEN)).statusCode).toBe(400);
    const ok = await request('POST', u(''), { ...paid, late_cancel_fee_cents: 1000, late_cancel_hours: 48, no_show_fee_cents: 500 }, TOKEN);
    expect(ok.statusCode).toBe(201);
    expect(ok.body.data).toMatchObject({ late_cancel_fee_cents: 1000, late_cancel_hours: 48, no_show_fee_cents: 500 });
    // Charged at reservation: a late-cancel fee, no no-show fee. Not required for reservation: neither (no way to charge them).
    const charged = await request('POST', u(''), { ...paid, payment_rule: 'charge_at_booking', late_cancel_fee_cents: 1000, late_cancel_hours: 48, no_show_fee_cents: 500 }, TOKEN);
    expect(charged.body.data).toMatchObject({ late_cancel_fee_cents: 1000, no_show_fee_cents: null });
    const noCard = await request('POST', u(''), { ...paid, payment_rule: 'no_card', late_cancel_fee_cents: 1000, late_cancel_hours: 48, no_show_fee_cents: 500 }, TOKEN);
    expect(noCard.body.data).toMatchObject({ late_cancel_fee_cents: null, late_cancel_hours: null, no_show_fee_cents: null });
    // A free event has neither.
    const free = await request('POST', u(''), { ...base, late_cancel_fee_cents: 1000, late_cancel_hours: 48, no_show_fee_cents: 500 }, TOKEN);
    expect(free.body.data).toMatchObject({ late_cancel_fee_cents: null, late_cancel_hours: null, no_show_fee_cents: null });
  });

  it('a late cancellation of a paid place is refunded less the fee ($50 - $20 = $30) when staff apply it', async () => {
    const ev = await event();
    const reg = await paidRegistration(ev);
    const out = await request('PUT', u(`/registrations/${reg.id}/cancel`), { late_fee: 'apply' }, TOKEN);
    expect(out.statusCode).toBe(200);
    expect(out.body.data.refund.amount).toBe(3000);
    expect(out.body.data.late_cancel).toMatchObject({ kept: 2000, charged: 0 });
    expect((await adminPool.query('SELECT status FROM fin_orders WHERE id = $1', [reg.orderId])).rows[0].status).toBe('partially_refunded');
  });

  it('staff can waive it: a full refund', async () => {
    const reg = await paidRegistration(await event());
    const out = await request('PUT', u(`/registrations/${reg.id}/cancel`), { late_fee: 'waive' }, TOKEN);
    expect(out.body.data.refund.amount).toBe(5000);
    expect(out.body.data.late_cancel).toBeNull();
  });

  it('staff cancelling choose where the refund goes (or none), and the reason is told to the customer', async () => {
    const toCredit = await paidRegistration(await event({ startsIn: '5 days' }));
    const credit = await request('PUT', u(`/registrations/${toCredit.id}/cancel`), { refund_to: 'account_credit', reason: 'Instructor ill' }, TOKEN);
    expect(credit.body.data.refund).toMatchObject({ amount: 5000, to: 'credit' });
    const { rows: mail } = await adminPool.query(
      `SELECT data FROM apt_notification_queue WHERE type = 'event.registration_cancelled' AND recipient_id = (SELECT customer_id FROM evt_registrations WHERE id = $1)`, [toCredit.id]);
    expect(mail[0].data.reason).toBe('Instructor ill');
    const kept = await paidRegistration(await event({ startsIn: '5 days' }));
    const none = await request('PUT', u(`/registrations/${kept.id}/cancel`), { refund_to: 'none' }, TOKEN);
    expect(none.body.data.refund).toBeNull();
    expect((await adminPool.query('SELECT status FROM fin_orders WHERE id = $1', [kept.orderId])).rows[0].status).toBe('completed');
  });

  it('before the late window there is no fee', async () => {
    const reg = await paidRegistration(await event({ startsIn: '5 days' }));
    const out = await request('PUT', u(`/registrations/${reg.id}/cancel`), { late_fee: 'apply' }, TOKEN);
    expect(out.body.data.refund.amount).toBe(5000);
  });

  it('a customer cancelling late has the fee applied', async () => {
    await setCancelSettings(BUSINESS_ID, 'events', { customer_cancel_enabled: true, customer_cancel_hours: 1, cancel_refund_to: 'card' });
    const reg = await paidRegistration(await event());
    const out = await cancelOwnRegistration({ registrationId: reg.id, tenantId: TENANT_ID, userId: OWNER_ID, byCustomer: true });
    expect(out.refund?.amount).toBe(3000);
  });

  it('nothing paid: the late-cancel fee is charged to the card held, or left as an open order', async () => {
    const held = await request('POST', u(`/${await event({ rule: 'card_required' })}/register`), { customer_id: await customer(), card_capture: {} }, TOKEN);
    const charged = await request('PUT', u(`/registrations/${held.body.data.id}/cancel`), { late_fee: 'apply' }, TOKEN);
    expect(charged.body.data.late_cancel).toMatchObject({ kept: 0, charged: 2000, charge_status: 'charged' });
    const noCard = await request('POST', u(`/${await event()}/register`), { customer_id: await customer() }, TOKEN);
    const open = await request('PUT', u(`/registrations/${noCard.body.data.id}/cancel`), { late_fee: 'apply' }, TOKEN);
    expect(open.body.data.late_cancel.charge_status).toBe('unpaid');
    const { rows } = await adminPool.query(
      `SELECT o.status, oi.item_name, oi.unit_price FROM evt_registrations r JOIN fin_orders o ON o.id = r.fee_order_id JOIN fin_order_items oi ON oi.order_id = o.id WHERE r.id = $1`,
      [noCard.body.data.id]);
    expect(rows[0]).toMatchObject({ status: 'open', item_name: 'Late-Cancel Fee', unit_price: 2000 });
  });

  it('a member admitted by their membership is never charged', async () => {
    const ev = await event();
    const c = await customer();
    const plan = (await adminPool.query(`INSERT INTO mbr_plans (business_id, name, billing_frequency, price, includes_event_admission) VALUES ($1, 'EFE Plan', 'monthly', 1000, true) RETURNING id`, [BUSINESS_ID])).rows[0].id;
    await adminPool.query(
      `INSERT INTO mbr_enrollments (plan_id, business_id, customer_id, status, start_date, current_period_start, current_period_end)
       VALUES ($1, $2, $3, 'active', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE + 30)`, [plan, BUSINESS_ID, c]);
    const reg = await request('POST', u(`/${ev}/register`), { customer_id: c }, TOKEN);
    expect(reg.body.data.status).toBe('confirmed');
    const out = await request('PUT', u(`/registrations/${reg.body.data.id}/cancel`), { late_fee: 'apply' }, TOKEN);
    expect(out.body.data.late_cancel).toBeNull();
  });

  it('No-show, exactly as for an appointment: staff mark it (any time, not checked in) and choose whether to charge the fee', async () => {
    const reg = async (ev: string, status: string, opts: { orderId?: string | null; checkedIn?: boolean; card?: boolean } = {}) => {
      const c = await customer();
      const card = opts.card ? (await adminPool.query(
        `INSERT INTO pay_payment_methods (owner_level, tenant_id, business_id, customer_id, provider, provider_token, method_type, display_brand, display_last4, status, is_default)
         VALUES ('customer', $1, $2, $3, 'mock', 'mock_tok_' || floor(random() * 1e9)::text, 'card', 'Visa', '4242', 'active', true) RETURNING id`,
        [TENANT_ID, BUSINESS_ID, c])).rows[0].id : null;
      return (await adminPool.query(
        `INSERT INTO evt_registrations (event_id, customer_id, reference_number, status, group_size, order_id, checked_in_at, payment_method_id, pay_at)
         VALUES ($1, $2, 'EVT-EFE-' || floor(random() * 1e9)::text, $3, 1, $4, $5, $6, 'reception') RETURNING id`,
        [ev, c, status, opts.orderId ?? null, opts.checkedIn ? new Date().toISOString() : null, card])).rows[0].id as string;
    };
    const status = async (id: string) => (await adminPool.query('SELECT status, no_show_fee_status FROM evt_registrations WHERE id = $1', [id])).rows[0];
    // As for an appointment, staff may mark it once they decide (here while the event is running).
    const running = await event({ startsIn: '-1 hour', endsIn: '1 hour', rule: 'card_required' });
    const early = await reg(running, 'pending', { card: true });
    expect((await request('GET', u(`/registrations/${early}/no-show-preview`), undefined, TOKEN)).body.data.can_mark).toBe(true);
    const untouched = await reg(running, 'pending', { card: true });
    // Ended, a card held and nothing paid: the fee is offered with the card; charged when staff choose to.
    const ended = await event({ startsIn: '-3 hours', endsIn: '-1 hour', rule: 'card_required' });
    const held = await reg(ended, 'pending', { card: true });
    const preview = await request('GET', u(`/registrations/${held}/no-show-preview`), undefined, TOKEN);
    expect(preview.body.data).toMatchObject({ fee: 1500, can_mark: true, card: { label: 'Visa ending 4242' } });
    const charged = await request('PUT', u(`/registrations/${held}/no-show`), { charge: true }, TOKEN);
    expect(charged.statusCode).toBe(200);
    expect(charged.body.data.fee).toMatchObject({ status: 'charged', amount: 1500 });
    expect(await status(held)).toEqual({ status: 'no_show', no_show_fee_status: 'charged' });
    // Or not charged.
    const waived = await reg(ended, 'pending', { card: true });
    expect((await request('PUT', u(`/registrations/${waived}/no-show`), { charge: false }, TOKEN)).body.data.fee.status).toBe('waived');
    // Checked in: cannot be a no-show.
    const came = await reg(ended, 'pending', { checkedIn: true });
    expect((await request('PUT', u(`/registrations/${came}/no-show`), { charge: true }, TOKEN)).statusCode).toBe(409);
    // Paid up front: only marked, no fee offered.
    const order = await checkout.createOrder({ businessId: BUSINESS_ID, checkedOutBy: OWNER_ID });
    await checkout.addItem(order.id, { itemType: 'event', itemId: ended, itemName: 'Fees Test', quantity: 1, unitPrice: 5000 });
    await checkout.completeOrder(order.id, BUSINESS_ID, { paymentMethod: 'cash', checkedOutBy: OWNER_ID });
    const paid = await reg(ended, 'confirmed', { orderId: order.id });
    expect((await request('GET', u(`/registrations/${paid}/no-show-preview`), undefined, TOKEN)).body.data.fee).toBe(0);
    expect((await request('PUT', u(`/registrations/${paid}/no-show`), { charge: true }, TOKEN)).body.data.fee.status).toBe('none');
    // Another rule: no no-show fee.
    const chargedEv = await event({ startsIn: '-3 hours', endsIn: '-1 hour', rule: 'charge_at_booking' });
    const other = await reg(chargedEv, 'pending', { card: true });
    expect((await request('GET', u(`/registrations/${other}/no-show-preview`), undefined, TOKEN)).body.data.fee).toBe(0);
    // Nobody is marked without staff: the people left are still as they were.
    expect((await status(untouched)).status).toBe('pending');
  });
});
