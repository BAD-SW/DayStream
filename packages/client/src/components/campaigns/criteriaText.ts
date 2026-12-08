import type { TFunction } from 'i18next';
import { LANGUAGE_DETAILS, criterionSpec } from '@daystream/shared';
import type { Criterion, FieldSpec, SupportedLanguage } from '@daystream/shared';
import { formatMoney } from '../../utils/format';

/**
 * A criterion in words (Phase 43, design 2.1: "pills are the criteria shown in words"), from the campaigns
 * translations: `criteria.<kind>.label`, `criteria.<kind>.<field>.label`, an option's words
 * `criteria.<kind>.<field>.<option>` and a number's `criteria.<kind>.<field>.value` (or the shared
 * `criteria.field.<field>.*`).
 */

/** Number fields shown inside an option's words ("More than {{days}} days ago"), so not repeated. */
const SHOWN_IN_OPTION: Record<string, string[]> = {
  last_visit: ['days'], last_purchase: ['days'], customer_since: ['days'], birthday: ['days'], membership_card: ['days'], sessions_left: ['n'],
};

export const languageName = (code: string) => LANGUAGE_DETAILS[code as SupportedLanguage]?.label ?? code.toUpperCase();

export function fieldLabel(t: TFunction, kind: string, field: string): string {
  return t([`criteria.${kind}.${field}.label`, `criteria.field.${field}.label`]);
}
export function optionText(t: TFunction, kind: string, field: string, option: string, c: Criterion): string {
  const days = c.days ?? 'N';
  const n = c.n ?? 'N';
  return t(`criteria.${kind}.${field}.${option}`, { days, n });
}

/** One field's value in words, or '' when it is empty. */
function fieldText(t: TFunction, c: Criterion, f: FieldSpec, names: (id: string) => string): string {
  const v = c[f.key];
  if (v === undefined || v === null || (Array.isArray(v) && !v.length)) return '';
  switch (f.type) {
    case 'choice': return optionText(t, c.kind, f.key, String(v), c);
    case 'choices': return (v as string[]).map((o) => optionText(t, c.kind, f.key, o, c)).join(', ');
    case 'number': return t([`criteria.${c.kind}.${f.key}.value`, `criteria.field.${f.key}.value`], { value: v });
    case 'money': return t([`criteria.${c.kind}.${f.key}.value`, `criteria.field.${f.key}.value`], { value: formatMoney(v as number) });
    case 'ids': return (v as string[]).map(names).join(', ');
    case 'texts': return (v as string[]).join(', ');
    case 'languages': return (v as string[]).map(languageName).join(', ');
  }
}

/** The pill: "Last visit: more than 30 days ago", "Booked a service: Deep tissue, in the last 90 days". */
export function describeCriterion(t: TFunction, c: Criterion, names: (id: string) => string): string {
  const spec = criterionSpec(c.kind);
  if (!spec) return c.kind;
  const skip = SHOWN_IN_OPTION[c.kind] ?? [];
  const parts = spec.fields.filter((f) => !skip.includes(f.key)).map((f) => fieldText(t, c, f, names)).filter(Boolean);
  return parts.length ? `${t(`criteria.${c.kind}.label`)}: ${parts.join(', ')}` : t(`criteria.${c.kind}.label`);
}
