import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminPool } from '../src/db/pool';
import * as notifications from '../src/services/booking-notifications.service';
import { findOrCreatePerson } from '../src/services/person-identity.service';
import { resetBusinessData } from './helpers/test-business';
import { removeTestData } from './helpers/cleanup';

/**
 * Consent before a message (spec 46 R10). Kept from the Phase 16 marketing tests when Phase 43 retired the
 * marketing routes: the consent and reachability code stays and Campaigns builds on it.
 */
const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BUSINESS_ID: string;

afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));

describe('Consent before a message (spec 46 R10)', () => {
  beforeAll(async () => {
    const { rows } = await adminPool.query<{ id: string }>(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, phone)
       VALUES ($1, 'Consent Test Biz', 'consent-test-biz', 'active', '+34971000000')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [TENANT_ID],
    );
    BUSINESS_ID = rows[0].id;
    await resetBusinessData(BUSINESS_ID);
  });

  it('a booking reminder is not queued for someone who switched reminders off', async () => {
    const { person } = await findOrCreatePerson({ businessId: BUSINESS_ID, tenantId: TENANT_ID, email: 'consent-noreminder@example.com', firstName: 'NoReminder', source: 'manual' });
    const booking = (ref: string) => ({ business_id: BUSINESS_ID, customer_id: person.id, booking_reference: ref, start_time: new Date(Date.now() + 72 * 3600 * 1000).toISOString() });
    const queued = async (ref: string): Promise<number> => (await adminPool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM apt_notification_queue WHERE type = 'booking.reminder' AND recipient_id = $1 AND data->>'booking_reference' = $2`,
      [person.id, ref],
    )).rows[0].n;
    await notifications.queueBookingReminder(booking('CNS-REM-ON'), person.email, [24]);
    expect(await queued('CNS-REM-ON')).toBe(1);
    await adminPool.query(
      `INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source)
       VALUES ($1, $2, $3, 'email', 'reminders', false, 'test')
       ON CONFLICT (tenant_id, customer_id, channel, category) DO UPDATE SET opted_in = false`,
      [TENANT_ID, BUSINESS_ID, person.id],
    );
    await notifications.queueBookingReminder(booking('CNS-REM-OFF'), person.email, [24]);
    expect(await queued('CNS-REM-OFF')).toBe(0);
  });
});
