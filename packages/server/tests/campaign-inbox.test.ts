import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';

// Phase 43, part 7d with Phase 51 gap 4 (design 5.2c): texts and WhatsApp messages in the Inbox: a known customer's
// conversation, a new lead for an unknown number, STOP kept out, a retried message added once; replying by SMS and
// WhatsApp (WhatsApp's 24 hours; a customer who stopped); delivery status on the message; campaign messages in the
// thread. Twilio itself is never called: the gateway is replaced, its signature check is the real one.

const out: Array<{ kind: 'sms' | 'wa-text' | 'wa-template'; to: string; body?: string }> = [];
vi.mock('../src/services/twilio-gateway', async (orig) => {
  const real = await orig<typeof import('../src/services/twilio-gateway')>();
  const sid = () => `SM${crypto.randomBytes(16).toString('hex')}`;
  return {
    ...real,
    fetchAccount: async () => ({ name: 'Test', type: 'Full', status: 'active' }),
    sendSms: async (_c: unknown, input: { to: string; body: string }) => { out.push({ kind: 'sms', to: input.to, body: input.body }); return { sid: sid(), status: 'queued' }; },
    sendWhatsAppText: async (_c: unknown, input: { to: string; body: string }) => { out.push({ kind: 'wa-text', to: input.to, body: input.body }); return { sid: sid(), status: 'queued' }; },
    sendWhatsApp: async (_c: unknown, input: { to: string }) => { out.push({ kind: 'wa-template', to: input.to }); return { sid: sid(), status: 'queued' }; },
  };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const SID = `AC${'d'.repeat(32)}`;
const TOKEN = 'e'.repeat(32);
const BASE = 'https://tunnel.example.test';
let BIZ = ''; let OWNER = ''; let SMS_CONN = ''; let WA_CONN = ''; let AMY = ''; let TEMPLATE = '';
const userIds: string[] = [];

interface Res { statusCode: number; text: string; body: { data?: any; error?: string } }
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
function twilioCall(conn: string, kind: 'status' | 'inbound', fields: Record<string, string>) {
  const path = `/api/v1/public/twilio/${conn}/${kind}`;
  return request('POST', path, undefined, undefined, { fields, signature: sign(`${BASE}${path}`, fields) });
}
const inbound = (conn: string, from: string, body: string, msgSid = `SM${crypto.randomBytes(16).toString('hex')}`) =>
  twilioCall(conn, 'inbound', { MessageSid: msgSid, From: from, To: '+15550109999', Body: body });
const ib = (path: string) => `/api/v1/inbox${path}${path.includes('?') ? '&' : '?'}business_id=${BIZ}`;
const thread = async (customerId: string) => (await adminPool.query<{ id: string; direction: string; channel: string; body: string; status: string; provider_message_id: string | null }>(
  `SELECT m.id, m.direction, m.channel, m.body, m.status, m.provider_message_id FROM inbox_messages m JOIN inbox_conversations c ON c.id = m.conversation_id
    WHERE c.customer_id = $1 ORDER BY m.created_at`, [customerId])).rows;
const conversationOf = async (customerId: string) => (await adminPool.query<{ id: string }>(`SELECT id FROM inbox_conversations WHERE customer_id = $1`, [customerId])).rows[0].id;

describe('Texts and WhatsApp in the Inbox (Phase 43, part 7d)', () => {
  const savedBase = process.env.API_PUBLIC_URL;
  beforeAll(async () => {
    process.env.API_PUBLIC_URL = BASE;
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Inbox Sms Biz', 'cmp-inbox-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections', 'inbox_conversations']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-inbox-owner@example.com', 'Ibx', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*', 'customers:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-inbox-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    expect((await request('PUT', `/api/v1/messaging-providers/sms?business_id=${BIZ}`, { account_sid: SID, auth_token: TOKEN, sender: '+15550109999' }, OWNER)).statusCode).toBe(200);
    expect((await request('PUT', `/api/v1/messaging-providers/whatsapp?business_id=${BIZ}`, { sender: '+14155238886' }, OWNER)).statusCode).toBe(200);
    SMS_CONN = (await adminPool.query(`SELECT id FROM msg_provider_connections WHERE business_id = $1 AND channel = 'sms'`, [BIZ])).rows[0].id;
    WA_CONN = (await adminPool.query(`SELECT id FROM msg_provider_connections WHERE business_id = $1 AND channel = 'whatsapp'`, [BIZ])).rows[0].id;
    AMY = (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, first_name, last_name, phone, phone_e164, city, preferred_channel)
       VALUES ($1, $2, $3, 'Amy', 'Inbox', '+34600000001', '+34600000001', 'Ibxville', 'sms') RETURNING id`, [TENANT_ID, BIZ, `IBX-${crypto.randomUUID().slice(0, 6)}`])).rows[0].id;
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Closed' }, OWNER)).body.data.id;
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/sms/en?business_id=${BIZ}`, { body: 'Hi {{customer_first_name}}, we are closed on Monday' }, OWNER);
  });
  afterAll(async () => {
    process.env.API_PUBLIC_URL = savedBase;
    for (const t of ['cmp_replies', 'cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences', 'msg_provider_connections', 'inbox_conversations']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('shows a campaign text in the customer\'s thread, collapsed', async () => {
    const id = (await request('POST', `/api/v1/campaigns?business_id=${BIZ}`, { name: 'Closed Monday' }, OWNER)).body.data.id;
    await request('PUT', `/api/v1/campaigns/${id}?business_id=${BIZ}`, { purpose: 'service', criteria: [{ kind: 'city', values: ['Ibxville'] }], channels: ['sms'], default_channel: 'sms', template_id: TEMPLATE }, OWNER);
    expect((await request('POST', `/api/v1/campaigns/${id}/run-now?business_id=${BIZ}`, {}, OWNER)).statusCode).toBe(200);
    expect(await thread(AMY)).toEqual([expect.objectContaining({ direction: 'auto', channel: 'sms', body: 'Hi Amy, we are closed on Monday\nReply STOP to stop' })]);
  });

  it('puts a customer\'s text into their conversation once, keeps STOP out, and makes a lead of an unknown number', async () => {
    const sidOnce = `SM${'7'.repeat(32)}`;
    expect((await inbound(SMS_CONN, '+34600000001', 'Will you open on Tuesday?', sidOnce)).statusCode).toBe(200);
    // Twilio sends it again: added once.
    await inbound(SMS_CONN, '+34600000001', 'Will you open on Tuesday?', sidOnce);
    const messages = (await thread(AMY)).filter((m) => m.direction === 'in');
    expect(messages).toEqual([expect.objectContaining({ channel: 'sms', body: 'Will you open on Tuesday?', status: 'received', provider_message_id: sidOnce })]);
    const conv = await adminPool.query(`SELECT status, unread, last_channel FROM inbox_conversations WHERE customer_id = $1`, [AMY]);
    expect(conv.rows[0]).toEqual({ status: 'open', unread: true, last_channel: 'sms' });
    // The reply still counts for the campaign.
    expect((await adminPool.query(`SELECT count(*)::int AS n FROM cmp_replies WHERE customer_id = $1`, [AMY])).rows[0].n).toBe(1);

    await inbound(SMS_CONN, '+34600000001', 'STOP');
    expect((await thread(AMY)).filter((m) => m.direction === 'in')).toHaveLength(1);

    await inbound(SMS_CONN, '+34600000077', 'Do you do massages?');
    const lead = (await adminPool.query(`SELECT id, lifecycle_stage, lead_source, source, phone_e164 FROM cus_customers WHERE business_id = $1 AND phone_e164 = '+34600000077'`, [BIZ])).rows[0];
    expect(lead).toMatchObject({ lifecycle_stage: 'lead', lead_source: 'incoming_sms', source: 'inbound_message' });
    expect(await thread(lead.id)).toEqual([expect.objectContaining({ direction: 'in', channel: 'sms', body: 'Do you do massages?' })]);
  });

  it('replies by text without a STOP line, and shows Twilio\'s delivery on the message', async () => {
    const conv = await conversationOf(AMY);
    const view = (await request('GET', ib(`/conversations/${conv}`), undefined, OWNER)).body.data;
    // Amy sent STOP but wrote in the last day, so she can be answered; WhatsApp: she has not written there.
    expect(view.reply).toEqual({ sms: null, whatsapp: 'window_closed' });
    expect((await request('GET', ib('/access'), undefined, OWNER)).body.data.channels).toEqual(['email', 'in_app', 'sms', 'whatsapp']);
    out.length = 0;
    const sent = await request('POST', ib(`/conversations/${conv}/messages`), { channel: 'sms', body: 'Yes, from 9am.' }, OWNER);
    expect(sent.statusCode).toBe(201);
    expect(out).toEqual([{ kind: 'sms', to: '+34600000001', body: 'Yes, from 9am.' }]);
    const sid = sent.body.data.provider_message_id as string;
    expect(sid).toMatch(/^SM/);
    expect((await twilioCall(SMS_CONN, 'status', { MessageSid: sid, MessageStatus: 'delivered', AccountSid: SID })).statusCode).toBe(204);
    expect((await thread(AMY)).find((m) => m.provider_message_id === sid)!.status).toBe('delivered');
    // WhatsApp is closed until she writes there.
    expect((await request('POST', ib(`/conversations/${conv}/messages`), { channel: 'whatsapp', body: 'Hi' }, OWNER)).statusCode).toBe(400);
  });

  it('opens WhatsApp for 24 hours after the customer writes there, and refuses a customer who stopped and has not written', async () => {
    await inbound(WA_CONN, 'whatsapp:+34600000001', 'Can I book Tuesday?');
    const conv = await conversationOf(AMY);
    expect((await request('GET', ib(`/conversations/${conv}`), undefined, OWNER)).body.data.reply.whatsapp).toBeNull();
    out.length = 0;
    expect((await request('POST', ib(`/conversations/${conv}/messages`), { channel: 'whatsapp', body: 'Of course, 10am?' }, OWNER)).statusCode).toBe(201);
    expect(out).toEqual([{ kind: 'wa-text', to: '+34600000001', body: 'Of course, 10am?' }]);
    // A day later, after STOP on SMS: neither is open.
    await adminPool.query(`UPDATE inbox_messages SET created_at = NOW() - INTERVAL '2 days' WHERE conversation_id = $1 AND direction = 'in'`, [conv]);
    const later = (await request('GET', ib(`/conversations/${conv}`), undefined, OWNER)).body.data.reply;
    expect(later).toEqual({ sms: 'stopped', whatsapp: 'window_closed' });
  });
});
