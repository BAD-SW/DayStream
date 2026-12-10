import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { validateCriteria, SUPPORTED_LANGUAGES } from '@daystream/shared';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';

// Phase 43, part 4a (the Who without the language model): criteria checked against the catalog, the query built
// with parameters only, the guardrails (business, active customers, channel, address, agreement), the count by
// channel, and customers added or removed by hand.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ = ''; let OTHER = ''; let OWNER = ''; let OTHER_OWNER = ''; let STAFF = ''; let SERVICE = ''; let VARIANT = ''; let CAMPAIGN = '';
const userIds: string[] = [];
const C: Record<string, string> = {};

interface Res { statusCode: number; body: { data?: any; error?: string; code?: string; details?: any } }
function request(method: string, path: string, body?: unknown, token?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: {} }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
async function business(slug: string): Promise<string> {
  return (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, $2, $2, 'active', 'Europe/Madrid', 'EUR', 'en')
     ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, slug])).rows[0].id;
}
async function user(email: string, biz: string, perms: string[]): Promise<string> {
  const id = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Aud', 'Tester', 'hashed', 'business_owner', 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`, [TENANT_ID, biz, email])).rows[0].id as string;
  userIds.push(id);
  STAFF = STAFF || id;
  return authService.generateAccessToken(id, TENANT_ID, 'business_owner', perms);
}
async function customer(biz: string, key: string, fields: Record<string, unknown>): Promise<string> {
  const cols = ['tenant_id', 'business_id', 'reference_number', 'first_name', 'last_name', ...Object.keys(fields)];
  const vals = [TENANT_ID, biz, `AUD-${key}-${crypto.randomUUID().slice(0, 8)}`, key, 'Audience', ...Object.values(fields)];
  const id = (await adminPool.query(`INSERT INTO cus_customers (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, vals)).rows[0].id as string;
  C[key] = id;
  return id;
}
async function consent(customerId: string, channel: string, biz = BIZ) {
  await adminPool.query(
    `INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source)
     VALUES ($1, $2, $3, $4, 'marketing', true, 'test') ON CONFLICT (tenant_id, customer_id, channel, category) DO UPDATE SET opted_in = true`,
    [TENANT_ID, biz, customerId, channel]);
}
async function booking(customerId: string, daysAgo: number, status: string) {
  await adminPool.query(
    `INSERT INTO apt_bookings (business_id, customer_id, service_id, variant_id, staff_id, start_time, end_time, status, booking_reference, booking_type, price)
     VALUES ($1, $2, $3, $8, $4, NOW() - ($5::int * INTERVAL '1 day'), NOW() - ($5::int * INTERVAL '1 day') + INTERVAL '1 hour', $6, $7, 'individual', 5000)`,
    [BIZ, customerId, SERVICE, STAFF, daysAgo, status, `AUD-${crypto.randomUUID().slice(0, 10)}`, VARIANT]);
}
const u = (path: string, biz = BIZ) => `/api/v1/campaigns${path}${path.includes('?') ? '&' : '?'}business_id=${biz}`;
const preview = (criteria: unknown[], channels = ['email'], extra: Record<string, unknown> = {}) =>
  // SMS is for Non-marketing campaigns only (design 5.1a).
  request('POST', u(`/${CAMPAIGN}/audience/preview`), { criteria, channels, default_channel: channels[0], ...(channels.includes('sms') ? { purpose: 'service' } : {}), ...extra }, OWNER);
const names = (r: Res) => (r.body.data.rows as Array<{ first_name: string }>).map((x) => x.first_name).sort();

describe('Campaign audience (Phase 43, part 4a)', () => {
  beforeAll(async () => {
    BIZ = await business('cmp-aud-biz');
    OTHER = await business('cmp-aud-other');
    await adminPool.query(`DELETE FROM cmp_campaigns WHERE business_id = ANY($1)`, [[BIZ, OTHER]]);
    for (const b of [BIZ, OTHER]) {
      await adminPool.query(`DELETE FROM fin_order_items WHERE order_id IN (SELECT id FROM fin_orders WHERE business_id = $1)`, [b]);
      await adminPool.query(`DELETE FROM fin_orders WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM apt_bookings WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM pkg_redemptions WHERE purchase_id IN (SELECT id FROM pkg_purchases WHERE business_id = $1)`, [b]);
      await adminPool.query(`DELETE FROM pkg_purchases WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM mbr_enrollments WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM pay_payment_methods WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM mbr_plans WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM mkt_communication_preferences WHERE business_id = $1`, [b]);
      await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [b]);
    }
    OWNER = await user('cmp-aud-owner@example.com', BIZ, ['campaigns:*']);
    OTHER_OWNER = await user('cmp-aud-other@example.com', OTHER, ['campaigns:*']);
    const cat = (await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Audience Massage') RETURNING id`, [BIZ])).rows[0].id;
    SERVICE = (await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, booking_type, max_capacity)
       VALUES ($1, $2, 'Audience Deep Tissue', $3, 'active', 60, 'individual', 1) RETURNING id`, [BIZ, cat, `aud-${crypto.randomUUID().slice(0, 8)}`])).rows[0].id;

    VARIANT = (await adminPool.query(`INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 5000, 'active') RETURNING id`, [SERVICE])).rows[0].id;
    await customer(BIZ, 'Ana', { gender: 'F', email: 'ana@aud.test', city: 'Palma' });
    await customer(BIZ, 'Ben', { gender: 'male', email: 'ben@aud.test', city: 'palma ' });
    await customer(BIZ, 'Cara', { gender: 'female', email: 'cara@aud.test', phone: '+34600000001', preferred_channel: 'sms' });
    await customer(BIZ, 'Dan', { gender: 'F', phone: '+34600000002' });
    await customer(BIZ, 'Old', { gender: 'F', email: 'old@aud.test', status: 'archived' });
    await customer(OTHER, 'Eve', { gender: 'F', email: 'eve@aud.test' });
    await consent(C.Ana, 'email'); await consent(C.Cara, 'sms'); await consent(C.Old, 'email'); await consent(C.Eve, 'email', OTHER);
    await adminPool.query(
      `UPDATE cus_customers SET date_of_birth = ((NOW() AT TIME ZONE 'Europe/Madrid')::date - INTERVAL '30 years')::date WHERE id = $1`, [C.Dan]);

    await booking(C.Ana, 5, 'completed');
    await booking(C.Cara, 5, 'cancelled');
    await booking(C.Ben, 200, 'completed');
    const order = async (customerId: string, total: number, refunded: number) => {
      const o = (await adminPool.query(`INSERT INTO fin_orders (business_id, customer_id, status, total_amount, payment_method, completed_at)
                 VALUES ($1, $2, 'completed', $3, 'card', NOW()) RETURNING id`, [BIZ, customerId, total])).rows[0].id;
      await adminPool.query(`INSERT INTO fin_order_items (order_id, item_type, item_id, item_name, quantity, unit_price, total_price, refunded_amount_cents)
                 VALUES ($1, 'service', $2, 'Deep Tissue', 1, $3, $3, $4)`, [o, SERVICE, total, refunded]);
    };
    await order(C.Ana, 6000, 500);
    await order(C.Ben, 4000, 0);
    const pkg = (await adminPool.query(`INSERT INTO pkg_packages (business_id, name, price, status) VALUES ($1, 'Audience 2-pack', 9000, 'active') RETURNING id`, [BIZ])).rows[0].id;
    const item = (await adminPool.query(`INSERT INTO pkg_package_items (package_id, item_type, service_id, quantity) VALUES ($1, 'service', $2, 2) RETURNING id`, [pkg, SERVICE])).rows[0].id;
    const purchase = (await adminPool.query(`INSERT INTO pkg_purchases (package_id, business_id, customer_id, status) VALUES ($1, $2, $3, 'active') RETURNING id`, [pkg, BIZ, C.Ana])).rows[0].id;
    await adminPool.query(`INSERT INTO pkg_redemptions (purchase_id, package_item_id, quantity_redeemed) VALUES ($1, $2, 1)`, [purchase, item]);

    // Memberships paid by card: Ana's card ends next month, Ben's in 2030, Cara's has expired.
    const plan = (await adminPool.query(`INSERT INTO mbr_plans (business_id, name, billing_frequency, price) VALUES ($1, 'Audience Gold', 'monthly', 5000) RETURNING id`, [BIZ])).rows[0].id;
    const card = async (customerId: string, expiry: string) => {
      const pm = (await adminPool.query(
        `INSERT INTO pay_payment_methods (tenant_id, owner_level, business_id, customer_id, method_type, provider, provider_token, display_brand, display_last4, exp_month, exp_year)
         VALUES ($1, 'customer', $2, $3, 'card', 'stripe', $4, 'Visa', '4242', EXTRACT(MONTH FROM $5::date)::int, EXTRACT(YEAR FROM $5::date)::int) RETURNING id`,
        [TENANT_ID, BIZ, customerId, `pm_aud_${crypto.randomUUID().slice(0, 8)}`, expiry])).rows[0].id;
      await adminPool.query(`INSERT INTO mbr_enrollments (plan_id, business_id, customer_id, status, start_date, current_period_start, current_period_end, payment_method_id)
                             VALUES ($1, $2, $3, 'active', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE + 30, $4)`, [plan, BIZ, customerId, pm]);
    };
    const nextMonth = (await adminPool.query(`SELECT (CURRENT_DATE + INTERVAL '1 month')::date::text AS d`)).rows[0].d as string;
    await card(C.Ana, nextMonth);
    await card(C.Ben, '2030-06-15');
    await card(C.Cara, '2024-01-15');

    CAMPAIGN = (await request('POST', u(''), { name: 'Spring offer' }, OWNER)).body.data.id;
  });
  afterAll(async () => {
    await adminPool.query(`DELETE FROM cmp_campaigns WHERE business_id = ANY($1)`, [[BIZ, OTHER]]);
    await removeTestData({ businessIds: [BIZ, OTHER], userIds });
  });

  it('checks criteria against the catalog: unknown kinds, bad values and missing fields are refused', () => {
    const { criteria, problems } = validateCriteria([
      { kind: 'gender', values: ['female', 'robot'] },
      { kind: 'favourite_colour', values: ['blue'] },
      { kind: 'last_visit', op: 'more_than_days' },
      { kind: 'age', min: 30, max: 40, extra: 'ignored' },
      { kind: 'city', values: ['  Palma  ', ''] },
    ], SUPPORTED_LANGUAGES);
    expect(problems.map((p) => `${p.kind}:${p.field ?? ''}:${p.problem}`)).toEqual(['gender:values:invalid', 'favourite_colour::unknown_kind', 'last_visit:days:missing']);
    expect(criteria).toEqual([{ kind: 'age', min: 30, max: 40 }, { kind: 'city', values: ['Palma'] }]);
  });

  it('matches only the business\'s active customers, and counts by channel with the reasons for leaving people out', async () => {
    const r = await preview([{ kind: 'gender', values: ['female'] }]);
    expect(r.statusCode).toBe(200);
    // Ana, Cara and Dan are women of this business; the archived one and the other business's are never counted.
    expect(r.body.data.matched).toBe(3);
    expect(r.body.data.receiving).toBe(1);
    expect(names(r)).toEqual(['Ana']);
    expect(r.body.data.excluded).toMatchObject({ no_consent: 1, no_contact_point: 1 });
    // With SMS used too (a Non-marketing campaign), Cara gets her preferred channel.
    const both = await preview([{ kind: 'gender', values: ['female'] }], ['email', 'sms']);
    expect(both.body.data.by_channel).toMatchObject({ email: 1, sms: 1 });
    const left = await preview([{ kind: 'gender', values: ['female'] }], ['email'], { list: 'excluded' });
    expect(left.body.data.rows.map((x: { first_name: string; excluded: string }) => `${x.first_name}:${x.excluded}`).sort()).toEqual(['Cara:no_consent', 'Dan:no_contact_point']);
  });

  it('builds visits, purchases, packages, birthdays and places from the business\'s records', async () => {
    const count = async (criteria: unknown[]) => (await preview(criteria, ['email', 'sms'])).body.data.matched as number;
    expect(await count([{ kind: 'last_visit', op: 'less_than_days', days: 30 }])).toBe(1);
    expect(await count([{ kind: 'last_visit', op: 'more_than_days', days: 30 }])).toBe(1);
    expect(await count([{ kind: 'last_visit', op: 'never' }])).toBe(2);
    expect(await count([{ kind: 'service_booked', service_ids: [SERVICE] }])).toBe(2);
    expect(await count([{ kind: 'total_spent', min: 5000 }])).toBe(1);
    expect(await count([{ kind: 'total_spent', min: 5600 }])).toBe(0);
    expect(await count([{ kind: 'sessions_left', op: 'eq', n: 1 }])).toBe(1);
    expect(await count([{ kind: 'package' }])).toBe(1);
    expect(await count([{ kind: 'birthday', when: 'today' }])).toBe(1);
    expect(await count([{ kind: 'age', min: 30, max: 30 }])).toBe(1);
    expect(await count([{ kind: 'city', values: ['PALMA'] }])).toBe(2);
    expect(await count([{ kind: 'gender', values: ['female'] }, { kind: 'city', values: ['Palma'] }])).toBe(1);
    // A detail missing or recorded: only Dan has a date of birth, and only Dan has no email.
    expect(await count([{ kind: 'has_detail', detail: 'birthday', state: 'missing' }])).toBe(3);
    expect(await count([{ kind: 'has_detail', detail: 'birthday', state: 'recorded' }])).toBe(1);
    expect(await count([{ kind: 'has_detail', detail: 'email', state: 'missing' }])).toBe(1);
    // A card is valid to the end of its month: next month's card ends within 70 days; one has expired.
    expect(await count([{ kind: 'membership_card', when: 'next_days', days: 70 }])).toBe(1);
    expect(await count([{ kind: 'membership_card', when: 'expired' }])).toBe(1);
    expect(await count([{ kind: 'membership', state: 'active' }])).toBe(3);
  });

  it('never puts a value into the SQL: an attempt to break out is just a value that matches nobody', async () => {
    const r = await preview([{ kind: 'city', values: ["x'); DROP TABLE cus_customers; --"] }, { kind: 'postcode', values: ['%'] }]);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.matched).toBe(0);
    expect((await adminPool.query('SELECT count(*)::int AS n FROM cus_customers WHERE business_id = $1', [BIZ])).rows[0].n).toBe(5);
  });

  it('adds and removes single customers; an added one still needs an address and agreement', async () => {
    const criteria = [{ kind: 'gender', values: ['female'] }];
    await request('PUT', u(`/${CAMPAIGN}/members/${C.Ben}`), { kind: 'included' }, OWNER);
    let r = await preview(criteria, ['email'], { list: 'excluded' });
    expect(r.body.data.matched).toBe(4);
    expect(r.body.data.rows.find((x: { first_name: string }) => x.first_name === 'Ben').excluded).toBe('no_consent');
    await consent(C.Ben, 'email');
    r = await preview(criteria);
    expect(names(r)).toEqual(['Ana', 'Ben']);
    await request('PUT', u(`/${CAMPAIGN}/members/${C.Ana}`), { kind: 'excluded' }, OWNER);
    r = await preview(criteria);
    expect(names(r)).toEqual(['Ben']);
    expect(r.body.data.excluded.removed).toBe(1);
    // Put back to the criteria.
    await request('PUT', u(`/${CAMPAIGN}/members/${C.Ana}`), { kind: null }, OWNER);
    expect(names(await preview(criteria))).toEqual(['Ana', 'Ben']);
    // A customer of another business cannot be added.
    expect((await request('PUT', u(`/${CAMPAIGN}/members/${C.Eve}`), { kind: 'included' }, OWNER)).statusCode).toBe(404);
  });

  it('saves the criteria with the query built from them; invalid criteria are refused with the problems', async () => {
    const bad = await request('PUT', u(`/${CAMPAIGN}`), { criteria: [{ kind: 'age' }], channels: ['email'], default_channel: 'email' }, OWNER);
    expect(bad.statusCode).toBe(400);
    expect(bad.body.details?.[0]).toMatchObject({ kind: 'age', problem: 'empty' });
    expect((await request('PUT', u(`/${CAMPAIGN}`), { channels: ['email'], default_channel: 'sms' }, OWNER)).statusCode).toBe(400);
    const ok = await request('PUT', u(`/${CAMPAIGN}`), { name: 'Spring offer for women', purpose: 'service', criteria: [{ kind: 'gender', values: ['female'] }], channels: ['email', 'sms'], default_channel: 'email' }, OWNER);
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data).toMatchObject({ name: 'Spring offer for women', has_query: true, channels: ['email', 'sms'], audience_criteria: [{ kind: 'gender', values: ['female'] }] });
    const { rows } = await adminPool.query(`SELECT audience_query FROM cmp_campaigns WHERE id = $1`, [CAMPAIGN]);
    expect(rows[0].audience_query.where).not.toContain('female');
    expect(rows[0].audience_query.params[0]).toBe(BIZ);
  });

  it('keeps businesses apart and offers the business\'s own names for the pills', async () => {
    expect((await request('GET', u(`/${CAMPAIGN}`, OTHER), undefined, OTHER_OWNER)).statusCode).toBe(404);
    expect((await request('POST', u(`/${CAMPAIGN}/audience/preview`, OTHER), { criteria: [], channels: ['email'], default_channel: 'email' }, OTHER_OWNER)).statusCode).toBe(404);
    const services = await request('GET', u('/audience/options?kind=services'), undefined, OWNER);
    expect(services.body.data).toEqual([{ id: SERVICE, name: 'Audience Deep Tissue' }]);
    expect((await request('GET', u('/audience/options?kind=passwords'), undefined, OWNER)).statusCode).toBe(400);
    const found = await request('GET', u('/audience/customers?q=ana'), undefined, OWNER);
    expect(found.body.data.map((x: { id: string }) => x.id)).toEqual([C.Ana]);
  });
});
