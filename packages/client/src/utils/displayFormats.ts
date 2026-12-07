import i18n, { currentLocale } from '../i18n';

/**
 * Each person's own date and time formats (owner, Dec 2026: personalisation is per person, like
 * language and colours). "Automatic" follows the person's language and region (currentLocale());
 * they can override the clock (12 or 24 hours), the order of day, month and year, and the first day
 * of the week. Saved to the account (profile preference 'display.formats', so it follows them to
 * any browser) and kept on this device, so the first screen already shows it.
 */

export type TimeFormat = 'auto' | '12' | '24';
export type DateOrder = 'auto' | 'dmy' | 'mdy' | 'ymd';
/** 0 Sunday, 1 Monday, 6 Saturday. */
export type WeekStart = 'auto' | 0 | 1 | 6;

export interface DisplayFormats { time: TimeFormat; date: DateOrder; week_start: WeekStart }

export const AUTOMATIC: DisplayFormats = { time: 'auto', date: 'auto', week_start: 'auto' };
const STORAGE_KEY = 'display_formats';

function valid(v: unknown): DisplayFormats {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof DisplayFormats, unknown>>;
  return {
    time: o.time === '12' || o.time === '24' ? o.time : 'auto',
    date: o.date === 'dmy' || o.date === 'mdy' || o.date === 'ymd' ? o.date : 'auto',
    week_start: o.week_start === 0 || o.week_start === 1 || o.week_start === 6 ? o.week_start : 'auto',
  };
}

function readStored(): DisplayFormats {
  try { const raw = localStorage.getItem(STORAGE_KEY); return raw ? valid(JSON.parse(raw)) : AUTOMATIC; } catch { return AUTOMATIC; }
}

let current: DisplayFormats = readStored();

export function displayFormats(): DisplayFormats { return current; }

/**
 * Use these formats from now on. Every screen showing dates and times is drawn again: the language
 * event is what react-i18next re-renders on, and every such screen uses translations.
 */
export function applyDisplayFormats(next: Partial<DisplayFormats> | null): void {
  const value = valid(next ?? AUTOMATIC);
  const changed = JSON.stringify(value) !== JSON.stringify(current);
  current = value;
  try {
    if (JSON.stringify(value) === JSON.stringify(AUTOMATIC)) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch { /* private mode: this session only */ }
  if (changed) i18n.emit('languageChanged', i18n.language);
}

// ─── What "Automatic" means for the language and region shown ──────────────────────────────

/** The region of a locale ("en-US" → "US"), or ''. */
function regionOf(locale: string): string {
  try { return new Intl.Locale(locale).maximize().region || ''; } catch { return ''; }
}

export function localeUses12Hour(locale = currentLocale()): boolean {
  const resolved = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions() as Intl.ResolvedDateTimeFormatOptions & { hourCycle?: string };
  const hc = resolved.hourCycle ?? (resolved.hour12 ? 'h12' : 'h23');
  return hc === 'h11' || hc === 'h12';
}

export function localeDateOrder(locale = currentLocale()): Exclude<DateOrder, 'auto'> {
  const parts = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(2026, 10, 24));
  const order = parts.filter((p) => p.type === 'day' || p.type === 'month' || p.type === 'year').map((p) => p.type[0]).join('');
  return order === 'mdy' ? 'mdy' : order === 'ymd' ? 'ymd' : 'dmy';
}

// Regions whose weeks start on Sunday or Saturday (CLDR week data); everywhere else Monday.
const SUNDAY = new Set(['AG', 'AS', 'BD', 'BR', 'BS', 'BT', 'BW', 'BZ', 'CA', 'CN', 'CO', 'DM', 'DO', 'ET', 'GT', 'GU', 'HK', 'HN', 'ID', 'IL', 'IN', 'JM', 'JP', 'KE', 'KH', 'KR', 'LA', 'MH', 'MM', 'MO', 'MT', 'MX', 'MZ', 'NI', 'NP', 'PA', 'PE', 'PH', 'PK', 'PR', 'PT', 'PY', 'SA', 'SG', 'SV', 'TH', 'TT', 'TW', 'UM', 'US', 'VE', 'VI', 'WS', 'YE', 'ZA', 'ZW']);
const SATURDAY = new Set(['AE', 'AF', 'BH', 'DJ', 'DZ', 'EG', 'IQ', 'IR', 'JO', 'KW', 'LY', 'OM', 'QA', 'SD', 'SY']);

export function localeWeekStart(locale = currentLocale()): 0 | 1 | 6 {
  // The browser's own week data when it has it (Intl.Locale weekInfo / getWeekInfo: 1 = Monday … 7 = Sunday).
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
    if (first === 7) return 0;
    if (first === 1) return 1;
    if (first === 6) return 6;
  } catch { /* an older browser */ }
  const region = regionOf(locale);
  return SUNDAY.has(region) ? 0 : SATURDAY.has(region) ? 6 : 1;
}

// ─── What to use now ───────────────────────────────────────────────────────────────────────

export function uses12Hour(): boolean { return current.time === 'auto' ? localeUses12Hour() : current.time === '12'; }
export function dateOrder(): Exclude<DateOrder, 'auto'> { return current.date === 'auto' ? localeDateOrder() : current.date; }
/** The first day of the week: 0 Sunday, 1 Monday, 6 Saturday. */
export function weekStart(): 0 | 1 | 6 { return current.week_start === 'auto' ? localeWeekStart() : current.week_start; }

/** The first day ("YYYY-MM-DD") of the week holding `date`. */
export function weekStartOf(date: string, first: number = weekStart()): string {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - first + 7) % 7));
  return d.toISOString().slice(0, 10);
}

/** The 7 weekdays (0 Sunday … 6 Saturday) in the order the week is shown. */
export function weekdayOrder(first: number = weekStart()): number[] {
  return Array.from({ length: 7 }, (_, i) => (first + i) % 7);
}
