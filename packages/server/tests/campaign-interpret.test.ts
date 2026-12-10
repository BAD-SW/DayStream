import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';

// Phase 43, part 4b: the sentence to criteria through the language model (Groq first, Google as the fallback),
// checked against the catalog, the business's names matched by DayStream, questions for what is unclear, the
// daily limit, and the Configuration settings. The providers are stood in for by a fake fetch: no real request.

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
let BIZ = ''; let OWNER = ''; let SYSTEM = ''; let CAMPAIGN = ''; let HOT = '';
const userIds: string[] = [];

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
async function user(email: string, role: string, persona: string, perms: string[]): Promise<string> {
  const id = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Llm', 'Tester', 'hashed', $4, 'active', $5)
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, role = EXCLUDED.role, status = 'active' RETURNING id`,
    [TENANT_ID, BIZ, email, role, persona])).rows[0].id as string;
  userIds.push(id);
  return authService.generateAccessToken(id, TENANT_ID, role, perms);
}

// The fake providers: each call is recorded; the answer is chosen per test.
type Reply = { status: number; body: unknown };
const calls: Array<{ url: string; body: string }> = [];
let groqReply: Reply = { status: 500, body: {} };
let googleReply: Reply = { status: 500, body: {} };
const groqJson = (json: unknown): Reply => ({ status: 200, body: { choices: [{ message: { content: JSON.stringify(json) } }] } });
const googleJson = (json: unknown): Reply => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] } });
const realFetch = globalThis.fetch;
function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (!url.includes('api.groq.com') && !url.includes('generativelanguage.googleapis.com')) return realFetch(input, init);
  calls.push({ url, body: String(init?.body ?? '') });
  const reply = url.includes('groq') ? groqReply : googleReply;
  return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } }));
}

const interpret = (sentence: string, exchange: unknown[] = []) =>
  request('POST', `/api/v1/campaigns/${CAMPAIGN}/audience/interpret?business_id=${BIZ}`, { sentence, exchange, language: 'en' }, OWNER);
const setLimit = (n: number) => request('PUT', '/api/v1/admin/system-config/language-model', {
  providers: [{ provider: 'groq', model: 'openai/gpt-oss-120b', enabled: true }, { provider: 'google', model: 'gemini-flash-latest', enabled: true }],
  daily_limit_per_business: n,
}, SYSTEM);

describe('Campaign audience from a sentence (Phase 43, part 4b)', () => {
  const saved = { groq: process.env.GROQ_API_KEY, google: process.env.GOOGLE_AI_API_KEY };
  let previousSettings: unknown = null;
  beforeAll(async () => {
    vi.stubGlobal('fetch', fakeFetch);
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.GOOGLE_AI_API_KEY = 'test-google-key';
    previousSettings = (await adminPool.query(`SELECT config_data FROM sys_system_configurations WHERE category = 'language_model'`)).rows[0]?.config_data ?? null;
    BIZ = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency, default_language) VALUES ($1, 'Llm Biz', 'cmp-llm-biz', 'active', 'Europe/Madrid', 'EUR', 'en')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    await adminPool.query(`DELETE FROM cmp_campaigns WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_llm_usage WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM svc_services WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM svc_categories WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM cus_customers WHERE business_id = $1`, [BIZ]);
    OWNER = await user('cmp-llm-owner@example.com', 'business_owner', 'business', ['campaigns:*']);
    SYSTEM = await user('cmp-llm-system@example.com', 'system_admin', 'system', ['*:*']);
    const cat = (await adminPool.query(`INSERT INTO svc_categories (business_id, name) VALUES ($1, 'Llm Massage') RETURNING id`, [BIZ])).rows[0].id as string;
    const svc = async (name: string) => (await adminPool.query(
      `INSERT INTO svc_services (business_id, category_id, name, slug, status, default_duration, booking_type, max_capacity) VALUES ($1, $4, $2, $3, 'active', 60, 'individual', 1) RETURNING id`,
      [BIZ, name, `llm-${crypto.randomUUID().slice(0, 8)}`, cat])).rows[0].id as string;
    HOT = await svc('Hot Stone Massage');
    await svc('Deep Tissue 60');
    await svc('Deep Tissue 90');
    await adminPool.query(`INSERT INTO cus_customers (tenant_id, business_id, reference_number, first_name, last_name, email) VALUES ($1, $2, 'LLM-1', 'Secret', 'Person', 'secret.person@example.test')`, [TENANT_ID, BIZ]);
    CAMPAIGN = (await request('POST', `/api/v1/campaigns?business_id=${BIZ}`, { name: 'Sentence test' }, OWNER)).body.data.id;
    await setLimit(100);
  });
  afterEach(() => { calls.length = 0; });
  afterAll(async () => {
    vi.unstubAllGlobals();
    process.env.GROQ_API_KEY = saved.groq; process.env.GOOGLE_AI_API_KEY = saved.google;
    if (previousSettings) await adminPool.query(`UPDATE sys_system_configurations SET config_data = $1 WHERE category = 'language_model'`, [JSON.stringify(previousSettings)]);
    else await adminPool.query(`DELETE FROM sys_system_configurations WHERE category = 'language_model'`);
    await adminPool.query(`DELETE FROM cmp_campaigns WHERE business_id = $1`, [BIZ]);
    await adminPool.query(`DELETE FROM sys_llm_usage WHERE business_id = $1`, [BIZ]);
    await removeTestData({ businessIds: [BIZ], userIds });
  });

  it('turns the sentence into checked criteria, matching the business\'s names itself; the model sees no customer data', async () => {
    groqReply = groqJson({
      criteria: [
        { kind: 'gender', values: ['female'] },
        { kind: 'service_booked', service_names: ['hot stone'], within_days: 90 },
        { kind: 'favourite_colour', values: ['blue'] },
        { kind: 'total_spent', min: 150 },
        { kind: 'has_detail', detail: 'birthday', state: 'missing' },
      ],
      questions: [], unsupported: ['their favourite colour'], channel: 'email', topic: 'spring offer',
    });
    const r = await interpret('Women who had a hot stone massage in the last 3 months and spent over 150, email them about our spring offer');
    expect(r.statusCode).toBe(200);
    expect(r.body.data).toMatchObject({
      criteria: [{ kind: 'gender', values: ['female'] }, { kind: 'service_booked', service_ids: [HOT], within_days: 90 }, { kind: 'total_spent', min: 15000 }, { kind: 'has_detail', detail: 'birthday', state: 'missing' }],
      questions: [], ignored: ['favourite_colour'], unsupported: ['their favourite colour'], channel: 'email', topic: 'spring offer', provider: 'groq',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).not.toContain('secret.person@example.test');
    expect(calls[0].body).not.toContain('test-groq-key');
    const { rows } = await adminPool.query(`SELECT audience_prompt, audience_criteria FROM cmp_campaigns WHERE id = $1`, [CAMPAIGN]);
    expect(rows[0].audience_prompt).toContain('hot stone');
    // Criteria are only saved with the campaign (the business confirms first).
    expect(rows[0].audience_criteria).toBeNull();
  });

  it('asks when a name matches several or none of the business\'s records, and keeps the exchange', async () => {
    groqReply = groqJson({ criteria: [{ kind: 'service_booked', service_names: ['deep tissue'] }, { kind: 'staff_seen', staff_names: ['Zorro'] }], questions: [{ question: 'What do you mean by recently?', choices: ['Last 30 days', 'Last 90 days'] }] });
    const r = await interpret('Recent deep tissue customers who saw Zorro');
    expect(r.body.data.criteria).toEqual([]);
    const qs = r.body.data.questions.map((q: { question: string; choices: string[] }) => q.question);
    expect(qs[0]).toBe('Which of these do you mean by "deep tissue" (service)?');
    expect(r.body.data.questions[0].choices.sort()).toEqual(['Deep Tissue 60', 'Deep Tissue 90']);
    expect(qs).toContain('What do you mean by recently?');
    const { rows } = await adminPool.query(`SELECT audience_exchange FROM cmp_campaigns WHERE id = $1`, [CAMPAIGN]);
    expect(rows[0].audience_exchange.length).toBe(3);
    expect(rows[0].audience_exchange.every((t: { answer: unknown }) => t.answer === null)).toBe(true);
    // Answering sends the exchange to the model with the sentence.
    groqReply = groqJson({ criteria: [{ kind: 'service_booked', service_names: ['Deep Tissue 90'], within_days: 30 }], questions: [] });
    const next = await interpret('Recent deep tissue customers', [{ question: qs[0], choices: ['Deep Tissue 60', 'Deep Tissue 90'], answer: 'Deep Tissue 90' }]);
    expect(next.body.data.criteria[0]).toMatchObject({ kind: 'service_booked', within_days: 30 });
    expect(JSON.parse(JSON.parse(calls[1].body).messages[1].content).exchange).toEqual([{ question: qs[0], answer: 'Deep Tissue 90' }]);
  });

  it('uses Google when Groq fails or answers in the wrong shape, and says so when both fail', async () => {
    groqReply = { status: 500, body: { error: { message: 'busy' } } };
    googleReply = googleJson({ criteria: [{ kind: 'age', min: 30 }], questions: [] });
    const r = await interpret('People over 30');
    expect(r.body.data).toMatchObject({ provider: 'google', criteria: [{ kind: 'age', min: 30 }] });
    groqReply = groqJson('not an object');
    expect((await interpret('People over 30')).body.data.provider).toBe('google');
    googleReply = { status: 429, body: { error: { message: 'quota' } } };
    groqReply = { status: 500, body: {} };
    const both = await interpret('People over 30');
    expect(both.statusCode).toBe(503);
    expect(both.body.error).toContain('could not answer just now');
  });

  it('stops at the daily limit for the business, and when no provider has a key', async () => {
    await adminPool.query(`DELETE FROM sys_llm_usage WHERE business_id = $1`, [BIZ]);
    await setLimit(2);
    groqReply = groqJson({ criteria: [], questions: [] });
    expect((await interpret('Everyone')).statusCode).toBe(200);
    expect((await interpret('Everyone')).statusCode).toBe(200);
    const third = await interpret('Everyone');
    expect(third.statusCode).toBe(429);
    expect(third.body.code).toBe('LLM_DAILY_LIMIT');
    expect(calls).toHaveLength(2);
    await setLimit(100);
    delete process.env.GROQ_API_KEY; delete process.env.GOOGLE_AI_API_KEY;
    const none = await interpret('Everyone');
    expect(none.statusCode).toBe(503);
    expect(none.body.code).toBe('LLM_NOT_CONFIGURED');
    process.env.GROQ_API_KEY = 'test-groq-key'; process.env.GOOGLE_AI_API_KEY = 'test-google-key';
  });

  it('drafts a message per channel from the "about" line, cleaned to each channel\'s rules, and changes it on request', async () => {
    const d = (body: unknown) => request('POST', `/api/v1/campaigns/${CAMPAIGN}/draft?business_id=${BIZ}`, body, OWNER);
    expect((await d({ about: '  ' })).statusCode).toBe(400);
    await request('PUT', `/api/v1/campaigns/${CAMPAIGN}?business_id=${BIZ}`, { purpose: 'service', channels: ['email', 'sms'], default_channel: 'email' }, OWNER);
    groqReply = groqJson({ drafts: [
      { channel: 'email', subject: 'A treat for you, {{customer_first_name}}', paragraphs: ['Hi {{customer_first_name}}, 20% off any massage until Friday.', '- Any massage\n- Until Friday', '<script>x()</script> {{secret_token}} {{business_name}}'] },
      { channel: 'sms', subject: 'ignored', body: '<b>Hi {{customer_first_name}}</b>, 20% off any massage until Friday. {{business_name}}' },
      { channel: 'post', body: '<p>not asked for</p>' },
    ] });
    const r = await d({ about: '20% off any massage until Friday' });
    expect(r.statusCode).toBe(200);
    const drafts = r.body.data.drafts as Array<{ channel: string; language: string; subject: string | null; body: string }>;
    expect(drafts.map((x) => `${x.channel}:${x.language}`)).toEqual(['email:en', 'sms:en']);
    expect(drafts[0].subject).toBe('A treat for you, {{customer_first_name}}');
    // The model writes plain paragraphs; DayStream builds the HTML, so anything it writes is only text.
    expect(drafts[0].body).toContain('<p>Hi {{customer_first_name}}, 20% off any massage until Friday.</p><ul><li>Any massage</li><li>Until Friday</li></ul>');
    expect(drafts[0].body).not.toMatch(/<script|secret_token/);
    expect(drafts[0].body).toContain('{{business_name}}');
    expect(drafts[1]).toMatchObject({ subject: null, body: 'Hi {{customer_first_name}}, 20% off any massage until Friday. {{business_name}}' });
    // The model is told the brief, the business and its services; never customer data.
    const sent = JSON.parse(JSON.parse(calls[0].body).messages[1].content);
    expect(sent).toMatchObject({ brief: '20% off any massage until Friday', business: 'Llm Biz' });
    expect(sent.business_services).toContain('Hot Stone Massage');
    expect(calls[0].body).not.toContain('secret.person@example.test');
    expect((await adminPool.query(`SELECT about FROM cmp_campaigns WHERE id = $1`, [CAMPAIGN])).rows[0].about).toBe('20% off any massage until Friday');
    // A change request sends the previous drafts with the change.
    groqReply = groqJson({ drafts: [{ channel: 'email', subject: 'Shorter', paragraphs: ['Short.'] }, { channel: 'sms', body: 'Short.' }] });
    await d({ about: '20% off any massage until Friday', change: 'make it shorter', previous: drafts });
    const again = JSON.parse(JSON.parse(calls[1].body).messages[1].content);
    expect(again.change_requested).toBe('make it shorter');
    expect(again.previous_drafts).toHaveLength(2);
    expect(again.previous_drafts[0].paragraphs[0]).toBe('Hi {{customer_first_name}}, 20% off any massage until Friday.');
    // The channels on screen, saved or not (owner, 10 Dec 2026: How had only Post, the saved campaign Email and SMS).
    groqReply = groqJson({ drafts: [{ channel: 'post', subject: null, paragraphs: ['Dear {{customer_first_name}},', 'We are closed on Monday.'] }] });
    const onScreen = await d({ about: 'Closed on Monday', channels: ['post'], purpose: 'service' });
    expect((onScreen.body.data.drafts as Array<{ channel: string }>).map((x) => x.channel)).toEqual(['post']);
    expect(JSON.parse(calls[2].body).messages[0].content).toContain('Write one draft for each of these channels: post.');
    expect(JSON.parse(calls[2].body).messages[0].content).toContain('service messages (not marketing)');
    // A Marketing campaign cannot be drafted for SMS.
    expect((await d({ about: 'Offer', channels: ['sms'], purpose: 'marketing' })).statusCode).toBe(400);
  });

  it('saves drafts into the campaign\'s template (a new one when it has none), replacing versions only when asked', async () => {
    const save = (drafts: unknown, replace: boolean) => request('POST', `/api/v1/campaigns/${CAMPAIGN}/draft/save?business_id=${BIZ}`, { drafts, replace }, OWNER);
    expect((await save([], false)).statusCode).toBe(400);
    const first = await save([{ channel: 'email', language: 'en', subject: 'Hello', body: '<p>Hello {{customer_first_name}}</p>' }, { channel: 'sms', language: 'en', subject: null, body: 'Hello' }], false);
    expect(first.statusCode).toBe(200);
    expect(first.body.data).toMatchObject({ saved: 2, kept: 0 });
    const templateId = first.body.data.template_id as string;
    expect(first.body.data.campaign.template_id).toBe(templateId);
    const tpl = await request('GET', `/api/v1/campaign-templates/${templateId}?business_id=${BIZ}`, undefined, OWNER);
    expect(tpl.body.data.name).toBe('Sentence test');
    expect(tpl.body.data.versions).toHaveLength(2);
    const keep = await save([{ channel: 'email', language: 'en', subject: 'Other', body: '<p>Other</p>' }], false);
    expect(keep.body.data).toMatchObject({ saved: 0, kept: 1, template_id: templateId });
    const replaced = await save([{ channel: 'email', language: 'en', subject: 'Other', body: '<p>Other</p>' }], true);
    expect(replaced.body.data).toMatchObject({ saved: 1, kept: 0 });
    const after = await request('GET', `/api/v1/campaign-templates/${templateId}?business_id=${BIZ}`, undefined, OWNER);
    expect(after.body.data.versions.find((v: { channel: string }) => v.channel === 'email').subject).toBe('Other');
    // A template of another business, or an archived one, cannot be chosen.
    expect((await request('PUT', `/api/v1/campaigns/${CAMPAIGN}?business_id=${BIZ}`, { template_id: '00000000-0000-0000-0000-000000000123' }, OWNER)).statusCode).toBe(400);
    await adminPool.query(`DELETE FROM cmp_templates WHERE business_id = $1`, [BIZ]);
  });

  it('Configuration shows whether each key is set, never the key; only DayStream can change it', async () => {
    const view = await request('GET', '/api/v1/admin/system-config/language-model', undefined, SYSTEM);
    expect(view.body.data.keys).toEqual({ groq: true, google: true });
    expect(JSON.stringify(view.body.data)).not.toContain('test-groq-key');
    const cleaned = await request('PUT', '/api/v1/admin/system-config/language-model', {
      providers: [{ provider: 'google', model: 'gemini-flash-latest', enabled: true }, { provider: 'evil', model: 'x' }, { provider: 'groq', model: 'bad model!', enabled: false }],
      daily_limit_per_business: 'lots',
    }, SYSTEM);
    expect(cleaned.body.data.providers).toEqual([
      { provider: 'google', model: 'gemini-flash-latest', enabled: true },
      { provider: 'groq', model: 'openai/gpt-oss-120b', enabled: false },
    ]);
    expect(cleaned.body.data.daily_limit_per_business).toBe(100);
    expect((await request('GET', '/api/v1/admin/system-config/language-model', undefined, OWNER)).statusCode).toBe(403);
    await setLimit(100);
  });
});
