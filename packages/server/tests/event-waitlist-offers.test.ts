import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminPool } from '../src/db/pool';
import { resetBusinessData } from './helpers/test-business';
import { removeTestData } from './helpers/cleanup';
import { addToWaitlist, promoteFromWaitlist, runWaitlistOffers } from '../src/services/event-waitlist.service';
import { registerForEvent } from '../src/services/event-registration.service';

// Waiting-list offers (spec 51, gap 6, stage 5b; criterion 18): on a paid event the next person is offered a
// place that opens and it is held for them for the event's offer hold, never past the start; an offer not
// taken passes to the next person; on a free event the next person is given the place at once.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BUSINESS_ID: string;
let STAFF_USER_ID: string;
let N = 0;

async function customer() {
  N += 1;
  return (await adminPool.query(
    `INSERT INTO cus_customers (business_id, tenant_id, email, first_name, last_name, reference_number)
     VALUES ($1, $2, $3, $4, 'Waiting', $5) RETURNING id`,
    [BUSINESS_ID, TENANT_ID, `ewo-${N}@example.test`, `Ewo${N}`, `EWO-${String(N).padStart(4, '0')}`],
  )).rows[0].id as string;
}

/** A published event of the test business; paid at €25 unless free. */
async function event(opts: { capacity: number; free?: boolean; startsIn?: string; hold?: number }) {
  return (await adminPool.query(
    `INSERT INTO evt_events (tenant_id, business_id, place_kind, place_name, title, slug, start_time, end_time, capacity, status,
                             is_free, fee_cents, check_in_required, offer_hold_hours, created_by)
     VALUES ($1, $2, 'outside', 'EWO Park', 'Waitlist Test', 'ewo-' || floor(random() * 1e9)::text,
             NOW() + $3::interval, NOW() + $3::interval + INTERVAL '2 hours', $4, 'published', $5, $6, true, $7, $8)
     RETURNING id`,
    [TENANT_ID, BUSINESS_ID, opts.startsIn ?? '2 days', opts.capacity, !!opts.free, opts.free ? null : 2500, opts.hold ?? 4, STAFF_USER_ID],
  )).rows[0].id as string;
}

const entry = async (id: string) => (await adminPool.query('SELECT status, expires_at, group_size FROM evt_waitlist WHERE id = $1', [id])).rows[0];
const cancel = (regId: string) => adminPool.query(`UPDATE evt_registrations SET status = 'cancelled', cancelled_at = NOW() WHERE id = $1`, [regId]);

describe('Waiting-list offers (spec 51, gap 6, stage 5b)', () => {
  afterAll(() => removeTestData({ businessIds: [BUSINESS_ID] }));
  beforeAll(async () => {
    BUSINESS_ID = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone) VALUES ($1, 'Event Waitlist Biz', 'event-waitlist-offers-biz', 'active', 'Europe/Madrid')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    await resetBusinessData(BUSINESS_ID);
    STAFF_USER_ID = (await adminPool.query(
      `SELECT id FROM usr_users WHERE tenant_id = $1 AND persona <> 'customer' AND status = 'active' ORDER BY created_at LIMIT 1`, [TENANT_ID])).rows[0].id;
  });

  it('a paid place that opens is offered to the next person and held; nobody else can take it; they take it by registering', async () => {
    const ev = await event({ capacity: 1 });
    const first = await registerForEvent(ev, { customerId: await customer() });
    const waiting = await customer();
    const w = await addToWaitlist(ev, waiting);
    await cancel(first.id);
    const done = await promoteFromWaitlist(ev);
    expect(done).toEqual([expect.objectContaining({ entryId: w.id, kind: 'offered' })]);
    const offered = await entry(w.id);
    expect(offered.status).toBe('notified');
    const heldFor = new Date(offered.expires_at).getTime() - Date.now();
    expect(heldFor).toBeGreaterThan(3.9 * 3600000);
    expect(heldFor).toBeLessThanOrEqual(4 * 3600000);
    // The offer email is queued.
    const { rows: mail } = await adminPool.query(`SELECT 1 FROM apt_notification_queue WHERE type = 'event.waitlist_offer' AND recipient_id = $1`, [waiting]);
    expect(mail.length).toBe(1);
    // The held place is not free for someone else.
    await expect(registerForEvent(ev, { customerId: await customer() })).rejects.toThrow(/capacity/i);
    // Taking it.
    const reg = await registerForEvent(ev, { customerId: waiting, waitlistEntryId: w.id, payAt: 'reception' });
    expect(reg.status).toBe('pending');
    expect((await entry(w.id)).status).toBe('confirmed');
  });

  it('an offer not taken in time passes to the next person', async () => {
    const ev = await event({ capacity: 1 });
    const first = await registerForEvent(ev, { customerId: await customer() });
    const a = await addToWaitlist(ev, await customer());
    const b = await addToWaitlist(ev, await customer());
    await cancel(first.id);
    await promoteFromWaitlist(ev);
    expect((await entry(a.id)).status).toBe('notified');
    expect((await entry(b.id)).status).toBe('waiting');
    await adminPool.query(`UPDATE evt_waitlist SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [a.id]);
    await runWaitlistOffers();
    expect((await entry(a.id)).status).toBe('expired');
    expect((await entry(b.id)).status).toBe('notified');
  });

  it('the hold never runs past the start', async () => {
    const ev = await event({ capacity: 1, startsIn: '1 hour', hold: 4 });
    const first = await registerForEvent(ev, { customerId: await customer() });
    const w = await addToWaitlist(ev, await customer());
    await cancel(first.id);
    await promoteFromWaitlist(ev);
    const { rows } = await adminPool.query('SELECT start_time FROM evt_events WHERE id = $1', [ev]);
    expect(new Date((await entry(w.id)).expires_at).getTime()).toBe(new Date(rows[0].start_time).getTime());
  });

  it('on a free event the next person is given the place at once', async () => {
    const ev = await event({ capacity: 1, free: true });
    const first = await registerForEvent(ev, { customerId: await customer() });
    const waiting = await customer();
    const w = await addToWaitlist(ev, waiting, 1);
    await cancel(first.id);
    const done = await promoteFromWaitlist(ev);
    expect(done).toEqual([expect.objectContaining({ kind: 'registered' })]);
    expect((await entry(w.id)).status).toBe('confirmed');
    const { rows } = await adminPool.query(`SELECT status FROM evt_registrations WHERE event_id = $1 AND customer_id = $2`, [ev, waiting]);
    expect(rows[0].status).toBe('confirmed');
  });

  it('keeps the line: a group that does not fit waits, and nobody behind it jumps ahead', async () => {
    const ev = await event({ capacity: 2 });
    const r1 = await registerForEvent(ev, { customerId: await customer() });
    await registerForEvent(ev, { customerId: await customer() });
    const group = await addToWaitlist(ev, await customer(), 2);
    const single = await addToWaitlist(ev, await customer(), 1);
    expect((await entry(group.id)).group_size).toBe(2);
    await cancel(r1.id);
    expect(await promoteFromWaitlist(ev)).toEqual([]);
    expect((await entry(group.id)).status).toBe('waiting');
    expect((await entry(single.id)).status).toBe('waiting');
  });
});
