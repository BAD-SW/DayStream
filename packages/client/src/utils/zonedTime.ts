import { formatDay } from './format';
/** Wall-clock helpers in the business's time zone (calendar and New Appointment). */

export const toMin = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + (m || 0); };
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Local date and minutes of an instant in a time zone. */
export function zonedParts(d: Date, timezone: string): { date: string; minutes: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value || '00';
  return { date: `${g('year')}-${g('month')}-${g('day')}`, minutes: (Number(g('hour')) % 24) * 60 + Number(g('minute')) };
}

/** UTC ISO instant of a local date + "HH:MM" in a time zone. */
export function zonedToIso(date: string, time: string, timezone: string): string {
  const guess = new Date(`${date}T${time}:00Z`);
  const inTz = new Date(guess.toLocaleString('en-US', { timeZone: timezone }));
  const inUtc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() + (inUtc.getTime() - inTz.getTime())).toISOString();
}

export const addDays = (date: string, n: number) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** A calendar day ("2026-11-24") as words, in the machine's format for the language shown (Phase 44). */
export const dayLabel = (date: string, o: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) => formatDay(date, o);
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';

// ─── Today ─────────────────────────────────────────────────────────────────────────────────
// "Today" is the business's calendar day, not UTC's: in the Americas, UTC is already tomorrow every
// evening. The business's time zone arrives with the booking filters (api/bookings getBookingFilters)
// and is kept on this device per business, as the business currency is.

const TZ_KEY = (businessId: string) => `business_timezone:${businessId}`;

/** Keep the business's time zone on this device, for screens that do not load it themselves. */
export function rememberBusinessTimezone(businessId: string, timezone: string | null | undefined): void {
  if (!businessId || !timezone) return;
  try { localStorage.setItem(TZ_KEY(businessId), timezone); } catch { /* private mode */ }
}

/** The active business's time zone as last seen on this device, or null. */
export function knownBusinessTimezone(): string | null {
  try {
    const businessId = localStorage.getItem('business_id');
    return businessId ? localStorage.getItem(TZ_KEY(businessId)) : null;
  } catch { return null; }
}

/** Today ("YYYY-MM-DD") in `timezone`; without one, where the business is when known, else on this computer. */
export function todayIn(timezone?: string | null): string {
  const tz = timezone || knownBusinessTimezone();
  if (tz) { try { return zonedParts(new Date(), tz).date; } catch { /* an unknown zone */ } }
  return new Date().toLocaleDateString('en-CA');
}

/** The day `days` before today (see todayIn). */
export function daysAgo(days: number, timezone?: string | null): string {
  return addDays(todayIn(timezone), -days);
}