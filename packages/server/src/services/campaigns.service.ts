import { CAMPAIGN_CHANNELS, isCampaignChannel, LOOKUP_KINDS } from '@daystream/shared';
import type { CampaignChannel, Criterion, LookupKind } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';
import { buildAudienceQuery, evaluateAudience, AudienceError } from './campaign-audience.service';
import type { AudienceQuery, AudienceSummary } from './campaign-audience.service';

/**
 * Campaigns (Phase 43 part 4a; design 1, 2 and 8): a campaign of one business, with its Who (criteria, the stored
 * query, customers added or removed by hand) and its How (the channels used and the default). When and sending
 * come in part 5.
 */

export class CampaignError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR', public details?: unknown) { super(message); this.name = 'CampaignError'; }
}

export type CampaignPurpose = 'marketing' | 'service';
/** Marketing campaigns go by email or post only (owner, 10 Dec 2026). */
export const MARKETING_CHANNELS: readonly CampaignChannel[] = ['email', 'post'];
export const isPurpose = (v: unknown): v is CampaignPurpose => v === 'marketing' || v === 'service';
export type CampaignStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'completed' | 'archived';
export interface Campaign {
  id: string; name: string; status: CampaignStatus;
  audience_prompt: string | null; audience_exchange: Array<{ question: string; choices: string[]; answer: string | null }>;
  audience_criteria: Criterion[]; has_query: boolean;
  channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null;
  /** Marketing (email and post, marketing consent) or Non-marketing ('service'; every channel); design 5.1a. */
  purpose: CampaignPurpose;
  /** Whether it has been sent (then its type is locked). */
  has_runs: boolean;
  /** When (part 5): times also given as the business's wall clock ("2026-12-18T10:00") in 	imezone. */
  schedule_kind: 'fixed' | 'recurring'; send_at: string | null; starts_at: string | null; every_value: number | null;
  every_unit: 'minutes' | 'hours' | 'days' | 'weeks' | 'months' | null; ends_at: string | null; resend_to_previous: boolean;
  next_run_at: string | null; paused_reason: string | null; timezone: string;
  /** When it last found nobody new to send to (such a check is not recorded as a run). */
  last_checked_at: string | null;
  send_at_local: string | null; starts_at_local: string | null; ends_at_local: string | null; next_run_local: string | null;
  created_at: string; updated_at: string;
  members: Array<{ customer_id: string; kind: 'included' | 'excluded'; first_name: string | null; last_name: string | null; email: string | null }>;
}
export interface CampaignSummary { id: string; name: string; status: CampaignStatus; purpose: CampaignPurpose; channels: CampaignChannel[]; criteria_count: number; updated_at: string }

const notFound = () => new CampaignError(msg('errors:campaigns.notFound'), 404, 'NOT_FOUND');

async function tenantOf(businessId: string): Promise<string> {
  const { rows } = await adminPool.query<{ tenant_id: string }>('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  if (!rows[0]) throw new CampaignError(msg('errors:campaigns.businessNotFound'), 404, 'NOT_FOUND');
  return rows[0].tenant_id;
}

export async function listCampaigns(businessId: string, archived: boolean): Promise<CampaignSummary[]> {
  const { rows } = await adminPool.query<CampaignSummary>(
    `SELECT id, name, status, purpose, channels, COALESCE(jsonb_array_length(audience_criteria), 0)::int AS criteria_count, updated_at
       FROM cmp_campaigns WHERE business_id = $1 AND ${archived ? `status = 'archived'` : `status <> 'archived'`}
      ORDER BY updated_at DESC`, [businessId]);
  return rows;
}

export async function getCampaign(businessId: string, id: string): Promise<Campaign> {
  const { rows } = await adminPool.query<Omit<Campaign, 'members' | 'audience_criteria'> & { audience_criteria: Criterion[] | null }>(
    `SELECT m.id, m.name, m.status, m.audience_prompt, m.audience_exchange, m.audience_criteria, (m.audience_query IS NOT NULL) AS has_query,
            m.channels, m.default_channel, m.template_id, m.about, m.purpose, m.created_at, m.updated_at,
            EXISTS (SELECT 1 FROM cmp_runs r WHERE r.campaign_id = m.id) AS has_runs,
            m.schedule_kind, m.send_at, m.starts_at, m.every_value, m.every_unit, m.ends_at, m.resend_to_previous, m.next_run_at, m.paused_reason, m.last_checked_at,
            tz.zone AS timezone,
            to_char(m.send_at AT TIME ZONE tz.zone, 'YYYY-MM-DD"T"HH24:MI') AS send_at_local,
            to_char(m.starts_at AT TIME ZONE tz.zone, 'YYYY-MM-DD"T"HH24:MI') AS starts_at_local,
            to_char(m.ends_at AT TIME ZONE tz.zone, 'YYYY-MM-DD"T"HH24:MI') AS ends_at_local,
            to_char(m.next_run_at AT TIME ZONE tz.zone, 'YYYY-MM-DD"T"HH24:MI') AS next_run_local
       FROM cmp_campaigns m JOIN sys_businesses b ON b.id = m.business_id
       CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(b.timezone, ''), 'UTC') AS zone) tz
      WHERE m.id = $1 AND m.business_id = $2`, [id, businessId]);
  if (!rows[0]) throw notFound();
  const { rows: members } = await adminPool.query<Campaign['members'][number]>(
    `SELECT m.customer_id, m.kind, c.first_name, c.last_name, c.email
       FROM cmp_campaign_members m JOIN cus_customers c ON c.id = m.customer_id
      WHERE m.campaign_id = $1 AND m.business_id = $2 ORDER BY m.created_at`, [id, businessId]);
  return { ...rows[0], audience_criteria: rows[0].audience_criteria ?? [], members };
}

export async function createCampaign(businessId: string, nameIn: unknown, actorId: string): Promise<Campaign> {
  const tenantId = await tenantOf(businessId);
  const name = typeof nameIn === 'string' ? nameIn.trim().slice(0, 200) : '';
  if (!name) throw new CampaignError(msg('errors:campaigns.nameRequired'));
  const { rows } = await adminPool.query<{ id: string }>(
    `INSERT INTO cmp_campaigns (tenant_id, business_id, name, created_by) VALUES ($1, $2, $3, $4) RETURNING id`, [tenantId, businessId, name, actorId]);
  await logAudit({ tenantId, userId: actorId, action: 'campaign.created', resourceType: 'campaign', resourceId: rows[0].id, details: { businessId, name } });
  return getCampaign(businessId, rows[0].id);
}

/** The channels used and the default, checked (design 5.1). */
export function channelsOf(channelsIn: unknown, defaultIn: unknown, purpose: CampaignPurpose = 'marketing'): { channels: CampaignChannel[]; defaultChannel: CampaignChannel } {
  const list = Array.isArray(channelsIn) ? channelsIn.filter(isCampaignChannel) : [];
  if (purpose === 'marketing' && list.some((c) => !MARKETING_CHANNELS.includes(c))) throw new CampaignError(msg('errors:campaigns.marketingChannels'));
  const channels = CAMPAIGN_CHANNELS.filter((c) => list.includes(c));
  if (!channels.length) throw new CampaignError(msg('errors:campaigns.channelRequired'));
  const defaultChannel = isCampaignChannel(defaultIn) && channels.includes(defaultIn) ? defaultIn : null;
  if (!defaultChannel) throw new CampaignError(msg('errors:campaigns.defaultChannelInvalid'));
  return { channels, defaultChannel };
}

export interface CampaignInput { name?: unknown; criteria?: unknown; channels?: unknown; default_channel?: unknown; template_id?: unknown; about?: unknown; purpose?: unknown }

/** Save the name, the Who and the How. The query is built from the criteria here and stored (design 2.1). */
export async function updateCampaign(businessId: string, id: string, input: CampaignInput, actorId: string): Promise<Campaign> {
  const tenantId = await tenantOf(businessId);
  const current = await getCampaign(businessId, id);
  // A completed campaign can still be changed (and sent again); only an archived one cannot (owner, 8 Dec 2026).
  if (current.status === 'archived') throw new CampaignError(msg('errors:campaigns.notEditable'), 409, 'NOT_EDITABLE');
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 200) : current.name;
  if (!name) throw new CampaignError(msg('errors:campaigns.nameRequired'));
  // The type can be changed until the campaign is first sent (design 5.1a).
  let purpose = current.purpose;
  if (input.purpose !== undefined && input.purpose !== current.purpose) {
    if (!isPurpose(input.purpose)) throw new CampaignError(msg('errors:campaigns.purposeInvalid'));
    if (current.has_runs) throw new CampaignError(msg('errors:campaigns.purposeLocked'), 409, 'PURPOSE_LOCKED');
    purpose = input.purpose;
  }
  const { channels, defaultChannel } = channelsOf(input.channels ?? current.channels, input.default_channel ?? current.default_channel, purpose);
  // The template (What): one of the business's active templates, or none.
  let templateId = current.template_id;
  if (input.template_id !== undefined) {
    templateId = typeof input.template_id === 'string' && input.template_id ? input.template_id : null;
    if (templateId) {
      const { rows } = await adminPool.query(`SELECT 1 FROM cmp_templates WHERE id = $1 AND business_id = $2 AND status = 'active'`, [templateId, businessId]);
      if (!rows[0]) throw new CampaignError(msg('errors:campaigns.templateInvalid'));
    }
  }
  const about = input.about === undefined ? current.about : (typeof input.about === 'string' ? input.about.trim().slice(0, 500) || null : null);
  let criteria = current.audience_criteria;
  let query: AudienceQuery | null = null;
  if (input.criteria !== undefined) {
    try { ({ criteria, query } = await buildAudienceQuery(businessId, input.criteria)); }
    catch (err) { if (err instanceof AudienceError) throw new CampaignError(msg('errors:campaigns.criteriaInvalid'), 400, 'VALIDATION_ERROR', err.problems); throw err; }
  }
  await adminPool.query(
    `UPDATE cmp_campaigns SET name = $3, channels = $4, default_channel = $5, template_id = $9, about = $10, purpose = $11,
            audience_criteria = CASE WHEN $6::boolean THEN $7::jsonb ELSE audience_criteria END,
            audience_query = CASE WHEN $6::boolean THEN $8::jsonb ELSE audience_query END, updated_at = NOW()
      WHERE id = $1 AND business_id = $2`,
    [id, businessId, name, channels, defaultChannel, query !== null, JSON.stringify(criteria), query ? JSON.stringify(query) : null, templateId, about, purpose]);
  await logAudit({ tenantId, userId: actorId, action: 'campaign.updated', resourceType: 'campaign', resourceId: id, details: { businessId, criteria: criteria.length, channels, purpose } });
  return getCampaign(businessId, id);
}

export async function setArchived(businessId: string, id: string, archived: boolean, actorId: string): Promise<Campaign> {
  const tenantId = await tenantOf(businessId);
  const current = await getCampaign(businessId, id);
  if (archived && (current.status === 'active' || current.status === 'scheduled')) throw new CampaignError(msg('errors:campaigns.pauseFirst'), 409, 'NOT_EDITABLE');
  if (!archived && current.status !== 'archived') return current;
  await adminPool.query(`UPDATE cmp_campaigns SET status = $3, updated_at = NOW() WHERE id = $1 AND business_id = $2`, [id, businessId, archived ? 'archived' : 'draft']);
  await logAudit({ tenantId, userId: actorId, action: archived ? 'campaign.archived' : 'campaign.restored', resourceType: 'campaign', resourceId: id, details: { businessId } });
  return getCampaign(businessId, id);
}

// ── The preview (design 2.1, step 3) ─────────────────────────────────────────────────────────────────────

export interface PreviewInput { criteria?: unknown; channels?: unknown; default_channel?: unknown; list?: unknown; offset?: unknown; purpose?: unknown }

/** Who the criteria on screen (saved or not) would reach, counted by channel, with a page of the list. */
export async function previewAudience(businessId: string, id: string, input: PreviewInput): Promise<AudienceSummary> {
  const current = await getCampaign(businessId, id);
  // The type on screen (saved or not) decides the channels allowed and the consent needed.
  const purpose: CampaignPurpose = isPurpose(input.purpose) ? input.purpose : current.purpose;
  const { channels, defaultChannel } = channelsOf(input.channels, input.default_channel, purpose);
  let query: AudienceQuery;
  try { ({ query } = await buildAudienceQuery(businessId, input.criteria ?? [])); }
  catch (err) { if (err instanceof AudienceError) throw new CampaignError(msg('errors:campaigns.criteriaInvalid'), 400, 'VALIDATION_ERROR', err.problems); throw err; }
  const list = input.list === 'excluded' ? 'excluded' : 'receiving';
  return evaluateAudience(query, { channels, defaultChannel, campaignId: id, purpose }, list, Number(input.offset) || 0);
}

// ── Customers added or removed by hand (design 2.1) ──────────────────────────────────────────────────────

export async function setMember(businessId: string, id: string, customerId: string, kind: 'included' | 'excluded' | null, actorId: string): Promise<Campaign> {
  const tenantId = await tenantOf(businessId);
  await getCampaign(businessId, id);
  if (kind === null) {
    await adminPool.query('DELETE FROM cmp_campaign_members WHERE campaign_id = $1 AND business_id = $2 AND customer_id = $3', [id, businessId, customerId]);
  } else {
    const { rows } = await adminPool.query('SELECT 1 FROM cus_customers WHERE id = $1 AND business_id = $2', [customerId, businessId]);
    if (!rows[0]) throw new CampaignError(msg('errors:campaigns.customerNotFound'), 404, 'NOT_FOUND');
    await adminPool.query(
      `INSERT INTO cmp_campaign_members (tenant_id, business_id, campaign_id, customer_id, kind, added_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (campaign_id, customer_id) DO UPDATE SET kind = EXCLUDED.kind, added_by = EXCLUDED.added_by, created_at = NOW()`,
      [tenantId, businessId, id, customerId, kind, actorId]);
  }
  await adminPool.query('UPDATE cmp_campaigns SET updated_at = NOW() WHERE id = $1', [id]);
  return getCampaign(businessId, id);
}

/** Customers of the business to add by hand (by name, email or phone). */
export async function searchCustomers(businessId: string, q: string): Promise<Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null }>> {
  const term = q.trim().replace(/[%_\\]/g, '').slice(0, 100);
  if (term.length < 2) return [];
  const { rows } = await adminPool.query(
    `SELECT id, first_name, last_name, email, COALESCE(phone_e164, phone) AS phone FROM cus_customers
      WHERE business_id = $1 AND status = 'active'
        AND (concat_ws(' ', first_name, last_name) ILIKE $2 OR email ILIKE $2 OR COALESCE(phone_e164, phone, '') ILIKE $2)
      ORDER BY lower(COALESCE(last_name, '')), lower(COALESCE(first_name, '')) LIMIT 20`, [businessId, `%${term}%`]);
  return rows;
}

// ── The business's own names the criteria refer to ───────────────────────────────────────────────────────

const LOOKUPS: Record<LookupKind, string> = {
  tags: `SELECT id, name FROM cus_tags WHERE business_id = $1 ORDER BY lower(name)`,
  services: `SELECT id, name FROM svc_services WHERE business_id = $1 AND status <> 'archived' ORDER BY lower(name)`,
  service_categories: `SELECT id, name FROM svc_categories WHERE business_id = $1 AND COALESCE(status, 'active') <> 'archived' ORDER BY lower(name)`,
  staff: `SELECT DISTINCT u.id, trim(concat_ws(' ', u.first_name, u.last_name)) AS name FROM usr_users u
           WHERE u.status = 'active' AND (u.business_id = $1 OR u.id IN (SELECT staff_id FROM apt_bookings WHERE business_id = $1 AND staff_id IS NOT NULL))
             AND COALESCE(u.persona, 'business') = 'business' ORDER BY name`,
  locations: `SELECT id, name FROM sys_locations WHERE business_id = $1 AND COALESCE(status, 'active') = 'active' ORDER BY lower(name)`,
  products: `SELECT id, name FROM prd_merchandise WHERE business_id = $1 AND COALESCE(status, 'active') <> 'archived' ORDER BY lower(name)`,
  membership_plans: `SELECT id, name FROM mbr_plans WHERE business_id = $1 AND COALESCE(status, 'active') <> 'archived' ORDER BY lower(name)`,
  packages: `SELECT id, name FROM pkg_packages WHERE business_id = $1 AND COALESCE(status, 'active') <> 'archived' ORDER BY lower(name)`,
  events: `SELECT id, concat(title, ' (', to_char(start_time, 'YYYY-MM-DD'), ')') AS name FROM evt_events WHERE business_id = $1 AND deleted_at IS NULL ORDER BY start_time DESC LIMIT 300`,
  event_categories: `SELECT id, name FROM evt_categories WHERE business_id = $1 AND COALESCE(status, 'active') <> 'archived' ORDER BY lower(name)`,
};

export async function lookup(businessId: string, kind: unknown): Promise<Array<{ id: string; name: string }>> {
  if (typeof kind !== 'string' || !(LOOKUP_KINDS as readonly string[]).includes(kind)) throw new CampaignError(msg('errors:campaigns.lookupInvalid'));
  const { rows } = await adminPool.query<{ id: string; name: string }>(LOOKUPS[kind as LookupKind], [businessId]);
  return rows;
}
