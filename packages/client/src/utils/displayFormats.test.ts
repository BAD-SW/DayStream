import { afterEach, describe, expect, it } from 'vitest';
import { applyDisplayFormats, weekStartOf, weekdayOrder, localeWeekStart, localeDateOrder, localeUses12Hour } from './displayFormats';
import { formatClock, formatClockMinutes, formatDay, formatDateTime, formatTime } from './format';
import { normaliseTime } from '../design-system/components/forms/QuarterTimeInput';
import { parseDate, showDate } from '../design-system/components/forms/DateInput';

// The tests run in en-US (jsdom's navigator.language): 12-hour, month/day/year, Sunday first.
afterEach(() => applyDisplayFormats(null));

describe('Automatic follows the language and region', () => {
  it('reads the locale', () => {
    expect(localeUses12Hour('en-US')).toBe(true);
    expect(localeUses12Hour('en-GB')).toBe(false);
    expect(localeDateOrder('en-US')).toBe('mdy');
    expect(localeDateOrder('es-ES')).toBe('dmy');
    expect(localeDateOrder('en-CA')).toBe('ymd');
    expect(localeWeekStart('en-US')).toBe(0);
    expect(localeWeekStart('es-ES')).toBe(1);
  });
});

describe('The clock', () => {
  it('shows times in the chosen clock', () => {
    applyDisplayFormats({ time: '24' });
    expect(formatClock('14:30')).toBe('14:30');
    expect(formatClockMinutes(9 * 60)).toBe('09:00');
    expect(formatTime('2026-11-24T14:30:00Z', 'UTC')).toBe('14:30');
    applyDisplayFormats({ time: '12' });
    expect(formatClock('14:30')).toBe('2:30 PM');
    expect(formatClock('14:00', { short: true })).toBe('2 PM');
    expect(formatTime('2026-11-24T14:30:00Z', 'UTC', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).toMatch(/02:30\sPM/);
  });

  it('reads typed times with or without am/pm', () => {
    expect(normaliseTime('2:30 pm')).toBe('14:30');
    expect(normaliseTime('230p')).toBe('14:30');
    expect(normaliseTime('12 am')).toBe('00:00');
    expect(normaliseTime('12:15 p.m.')).toBe('12:15');
    expect(normaliseTime('2:30 p. m.')).toBe('14:30');
    expect(normaliseTime('14:30')).toBe('14:30');
    expect(normaliseTime('13 pm')).toBeNull();
    expect(normaliseTime('ap')).toBeNull();
  });
});

describe('The date order', () => {
  it('shows and reads dates in the chosen order', () => {
    expect(showDate('2026-11-24', 'dmy')).toBe('24/11/2026');
    expect(showDate('2026-11-24', 'mdy')).toBe('11/24/2026');
    expect(showDate('2026-11-24', 'ymd')).toBe('2026-11-24');
    expect(parseDate('24/11/2026', 'dmy')).toBe('2026-11-24');
    expect(parseDate('24.11.26', 'dmy')).toBe('2026-11-24');
    expect(parseDate('11/24/2026', 'mdy')).toBe('2026-11-24');
    expect(parseDate('24112026', 'dmy')).toBe('2026-11-24');
    expect(parseDate('2026-11-24', 'dmy')).toBe('2026-11-24');
    expect(parseDate('31/02/2026', 'dmy')).toBeNull();
    expect(parseDate('24/11', 'dmy')).toBeNull();
  });

  it('formats dates in the chosen order, keeping the locale wording when it already matches', () => {
    applyDisplayFormats({ date: 'dmy' });
    expect(formatDay('2026-11-24')).toBe('24/11/2026');
    expect(formatDay('2026-11-24', { day: 'numeric', month: 'short', year: 'numeric' })).toBe('24 Nov 2026');
    expect(formatDay('2026-11-24', { weekday: 'short', day: 'numeric', month: 'short' })).toBe('Tue, 24 Nov');
    expect(formatDay('2026-11-24', { month: 'long', year: 'numeric' })).toBe('November 2026');
    applyDisplayFormats({ date: 'ymd', time: '24' });
    expect(formatDateTime('2026-11-24T14:30:00Z', 'UTC')).toBe('2026 Nov 24, 14:30');
    applyDisplayFormats({ date: 'mdy' });
    expect(formatDay('2026-11-24', { day: 'numeric', month: 'short', year: 'numeric' })).toBe('Nov 24, 2026');
  });
});

describe('The first day of the week', () => {
  it('starts weeks on the chosen day', () => {
    expect(weekStartOf('2026-11-25', 1)).toBe('2026-11-23');
    expect(weekStartOf('2026-11-25', 0)).toBe('2026-11-22');
    expect(weekStartOf('2026-11-25', 6)).toBe('2026-11-21');
    expect(weekdayOrder(1)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    applyDisplayFormats({ week_start: 6 });
    expect(weekStartOf('2026-11-25')).toBe('2026-11-21');
  });
});
