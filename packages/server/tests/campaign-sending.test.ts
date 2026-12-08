import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { preferenceToken, customerOfToken } from '../src/services/campaign-preferences.service';

// Phase 43, part 2 (sending and providers): the business's email connection, sending one campaign email with its
// unsubscribe footer and headers, and the customer's preference page.

const sent: Array<{ from?: string; to?: string; subject?: string; html?: string; text?: string; headers?: Record<string, string> }> = [];
vi.mock('nodemailer', async (orig) => {
  const real = await orig<typeof import('nodemailer')>();
  const fake = { sendMail: async (m: any) => { if (String(m.to).includes('refuse')) throw new Error('550 5.1.1 mailbox unavailable'); sent.push(m); return { messageId: `<test-${sent.length}@x>` }; } };
  return { ...real, default: { ...real, createTransport: () => fake, getTestMessageUrl: () => false }, createTransport: () => fake };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ: string; let OWNER: string; let SYSTEM: string; let CUSTOMER: string;
const userIds: string[] = [];

function request(method: string, path: string, body?: unknown, token?: string): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: d }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
async function user(email: string, role: string, persona: string, perms: string[]) {
  const id = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Cmp', 'Tester', 'hashed', $4, 'active', $5)
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, role = EXCLUDED.role, status = 'active' RETURNING id`,
    [TENANT_ID, BIZ, email, role, persona])).rows[0].id as string;
  userIds.push(id);
  return authService.generateAccessToken(id, TENANT_ID, role, perms);
}
const u = (path: string) => `/api/v1/messaging-providers${path}?business_id=${BIZ}`;

describe('Campaigns: email connection, sending and preferences (Phase 43, part 2)', () => {
  beforeAll(async () => {
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Campaign Send Biz', 'cmp-send-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    OWNER = await user('cmp-send-owner@example.com', 'business_owner', 'business', ['settings:*', 'campaigns:*']);
    SYSTEM = await user('cmp-send-system@example.com', 'system_admin', 'system', ['*:*']);
    CUSTOMER = (await adminPool.query(
      `INSERT INTO cus_customers (tenant_id, business_id, reference_number, email, first_name, last_name)
       VALUES ($1, $2, 'CMP-SEND-1', 'cmp-send-customer@example.test', 'Clara', 'Send') RETURNING id`, [TENANT_ID, BIZ])).rows[0].id;
  });
  afterAll(() => removeTestData({ businessIds: [BIZ], userIds }));

  it('a business saves its own SMTP account; the password is kept secret and kept when left empty', async () => {
    expect((await request('GET', u('/email'), undefined, OWNER)).body.data.connection).toBeNull();
    const bad = await request('PUT', u('/email'), { provider: 'smtp', host: 'smtp.example.com', port: 587, from_email: 'not-an-email' }, OWNER);
    expect(bad.statusCode).toBe(400);
    const saved = await request('PUT', u('/email'), { provider: 'smtp', host: 'smtp.example.com', port: 587, username: 'apikey', password: 's3cret', from_email: 'news@example.com', from_name: 'Send Biz' }, OWNER);
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data).toMatchObject({ provider: 'smtp', host: 'smtp.example.com', port: 587, has_password: true, from_email: 'news@example.com' });
    expect(JSON.stringify(saved.body.data)).not.toContain('s3cret');
    const again = await request('PUT', u('/email'), { provider: 'smtp', host: 'smtp.example.com', port: 2525, username: 'apikey', from_email: 'news@example.com' }, OWNER);
    expect(again.body.data).toMatchObject({ port: 2525, has_password: true });
    const { rows } = await adminPool.query(`SELECT secrets_encrypted FROM msg_provider_connections WHERE business_id = $1`, [BIZ]);
    expect(rows[0].secrets_encrypted).not.toContain('s3cret');
  });

  it('only DayStream can provide its own email server to a business', async () => {
    expect((await request('PUT', u('/email'), { provider: 'daystream' }, OWNER)).statusCode).toBe(403);
    const view = await request('GET', u('/email'), undefined, SYSTEM);
    expect(view.body.data.can_provide_daystream).toBe(true);
    expect((await request('GET', u('/email'), undefined, OWNER)).body.data.can_provide_daystream).toBe(false);
  });

  it('a test is sent through the connection, with the campaign footer, and recorded', async () => {
    sent.length = 0;
    const out = await request('POST', u('/email/test'), { to: 'owner@example.test' }, OWNER);
    expect(out.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].from).toBe('Campaign Send Biz <news@example.com>');
    expect(sent[0].text).toContain('You are receiving this because you agreed to hear from Campaign Send Biz.');
    const conn = await request('GET', u('/email'), undefined, OWNER);
    expect(conn.body.data.connection).toMatchObject({ last_test_ok: true });
    const { rows } = await adminPool.query(`SELECT status, is_test FROM cmp_deliveries WHERE business_id = $1`, [BIZ]);
    expect(rows).toEqual([{ status: 'sent', is_test: true }]);
    // A refusal by the SMTP server is recorded as a bounce, and the test as failed.
    const refused = await request('POST', u('/email/test'), { to: 'refuse@example.test' }, OWNER);
    expect(refused.statusCode).toBe(502);
    const { rows: after } = await adminPool.query(`SELECT status FROM cmp_deliveries WHERE business_id = $1 AND address = 'refuse@example.test'`, [BIZ]);
    expect(after[0].status).toBe('bounced');
  });

  it('a campaign email to a customer carries the unsubscribe link and the one-click headers', async () => {
    const { sendCampaignEmail } = await import('../src/services/campaign-send.service');
    sent.length = 0;
    const out = await sendCampaignEmail({ businessId: BIZ, to: 'cmp-send-customer@example.test', customerId: CUSTOMER, subject: 'Spring news', html: '<p>Hello</p>', text: 'Hello' });
    expect(out.status).toBe('sent');
    const token = preferenceToken(CUSTOMER);
    expect(sent[0].html).toContain(`/preferences/${token}`);
    expect(sent[0].headers?.['List-Unsubscribe']).toContain(`/api/v1/public/campaign-preferences/${token}/unsubscribe?channel=email`);
    expect(sent[0].headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('the preference page: a personal link that cannot be guessed; stopping and agreeing again are recorded', async () => {
    const token = preferenceToken(CUSTOMER);
    expect(customerOfToken(token)).toBe(CUSTOMER);
    expect(customerOfToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull();
    expect((await request('GET', '/api/v1/public/campaign-preferences/not-a-token')).statusCode).toBe(404);
    const page = await request('GET', `/api/v1/public/campaign-preferences/${token}`);
    expect(page.statusCode).toBe(200);
    expect(page.body.data).toMatchObject({ business_name: 'Campaign Send Biz', first_name: 'Clara' });
    expect(page.body.data.channels.find((c: any) => c.channel === 'email').subscribed).toBe(false);
    const on = await request('PUT', `/api/v1/public/campaign-preferences/${token}`, { email: true, whatsapp: true });
    expect(on.body.data.channels.filter((c: any) => c.subscribed).map((c: any) => c.channel).sort()).toEqual(['email', 'whatsapp']);
    // One click from the mail program stops email only.
    const off = await request('POST', `/api/v1/public/campaign-preferences/${token}/unsubscribe?channel=email`);
    expect(off.statusCode).toBe(200);
    const { rows } = await adminPool.query(
      `SELECT channel, opted_in, source FROM mkt_communication_preferences WHERE customer_id = $1 AND category = 'marketing' ORDER BY channel`, [CUSTOMER]);
    expect(rows).toEqual([{ channel: 'email', opted_in: false, source: 'unsubscribe_link' }, { channel: 'whatsapp', opted_in: true, source: 'portal' }]);
    const { rows: history } = await adminPool.query(`SELECT method FROM cus_consent_events WHERE customer_id = $1 ORDER BY created_at`, [CUSTOMER]);
    expect(history.map((h) => h.method)).toEqual(['portal', 'portal', 'unsubscribe_link']);
  });

  it('Marketing is now Campaigns: the module and the permission were renamed', async () => {
    const { rows } = await adminPool.query(`SELECT key, label FROM sys_feature_flags WHERE key IN ('module.marketing', 'module.campaigns')`);
    expect(rows).toEqual([{ key: 'module.campaigns', label: 'Campaigns' }]);
    const { rows: roles } = await adminPool.query(`SELECT COUNT(*)::int AS n FROM usr_roles WHERE permissions ?| ARRAY['marketing:*', 'marketing:read']`);
    expect(roles[0].n).toBe(0);
  });
});
