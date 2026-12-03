import { currentLocale } from '../i18n';
import { parseDateOnly } from './date';
import { getBusinessCurrency } from './currency';
import { dateOrder, localeDateOrder, uses12Hour } from './displayFormats';

/**
 * The one place that formats dates, times and numbers for display (Phase 44, design section 5).
 *
 * Everything uses the device's regional setting when it is for the language shown (en-GB or en-US
 * for English), otherwise the language's own default (es-ES for Spanish). Amounts stay in the
 * business's currency whatever the language; appointment times are shown in the business's time zone.
 */

type DateInput = string | number | Date | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

// ─── The person's own formats (utils/displayFormats) ──────────────────────────────────────

/** The clock the person uses (12 or 24 hours) on any options that show an hour. */
function clockOptions(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  if (options.hour === undefined && options.timeStyle === undefined) return options;
  const { hour12: _h12, hourCycle: _hc, ...rest } = options;
  return { ...rest, hourCycle: uses12Hour() ? 'h12' : 'h23' };
}

/** The date fields of `options` on their own (dateStyle spelled out, so the order can be changed). */
function dateFields(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  const { dateStyle, timeStyle: _t, hour: _h, minute: _m, second: _s, hour12: _h12, hourCycle: _hc, dayPeriod: _dp, timeZoneName: _tzn, ...rest } = options;
  if (dateStyle === 'short') return { ...rest, day: '2-digit', month: '2-digit', year: 'numeric' };
  if (dateStyle === 'medium') return { ...rest, day: 'numeric', month: 'short', year: 'numeric' };
  if (dateStyle === 'long') return { ...rest, day: 'numeric', month: 'long', year: 'numeric' };
  if (dateStyle === 'full') return { ...rest, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  return rest;
}

/**
 * A date in the person's order of day, month and year, when that is not the order of their language
 * and region (otherwise the locale's own wording is kept, e.g. "24 de noviembre de 2026"). Null when
 * the options do not show both a day and a month.
 */
function orderedDate(d: Date, options: Intl.DateTimeFormatOptions): string | null {
  const order = dateOrder();
  const locale = currentLocale();
  if (order === localeDateOrder(locale)) return null;
  const fields = dateFields(options);
  if (!fields.day || !fields.month) return null;
  const parts = new Intl.DateTimeFormat(locale, fields).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value || '';
  const day = get('day'); const month = get('month'); const year = get('year'); const weekday = get('weekday');
  const numeric = fields.month === 'numeric' || fields.month === '2-digit';
  let text: string;
  if (numeric) {
    const sep = order === 'ymd' ? '-' : '/';
    const pieces = order === 'dmy' ? [day, month, year] : order === 'mdy' ? [month, day, year] : [year, month, day];
    text = pieces.filter(Boolean).join(sep);
  } else if (order === 'dmy') text = [day, month, year].filter(Boolean).join(' ');
  else if (order === 'mdy') text = `${month} ${day}${year ? `, ${year}` : ''}`;
  else text = [year, month, day].filter(Boolean).join(' ');
  return weekday ? `${weekday}, ${text}` : text;
}

/** Date and time options formatted in the person's formats. */
function formatWith(d: Date, options: Intl.DateTimeFormatOptions): string {
  const ordered = orderedDate(d, options);
  if (ordered === null) return new Intl.DateTimeFormat(currentLocale(), clockOptions(options)).format(d);
  const hasTime = options.hour !== undefined || options.timeStyle !== undefined;
  if (!hasTime) return ordered;
  const { timeZone } = options;
  const timeOpts: Intl.DateTimeFormatOptions = options.timeStyle
    ? { timeZone, hour: 'numeric', minute: '2-digit', ...(options.timeStyle === 'medium' || options.timeStyle === 'long' || options.timeStyle === 'full' ? { second: '2-digit' } : {}) }
    : { timeZone, hour: options.hour, minute: options.minute, second: options.second };
  return `${ordered}, ${new Intl.DateTimeFormat(currentLocale(), clockOptions(timeOpts)).format(d)}`;
}

/** A timestamp's date, e.g. 24/11/2026 or 11/24/2026. Pass timeZone for the business's calendar day. */
export function formatDate(value: DateInput, options: Intl.DateTimeFormatOptions = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const opts = Object.keys(options).filter((k) => k !== 'timeZone').length ? options : { ...options, day: 'numeric' as const, month: 'numeric' as const, year: 'numeric' as const };
  return formatWith(d, opts);
}

/** A DATE-only value ("2026-11-24") with no time-zone day shift. */
export function formatDay(value: string | Date | null | undefined, options: Intl.DateTimeFormatOptions = {}): string {
  const d = parseDateOnly(value);
  if (!d) return '';
  const opts = Object.keys(options).length ? options : { day: 'numeric' as const, month: 'numeric' as const, year: 'numeric' as const };
  return formatWith(d, opts);
}

/** A time of day, e.g. 9:00 AM or 09:00, in the given time zone (the business's). */
export function formatTime(value: DateInput, timeZone?: string, options: Intl.DateTimeFormatOptions = {}): string {
  const d = toDate(value);
  return d ? new Intl.DateTimeFormat(currentLocale(), clockOptions({ hour: 'numeric', minute: '2-digit', timeZone, ...options })).format(d) : '';
}

/** A date and time, in the given time zone (the business's). */
export function formatDateTime(value: DateInput, timeZone?: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  const d = toDate(value);
  return d ? formatWith(d, { timeZone, ...options }) : '';
}

/**
 * A wall-clock time already in the right time zone, "HH:MM" (24 h, as stored and as the calendar
 * counts), shown in the person's clock: "14:30" or "2:30 PM". `short` leaves ":00" off a whole hour
 * on a 12-hour clock ("2 PM"), for the calendar's hour lines.
 */
export function formatClock(hm: string, opts: { short?: boolean } = {}): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hm || '');
  if (!m) return hm || '';
  const h = Number(m[1]) % 24; const min = Number(m[2]);
  if (!uses12Hour()) return `${String(h).padStart(2, '0')}:${m[2]}`;
  const d = new Date(Date.UTC(2026, 0, 1, h, min));
  const o: Intl.DateTimeFormatOptions = { timeZone: 'UTC', hour: 'numeric', hourCycle: 'h12', ...(opts.short && min === 0 ? {} : { minute: '2-digit' }) };
  return new Intl.DateTimeFormat(currentLocale(), o).format(d);
}

/** Minutes after midnight shown as formatClock does (e.g. 870 → "14:30" or "2:30 PM"). */
export function formatClockMinutes(minutes: number, opts: { short?: boolean } = {}): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return formatClock(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, opts);
}

export function formatNumber(value: number | null | undefined, options: Intl.NumberFormatOptions = {}): string {
  return value === null || value === undefined || isNaN(value) ? '' : new Intl.NumberFormat(currentLocale(), options).format(value);
}

/** A percentage from a number of percent (12.5 → "12.5%" or "12,5 %"). */
export function formatPercent(percent: number | null | undefined, maximumFractionDigits = 2): string {
  return percent === null || percent === undefined || isNaN(percent)
    ? ''
    : new Intl.NumberFormat(currentLocale(), { style: 'percent', maximumFractionDigits }).format(percent / 100);
}

/** An amount in cents, in the business's currency unless another is given ("€12.50", "12,50 €"). */
export function formatMoney(cents: number, currency?: string): string {
  const curr = (currency || getBusinessCurrency()).toUpperCase();
  try {
    return new Intl.NumberFormat(currentLocale(), { style: 'currency', currency: curr }).format(cents / 100);
  } catch {
    return `${curr} ${(cents / 100).toFixed(2)}`;
  }
}

/**
 * A country's name in the language shown, from the browser's built-in names (Intl.DisplayNames: every
 * country, in every language); `fallback` (the English name) when the browser has none.
 */
export function formatCountry(iso2: string, fallback?: string): string {
  try {
    const name = new Intl.DisplayNames([currentLocale()], { type: 'region' }).of(iso2.toUpperCase());
    if (name && name.toUpperCase() !== iso2.toUpperCase()) return name;
  } catch { /* an older browser */ }
  return fallback ?? iso2;
}

/** The decimal separator of the current format ("." or ","), for amount inputs. */
export function decimalSeparator(): string {
  return new Intl.NumberFormat(currentLocale()).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
}
