import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminPool } from '../src/db/pool';
import { resetBusinessData } from './helpers/test-business';
import { removeTestData } from './helpers/cleanup';
import * as selfService from '../src/services/self-check-in.service';
import { getRegistrationLinkCode } from '../src/services/checkin-qr.service';
import { CheckInRefused } from '../src/services/checkin.service';

// Event places at self check-in (spec 51, gap 6, stage 5a; criterion 17): a person registered for one of
// today's events with check-in checks in on the kiosk (phone or email) or from their phone (their link).

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BUSINESS_ID: string;
let STAFF_USER_ID: string;

async function customer(n: number) {
  return (await adminPool.query(
    `INSERT INTO cus_customers (business_id, tenant_id, email, phone, first_name, last_name, reference_number)
     VALUES ($1, $2, $3, $4, $5, 'Selfcheck', $6) RETURNING id`,
    [BUSINESS_ID, TENANT_ID, `esc-${n}@example.test`, `+34 600 77${n} 00${n}`, `Esc${n}`, `ESC-000${n}`],
  )).rows[0].id as string;
}

/** An event of the test business that starts now and lasts an hour. */
async function eventNow(checkIn: boolean) {
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status, check_in_required, created_by)
     VALUES ($1, $2, 'outside', 'ESC Park', $3, 'esc-' || floor(random() * 1e9)::text, NOW(), NOW() + INTERVAL '1 hour', 20, 'published', $4, $5)
     RETURNING id`,
    [TENANT_ID, BUSINESS_ID, checkIn ? 'Morning Yoga' : 'Open Day', checkIn, STAFF_USER_ID],
  )).rows[0].id as string;
}

async function register(eventId: string, customerId: string, status: 'confirmed' | 'pending') {
  return (await adminPool.query(
    `INSERT INTO evt_registrations (event_id, customer_id, reference_number, status, group_size, pay_at)
     VALUES ($1, $2, 'EVT-ESC-' || floor(random() * 1e9)::text, $3, 1, $4) RETURNING id`,
    [eventId, customerId, status, status === 'pending' ? 'reception' : null],
  )).rows[0].id as string;
}

describe('Event places at self check-in (spec 51, gap 6, stage 5a)', () => {
  let yoga: string;
  let paid: string;
  let pendingReg: string;
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));
  beforeAll(async () => {
    BUSINESS_ID = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone) VALUES ($1, 'Event Self Check-in Biz', 'event-self-checkin-biz', 'active', 'Europe/Madrid')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    await resetBusinessData(BUSINESS_ID);
    STAFF_USER_ID = (await adminPool.query(
      `SELECT id FROM usr_users WHERE tenant_id = $1 AND persona <> 'customer' AND status = 'active' ORDER BY created_at LIMIT 1`, [TENANT_ID])).rows[0].id;
    yoga = await eventNow(true);
    paid = await eventNow(true);
    await register(yoga, await customer(1), 'confirmed');
    pendingReg = await register(paid, await customer(2), 'pending');
    await register(await eventNow(false), await customer(3), 'confirmed');
  });

  it('the kiosk finds the place by email, shows the event, and checks the person in once', async () => {
    const { ctx, ambiguous } = await selfService.contextFromKioskInput({ email: 'esc-1@example.test' }, TENANT_ID, BUSINESS_ID);
    expect(ambiguous).toBe(false);
    expect(ctx?.registrationId).toBeTruthy();
    expect(ctx?.bookingId).toBeUndefined();
    const screen = await selfService.selfScreen(ctx!);
    expect(screen.service_name).toBe('Morning Yoga');
    expect(screen.checked_in).toBe(false);
    expect(screen.forms).toEqual([]);
    expect(await selfService.selfCheckIn(ctx!, 'kiosk')).toEqual({ checkedInNow: true });
    expect(await selfService.selfCheckIn(ctx!, 'kiosk')).toEqual({ checkedInNow: false });
    const { rows } = await adminPool.query('SELECT checked_in_at, check_in_method FROM evt_registrations WHERE id = $1', [ctx!.registrationId]);
    expect(rows[0].checked_in_at).not.toBeNull();
    expect(rows[0].check_in_method).toBe('kiosk');
    expect((await selfService.selfScreen(ctx!)).checked_in).toBe(true);
  });

  it('the kiosk finds the place by phone number too', async () => {
    const { ctx } = await selfService.contextFromKioskInput({ phone: '+34 600 772 002' }, TENANT_ID, BUSINESS_ID);
    expect(ctx?.registrationId).toBe(pendingReg);
  });

  it('a place with its registration fee to pay is sent to the front desk', async () => {
    const { ctx } = await selfService.contextFromKioskInput({ email: 'esc-2@example.test' }, TENANT_ID, BUSINESS_ID);
    await expect(selfService.selfCheckIn(ctx!, 'kiosk')).rejects.toBeInstanceOf(CheckInRefused);
    await expect(selfService.selfCheckIn(ctx!, 'kiosk')).rejects.toThrow(/front desk/i);
  });

  it('an event without check-in is not offered at the kiosk', async () => {
    const { ctx } = await selfService.contextFromKioskInput({ email: 'esc-3@example.test' }, TENANT_ID, BUSINESS_ID);
    expect(ctx).toBeNull();
  });

  it("checks in from the phone with the registration's personal link", async () => {
    const reg = await register(yoga, await customer(4), 'confirmed');
    const code = await getRegistrationLinkCode(TENANT_ID, reg);
    expect(await getRegistrationLinkCode(TENANT_ID, reg)).toBe(code);
    const ctx = await selfService.contextFromLinkCode(code);
    expect(ctx?.registrationId).toBe(reg);
    expect(await selfService.selfCheckIn(ctx!, 'qr_self')).toEqual({ checkedInNow: true });
    const { rows } = await adminPool.query('SELECT check_in_method FROM evt_registrations WHERE id = $1', [reg]);
    expect(rows[0].check_in_method).toBe('qr_self');
  });

  it('the kiosk session carries the event place, and nothing else can be made of it', async () => {
    const ctx = { tenantId: TENANT_ID, businessId: BUSINESS_ID, customerId: '00000000-0000-0000-0000-000000000009', registrationId: pendingReg };
    expect(selfService.readSession(selfService.createSession(ctx))).toEqual(ctx);
    expect(selfService.readSession(selfService.createSession({ ...ctx, bookingId: 'x' }))).toBeNull();
  });
});
