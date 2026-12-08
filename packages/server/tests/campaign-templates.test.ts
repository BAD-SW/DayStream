import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'http';
import { measureSms } from '@daystream/shared';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { cleanBody, fillHtml, fillText } from '../src/services/campaign-render.service';

// Phase 43, part 3 (templates): campaign templates with their branding and a version per channel and language,
// the server's cleaning of every body, the channel rules, the preview and the email test send.

const sent: Array<{ to?: string; subject?: string; html?: string; text?: string }> = [];
vi.mock('nodemailer', async (orig) => {
  const real = await orig<typeof import('nodemailer')>();
  const fake = { sendMail: async (m: { to?: string; subject?: string; html?: string; text?: string }) => { sent.push(m); return { messageId: `<tpl-${sent.length}@x>` }; } };
  return { ...real, default: { ...real, createTransport: () => fake, getTestMessageUrl: () => false }, createTransport: () => fake };
});

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ: string; let OTHER: string; let OWNER: string; let READER: string; let OTHER_OWNER: string;
const userIds: string[] = [];

interface Res { statusCode: number; body: { data?: any; error?: { message?: string; code?: string } } }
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
async function business(slug: string, name: string): Promise<string> {
  return (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language, languages, primary_color, secondary_color, logo_url)
     VALUES ($1, $2, $3, 'active', 'Europe/Madrid', 'EUR', 'en', ARRAY['es'], '#112233', '#445566', NULL)
     ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name, languages = EXCLUDED.languages, primary_color = EXCLUDED.primary_color,
       secondary_color = EXCLUDED.secondary_color, logo_url = NULL RETURNING id`, [TENANT_ID, name, slug])).rows[0].id;
}
async function user(email: string, biz: string, perms: string[]) {
  const id = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Tpl', 'Tester', 'hashed', 'business_owner', 'active', 'business')
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, status = 'active' RETURNING id`,
    [TENANT_ID, biz, email])).rows[0].id as string;
  userIds.push(id);
  return authService.generateAccessToken(id, TENANT_ID, 'business_owner', perms);
}
const u = (path: string, biz = BIZ) => `/api/v1/campaign-templates${path}${path.includes('?') ? '&' : '?'}business_id=${biz}`;

describe('Campaign templates (Phase 43, part 3)', () => {
  beforeAll(async () => {
    BIZ = await business('cmp-tpl-biz', 'Template Biz');
    OTHER = await business('cmp-tpl-other', 'Other Template Biz');
    await adminPool.query(`DELETE FROM cmp_templates WHERE business_id = ANY($1)`, [[BIZ, OTHER]]);
    OWNER = await user('cmp-tpl-owner@example.com', BIZ, ['campaigns:*', 'campaigns:read', 'settings:*']);
    READER = await user('cmp-tpl-reader@example.com', BIZ, ['campaigns:read']);
    OTHER_OWNER = await user('cmp-tpl-other@example.com', OTHER, ['campaigns:*', 'campaigns:read']);
  });
  afterAll(() => removeTestData({ businessIds: [BIZ, OTHER], userIds }));

  let TPL = '';

  it('creates, lists and opens a template; a name is required; the business is always named', async () => {
    expect((await request('POST', u(''), { name: '  ' }, OWNER)).statusCode).toBe(400);
    expect((await request('GET', '/api/v1/campaign-templates', undefined, OWNER)).statusCode).toBe(400);
    const created = await request('POST', u(''), { name: 'Birthday', description: 'Our birthday wishes' }, OWNER);
    expect(created.statusCode).toBe(201);
    TPL = created.body.data.id;
    expect(created.body.data).toMatchObject({ name: 'Birthday', status: 'active', logo_url: null, color_primary: null, versions: [] });
    const list = await request('GET', u(''), undefined, READER);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(TPL);
  });

  it('keeps businesses apart and needs the Campaigns permission to change anything', async () => {
    expect((await request('GET', u(`/${TPL}`, OTHER), undefined, OTHER_OWNER)).statusCode).toBe(404);
    expect((await request('PUT', u(`/${TPL}`, OTHER), { name: 'Taken' }, OTHER_OWNER)).statusCode).toBe(404);
    expect((await request('POST', u(''), { name: 'Reader' }, READER)).statusCode).toBe(403);
    expect((await request('PUT', u(`/${TPL}/versions/email/en`), { subject: 'x', body: 'x' }, READER)).statusCode).toBe(403);
  });

  it('cleans every email body: scripts, handlers, unsafe links and images go; image size and alignment stay', async () => {
    const body = '<p onclick="x()">Hi <b>{{customer_first_name}}</b> <script>alert(1)</script>'
      + '<a href="javascript:alert(1)">bad</a> <a href="https://example.com/offer" target="_blank">offer</a></p>'
      + '<img src="data:image/png;base64,AAAA"><img src="https://cdn.example.com/card.png" alt="Card" onerror="x()" '
      + 'style="width:50%;max-width:100%;height:auto;display:block;margin-left:auto;margin-right:auto;position:fixed">';
    const out = await request('PUT', u(`/${TPL}/versions/email/en`), { subject: 'Happy birthday, {{customer_first_name}}!', body }, OWNER);
    expect(out.statusCode).toBe(200);
    const saved: string = out.body.data.body;
    expect(saved).not.toMatch(/script|onclick|onerror|javascript:|data:image|position|target/);
    expect(saved).toContain('<a href="https://example.com/offer">offer</a>');
    expect(saved).toContain('src="https://cdn.example.com/card.png"');
    expect(saved).toContain('width:50%');
    expect(saved).toContain('margin-left:auto');
    expect(out.body.data.subject).toBe('Happy birthday, {{customer_first_name}}!');
  });

  it('accepts only the business\'s languages and each channel\'s rules', async () => {
    expect((await request('PUT', u(`/${TPL}/versions/email/fr`), { subject: 'x', body: 'x' }, OWNER)).statusCode).toBe(400);
    expect((await request('PUT', u(`/${TPL}/versions/fax/en`), { body: 'x' }, OWNER)).statusCode).toBe(400);
    const smsWithFile = await request('PUT', u(`/${TPL}/versions/sms/en`), { body: 'Hi', attachments: [{ path: 'x', filename: 'a.pdf', size: 1 }] }, OWNER);
    expect(smsWithFile.statusCode).toBe(400);
    expect((await request('PUT', u(`/${TPL}/versions/whatsapp/en`), { body: 'x'.repeat(1025) }, OWNER)).statusCode).toBe(400);
    // An attachment must be a file uploaded for this template (no other path).
    const foreign = await request('PUT', u(`/${TPL}/versions/email/es`), { subject: 'Hola', body: '<p>Hola</p>', attachments: [{ path: 'tenants/x/secret.pdf', filename: 'a.pdf', size: 1 }] }, OWNER);
    expect(foreign.statusCode).toBe(400);
    // SMS is text only: markup is removed.
    const sms = await request('PUT', u(`/${TPL}/versions/sms/en`), { body: '<b>Hi</b> {{customer_first_name}}, 20% off this week' }, OWNER);
    expect(sms.statusCode).toBe(200);
    expect(sms.body.data.body).toBe('Hi {{customer_first_name}}, 20% off this week');
    const es = await request('PUT', u(`/${TPL}/versions/email/es`), { subject: 'Feliz cumpleaños', body: '<p>Hola</p>' }, OWNER);
    expect(es.statusCode).toBe(200);
    const full = await request('GET', u(`/${TPL}`), undefined, OWNER);
    expect(full.body.data.versions.map((v: { channel: string; language: string }) => `${v.channel}:${v.language}`).sort()).toEqual(['email:en', 'email:es', 'sms:en']);
  });

  it('previews an email as it arrives: the template\'s colours (the defaults until set, never the business\'s), samples, the footer', async () => {
    const samples = { customer_first_name: 'Laura', sessions_left: '' };
    const body = '<p>Hi {{customer_first_name}} &amp; friends</p><p>Sessions left: {{sessions_left}}</p><p>From {{business_name}}</p>';
    const follows = await request('POST', u('/preview'), { channel: 'email', language: 'en', subject: 'For {{customer_first_name}}', body, branding: {}, samples }, OWNER);
    expect(follows.statusCode).toBe(200);
    const email = follows.body.data.email;
    expect(email.subject).toBe('For Laura');
    expect(email.html).toContain('background:#1A1A1A');
    expect(email.html).not.toContain('#112233');
    expect(email.html).toContain('Template Biz');
    expect(email.html).toContain('Hi Laura');
    // An empty context placeholder takes its line with it.
    expect(email.html).not.toContain('Sessions left');
    expect(email.text).toContain('You are receiving this because you agreed to hear from Template Biz.');
    const own = await request('POST', u('/preview'), { channel: 'email', language: 'en', subject: 's', body: '<p>x</p>', branding: { color_primary: '#AA0000', logo_url: 'https://cdn.example.com/logo.png' }, samples }, OWNER);
    expect(own.body.data.email.html).toContain('background:#AA0000');
    expect(own.body.data.email.html).toContain('src="https://cdn.example.com/logo.png"');
    const badLogo = await request('POST', u('/preview'), { channel: 'email', language: 'en', body: 'x', branding: { logo_url: 'javascript:alert(1)' } }, OWNER);
    expect(badLogo.statusCode).toBe(400);
  });

  it('previews an SMS with its STOP line and parts, and a post page with the address block', async () => {
    const sms = await request('POST', u('/preview'), { channel: 'sms', language: 'en', body: 'Hi {{customer_first_name}}', samples: { customer_first_name: 'Laura' } }, OWNER);
    expect(sms.body.data.sms.text).toBe('Hi Laura\nReply STOP to stop');
    expect(sms.body.data.sms.measure).toMatchObject({ parts: 1, encoding: 'gsm' });
    const post = await request('POST', u('/preview'), { channel: 'post', language: 'en', body: '<p>Dear {{customer_first_name}}</p>', samples: { customer_first_name: 'Laura', customer_name: 'Laura Martín', customer_address: 'Calle Mayor 12' } }, OWNER);
    expect(post.body.data.post.html).toContain('Laura Martín<br>Calle Mayor 12');
    expect(post.body.data.post.html).toContain('Dear Laura');
  });

  it('saves the template\'s own branding (checked); the logo is optional', async () => {
    expect((await request('PUT', u(`/${TPL}`), { name: 'Birthday', color_primary: 'red' }, OWNER)).statusCode).toBe(400);
    expect((await request('PUT', u(`/${TPL}`), { name: 'Birthday', logo_url: 'http://insecure.example.com/x.png' }, OWNER)).statusCode).toBe(400);
    const out = await request('PUT', u(`/${TPL}`), { name: 'Birthday wishes', color_primary: '#AA0000', color_secondary: '#00AA00' }, OWNER);
    expect(out.body.data).toMatchObject({ name: 'Birthday wishes', color_primary: '#AA0000', color_secondary: '#00AA00', logo_url: null });
  });

  it('sends the saved email version as a test, through the connection, with the template\'s branding', async () => {
    await request('PUT', `/api/v1/messaging-providers/email?business_id=${BIZ}`, { provider: 'smtp', host: 'smtp.example.com', port: 587, username: 'u', password: 'p', from_email: 'news@example.com' }, OWNER);
    sent.length = 0;
    const out = await request('POST', u(`/${TPL}/versions/email/en/test`), { to: 'me@example.test', samples: { customer_first_name: 'Laura' } }, OWNER);
    expect(out.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('[Test] Happy birthday, Laura!');
    expect(sent[0].html).toContain('background:#AA0000');
    expect(sent[0].html).toContain('width="276"');
    const missing = await request('POST', u(`/${TPL}/versions/email/es/test`), { to: 'nope' }, OWNER);
    expect(missing.statusCode).toBe(400);
  });

  it('copies with every version, archives and restores', async () => {
    const copy = await request('POST', u(`/${TPL}/copy`), {}, OWNER);
    expect(copy.statusCode).toBe(201);
    expect(copy.body.data.name).toBe('Birthday wishes (copy)');
    expect(copy.body.data.versions).toHaveLength(3);
    const archived = await request('POST', u(`/${copy.body.data.id}/archive`), {}, OWNER);
    expect(archived.body.data.status).toBe('archived');
    const list = await request('GET', u('?status=archived'), undefined, OWNER);
    expect(list.body.data.map((r: { id: string }) => r.id)).toEqual([copy.body.data.id]);
    expect((await request('POST', u(`/${copy.body.data.id}/restore`), {}, OWNER)).body.data.status).toBe('active');
    expect((await request('DELETE', u(`/${TPL}/versions/sms/en`), undefined, OWNER)).statusCode).toBe(200);
  });
});

describe('Campaign rendering helpers', () => {
  it('escapes what customers typed and fills text with empty context lines removed', () => {
    expect(fillHtml('<p>Hi {{customer_first_name}}</p>', { customer_first_name: '<b>Eve</b>' })).toBe('<p>Hi &lt;b&gt;Eve&lt;/b&gt;</p>');
    expect(fillText('Hi {{customer_first_name}}\nLeft: {{sessions_left}}\nBye', { customer_first_name: 'Ann' })).toBe('Hi Ann\nBye');
    expect(cleanBody('<img src="/storage/tenants/x/public/a.png" alt="A">')).toContain('src="/storage/tenants/x/public/a.png"');
    expect(cleanBody('<img src="/etc/passwd">')).toBe('');
  });
  it('counts SMS as phone networks do', () => {
    expect(measureSms('a'.repeat(160))).toMatchObject({ parts: 1, encoding: 'gsm' });
    expect(measureSms('a'.repeat(161))).toMatchObject({ parts: 2 });
    expect(measureSms('€')).toMatchObject({ characters: 2, encoding: 'gsm' });
    expect(measureSms('Hola 😀')).toMatchObject({ encoding: 'unicode', parts: 1 });
    expect(measureSms('😀'.repeat(36))).toMatchObject({ encoding: 'unicode', parts: 2 });
  });
});
