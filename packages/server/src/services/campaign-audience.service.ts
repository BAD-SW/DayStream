import { CAMPAIGN_CHANNELS, SUPPORTED_LANGUAGES, validateCriteria } from '@daystream/shared';
import type { CampaignChannel, Criterion, CriterionProblem, AudienceExclusion } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { msg } from '../i18n';

/**
 * A campaign's Who (Phase 43, design 2): criteria from the catalog become one parameterised query. No text from a
 * person or a language model is ever put into the SQL: every value is a parameter, and every fragment is fixed
 * here. The guardrails are always added: the business, active customers, and, for the channel each customer would
 * get, an address and their agreement (design 5.1).
 */

export interface AudienceQuery { version: 1; where: string; params: unknown[]; built_at: string }

const VISITED = `b.status IN ('completed', 'checked_in')`;
const PAID = `o.status IN ('completed', 'partially_refunded', 'refunded')`;
const FEMALE = ['f', 'female', 'woman', 'w', 'mujer', 'femenino'];
const MALE = ['m', 'male', 'man', 'hombre', 'masculino', 'h'];

class Builder {
  params: unknown[];
  constructor(businessId: string, timezone: string) { this.params = [businessId, timezone]; }
  p(v: unknown): string { this.params.push(v); return `$${this.params.length}`; }
  /** The business's own day, for birthdays and ages. */
  get today(): string { return `(NOW() AT TIME ZONE $2::text)::date`; }
  ago(days: unknown): string { return `NOW() - (${this.p(days)}::int * INTERVAL '1 day')`; }
}

/** A text value made safe for LIKE (its own wildcards removed). */
const likeSafe = (s: string) => s.replace(/[%_\\]/g, '');

function fragment(b: Builder, c: Criterion): string {
  const n = (k: string) => c[k] as number | undefined;
  const ids = (k: string) => c[k] as string[] | undefined;
  const texts = (k: string) => (c[k] as string[]).map((x) => x.toLowerCase());
  const within = (col: string) => (n('within_days') !== undefined ? ` AND ${col} >= ${b.ago(n('within_days'))}` : '');
  const booking = `FROM apt_bookings b WHERE b.customer_id = c.id AND b.business_id = $1`;
  const order = `FROM fin_orders o WHERE o.customer_id = c.id AND o.business_id = $1 AND ${PAID}`;
  const sessionsLeft = `(COALESCE((SELECT SUM(pi.quantity) FROM pkg_package_items pi WHERE pi.package_id = pp.package_id AND pi.redemption_type IS DISTINCT FROM 'minutes'), 0)
      - COALESCE((SELECT SUM(r.quantity_redeemed) FROM pkg_redemptions r JOIN pkg_package_items pi2 ON pi2.id = r.package_item_id
                   WHERE r.purchase_id = pp.id AND pi2.redemption_type IS DISTINCT FROM 'minutes'), 0))`;
  const livePackage = `FROM pkg_purchases pp WHERE pp.customer_id = c.id AND pp.business_id = $1 AND pp.status = 'active' AND (pp.expires_at IS NULL OR pp.expires_at > NOW())`;
  const packageFilter = ids('package_ids') ? ` AND pp.package_id = ANY(${b.p(ids('package_ids'))}::uuid[])` : '';
  const planFilter = ids('plan_ids') ? ` AND e.plan_id = ANY(${b.p(ids('plan_ids'))}::uuid[])` : '';
  const range = (expr: string) => [
    n('min') !== undefined ? `${expr} >= ${b.p(n('min'))}` : '',
    n('max') !== undefined ? `${expr} <= ${b.p(n('max'))}` : '',
  ].filter(Boolean).join(' AND ');

  switch (c.kind) {
    case 'gender': {
      const g = `lower(trim(c.gender))`;
      const parts = (c.values as string[]).map((v) => (v === 'female' ? `${g} = ANY(${b.p(FEMALE)}::text[])`
        : v === 'male' ? `${g} = ANY(${b.p(MALE)}::text[])`
        : `(COALESCE(trim(c.gender), '') <> '' AND NOT (${g} = ANY(${b.p([...FEMALE, ...MALE])}::text[])))`));
      return `(${parts.join(' OR ')})`;
    }
    case 'age':
      return `(c.date_of_birth IS NOT NULL AND ${range(`EXTRACT(YEAR FROM age(${b.today}, c.date_of_birth))`)})`;
    case 'birthday': {
      // The next birthday on or after today (29 February falls on 28 February in other years).
      const next = `(c.date_of_birth + ((EXTRACT(YEAR FROM age(${b.today} - 1, c.date_of_birth)) + 1)::int * INTERVAL '1 year'))::date`;
      const when = c.when as string;
      const test = when === 'today' ? `to_char(c.date_of_birth, 'MM-DD') = to_char(${b.today}, 'MM-DD')`
        : when === 'this_week' ? `${next} <= (date_trunc('week', ${b.today}) + INTERVAL '6 days')::date`
        : when === 'this_month' ? `EXTRACT(MONTH FROM c.date_of_birth) = EXTRACT(MONTH FROM ${b.today})`
        : `${next} <= ${b.today} + ${b.p(n('days'))}::int`;
      return `(c.date_of_birth IS NOT NULL AND ${test})`;
    }
    case 'language': return `c.preferred_language = ANY(${b.p(c.values)}::text[])`;
    case 'customer_since': return c.op === 'more_than_days' ? `c.created_at < ${b.ago(n('days'))}` : `c.created_at >= ${b.ago(n('days'))}`;
    case 'lifecycle_stage': return `c.lifecycle_stage = ANY(${b.p(c.values)}::text[])`;
    case 'tags': {
      const has = `EXISTS (SELECT 1 FROM cus_customer_tags ct JOIN cus_tags t ON t.id = ct.tag_id AND t.business_id = $1 WHERE ct.customer_id = c.id AND ct.tag_id = ANY(${b.p(ids('ids'))}::uuid[]))`;
      return c.mode === 'none' ? `NOT ${has}` : has;
    }
    case 'has_detail': {
      const missing = c.detail === 'birthday' ? `c.date_of_birth IS NULL`
        : c.detail === 'gender' ? `COALESCE(trim(c.gender), '') = ''`
        : c.detail === 'email' ? `COALESCE(trim(c.email), '') = ''`
        : c.detail === 'phone' ? `COALESCE(trim(COALESCE(c.phone_e164, c.phone)), '') = ''`
        : `COALESCE(trim(c.address_line), '') = ''`;
      return c.state === 'missing' ? `(${missing})` : `NOT (${missing})`;
    }
    case 'city': return `lower(trim(c.city)) = ANY(${b.p(texts('values'))}::text[])`;
    case 'region': return `lower(trim(c.region)) = ANY(${b.p(texts('values'))}::text[])`;
    case 'country': return `lower(trim(c.country)) = ANY(${b.p(texts('values'))}::text[])`;
    case 'postcode': {
      const prefixes = (c.values as string[]).map((v) => likeSafe(v).replace(/\s+/g, '').toUpperCase()).filter(Boolean);
      return `EXISTS (SELECT 1 FROM unnest(${b.p(prefixes)}::text[]) AS pc(prefix) WHERE replace(upper(c.postal_code), ' ', '') LIKE pc.prefix || '%')`;
    }
    case 'last_visit': {
      if (c.op === 'never') return `NOT EXISTS (SELECT 1 ${booking} AND ${VISITED})`;
      const since = b.ago(n('days'));
      return c.op === 'less_than_days'
        ? `EXISTS (SELECT 1 ${booking} AND ${VISITED} AND b.start_time >= ${since} AND b.start_time <= NOW())`
        : `(EXISTS (SELECT 1 ${booking} AND ${VISITED}) AND NOT EXISTS (SELECT 1 ${booking} AND ${VISITED} AND b.start_time >= ${since}))`;
    }
    case 'visit_count': return `(${range(`(SELECT count(*) ${booking} AND ${VISITED} AND b.start_time <= NOW()${within('b.start_time')})`)})`;
    case 'first_visit': return `(SELECT min(b.start_time) ${booking} AND ${VISITED}) >= ${b.ago(n('within_days'))}`;
    case 'service_booked': {
      const parts: string[] = [];
      if (ids('service_ids')) parts.push(`b.service_id = ANY(${b.p(ids('service_ids'))}::uuid[])`);
      if (ids('category_ids')) {
        const cats = b.p(ids('category_ids'));
        parts.push(`b.service_id IN (SELECT s.id FROM svc_services s LEFT JOIN svc_categories sc ON sc.id = s.category_id
                     WHERE s.business_id = $1 AND (s.category_id = ANY(${cats}::uuid[]) OR sc.parent_id = ANY(${cats}::uuid[])))`);
      }
      return `EXISTS (SELECT 1 ${booking} AND b.status NOT IN ('cancelled', 'no_show') AND (${parts.join(' OR ')})${within('b.start_time')})`;
    }
    case 'staff_seen': return `EXISTS (SELECT 1 ${booking} AND ${VISITED} AND b.staff_id = ANY(${b.p(ids('ids'))}::uuid[])${within('b.start_time')})`;
    case 'upcoming_appointment': {
      const has = `EXISTS (SELECT 1 ${booking} AND b.status IN ('pending', 'confirmed') AND b.start_time > NOW())`;
      return c.has === 'no' ? `NOT ${has}` : has;
    }
    case 'location_visited': return `EXISTS (SELECT 1 ${booking} AND ${VISITED} AND b.location_id = ANY(${b.p(ids('ids'))}::uuid[])${within('b.start_time')})`;
    case 'total_spent': {
      const spent = `COALESCE((SELECT SUM(o.total_amount - COALESCE(o.tip_refunded_cents, 0)
                       - COALESCE((SELECT SUM(i.refunded_amount_cents) FROM fin_order_items i WHERE i.order_id = o.id), 0))
                     ${order}${within('COALESCE(o.completed_at, o.created_at)')}), 0)`;
      return `(${range(spent)})`;
    }
    case 'bought': {
      const item = c.item as string;
      let match = `i.item_type = ${b.p(item)}`;
      if (item === 'product' && ids('product_ids')) match += ` AND i.item_id = ANY(${b.p(ids('product_ids'))}::uuid[])`;
      if (item === 'service') {
        const parts: string[] = [];
        if (ids('service_ids')) parts.push(`i.item_id = ANY(${b.p(ids('service_ids'))}::uuid[])`);
        if (ids('category_ids')) {
          const cats = b.p(ids('category_ids'));
          parts.push(`i.item_id IN (SELECT s.id FROM svc_services s LEFT JOIN svc_categories sc ON sc.id = s.category_id
                       WHERE s.business_id = $1 AND (s.category_id = ANY(${cats}::uuid[]) OR sc.parent_id = ANY(${cats}::uuid[])))`);
        }
        if (parts.length) match += ` AND (${parts.join(' OR ')})`;
      }
      return `EXISTS (SELECT 1 FROM fin_order_items i JOIN fin_orders o ON o.id = i.order_id
                       WHERE o.customer_id = c.id AND o.business_id = $1 AND ${PAID} AND ${match}
                         AND i.quantity > COALESCE(i.refunded_quantity, 0)${within('COALESCE(o.completed_at, o.created_at)')})`;
    }
    case 'last_purchase': {
      const at = `COALESCE(o.completed_at, o.created_at)`;
      if (c.op === 'never') return `NOT EXISTS (SELECT 1 ${order})`;
      const since = b.ago(n('days'));
      return c.op === 'less_than_days'
        ? `EXISTS (SELECT 1 ${order} AND ${at} >= ${since})`
        : `(EXISTS (SELECT 1 ${order}) AND NOT EXISTS (SELECT 1 ${order} AND ${at} >= ${since}))`;
    }
    case 'membership': {
      const enrol = `FROM mbr_enrollments e WHERE e.customer_id = c.id AND e.business_id = $1${planFilter}`;
      if (c.state === 'active') return `EXISTS (SELECT 1 ${enrol} AND e.status = 'active')`;
      if (c.state === 'none') return `NOT EXISTS (SELECT 1 ${enrol} AND e.status IN ('active', 'paused'))`;
      return `EXISTS (SELECT 1 ${enrol} AND e.status = 'cancelled'${within('e.cancelled_at')})`;
    }
    case 'membership_card': {
      // A card is valid to the last day of its expiry month.
      const cardEnd = `(CASE WHEN pm.exp_month BETWEEN 1 AND 12 AND pm.exp_year BETWEEN 2000 AND 2200
        THEN (make_date(pm.exp_year::int, pm.exp_month::int, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date END)`;
      const test = c.when === 'expired' ? `${cardEnd} < ${b.today}` : `${cardEnd} BETWEEN ${b.today} AND ${b.today} + ${b.p(n('days'))}::int`;
      return `EXISTS (SELECT 1 FROM mbr_enrollments e JOIN pay_payment_methods pm ON pm.id = e.payment_method_id
                 WHERE e.customer_id = c.id AND e.business_id = $1 AND e.status = 'active'${planFilter}
                   AND pm.method_type = 'card' AND pm.status = 'active'
                   AND ${test})`;
    }
    case 'membership_ends':
      return `EXISTS (SELECT 1 FROM mbr_enrollments e WHERE e.customer_id = c.id AND e.business_id = $1 AND e.status = 'active'${planFilter}
                 AND e.current_period_end BETWEEN ${b.today} AND ${b.today} + ${b.p(n('within_days'))}::int)`;
    case 'package': return `EXISTS (SELECT 1 ${livePackage}${packageFilter})`;
    case 'sessions_left': {
      const test = c.op === 'eq' ? `${sessionsLeft} = ${b.p(n('n'))}` : `${sessionsLeft} BETWEEN 1 AND ${b.p(n('n'))}`;
      return `EXISTS (SELECT 1 ${livePackage}${packageFilter} AND ${test})`;
    }
    case 'package_expires':
      return `EXISTS (SELECT 1 ${livePackage}${packageFilter} AND pp.expires_at <= NOW() + (${b.p(n('within_days'))}::int * INTERVAL '1 day'))`;
    case 'event': {
      let ev = `ev.business_id = $1 AND ev.deleted_at IS NULL`;
      if (ids('event_ids')) ev += ` AND ev.id = ANY(${b.p(ids('event_ids'))}::uuid[])`;
      if (ids('category_ids')) ev += ` AND ev.category_id = ANY(${b.p(ids('category_ids'))}::uuid[])`;
      ev += within('ev.start_time');
      if (c.state === 'registered') return `EXISTS (SELECT 1 FROM evt_registrations r JOIN evt_events ev ON ev.id = r.event_id WHERE r.customer_id = c.id AND ${ev} AND r.status IN ('pending', 'confirmed'))`;
      if (c.state === 'attended') return `EXISTS (SELECT 1 FROM evt_registrations r JOIN evt_events ev ON ev.id = r.event_id WHERE r.customer_id = c.id AND ${ev}
                                             AND (r.checked_in_at IS NOT NULL OR (r.status = 'confirmed' AND ev.end_time < NOW())))`;
      return `(EXISTS (SELECT 1 FROM evt_registrations r JOIN evt_events ev ON ev.id = r.event_id WHERE r.customer_id = c.id AND ${ev} AND r.status = 'waitlisted')
            OR EXISTS (SELECT 1 FROM evt_waitlist w JOIN evt_events ev ON ev.id = w.event_id WHERE w.customer_id = c.id AND ${ev} AND w.status IN ('waiting', 'notified')))`;
    }
    default: throw new AudienceError(msg('errors:campaigns.criteriaInvalid'), [{ index: 0, kind: c.kind, problem: 'unknown_kind' }]);
  }
}

export class AudienceError extends Error {
  constructor(message: string, public problems: CriterionProblem[] = [], public status = 400, public code = 'VALIDATION_ERROR') { super(message); this.name = 'AudienceError'; }
}

async function timezoneOf(businessId: string): Promise<string> {
  const { rows } = await adminPool.query<{ timezone: string | null }>('SELECT timezone FROM sys_businesses WHERE id = $1', [businessId]);
  return rows[0]?.timezone || 'UTC';
}

/** Check the criteria and build the query (criteria all apply: AND). Throws with the problems when any is invalid. */
export async function buildAudienceQuery(businessId: string, input: unknown): Promise<{ criteria: Criterion[]; query: AudienceQuery }> {
  const { criteria, problems } = validateCriteria(input, SUPPORTED_LANGUAGES);
  if (problems.length) throw new AudienceError(msg('errors:campaigns.criteriaInvalid'), problems);
  const b = new Builder(businessId, await timezoneOf(businessId));
  const parts = criteria.map((c) => `(${fragment(b, c)})`);
  return { criteria, query: { version: 1, where: parts.length ? parts.join(' AND ') : 'TRUE', params: b.params, built_at: new Date().toISOString() } };
}

// ── Who would receive it (design 5.1) ────────────────────────────────────────────────────────────────────

/** purpose (design 5.1a): Marketing needs marketing consent; Non-marketing ('service') goes unless service messages are off. */
export interface AudienceSettings { channels: CampaignChannel[]; defaultChannel: CampaignChannel; campaignId: string | null; purpose?: 'marketing' | 'service' }
export interface AudienceRow {
  id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null;
  channel: CampaignChannel; excluded: AudienceExclusion | null; member: 'included' | 'excluded' | null;
}
export interface AudienceSummary {
  matched: number; receiving: number;
  by_channel: Record<CampaignChannel, number>;
  excluded: Record<AudienceExclusion, number>;
  rows: AudienceRow[]; list: 'receiving' | 'excluded'; total_in_list: number; offset: number;
}

export const PAGE = 50;

/**
 * Everyone the query matches, plus the customers added by hand, with the channel each would get (their preferred
 * one if the campaign uses it, else the campaign's default) and why anyone would not receive it.
 */
function audienceSql(query: AudienceQuery, s: AudienceSettings): { sql: string; params: unknown[] } {
  const params = [...query.params];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const campaign = p(s.campaignId);
  const channels = p(s.channels);
  const fallback = p(s.defaultChannel);
  const service = s.purpose === 'service';
  const sql = `
    WITH members AS (
      SELECT customer_id, kind FROM cmp_campaign_members WHERE campaign_id = ${campaign}::uuid AND business_id = $1
    ), matched AS (
      SELECT c.id FROM cus_customers c WHERE c.business_id = $1 AND $2::text IS NOT NULL AND c.status = 'active' AND (${query.where})
      UNION
      SELECT c.id FROM members m JOIN cus_customers c ON c.id = m.customer_id AND c.business_id = $1 AND c.status = 'active' WHERE m.kind = 'included'
    ), chosen AS (
      SELECT c.*, m.kind AS member,
             CASE WHEN c.preferred_channel = ANY(${channels}::text[]) THEN c.preferred_channel ELSE ${fallback}::text END AS channel
        FROM matched x JOIN cus_customers c ON c.id = x.id LEFT JOIN members m ON m.customer_id = c.id
    )
    SELECT ch.id, ch.first_name, ch.last_name, ch.email, COALESCE(ch.phone_e164, ch.phone) AS phone, ch.channel, ch.member,
           CASE
             WHEN ch.member = 'excluded' THEN 'removed'
             WHEN ch.channel = 'post' AND (COALESCE(trim(ch.address_line), '') = '' OR (COALESCE(trim(ch.postal_code), '') = '' AND COALESCE(trim(ch.city), '') = '')) THEN 'no_address'
             WHEN ch.channel = 'email' AND ch.email IS NULL THEN 'no_contact_point'
             WHEN ch.channel IN ('sms', 'whatsapp') AND COALESCE(ch.phone_e164, ch.phone) IS NULL THEN 'no_contact_point'
             WHEN ch.channel = 'email' AND ch.email_deliverability <> 'ok' THEN 'undeliverable'
             WHEN ch.channel IN ('sms', 'whatsapp') AND ch.phone_deliverability <> 'ok' THEN 'undeliverable'
             WHEN ch.channel = 'post' AND EXISTS (SELECT 1 FROM mkt_communication_preferences mp
                    WHERE mp.customer_id = ch.id AND mp.channel = 'post' AND mp.category = ${service ? "'service'" : "'marketing'"} AND mp.opted_in = false) THEN 'no_consent'
             ${service
               // Non-marketing: shown as no consent when service messages are switched off on the channel.
               ? `WHEN ch.channel <> 'post' AND EXISTS (SELECT 1 FROM mkt_communication_preferences mp
                    WHERE mp.customer_id = ch.id AND mp.channel = ch.channel AND mp.category = 'service' AND mp.opted_in = false) THEN 'no_consent'`
               : `WHEN ch.channel <> 'post' AND NOT EXISTS (SELECT 1 FROM mkt_communication_preferences mp
                    WHERE mp.customer_id = ch.id AND mp.channel = ch.channel AND mp.category = 'marketing' AND mp.opted_in) THEN 'no_consent'`}
             ELSE NULL
           END AS excluded
      FROM chosen ch`;
  return { sql, params };
}

export async function evaluateAudience(query: AudienceQuery, s: AudienceSettings, list: 'receiving' | 'excluded' = 'receiving', offset = 0): Promise<AudienceSummary> {
  const { sql, params } = audienceSql(query, s);
  const { rows: counts } = await adminPool.query<{ channel: CampaignChannel; excluded: AudienceExclusion | null; n: number }>(
    `SELECT channel, excluded, count(*)::int AS n FROM (${sql}) a GROUP BY channel, excluded`, params);
  const byChannel = Object.fromEntries(CAMPAIGN_CHANNELS.map((c) => [c, 0])) as Record<CampaignChannel, number>;
  const excluded: Record<AudienceExclusion, number> = { no_consent: 0, no_contact_point: 0, undeliverable: 0, no_address: 0, removed: 0 };
  let matched = 0; let receiving = 0;
  for (const r of counts) {
    matched += r.n;
    if (r.excluded) excluded[r.excluded] += r.n;
    else { receiving += r.n; byChannel[r.channel] += r.n; }
  }
  const start = Math.max(0, Math.trunc(offset));
  const { rows } = await adminPool.query<AudienceRow>(
    `SELECT * FROM (${sql}) a WHERE ${list === 'receiving' ? 'excluded IS NULL' : 'excluded IS NOT NULL'}
      ORDER BY lower(COALESCE(last_name, '')), lower(COALESCE(first_name, '')), id LIMIT ${PAGE} OFFSET ${start}`, params);
  // Removed customers count among the matched, but not as excluded by a rule.
  return { matched: matched - excluded.removed, receiving, by_channel: byChannel, excluded, rows, list, total_in_list: list === 'receiving' ? receiving : matched - receiving, offset: start };
}

/** The ids of everyone who would receive it (for a run; part 5). */
export async function recipients(query: AudienceQuery, s: AudienceSettings): Promise<Array<{ id: string; channel: CampaignChannel }>> {
  const { sql, params } = audienceSql(query, s);
  const { rows } = await adminPool.query<{ id: string; channel: CampaignChannel }>(`SELECT id, channel FROM (${sql}) a WHERE excluded IS NULL`, params);
  return rows;
}
