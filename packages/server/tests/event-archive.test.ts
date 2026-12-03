import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';

// Deleting an event archives it and can be undone; an event with registrations or a waiting
// list cannot be deleted until it is cancelled (David, 2026-10-28).

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SLUG = 'event-archive-test-biz';
let businessId: string;
let locationId: string;
let ownerId: string;
let staffId: string;
let ownerToken: string;
let customerId: string;

const u = (path: string) => `/api/v1/events${path}${path.includes('?') ? '&' : '?'}business_id=${businessId}`;
function request(method: string, path: string, body?: any, token?: string): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as any;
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

async function makeEvent(title: string) {
  const start = new Date(Date.now() + 7 * 86400000);
  const { rows } = await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, location_id, title, slug, start_time, end_time, capacity, status, created_by)
     VALUES ($1, $2, 'location', $3, $4, $5, $6, $7, 10, 'published', $8) RETURNING id`,
    [TENANT_ID, businessId, locationId, title, `arc-${title.toLowerCase().replace(/ /g, '-')}-${Date.now().toString(36)}`, start, new Date(start.getTime() + 3600000), ownerId]);
  return rows[0].id as string;
}
describe('Deleting and restoring an event', () => {
  beforeAll(async () => {
    const { rows: biz } = await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, 'Event Archive Test Biz', $2, 'active')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, SLUG]);
    businessId = biz[0].id;
    locationId = (await adminPool.query(
      `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Archive Studio', $2, 'active') RETURNING id`,
      [businessId, `${SLUG}-studio`])).rows[0].id;
    const user = async (suffix: string, role: string) => (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, $3, $4, 'Tester', 'hashed', $5, 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`,
      [TENANT_ID, businessId, `${SLUG}-${suffix}@example.com`, suffix, role])).rows[0].id as string;
    ownerId = await user('owner', 'business_owner');
    staffId = await user('staff', 'business_staff');
    customerId = (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
       VALUES ($1, $2, 'CUST-EVARC', 'event-archive@example.com', 'Eve', 'Archive')
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`, [TENANT_ID, businessId])).rows[0].id;
    ownerToken = authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*', 'settings:*']);
  });
  // The business, its events, registrations and logins go with it.
  afterAll(() => removeTestData({ businessIds: [businessId] }));

  it('archives an event without registrations, hides it, and restores it', async () => {
    const id = await makeEvent('Archive Me Empty');
    const del = await request('DELETE', u(`/${id}`), undefined, ownerToken);
    expect(del.statusCode).toBe(200);
    expect(del.body.data.deleted_at).toBeTruthy();

    const listed = await request('GET', u(`?search=${encodeURIComponent('Archive Me Empty')}`), undefined, ownerToken);
    expect(listed.body.data.some((e: any) => e.id === id)).toBe(false);
    const deleted = await request('GET', u(`?deleted=true&search=${encodeURIComponent('Archive Me Empty')}`), undefined, ownerToken);
    expect(deleted.body.data.some((e: any) => e.id === id)).toBe(true);

    const again = await request('DELETE', u(`/${id}`), undefined, ownerToken);
    expect(again.statusCode).toBe(409);

    const restored = await request('PUT', u(`/${id}/restore`), undefined, ownerToken);
    expect(restored.statusCode).toBe(200);
    expect(restored.body.data.deleted_at).toBeNull();
    expect(restored.body.data.status).toBe('published');
    const back = await request('GET', u(`?search=${encodeURIComponent('Archive Me Empty')}`), undefined, ownerToken);
    expect(back.body.data.some((e: any) => e.id === id)).toBe(true);
  });

  it('refuses an event with registrations until it is cancelled', async () => {
    const id = await makeEvent('Archive Me Busy');
    // A free event: the registration has no ticket tier.
    await adminPool.query(
      `INSERT INTO evt_registrations (event_id, customer_id, status, reference_number) VALUES ($1, $2, 'confirmed', $3)`,
      [id, customerId, `ARC-${Date.now().toString(36)}`]);
    const refused = await request('DELETE', u(`/${id}`), undefined, ownerToken);
    expect(refused.statusCode).toBe(409);
    expect(refused.body.code).toBe('HAS_REGISTRATIONS');
    expect(refused.body.error).toContain('1 registration');

    expect((await request('PUT', u(`/${id}/cancel`), undefined, ownerToken)).statusCode).toBe(200);
    expect((await request('DELETE', u(`/${id}`), undefined, ownerToken)).statusCode).toBe(200);
  });

  it('refuses an event with someone on the waiting list', async () => {
    const id = await makeEvent('Archive Me Waiting');
    await adminPool.query(`INSERT INTO evt_waitlist (event_id, customer_id, status, position) VALUES ($1, $2, 'waiting', 1)`, [id, customerId]);
    const refused = await request('DELETE', u(`/${id}`), undefined, ownerToken);
    expect(refused.statusCode).toBe(409);
    expect(refused.body.error).toContain('waiting list');
  });

  it('needs the right to manage events (Bookings), not only to read them', async () => {
    const id = await makeEvent('Archive Me Empty');
    const reader = authService.generateAccessToken(staffId, TENANT_ID, 'business_staff', ['bookings:read']);
    expect((await request('DELETE', u(`/${id}`), undefined, reader)).statusCode).toBe(403);
    expect((await request('PUT', u(`/${id}/restore`), undefined, reader)).statusCode).toBe(403);
    const manager = authService.generateAccessToken(staffId, TENANT_ID, 'business_staff', ['bookings:*']);
    expect((await request('DELETE', u(`/${id}`), undefined, manager)).statusCode).toBe(200);
  });
});