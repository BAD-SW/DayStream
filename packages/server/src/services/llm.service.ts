import { adminPool } from '../db/pool';
import { msg } from '../i18n';

/**
 * The language model (Phase 43, design 2.1a): one way to ask for a JSON answer, with switchable providers tried in
 * order (GroqCloud first, Google AI Studio as the fallback). The order and models are platform settings
 * (Configuration > Language model); the keys stay in the environment and are never stored or logged. Each business
 * has a daily limit, and every request and answer is capped in length, with a timeout.
 */

export type LlmProvider = 'groq' | 'google';
export const LLM_PROVIDERS: readonly LlmProvider[] = ['groq', 'google'];
export interface LlmProviderSetting { provider: LlmProvider; model: string; enabled: boolean }
export interface LlmSettings { providers: LlmProviderSetting[]; daily_limit_per_business: number }

export const DEFAULT_LLM_SETTINGS: LlmSettings = {
  providers: [
    { provider: 'groq', model: 'openai/gpt-oss-120b', enabled: true },
    { provider: 'google', model: 'gemini-flash-lite-latest', enabled: true },
  ],
  daily_limit_per_business: 100,
};

const KEY_ENV: Record<LlmProvider, string> = { groq: 'GROQ_API_KEY', google: 'GOOGLE_AI_API_KEY' };
const TIMEOUT_MS = 20_000;
const MAX_PROMPT_CHARS = 24_000;
const MAX_OUTPUT_TOKENS = 1500;

export class LlmError extends Error {
  constructor(message: string, public status = 503, public code = 'LLM_UNAVAILABLE') { super(message); this.name = 'LlmError'; }
}

export const hasKey = (p: LlmProvider): boolean => !!(process.env[KEY_ENV[p]] || '').trim();

function cleanSettings(raw: unknown): LlmSettings {
  const r = (raw ?? {}) as Partial<LlmSettings>;
  const seen = new Set<LlmProvider>();
  const providers: LlmProviderSetting[] = [];
  for (const p of Array.isArray(r.providers) ? r.providers : []) {
    const provider = (p as LlmProviderSetting)?.provider;
    if (!LLM_PROVIDERS.includes(provider) || seen.has(provider)) continue;
    seen.add(provider);
    const model = typeof p.model === 'string' && /^[\w./:-]{1,100}$/.test(p.model.trim()) ? p.model.trim() : DEFAULT_LLM_SETTINGS.providers.find((d) => d.provider === provider)!.model;
    providers.push({ provider, model, enabled: p.enabled !== false });
  }
  for (const d of DEFAULT_LLM_SETTINGS.providers) if (!seen.has(d.provider)) providers.push({ ...d });
  const limit = Number(r.daily_limit_per_business);
  return { providers, daily_limit_per_business: Number.isInteger(limit) && limit >= 0 && limit <= 10_000 ? limit : DEFAULT_LLM_SETTINGS.daily_limit_per_business };
}

export async function getLlmSettings(): Promise<LlmSettings> {
  const { rows } = await adminPool.query<{ config_data: unknown }>(`SELECT config_data FROM sys_system_configurations WHERE category = 'language_model'`);
  return cleanSettings(rows[0]?.config_data);
}

export async function saveLlmSettings(input: unknown, actorId: string): Promise<LlmSettings> {
  const settings = cleanSettings(input);
  await adminPool.query(
    `INSERT INTO sys_system_configurations (category, config_data, updated_by, updated_at) VALUES ('language_model', $1, $2, NOW())
     ON CONFLICT (category) DO UPDATE SET config_data = $1, updated_by = $2, updated_at = NOW()`, [JSON.stringify(settings), actorId]);
  return settings;
}

// ── The daily limit per business ─────────────────────────────────────────────────────────────────────────

/** Count one request for the business today, refusing it when the limit is reached. */
async function takeRequest(businessId: string, limit: number): Promise<void> {
  if (limit <= 0) throw new LlmError(msg('errors:llm.dailyLimit', { limit }), 429, 'LLM_DAILY_LIMIT');
  const { rows } = await adminPool.query<{ requests: number }>(
    `INSERT INTO sys_llm_usage (tenant_id, business_id, day, requests)
     SELECT tenant_id, id, CURRENT_DATE, 1 FROM sys_businesses WHERE id = $1
     ON CONFLICT (business_id, day) DO UPDATE SET requests = sys_llm_usage.requests + 1, updated_at = NOW()
       WHERE sys_llm_usage.requests < $2
     RETURNING requests`, [businessId, limit]);
  if (!rows[0]) throw new LlmError(msg('errors:llm.dailyLimit', { limit }), 429, 'LLM_DAILY_LIMIT');
}
async function countFailure(businessId: string): Promise<void> {
  await adminPool.query(`UPDATE sys_llm_usage SET failures = failures + 1, updated_at = NOW() WHERE business_id = $1 AND day = CURRENT_DATE`, [businessId]);
}

// ── The providers ────────────────────────────────────────────────────────────────────────────────────────

export interface JsonRequest { system: string; user: string; /** Longest answer, in tokens (default 1500, at most 4000). */ maxTokens?: number; /** 0 (default) for criteria; a little more for writing. */ temperature?: number }
export interface JsonAnswer { json: unknown; provider: LlmProvider; model: string }

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: controller.signal });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const e = (data.error ?? {}) as { message?: string };
      // i18n-ignore: the provider's answer, written to the server log only (never shown to a person).
      throw new Error(`HTTP ${res.status}${e.message ? `: ${String(e.message).slice(0, 200)}` : ''}`);
    }
    return data;
  } finally { clearTimeout(timer); }
}

const outputTokens = (r: JsonRequest) => Math.min(4000, Math.max(100, Math.trunc(r.maxTokens ?? MAX_OUTPUT_TOKENS)));

/** The answer's text as JSON (a model may wrap it in a code fence). */
function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  return JSON.parse(t);
}

async function askGroq(model: string, r: JsonRequest): Promise<unknown> {
  const data = await post('https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${process.env.GROQ_API_KEY}` }, {
    model, temperature: r.temperature ?? 0, max_completion_tokens: outputTokens(r), response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.user }],
  }) as { choices?: Array<{ message?: { content?: string } }> };
  return parseJson(data.choices?.[0]?.message?.content ?? '');
}

async function askGoogle(model: string, r: JsonRequest): Promise<unknown> {
  const data = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': String(process.env.GOOGLE_AI_API_KEY) }, {
    systemInstruction: { parts: [{ text: r.system }] },
    contents: [{ role: 'user', parts: [{ text: r.user }] }],
    generationConfig: { temperature: r.temperature ?? 0, maxOutputTokens: outputTokens(r), responseMimeType: 'application/json' },
  }) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return parseJson((data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''));
}

const ASK: Record<LlmProvider, (model: string, r: JsonRequest) => Promise<unknown>> = { groq: askGroq, google: askGoogle };

/**
 * Ask for a JSON answer for a business: the providers in order, the next one when one fails, times out or gives
 * something that is not JSON. `check` refuses an answer of the wrong shape (the next provider is then asked).
 */
export async function askJson(businessId: string, r: JsonRequest, check: (json: unknown) => boolean = () => true): Promise<JsonAnswer> {
  if (r.system.length + r.user.length > MAX_PROMPT_CHARS) throw new LlmError(msg('errors:llm.tooLong'), 400, 'LLM_TOO_LONG');
  const settings = await getLlmSettings();
  const usable = settings.providers.filter((p) => p.enabled && hasKey(p.provider));
  if (!usable.length) throw new LlmError(msg('errors:llm.notConfigured'), 503, 'LLM_NOT_CONFIGURED');
  await takeRequest(businessId, settings.daily_limit_per_business);
  for (const p of usable) {
    try {
      const json = await ASK[p.provider](p.model, r);
      if (check(json)) return { json, provider: p.provider, model: p.model };
      console.warn(`Language model ${p.provider} gave an answer of the wrong shape`);
    } catch (err) {
      // The reason only (never the key, which is only ever in a header).
      console.warn(`Language model ${p.provider} failed: ${(err as Error)?.name === 'AbortError' ? 'timed out' : (err as Error)?.message}`);
    }
  }
  await countFailure(businessId);
  throw new LlmError(msg('errors:llm.unavailable'));
}

/** Configuration's test: one tiny request to one provider, outside any business's limit. */
export async function testProvider(provider: LlmProvider, model: string): Promise<{ ok: boolean; message: string }> {
  if (!hasKey(provider)) return { ok: false, message: `${KEY_ENV[provider]} is not set in the environment` };
  try {
    const json = await ASK[provider](model, { system: 'Answer with JSON only.', user: 'Return {"ok": true}.' }) as { ok?: unknown };
    return json && json.ok === true ? { ok: true, message: `${model} answered` } : { ok: false, message: `${model} answered, but not as expected` };
  } catch (err) {
    return { ok: false, message: (err as Error)?.name === 'AbortError' ? 'Timed out' : String((err as Error)?.message || err).slice(0, 300) };
  }
}
