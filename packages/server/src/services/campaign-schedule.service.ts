import { adminPool } from '../db/pool';
import { msg } from '../i18n';
import { logAudit } from './audit.service';
import { zonedWallClockToUtc } from '../jobs/schedule-time';
import { getCampaign, CampaignError } from './campaigns.service';
import type { Campaign } from './campaigns.service';

/**
 * A campaign's When (Phase 43, design 3): fixed (a date and time, or now) or recurring (a start, every N minutes,
 * hours, days, weeks or months, an optional end), in the business's time zone. Days, weeks and months keep the
 * same wall-clock time (and day of the month, or its last day), whatever daylight saving does.
 */

export type EveryUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
export const EVERY_UNITS: readonly EveryUnit[] = ['minutes', 'hours', 'days', 'weeks', 'months'];
/** The shortest interval of a recurring campaign, in minutes. */
export const MIN_MINUTES = 15;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

interface Wall { y: number; mo: number; d: number; h: number; mi: number }

/** An instant's wall clock in a time zone. */
function wallOf(instant: Date, tz: string): Wall {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(instant).reduce<Record<string, string>>((a, x) => { if (x.type !== 'literal') a[x.type] = x.value; return a; }, {});
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour === '24' ? '0' : p.hour), mi: Number(p.minute) };
}
const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/** "2026-12-18T10:00" in the business's time zone, as an instant (null when not a valid date and time). */
export function parseLocal(value: unknown, tz: string): Date | null {
  const m = typeof value === 'string' ? LOCAL.exec(value.trim()) : null;
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 23 || mi > 59) return null;
  return zonedWallClockToUtc(y, mo, d, h, mi, tz);
}
/** An instant as "2026-12-18T10:00" in a time zone (for the screen's date and time fields). */
export function toLocal(instant: Date | string | null, tz: string): string | null {
  if (!instant) return null;
  const w = wallOf(new Date(instant), tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${w.y}-${two(w.mo)}-${two(w.d)}T${two(w.h)}:${two(w.mi)}`;
}

/** The k-th occurrence after the start (k = 0 is the start itself). */
function occurrence(start: Date, k: number, value: number, unit: EveryUnit, tz: string): Date {
  if (unit === 'minutes' || unit === 'hours') return new Date(start.getTime() + k * value * (unit === 'minutes' ? 60_000 : 3_600_000));
  const w = wallOf(start, tz);
  if (unit === 'months') {
    const total = (w.mo - 1) + k * value;
    const y = w.y + Math.floor(total / 12);
    const mo = (total % 12) + 1;
    return zonedWallClockToUtc(y, mo, Math.min(w.d, daysIn(y, mo)), w.h, w.mi, tz);
  }
  const days = k * value * (unit === 'weeks' ? 7 : 1);
  const day = new Date(Date.UTC(w.y, w.mo - 1, w.d + days));
  return zonedWallClockToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), w.h, w.mi, tz);
}

/** The first occurrence strictly after `after` (the start when it is still ahead). Missed times are not made up. */
export function nextOccurrence(start: Date, value: number, unit: EveryUnit, tz: string, after: Date): Date {
  if (start > after) return start;
  const approx: Record<EveryUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000, months: 2_629_746_000 };
  let k = Math.max(0, Math.floor((after.getTime() - start.getTime()) / (approx[unit] * value)) - 1);
  let at = occurrence(start, k, value, unit, tz);
  while (at <= after) { k += 1; at = occurrence(start, k, value, unit, tz); }
  return at;
}

export interface ScheduleInput {
  kind?: unknown; now?: unknown; send_at?: unknown;
  starts_at?: unknown; every_value?: unknown; every_unit?: unknown; ends_at?: unknown; resend_to_previous?: unknown;
}
/** not_approved: the WhatsApp version is written but not approved by Meta yet (part 7b). */
/** channel_not_allowed: a Marketing campaign may use only email and post (design 5.1a). */
export interface Readiness { reason: 'not_saved' | 'no_template' | 'missing_version' | 'not_approved' | 'channel_not_allowed'; channel?: string; language?: string }

async function businessOf(businessId: string): Promise<{ tenant_id: string; timezone: string; default_language: string }> {
  const { rows } = await adminPool.query<{ tenant_id: string; timezone: string | null; default_language: string | null }>(
    'SELECT tenant_id, timezone, default_language FROM sys_businesses WHERE id = $1', [businessId]);
  if (!rows[0]) throw new CampaignError(msg('errors:campaigns.businessNotFound'), 404, 'NOT_FOUND');
  return { tenant_id: rows[0].tenant_id, timezone: rows[0].timezone || 'UTC', default_language: rows[0].default_language || 'en' };
}

/** What a campaign still needs before it can be started (design decision, owner 8 Dec 2026). */
export async function readiness(businessId: string, campaign: Campaign): Promise<Readiness[]> {
  const biz = await businessOf(businessId);
  const out: Readiness[] = [];
  if (!campaign.has_query) out.push({ reason: 'not_saved' });
  if (campaign.purpose === 'marketing') for (const c of campaign.channels) if (c !== 'email' && c !== 'post') out.push({ reason: 'channel_not_allowed', channel: c });
  if (!campaign.template_id) { out.push({ reason: 'no_template' }); return out; }
  const { rows } = await adminPool.query<{ channel: string; approval_status: string | null }>(
    `SELECT v.channel, v.approval_status FROM cmp_template_versions v JOIN cmp_templates t ON t.id = v.template_id
      WHERE v.template_id = $1 AND v.business_id = $2 AND t.status = 'active' AND v.language = $3 AND COALESCE(trim(v.body), '') <> ''`,
    [campaign.template_id, businessId, biz.default_language]);
  const have = new Map(rows.map((r) => [r.channel, r.approval_status]));
  for (const c of campaign.channels) {
    if (!have.has(c)) out.push({ reason: 'missing_version', channel: c, language: biz.default_language });
    // WhatsApp is sent only from a template Meta has approved (design 5.2b).
    else if (c === 'whatsapp' && have.get(c) !== 'approved') out.push({ reason: 'not_approved', channel: c, language: biz.default_language });
  }
  return out;
}

/** Only an archived campaign cannot be scheduled: a completed one can be sent again at a new time (owner, 8 Dec 2026). */
const NOT_STARTABLE = new Set(['archived']);

/** Schedule a fixed campaign, or start a recurring one. */
export async function scheduleCampaign(businessId: string, id: string, input: ScheduleInput, actorId: string): Promise<Campaign> {
  const biz = await businessOf(businessId);
  const campaign = await getCampaign(businessId, id);
  if (NOT_STARTABLE.has(campaign.status)) throw new CampaignError(msg('errors:campaigns.notEditable'), 409, 'NOT_EDITABLE');
  const missing = await readiness(businessId, campaign);
  if (missing.length) throw new CampaignError(msg('errors:campaigns.notReady'), 409, 'NOT_READY', missing);
  const running = await hasRunningRun(id);
  const now = new Date();

  if (input.kind === 'fixed') {
    const sendNow = input.now === true;
    const at = sendNow ? now : parseLocal(input.send_at, biz.timezone);
    if (!at) throw new CampaignError(msg('errors:campaigns.sendAtInvalid'));
    if (!sendNow && at.getTime() < now.getTime() - 60_000) throw new CampaignError(msg('errors:campaigns.sendAtPast'));
    await adminPool.query(
      `UPDATE cmp_campaigns SET schedule_kind = 'fixed', send_at = $3, starts_at = NULL, every_value = NULL, every_unit = NULL, ends_at = NULL,
              resend_to_previous = false, status = 'scheduled', paused_reason = NULL, next_run_at = $4, updated_at = NOW()
        WHERE id = $1 AND business_id = $2`, [id, businessId, at, running ? null : at]);
  } else if (input.kind === 'recurring') {
    const start = parseLocal(input.starts_at, biz.timezone);
    if (!start) throw new CampaignError(msg('errors:campaigns.startInvalid'));
    const value = Number(input.every_value);
    if (!Number.isInteger(value) || value < 1 || value > 1000) throw new CampaignError(msg('errors:campaigns.everyInvalid'));
    const unit = EVERY_UNITS.find((u) => u === input.every_unit);
    if (!unit) throw new CampaignError(msg('errors:campaigns.everyInvalid'));
    // At most every 15 minutes (owner, 8 Dec 2026).
    if (unit === 'minutes' && value < MIN_MINUTES) throw new CampaignError(msg('errors:campaigns.everyMinimum', { minutes: MIN_MINUTES }));
    const end = input.ends_at === undefined || input.ends_at === null || input.ends_at === '' ? null : parseLocal(input.ends_at, biz.timezone);
    if (end === null && input.ends_at) throw new CampaignError(msg('errors:campaigns.endInvalid'));
    if (end && end <= start) throw new CampaignError(msg('errors:campaigns.endBeforeStart'));
    // A start just passed counts as now; an older one goes on from its next time.
    const next = start.getTime() >= now.getTime() - 60_000 ? (start < now ? now : start) : nextOccurrence(start, value, unit, biz.timezone, now);
    if (end && next > end) throw new CampaignError(msg('errors:campaigns.endBeforeNext'));
    await adminPool.query(
      `UPDATE cmp_campaigns SET schedule_kind = 'recurring', send_at = NULL, starts_at = $3, every_value = $4, every_unit = $5, ends_at = $6,
              resend_to_previous = $7, status = 'active', paused_reason = NULL, next_run_at = $8, updated_at = NOW()
        WHERE id = $1 AND business_id = $2`, [id, businessId, start, value, unit, end, input.resend_to_previous === true, next]);
  } else {
    throw new CampaignError(msg('errors:campaigns.kindInvalid'));
  }
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign.scheduled', resourceType: 'campaign', resourceId: id, details: { businessId, kind: input.kind } });
  return getCampaign(businessId, id);
}

export async function hasRunningRun(campaignId: string): Promise<boolean> {
  const { rows } = await adminPool.query(`SELECT 1 FROM cmp_runs WHERE campaign_id = $1 AND status = 'running' LIMIT 1`, [campaignId]);
  return !!rows[0];
}

/** Pause by the owner: nothing more goes out (a run under way stops sending) until resumed. */
export async function pauseCampaign(businessId: string, id: string, actorId: string): Promise<Campaign> {
  const biz = await businessOf(businessId);
  const campaign = await getCampaign(businessId, id);
  if (campaign.status !== 'scheduled' && campaign.status !== 'active') throw new CampaignError(msg('errors:campaigns.notRunning'), 409, 'NOT_RUNNING');
  await adminPool.query(`UPDATE cmp_campaigns SET status = 'paused', paused_reason = 'owner', updated_at = NOW() WHERE id = $1 AND business_id = $2`, [id, businessId]);
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign.paused', resourceType: 'campaign', resourceId: id, details: { businessId } });
  return getCampaign(businessId, id);
}

/**
 * Resume a paused or held campaign: a recurring one goes on from its next time; a fixed one is sent at its time, or
 * at once if that has passed (the owner chose to resume it). A run under way carries on.
 */
export async function resumeCampaign(businessId: string, id: string, actorId: string): Promise<Campaign> {
  const biz = await businessOf(businessId);
  const campaign = await getCampaign(businessId, id);
  if (campaign.status !== 'paused') throw new CampaignError(msg('errors:campaigns.notPaused'), 409, 'NOT_PAUSED');
  const missing = await readiness(businessId, campaign);
  if (missing.length) throw new CampaignError(msg('errors:campaigns.notReady'), 409, 'NOT_READY', missing);
  const { rows } = await adminPool.query<{ schedule_kind: string; send_at: Date | null; starts_at: Date | null; every_value: number | null; every_unit: EveryUnit | null; ends_at: Date | null }>(
    `SELECT schedule_kind, send_at, starts_at, every_value, every_unit, ends_at FROM cmp_campaigns WHERE id = $1`, [id]);
  const s = rows[0];
  const now = new Date();
  const running = await hasRunningRun(id);
  if (s.schedule_kind === 'recurring' && s.starts_at && s.every_value && s.every_unit) {
    const next = nextOccurrence(new Date(s.starts_at), s.every_value, s.every_unit, biz.timezone, now);
    const ended = s.ends_at && next > new Date(s.ends_at);
    await adminPool.query(`UPDATE cmp_campaigns SET status = $3, paused_reason = NULL, next_run_at = $4, updated_at = NOW() WHERE id = $1 AND business_id = $2`,
      [id, businessId, ended && !running ? 'completed' : 'active', ended ? null : next]);
  } else if (s.schedule_kind === 'fixed' && s.send_at) {
    const at = new Date(s.send_at) > now ? new Date(s.send_at) : now;
    await adminPool.query(`UPDATE cmp_campaigns SET status = 'scheduled', paused_reason = NULL, next_run_at = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2`,
      [id, businessId, running ? null : at]);
  } else {
    throw new CampaignError(msg('errors:campaigns.notScheduled'), 409, 'NOT_SCHEDULED');
  }
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign.resumed', resourceType: 'campaign', resourceId: id, details: { businessId } });
  return getCampaign(businessId, id);
}

// ── Campaign sending for the business in general (Settings > Processes) ─────────────────────────────────

const SENDING_KEY = 'campaigns.sending';

export async function sendingEnabled(businessId: string): Promise<boolean> {
  const { rows } = await adminPool.query<{ value: string }>(`SELECT value FROM sys_business_configurations WHERE business_id = $1 AND key = $2`, [businessId, SENDING_KEY]);
  return rows[0]?.value !== 'false';
}
export async function setSending(businessId: string, enabled: boolean, actorId: string): Promise<boolean> {
  const biz = await businessOf(businessId);
  await adminPool.query(
    `INSERT INTO sys_business_configurations (business_id, key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (business_id, key) DO UPDATE SET value = $3, updated_by = $4, updated_at = NOW()`, [businessId, SENDING_KEY, String(enabled), actorId]);
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: enabled ? 'campaigns.sending_on' : 'campaigns.sending_off', resourceType: 'business', resourceId: businessId, details: {} });
  return enabled;
}
