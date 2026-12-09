/**
 * The audience criteria catalog (Phase 43, design 2.2): what a campaign's Who can be made of. The screen draws its
 * pills and editors from it, the server checks every criterion against it before building the query, and the
 * language model (part 4b) may answer only with these criteria. Words are in the campaigns translations
 * (`criteria.<kind>.*`).
 */

export type CriterionGroup = 'profile' | 'location' | 'visits' | 'purchases' | 'memberships' | 'packages' | 'events';

/** The business's own things a criterion can name (looked up by id; the model names them in words). */
export type LookupKind =
  | 'tags' | 'services' | 'service_categories' | 'staff' | 'locations' | 'products'
  | 'membership_plans' | 'packages' | 'events' | 'event_categories';
export const LOOKUP_KINDS: readonly LookupKind[] = ['tags', 'services', 'service_categories', 'staff', 'locations', 'products', 'membership_plans', 'packages', 'events', 'event_categories'];

export type FieldSpec =
  | { key: string; type: 'choice'; options: readonly string[]; optional?: boolean }
  | { key: string; type: 'choices'; options: readonly string[]; optional?: boolean }
  | { key: string; type: 'number'; min: number; max: number; optional?: boolean }
  | { key: string; type: 'money'; optional?: boolean }
  | { key: string; type: 'ids'; lookup: LookupKind; optional?: boolean }
  | { key: string; type: 'texts'; optional?: boolean }
  | { key: string; type: 'languages'; optional?: boolean };

export interface CriterionSpec { kind: string; group: CriterionGroup; fields: readonly FieldSpec[] }

const DAYS = { type: 'number', min: 1, max: 3650 } as const;
const RANGE = ['more_than_days', 'less_than_days', 'never'] as const;

export const CRITERIA: readonly CriterionSpec[] = [
  // Profile
  { kind: 'gender', group: 'profile', fields: [{ key: 'values', type: 'choices', options: ['female', 'male', 'other'] }] },
  { kind: 'age', group: 'profile', fields: [{ key: 'min', type: 'number', min: 0, max: 120, optional: true }, { key: 'max', type: 'number', min: 0, max: 120, optional: true }] },
  { kind: 'birthday', group: 'profile', fields: [{ key: 'when', type: 'choice', options: ['today', 'this_week', 'this_month', 'next_days'] }, { key: 'days', ...DAYS, optional: true }] },
  { kind: 'language', group: 'profile', fields: [{ key: 'values', type: 'languages' }] },
  { kind: 'customer_since', group: 'profile', fields: [{ key: 'op', type: 'choice', options: ['more_than_days', 'less_than_days'] }, { key: 'days', ...DAYS }] },
  { kind: 'lifecycle_stage', group: 'profile', fields: [{ key: 'values', type: 'choices', options: ['lead', 'trial', 'active', 'at_risk', 'churned', 'winback'] }] },
  { kind: 'tags', group: 'profile', fields: [{ key: 'mode', type: 'choice', options: ['any', 'none'] }, { key: 'ids', type: 'ids', lookup: 'tags' }] },
  // A detail recorded or missing on the customer record (owner, 8 Dec 2026: "customers without a birth date").
  { kind: 'has_detail', group: 'profile', fields: [{ key: 'detail', type: 'choice', options: ['birthday', 'gender', 'email', 'phone', 'address'] }, { key: 'state', type: 'choice', options: ['missing', 'recorded'] }] },
  // Location (from the customer's address)
  { kind: 'city', group: 'location', fields: [{ key: 'values', type: 'texts' }] },
  { kind: 'region', group: 'location', fields: [{ key: 'values', type: 'texts' }] },
  { kind: 'postcode', group: 'location', fields: [{ key: 'values', type: 'texts' }] },
  { kind: 'country', group: 'location', fields: [{ key: 'values', type: 'texts' }] },
  // Visits (appointments)
  { kind: 'last_visit', group: 'visits', fields: [{ key: 'op', type: 'choice', options: RANGE }, { key: 'days', ...DAYS, optional: true }] },
  { kind: 'visit_count', group: 'visits', fields: [{ key: 'min', type: 'number', min: 0, max: 10000, optional: true }, { key: 'max', type: 'number', min: 0, max: 10000, optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
  { kind: 'first_visit', group: 'visits', fields: [{ key: 'within_days', ...DAYS }] },
  { kind: 'service_booked', group: 'visits', fields: [{ key: 'service_ids', type: 'ids', lookup: 'services', optional: true }, { key: 'category_ids', type: 'ids', lookup: 'service_categories', optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
  { kind: 'staff_seen', group: 'visits', fields: [{ key: 'ids', type: 'ids', lookup: 'staff' }, { key: 'within_days', ...DAYS, optional: true }] },
  { kind: 'upcoming_appointment', group: 'visits', fields: [{ key: 'has', type: 'choice', options: ['yes', 'no'] }] },
  { kind: 'location_visited', group: 'visits', fields: [{ key: 'ids', type: 'ids', lookup: 'locations' }, { key: 'within_days', ...DAYS, optional: true }] },
  // Purchases (completed orders, refunds taken off)
  { kind: 'total_spent', group: 'purchases', fields: [{ key: 'min', type: 'money', optional: true }, { key: 'max', type: 'money', optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
  { kind: 'bought', group: 'purchases', fields: [{ key: 'item', type: 'choice', options: ['product', 'service', 'gift_card'] }, { key: 'product_ids', type: 'ids', lookup: 'products', optional: true }, { key: 'service_ids', type: 'ids', lookup: 'services', optional: true }, { key: 'category_ids', type: 'ids', lookup: 'service_categories', optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
  { kind: 'last_purchase', group: 'purchases', fields: [{ key: 'op', type: 'choice', options: RANGE }, { key: 'days', ...DAYS, optional: true }] },
  // Memberships
  { kind: 'membership', group: 'memberships', fields: [{ key: 'state', type: 'choice', options: ['active', 'none', 'cancelled'] }, { key: 'plan_ids', type: 'ids', lookup: 'membership_plans', optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
  // The card an active membership is paid with (owner, 8 Dec 2026): expiring soon, or already expired.
  { kind: 'membership_card', group: 'memberships', fields: [{ key: 'when', type: 'choice', options: ['next_days', 'expired'] }, { key: 'days', ...DAYS, optional: true }, { key: 'plan_ids', type: 'ids', lookup: 'membership_plans', optional: true }] },
  { kind: 'membership_ends', group: 'memberships', fields: [{ key: 'within_days', ...DAYS }, { key: 'plan_ids', type: 'ids', lookup: 'membership_plans', optional: true }] },
  // Packages
  { kind: 'package', group: 'packages', fields: [{ key: 'package_ids', type: 'ids', lookup: 'packages', optional: true }] },
  { kind: 'sessions_left', group: 'packages', fields: [{ key: 'op', type: 'choice', options: ['eq', 'lte'] }, { key: 'n', type: 'number', min: 0, max: 1000 }, { key: 'package_ids', type: 'ids', lookup: 'packages', optional: true }] },
  { kind: 'package_expires', group: 'packages', fields: [{ key: 'within_days', ...DAYS }, { key: 'package_ids', type: 'ids', lookup: 'packages', optional: true }] },
  // Events
  { kind: 'event', group: 'events', fields: [{ key: 'state', type: 'choice', options: ['registered', 'attended', 'waitlisted'] }, { key: 'event_ids', type: 'ids', lookup: 'events', optional: true }, { key: 'category_ids', type: 'ids', lookup: 'event_categories', optional: true }, { key: 'within_days', ...DAYS, optional: true }] },
];

export const CRITERION_GROUPS: readonly CriterionGroup[] = ['profile', 'location', 'visits', 'purchases', 'memberships', 'packages', 'events'];
const BY_KIND = new Map(CRITERIA.map((c) => [c.kind, c]));
export const criterionSpec = (kind: string): CriterionSpec | undefined => BY_KIND.get(kind);

/** A criterion as stored: its kind and its values. */
export interface Criterion { kind: string; [field: string]: unknown }
export const MAX_CRITERIA = 20;
const MAX_LIST = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CriterionProblem { index: number; kind: string; field?: string; problem: 'unknown_kind' | 'missing' | 'invalid' | 'too_many' | 'empty' }

/**
 * Check criteria against the catalog and return a clean copy (only known fields, in range). Whatever its source,
 * the screen or the language model, nothing outside the catalog passes.
 */
export function validateCriteria(input: unknown, supportedLanguages: readonly string[]): { criteria: Criterion[]; problems: CriterionProblem[] } {
  const problems: CriterionProblem[] = [];
  const list = Array.isArray(input) ? input : [];
  if (list.length > MAX_CRITERIA) problems.push({ index: MAX_CRITERIA, kind: '', problem: 'too_many' });
  const criteria: Criterion[] = [];
  list.slice(0, MAX_CRITERIA).forEach((raw: unknown, index) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const kind = typeof r.kind === 'string' ? r.kind : '';
    const spec = criterionSpec(kind);
    if (!spec) { problems.push({ index, kind, problem: 'unknown_kind' }); return; }
    const out: Criterion = { kind };
    let ok = true;
    for (const f of spec.fields) {
      const v = r[f.key];
      const absent = v === undefined || v === null || (Array.isArray(v) && v.length === 0) || v === '';
      if (absent) {
        if (!f.optional) { problems.push({ index, kind, field: f.key, problem: 'missing' }); ok = false; }
        continue;
      }
      const bad = () => { problems.push({ index, kind, field: f.key, problem: 'invalid' }); ok = false; };
      switch (f.type) {
        case 'choice': if (typeof v === 'string' && f.options.includes(v)) out[f.key] = v; else bad(); break;
        case 'choices': {
          const arr = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && f.options.includes(x)) : [];
          if (arr.length && arr.length === (v as unknown[]).length) out[f.key] = Array.from(new Set(arr)); else bad();
          break;
        }
        case 'number': {
          const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
          if (Number.isInteger(n) && n >= f.min && n <= f.max) out[f.key] = n; else bad();
          break;
        }
        case 'money': {
          const n = typeof v === 'number' ? v : NaN;
          if (Number.isInteger(n) && n >= 0 && n <= 100_000_000_00) out[f.key] = n; else bad();
          break;
        }
        case 'ids': {
          const arr = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : [];
          if (arr.length && arr.length === (v as unknown[]).length && arr.length <= MAX_LIST) out[f.key] = Array.from(new Set(arr)); else bad();
          break;
        }
        case 'texts': {
          const arr = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter((x) => x && x.length <= 100) : [];
          if (arr.length && arr.length <= MAX_LIST) out[f.key] = Array.from(new Set(arr)); else bad();
          break;
        }
        case 'languages': {
          const arr = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && supportedLanguages.includes(x)) : [];
          if (arr.length && arr.length === (v as unknown[]).length) out[f.key] = Array.from(new Set(arr)); else bad();
          break;
        }
      }
    }
    // Rules between fields.
    if (ok && (kind === 'last_visit' || kind === 'last_purchase') && out.op !== 'never' && out.days === undefined) { problems.push({ index, kind, field: 'days', problem: 'missing' }); ok = false; }
    if (ok && (kind === 'birthday' || kind === 'membership_card') && out.when === 'next_days' && out.days === undefined) { problems.push({ index, kind, field: 'days', problem: 'missing' }); ok = false; }
    if (ok && (kind === 'age' || kind === 'visit_count' || kind === 'total_spent') && out.min === undefined && out.max === undefined) { problems.push({ index, kind, problem: 'empty' }); ok = false; }
    if (ok && kind === 'service_booked' && !out.service_ids && !out.category_ids) { problems.push({ index, kind, problem: 'empty' }); ok = false; }
    if (ok) criteria.push(out);
  });
  return { criteria, problems };
}

/** The channels a campaign can use, and how a customer is reached on each (design 5.1). */
export const AUDIENCE_EXCLUSIONS = ['no_consent', 'no_contact_point', 'undeliverable', 'no_address', 'removed'] as const;
export type AudienceExclusion = typeof AUDIENCE_EXCLUSIONS[number];
