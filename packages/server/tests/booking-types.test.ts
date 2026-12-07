import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as availabilityService from '../src/services/availability.service';
import * as bookingService from '../src/services/booking.service';
import * as calendarService from '../src/services/booking-calendar.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';

// The four Booking Types (spec 51, gap 6, stage 3; design 6.8), pinned before stage 3 changes anything:
// what availability offers and what the booking checks allow for each type, with and without a room,
// and a room shared by two services (the owner's Gym). Stage 3 must keep every one of these.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SLUG = 'booking-types-test-biz';
let businessId: string; let locationId: string; let ownerId: string;
let staffA: string; let staffB: string;
// A customer cannot hold two appointments at once, so each booking takes the next customer.
const customers: string[] = []; let nextCustomer = 0;
const svc: Record<string, { id: string; variant: string }> = {};
const room: Record<string, string> = {};

/** 10 days ahead at hh:00 UTC (the business is on UTC). */
function at(hour: number, minutes = 0): Date {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 10); d.setUTCHours(hour, minutes, 0, 0); return d;
}
const day = () => at(0).toISOString().slice(0, 10);

async function makeService(key: string, type: string, maxCapacity: number, opts: { staff?: string[]; dedicated?: boolean; rooms?: string[] } = {}) {
  const catId = (await adminPool.query(`SELECT id FROM svc_categories WHERE business_id = $1 LIMIT 1`, [businessId])).rows[0].id;
  const id = (await adminPool.query(
    `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, buffer_before, buffer_after, booking_type, max_capacity, requires_dedicated_staff, online_booking_enabled, created_by)
     VALUES ($1, $2, $3, $4, 'active', 60, 0, 0, $5, $6, $7, true, $8) RETURNING id`,
    [businessId, catId, key, `${SLUG}-${key}`, type, maxCapacity, opts.dedicated ?? type !== 'resource', ownerId])).rows[0].id as string;
  const variant = (await adminPool.query(
    `INSERT INTO svc_variants (service_id, name, duration, price, status) VALUES ($1, '60 min', 60, 4000, 'active') RETURNING id`, [id])).rows[0].id as string;
  for (const s of opts.staff ?? []) await adminPool.query(`INSERT INTO svc_staff (service_id, user_id, is_primary) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`, [id, s]);
  await adminPool.query(
    `INSERT INTO svc_availability_rules (service_id, rule_type, days_of_week, start_time, end_time, resource_ids)
     VALUES ($1, 'recurring', ARRAY[0,1,2,3,4,5,6], '08:00', '20:00', $2::uuid[])`, [id, opts.rooms?.length ? opts.rooms : null]);
  svc[key] = { id, variant };
}

const book = (key: string, start: Date, extra: { staffId?: string; participantCount?: number } = {}) => bookingService.createBooking({
  businessId, tenantId: TENANT_ID, customerId: customers[nextCustomer++ % customers.length], serviceId: svc[key].id, variantId: svc[key].variant, locationId,
  startTime: start.toISOString(), createdBy: ownerId, suppressConfirmation: true, ...extra,
});

/** The slots offered for a service at a time (one per staff member and location; one per location without staff). */
async function offered(key: string, start: Date) {
  const { slots } = await availabilityService.getAvailabilityCombinations({ serviceId: svc[key].id, variantId: svc[key].variant, businessId, dateFrom: day(), dateTo: day() });
  return slots.filter((s) => new Date(s.start_time).getTime() === start.getTime());
}
const staffOffered = async (key: string, start: Date) => [...new Set((await offered(key, start)).map((s) => s.staff_id))];

describe('Booking Types: availability and the booking checks', () => {
  beforeAll(async () => {
    businessId = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone) VALUES ($1, 'Booking Types Test Biz', $2, 'active', 'UTC')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET timezone = 'UTC' RETURNING id`, [TENANT_ID, SLUG])).rows[0].id;
    locationId = (await adminPool.query(
      `INSERT INTO sys_locations (business_id, name, slug, status) VALUES ($1, 'Studio', $2, 'active') RETURNING id`, [businessId, `${SLUG}-studio`])).rows[0].id;
    const user = async (suffix: string, role: string) => (await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, $3, $4, 'Tester', 'hashed', $5, 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
      [TENANT_ID, businessId, `${SLUG}-${suffix}@example.com`, suffix, role])).rows[0].id as string;
    ownerId = await user('owner', 'business_owner');
    staffA = await user('anna', 'therapist');
    staffB = await user('ben', 'therapist');
    for (const s of [staffA, staffB]) {
      for (let d = 0; d <= 6; d++) {
        await adminPool.query(`INSERT INTO apt_staff_schedules (user_id, business_id, day_of_week, start_time, end_time) VALUES ($1, $2, $3, '08:00', '20:00')`, [s, businessId, d]);
      }
    }
    for (let i = 0; i < 8; i++) {
      customers.push((await adminPool.query(
        `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
         VALUES ($1, $2, $3, $4, 'Bo', $5)
         ON CONFLICT (business_id, email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`,
        [TENANT_ID, businessId, `CUST-BTYPES-${i}`, `booking-types-${i}@example.com`, `Types ${i}`])).rows[0].id);
    }
    await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Types')`, [businessId]);
    const makeRoom = async (key: string, capacity: number) => {
      room[key] = (await adminPool.query(
        `INSERT INTO res_resources (tenant_id, business_id, name, category, capacity, status) VALUES ($1, $2, $3, 'room', $4, 'active') RETURNING id`,
        [TENANT_ID, businessId, key, capacity])).rows[0].id;
    };
    await makeRoom('Single room', 1);
    await makeRoom('Tank', 3);
    await makeRoom('Gym', 2);

    await makeService('Massage', 'individual', 1, { staff: [staffA, staffB] });
    await makeService('Training', 'shared', 3, { staff: [staffA] });
    await makeService('Family lesson', 'group', 5, { staff: [staffA] });
    await makeService('Red light', 'resource', 1, { rooms: [room['Single room']] });
    await makeService('Float', 'resource', 3, { rooms: [room['Tank']] });
    await makeService('Gym training', 'shared', 3, { staff: [staffB], rooms: [room['Gym']] });
    await makeService('Gym access', 'resource', 1, { rooms: [room['Gym']] });
    // Stage 3: the owner's Gym (10) with Personal Training (Shared, 3, a trainer) and Private Gym Access (Resource, 1).
    await makeRoom('Big gym', 10);
    await makeService('Personal training', 'shared', 3, { staff: [staffA], rooms: [room['Big gym']] });
    await makeService('Private gym access', 'resource', 1, { rooms: [room['Big gym']] });
    // Stage 3: Requires Dedicated Staff decides whether a staff member is needed, whatever the type.
    await makeRoom('Small tank', 3);
    await makeService('Single float', 'resource', 1, { rooms: [room['Small tank']] });
    await makeService('Open class', 'shared', 4, { dedicated: false });
    await makeService('Party room', 'group', 6, { dedicated: false });
    await makeService('Attended sauna', 'resource', 2, { staff: [staffB], dedicated: true });
    await makeService('Self tan', 'individual', 1, { dedicated: false });
  });
  afterEach(async () => { await adminPool.query('DELETE FROM apt_bookings WHERE business_id = $1', [businessId]); });
  afterAll(() => removeTestData({ businessIds: [businessId] }));

  describe('Individual: one customer at a time with a staff member', () => {
    it('offers each free staff member, and a booked one no more at that time', async () => {
      expect((await staffOffered('Massage', at(10))).sort()).toEqual([staffA, staffB].sort());
      await book('Massage', at(10), { staffId: staffA });
      expect(await staffOffered('Massage', at(10))).toEqual([staffB]);
    });
    it('refuses the same staff member twice at the same time, and takes the other one', async () => {
      await book('Massage', at(10), { staffId: staffA });
      await expect(book('Massage', at(10, 30), { staffId: staffA })).rejects.toThrow(/conflicting/i);
      await expect(book('Massage', at(10), { staffId: staffB })).resolves.toBeTruthy();
    });
    it('gives a free staff member when none is chosen, and none when both are taken', async () => {
      await book('Massage', at(11));
      await book('Massage', at(11));
      await expect(book('Massage', at(11))).rejects.toThrow();
    });
  });

  describe('Shared: several customers, each with their own booking, up to Max Capacity', () => {
    it('takes up to 3 people at the same time with one trainer, then is full', async () => {
      for (let i = 0; i < 3; i++) await book('Training', at(12), { staffId: staffA });
      await expect(book('Training', at(12), { staffId: staffA })).rejects.toThrow(/capacity/i);
      expect(await offered('Training', at(12))).toEqual([]);
    });
    it('counts overlapping bookings, whatever their start time', async () => {
      await book('Training', at(12), { staffId: staffA, participantCount: 2 });
      await expect(book('Training', at(12, 30), { staffId: staffA, participantCount: 2 })).rejects.toThrow(/place/i);
      await expect(book('Training', at(12, 30), { staffId: staffA })).resolves.toBeTruthy();
    });
  });

  describe('Group: one booking for a party, up to Max Capacity', () => {
    it('takes a party of 5 in one booking and refuses a party of 6', async () => {
      const party = await book('Family lesson', at(14), { staffId: staffA, participantCount: 5 });
      expect(party.participant_count).toBe(5);
      await expect(book('Family lesson', at(15), { staffId: staffA, participantCount: 6 })).rejects.toThrow(/at most/i);
    });
    it('is full once the parties at the same start time reach Max Capacity', async () => {
      await book('Family lesson', at(14), { staffId: staffA, participantCount: 3 });
      await expect(book('Family lesson', at(14), { staffId: staffA, participantCount: 3 })).rejects.toThrow(/place|capacity/i);
      await expect(book('Family lesson', at(14), { staffId: staffA, participantCount: 2 })).resolves.toBeTruthy();
    });
  });

  describe('Resource: a room or piece of equipment booked on its own', () => {
    it('needs no staff member and is offered while its room is free', async () => {
      const slots = await offered('Red light', at(9));
      expect(slots.length).toBe(1);
      expect(slots[0].staff_id).toBeUndefined();
      const b = await book('Red light', at(9));
      expect(b.staff_id).toBeNull();
      expect(b.resource_id).toBe(room['Single room']);
      expect(await offered('Red light', at(9))).toEqual([]);
      await expect(book('Red light', at(9))).rejects.toThrow();
    });
    it('takes as many people as its room holds', async () => {
      for (let i = 0; i < 3; i++) await book('Float', at(16));
      await expect(book('Float', at(16))).rejects.toThrow(/spot|resource has a conflicting/i);
      expect(await offered('Float', at(16))).toEqual([]);
    });
  });

  describe('A room shared by two services (the Gym)', () => {
    it('counts every service using the room against its capacity', async () => {
      await book('Gym training', at(17), { staffId: staffB });
      await book('Gym access', at(17));
      // The Gym (2 places) is now full for both services.
      await expect(book('Gym access', at(17))).rejects.toThrow(/spot|resource has a conflicting/i);
      await expect(book('Gym training', at(17), { staffId: staffB })).rejects.toThrow(/spot|resource has a conflicting/i);
      expect(await offered('Gym access', at(17))).toEqual([]);
      expect(await offered('Gym training', at(17))).toEqual([]);
    });
    it('records the room on each booking, so the next one counts it', async () => {
      const b = await book('Gym training', at(18), { staffId: staffB });
      expect(b.resource_id).toBe(room['Gym']);
    });
  });
  describe('Stage 3: the Gym example', () => {
    it('lets a trainer take up to 3 people at the same time, each using a Gym place', async () => {
      for (let i = 0; i < 3; i++) {
        const b = await book('Personal training', at(9), { staffId: staffA });
        expect(b.resource_id).toBe(room['Big gym']);
      }
      await expect(book('Personal training', at(9), { staffId: staffA })).rejects.toThrow(/capacity/i);
    });
    it('takes one Private Gym Access booking at a time, beside the people training', async () => {
      for (let i = 0; i < 3; i++) await book('Personal training', at(10), { staffId: staffA });
      await expect(book('Private gym access', at(10))).resolves.toBeTruthy();
      await expect(book('Private gym access', at(10, 30))).rejects.toThrow(/capacity|place/i);
      expect(await offered('Private gym access', at(10))).toEqual([]);
    });
  });

  describe("Stage 3: a Resource service's Max Capacity limits it beside its room", () => {
    it('takes one person at a time when Max Capacity is 1, though the room holds 3', async () => {
      await book('Single float', at(11));
      await expect(book('Single float', at(11))).rejects.toThrow(/capacity|place/i);
      expect(await offered('Single float', at(11))).toEqual([]);
      await expect(book('Single float', at(12))).resolves.toBeTruthy();
    });
  });

  describe('Stage 3: a staff member only when Requires Dedicated Staff is ticked', () => {
    it('offers and books a Shared service without staff when unticked, up to Max Capacity', async () => {
      const slots = await offered('Open class', at(13));
      expect(slots.length).toBe(1);
      expect(slots[0].staff_id).toBeUndefined();
      for (let i = 0; i < 4; i++) expect((await book('Open class', at(13))).staff_id).toBeNull();
      await expect(book('Open class', at(13))).rejects.toThrow(/capacity/i);
    });
    it('books a Group party without staff when unticked', async () => {
      const party = await book('Party room', at(14), { participantCount: 6 });
      expect(party.staff_id).toBeNull();
      expect(party.participant_count).toBe(6);
    });
    it('needs a free staff member for a Resource service when ticked', async () => {
      expect(await staffOffered('Attended sauna', at(15))).toEqual([staffB]);
      const first = await book('Attended sauna', at(15));
      expect(first.staff_id).toBe(staffB);
      // Ben is now busy for the whole appointment, so the sauna has nobody to attend it.
      await expect(book('Attended sauna', at(15))).rejects.toThrow(/staff/i);
      expect(await offered('Attended sauna', at(15))).toEqual([]);
    });
  });
  describe('Stage 3: no staff member, and what the calendar shows', () => {
    it('takes one customer at a time for an Individual service without staff', async () => {
      const first = await book('Self tan', at(16));
      expect(first.staff_id).toBeNull();
      await expect(book('Self tan', at(16, 30))).rejects.toThrow(/capacity|place/i);
      expect(await offered('Self tan', at(16))).toEqual([]);
    });
    it('counts places for a service without staff for several people, and no working staff', async () => {
      await book('Float', at(17));
      const cal = await calendarService.getCalendar({ businessId, view: 'day', date: day() }) as unknown as {
        day_services: Array<{ id: string; staff_working: number; requires_dedicated_staff: boolean }>;
        slot_capacity: Record<string, Record<string, { booked: number; left: number }>>;
      };
      const float = cal.day_services.find((x) => x.id === svc['Float'].id)!;
      expect(float.requires_dedicated_staff).toBe(false);
      expect(float.staff_working).toBe(0);
      expect(cal.slot_capacity[svc['Float'].id]['17:00']).toMatchObject({ booked: 1, left: 2 });
      const massage = cal.day_services.find((x) => x.id === svc['Massage'].id)!;
      expect(massage.staff_working).toBe(2);
    });
  });
  describe('Stage 3: a Shared or Group staff member is busy outside their session', () => {
    afterEach(async () => { await adminPool.query('DELETE FROM evt_events WHERE business_id = $1', [businessId]); });

    it('refuses a Shared booking while its trainer is with another service', async () => {
      await book('Massage', at(9), { staffId: staffA });
      await expect(book('Training', at(9, 30), { staffId: staffA })).rejects.toThrow(/conflicting/i);
    });
    it('refuses a Shared booking while its trainer is at an event', async () => {
      const ev = (await adminPool.query(
        `INSERT INTO evt_events (tenant_id, business_id, place_kind, location_id, title, slug, start_time, end_time, status, created_by)
         VALUES ($1, $2, 'location', $3, 'Staff meeting', $4, $5, $6, 'published', $7) RETURNING id`,
        [TENANT_ID, businessId, locationId, `bt-meeting-${Date.now().toString(36)}`, at(11), at(12), ownerId])).rows[0].id;
      await adminPool.query(`INSERT INTO evt_event_staff (tenant_id, business_id, event_id, user_id, role) VALUES ($1, $2, $3, $4, 'lead')`, [TENANT_ID, businessId, ev, staffA]);
      await expect(book('Training', at(11), { staffId: staffA })).rejects.toThrow(/conflicting/i);
      await expect(book('Training', at(13), { staffId: staffA })).resolves.toBeTruthy();
    });
    it('still lets people join the same Shared session with the same trainer', async () => {
      await book('Training', at(15), { staffId: staffA });
      await expect(book('Training', at(15, 30), { staffId: staffA })).resolves.toBeTruthy();
    });
    it('refuses a Group party that overlaps another party of the same staff member at a different start', async () => {
      await book('Family lesson', at(16), { staffId: staffA, participantCount: 2 });
      await expect(book('Family lesson', at(16, 30), { staffId: staffA, participantCount: 2 })).rejects.toThrow(/conflicting/i);
      await expect(book('Family lesson', at(16), { staffId: staffA, participantCount: 2 })).resolves.toBeTruthy();
    });
  });
});