import { CRITERIA, CAMPAIGN_CHANNELS, SUPPORTED_LANGUAGES, validateCriteria } from '@daystream/shared';
import type { CampaignChannel, Criterion, FieldSpec, LookupKind } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { msg, msgIn } from '../i18n';
import { askJson } from './llm.service';
import { lookup } from './campaigns.service';

/**
 * From a sentence to criteria (Phase 43, design 2.1 and 2.1b): the language model answers with criteria from the
 * catalog and questions for anything unclear; DayStream checks every criterion against the catalog, matches the
 * business's own names (services, staff, tags...) to its records itself, and asks when a name is unclear. The model
 * never sees customer data: only the sentence, the exchange so far and the catalog.
 */

export interface ExchangeTurn { question: string; choices: string[]; answer: string | null }
export interface InterpretResult {
  criteria: Criterion[]; questions: Array<{ question: string; choices: string[] }>; ignored: string[]; unsupported: string[];
  channel: CampaignChannel | null; topic: string | null; provider: string;
}

const MAX_SENTENCE = 500;
const MAX_ROUNDS = 12;
const MAX_TEXT = 300;

/** What each criterion means, for the model (in English: instructions, never shown to people). */
const MEANING: Record<string, string> = {
  gender: 'the customer\'s gender', age: 'age in years (min and/or max)', birthday: 'birthday today, this week, this month or in the next N days',
  has_detail: 'a detail missing from, or recorded on, the customer record: birthday (date of birth), gender, email, phone, postal address',
  language: 'preferred language (ISO code)', customer_since: 'when they became a customer', lifecycle_stage: 'lifecycle stage', tags: 'customer tags (any of, or none of)',
  city: 'city in their address', region: 'region, state or province in their address', postcode: 'postcode or its first characters', country: 'country in their address',
  last_visit: 'last completed visit (appointment): more or less than N days ago, or never', visit_count: 'number of completed visits, optionally in the last N days',
  first_visit: 'first visit in the last N days', service_booked: 'booked a given service or service category, optionally in the last N days',
  staff_seen: 'visited a given staff member', upcoming_appointment: 'has (or has no) upcoming appointment', location_visited: 'visited one of the business\'s locations',
  total_spent: 'total spent (min and/or max, in the business\'s currency), optionally in the last N days',
  bought: 'bought a product, a service or a gift card, optionally given ones, optionally in the last N days', last_purchase: 'last purchase more or less than N days ago, or never',
  membership: 'has an active membership, has none, or cancelled one (optionally of given plans, cancelled in the last N days)',
  membership_card: 'the payment card of an active membership expires in the next N days (2 months = 60 days), or has already expired',
  membership_ends: 'active membership ends or renews in the next N days', package: 'has an active package (session pack)',
  sessions_left: 'sessions left on an active package: exactly N, or N or fewer (from 1)', package_expires: 'active package expires in the next N days',
  event: 'registered for, attended, or on the waiting list of an event or event category, optionally in the last N days',
};

/** A field naming the business's own things is given by the model as names: `service_ids` → `service_names`. */
const namesKey = (f: FieldSpec & { type: 'ids' }) => (f.key === 'ids' ? `${f.lookup}_names` : f.key.replace(/_ids$/, '_names'));

function catalogText(currency: string): string {
  return CRITERIA.map((c) => {
    const fields = c.fields.map((f) => {
      const opt = f.optional ? ' (optional)' : '';
      switch (f.type) {
        case 'choice': return `${f.key}: one of ${f.options.join('|')}${opt}`;
        case 'choices': return `${f.key}: list of ${f.options.join('|')}${opt}`;
        case 'number': return `${f.key}: integer ${f.min}-${f.max}${opt}`;
        case 'money': return `${f.key}: amount in ${currency}, a number${opt}`;
        case 'ids': return `${namesKey(f)}: list of names of the business's ${f.lookup.replace(/_/g, ' ')}, as the owner wrote them${opt}`;
        case 'texts': return `${f.key}: list of texts${opt}`;
        case 'languages': return `${f.key}: list of ${SUPPORTED_LANGUAGES.join('|')}${opt}`;
      }
    });
    return `- ${c.kind}: ${MEANING[c.kind] ?? c.kind}. Fields: ${fields.join('; ')}`;
  }).join('\n');
}

function systemPrompt(currency: string, language: string, today: string): string {
  return [
    'You turn a business owner\'s description of who should receive a marketing campaign into criteria from a fixed catalog.',
    'Reply with one JSON object only, in this shape:',
    '{"criteria": [{"kind": "...", ...fields}], "questions": [{"question": "...", "choices": ["...", "..."]}], "unsupported": ["..."], "channel": null, "topic": null}',
    'Rules:',
    '- Use only the kinds and fields in the catalog below. Never invent a kind or a field. All criteria apply together (AND).',
    '- For the business\'s own things (services, staff, tags, plans, packages, events, locations, products, categories) give the names exactly as the owner wrote them, in the *_names fields.',
    '- When part of the description cannot be expressed with the catalog, or is unclear (for example "VIP", "regulars", "recently", "big spenders"), do not guess: ask a short question with 2 to 4 suggested choices. Keep the criteria you are sure of.',
    `- Write questions and choices in this language: ${language}. Ask at most 3 questions.`,
    '- Use the answers in the exchange: do not ask again what was answered.',
    '- Ask only when the answer would change the criteria. Never ask the owner to confirm what they wrote, and never suggest workarounds such as creating tags.',
    '- When part of the description cannot be expressed with any kind in the catalog, do not ask about it: put that part, in a few words in the owner\'s language, in "unsupported".',
    '- A customer with a detail missing (for example no date of birth) is expressed with has_detail and state missing.',
    '- "channel": email, sms, whatsapp or post if the description says how to send it, else null. "topic": what the campaign is about if the description says so (a few words), else null.',
    `- Today is ${today}. "Recently" and similar words need a question unless the exchange answers them.`,
    'Catalog:',
    catalogText(currency),
  ].join('\n');
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

interface Resolution { ids: string[]; questions: Array<{ question: string; choices: string[] }> }

/** Match names the owner wrote to the business's records; ask when a name matches none or several. */
async function resolveNames(businessId: string, kind: LookupKind, names: string[], language: string, cache: Map<LookupKind, Array<{ id: string; name: string }>>): Promise<Resolution> {
  if (!cache.has(kind)) cache.set(kind, await lookup(businessId, kind));
  const rows = cache.get(kind)!;
  const out: Resolution = { ids: [], questions: [] };
  const what = msgIn(language, `errors:llm.lookup.${kind}`);
  for (const raw of names.slice(0, 20)) {
    const name = fold(String(raw)).slice(0, 100);
    if (!name) continue;
    const exact = rows.filter((r) => fold(r.name) === name);
    const near = exact.length ? exact : rows.filter((r) => fold(r.name).includes(name) || name.includes(fold(r.name)));
    if (near.length === 1) { out.ids.push(near[0].id); continue; }
    if (near.length > 1) {
      out.questions.push({ question: msgIn(language, 'errors:llm.whichOne', { name: String(raw), what }), choices: near.slice(0, 4).map((r) => r.name) });
    } else {
      out.questions.push({ question: msgIn(language, 'errors:llm.notFound', { name: String(raw), what }), choices: rows.slice(0, 4).map((r) => r.name) });
    }
  }
  return out;
}

const shape = (json: unknown): boolean => {
  const j = json as { criteria?: unknown; questions?: unknown } | null;
  return !!j && typeof j === 'object' && (j.criteria === undefined || Array.isArray(j.criteria)) && (j.questions === undefined || Array.isArray(j.questions));
};

export async function interpretAudience(businessId: string, campaignId: string, sentenceIn: unknown, exchangeIn: unknown, languageIn: unknown): Promise<InterpretResult> {
  const sentence = typeof sentenceIn === 'string' ? sentenceIn.trim().slice(0, MAX_SENTENCE) : '';
  if (!sentence) throw new InterpretError(msg('errors:llm.sentenceRequired'));
  const language = typeof languageIn === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(languageIn) ? languageIn : 'en';
  const exchange: ExchangeTurn[] = (Array.isArray(exchangeIn) ? exchangeIn : []).slice(-MAX_ROUNDS).map((t: unknown) => {
    const r = (t ?? {}) as Record<string, unknown>;
    return {
      question: String(r.question ?? '').slice(0, MAX_TEXT),
      choices: (Array.isArray(r.choices) ? r.choices : []).slice(0, 4).map((c) => String(c).slice(0, 100)),
      answer: typeof r.answer === 'string' && r.answer.trim() ? r.answer.trim().slice(0, MAX_TEXT) : null,
    };
  }).filter((t) => t.question);

  const { rows: biz } = await adminPool.query<{ currency: string | null; timezone: string | null }>('SELECT currency, timezone FROM sys_businesses WHERE id = $1', [businessId]);
  const currency = biz[0]?.currency || 'EUR';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: biz[0]?.timezone || 'UTC' }).format(new Date());

  const answered = exchange.filter((t) => t.answer);
  const answer = await askJson(businessId, {
    system: systemPrompt(currency, language === 'es' ? 'Spanish' : 'English', today),
    user: JSON.stringify({ description: sentence, exchange: answered.map((t) => ({ question: t.question, answer: t.answer })) }),
  }, shape);
  const json = answer.json as { criteria?: unknown[]; questions?: unknown[]; unsupported?: unknown[]; channel?: unknown; topic?: unknown };

  // The business's own names, matched here (the model never chooses ids).
  const cache = new Map<LookupKind, Array<{ id: string; name: string }>>();
  const questions: Array<{ question: string; choices: string[] }> = [];
  const candidates: Criterion[] = [];
  for (const raw of (json.criteria ?? []).slice(0, 20)) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const spec = CRITERIA.find((c) => c.kind === r.kind);
    if (!spec) { candidates.push({ kind: String(r.kind ?? '') }); continue; }
    const c: Criterion = { kind: spec.kind };
    let unresolved = false;
    for (const f of spec.fields) {
      if (f.type === 'ids') {
        const names = r[namesKey(f)];
        if (!Array.isArray(names) || !names.length) continue;
        const res = await resolveNames(businessId, f.lookup, names.map(String), language, cache);
        questions.push(...res.questions);
        if (res.questions.length) unresolved = true;
        if (res.ids.length) c[f.key] = Array.from(new Set(res.ids));
      } else if (f.type === 'money') {
        const v = Number(r[f.key]);
        if (r[f.key] !== undefined && r[f.key] !== null && Number.isFinite(v)) c[f.key] = Math.round(v * 100);
      } else if (r[f.key] !== undefined && r[f.key] !== null) {
        c[f.key] = r[f.key];
      }
    }
    // A criterion waiting for a name to be settled is left out until the answer comes.
    if (!unresolved) candidates.push(c);
  }
  const { criteria, problems } = validateCriteria(candidates, SUPPORTED_LANGUAGES);
  const ignored = Array.from(new Set(problems.map((p) => p.kind).filter(Boolean)));

  for (const q of (json.questions ?? []).slice(0, 3)) {
    const r = (q ?? {}) as Record<string, unknown>;
    const question = typeof r.question === 'string' ? r.question.trim().slice(0, MAX_TEXT) : '';
    if (!question) continue;
    questions.push({ question, choices: (Array.isArray(r.choices) ? r.choices : []).filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 4).map((x) => x.trim().slice(0, 100)) });
  }
  const unsupported = (Array.isArray(json.unsupported) ? json.unsupported : []).filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 3).map((x) => x.trim().slice(0, 200));
  const channel = typeof json.channel === 'string' && (CAMPAIGN_CHANNELS as readonly string[]).includes(json.channel) ? json.channel as CampaignChannel : null;
  const topic = typeof json.topic === 'string' && json.topic.trim() ? json.topic.trim().slice(0, 200) : null;

  // The exchange is kept with the campaign: the answered turns and the questions now waiting (design 2.1b).
  const kept: ExchangeTurn[] = [...answered, ...questions.slice(0, 5).map((q) => ({ question: q.question, choices: q.choices, answer: null }))];
  // A topic the sentence gives starts the "What is this campaign about?" line of Draft it for me (design 4.4).
  await adminPool.query(`UPDATE cmp_campaigns SET audience_prompt = $3, audience_exchange = $4::jsonb, about = COALESCE(NULLIF(about, ''), $5), updated_at = NOW()
                          WHERE id = $1 AND business_id = $2`,
    [campaignId, businessId, sentence, JSON.stringify(kept), topic]);

  return { criteria, questions: questions.slice(0, 5), ignored, unsupported, channel, topic, provider: answer.provider };
}

export class InterpretError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); this.name = 'InterpretError'; }
}
