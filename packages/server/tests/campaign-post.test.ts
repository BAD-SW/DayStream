import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { htmlBlocks, paperFor } from '../src/services/campaign-letters.service';
import { preferenceToken } from '../src/services/campaign-preferences.service';
import { msgIn } from '../src/i18n';

// Phase 43, part 7c (design 5.3): letters made at the run and kept; the PDF (A4 or US Letter) and the CSV list;
// Mark as posted; post needs no prior agreement but can be switched off on the preference page.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ = ''; let OWNER = ''; let TEMPLATE = ''; let CAMPAIGN = '';
const userIds: string[] = [];
const C: Record<string, string> = {};

interface Res { statusCode: number; headers: http.IncomingHttpHeaders; raw: Buffer; body: { data?: any; error?: string } }
function request(method: string, path: string, body?: unknown, token?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          server.close();
          const raw = Buffer.concat(chunks); let b = {};
          try { b = JSON.parse(raw.toString('utf8')); } catch { /* not JSON */ }
          resolve({ statusCode: res.statusCode!, headers: res.headers, raw, body: b });
        });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}
const u = (path: string) => `/api/v1/campaigns${path}${path.includes('?') ? '&' : '?'}business_id=${BIZ}`;
async function customer(key: string, fields: Record<string, unknown>): Promise<void> {
  const cols = ['tenant_id', 'business_id', 'reference_number', 'first_name', 'last_name', 'city', 'email', ...Object.keys(fields)];
  const vals = [TENANT_ID, BIZ, `POST-${key}-${crypto.randomUUID().slice(0, 6)}`, key, 'Letter', 'Palma', `${key.toLowerCase()}@post.test`, ...Object.values(fields)];
  C[key] = (await adminPool.query(`INSERT INTO cus_customers (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, vals)).rows[0].id;
}
const audience = { criteria: [{ kind: 'city', values: ['Palma'] }], channels: ['post'], default_channel: 'post' };

describe('Campaign letters (Phase 43, part 7c)', () => {
  beforeAll(async () => {
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Post Biz', 'cmp-post-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = authService.generateAccessToken((await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $2, 'cmp-post-owner@example.com', 'Post', 'Owner', 'hashed', 'business_owner', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, BIZ])).rows[0].id, TENANT_ID, 'business_owner', ['campaigns:*', 'settings:*']);
    userIds.push((await adminPool.query(`SELECT id FROM usr_users WHERE email = 'cmp-post-owner@example.com' AND tenant_id = $1`, [TENANT_ID])).rows[0].id);
    TEMPLATE = (await request('POST', `/api/v1/campaign-templates?business_id=${BIZ}`, { name: 'Letter template' }, OWNER)).body.data.id;
    await request('PUT', `/api/v1/campaign-templates/${TEMPLATE}/versions/post/en?business_id=${BIZ}`,
      { body: '<h2>Spring at {{business_name}}</h2><p>Dear {{customer_first_name}},</p><ul><li>One</li><li>Two</li></ul><p>See you soon.</p>' }, OWNER);
    await customer('Lia', { address_line: '1 Main Street', postal_code: '07001' });
    await customer('Max', {});
    await customer('Ned', { address_line: '2 Side Street', postal_code: '07002' });
    // Ned switched letters with offers off.
    await adminPool.query(`INSERT INTO mkt_communication_preferences (tenant_id, business_id, customer_id, channel, category, opted_in, source) VALUES ($1, $2, $3, 'post', 'marketing', false, 'test')`, [TENANT_ID, BIZ, C.Ned]);
  });
  afterAll(async () => {
    for (const t of ['cmp_campaigns', 'cmp_templates', 'mkt_communication_preferences']) await adminPool.query(`DELETE FROM ${t} WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_business_configurations WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('reads the template\'s HTML as styled blocks, and picks the paper from the time zone', () => {
    const blocks = htmlBlocks('<h2>Hi</h2><p>Hello <strong>Ana</strong><br>again &amp; again</p><ol><li>One</li><li>Two</li></ol><img src="/storage/x.png" style="width:50%">');
    expect(blocks).toEqual([
      { kind: 'text', spans: [{ text: 'Hi', bold: true, italic: false, underline: false }], size: 16, indent: 0, bullet: null, gap: 4 },
      { kind: 'text', spans: [
        { text: 'Hello ', bold: false, italic: false, underline: false }, { text: 'Ana', bold: true, italic: false, underline: false },
        { text: '\n', bold: false, italic: false, underline: false }, { text: 'again & again', bold: false, italic: false, underline: false },
      ], size: 11, indent: 0, bullet: null, gap: 8 },
      { kind: 'text', spans: [{ text: 'One', bold: false, italic: false, underline: false }], size: 11, indent: 14, bullet: '1.', gap: 3 },
      { kind: 'text', spans: [{ text: 'Two', bold: false, italic: false, underline: false }], size: 11, indent: 14, bullet: '2.', gap: 3 },
      { kind: 'image', src: '/storage/x.png', widthPct: 50 },
    ]);
    expect(paperFor('America/New_York')).toBe('letter');
    expect(paperFor('Europe/Madrid')).toBe('a4');
    expect(paperFor(null)).toBe('a4');
    // The stop line keeps the link as it is.
    expect(msgIn('en', 'email:campaign.postStop', { business: 'Post Biz', link: 'https://x.test/preferences/a.b' })).toBe('To stop letters from Post Biz, visit https://x.test/preferences/a.b');
  });

  it('makes a letter for each customer with an address who has not switched letters off, kept as made', async () => {
    CAMPAIGN = (await request('POST', u(''), { name: 'Spring letters' }, OWNER)).body.data.id;
    expect((await request('PUT', u(`/${CAMPAIGN}`), { ...audience, template_id: TEMPLATE }, OWNER)).statusCode).toBe(200);
    // Post needs no connection, so nothing is shown as not connected (owner, 10 Dec 2026).
    expect((await request('GET', u(`/${CAMPAIGN}/unconnected`), undefined, OWNER)).body.data).toEqual([]);
    const preview = (await request('POST', u(`/${CAMPAIGN}/audience/preview`), audience, OWNER)).body.data;
    expect(preview).toMatchObject({ matched: 3, receiving: 1, excluded: { no_address: 1, no_consent: 1 } });
    expect((await request('POST', u(`/${CAMPAIGN}/run-now`), {}, OWNER)).statusCode).toBe(200);
    const { rows } = await adminPool.query(`SELECT customer_id, status, address, letter_html FROM cmp_deliveries WHERE campaign_id = $1`, [CAMPAIGN]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ customer_id: C.Lia, status: 'produced', address: '1 Main Street\n07001 Palma' });
    expect(rows[0].letter_html).toContain('Dear Lia,');
    expect(rows[0].letter_html).toContain('Spring at Post Biz');
    // The customer moves: the letter stays as made.
    await adminPool.query(`UPDATE cus_customers SET address_line = '9 New Road' WHERE id = $1`, [C.Lia]);
    const runs = (await request('GET', u(`/${CAMPAIGN}/runs`), undefined, OWNER)).body.data;
    expect(runs.rows[0]).toMatchObject({ sent: 1, letters: 1, posted_at: null });
    expect((await request('GET', u(`/${CAMPAIGN}/results`), undefined, OWNER)).body.data).toMatchObject({ sent: 1 });
  });

  it('downloads the letters as a PDF on A4 or Letter and the list as CSV, and marks them posted', async () => {
    const runId = (await request('GET', u(`/${CAMPAIGN}/runs`), undefined, OWNER)).body.data.rows[0].id as string;
    const pdf = await request('GET', u(`/${CAMPAIGN}/runs/${runId}/letters.pdf`), undefined, OWNER);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('-a4.pdf');
    expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');
    const letter = await request('GET', u(`/${CAMPAIGN}/runs/${runId}/letters.pdf?size=letter`), undefined, OWNER);
    expect(letter.headers['content-disposition']).toContain('-letter.pdf');
    // US Letter is 612 x 792 points; A4 595.28 x 841.89.
    expect(letter.raw.toString('latin1')).toMatch(/MediaBox \[0 0 612 792\]/);
    expect(pdf.raw.toString('latin1')).toMatch(/MediaBox \[0 0 595\.28 841\.89\]/);
    const csv = await request('GET', u(`/${CAMPAIGN}/runs/${runId}/letters.csv`), undefined, OWNER);
    expect(csv.statusCode).toBe(200);
    const lines = csv.raw.toString('utf8').replace(/^\ufeff/, '').trim().split('\r\n');
    expect(lines).toEqual(['Name,Address,Postal code and city,Language', 'Lia Letter,1 Main Street,07001 Palma,en']);
    const posted = await request('POST', u(`/${CAMPAIGN}/runs/${runId}/posted`), { posted: true }, OWNER);
    expect(posted.body.data.posted_at).not.toBeNull();
    expect((await request('GET', u(`/${CAMPAIGN}/runs`), undefined, OWNER)).body.data.rows[0].posted_at).not.toBeNull();
    expect((await request('GET', u(`/${CAMPAIGN}/runs/${crypto.randomUUID()}/letters.pdf`), undefined, OWNER)).statusCode).toBe(404);
  });

  it('lets a customer switch letters off on the preference page', async () => {
    const token = preferenceToken(C.Lia);
    const page = (await request('GET', `/api/v1/public/campaign-preferences/${token}`)).body.data;
    expect(page.channels.find((c: { channel: string }) => c.channel === 'post')).toEqual({ channel: 'post', subscribed: true, service: true });
    await request('PUT', `/api/v1/public/campaign-preferences/${token}`, { post: false });
    // Letters are on until switched off; switching offers by post off leaves Lia out of the next Marketing letters.
    const preview = (await request('POST', u(`/${CAMPAIGN}/audience/preview`), audience, OWNER)).body.data;
    expect(preview.receiving).toBe(0);
  });
});
