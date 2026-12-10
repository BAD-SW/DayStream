import { languageLocale } from '@daystream/shared';
import type { CampaignChannel, Criterion } from '@daystream/shared';
import type { PoolClient } from 'pg';
import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';
import { recipients } from './campaign-audience.service';
import type { AudienceQuery } from './campaign-audience.service';
import { campaignMailer, campaignTexter, campaignWhatsApper, E164 } from './messaging-connections.service';
import { checkPendingApprovals } from './campaign-whatsapp-templates.service';
import { canContact } from './contactability.service';
import { isModuleInUse, moduleChecksOn } from './modules.service';
import { sendingEnabled, nextOccurrence, readiness } from './campaign-schedule.service';
import { getCampaign, CampaignError } from './campaigns.service';
import { msg } from '../i18n';
import type { EveryUnit } from './campaign-schedule.service';
import { businessTokens, cleanBody, cleanText, fillHtml, fillText, renderSms, resolveBranding } from './campaign-render.service';
import type { Branding, Tokens } from './campaign-render.service';
import { sendCampaignEmail, sendCampaignSms, sendCampaignWhatsApp } from './campaign-send.service';
import { storage } from './storage.service';

/**
 * The campaign runs job (Phase 43, design 3; every minute): starts each campaign that is due, prepares a delivery
 * for everyone the stored query reaches, then sends them within each business's pace (100 a minute), checking
 * agreement again for each customer at the moment of sending (requirement 7.1). A run that starts late runs once;
 * a run still sending delays the next.
 */

export const PACE_PER_MINUTE = 100;
/** SMS: one a second per business, a US long code's usual rate (design 5.2a). */
export const SMS_PACE_PER_MINUTE = 60;
/** WhatsApp: the same as SMS (Twilio queues beyond what a sender may send). */
export const WHATSAPP_PACE_PER_MINUTE = 60;
const TIME_BUDGET_MS = 40_000;
/** Channels that can be sent: post is made into print-ready letters (part 7c). */
const SENDABLE: readonly CampaignChannel[] = ['email', 'sms', 'whatsapp', 'post'];

/** Campaigns in use for the business (module checks are off in tests, as for requests). */
const campaignsOn = async (businessId: string) => !moduleChecksOn() || isModuleInUse(businessId, 'module.campaigns');

interface DueCampaign {
  id: string; tenant_id: string; business_id: string; status: string; schedule_kind: 'fixed' | 'recurring';
  audience_query: AudienceQuery | null; channels: CampaignChannel[]; default_channel: CampaignChannel;
  starts_at: Date | null; every_value: number | null; every_unit: EveryUnit | null; ends_at: Date | null; resend_to_previous: boolean;
  timezone: string | null;
  purpose: 'marketing' | 'service';
}

export interface RunsSummary { started: number; paused: number; held: number; skippedRuns: number; sent: number; failed: number; skipped: number; finished: number }

/**
 * A run: everyone the stored query reaches now (less those who already received it, for a recurring campaign that
 * does not send again), one delivery each; channels not connected yet are recorded as not sent.
 */
async function prepareRun(client: PoolClient, c: DueCampaign, recurring: boolean): Promise<{ runId: string | null; matched: number }> {
  let people = await recipients(c.audience_query!, { channels: c.channels, defaultChannel: c.default_channel, campaignId: c.id, purpose: c.purpose });
  if (recurring && !c.resend_to_previous) {
    const { rows: before } = await client.query<{ customer_id: string }>(
      `SELECT DISTINCT customer_id FROM cmp_deliveries WHERE campaign_id = $1 AND is_test = false AND status IN ('sent', 'delivered', 'produced') AND customer_id IS NOT NULL`, [c.id]);
    const done = new Set(before.map((r) => r.customer_id));
    people = people.filter((p) => !done.has(p.id));
  }
  // Nobody to send to: not recorded as a run (owner, 8 Dec 2026); the campaign keeps when it last checked.
  if (!people.length) {
    await client.query(`UPDATE cmp_campaigns SET last_checked_at = NOW() WHERE id = $1`, [c.id]);
    return { runId: null, matched: 0 };
  }
  const { rows: run } = await client.query<{ id: string }>(
    `INSERT INTO cmp_runs (tenant_id, business_id, campaign_id, matched) VALUES ($1, $2, $3, $4) RETURNING id`, [c.tenant_id, c.business_id, c.id, people.length]);
  const connected = new Set<CampaignChannel>();
  if (await campaignMailer(c.business_id)) connected.add('email');
  if (await campaignTexter(c.business_id)) connected.add('sms');
  if (await campaignWhatsApper(c.business_id)) connected.add('whatsapp');
  // Letters need no provider: DayStream makes them (part 7c).
  connected.add('post');
  if (people.length) {
    await client.query(
      `INSERT INTO cmp_deliveries (tenant_id, business_id, run_id, campaign_id, customer_id, channel, status, error)
       SELECT $1, $2, $3, $4, p.id, p.channel,
              CASE WHEN p.channel = ANY($7::text[]) THEN 'pending' ELSE 'skipped' END,
              CASE WHEN p.channel = ANY($7::text[]) THEN NULL ELSE 'channel_not_connected' END
         FROM unnest($5::uuid[], $6::text[]) AS p(id, channel)`,
      [c.tenant_id, c.business_id, run[0].id, c.id, people.map((p) => p.id), people.map((p) => p.channel), SENDABLE.filter((ch) => connected.has(ch))]);
  }
  return { runId: run[0].id, matched: people.length };
}

/** The campaign's channels the business cannot send yet: no email, SMS or WhatsApp connection (post needs none). */
export async function unconnectedChannels(businessId: string, channels: CampaignChannel[]): Promise<CampaignChannel[]> {
  const out: CampaignChannel[] = [];
  for (const c of channels) {
    if (c === 'email' && !(await campaignMailer(businessId))) out.push(c);
    if (c === 'sms' && !(await campaignTexter(businessId))) out.push(c);
    if (c === 'whatsapp' && !(await campaignWhatsApper(businessId))) out.push(c);
  }
  return out;
}

// ── 1. Start the campaigns that are due ──────────────────────────────────────────────────────────────────

async function startDue(now: Date, summary: RunsSummary): Promise<void> {
  const { rows: due } = await adminPool.query<{ id: string }>(
    `SELECT id FROM cmp_campaigns WHERE status IN ('scheduled', 'active') AND next_run_at IS NOT NULL AND next_run_at <= $1 ORDER BY next_run_at LIMIT 50`, [now]);
  for (const { id } of due) {
    const client = await adminPool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<DueCampaign>(
        `SELECT m.id, m.tenant_id, m.business_id, m.status, m.schedule_kind, m.audience_query, m.channels, m.default_channel,
                m.starts_at, m.every_value, m.every_unit, m.ends_at, m.resend_to_previous, m.purpose, b.timezone
           FROM cmp_campaigns m JOIN sys_businesses b ON b.id = m.business_id
          WHERE m.id = $1 AND m.status IN ('scheduled', 'active') AND m.next_run_at <= $2
          FOR UPDATE OF m SKIP LOCKED`, [id, now]);
      const c = rows[0];
      if (!c) { await client.query('ROLLBACK'); continue; }
      const tz = c.timezone || 'UTC';
      const recurring = c.schedule_kind === 'recurring' && c.starts_at && c.every_value && c.every_unit;
      const nextTime = recurring ? nextOccurrence(new Date(c.starts_at!), c.every_value!, c.every_unit!, tz, now) : null;
      const next = nextTime && (!c.ends_at || nextTime <= new Date(c.ends_at)) ? nextTime : null;

      // Campaigns switched off for the business: paused or held, until the owner acts (design 3).
      if (!(await campaignsOn(c.business_id))) {
        await client.query(`UPDATE cmp_campaigns SET status = 'paused', paused_reason = 'module_off', updated_at = NOW() WHERE id = $1`, [c.id]);
        await client.query('COMMIT'); summary.paused += 1; continue;
      }
      // Sending switched off on Settings > Processes: recurring runs are skipped, a fixed one is held.
      if (!(await sendingEnabled(c.business_id))) {
        if (recurring) await client.query(`UPDATE cmp_campaigns SET next_run_at = $2, status = CASE WHEN $2::timestamptz IS NULL THEN 'completed' ELSE status END, updated_at = NOW() WHERE id = $1`, [c.id, next]);
        else await client.query(`UPDATE cmp_campaigns SET status = 'paused', paused_reason = 'sending_off', updated_at = NOW() WHERE id = $1`, [c.id]);
        await client.query('COMMIT'); summary.held += 1; continue;
      }
      // A run still sending delays the next (it is tried again next minute).
      const { rows: running } = await client.query(`SELECT 1 FROM cmp_runs WHERE campaign_id = $1 AND status = 'running' LIMIT 1`, [c.id]);
      if (running[0] || !c.audience_query) { await client.query('ROLLBACK'); summary.skippedRuns += 1; continue; }

      const prepared = await prepareRun(client, c, !!recurring);
      // With nobody to send to, a fixed campaign (or a recurring one past its end) is completed at once.
      const done = !prepared.runId && (!recurring || !next);
      await client.query(
        `UPDATE cmp_campaigns SET next_run_at = $2, status = CASE WHEN $3 THEN 'completed' ELSE status END, updated_at = NOW() WHERE id = $1`, [c.id, recurring ? next : null, done]);
      await client.query('COMMIT');
      summary.started += 1;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      logger.error('Campaign run could not start', { campaignId: id, error: (err as Error)?.message });
    } finally { client.release(); }
  }
}

// ── 2. Send, within each business's pace ─────────────────────────────────────────────────────────────────

interface Pending { id: string; run_id: string; campaign_id: string; business_id: string; customer_id: string; channel: CampaignChannel }
interface VersionRow {
  channel: string; language: string; subject: string | null; body: string; attachments: Array<{ path: string; filename: string; content_type: string }>;
  /** WhatsApp (part 7b): the approved template and the placeholders its numbered variables stand for. */
  approval_status: string | null; provider_template_id: string | null; provider_variables: string[] | null;
}
interface CampaignInfo {
  template_id: string | null; status: string; purpose: 'marketing' | 'service'; criteria: Criterion[]; branding: Branding; versions: VersionRow[];
  defaultLanguage: string; timezone: string; files: Map<string, Buffer | null>;
}

async function campaignInfo(campaignId: string, cache: Map<string, CampaignInfo>): Promise<CampaignInfo> {
  const hit = cache.get(campaignId);
  if (hit) return hit;
  const { rows } = await adminPool.query<{ business_id: string; template_id: string | null; status: string; purpose: 'marketing' | 'service'; audience_criteria: Criterion[] | null; default_language: string | null; timezone: string | null }>(
    `SELECT m.business_id, m.template_id, m.status, m.purpose, m.audience_criteria, b.default_language, b.timezone FROM cmp_campaigns m JOIN sys_businesses b ON b.id = m.business_id WHERE m.id = $1`, [campaignId]);
  const r = rows[0];
  const { rows: tpl } = await adminPool.query<{ logo_url: string | null; color_primary: string | null; color_secondary: string | null }>(
    `SELECT logo_url, color_primary, color_secondary FROM cmp_templates WHERE id = $1`, [r.template_id]);
  const { rows: versions } = r.template_id
    ? await adminPool.query<VersionRow>(`SELECT channel, language, subject, body, attachments, approval_status, provider_template_id, provider_variables FROM cmp_template_versions WHERE template_id = $1`, [r.template_id])
    : { rows: [] as VersionRow[] };
  const info: CampaignInfo = {
    template_id: r.template_id, status: r.status, purpose: r.purpose, criteria: r.audience_criteria ?? [], versions,
    branding: await resolveBranding(r.business_id, tpl[0] ?? null), defaultLanguage: r.default_language || 'en', timezone: r.timezone || 'UTC', files: new Map(),
  };
  cache.set(campaignId, info);
  return info;
}

const idsOf = (criteria: Criterion[], kind: string, key: string): string[] | null => {
  const c = criteria.find((x) => x.kind === kind && Array.isArray(x[key]));
  return c ? (c[key] as string[]) : null;
};

/**
 * The customer's own placeholders and the audience's (design 4.2; owner 8 Dec 2026): the thing the criteria name
 * when they name one, else the soonest to end or the next coming; for packages, the one with fewest sessions left.
 */
async function customerTokens(businessId: string, customerId: string, info: CampaignInfo, language: string): Promise<Tokens> {
  const { rows } = await adminPool.query<Record<string, string | null>>(
    `SELECT first_name, last_name, email, COALESCE(phone_e164, phone) AS phone, address_line, city, postal_code FROM cus_customers WHERE id = $1`, [customerId]);
  const c = rows[0] ?? {};
  const locale = languageLocale(language);
  const day = (d: Date | string | null) => (d ? new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: info.timezone }).format(new Date(d)) : '');
  const dayTime = (d: Date | string | null) => (d ? new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short', timeZone: info.timezone }).format(new Date(d)) : '');
  const plans = idsOf(info.criteria, 'membership', 'plan_ids') ?? idsOf(info.criteria, 'membership_ends', 'plan_ids') ?? idsOf(info.criteria, 'membership_card', 'plan_ids');
  const packages = idsOf(info.criteria, 'sessions_left', 'package_ids') ?? idsOf(info.criteria, 'package', 'package_ids') ?? idsOf(info.criteria, 'package_expires', 'package_ids');
  const events = idsOf(info.criteria, 'event', 'event_ids');
  const [visit, next, member, pack, event] = await Promise.all([
    adminPool.query<{ at: Date | null }>(`SELECT max(start_time) AS at FROM apt_bookings WHERE customer_id = $1 AND business_id = $2 AND status IN ('completed', 'checked_in') AND start_time <= NOW()`, [customerId, businessId]),
    adminPool.query<{ at: Date | null }>(`SELECT min(start_time) AS at FROM apt_bookings WHERE customer_id = $1 AND business_id = $2 AND status IN ('pending', 'confirmed') AND start_time > NOW()`, [customerId, businessId]),
    adminPool.query<{ name: string; ends: Date | null }>(
      `SELECT p.name, e.current_period_end AS ends FROM mbr_enrollments e JOIN mbr_plans p ON p.id = e.plan_id
        WHERE e.customer_id = $1 AND e.business_id = $2 AND e.status = 'active' AND ($3::uuid[] IS NULL OR e.plan_id = ANY($3::uuid[]))
        ORDER BY e.current_period_end NULLS LAST LIMIT 1`, [customerId, businessId, plans]),
    adminPool.query<{ name: string; left: number }>(
      `SELECT k.name, (COALESCE((SELECT SUM(pi.quantity) FROM pkg_package_items pi WHERE pi.package_id = pp.package_id AND pi.redemption_type IS DISTINCT FROM 'minutes'), 0)
              - COALESCE((SELECT SUM(r.quantity_redeemed) FROM pkg_redemptions r JOIN pkg_package_items pi2 ON pi2.id = r.package_item_id
                          WHERE r.purchase_id = pp.id AND pi2.redemption_type IS DISTINCT FROM 'minutes'), 0))::int AS left
         FROM pkg_purchases pp JOIN pkg_packages k ON k.id = pp.package_id
        WHERE pp.customer_id = $1 AND pp.business_id = $2 AND pp.status = 'active' AND (pp.expires_at IS NULL OR pp.expires_at > NOW())
          AND ($3::uuid[] IS NULL OR pp.package_id = ANY($3::uuid[]))
        ORDER BY 2 ASC LIMIT 1`, [customerId, businessId, packages]),
    adminPool.query<{ title: string; start_time: Date }>(
      `SELECT ev.title, ev.start_time FROM evt_registrations r JOIN evt_events ev ON ev.id = r.event_id
        WHERE r.customer_id = $1 AND ev.business_id = $2 AND ev.deleted_at IS NULL AND r.status IN ('pending', 'confirmed')
          AND ($3::uuid[] IS NULL OR ev.id = ANY($3::uuid[]))
        ORDER BY (ev.start_time < NOW()), CASE WHEN ev.start_time >= NOW() THEN ev.start_time END ASC, ev.start_time DESC LIMIT 1`, [customerId, businessId, events]),
  ]);
  const address = [c.address_line, [c.postal_code, c.city].filter(Boolean).join(' ')].filter((x) => x && String(x).trim()).join('\n');
  return {
    customer_first_name: c.first_name ?? '', customer_last_name: c.last_name ?? '',
    customer_name: [c.first_name, c.last_name].filter(Boolean).join(' '), customer_email: c.email ?? '', customer_phone: c.phone ?? '', customer_address: address,
    last_visit_date: day(visit.rows[0]?.at ?? null), next_appointment: dayTime(next.rows[0]?.at ?? null),
    membership_name: member.rows[0]?.name ?? '', membership_ends: day(member.rows[0]?.ends ?? null),
    package_name: pack.rows[0]?.name ?? '', sessions_left: pack.rows[0] ? String(pack.rows[0].left) : '',
    event_name: event.rows[0]?.title ?? '', event_date: dayTime(event.rows[0]?.start_time ?? null),
  };
}

async function skip(id: string, reason: string): Promise<void> {
  await adminPool.query(`UPDATE cmp_deliveries SET status = 'skipped', error = $2 WHERE id = $1 AND status = 'pending'`, [id, reason]);
}

async function sendOne(d: Pending, info: CampaignInfo, bizTokens: Tokens, summary: RunsSummary): Promise<void> {
  // Email, SMS and WhatsApp are sent (SENDABLE); the rest are recorded as not sent.
  if (!SENDABLE.includes(d.channel)) { await skip(d.id, 'channel_not_connected'); summary.skipped += 1; return; }
  if (d.channel === 'post') { await makeLetter(d, info, bizTokens, summary); return; }
  // Agreement and address checked again at the moment of sending (requirement 7.1).
  // Marketing needs marketing consent; Non-marketing goes unless service messages are off (design 5.1a).
  const decision = await canContact(d.customer_id, d.business_id, d.channel, info.purpose);
  if (!decision.allowed || !decision.address) { await skip(d.id, decision.reason ?? 'no_contact_point'); summary.skipped += 1; return; }
  const { rows: lang } = await adminPool.query<{ preferred_language: string | null }>(`SELECT preferred_language FROM cus_customers WHERE id = $1`, [d.customer_id]);
  const wanted = lang[0]?.preferred_language || info.defaultLanguage;
  if (d.channel === 'whatsapp') { await sendWhatsAppOne(d, info, bizTokens, decision.address, wanted, summary); return; }
  // The customer's language, or the business's main one when the template has no version in theirs.
  const version = info.versions.find((v) => v.channel === d.channel && v.language === wanted) ?? info.versions.find((v) => v.channel === d.channel && v.language === info.defaultLanguage);
  if (!version || !version.body.trim()) { await skip(d.id, 'no_version'); summary.skipped += 1; return; }
  const tokens = { ...(await customerTokens(d.business_id, d.customer_id, info, version.language)), ...bizTokens };
  if (d.channel === 'sms') {
    // Twilio takes numbers in E.164 only (+ and the country code); others are not sent.
    if (!E164.test(decision.address)) { await skip(d.id, 'invalid_phone'); summary.skipped += 1; return; }
    const sms = await sendCampaignSms({
      businessId: d.business_id, to: decision.address, deliveryId: d.id, customerId: d.customer_id, language: version.language,
      campaignId: d.campaign_id, runId: d.run_id, body: renderSms(version.body, tokens, version.language).text,
    });
    if (sms.status === 'sent') summary.sent += 1; else summary.failed += 1;
    return;
  }
  const attachments: Array<{ filename: string; content: Buffer; contentType?: string }> = [];
  for (const a of version.attachments ?? []) {
    if (!info.files.has(a.path)) info.files.set(a.path, await storage.read(a.path));
    const content = info.files.get(a.path);
    if (content) attachments.push({ filename: a.filename, content, contentType: a.content_type || undefined });
  }
  const out = await sendCampaignEmail({
    businessId: d.business_id, to: decision.address, deliveryId: d.id, customerId: d.customer_id, language: version.language,
    campaignId: d.campaign_id, runId: d.run_id, branding: info.branding, purpose: info.purpose,
    subject: fillText(cleanText(version.subject ?? ''), tokens).replace(/\s*\n\s*/g, ' ').trim(),
    bodyHtml: fillHtml(cleanBody(version.body), tokens), attachments,
  });
  if (out.status === 'sent') summary.sent += 1; else summary.failed += 1;
}

/**
 * A WhatsApp message (part 7b; design 5.2b): only from an approved template, in the customer's language when that
 * version is approved, else the main language's. The numbered variables get the customer's values.
 */
async function sendWhatsAppOne(d: Pending, info: CampaignInfo, bizTokens: Tokens, address: string, wanted: string, summary: RunsSummary): Promise<void> {
  if (!E164.test(address)) { await skip(d.id, 'invalid_phone'); summary.skipped += 1; return; }
  const approved = (lang: string) => info.versions.find((v) => v.channel === 'whatsapp' && v.language === lang && v.approval_status === 'approved' && v.provider_template_id);
  const version = approved(wanted) ?? approved(info.defaultLanguage);
  if (!version) { await skip(d.id, 'not_approved'); summary.skipped += 1; return; }
  const tokens = { ...(await customerTokens(d.business_id, d.customer_id, info, version.language)), ...bizTokens };
  const variables: Record<string, string> = {};
  // WhatsApp refuses an empty variable, and a fixed template cannot drop the line: a missing value is a dash.
  (version.provider_variables ?? []).forEach((key, i) => { variables[String(i + 1)] = String(tokens[key] ?? '').trim() || '-'; });
  const out = await sendCampaignWhatsApp({
    businessId: d.business_id, to: address, deliveryId: d.id, customerId: d.customer_id, language: version.language,
    campaignId: d.campaign_id, runId: d.run_id, contentSid: version.provider_template_id!, variables, text: fillText(cleanText(version.body), tokens).trim(),
  });
  if (out.status === 'sent') summary.sent += 1; else summary.failed += 1;
}

/**
 * A letter (part 7c; design 5.3): no prior agreement needed, unless the customer switched letters off for that kind
 * of message; filled for the customer now and kept with the delivery, so the PDF shows what was made at the run.
 */
async function makeLetter(d: Pending, info: CampaignInfo, bizTokens: Tokens, summary: RunsSummary): Promise<void> {
  const { rows } = await adminPool.query<{ status: string; address_line: string | null; postal_code: string | null; city: string | null; preferred_language: string | null; off: boolean }>(
    `SELECT c.status, c.address_line, c.postal_code, c.city, c.preferred_language,
            EXISTS (SELECT 1 FROM mkt_communication_preferences mp WHERE mp.customer_id = c.id AND mp.channel = 'post' AND mp.category = $2 AND mp.opted_in = false) AS off
       FROM cus_customers c WHERE c.id = $1`, [d.customer_id, info.purpose]);
  const c = rows[0];
  if (!c || c.status !== 'active') { await skip(d.id, c?.status === 'merged' || c?.status === 'anonymized' || c?.status === 'archived' ? c.status : 'not_found'); summary.skipped += 1; return; }
  if (!c.address_line?.trim() || (!c.postal_code?.trim() && !c.city?.trim())) { await skip(d.id, 'no_address'); summary.skipped += 1; return; }
  if (c.off) { await skip(d.id, info.purpose === 'service' ? 'service_off' : 'no_consent'); summary.skipped += 1; return; }
  const wanted = c.preferred_language || info.defaultLanguage;
  const version = info.versions.find((v) => v.channel === 'post' && v.language === wanted) ?? info.versions.find((v) => v.channel === 'post' && v.language === info.defaultLanguage);
  if (!version || !version.body.trim()) { await skip(d.id, 'no_version'); summary.skipped += 1; return; }
  const tokens = { ...(await customerTokens(d.business_id, d.customer_id, info, version.language)), ...bizTokens };
  await adminPool.query(
    `UPDATE cmp_deliveries SET status = 'produced', sent_at = NOW(), language = $2, address = $3, letter_html = $4 WHERE id = $1 AND status = 'pending'`,
    [d.id, version.language, tokens.customer_address, fillHtml(cleanBody(version.body), tokens)]);
  summary.sent += 1;
}

async function sendPending(started: number, summary: RunsSummary, onlyRun: string | null = null): Promise<void> {
  // Each business's share this minute; campaigns paused or switched off keep their deliveries waiting.
  const { rows } = await adminPool.query<Pending>(
    `SELECT id, run_id, campaign_id, business_id, customer_id, channel FROM (
       SELECT d.id, d.run_id, d.campaign_id, d.business_id, d.customer_id, d.channel,
              row_number() OVER (PARTITION BY d.business_id, d.channel ORDER BY d.created_at, d.id) AS n, d.channel AS ch
         FROM cmp_deliveries d JOIN cmp_runs r ON r.id = d.run_id AND r.status = 'running'
         JOIN cmp_campaigns m ON m.id = d.campaign_id AND m.status NOT IN ('paused', 'archived')
        WHERE d.status = 'pending' AND d.is_test = false AND ($2::uuid IS NULL OR d.run_id = $2::uuid)
     ) x WHERE n <= CASE ch WHEN 'sms' THEN $3::int WHEN 'whatsapp' THEN $4::int ELSE $1::int END ORDER BY n, business_id`, [PACE_PER_MINUTE, onlyRun, SMS_PACE_PER_MINUTE, WHATSAPP_PACE_PER_MINUTE]);
  const infos = new Map<string, CampaignInfo>();
  const bizTokens = new Map<string, Tokens>();
  const allowed = new Map<string, boolean>();
  for (const d of rows) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    try {
      if (!allowed.has(d.business_id)) allowed.set(d.business_id, (await campaignsOn(d.business_id)) && (await sendingEnabled(d.business_id)));
      if (!allowed.get(d.business_id)) continue;
      if (!bizTokens.has(d.business_id)) bizTokens.set(d.business_id, await businessTokens(d.business_id));
      await sendOne(d, await campaignInfo(d.campaign_id, infos), bizTokens.get(d.business_id)!, summary);
    } catch (err) {
      // A delivery that cannot be sent at all (no connection any more, a broken template) is recorded, not retried for ever.
      const reason = (err as Error)?.message || String(err);
      await adminPool.query(`UPDATE cmp_deliveries SET status = 'failed', error = $2 WHERE id = $1 AND status = 'pending'`, [d.id, reason.slice(0, 1000)]);
      summary.failed += 1;
    }
  }
}

// ── 3. Finish runs with nothing left to send ─────────────────────────────────────────────────────────────

async function finishRuns(summary: RunsSummary): Promise<void> {
  const { rows } = await adminPool.query<{ id: string; campaign_id: string }>(
    `UPDATE cmp_runs r SET status = 'finished', finished_at = NOW(),
            sent = c.sent, failed = c.failed, bounced = c.bounced, skipped = c.skipped
       FROM (SELECT run_id, count(*) FILTER (WHERE status IN ('sent', 'delivered', 'produced')) AS sent, count(*) FILTER (WHERE status = 'failed') AS failed,
                    count(*) FILTER (WHERE status = 'bounced') AS bounced, count(*) FILTER (WHERE status = 'skipped') AS skipped,
                    count(*) FILTER (WHERE status = 'pending') AS pending
               FROM cmp_deliveries WHERE run_id IS NOT NULL GROUP BY run_id) c
      WHERE c.run_id = r.id AND r.status = 'running' AND c.pending = 0
      RETURNING r.id, r.campaign_id`);
  // A run that reached nobody has no deliveries: it is finished at once.
  const { rows: empty } = await adminPool.query<{ id: string; campaign_id: string }>(
    `UPDATE cmp_runs r SET status = 'finished', finished_at = NOW()
      WHERE r.status = 'running' AND NOT EXISTS (SELECT 1 FROM cmp_deliveries d WHERE d.run_id = r.id) RETURNING r.id, r.campaign_id`);
  for (const r of [...rows, ...empty]) {
    summary.finished += 1;
    // A fixed campaign, or a recurring one past its end, is completed once its run is.
    await adminPool.query(
      `UPDATE cmp_campaigns SET status = 'completed', updated_at = NOW()
        WHERE id = $1 AND next_run_at IS NULL AND status IN ('scheduled', 'active')`, [r.campaign_id]);
  }
}

/** The job: start what is due, send within the pace, finish what is done. */
export async function runCampaigns(now: Date = new Date()): Promise<RunsSummary> {
  const started = Date.now();
  const summary: RunsSummary = { started: 0, paused: 0, held: 0, skippedRuns: 0, sent: 0, failed: 0, skipped: 0, finished: 0 };
  // WhatsApp versions waiting for Meta's decision, each checked at most every 15 minutes (part 7b).
  await checkPendingApprovals().catch((err: Error) => logger.warn('WhatsApp approval checks failed', { error: err?.message })); // i18n-ignore
  await startDue(now, summary);
  await sendPending(started, summary);
  await finishRuns(summary);
  return summary;
}

/** A page of a campaign's runs, newest first, with how many there are (the results screen comes with part 6). */
export async function listRuns(businessId: string, campaignId: string, offset = 0, limit = 20): Promise<{ rows: Array<Record<string, unknown>>; total: number }> {
  const size = Math.min(50, Math.max(1, Math.trunc(limit) || 20));
  const from = Math.max(0, Math.trunc(offset) || 0);
  const { rows: total } = await adminPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM cmp_runs WHERE campaign_id = $1 AND business_id = $2`, [campaignId, businessId]);
  const { rows } = await adminPool.query(
    `SELECT r.id, r.started_at, r.finished_at, r.status, r.matched,
            count(d.*) FILTER (WHERE d.status IN ('sent', 'delivered', 'produced'))::int AS sent,
            count(d.*) FILTER (WHERE d.status = 'produced')::int AS letters, r.posted_at,
            count(d.*) FILTER (WHERE d.status = 'failed')::int AS failed, count(d.*) FILTER (WHERE d.status = 'bounced')::int AS bounced,
            count(d.*) FILTER (WHERE d.status = 'skipped')::int AS skipped, count(d.*) FILTER (WHERE d.status = 'pending')::int AS pending
       FROM cmp_runs r LEFT JOIN cmp_deliveries d ON d.run_id = r.id
      WHERE r.campaign_id = $1 AND r.business_id = $2 GROUP BY r.id ORDER BY r.started_at DESC LIMIT $3 OFFSET $4`, [campaignId, businessId, size, from]);
  return { rows, total: total[0].n };
}

/**
 * Run now (owner, 8 Dec 2026: to try a campaign): a run started at once, outside its schedule, which stays as it was.
 * The first deliveries (within the pace) are sent straight away; the rest go with the job next minute. The same
 * rules apply as for a run at its time.
 */
export async function runNow(businessId: string, campaignId: string): Promise<{ runId: string | null; matched: number; sent: number; failed: number; skipped: number; pending: number }> {
  if (!(await campaignsOn(businessId))) throw new CampaignError(msg('errors:campaigns.runNowModuleOff'), 409, 'MODULE_OFF');
  if (!(await sendingEnabled(businessId))) throw new CampaignError(msg('errors:campaigns.runNowSendingOff'), 409, 'SENDING_OFF');
  const campaign = await getCampaign(businessId, campaignId);
  if (campaign.status === 'archived' || campaign.status === 'paused') throw new CampaignError(msg('errors:campaigns.runNowNotAllowed'), 409, 'NOT_RUNNABLE');
  const missing = await readiness(businessId, campaign);
  if (missing.length) throw new CampaignError(msg('errors:campaigns.notReady'), 409, 'NOT_READY', missing);
  const client = await adminPool.connect();
  let prepared: { runId: string | null; matched: number };
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<DueCampaign>(
      `SELECT m.id, m.tenant_id, m.business_id, m.status, m.schedule_kind, m.audience_query, m.channels, m.default_channel,
              m.starts_at, m.every_value, m.every_unit, m.ends_at, m.resend_to_previous, m.purpose, b.timezone
         FROM cmp_campaigns m JOIN sys_businesses b ON b.id = m.business_id WHERE m.id = $1 AND m.business_id = $2 FOR UPDATE OF m`, [campaignId, businessId]);
    const c = rows[0];
    const { rows: running } = await client.query(`SELECT 1 FROM cmp_runs WHERE campaign_id = $1 AND status = 'running' LIMIT 1`, [campaignId]);
    if (running[0]) throw new CampaignError(msg('errors:campaigns.runNowRunning'), 409, 'RUN_UNDER_WAY');
    prepared = await prepareRun(client, c, c.schedule_kind === 'recurring');
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK').catch(() => undefined); throw err; } finally { client.release(); }
  if (!prepared.runId) return { runId: null, matched: 0, sent: 0, failed: 0, skipped: 0, pending: 0 };
  const summary: RunsSummary = { started: 1, paused: 0, held: 0, skippedRuns: 0, sent: 0, failed: 0, skipped: 0, finished: 0 };
  await sendPending(Date.now() + TIME_BUDGET_MS - 25_000, summary, prepared.runId);
  await finishRuns(summary);
  const counts = await adminPool.query<{ sent: number; failed: number; skipped: number; pending: number }>(
    `SELECT count(*) FILTER (WHERE status IN ('sent', 'delivered', 'produced'))::int AS sent, count(*) FILTER (WHERE status IN ('failed', 'bounced'))::int AS failed,
            count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE status = 'pending')::int AS pending
       FROM cmp_deliveries WHERE run_id = $1`, [prepared.runId]);
  return { runId: prepared.runId, matched: prepared.matched, ...counts.rows[0] };
}

// ── Results (Phase 43 part 6) ────────────────────────────────────────────────────────────────────────────

export type ResultKind = 'matched' | 'sent' | 'delivered' | 'failed' | 'not_sent' | 'unsubscribed' | 'replies';
const RESULT_FILTER: Record<ResultKind, string> = {
  matched: 'TRUE',
  // Letters made count as sent (part 7c).
  sent: `d.status IN ('sent', 'delivered', 'produced')`,
  failed: `d.status IN ('failed', 'bounced')`,
  not_sent: `d.status = 'skipped'`,
  unsubscribed: `d.unsubscribed_at IS NOT NULL`,
  // Delivered is known for SMS only (Twilio's status callbacks); plain SMTP cannot tell (part 6).
  delivered: `d.status = 'delivered'`,
  replies: `EXISTS (SELECT 1 FROM cmp_replies rp WHERE rp.delivery_id = d.id)`,
};

/** The campaign's totals across all its sends (tests not counted). */
export async function campaignResults(businessId: string, campaignId: string): Promise<Record<ResultKind | 'waiting' | 'sends', number> & { last_sent_at: string | null }> {
  const { rows } = await adminPool.query(
    `SELECT count(*)::int AS matched,
            count(*) FILTER (WHERE ${RESULT_FILTER.sent})::int AS sent, count(*) FILTER (WHERE ${RESULT_FILTER.failed})::int AS failed,
            count(*) FILTER (WHERE ${RESULT_FILTER.not_sent})::int AS not_sent, count(*) FILTER (WHERE ${RESULT_FILTER.unsubscribed})::int AS unsubscribed,
            count(*) FILTER (WHERE ${RESULT_FILTER.delivered})::int AS delivered, count(*) FILTER (WHERE ${RESULT_FILTER.replies})::int AS replies,
            count(*) FILTER (WHERE d.status = 'pending')::int AS waiting, count(DISTINCT d.run_id)::int AS sends, max(d.sent_at) AS last_sent_at
       FROM cmp_deliveries d WHERE d.campaign_id = $1 AND d.business_id = $2 AND d.is_test = false AND d.run_id IS NOT NULL`, [campaignId, businessId]);
  return rows[0];
}

export interface ResultPerson {
  delivery_id: string; customer_id: string | null; first_name: string | null; last_name: string | null; address: string | null;
  channel: string; status: string; error: string | null; run_started_at: string; sent_at: string | null; unsubscribed_at: string | null;
  delivered_at: string | null;
  /** The latest reply to this message (SMS), with when it came. */
  reply: string | null; replied_at: string | null;
}

/** Who is behind one of the totals, a page at a time, newest send first. */
export async function resultPeople(businessId: string, campaignId: string, kind: ResultKind, offset = 0, limit = 20): Promise<{ rows: ResultPerson[]; total: number }> {
  const filter = RESULT_FILTER[kind] ?? 'TRUE';
  const size = Math.min(50, Math.max(1, Math.trunc(limit) || 20));
  const from = Math.max(0, Math.trunc(offset) || 0);
  const where = `d.campaign_id = $1 AND d.business_id = $2 AND d.is_test = false AND d.run_id IS NOT NULL AND ${filter}`;
  const { rows: total } = await adminPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM cmp_deliveries d WHERE ${where}`, [campaignId, businessId]);
  const { rows } = await adminPool.query<ResultPerson>(
    `SELECT d.id AS delivery_id, d.customer_id, c.first_name, c.last_name, COALESCE(d.address, c.email) AS address, d.channel, d.status, d.error,
            r.started_at AS run_started_at, d.sent_at, d.unsubscribed_at, d.delivered_at, rp.body AS reply, rp.received_at AS replied_at
       FROM cmp_deliveries d JOIN cmp_runs r ON r.id = d.run_id LEFT JOIN cus_customers c ON c.id = d.customer_id
       LEFT JOIN LATERAL (SELECT body, received_at FROM cmp_replies WHERE delivery_id = d.id ORDER BY received_at DESC LIMIT 1) rp ON TRUE
      WHERE ${where} ORDER BY r.started_at DESC, lower(COALESCE(c.last_name, '')), lower(COALESCE(c.first_name, '')) LIMIT $3 OFFSET $4`,
    [campaignId, businessId, size, from]);
  return { rows, total: total[0].n };
}