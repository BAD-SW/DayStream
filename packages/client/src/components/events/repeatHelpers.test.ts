import { describe, it, expect } from 'vitest';
import type { Schedule } from '../../api/events';
import {
  blankRepeat, repeatChanged, repeatFromSchedule, repeatProblem, repeatSummary, toRepeatInput, toScheduleTiers, weekdayOf,
} from './repeatHelpers';

const fmt = { days: (w: number[]) => w.join('+'), date: (d: string) => `<${d}>` };

describe('weekday preselection', () => {
  it('knows the weekday of a day (0 Sunday)', () => {
    expect(weekdayOf('2026-01-04')).toBe(0);
    expect(weekdayOf('2026-11-24')).toBe(2);
    expect(weekdayOf('2026-01-10')).toBe(6);
  });
  it('starts a blank repeat off, weekly, on the event weekday', () => {
    expect(blankRepeat('2026-11-24')).toEqual({ on: false, weekdays: [2], everyWeeks: '1', ends: 'never', endsOn: '', endsAfter: '10' });
  });
});

describe('building the repeat input from the form', () => {
  const on = { ...blankRepeat('2026-11-24'), on: true };
  it('is null while off', () => { expect(toRepeatInput(blankRepeat('2026-11-24'), '2026-11-24')).toBeNull(); });
  it('sorts the weekdays and sends only what the end needs', () => {
    expect(toRepeatInput({ ...on, weekdays: [4, 2] }, '2026-11-24')).toEqual({ weekdays: [2, 4], every_weeks: 1, ends: 'never' });
    expect(toRepeatInput({ ...on, everyWeeks: '2', ends: 'on', endsOn: '2027-01-05', endsAfter: '3' }, '2026-11-24'))
      .toEqual({ weekdays: [2], every_weeks: 2, ends: 'on', ends_on: '2027-01-05' });
    expect(toRepeatInput({ ...on, ends: 'after', endsAfter: '8' }, '2026-11-24'))
      .toEqual({ weekdays: [2], every_weeks: 1, ends: 'after', ends_after: 8 });
  });
  it('is null when something is missing', () => {
    expect(toRepeatInput({ ...on, weekdays: [] }, '2026-11-24')).toBeNull();
  });
});

describe('what a repeat is missing', () => {
  const on = { ...blankRepeat('2026-11-24'), on: true };
  it('needs a weekday, 1-52 weeks and a valid end', () => {
    expect(repeatProblem(on, '2026-11-24')).toBeNull();
    expect(repeatProblem(blankRepeat('2026-11-24'), '2026-11-24')).toBeNull();
    expect(repeatProblem({ ...on, weekdays: [] }, '2026-11-24')).toBe('form.errRepeatDays');
    expect(repeatProblem({ ...on, everyWeeks: '0' }, '2026-11-24')).toBe('form.errRepeatEvery');
    expect(repeatProblem({ ...on, everyWeeks: '53' }, '2026-11-24')).toBe('form.errRepeatEvery');
    expect(repeatProblem({ ...on, everyWeeks: '1.5' }, '2026-11-24')).toBe('form.errRepeatEvery');
    expect(repeatProblem({ ...on, ends: 'on', endsOn: '' }, '2026-11-24')).toBe('form.errRepeatEndsOn');
    expect(repeatProblem({ ...on, ends: 'on', endsOn: '2026-11-23' }, '2026-11-24')).toBe('form.errRepeatEndsOn');
    expect(repeatProblem({ ...on, ends: 'on', endsOn: '2026-11-24' }, '2026-11-24')).toBeNull();
    expect(repeatProblem({ ...on, ends: 'after', endsAfter: '0' }, '2026-11-24')).toBe('form.errRepeatEndsAfter');
    expect(repeatProblem({ ...on, ends: 'after', endsAfter: '501' }, '2026-11-24')).toBe('form.errRepeatEndsAfter');
  });
});

describe('the repeat in plain words', () => {
  it('every week, never ending', () => {
    expect(repeatSummary({ weekdays: [2, 4], ends: 'never' }, fmt)).toEqual({ key: 'repeat.summary.week.never', values: { days: '2+4', weeks: 1, count: 0, date: '' } });
  });
  it('every 2 weeks, after a number of sessions', () => {
    expect(repeatSummary({ weekdays: [1], every_weeks: 2, ends: 'after', ends_after: 8 }, fmt))
      .toEqual({ key: 'repeat.summary.weeks.after', values: { days: '1', weeks: 2, count: 8, date: '' } });
  });
  it('until a date, shown in the person\'s format', () => {
    expect(repeatSummary({ weekdays: [1], every_weeks: 1, ends: 'on', ends_on: '2026-11-24' }, fmt))
      .toEqual({ key: 'repeat.summary.week.on', values: { days: '1', weeks: 1, count: 0, date: '<2026-11-24>' } });
  });
});

describe('a schedule as the form', () => {
  const schedule = {
    weekdays: [4, 2], every_weeks: 2, ends: 'on', ends_on: '2027-01-05T00:00:00.000Z', ends_after: null,
  } as unknown as Schedule;
  it('is on, with sorted weekdays and a plain date', () => {
    expect(repeatFromSchedule(schedule)).toEqual({ on: true, weekdays: [2, 4], everyWeeks: '2', ends: 'on', endsOn: '2027-01-05', endsAfter: '10' });
  });
  it('is unchanged until the days, weeks or end change', () => {
    const base = repeatFromSchedule(schedule);
    expect(repeatChanged({ ...base, weekdays: [4, 2] }, base)).toBe(false);
    expect(repeatChanged({ ...base, endsAfter: '3' }, base)).toBe(false);
    expect(repeatChanged({ ...base, weekdays: [2] }, base)).toBe(true);
    expect(repeatChanged({ ...base, everyWeeks: '1' }, base)).toBe(true);
    expect(repeatChanged({ ...base, ends: 'never' }, base)).toBe(true);
  });
});

describe('ticket prices for the sessions to come', () => {
  it('sends names trimmed and quantities as a number or no limit', () => {
    expect(toScheduleTiers([
      { key: 'a', name: ' Standard ', price: 1500, quantity: '', unlimited: true, eligibility: 'all', sold: 0 },
      { key: 'b', id: 'x', name: 'Members', price: 1000, quantity: '12', unlimited: false, eligibility: 'members_only', sold: 3 },
    ])).toEqual([
      { name: 'Standard', price: 1500, quantity_available: null, eligibility_type: 'all' },
      { name: 'Members', price: 1000, quantity_available: 12, eligibility_type: 'members_only' },
    ]);
  });
});
