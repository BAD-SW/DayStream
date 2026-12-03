import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import * as availabilityService from '../src/services/availability.service';
import * as bookingService from '../src/services/booking.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';

// Busy times (spec 51, gap 6, criteria 13 and 14): an event takes the time of its staff and resources, so
// appointments are not offered or saved over it; an event warns of what it clashes with; the calendar
// returns the business's events next to its appointments.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SLUG = 'busy-times-test-biz';
let businessId: string;
let locationId: string;
let ownerId: string;
let staffId: string;
let otherStaffId: string;
let resourceId: string;
let serviceId: string;
let variantId: string;
let customerId: string;
let ownerToken: string;

/** 10 days ahead at hh:00 UTC (the business is on UTC). */
function at(hour: number, plusDays = 10): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + plusDays);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);

interface Res { statusCode: number; body: { data?: unknown; error?: string } & Record<string, unknown> }
function request(method: string, path: string, body?: object, token?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: { raw: d } }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
const u = (path: string) => `${path}${path.includes('?') ? '&' : '?'}business_id=${businessId}`;

interface EventBody { id: string; clashes: Array<{ kind: string; who: { type: string; id: string } | null; what: string | null }> }
async function createEvent(body: Record<string, unknown>): Promise<EventBody> {
  const res = await request('POST', u('/api/v1/events'), { place_kind: 'location', location_id: locationId, capacity: 5, ...body }, ownerToken);
  expect(res.statusCode).toBe(201);
  return res.body.data as EventBody;
}

describe('Busy times: events take their staff and resources', () => {
  beforeAll(async () => {
    businessId = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone) VALUES ($1, 'Busy Times Test Biz', $2, 'active', 'UTC')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name, timezone = 'UTC' RETURNING id`, [TENANT_ID, SLUG])).rows[0].id;
    locationId = (await adminPool.query(
      `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Busy Studio', $2, 'active') RETURNING id`,
      [businessId, `${SLUG}-studio`])).rows[0].id;
    for (let day = 0; day <= 6; day++) {
      await adminPool.query(
        `INSERT INTO sys_location_hours (location_id, day_of_week, is_closed, open_time, close_time) VALUES ($1, $2, false, '09:00', '17:00')`,
        [locationId, day]);
    }
    const user = async (email: string, first: string, role: string) => (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, $3, $4, 'Tester', 'hashed', $5, 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
      [TENANT_ID, businessId, email, first, role])).rows[0].id as string;
    ownerId = await user(`${SLUG}-owner@example.com`, 'Owner', 'business_owner');
    staffId = await user(`${SLUG}-staff@example.com`, 'Busy', 'therapist');
    otherStaffId = await user(`${SLUG}-staff2@example.com`, 'Free', 'therapist');
    resourceId = (await adminPool.query(
      `INSERT INTO res_resources (tenant_id, business_id, name, category, capacity, status) VALUES ($1, $2, 'Busy Room', 'room', 5, 'active') RETURNING id`,
      [TENANT_ID, businessId])).rows[0].id;

    const catId = (await adminPool.query(
      `INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Busy Cat') RETURNING id`, [businessId])).rows[0].id;
    serviceId = (await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, buffer_before, buffer_after, online_booking_enabled, created_by)
       VALUES ($1, $2, 'Busy Massage', $3, 'active', 60, 0, 0, true, $4) RETURNING id`,
      [businessId, catId, `${SLUG}-massage`, ownerId])).rows[0].id;
    variantId = (await adminPool.query(
      `INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 5000, 'active') RETURNING id`,
      [serviceId])).rows[0].id;
    for (const id of [staffId, otherStaffId]) {
      await adminPool.query(`INSERT INTO svc_staff (service_id, user_id, is_primary) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`, [serviceId, id]);
      for (let day = 0; day <= 6; day++) {
        await adminPool.query(
          `INSERT INTO apt_staff_schedules (user_id, business_id, day_of_week, start_time, end_time) VALUES ($1, $2, $3, '08:00', '22:00')`,
          [id, businessId, day]);
      }
    }
    customerId = (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
       VALUES ($1, $2, 'CUST-BUSY', 'busy-times@example.com', 'Bea', 'Busy')
       ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`, [TENANT_ID, businessId])).rows[0].id;
    ownerToken = authService.generateAccessToken(ownerId, TENANT_ID, 'business_owner', ['bookings:*', 'customers:*', 'services:*', 'staff:*', 'settings:*']);
  });

  afterEach(async () => {
    await adminPool.query('DELETE FROM apt_bookings WHERE business_id = $1', [businessId]);
    await adminPool.query('DELETE FROM evt_events WHERE business_id = $1', [businessId]);
  });
  afterAll(() => removeTestData({ businessIds: [businessId] }));

  const book = (start: Date, extra: { staffId?: string; resourceId?: string }) => bookingService.createBooking({
    businessId, tenantId: TENANT_ID, customerId, serviceId, variantId, locationId,
    startTime: start.toISOString(), createdBy: ownerId, suppressConfirmation: true, ...extra,
  });

  it('does not offer an event staff member for appointment slots during the event', async () => {
    await createEvent({ title: 'Yoga in the studio', start_time: at(10).toISOString(), end_time: at(11).toISOString(), staff: [{ user_id: staffId }] });
    const slots = await availabilityService.getAvailableSlots({ serviceId, businessId, dateFrom: ymd(at(10)), dateTo: ymd(at(10)) });
    const offers = (hour: number, who: string) => slots.some((s) =>
      new Date(s.start_time).getTime() === at(hour).getTime() && s.available_staff.some((st: { id: string }) => st.id === who));
    expect(offers(10, staffId)).toBe(false);
    expect(offers(10, otherStaffId)).toBe(true);
    expect(offers(12, staffId)).toBe(true);
  });

  it('gives the staff member back when the event is cancelled', async () => {
    const ev = await createEvent({ title: 'Called off', start_time: at(10).toISOString(), end_time: at(11).toISOString(), staff: [{ user_id: staffId }] });
    await adminPool.query(`UPDATE evt_events SET status = 'cancelled' WHERE id = $1`, [ev.id]);
    const slots = await availabilityService.getAvailableSlots({ serviceId, businessId, dateFrom: ymd(at(10)), dateTo: ymd(at(10)) });
    expect(slots.some((s) => new Date(s.start_time).getTime() === at(10).getTime()
      && s.available_staff.some((st: { id: string }) => st.id === staffId))).toBe(true);
  });

  it('refuses an appointment with a staff member over their event', async () => {
    await createEvent({ title: 'Workshop', start_time: at(10).toISOString(), end_time: at(12).toISOString(), staff: [{ user_id: staffId }] });
    await expect(book(at(11), { staffId })).rejects.toThrow(/conflicting/i);
    await expect(book(at(11), { staffId: otherStaffId })).resolves.toBeTruthy();
  });

  it('refuses an appointment in a resource an event is using, whatever its capacity', async () => {
    await createEvent({ title: 'Room talk', start_time: at(10).toISOString(), end_time: at(12).toISOString(), resource_ids: [resourceId] });
    await expect(book(at(10), { staffId: otherStaffId, resourceId })).rejects.toThrow(/Only 0 spot/);
    await expect(book(at(13), { staffId: otherStaffId, resourceId })).resolves.toBeTruthy();
  });

  it('warns of appointments, other events and closed hours, and saves the event anyway', async () => {
    // After closing time, which booking refuses, so the appointment is written directly.
    await adminPool.query(
      `INSERT INTO apt_bookings (business_id, customer_id, service_id, variant_id, resource_id, staff_id, start_time, end_time, status, booking_type, price, booking_reference, participant_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', 'individual', 5000, $9, 1)`,
      [businessId, customerId, serviceId, variantId, resourceId, staffId, at(18), at(19), `BUSY-${Date.now().toString(36)}`]);
    await createEvent({ title: 'Earlier event', start_time: at(18).toISOString(), end_time: at(19).toISOString(), staff: [{ user_id: staffId }] });
    const ev = await createEvent({
      title: 'Evening class', start_time: at(18).toISOString(), end_time: at(19).toISOString(),
      staff: [{ user_id: staffId }], resource_ids: [resourceId],
    });
    const kinds = ev.clashes.map((c) => `${c.kind}:${c.who?.type ?? '-'}`).sort();
    expect(kinds).toEqual(['appointment:resource', 'appointment:staff', 'closed:-', 'event:staff']);
    expect(ev.clashes.find((c) => c.kind === 'event')?.what).toBe('Earlier event');

    // The same answer before saving, from the check the event window asks; the event does not clash with itself.
    const check = await request('POST', u('/api/v1/events/check-clashes'), {
      start_time: at(18).toISOString(), end_time: at(19).toISOString(), staff_ids: [staffId], resource_ids: [resourceId], location_id: locationId, event_id: ev.id,
    }, ownerToken);
    expect(check.statusCode).toBe(200);
    expect((check.body.data as EventBody['clashes']).map((c) => `${c.kind}:${c.who?.type ?? '-'}`).sort()).toEqual(kinds);
  });

  it('returns no clashes for a free time inside opening hours, and on update', async () => {
    const ev = await createEvent({ title: 'Quiet morning', start_time: at(10).toISOString(), end_time: at(11).toISOString(), staff: [{ user_id: staffId }] });
    expect(ev.clashes).toEqual([]);
    await book(at(14), { staffId });
    const moved = await request('PUT', u(`/api/v1/events/${ev.id}`), { start_time: at(14).toISOString(), end_time: at(15).toISOString() }, ownerToken);
    expect(moved.statusCode).toBe(200);
    expect((moved.body.data as EventBody).clashes.map((c) => c.kind)).toEqual(['appointment']);
  });

  describe('the calendar returns events', () => {
    const calendar = async (view: string, extra = '') => {
      const res = await request('GET', u(`/api/v1/bookings/calendar?view=${view}&date=${ymd(at(10))}${extra}`), undefined, ownerToken);
      expect(res.statusCode).toBe(200);
      return (res.body.data as { events: Array<{ id: string; title: string; place_kind: string; staff: Array<{ user_id: string }>; resources: Array<{ resource_id: string }> }> }).events;
    };

    it('in day, week and month views, with its staff and resources', async () => {
      const ev = await createEvent({ title: 'Calendar yoga', start_time: at(10).toISOString(), end_time: at(11).toISOString(), staff: [{ user_id: staffId }], resource_ids: [resourceId] });
      for (const view of ['day', 'week', 'month']) {
        const found = (await calendar(view)).find((e) => e.id === ev.id);
        expect(found, view).toBeTruthy();
        expect(found!.staff.map((s) => s.user_id)).toEqual([staffId]);
        expect(found!.resources.map((r) => r.resource_id)).toEqual([resourceId]);
      }
    });

    it('filters by staff and location, keeps outside events for a location and leaves cancelled ones out', async () => {
      const mine = await createEvent({ title: 'Mine', start_time: at(10).toISOString(), end_time: at(11).toISOString(), staff: [{ user_id: staffId }] });
      const theirs = await createEvent({ title: 'Theirs', start_time: at(12).toISOString(), end_time: at(13).toISOString(), staff: [{ user_id: otherStaffId }] });
      const park = await createEvent({ title: 'Park run', place_kind: 'outside', location_id: null, place_name: 'Retiro Park', start_time: at(8).toISOString(), end_time: at(9).toISOString() });
      const gone = await createEvent({ title: 'Gone', start_time: at(15).toISOString(), end_time: at(16).toISOString() });
      await adminPool.query(`UPDATE evt_events SET status = 'cancelled' WHERE id = $1`, [gone.id]);

      const ids = (list: Array<{ id: string }>) => list.map((e) => e.id).sort();
      expect(ids(await calendar('day'))).toEqual([mine.id, theirs.id, park.id].sort());
      expect(ids(await calendar('day', `&staff_id=${staffId}`))).toEqual([mine.id]);
      expect(ids(await calendar('day', `&location_id=${locationId}`))).toEqual([mine.id, theirs.id, park.id].sort());
      const other = (await adminPool.query(
        `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Other Studio', $2, 'active') RETURNING id`,
        [businessId, `${SLUG}-other-${Date.now().toString(36)}`])).rows[0].id;
      expect(ids(await calendar('day', `&location_id=${other}`))).toEqual([park.id]);
    });
  });
});
