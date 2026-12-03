import type { Ends, RepeatInput, Schedule, ScheduleTier } from '../../api/events';
import { tierQuantity } from './eventHelpers';
import type { TierRow } from './eventHelpers';

// Repeating events (spec 51, gap 6, stage 2; design 6.7): the form's repeat settings, what the server takes,
// and the plain-words summary of a repeat.

/** The Repeat section as the form holds it (numbers stay text while typed). */
export interface RepeatForm {
  on: boolean;
  /** 0 Sunday … 6 Saturday */
  weekdays: number[];
  everyWeeks: string;
  ends: Ends;
  /** "YYYY-MM-DD" or "" */
  endsOn: string;
  endsAfter: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The weekday (0 Sunday … 6 Saturday) of a "YYYY-MM-DD" day. */
export function weekdayOf(date: string): number {
  return DATE.test(date) ? new Date(`${date}T12:00:00Z`).getUTCDay() : 0;
}

/** Repeat off, ready to be switched on: weekly on the weekday of `date`, never ending. */
export function blankRepeat(date: string): RepeatForm {
  return { on: false, weekdays: [weekdayOf(date)], everyWeeks: '1', ends: 'never', endsOn: '', endsAfter: '10' };
}

/** A repeating event's schedule as the form shows it. */
export function repeatFromSchedule(s: Schedule): RepeatForm {
  return {
    on: true, weekdays: [...s.weekdays].sort((a, b) => a - b), everyWeeks: String(s.every_weeks || 1), ends: s.ends,
    endsOn: s.ends_on ? s.ends_on.slice(0, 10) : '', endsAfter: s.ends_after ? String(s.ends_after) : '10',
  };
}

/** The key of what the repeat is missing (after `form.`), or null. `date` is the event's first day. */
export function repeatProblem(r: RepeatForm, date: string): string | null {
  if (!r.on) return null;
  if (r.weekdays.length === 0) return 'form.errRepeatDays';
  const every = Number(r.everyWeeks);
  if (!Number.isInteger(every) || every < 1 || every > 52) return 'form.errRepeatEvery';
  if (r.ends === 'on' && (!DATE.test(r.endsOn) || (DATE.test(date) && r.endsOn < date))) return 'form.errRepeatEndsOn';
  if (r.ends === 'after') {
    const n = Number(r.endsAfter);
    if (!Number.isInteger(n) || n < 1 || n > 500) return 'form.errRepeatEndsAfter';
  }
  return null;
}

/** What the server takes for the repeat, or null when it is off or not complete. */
export function toRepeatInput(r: RepeatForm, date: string): RepeatInput | null {
  if (!r.on || repeatProblem(r, date)) return null;
  const input: RepeatInput = { weekdays: [...r.weekdays].sort((a, b) => a - b), every_weeks: Number(r.everyWeeks), ends: r.ends };
  if (r.ends === 'on') input.ends_on = r.endsOn;
  if (r.ends === 'after') input.ends_after = Number(r.endsAfter);
  return input;
}

/** Whether the repeat differs from `base` (the schedule's), in what the server would be sent. */
export function repeatChanged(r: RepeatForm, base: RepeatForm): boolean {
  const pick = (x: RepeatForm) => JSON.stringify([
    [...x.weekdays].sort((a, b) => a - b), x.everyWeeks, x.ends, x.ends === 'on' ? x.endsOn : '', x.ends === 'after' ? x.endsAfter : '',
  ]);
  return pick(r) !== pick(base);
}

export interface RepeatSummary { key: string; values: { days: string; weeks: number; count: number; date: string } }

/**
 * The repeat in plain words, as a translation key and its values: "Every week on Tuesday and Thursday, never
 * ends", "Every 2 weeks on Monday, 8 sessions", "… until 24/11/2026". `days` names the weekdays (in the week's
 * order) and `date` shows a day, both in the person's formats.
 */
export function repeatSummary(
  r: RepeatInput, fmt: { days: (weekdays: number[]) => string; date: (iso: string) => string },
): RepeatSummary {
  const weeks = r.every_weeks && r.every_weeks > 1 ? r.every_weeks : 1;
  const count = r.ends === 'after' ? r.ends_after ?? 0 : 0;
  const ends = r.ends === 'on' ? 'on' : r.ends === 'after' ? 'after' : 'never';
  return {
    key: `repeat.summary.${weeks === 1 ? 'week' : 'weeks'}.${ends}`,
    values: { days: fmt.days(r.weekdays), weeks, count, date: r.ends === 'on' && r.ends_on ? fmt.date(r.ends_on) : '' },
  };
}

/** The ticket prices of the form as the server takes them for the sessions to come. */
export function toScheduleTiers(rows: TierRow[]): ScheduleTier[] {
  return rows.map((r) => ({ name: r.name.trim(), price: r.price, quantity_available: tierQuantity(r), eligibility_type: r.eligibility }));
}
