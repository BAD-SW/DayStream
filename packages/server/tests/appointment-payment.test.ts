import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';

// Update payment on a saved appointment (spec 51, gap 22): card to card, card to a package, a package
// to a card or bank account; refused once paid, while Checkout is open, for a walk-in, or with
// another customer's card; each change in the appointment's history.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const STAFF_ID = '00000000-0000-0000-0000-000000000010';
let BUSINESS_ID = '';
let SERVICE_ID = '';
let VARIANT_ID = '';
let CUSTOMER_ID = '';
let OTHER_CUSTOMER_ID = '';
let CARD_A = '';
let CARD_B = '';
let BANK = '';
let OTHER_CARD = '';
let PURCHASE_ID = '';
let PACKAGE_ITEM_ID = '';
let token = '';

function request(method: string, path: string, body?: unknown): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          server.close();
          try { resolve({ statusCode: res.statusCode!, body: JSON.parse(text) }); } catch { resolve({ statusCode: res.statusCode!, body: text }); }
        });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      if (data) req.write(data);
      req.end();
    });
  });
}

let bookingSeq = 0;
async function makeBooking(opts: { customerId?: string | null; card?: string | null; daysAhead?: number } = {}): Promise<string> {
  bookingSeq += 1;
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + (opts.daysAhead ?? 5));
  start.setUTCHours(9 + bookingSeq, 0, 0, 0);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const customerId = opts.customerId === undefined ? CUSTOMER_ID : opts.customerId;
  const { rows } = await adminPool.query(
    `INSERT INTO apt_bookings (business_id, customer_id, walk_in_name, service_id, variant_id, staff_id, start_time, end_time,
                               status, booking_reference, booking_type, price, payment_method_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', $9, 'individual', 5000, $10) RETURNING id`,
    [BUSINESS_ID, customerId, customerId ? null : 'Walk-in', SERVICE_ID, VARIANT_ID, STAFF_ID, start, end,
      `AP-${Date.now()}-${bookingSeq}`, opts.card === undefined ? CARD_A : opts.card],
  );
  return rows[0].id;
}

async function card(customerId: string, type: 'card' | 'bank_draw', last4: string): Promise<string> {
  const { rows } = await adminPool.query(
    `INSERT INTO pay_payment_methods (tenant_id, owner_level, business_id, customer_id, method_type, provider, provider_token, display_brand, display_last4)
     VALUES ($1, 'customer', $2, $3, $4, 'stripe', $5, $6, $7) RETURNING id`,
    [TENANT_ID, BUSINESS_ID, customerId, type, `pm_test_${last4}_${Date.now()}`, type === 'card' ? 'Visa' : 'SEPA Direct Debit', last4],
  );
  return rows[0].id;
}

const url = (id: string) => `/api/v1/bookings/${id}/payment?business_id=${BUSINESS_ID}`;

describe('Update payment on a saved appointment', () => {
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));
  beforeAll(async () => {
    const { rows: biz } = await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, 'Appointment Payment Test', 'appointment-payment-test', 'active')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID]);
    BUSINESS_ID = biz[0].id;
    await adminPool.query('DELETE FROM pay_benefit_uses WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM fin_orders WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM apt_bookings WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM pkg_purchases WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM pkg_packages WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query(`DELETE FROM pay_payment_methods WHERE business_id = $1`, [BUSINESS_ID]);
    await adminPool.query('DELETE FROM svc_services WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM svc_categories WHERE business_id = $1', [BUSINESS_ID]);

    const { rows: cat } = await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Payment Test') RETURNING id`, [BUSINESS_ID]);
    const { rows: svc } = await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, booking_type, max_capacity, payment_rule, created_by)
       VALUES ($1, $2, 'Payment Test Massage', 'payment-test-massage', 'active', 60, 'individual', 1, 'card_required', $3) RETURNING id`,
      [BUSINESS_ID, cat[0].id, STAFF_ID]);
    SERVICE_ID = svc[0].id;
    const { rows: v } = await adminPool.query(
      `INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 5000, 'active') RETURNING id`, [SERVICE_ID]);
    VARIANT_ID = v[0].id;

    const customer = async (ref: string, email: string) => (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name, created_by)
       VALUES ($1, $2, $3, $4, 'Pay', $3, $5)
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = 'Pay' RETURNING id`,
      [TENANT_ID, BUSINESS_ID, ref, email, STAFF_ID])).rows[0].id as string;
    CUSTOMER_ID = await customer('CUST-AP01', 'appointment-payment-1@example.com');
    OTHER_CUSTOMER_ID = await customer('CUST-AP02', 'appointment-payment-2@example.com');
    CARD_A = await card(CUSTOMER_ID, 'card', '4242');
    CARD_B = await card(CUSTOMER_ID, 'card', '5555');
    BANK = await card(CUSTOMER_ID, 'bank_draw', '3000');
    OTHER_CARD = await card(OTHER_CUSTOMER_ID, 'card', '1111');

    const { rows: pkg } = await adminPool.query(
      `INSERT INTO pkg_packages (business_id, name, price, status) VALUES ($1, 'Five Massages', 20000, 'active') RETURNING id`, [BUSINESS_ID]);
    const { rows: item } = await adminPool.query(
      `INSERT INTO pkg_package_items (package_id, item_type, service_id, quantity) VALUES ($1, 'service', $2, 5) RETURNING id`, [pkg[0].id, SERVICE_ID]);
    PACKAGE_ITEM_ID = item[0].id;
    const { rows: purchase } = await adminPool.query(
      `INSERT INTO pkg_purchases (package_id, business_id, customer_id, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [pkg[0].id, BUSINESS_ID, CUSTOMER_ID]);
    PURCHASE_ID = purchase[0].id;

    token = authService.generateAccessToken('00000000-0000-0000-0000-000000000021', TENANT_ID, 'business_owner',
      ['services:*', 'customers:*', 'bookings:*', 'staff:*', 'settings:*']);
  });

  it('shows the card held and that it can change', async () => {
    const id = await makeBooking();
    const { statusCode, body } = await request('GET', url(id));
    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject({ kind: 'card', payment_method_id: CARD_A, last4: '4242', can_change: true, rule: 'card_required' });
  });

  it('changes card to card and records it in the history', async () => {
    const id = await makeBooking();
    const { statusCode, body } = await request('PUT', url(id), { payment_method_id: CARD_B });
    expect(statusCode).toBe(200);
    expect(body.data).toMatchObject({ kind: 'card', payment_method_id: CARD_B, last4: '5555' });
    const history = await request('GET', `/api/v1/bookings/${id}/history?business_id=${BUSINESS_ID}`);
    const lines: string[] = history.body.data.flatMap((e: { lines: string[] }) => e.lines);
    expect(lines.some((l) => l.includes('Payment') && l.includes('4242') && l.includes('5555'))).toBe(true);
  });

  it('changes card to a package (the card let go), then the package to a bank account (the use given back)', async () => {
    const id = await makeBooking();
    const benefit = { kind: 'package', source_id: PURCHASE_ID, item_id: PACKAGE_ITEM_ID };
    const toPackage = await request('PUT', url(id), { benefit });
    expect(toPackage.statusCode).toBe(200);
    expect(toPackage.body.data).toMatchObject({ kind: 'package', benefit, benefit_name: 'Five Massages', payment_method_id: null });
    const { rows: held } = await adminPool.query(`SELECT payment_method_id FROM apt_bookings WHERE id = $1`, [id]);
    expect(held[0].payment_method_id).toBeNull();

    const toBank = await request('PUT', url(id), { payment_method_id: BANK });
    expect(toBank.statusCode).toBe(200);
    expect(toBank.body.data).toMatchObject({ kind: 'bank', payment_method_id: BANK, benefit: null });
    const { rows: uses } = await adminPool.query(`SELECT status FROM pay_benefit_uses WHERE booking_id = $1`, [id]);
    expect(uses.every((u: { status: string }) => u.status === 'released')).toBe(true);
  });

  it("refuses another customer's card", async () => {
    const id = await makeBooking();
    const { statusCode } = await request('PUT', url(id), { payment_method_id: OTHER_CARD });
    expect(statusCode).toBe(400);
    const { rows } = await adminPool.query(`SELECT payment_method_id FROM apt_bookings WHERE id = $1`, [id]);
    expect(rows[0].payment_method_id).toBe(CARD_A);
  });

  it('is not offered once the appointment is paid', async () => {
    const id = await makeBooking();
    await adminPool.query(
      `INSERT INTO fin_orders (business_id, customer_id, booking_id, status, total_amount, payment_method, completed_at)
       VALUES ($1, $2, $3, 'completed', 5000, 'card', NOW())`, [BUSINESS_ID, CUSTOMER_ID, id]);
    const view = await request('GET', url(id));
    expect(view.body.data.can_change).toBe(false);
    expect(view.body.data.reason).toMatch(/already paid/i);
    const change = await request('PUT', url(id), { payment_method_id: CARD_B });
    expect(change.statusCode).toBe(409);
  });

  it('is not offered while Checkout is open', async () => {
    const id = await makeBooking();
    await adminPool.query(
      `INSERT INTO fin_orders (business_id, customer_id, booking_id, status, total_amount) VALUES ($1, $2, $3, 'open', 5000)`,
      [BUSINESS_ID, CUSTOMER_ID, id]);
    const view = await request('GET', url(id));
    expect(view.body.data).toMatchObject({ can_change: false });
    expect(view.body.data.reason).toMatch(/Checkout is open/);
  });

  it('is not offered for a walk-in', async () => {
    const id = await makeBooking({ customerId: null, card: null });
    const view = await request('GET', url(id));
    expect(view.body.data).toMatchObject({ kind: 'none', can_change: false });
  });

  it('needs exactly one choice', async () => {
    const id = await makeBooking();
    const both = await request('PUT', url(id), { payment_method_id: CARD_B, benefit: { kind: 'package', source_id: PURCHASE_ID, item_id: PACKAGE_ITEM_ID } });
    expect(both.statusCode).toBe(400);
    const none = await request('PUT', url(id), {});
    expect(none.statusCode).toBe(400);
  });
});
