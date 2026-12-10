import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { keywordOf } from '../src/services/twilio-webhooks.service';

// Phase 43, part 7a (design 5.2a): the business's Twilio connection, campaign SMS (E.164, the stop line, opted-out and
// invalid numbers, trial accounts), and Twilio's signed status and inbound calls (delivered, STOP, START, replies).
// Twilio itself is never called: the gateway is replaced, its signature check is the real one.

const texts: Array<{ to: string; body: string; statusCallback?: string | null }> = [];
let accountType = 'Full';
vi.mock('../src/services/twilio-gateway', async (orig) => {
  const real = await orig<typeof import('../src/services/twilio-gateway')>();
  return {
    ...real,
    fetchAccount: async (creds: { accountSid: string; authToken: string }) => {
      if (creds.authToken === 'wrong'.padEnd(32, '0')) throw new real.TwilioError('Authenticate', 20003, 401);
      return { name: 'Test', type: accountType, status: 'active' };
    },
    sendSms: async (_c: unknown, input: { to: string; body: string; statusCallback?: string | null }) => {
      if (input.to.endsWith('0001')) throw new real.TwilioError('Attempt to send to unsubscribed recipient', 21610, 400);
      if (input.to.endsWith('0002')) throw new real.TwilioError("The 'To' number is not a valid phone number.", 21211, 400);
      texts.push(input);
      return { sid: `SM${crypto.randomBytes(16).toString('hex')}`, status: 'queued' };
    },
  };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const BASE = 'https://tunnel.example.test';
let BIZ = ''; let OWNER = ''; let TEMPLATE = ''; let CONNECTION = '';
const userIds: string[] = [];
const C: Record<string, string> = {};

interface Res { statusCode: number; text: string; body: { data?: any; error?: string; code?: string } }
function request(method: string, path: string, body?: unknown, token?: string, form?: { fields: Record<string, string>; signature: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = form ? new URLSearchParams(form.fields).toString() : body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: {
          'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(form ? { 'X-Twilio-Signature': form.signature } : {}),
        },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); let b = {}; try { b = JSON.parse(d); } catch { /* not JSON */ } resolve({ statusCode: res.statusCode!, text: d, body: b }); });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
/** Twilio's signature: HMAC-SHA1 over the address and the fields in name order. */
function sign(url: string, fields: Record<string, string>, token = TOKEN): string {
  const data = url + Object.keys(fields).sort().map((k) => k + fields[k]).join('');
  return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
}
function twilioCall(kind: 'status' | 'inbound', fields: Record<string, string>, signature?: string) {
  const path = `/api/v1/public/twilio/${CONNECTION}/${kind}`;
  return request('POST', path, undefined, undefined, { fields, signature: signature ?? sign(`${BASE}${path}`, fields) });
}
const sms = (path: string) => `/api/v1/messaging-providers/sms${path}?business_id=${BIZ}`;
const u = (path: string) => `/api/v1/campaigns${path}${path.includes('?') ? '&' : '?'}business_id=${BIZ}`;
async function customer(key: string, phone: string, consent = true): Promise<void> {
  C[key] = (await adminPool.query(
    `INSERT INTO cus_customers (tenant_id, business_id, reference_number, first_name, last_name, phone, phone_e164, city, preferred_channel)
     VALUES ($1, $2, $3, $4, 'Texter', $5, $6, 'Smsville', 'sms') RETURNING id`,
    [TENANT_ID, BIZ, `SMS-${key}-${crypto.randomUUID().slice(0, 6)}`, key, phone, phone.startsWith('+') ? phone : null])).rows[0].id;
  if (consent) {
    await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, 'sms', 'marketing', true, 'test')`,
      [TENANT_ID, BIZ, C[key]]);
  }
}
const smsConsent = async (key: string) => (await adminPool.query<{ opted_in: boolean }>(
  `SELECT opted_in FROM mkt_communication_preferences WHERE customer_id = $1 AND channel = 'sms' AND category = 'marketing'`, [C[key]])).rows[0]?.opted_in;
const delivery = async (campaignId: string, key: string) => (await adminPool.query<{ id: string; status: string; error: string | null; provider_message_id: string | null; unsubscribed_at: Date | null }>(
  `SELECT id, status, error, provider_message_id, unsubscribed_at FROM cmp_deliveries WHERE campaign_id = $1 AND customer_id = $2`, [campaignId, C[key]])).rows[0];
async function sendCampaign(name: string): Promise<string> {
  const id = (await request('POST', u(''), { name }, OWNER)).body.data.id as string;
  expect((await request('PUT', u(`/${id}`), { purpose: 'service', criteria: [{ kind: 'city', values: ['Smsville'] }], channels: ['sms'], default_channel: 'sms', template_id: TEMPLATE }, OWNER)).statusCode).toBe(200);
  // Run now sends this campaign only (the runs job would also send other test files' campaigns).
  expect((await request('POST', u(`/${id}/run-now`), {}, OWNER)).statusCode).toBe(200);
  return id;
}

describe('Campaign SMS through Twilio (Phase 43, part 7a)', () => {
  const savedBase = process.env.API_PUBLIC_URL;
  beforeAll(async () => {
    process.env.API_PUBLIC_URL = BASE;
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Sms Biz', 'cmp-sms-biz', 'active', 'America/New_York', 'USD', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-sms-owner@example.com', 'Sms', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-sms-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Sms template' }, OWNER)).body.data.id;
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/sms/en?business_id=${BIZ}`, { body: 'Hi {{customer_first_name}}, 20% off this week' }, OWNER);
    await customer('Amy', '+15550100000');
    await customer('Bo', '+15550100001');
    await customer('Cy', '+15550100002');
    await customer('Di', '555-0100');
  });
  afterAll(async () => {
    process.env.API_PUBLIC_URL = savedBase;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('saves the Twilio connection only with a valid SID, sender and token that Twilio accepts, never returning the token', async () => {
    expect((await request('PUT', sms(''), { account_sid: 'nope', auth_token: TOKEN, sender: '+15550109999' }, OWNER)).statusCode).toBe(400);
    expect((await request('PUT', sms(''), { account_sid: SID, auth_token: TOKEN, sender: '555 0109' }, OWNER)).statusCode).toBe(400);
    expect((await request('PUT', sms(''), { account_sid: SID, auth_token: 'wrong'.padEnd(32, '0'), sender: '+15550109999' }, OWNER)).statusCode).toBe(400);
    accountType = 'Trial';
    const r = await request('PUT', sms(''), { account_sid: SID, auth_token: TOKEN, sender: '+1 (555) 010-9999' }, OWNER);
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({ provider: 'twilio', account_sid: SID, sender: '+15550109999', has_auth_token: true, account_type: 'Trial' });
    expect(JSON.stringify(r.body.data)).not.toContain(TOKEN);
    CONNECTION = (await adminPool.query(`SELECT id FROM msg_provider_connections WHERE business_id = $1 AND channel = 'sms'`, [BIZ])).rows[0].id;
    expect(r.body.data.inbound_url).toBe(`${BASE}/api/v1/public/twilio/${CONNECTION}/inbound`);
    // Saved again without the token: the saved one is kept for the same account.
    expect((await request('PUT', sms(''), { account_sid: SID, sender: '+15550109999' }, OWNER)).statusCode).toBe(200);
  });

  it('on a trial account, tests with one of Twilio\'s example texts and does not send campaign texts', async () => {
    texts.length = 0;
    expect((await request('POST', sms('/test'), { to: '12345' }, OWNER)).statusCode).toBe(400);
    const t = await request('POST', sms('/test'), { to: '+15550100000' }, OWNER);
    expect(t.statusCode).toBe(200);
    expect(t.body.data).toEqual({ sent: true, trial: true });
    expect(texts).toEqual([expect.objectContaining({ to: '+15550100000', body: 'sms_marketing_promotions' })]);
    texts.length = 0;
    const id = await sendCampaign('Trial campaign');
    expect(texts).toEqual([]);
    expect((await delivery(id, 'Amy'))).toMatchObject({ status: 'failed', error: 'twilio_trial' });
  });

  it('sends campaign texts with the stop line; opted-out and invalid numbers are marked, numbers not in E.164 left out', async () => {
    accountType = 'Full';
    expect((await request('PUT', sms(''), { account_sid: SID, sender: '+15550109999' }, OWNER)).body.data.account_type).toBe('Full');
    texts.length = 0;
    const id = await sendCampaign('Spring offer');
    expect(texts).toEqual([{ to: '+15550100000', body: 'Hi Amy, 20% off this week\nReply STOP to stop', sender: '+15550109999', statusCallback: `${BASE}/api/v1/public/twilio/${CONNECTION}/status` }]);
    expect(await delivery(id, 'Amy')).toMatchObject({ status: 'sent' });
    expect(await delivery(id, 'Bo')).toMatchObject({ status: 'failed', error: 'opted_out' });
    expect(await smsConsent('Bo')).toBe(false);
    expect((await delivery(id, 'Cy')).status).toBe('failed');
    expect((await adminPool.query(`SELECT phone_deliverability FROM cus_customers WHERE id = $1`, [C.Cy])).rows[0].phone_deliverability).toBe('invalid');
    expect(await delivery(id, 'Di')).toMatchObject({ status: 'skipped', error: 'invalid_phone' });
  });

  it('takes Twilio\'s signed calls only: delivered, STOP, START and replies, shown in the results', async () => {
    const { rows } = await adminPool.query<{ id: string }>(`SELECT id FROM cmp_campaigns WHERE business_id = $1 AND name = 'Spring offer'`, [BIZ]);
    const id = rows[0].id;
    const amy = await delivery(id, 'Amy');
    const status = { MessageSid: amy.provider_message_id!, MessageStatus: 'delivered', AccountSid: SID };
    // Unsigned, or signed with another token: refused.
    expect((await twilioCall('status', status, 'bad')).statusCode).toBe(403);
    expect((await twilioCall('status', status, sign(`${BASE}/api/v1/public/twilio/${CONNECTION}/status`, status, 'c'.repeat(32)))).statusCode).toBe(403);
    expect((await delivery(id, 'Amy')).status).toBe('sent');
    expect((await twilioCall('status', status)).statusCode).toBe(204);
    expect((await delivery(id, 'Amy')).status).toBe('delivered');

    const reply = await twilioCall('inbound', { MessageSid: `SM${'1'.repeat(32)}`, From: '+15550100000', To: '+15550109999', Body: 'Can I book Friday?' });
    expect(reply.statusCode).toBe(200);
    expect(reply.text).toContain('<Response></Response>');
    const kept = (await adminPool.query(`SELECT delivery_id, campaign_id, customer_id, body FROM cmp_replies WHERE business_id = $1`, [BIZ])).rows;
    expect(kept).toEqual([{ delivery_id: amy.id, campaign_id: id, customer_id: C.Amy, body: 'Can I book Friday?' }]);

    expect((await twilioCall('inbound', { MessageSid: `SM${'2'.repeat(32)}`, From: '+15550100000', To: '+15550109999', Body: ' stop ' })).statusCode).toBe(200);
    expect(await smsConsent('Amy')).toBe(false);
    expect((await delivery(id, 'Amy')).unsubscribed_at).not.toBeNull();
    const results = (await request('GET', u(`/${id}/results`), undefined, OWNER)).body.data;
    expect(results).toMatchObject({ delivered: 1, replies: 1, unsubscribed: 1 });
    const people = (await request('GET', u(`/${id}/results/people?kind=replies`), undefined, OWNER)).body.data;
    expect(people.rows).toEqual([expect.objectContaining({ customer_id: C.Amy, reply: 'Can I book Friday?' })]);

    expect((await twilioCall('inbound', { MessageSid: `SM${'3'.repeat(32)}`, From: '+15550100000', To: '+15550109999', Body: 'START' })).statusCode).toBe(200);
    expect(await smsConsent('Amy')).toBe(true);
    const events = (await adminPool.query(`SELECT new_state, method FROM cus_consent_events WHERE customer_id = $1 AND channel = 'sms' AND category = 'marketing' ORDER BY created_at`, [C.Amy])).rows;
    expect(events.slice(-2)).toEqual([{ new_state: false, method: 'keyword_reply' }, { new_state: true, method: 'keyword_reply' }]);
  });

  it('knows Twilio\'s keywords, and does not take YES as agreement', () => {
    expect(keywordOf('Stop.')).toBe('stop');
    expect(keywordOf('stop all')).toBe('stop');
    expect(keywordOf('unstop')).toBe('start');
    expect(keywordOf('YES')).toBeNull();
    expect(keywordOf('Please stop sending me these')).toBeNull();
    expect(keywordOf('help')).toBe('help');
  });
});
