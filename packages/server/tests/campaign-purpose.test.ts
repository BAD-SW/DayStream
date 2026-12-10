import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { preferenceToken } from '../src/services/campaign-preferences.service';

// Phase 43, part 7b-2 (owner, 10 Dec 2026; design 5.1a): Marketing campaigns by email or post with marketing consent;
// Non-marketing campaigns on every channel to everyone who has not stopped service messages; the type locked once
// sent; service messages on the preference page and the one-click stop.

const sent: Array<{ to?: string; headers?: Record<string, string> }> = [];
vi.mock('nodemailer', async (orig) => {
  const real = await orig<typeof import('nodemailer')>();
  const fake = { sendMail: async (m: { to?: string; headers?: Record<string, string> }) => { sent.push(m); return { messageId: `<p-${sent.length}@x>` }; } };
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
async function customer(key: string, email: string, marketing: boolean, serviceOff = false): Promise<void> {
  C[key] = (await adminPool.query(
    `INSERT INTO cus_customers (tenant_id, business_id, reference_number, first_name, last_name, email, city) VALUES ($1, $2, $3, $4, 'Kind', $5, 'Typeville') RETURNING id`,
    [TENANT_ID, BIZ, `PUR-${key}-${crypto.randomUUID().slice(0, 6)}`, key, email])).rows[0].id;
  if (marketing) await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, 'email', 'marketing', true, 'test')`, [TENANT_ID, BIZ, C[key]]);
  if (serviceOff) await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, 'email', 'service', false, 'test')`, [TENANT_ID, BIZ, C[key]]);
}
async function campaign(name: string, body: Record<string, unknown>): Promise<string> {
  const id = (await request('POST', u(''), { name }, OWNER)).body.data.id as string;
  const r = await request('PUT', u(`/${id}`), { criteria: [{ kind: 'city', values: ['Typeville'] }], template_id: TEMPLATE, ...body }, OWNER);
  expect(r.statusCode).toBe(200);
  return id;
}
const receivers = async (id: string) => (await adminPool.query<{ customer_id: string }>(
  `SELECT customer_id FROM cmp_deliveries WHERE campaign_id = $1 AND status = 'sent' ORDER BY customer_id`, [id])).rows.map((r) => r.customer_id).sort();

describe('Marketing and Non-marketing campaigns (Phase 43, part 7b-2)', () => {
  beforeAll(async () => {
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Purpose Biz', 'cmp-purpose-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-purpose-owner@example.com', 'Pur', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*', 'customers:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-purpose-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    await request('PUT', `/api/v1/messaging-providers/email?business_id=${BIZ}`, { provider: 'smtp', host: 'smtp.example.com', port: 587, from_email: 'news@example.com' }, OWNER);
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Purpose template' }, OWNER)).body.data.id;
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/email/en?business_id=${BIZ}`, { subject: 'Hello', body: '<p>Hi {{customer_first_name}}</p>' }, OWNER);
    await customer('Agreed', 'agreed@type.test', true);
    await customer('Silent', 'silent@type.test', false);
    await customer('Stopped', 'stopped@type.test', false, true);
  });
  afterAll(async () => {
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('starts as Marketing, which allows only email and post', async () => {
    const id = (await request('POST', u(''), { name: 'Offer' }, OWNER)).body.data.id as string;
    expect((await request('GET', u(`/${id}`), undefined, OWNER)).body.data).toMatchObject({ purpose: 'marketing', has_runs: false });
    const bad = await request('PUT', u(`/${id}`), { channels: ['email', 'sms'], default_channel: 'email' }, OWNER);
    expect(bad.statusCode).toBe(400);
    expect((await request('PUT', u(`/${id}`), { purpose: 'service', channels: ['email', 'sms'], default_channel: 'email' }, OWNER)).statusCode).toBe(200);
    // This business has email but no SMS connection.
    expect((await request('GET', u(`/${id}/unconnected`), undefined, OWNER)).body.data).toEqual(['sms']);
    expect((await request('PUT', u(`/${id}`), { purpose: 'nonsense' }, OWNER)).statusCode).toBe(400);
    // A Marketing campaign left with a channel it may not use (from before the types) is not ready.
    await adminPool.query(`UPDATE cmp_campaigns SET purpose = 'marketing' WHERE id = $1`, [id]);
    expect((await request('GET', u(`/${id}/readiness`), undefined, OWNER)).body.data).toContainEqual({ reason: 'channel_not_allowed', channel: 'sms' });
  });

  it('sends Marketing to those who agreed, Non-marketing to everyone who has not stopped service messages', async () => {
    const marketing = await campaign('Promo', { channels: ['email'], default_channel: 'email' });
    const preview = (await request('POST', u(`/${marketing}/audience/preview`), { criteria: [{ kind: 'city', values: ['Typeville'] }], channels: ['email'], default_channel: 'email' }, OWNER)).body.data;
    expect(preview.receiving).toBe(1);
    expect((await request('POST', u(`/${marketing}/run-now`), {}, OWNER)).statusCode).toBe(200);
    expect(await receivers(marketing)).toEqual([C.Agreed]);

    const service = await campaign('Closed Monday', { purpose: 'service', channels: ['email'], default_channel: 'email' });
    const servicePreview = (await request('POST', u(`/${service}/audience/preview`), { purpose: 'service', criteria: [{ kind: 'city', values: ['Typeville'] }], channels: ['email'], default_channel: 'email' }, OWNER)).body.data;
    expect(servicePreview).toMatchObject({ matched: 3, receiving: 2 });
    sent.length = 0;
    expect((await request('POST', u(`/${service}/run-now`), {}, OWNER)).statusCode).toBe(200);
    expect(await receivers(service)).toEqual([C.Agreed, C.Silent].sort());
    // Its one-click stop switches off service messages, not offers.
    expect(sent[0].headers?.['List-Unsubscribe']).toContain('category=service');

    // Once sent, the type is locked.
    const locked = await request('PUT', u(`/${service}`), { purpose: 'marketing' }, OWNER);
    expect(locked.statusCode).toBe(409);
    expect((await request('GET', u(`/${service}`), undefined, OWNER)).body.data).toMatchObject({ purpose: 'service', has_runs: true });
  });

  it('shows and changes service messages on the preference page and by the one-click stop', async () => {
    const token = preferenceToken(C.Silent);
    const page = (await request('GET', `/api/v1/public/campaign-preferences/${token}`)).body.data;
    expect(page.channels.find((c: { channel: string }) => c.channel === 'email')).toEqual({ channel: 'email', subscribed: false, service: true });
    await request('PUT', `/api/v1/public/campaign-preferences/${token}`, { service: { email: false } });
    const after = (await request('GET', `/api/v1/public/campaign-preferences/${token}`)).body.data;
    expect(after.channels.find((c: { channel: string }) => c.channel === 'email')).toMatchObject({ subscribed: false, service: false });
    await request('PUT', `/api/v1/public/campaign-preferences/${token}`, { service: { email: true } });
    const one = await request('POST', `/api/v1/public/campaign-preferences/${token}/unsubscribe?channel=email&category=service`);
    expect(one.body.data).toEqual({ unsubscribed: 'email', category: 'service' });
    const final = (await request('GET', `/api/v1/public/campaign-preferences/${token}`)).body.data;
    expect(final.channels.find((c: { channel: string }) => c.channel === 'email')).toMatchObject({ service: false });
  });
  it('lets staff see and change offers and service messages per channel on the profile', async () => {
    const c = (path: string) => `/api/v1/customers/${C.Agreed}/consent${path}?business_id=${BIZ}`;
    const state = (await request('GET', c(''), undefined, OWNER)).body.data as Array<{ channel: string; marketing: boolean; service: boolean }>;
    expect(state.find((r) => r.channel === 'email')).toMatchObject({ marketing: true, service: true });
    // Letters are on until switched off.
    expect(state.find((r) => r.channel === 'post')).toMatchObject({ marketing: true, service: true });
    expect((await request('PUT', c(''), { channel: 'post', category: 'marketing', given: false }, OWNER)).statusCode).toBe(200);
    // Turning letters back on asks for no evidence; offers by SMS do.
    expect((await request('PUT', c(''), { channel: 'post', category: 'marketing', given: true }, OWNER)).statusCode).toBe(200);
    expect((await request('PUT', c(''), { channel: 'sms', category: 'marketing', given: true }, OWNER)).statusCode).toBe(400);
    const after = (await request('PUT', c(''), { channel: 'email', category: 'service', given: false }, OWNER)).body.data as Array<{ channel: string; service: boolean }>;
    expect(after.find((r) => r.channel === 'email')!.service).toBe(false);
    const history = (await request('GET', c('/history'), undefined, OWNER)).body.data as Array<{ channel: string; category: string; method: string }>;
    expect(history.some((e) => e.channel === 'email' && e.category === 'service' && e.method === 'staff_entry')).toBe(true);
  });
});