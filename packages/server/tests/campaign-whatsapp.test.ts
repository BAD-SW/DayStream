import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { toNumbered, ruleBroken, approvalOf, checkPendingApprovals } from '../src/services/campaign-whatsapp-templates.service';

// Phase 43, part 7b (design 5.2b): WhatsApp on the SMS connection's Twilio account; versions submitted to Meta as
// templates, only approved ones sent, edits needing a new approval; sending with numbered variables; US numbers
// left out (Meta's block); Twilio's signed calls for WhatsApp (read = delivered, STOP and START, replies).
// Twilio itself is never called: the gateway is replaced, its signature check is the real one.

const sent: Array<{ to: string; contentSid: string; variables?: Record<string, string>; sender: string }> = [];
const submitted: Array<{ name: string; language: string; body: string; examples: Record<string, string> }> = [];
let accountType = 'Full';
let approval = 'pending';
vi.mock('../src/services/twilio-gateway', async (orig) => {
  const real = await orig<typeof import('../src/services/twilio-gateway')>();
  return {
    ...real,
    fetchAccount: async () => ({ name: 'Test', type: accountType, status: 'active' }),
    sendSms: async () => ({ sid: `SM${crypto.randomBytes(16).toString('hex')}`, status: 'queued' }),
    sendWhatsApp: async (_c: unknown, input: { to: string; contentSid: string; variables?: Record<string, string>; sender: string }) => {
      if (input.to.endsWith('0002')) throw new real.TwilioError('Channel could not find To address', 63003, 400);
      sent.push(input);
      return { sid: `SM${crypto.randomBytes(16).toString('hex')}`, status: 'queued' };
    },
    submitWhatsAppTemplate: async (_c: unknown, t: { name: string; language: string; body: string; examples: Record<string, string> }) => {
      submitted.push(t);
      return { sid: `HX${crypto.randomBytes(16).toString('hex')}`, status: 'received' };
    },
    fetchWhatsAppApproval: async () => ({ status: approval, reason: approval === 'rejected' ? 'INVALID_FORMAT' : null }),
  };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const BASE = 'https://tunnel.example.test';
const SANDBOX = '+14155238886';
let BIZ = ''; let OWNER = ''; let TEMPLATE = ''; let CONNECTION = ''; let CAMPAIGN = '';
const userIds: string[] = [];
const C: Record<string, string> = {};

interface Res { statusCode: number; text: string; body: { data?: any; error?: string; code?: string; details?: any } }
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
function sign(url: string, fields: Record<string, string>): string {
  const data = url + Object.keys(fields).sort().map((k) => k + fields[k]).join('');
  return crypto.createHmac('sha1', TOKEN).update(Buffer.from(data, 'utf-8')).digest('base64');
}
function twilioCall(kind: 'status' | 'inbound', fields: Record<string, string>) {
  const path = `/api/v1/public/twilio/${CONNECTION}/${kind}`;
  return request('POST', path, undefined, undefined, { fields, signature: sign(`${BASE}${path}`, fields) });
}
const mp = (path: string) => `/api/v1/messaging-providers${path}?business_id=${BIZ}`;
const tv = (path: string) => `/api/v1/campaign-templates/${TEMPLATE}/versions/whatsapp/en${path}?business_id=${BIZ}`;
const u = (path: string) => `/api/v1/campaigns${path}${path.includes('?') ? '&' : '?'}business_id=${BIZ}`;
async function customer(key: string, phone: string): Promise<void> {
  C[key] = (await adminPool.query(
    `INSERT INTO cus_customers (tenant_id, business_id, reference_number, first_name, last_name, phone, phone_e164, city, preferred_channel)
     VALUES ($1, $2, $3, $4, 'Wa', $5, $5, 'Waville', 'whatsapp') RETURNING id`,
    [TENANT_ID, BIZ, `WA-${key}-${crypto.randomUUID().slice(0, 6)}`, key, phone])).rows[0].id;
  await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, 'whatsapp', 'marketing', true, 'test')`,
    [TENANT_ID, BIZ, C[key]]);
}
const consent = async (key: string, category = 'marketing') => (await adminPool.query<{ opted_in: boolean }>(
  `SELECT opted_in FROM mkt_communication_preferences WHERE customer_id = $1 AND channel = 'whatsapp' AND category = $2`, [C[key], category])).rows[0]?.opted_in;
const delivery = async (key: string) => (await adminPool.query<{ id: string; status: string; error: string | null; provider_message_id: string | null }>(
  `SELECT id, status, error, provider_message_id FROM cmp_deliveries WHERE campaign_id = $1 AND customer_id = $2 ORDER BY created_at DESC LIMIT 1`, [CAMPAIGN, C[key]])).rows[0];
const version = async () => (await adminPool.query<{ approval_status: string | null; provider_template_id: string | null; provider_variables: string[] | null }>(
  `SELECT approval_status, provider_template_id, provider_variables FROM cmp_template_versions WHERE template_id = $1 AND channel = 'whatsapp' AND language = 'en'`, [TEMPLATE])).rows[0];
const BODY = 'Hi {{customer_first_name}}, {{business_name}} has 20% off this week. Your membership ends {{membership_ends}}, see you soon.';

describe('Campaign WhatsApp through Twilio (Phase 43, part 7b)', () => {
  const savedBase = process.env.API_PUBLIC_URL;
  beforeAll(async () => {
    process.env.API_PUBLIC_URL = BASE;
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Wa Biz', 'cmp-wa-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-wa-owner@example.com', 'Wa', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-wa-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Spring Offer' }, OWNER)).body.data.id;
    await customer('Eva', '+34600000001');
    await customer('Fay', '+15550100003');
    await customer('Gil', '+34600000002');
  });
  afterAll(async () => {
    process.env.API_PUBLIC_URL = savedBase;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('turns DayStream placeholders into numbered variables, and checks Meta\'s rules', () => {
    const n = toNumbered('Hi {{customer_first_name}} from {{business_name}}: {{sessions_left}} left, {{customer_first_name}}! {{nope}}', { business_name: 'Wa Biz' });
    expect(n).toEqual({ body: 'Hi {{1}} from Wa Biz: {{2}} left, {{1}}!', variables: ['customer_first_name', 'sessions_left'] });
    expect(ruleBroken('{{1}}, hello there')).toBe('errors:campaignTemplates.whatsappEdgePlaceholder');
    expect(ruleBroken('Hello there {{1}}')).toBe('errors:campaignTemplates.whatsappEdgePlaceholder');
    expect(ruleBroken('Hello {{1}} {{2}} there')).toBe('errors:campaignTemplates.whatsappAdjacentPlaceholders');
    expect(ruleBroken('Hello {{1}}, see you.')).toBeNull();
    expect(approvalOf('APPROVED')).toBe('approved');
    expect(approvalOf('paused')).toBe('rejected');
    expect(approvalOf('received')).toBe('pending');
  });

  it('sets the WhatsApp sender on the SMS connection\'s Twilio account', async () => {
    expect((await request('PUT', mp('/whatsapp'), { sender: SANDBOX }, OWNER)).statusCode).toBe(409);
    accountType = 'Trial';
    expect((await request('PUT', mp('/sms'), { account_sid: SID, auth_token: TOKEN, sender: '+15550109999' }, OWNER)).statusCode).toBe(200);
    expect((await request('PUT', mp('/whatsapp'), { sender: '4155238886' }, OWNER)).statusCode).toBe(400);
    expect((await request('PUT', mp('/whatsapp'), { sender: SANDBOX, test_content_sid: 'HXnope' }, OWNER)).statusCode).toBe(400);
    const r = await request('PUT', mp('/whatsapp'), { sender: `whatsapp:${SANDBOX}`, test_content_sid: `HX${'c'.repeat(32)}` }, OWNER);
    expect(r.statusCode).toBe(200);
    CONNECTION = (await adminPool.query(`SELECT id FROM msg_provider_connections WHERE business_id = $1 AND channel = 'whatsapp'`, [BIZ])).rows[0].id;
    expect(r.body.data).toMatchObject({ sender: SANDBOX, has_account: true, account_type: 'Trial', inbound_url: `${BASE}/api/v1/public/twilio/${CONNECTION}/inbound` });
    const t = await request('POST', mp('/whatsapp/test'), { to: '+34600000001' }, OWNER);
    expect(t.statusCode).toBe(200);
    expect(sent.pop()).toMatchObject({ to: '+34600000001', contentSid: `HX${'c'.repeat(32)}`, sender: SANDBOX });
  });

  it('sends a version for approval; only an approved one makes the campaign ready; an edit needs a new approval', async () => {
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/whatsapp/en?business_id=${BIZ}`, { body: BODY }, OWNER);
    const r = await request('POST', tv('/submit'), { samples: { customer_first_name: 'Ana', membership_ends: '31 March' } }, OWNER);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.approval_status).toBe('pending');
    expect(submitted.pop()).toMatchObject({
      language: 'en', body: 'Hi {{1}}, Wa Biz has 20% off this week. Your membership ends {{2}}, see you soon.', examples: { 1: 'Ana', 2: '31 March' },
      name: expect.stringMatching(/^ds_spring_offer_en_[0-9a-f]{6}$/),
    });
    CAMPAIGN = (await request('POST', u(''), { name: 'Wa spring' }, OWNER)).body.data.id;
    expect((await request('PUT', u(`/${CAMPAIGN}`), { purpose: 'service', criteria: [{ kind: 'city', values: ['Waville'] }], channels: ['whatsapp'], default_channel: 'whatsapp', template_id: TEMPLATE }, OWNER)).statusCode).toBe(200);
    expect((await request('GET', u(`/${CAMPAIGN}/readiness`), undefined, OWNER)).body.data).toEqual([{ reason: 'not_approved', channel: 'whatsapp', language: 'en' }]);
    // The job checks pending versions not checked in the last 15 minutes.
    await adminPool.query(`UPDATE cmp_template_versions SET approval_checked_at = NOW() - INTERVAL '20 minutes' WHERE template_id = $1`, [TEMPLATE]);
    approval = 'approved';
    expect(await checkPendingApprovals()).toBeGreaterThanOrEqual(1);
    expect((await version()).approval_status).toBe('approved');
    expect((await request('GET', u(`/${CAMPAIGN}/readiness`), undefined, OWNER)).body.data).toEqual([]);
    // Saved again unchanged: still approved; changed: not submitted again.
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/whatsapp/en?business_id=${BIZ}`, { body: BODY }, OWNER);
    expect((await version()).approval_status).toBe('approved');
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/whatsapp/en?business_id=${BIZ}`, { body: `${BODY} Thanks!` }, OWNER);
    expect(await version()).toMatchObject({ approval_status: null, provider_template_id: null, provider_variables: null });
    expect((await request('POST', tv('/check'), {}, OWNER)).statusCode).toBe(409);
    // Submitted again and approved with Check now.
    await request('POST', tv('/submit'), {}, OWNER);
    expect((await request('POST', tv('/check'), {}, OWNER)).body.data.approval_status).toBe('approved');
  });

  it('on a trial account does not send campaign messages; on a full one sends the approved template with each customer\'s values', async () => {
    sent.length = 0;
    expect((await request('POST', u(`/${CAMPAIGN}/run-now`), {}, OWNER)).statusCode).toBe(200);
    expect(sent).toEqual([]);
    expect(await delivery('Eva')).toMatchObject({ status: 'failed', error: 'twilio_trial' });
    accountType = 'Full';
    expect((await request('PUT', mp('/sms'), { account_sid: SID, sender: '+15550109999' }, OWNER)).body.data.account_type).toBe('Full');
    expect((await request('POST', u(`/${CAMPAIGN}/run-now`), {}, OWNER)).statusCode).toBe(200);
    const sid = (await version()).provider_template_id;
    expect(sent.find((m) => m.to === '+34600000001')).toMatchObject({ sender: SANDBOX, contentSid: sid, variables: { 1: 'Eva', 2: '-' } });
    expect((await delivery('Eva')).status).toBe('sent');
    // Non-marketing (UTILITY) templates reach US numbers too (design 5.1a).
    expect(sent.map((m) => m.to).sort()).toEqual(['+15550100003', '+34600000001']);
    expect((await delivery('Fay')).status).toBe('sent');
    expect(await delivery('Gil')).toMatchObject({ status: 'failed', error: 'not_on_whatsapp' });
  });

  it('takes Twilio\'s signed WhatsApp calls: read counts as delivered, STOP and START, replies', async () => {
    const eva = await delivery('Eva');
    expect((await twilioCall('status', { MessageSid: eva.provider_message_id!, MessageStatus: 'read', AccountSid: SID })).statusCode).toBe(204);
    expect((await delivery('Eva')).status).toBe('delivered');
    const reply = await twilioCall('inbound', { MessageSid: `SM${'4'.repeat(32)}`, From: 'whatsapp:+34600000001', To: `whatsapp:${SANDBOX}`, Body: 'Is it valid on Saturday?' });
    expect(reply.statusCode).toBe(200);
    expect((await adminPool.query(`SELECT channel, delivery_id, customer_id, from_address FROM cmp_replies WHERE business_id = $1`, [BIZ])).rows)
      .toEqual([{ channel: 'whatsapp', delivery_id: eva.id, customer_id: C.Eva, from_address: '+34600000001' }]);
    await twilioCall('inbound', { MessageSid: `SM${'5'.repeat(32)}`, From: 'whatsapp:+34600000001', To: `whatsapp:${SANDBOX}`, Body: 'Stop' });
    expect(await consent('Eva')).toBe(false);
    expect(await consent('Eva', 'service')).toBe(false);
    await twilioCall('inbound', { MessageSid: `SM${'6'.repeat(32)}`, From: 'whatsapp:+34600000001', To: `whatsapp:${SANDBOX}`, Body: 'START' });
    expect(await consent('Eva')).toBe(true);
    expect(await consent('Eva', 'service')).toBe(true);
    const results = (await request('GET', u(`/${CAMPAIGN}/results`), undefined, OWNER)).body.data;
    expect(results).toMatchObject({ delivered: 1, replies: 1, unsubscribed: 1 });
  });
});
