import { CAMPAIGN_PLACEHOLDERS, CAMPAIGN_PLACEHOLDER_TOKENS, CAMPAIGN_RULES, businessLanguages, isCampaignChannel } from '@daystream/shared';
import type { CampaignChannel, Criterion } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { msg } from '../i18n';
import { askJson } from './llm.service';
import { cleanBody, cleanText } from './campaign-render.service';
import * as templates from './campaign-templates.service';
import { getCampaign, CampaignError, channelsOf, isPurpose } from './campaigns.service';
import type { Campaign } from './campaigns.service';

/**
 * Draft it for me (Phase 43, design 4.4): from "What is this campaign about?", the audience in words (the criteria,
 * never customer data), the channels and the business's languages, a subject and body for each channel and language,
 * within each channel's rules. The business can ask for changes in its own words. A draft is used only once saved
 * as the campaign template's versions.
 */

export interface Draft { channel: CampaignChannel; language: string; subject: string | null; body: string }

const MAX_ABOUT = 500;
const MAX_CHANGE = 300;
const LANGUAGE_NAMES: Record<string, string> = { en: 'English', es: 'Spanish (Spain)' };
const TOKEN = /\{\{\s*(\w+)\s*\}\}/g;

const CHANNEL_RULES: Record<CampaignChannel, string> = {
  email: 'email: a "subject" (under 70 characters) and "paragraphs": a list of 2 to 5 short paragraphs of plain text (no HTML, no markdown; a paragraph of lines starting with "- " becomes a list); 60 to 150 words in all; no unsubscribe line (added automatically).',
  sms: 'sms: a "body" of plain text, at most 300 characters, ideally under 160; no emoji; no "Reply STOP" line (added automatically). "subject" null.',
  whatsapp: 'whatsapp: a "body" of plain text under 600 characters; a short friendly message; *bold* allowed. "subject" null.',
  post: 'post: a printed letter; "paragraphs": a list of 3 to 6 paragraphs of plain text (no HTML), 80 to 200 words, starting with a greeting; no address (printed automatically). "subject" null.',
};

/** The audience in words for the model (the criteria as data, with what each means). */
function audienceText(criteria: Criterion[]): string {
  if (!criteria.length) return 'all customers who agreed to hear from the business';
  return criteria.map((c) => {
    const values = Object.entries(c).filter(([k, v]) => k !== 'kind' && !k.endsWith('_ids') && k !== 'ids' && v !== undefined).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v)}`);
    return `${c.kind}${values.length ? ` (${values.join(', ')})` : ''}`;
  }).join('; ');
}

/** Placeholders outside the catalog are removed (the editor would otherwise flag them). */
const knownTokens = (text: string) => text.replace(TOKEN, (m, key: string) => (CAMPAIGN_PLACEHOLDER_TOKENS.includes(key) ? m : ''));

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain paragraphs to the editor's HTML: lines starting with "- " become a list. The model never writes HTML. */
function paragraphsHtml(raw: unknown): string {
  const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : typeof raw === 'string' ? raw.split(/\n\s*\n/) : [];
  return list.slice(0, 12).map((par) => {
    const lines = par.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length && lines.every((l) => /^[-•*]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${escapeHtml(l.replace(/^[-•*]\s+/, ''))}</li>`).join('')}</ul>`;
    return lines.length ? `<p>${lines.map(escapeHtml).join('<br>')}</p>` : '';
  }).join('');
}

function cleanDraft(channel: CampaignChannel, raw: Record<string, unknown>): { subject: string | null; body: string } {
  const body = typeof raw.body === 'string' ? raw.body : '';
  if (channel === 'email' || channel === 'post') {
    const html = paragraphsHtml(raw.paragraphs ?? body);
    return { subject: channel === 'email' ? knownTokens(cleanText(String(raw.subject ?? ''))).replace(/\s*\n\s*/g, ' ').trim().slice(0, CAMPAIGN_RULES.email.subjectMax) : null, body: knownTokens(cleanBody(html)) };
  }
  const max = channel === 'whatsapp' ? CAMPAIGN_RULES.whatsapp.bodyMax : 700;
  return { subject: null, body: knownTokens(cleanText(body)).trim().slice(0, max) };
}

/** The editor's HTML back to plain paragraphs, for a change request. */
function htmlParagraphs(html: string): string[] {
  return html.split(/<\/(?:p|ul)>/i).map((part) => part.replace(/<li>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()).filter(Boolean);
}

export interface DraftInput {
  about?: unknown; change?: unknown; previous?: unknown; /** The language to draft (one of the business's); its default when not given. */ language?: unknown;
  /** The channels and type on screen (saved or not), so the draft matches How; the saved ones when not given. */
  channels?: unknown; purpose?: unknown;
}

export async function draftMessages(businessId: string, campaignId: string, input: DraftInput): Promise<{ drafts: Draft[]; provider: string }> {
  const campaign = await getCampaign(businessId, campaignId);
  const about = typeof input.about === 'string' ? input.about.trim().slice(0, MAX_ABOUT) : '';
  if (!about) throw new CampaignError(msg('errors:campaigns.aboutRequired'));
  const change = typeof input.change === 'string' ? input.change.trim().slice(0, MAX_CHANGE) : '';
  const previous: Draft[] = (Array.isArray(input.previous) ? input.previous : []).slice(0, 16).flatMap((d: unknown) => {
    const r = (d ?? {}) as Record<string, unknown>;
    return isCampaignChannel(r.channel) && typeof r.language === 'string' && typeof r.body === 'string'
      ? [{ channel: r.channel, language: r.language, subject: typeof r.subject === 'string' ? r.subject.slice(0, 300) : null, body: r.body.slice(0, 4000) }] : [];
  });

  const { rows: biz } = await adminPool.query<{ name: string; default_language: string | null; languages: string[] | null }>(
    'SELECT name, default_language, languages FROM sys_businesses WHERE id = $1', [businessId]);
  const offered = businessLanguages(biz[0]?.default_language, biz[0]?.languages);
  // One language a request: the one the business is looking at (a business may offer many).
  const languages = typeof input.language === 'string' && (offered as string[]).includes(input.language) ? [input.language] : [offered[0]];
  const { rows: services } = await adminPool.query<{ name: string }>(
    `SELECT name FROM svc_services WHERE business_id = $1 AND status = 'active' ORDER BY display_order NULLS LAST, name LIMIT 15`, [businessId]);
  // Remember the line for next time (design 4.4).
  await adminPool.query(`UPDATE cmp_campaigns SET about = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2`, [campaignId, businessId, about]);

  const purpose = isPurpose(input.purpose) ? input.purpose : campaign.purpose;
  const onScreen = Array.isArray(input.channels) ? input.channels.filter(isCampaignChannel) : [];
  const channels = onScreen.length ? channelsOf(onScreen, onScreen[0], purpose).channels : campaign.channels;
  const placeholders = CAMPAIGN_PLACEHOLDERS.map((p) => `{{${p.token}}}`).join(', ');
  const system = [
    purpose === 'service'
      // Non-marketing (design 5.1a): a service message, never a promotion.
      ? 'You write short service messages (not marketing) for a small business, to be sent to its customers: information they need, such as a card about to expire or changed opening hours. Never include offers, discounts, prices, sales wording or calls to buy. Reply with one JSON object only:'
      : 'You write short marketing messages for a small business, to be sent to its customers. Reply with one JSON object only:',
    '{"drafts": [{"channel": "...", "subject": "..." or null, "paragraphs": ["..."] (email and post), "body": "..." (sms and whatsapp)}]}',
    `Write one draft for each of these channels: ${channels.join(', ')}. Rules per channel:`,
    ...channels.map((c) => `- ${CHANNEL_RULES[c]}`),
    `You may use these placeholders, written exactly like this, and no others: ${placeholders}. Greet the customer with {{customer_first_name}}. Context placeholders (sessions_left, package_name, membership_name, membership_ends, last_visit_date, next_appointment, event_name, event_date) only when the audience is about them.`,
    'Never invent prices, dates, discounts or facts that are not in the brief. Sign off with {{business_name}}.',
    'Write naturally in the language asked, as a person from that business would.',
  ].join('\n');

  const drafts: Draft[] = [];
  let provider = '';
  for (const language of languages) {
    const before = previous.filter((d) => d.language === language);
    const user = JSON.stringify({
      language: LANGUAGE_NAMES[language] ?? language,
      business: biz[0]?.name ?? '',
      business_services: services.map((s) => s.name),
      brief: about,
      audience: audienceText(campaign.audience_criteria),
      ...(change && before.length ? { previous_drafts: before.map(({ channel, subject, body }) => ({ channel, subject, ...(channel === 'email' || channel === 'post' ? { paragraphs: htmlParagraphs(body) } : { body }) })), change_requested: change } : {}),
    });
    const answer = await askJson(businessId, { system, user, maxTokens: 2500, temperature: 0.4 }, (j) => Array.isArray((j as { drafts?: unknown })?.drafts));
    provider = answer.provider;
    const list = (answer.json as { drafts: unknown[] }).drafts;
    for (const channel of channels) {
      const raw = list.find((d) => (d as { channel?: unknown })?.channel === channel) as Record<string, unknown> | undefined;
      if (!raw) continue;
      const clean = cleanDraft(channel, raw);
      if (clean.body) drafts.push({ channel, language, ...clean });
    }
  }
  return { drafts, provider };
}

/**
 * Save drafts as the versions of the campaign's template (a new template named after the campaign when it has
 * none). Versions already written are replaced only when `replace` is set.
 */
export async function saveDrafts(businessId: string, campaignId: string, draftsIn: unknown, replace: boolean, actorId: string): Promise<{ campaign: Campaign; template_id: string; saved: number; kept: number }> {
  const campaign = await getCampaign(businessId, campaignId);
  const drafts: Draft[] = (Array.isArray(draftsIn) ? draftsIn : []).slice(0, 16).flatMap((d: unknown) => {
    const r = (d ?? {}) as Record<string, unknown>;
    return isCampaignChannel(r.channel) && typeof r.language === 'string' && typeof r.body === 'string'
      ? [{ channel: r.channel, language: r.language, subject: typeof r.subject === 'string' ? r.subject : null, body: r.body }] : [];
  });
  if (!drafts.length) throw new CampaignError(msg('errors:campaigns.noDrafts'));
  let templateId = campaign.template_id;
  if (templateId) {
    try { await templates.getTemplate(businessId, templateId); } catch { templateId = null; }
  }
  if (!templateId) {
    templateId = (await templates.createTemplate(businessId, { name: campaign.name }, actorId)).id;
    await adminPool.query(`UPDATE cmp_campaigns SET template_id = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2`, [campaignId, businessId, templateId]);
  }
  // A replaced version keeps its attachments (the draft only writes the words).
  const existing = new Map((await templates.getTemplate(businessId, templateId)).versions.map((v) => [`${v.channel}:${v.language}`, v]));
  let saved = 0; let kept = 0;
  for (const d of drafts) {
    if (existing.has(`${d.channel}:${d.language}`) && !replace) { kept += 1; continue; }
    const before = existing.get(`${d.channel}:${d.language}`);
    await templates.saveVersion(businessId, templateId, d.channel, d.language, { subject: d.subject, body: d.body, attachments: before?.attachments ?? [] }, actorId);
    saved += 1;
  }
  return { campaign: await getCampaign(businessId, campaignId), template_id: templateId, saved, kept };
}
