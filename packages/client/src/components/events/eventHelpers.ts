import type { Clash, EventInput, TierEligibility } from '../../api/events';
import { zonedParts, hhmm, toMin } from '../../utils/zonedTime';
import { formatClockMinutes } from '../../utils/format';

/** The text the server sent for a failed call, else `fallback`. Narrows the unknown error instead of using `any`. */
export function errorText(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'response' in err) {
    const data = (err as { response?: { data?: { error?: unknown } } }).response?.data;
    const e = data?.error;
    if (typeof e === 'string' && e) return e;
    if (typeof e === 'object' && e !== null && 'message' in e) {
      const m = (e as { message?: unknown }).message;
      if (typeof m === 'string' && m) return m;
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/**
 * Check-in (criterion 8): on by default when registration or payment is required, and never off while the
 * event is paid. `choice` is what the person chose, or null while they have not touched the switch.
 */
export function checkInState(registrationRequired: boolean, isFree: boolean, choice: boolean | null): { value: boolean; locked: boolean } {
  if (!isFree) return { value: true, locked: true };
  return { value: choice ?? registrationRequired, locked: false };
}

// ---- wall-clock arithmetic in the business's time zone (dates as YYYY-MM-DD, times as HH:MM) ----

/** Minutes since the start of the epoch day count of a wall-clock date and time (a number to subtract, not an instant). */
export function wallMinutes(date: string, time: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 60000) + toMin(time);
}
export function fromWallMinutes(n: number): { date: string; time: string } {
  const day = Math.floor(n / 1440);
  const rest = n - day * 1440;
  return { date: new Date(day * 86400000).toISOString().slice(0, 10), time: hhmm(rest) };
}
/** The end that keeps the event's length when its start moves. */
export function shiftEnd(
  oldStart: { date: string; time: string }, oldEnd: { date: string; time: string }, newStart: { date: string; time: string },
): { date: string; time: string } {
  const length = wallMinutes(oldEnd.date, oldEnd.time) - wallMinutes(oldStart.date, oldStart.time);
  return fromWallMinutes(wallMinutes(newStart.date, newStart.time) + Math.max(length, 0));
}

// ---- clashes (criterion 14) ----

export interface ClashMessage { key: string; values: Record<string, string> }
/**
 * What a clash says, as a translation key and its values: who is busy (staff or a resource), with what, and when.
 * `fallbackWhat` stands in when the clash has no name; `eventDate` (a day in the business time zone) adds the
 * clash's own day to its times when that is another day.
 */
export function clashMessage(c: Clash, timezone: string, fallbackWhat: string, eventDate?: string, formatDay?: (date: string) => string): ClashMessage {
  const who = c.who?.name ?? '';
  const what = c.what || fallbackWhat;
  let when = '';
  if (c.start_time && c.end_time) {
    const s = zonedParts(new Date(c.start_time), timezone);
    const e = zonedParts(new Date(c.end_time), timezone);
    const times = `${formatClockMinutes(s.minutes)}–${formatClockMinutes(e.minutes)}`;
    when = eventDate && s.date !== eventDate ? `${formatDay ? formatDay(s.date) : s.date} ${times}` : times;
  }
  const values = { who, what, when };
  if (c.kind === 'closed') return { key: 'clash.closed', values };
  const kind = c.kind === 'appointment' ? 'Appointment' : 'Event';
  if (!c.who) return { key: `clash.${c.kind}`, values };
  return { key: `clash.${c.who.type}${kind}`, values };
}

// ---- history ----

/** What an event.updated entry changed, in groups a person understands (the details are the fields sent). */
export function changedGroups(details: Record<string, unknown> | null | undefined): string[] {
  if (!details) return [];
  const groups: Array<[string, string[]]> = [
    ['title', ['title']], ['description', ['description']], ['category', ['category_id']],
    ['when', ['start_time', 'end_time']],
    ['place', ['place_kind', 'location_id', 'place_name', 'place_address']],
    ['capacity', ['capacity']], ['registration', ['registration_required']], ['checkIn', ['check_in_required']], ['price', ['is_free']],
    ['tax', ['tax_category_id']], ['image', ['cover_image_path']], ['tags', ['tags']], ['cancellationPolicy', ['cancellation_policy']],
    ['staff', ['staff']], ['resources', ['resource_ids']],
  ];
  const group = (field: string) => groups.find(([, fields]) => fields.includes(field))?.[0] ?? 'other';
  const out: string[] = [];
  for (const k of Object.keys(details)) {
    if (k === 'clashes') continue;
    const g = group(k);
    if (!out.includes(g)) out.push(g);
  }
  return out;
}

// ---- saving ----

/** Only the fields of `next` that differ from `prev`, so the history shows what was really changed. */
export function diffInput(prev: EventInput, next: EventInput): EventInput {
  const out: Record<string, unknown> = {};
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  for (const k of Object.keys(b)) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = b[k];
  }
  return out as EventInput;
}

export interface TierRow {
  key: string; id?: string; name: string; price: number; quantity: string; unlimited: boolean;
  eligibility: TierEligibility; sold: number;
}

/** A ticket quantity: null for "no limit", else a whole number of at least 1 (NaN-proof). */
export function tierQuantity(row: Pick<TierRow, 'quantity' | 'unlimited'>): number | null {
  if (row.unlimited) return null;
  const n = Math.floor(Number(row.quantity));
  return Number.isFinite(n) && n >= 1 ? n : null;
}

// ─── An event in a room takes at most what the room holds (owner, Dec 2026) ─────────────────

export interface RoomLimit { capacity: number; name: string }

/**
 * The most people an event can take because of the resources it uses: the capacity of the one that holds the
 * most (the Gym, not its sound system); null for an outside place or no resources.
 */
export function roomLimit(resources: ReadonlyArray<{ id: string; name: string; capacity: number }>, resourceIds: readonly string[], outside: boolean): RoomLimit | null {
  if (outside || resourceIds.length === 0) return null;
  let best: RoomLimit | null = null;
  for (const r of resources) {
    if (resourceIds.includes(r.id) && (!best || r.capacity > best.capacity)) best = { capacity: r.capacity, name: r.name };
  }
  return best;
}

/** The capacity fitted to the room: no limit or more than it holds become what it holds; a smaller number stays. */
export function fitToRoom(capacity: string, noLimit: boolean, limit: RoomLimit | null): { capacity: string; noLimit: boolean } {
  if (!limit) return { capacity, noLimit };
  const n = Math.floor(Number(capacity));
  return { capacity: noLimit || !(n >= 1) || n > limit.capacity ? String(limit.capacity) : capacity, noLimit: false };
}
