import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { runCampaigns } from '../src/services/campaign-runs.service';
import { nextOccurrence, parseLocal } from '../src/services/campaign-schedule.service';
import { getAvailableJobTypes } from '../src/jobs/job-registry';
import { preferenceToken } from '../src/services/campaign-preferences.service';

// Phase 43, part 5 (When): readiness, fixed and recurring schedules in the business's time zone, the campaign runs
// job (deliveries prepared, agreement checked again, each customer's language, placeholders filled), channels not
// connected recorded as not sent, the resend rule, pause and resume, and the business's sending switch.

const sent: Array<{ to?: string; subject?: string; html?: string; text?: string }> = [];
vi.mock('nodemailer', async (orig) => {
  const real = await orig<typeof import('nodemailer')>();
  const fake = { sendMail: async (m: { to?: string; subject?: string; html?: string; text?: string }) => {
    if (String(m.to).includes('gone')) throw new Error('550 5.1.1 <gus-gone@runs.test>: Recipient address rejected: User unknown');
    sent.push(m); return { messageId: `<run-${sent.length}@x>` };
  } };
  return { ...real, default: { ...real, createTransport: () => fake, getTestMessageUrl: () => false }, createTransport: () => fake };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ = ''; let OWNER = ''; let TEMPLATE = '';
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
const u = (path: string) => `/api/v1/campaigns${path}${path.includes('?') ? '&' : '?'}business_id=${BIZ}`;
async function customer(key: string, fields: Record<string, unknown>, consentOn: string[]): Promise<void> {
  const cols = ['tenant_id', 'business_id', 'reference_number', 'first_name', 'last_name', ...Object.keys(fields)];
  const vals = [TENANT_ID, BIZ, `RUN-${key}-${crypto.randomUUID().slice(0, 6)}`, key, 'Runner', ...Object.values(fields)];
  C[key] = (await adminPool.query(`INSERT INTO cus_customers (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, vals)).rows[0].id;
  for (const ch of consentOn) {
    await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, $4, 'marketing', true, 'test')`,
      [TENANT_ID, BIZ, C[key], ch]);
  }
}
async function newCampaign(name: string, channels = ['email'], city = 'Runville'): Promise<string> {
  const id = (await request('POST', u(''), { name }, OWNER)).body.data.id as string;
  const r = await request('PUT', u(`/${id}`), { criteria: [{ kind: 'city', values: [city] }], channels, default_channel: 'email', template_id: TEMPLATE }, OWNER);
  expect(r.statusCode).toBe(200);
  return id;
}
const deliveries = async (campaignId: string) => (await adminPool.query<{ customer_id: string; status: string; error: string | null; language: string | null }>(
  `SELECT customer_id, status, error, language FROM cmp_deliveries WHERE campaign_id = $1 ORDER BY created_at`, [campaignId])).rows;
const status = async (id: string) => (await adminPool.query<{ status: string; paused_reason: string | null; next_run_at: Date | null }>(
  `SELECT status, paused_reason, next_run_at FROM cmp_campaigns WHERE id = $1`, [id])).rows[0];

describe('Campaign When and runs (Phase 43, part 5)', () => {
  beforeAll(async () => {
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language, languages) VALUES ($1, 'Runs Biz', 'cmp-runs-biz', 'active', 'Europe/Madrid', 'EUR', 'en', ARRAY['es'])
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name, languages = EXCLUDED.languages RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-runs-owner@example.com', 'Run', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-runs-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    await request('PUT', `/api/v1/messaging-providers/email?business_id=${BIZ}`, { provider: 'smtp', host: 'smtp.example.com', port: 587, username: 'u', password: 'p', from_email: 'news@example.com' }, OWNER);
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Runs template' }, OWNER)).body.data.id;
    await customer('Ana', { email: 'ana@runs.test', city: 'Runville', preferred_language: 'es' }, ['email']);
    await customer('Ben', { email: 'ben@runs.test', city: 'Runville' }, ['email']);
    await customer('Cara', { email: 'cara@runs.test', city: 'Runville' }, []);
    await customer('Dan', { email: 'dan@runs.test', phone: '+34600000009', address_line: '1 Run Street', city: 'Runville', preferred_channel: 'post' }, ['email', 'sms']);
  });
  afterAll(async () => {
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('works out recurring times in the business\'s own wall clock', () => {
    const tz = 'Europe/Madrid';
    // Months keep the day, or the month's last day.
    const jan31 = parseLocal('2027-01-31T10:00', tz)!;
    expect(nextOccurrence(jan31, 1, 'months', tz, jan31).toISOString()).toBe(parseLocal('2027-02-28T10:00', tz)!.toISOString());
    // Weeks keep 10:00 across the change to summer time (28 March 2027).
    const mar22 = parseLocal('2027-03-22T10:00', tz)!;
    expect(nextOccurrence(mar22, 1, 'weeks', tz, mar22).toISOString()).toBe(parseLocal('2027-03-29T10:00', tz)!.toISOString());
    // Missed times are not made up: the next one after now.
    const start = new Date(Date.now() - 3.5 * 3_600_000);
    const next = nextOccurrence(start, 1, 'hours', tz, new Date());
    expect(next.getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
    expect(next.getTime()).toBeGreaterThan(Date.now());
  });

  it('will not start until the template has a version for each channel in the main language', async () => {
    const id = await newCampaign('Not ready', ['email', 'post']);
    const r = await request('POST', u(`/${id}/schedule`), { kind: 'fixed', now: true }, OWNER);
    expect(r.statusCode).toBe(409);
    expect(r.body.details).toEqual([{ reason: 'missing_version', channel: 'email', language: 'en' }, { reason: 'missing_version', channel: 'post', language: 'en' }]);
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/email/en?business_id=${BIZ}`, { subject: 'Hello {{customer_first_name}}', body: '<p>Hi {{customer_first_name}} from {{business_name}}</p>' }, OWNER);
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/email/es?business_id=${BIZ}`, { subject: 'Hola {{customer_first_name}}', body: '<p>Hola {{customer_first_name}}</p>' }, OWNER);
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/post/en?business_id=${BIZ}`, { body: '<p>Hi {{customer_first_name}}</p>' }, OWNER);
    expect((await request('GET', u(`/${id}/readiness`), undefined, OWNER)).body.data).toEqual([]);
    const past = await request('POST', u(`/${id}/schedule`), { kind: 'fixed', send_at: '2020-01-01T10:00' }, OWNER);
    expect(past.statusCode).toBe(400);
  });

  it('sends a fixed campaign: each customer in their language, agreement checked, a letter for the one who prefers post', async () => {
    const id = await newCampaign('Fixed now', ['email', 'post']);
    const r = await request('POST', u(`/${id}/schedule`), { kind: 'fixed', now: true }, OWNER);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.status).toBe('scheduled');
    sent.length = 0;
    const summary = await runCampaigns(new Date(Date.now() + 1000));
    // Ana and Ben by email; Dan, who prefers post, gets a letter (part 7c).
    expect(summary).toMatchObject({ started: 1, sent: 3, finished: 1 });
    const subjects = sent.map((m) => `${m.to}:${m.subject}`).sort();
    expect(subjects).toEqual(['ana@runs.test:Hola Ana', 'ben@runs.test:Hello Ben']);
    expect(sent.find((m) => m.to === 'ben@runs.test')!.html).toContain('Hi Ben from Runs Biz');
    const d = await deliveries(id);
    expect(d.find((x) => x.customer_id === C.Dan)).toMatchObject({ status: 'produced', error: null });
    expect(d.some((x) => x.customer_id === C.Cara)).toBe(false);
    expect(d.find((x) => x.customer_id === C.Ana)!.language).toBe('es');
    expect((await status(id)).status).toBe('completed');
    // "One time" is not once ever (owner, 8 Dec 2026): a completed campaign can be changed and given a new time,
    // and is then sent again to everyone it reaches, those who received it before included.
    expect((await request('PUT', u(`/${id}`), { name: 'Fixed now, again' }, OWNER)).statusCode).toBe(200);
    const later = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .format(new Date(Date.now() + 60_000)).replace(' ', 'T');
    const again = await request('POST', u(`/${id}/schedule`), { kind: 'fixed', send_at: later }, OWNER);
    expect(again.statusCode).toBe(200);
    expect(again.body.data.status).toBe('scheduled');
    sent.length = 0;
    await runCampaigns(new Date(Date.now() + 2 * 60_000));
    expect(sent.map((m) => m.to).sort()).toEqual(['ana@runs.test', 'ben@runs.test']);
    expect((await status(id)).status).toBe('completed');
    const runs = await request('GET', u(`/${id}/runs`), undefined, OWNER);
    expect(runs.body.data.total).toBe(2);
    expect(runs.body.data.rows[1]).toMatchObject({ status: 'finished', matched: 3, sent: 3, skipped: 0, pending: 0, letters: 1 });
  });

  it('runs a recurring campaign at its times, without resending to people who already received it unless asked', async () => {
    const id = await newCampaign('Recurring');
    const start = new Date(Date.now() + 60_000);
    const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(start).replace(' ', 'T');
    // At most every 15 minutes (owner, 8 Dec 2026).
    const tooOften = await request('POST', u(`/${id}/schedule`), { kind: 'recurring', starts_at: local, every_value: 5, every_unit: 'minutes', resend_to_previous: false }, OWNER);
    expect(tooOften.statusCode).toBe(400);
    expect(tooOften.body.error).toContain('15 minutes');
    const r = await request('POST', u(`/${id}/schedule`), { kind: 'recurring', starts_at: local, every_value: 1, every_unit: 'days', resend_to_previous: false }, OWNER);
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'active', schedule_kind: 'recurring', every_unit: 'days' });
    expect((await runCampaigns()).started).toBe(0);
    sent.length = 0;
    await runCampaigns(new Date(Date.now() + 2 * 60_000));
    // Email only: Dan's preferred post is not used, so he gets the default (email), on which he agreed.
    expect(sent).toHaveLength(3);
    // The next time is a day later; brought forward, nobody gets it twice.
    const next = (await status(id)).next_run_at!;
    expect(new Date(next).getTime() - start.getTime()).toBeGreaterThan(23 * 3_600_000);
    await adminPool.query(`UPDATE cmp_campaigns SET next_run_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [id]);
    sent.length = 0;
    await runCampaigns();
    expect(sent).toHaveLength(0);
    // Nobody new: no run is recorded, only when it last checked.
    expect((await request('GET', u(`/${id}/runs`), undefined, OWNER)).body.data.total).toBe(1);
    expect((await request('GET', u(`/${id}`), undefined, OWNER)).body.data.last_checked_at).not.toBeNull();
    await adminPool.query(`UPDATE cmp_campaigns SET next_run_at = NOW() - INTERVAL '1 minute', resend_to_previous = true WHERE id = $1`, [id]);
    await runCampaigns();
    expect(sent).toHaveLength(3);
  });

  it('pauses and resumes; a campaign switched off for the business is held until resumed', async () => {
    const id = await newCampaign('Paused');
    await request('POST', u(`/${id}/schedule`), { kind: 'fixed', now: true }, OWNER);
    expect((await request('POST', u(`/${id}/pause`), {}, OWNER)).body.data.status).toBe('paused');
    sent.length = 0;
    await runCampaigns(new Date(Date.now() + 1000));
    expect(sent).toHaveLength(0);
    expect((await request('POST', u(`/${id}/resume`), {}, OWNER)).body.data.status).toBe('scheduled');
    // Sending switched off on Settings > Processes: a fixed campaign that comes due is held.
    expect((await request('PUT', u('/sending'), { enabled: false }, OWNER)).body.data.enabled).toBe(false);
    await runCampaigns(new Date(Date.now() + 1000));
    expect(await status(id)).toMatchObject({ status: 'paused', paused_reason: 'sending_off' });
    expect(sent).toHaveLength(0);
    await request('PUT', u('/sending'), { enabled: true }, OWNER);
    // Switching back on sends nothing by itself; resuming does.
    await runCampaigns(new Date(Date.now() + 1000));
    expect(sent).toHaveLength(0);
    await request('POST', u(`/${id}/resume`), {}, OWNER);
    await runCampaigns(new Date(Date.now() + 1000));
    expect(sent).toHaveLength(3);
  });

  it('Run now sends at once and leaves the schedule as it was; not while sending is off', async () => {
    const id = await newCampaign('Run now');
    sent.length = 0;
    const r = await request('POST', u(`/${id}/run-now`), {}, OWNER);
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({ matched: 3, sent: 3, pending: 0 });
    expect(sent).toHaveLength(3);
    expect(await status(id)).toMatchObject({ status: 'draft', next_run_at: null });
    const runs = await request('GET', u(`/${id}/runs`), undefined, OWNER);
    expect(runs.body.data.rows[0]).toMatchObject({ status: 'finished', sent: 3 });
    // Again: a draft is not recurring, so everyone gets it again (a test is meant to be repeatable).
    expect((await request('POST', u(`/${id}/run-now`), {}, OWNER)).body.data.sent).toBe(3);
    await request('PUT', u('/sending'), { enabled: false }, OWNER);
    const off = await request('POST', u(`/${id}/run-now`), {}, OWNER);
    expect(off.statusCode).toBe(409);
    expect(off.body.code).toBe('SENDING_OFF');
    await request('PUT', u('/sending'), { enabled: true }, OWNER);
  });

  it('Results: totals across sends, who is behind each, and unsubscribes counted for the campaign they came from', async () => {
    const id = await newCampaign('Results');
    await request('POST', u(`/${id}/run-now`), {}, OWNER);
    await request('POST', u(`/${id}/run-now`), {}, OWNER);
    const totals = await request('GET', u(`/${id}/results`), undefined, OWNER);
    expect(totals.body.data).toMatchObject({ sends: 2, matched: 6, sent: 6, failed: 0, not_sent: 0, unsubscribed: 0, waiting: 0 });
    // Ben stops email from his preference link: it counts for this campaign (his latest email from it).
    const stop = await request('PUT', `/api/v1/public/campaign-preferences/${preferenceToken(C.Ben)}`, { email: false });
    expect(stop.statusCode).toBe(200);
    expect((await request('GET', u(`/${id}/results`), undefined, OWNER)).body.data.unsubscribed).toBe(1);
    const who = await request('GET', u(`/${id}/results/people?kind=unsubscribed`), undefined, OWNER);
    expect(who.body.data.total).toBe(1);
    expect(who.body.data.rows[0]).toMatchObject({ customer_id: C.Ben, status: 'sent' });
    expect((await request('GET', u(`/${id}/results/people?kind=everything`), undefined, OWNER)).statusCode).toBe(400);
    // Agreeing again for the other tests.
    await adminPool.query(`UPDATE mkt_communication_preferences SET opted_in = true WHERE customer_id = $1 AND channel = 'email' AND category = 'marketing'`, [C.Ben]);
  });

  it('marks an address the email server says does not exist as not working, so later sends leave it out', async () => {
    await customer('Gus', { email: 'gus-gone@runs.test', city: 'Gonetown' }, ['email']);
    const id = await newCampaign('Gone', ['email'], 'Gonetown');
    const first = await request('POST', u(`/${id}/run-now`), {}, OWNER);
    expect(first.body.data).toMatchObject({ matched: 1, sent: 0, failed: 1 });
    expect((await adminPool.query(`SELECT email_deliverability FROM cus_customers WHERE id = $1`, [C.Gus])).rows[0].email_deliverability).toBe('invalid');
    const failed = await request('GET', u(`/${id}/results/people?kind=failed`), undefined, OWNER);
    expect(failed.body.data.rows[0]).toMatchObject({ customer_id: C.Gus, status: 'bounced' });
    expect(failed.body.data.rows[0].error).toContain('User unknown');
    // Next time Gus is left out before anything is prepared (address not working).
    const preview = await request('POST', u(`/${id}/audience/preview`), { criteria: [{ kind: 'city', values: ['Gonetown'] }], channels: ['email'], default_channel: 'email', list: 'excluded' }, OWNER);
    expect(preview.body.data.rows[0]).toMatchObject({ first_name: 'Gus', excluded: 'undeliverable' });
  });

  it('replaces the old Campaigns process: no schedule for it on Settings > Processes', () => {
    expect(getAvailableJobTypes().map((j) => j.type)).not.toContain('campaign_dispatch');
  });
});
