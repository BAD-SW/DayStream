import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';
import { customerCancelWindow, DEFAULT_CANCEL_SETTINGS } from '../src/services/customer-cancellation.service';

// Changing a published event (David, 2026-11-04, decision 14): changes stay live; capacity cannot go
// below the places taken; a date, time or place change with people registered opens a full-refund
// window for them; Unpublish only while nobody is registered or waiting.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SLUG = 'event-change-test-biz';
let businessId: string;
let locationId: string;
let ownerId: string;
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

async function makeEvent(title: string, registered: number) {
  const start = new Date(Date.now() + 30 * 86400000);
  const { rows } = await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, location_id, title, slug, start_time, end_time, capacity, status, created_by)
     VALUES ($1, $2, 'location', $3, $4, $5, $6, $7, 10, 'published', $8) RETURNING id, start_time`,
    [TENANT_ID, businessId, locationId, title, `chg-${title.toLowerCase().replace(/ /g, '-')}-${Date.now().toString(36)}`, start, new Date(start.getTime() + 3600000), ownerId]);
  const id = rows[0].id as string;
  if (registered) {
    // A free event: the registration has no ticket tier.
    await adminPool.query(
      `INSERT INTO evt_registrations (event_id, customer_id, status, reference_number, group_size) VALUES ($1, $2, 'confirmed', $3, $4)`,
      [id, customerId, `CHG-${Date.now().toString(36)}`, registered]);
  }
  return { id, start: new Date(rows[0].start_time) };
}

describe('Changing a published event', () => {
  beforeAll(async () => {
    const { rows: biz } = await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, 'Event Change Test Biz', $2, 'active')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID, SLUG]);
    businessId = biz[0].id;
    locationId = (await adminPool.query(
      `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Change Studio', $2, 'active') RETURNING id`,
      [businessId, `${SLUG}-studio`])).rows[0].id;
    ownerId = (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, $3, 'Owner', 'Tester', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`,
      [TENANT_ID, businessId, `${SLUG}-owner@example.com`])).rows[0].id;
    customerId = (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
       VALUES ($1, $2, 'CUST-EVCHG', 'event-change@example.com', 'Eve', 'Change')
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`, [TENANT_ID, businessId])).rows[0].id;
    ownerToken = authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*', 'settings:*']);
  });
  afterAll(() => removeTestData({ businessIds: [businessId] }));
  it('keeps a changed event published; a text change opens no refund window', async () => {
    const { id } = await makeEvent('Change Me Busy', 2);
    const res = await request('PUT', u(`/${id}`), { description: 'New text' }, ownerToken);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.status).toBe('published');
    expect(res.body.data.material_change).toBeUndefined();
    expect(res.body.data.change_refund_until).toBeNull();
  });

  it('refuses a capacity below the places taken', async () => {
    const { id } = await makeEvent('Change Me Busy', 3);
    const res = await request('PUT', u(`/${id}`), { capacity: 2 }, ownerToken);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('3 places');
    expect((await request('PUT', u(`/${id}`), { capacity: 3 }, ownerToken)).statusCode).toBe(200);
  });

  it('opens a refund window when the date changes with people registered', async () => {
    const { id, start } = await makeEvent('Change Me Busy', 1);
    const later = new Date(start.getTime() + 86400000);
    const res = await request('PUT', u(`/${id}`), { start_time: later.toISOString(), end_time: new Date(later.getTime() + 3600000).toISOString() }, ownerToken);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.material_change.registrations).toBe(1);
    expect(res.body.data.material_change.refund_days).toBe(7);
    const until = new Date(res.body.data.change_refund_until).getTime();
    expect(Math.abs(until - (Date.now() + 7 * 86400000))).toBeLessThan(60000);
  });

  it('opens a refund window when the place changes with people registered', async () => {
    const { id } = await makeEvent('Change Me Busy', 2);
    const res = await request('PUT', u(`/${id}`), { place_kind: 'outside', place_name: 'Retiro Park' }, ownerToken);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.place_name).toBe('Retiro Park');
    expect(res.body.data.location_id).toBeNull();
    expect(res.body.data.material_change.registrations).toBe(1);
    expect(res.body.data.change_refund_until).toBeTruthy();
  });

  it('lets the capacity be removed (no limit) and refuses a place of another business', async () => {
    const { id } = await makeEvent('Change Me Busy', 3);
    const open = await request('PUT', u(`/${id}`), { capacity: null }, ownerToken);
    expect(open.statusCode).toBe(200);
    expect(open.body.data.capacity).toBeNull();
    const { rows } = await adminPool.query(
      `SELECT l.id FROM sys_locations l WHERE l.business_id <> $1 LIMIT 1`, [businessId]);
    if (rows[0]) expect((await request('PUT', u(`/${id}`), { location_id: rows[0].id }, ownerToken)).statusCode).toBe(400);
  });

  it('opens no window when nobody is registered', async () => {
    const { id, start } = await makeEvent('Change Me Empty', 0);
    const later = new Date(start.getTime() + 86400000);
    const res = await request('PUT', u(`/${id}`), { start_time: later.toISOString(), end_time: new Date(later.getTime() + 3600000).toISOString() }, ownerToken);
    expect(res.body.data.material_change).toBeUndefined();
  });

  it('lets a customer cancel during the window even when the business does not allow cancelling', () => {
    const start = new Date(Date.now() + 2 * 86400000);
    expect(customerCancelWindow(DEFAULT_CANCEL_SETTINGS, start).allowed).toBe(false);
    const w = customerCancelWindow(DEFAULT_CANCEL_SETTINGS, start, new Date(), new Date(Date.now() + 86400000));
    expect(w).toMatchObject({ allowed: true, afterChange: true });
    expect(customerCancelWindow(DEFAULT_CANCEL_SETTINGS, start, new Date(), new Date(Date.now() - 1000)).allowed).toBe(false);
  });

  it('unpublishes only while nobody is registered', async () => {
    const empty = await makeEvent('Change Me Empty', 0);
    const ok = await request('PUT', u(`/${empty.id}/unpublish`), undefined, ownerToken);
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.status).toBe('draft');
    const busy = await makeEvent('Change Me Busy', 1);
    const refused = await request('PUT', u(`/${busy.id}/unpublish`), undefined, ownerToken);
    expect(refused.statusCode).toBe(400);
    expect(refused.body.error).toContain('Cancel the event');
  });

  it('keeps a history of what was done to the event and by whom, newest first', async () => {
    const { id } = await makeEvent('Change Me History', 0);
    await request('PUT', u(`/${id}`), { description: 'New text' }, ownerToken);
    await request('PUT', u(`/${id}/unpublish`), undefined, ownerToken);
    const res = await request('GET', u(`/${id}/history`), undefined, ownerToken);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.map((e: { action: string }) => e.action).slice(0, 2)).toEqual(['event.unpublished', 'event.updated']);
    expect(res.body.data[0].who).toBe('Owner Tester');
    expect(res.body.data[1].details.description).toBe('New text');
    // Another business's event is not found.
    const other = await request('GET', `/api/v1/events/${id}/history?business_id=00000000-0000-0000-0000-0000000000ff`, undefined, ownerToken);
    expect([403, 404]).toContain(other.statusCode);
  });
});
