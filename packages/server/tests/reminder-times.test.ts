import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { reminderHoursOf } from '../src/services/booking-notifications.service';
import { removeTestData } from './helpers/cleanup';

// The business's appointment reminders (spec 51, gap 21; owner, 3 Dec 2026): any number, each a whole
// number of hours before the appointment, none at all allowed; saving redoes the queued reminders of
// upcoming appointments, without repeating one already sent.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const STAFF_ID = '00000000-0000-0000-0000-000000000010';
let BUSINESS_ID = '';
let BOOKING_REF = '';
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

const url = () => `/api/v1/admin/businesses/${BUSINESS_ID}/reminders`;
async function pendingHours(): Promise<number[]> {
  const { rows } = await adminPool.query(
    `SELECT (data->>'hours_before')::int AS h FROM apt_notification_queue
      WHERE business_id = $1 AND type = 'booking.reminder' AND status = 'pending' AND data->>'booking_reference' = $2
      ORDER BY 1 DESC`, [BUSINESS_ID, BOOKING_REF]);
  return rows.map((r: { h: number }) => r.h);
}

describe('Appointment reminder times set by the business', () => {
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));

  beforeAll(async () => {
    const { rows: biz } = await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, 'Reminder Times Test', 'reminder-times-test', 'active')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID]);
    BUSINESS_ID = biz[0].id;
    await adminPool.query(`DELETE FROM apt_notification_queue WHERE business_id = $1`, [BUSINESS_ID]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BUSINESS_ID]);
    await adminPool.query('DELETE FROM apt_bookings WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM svc_services WHERE business_id = $1', [BUSINESS_ID]);
    await adminPool.query('DELETE FROM svc_categories WHERE business_id = $1', [BUSINESS_ID]);
    const { rows: cat } = await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Reminders') RETURNING id`, [BUSINESS_ID]);
    const { rows: svc } = await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, booking_type, created_by)
       VALUES ($1, $2, 'Reminder Massage', 'reminder-massage', 'active', 60, 'individual', $3) RETURNING id`, [BUSINESS_ID, cat[0].id, STAFF_ID]);
    const { rows: v } = await adminPool.query(
      `INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 5000, 'active') RETURNING id`, [svc[0].id]);
    const { rows: cust } = await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name, created_by)
       VALUES ($1, $2, 'CUST-RT01', 'reminder-times@example.com', 'Rita', 'Reminder', $3)
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = 'Rita' RETURNING id`, [TENANT_ID, BUSINESS_ID, STAFF_ID]);
    const start = new Date(Date.now() + 5 * 24 * 3600 * 1000);
    BOOKING_REF = `RT-${Date.now()}`;
    await adminPool.query(
      `INSERT INTO apt_bookings (business_id, customer_id, service_id, variant_id, start_time, end_time, status, booking_reference, booking_type, price)
       VALUES ($1, $2, $3, $4, $5, $6, 'confirmed', $7, 'individual', 5000)`,
      [BUSINESS_ID, cust[0].id, svc[0].id, v[0].id, start, new Date(start.getTime() + 3600 * 1000), BOOKING_REF]);
    // An owner of this business (the settings routes only admit the business's own staff).
    const { rows: owner } = await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status)
       VALUES ($1, $2, 'reminder-times-owner@example.com', 'Rhea', 'Owner', 'hashed', 'business_owner', 'active')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BUSINESS_ID]);
    token = authService.generateAccessToken(owner[0].id, TENANT_ID, 'business_owner', ['settings:*', 'bookings:*']);
  });

  it('accepts any number of whole hours, longest first, repeats merged; an empty list means none', () => {
    expect(reminderHoursOf([2, 24, 24, 168])).toEqual([168, 24, 2]);
    expect(reminderHoursOf([])).toEqual([]);
    expect(reminderHoursOf(Array.from({ length: 12 }, (_, i) => i + 1))).toHaveLength(12);
    expect(reminderHoursOf([0])).toBeNull();
    expect(reminderHoursOf([1.5])).toBeNull();
    expect(reminderHoursOf('24')).toBeNull();
  });

  it('shows the standard times until the business saves its own', async () => {
    const { statusCode, body } = await request('GET', url());
    expect(statusCode).toBe(200);
    expect(body.data.own).toBe(false);
    expect(body.data.hours.length).toBeGreaterThan(0);
  });

  it('saves its own times and redoes the reminders of upcoming appointments', async () => {
    const { statusCode, body } = await request('PUT', url(), { hours: [3, 72] });
    expect(statusCode).toBe(200);
    expect(body.data).toEqual({ hours: [72, 3], own: true });
    expect(await pendingHours()).toEqual([72, 3]);
    const again = await request('GET', url());
    expect(again.body.data).toEqual({ hours: [72, 3], own: true });
  });

  it('does not queue again a reminder already sent', async () => {
    await adminPool.query(
      `UPDATE apt_notification_queue SET status = 'sent' WHERE business_id = $1 AND type = 'booking.reminder'
          AND status = 'pending' AND (data->>'hours_before')::int = 72`, [BUSINESS_ID]);
    await request('PUT', url(), { hours: [72, 48, 3] });
    expect(await pendingHours()).toEqual([48, 3]);
  });

  it('sends none when every reminder is removed', async () => {
    const { statusCode, body } = await request('PUT', url(), { hours: [] });
    expect(statusCode).toBe(200);
    expect(body.data).toEqual({ hours: [], own: true });
    expect(await pendingHours()).toEqual([]);
  });

  it('refuses a time that is not a whole number of hours above zero', async () => {
    expect((await request('PUT', url(), { hours: [0] })).statusCode).toBe(400);
    expect((await request('PUT', url(), { hours: [2.5] })).statusCode).toBe(400);
    expect((await request('PUT', url(), {})).statusCode).toBe(400);
  });
});
