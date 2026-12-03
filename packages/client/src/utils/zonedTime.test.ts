import { afterEach, describe, expect, it, vi } from 'vitest';
import { daysAgo, rememberBusinessTimezone, todayIn } from './zonedTime';

// "Today" is the business's day, not UTC's: at 19:05 in New York on 2 Dec it is already 3 Dec in UTC.

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

describe('todayIn', () => {
  it('is the day where the business is', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-03T00:05:00Z'));
    expect(todayIn('America/New_York')).toBe('2026-12-02');
    expect(todayIn('Europe/Madrid')).toBe('2026-12-03');
    expect(daysAgo(1, 'America/New_York')).toBe('2026-12-01');
  });

  it('uses the business time zone kept on this device when none is given', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-03T00:05:00Z'));
    localStorage.setItem('business_id', 'biz-1');
    rememberBusinessTimezone('biz-1', 'America/New_York');
    expect(todayIn()).toBe('2026-12-02');
    // Another business on the same device has its own.
    localStorage.setItem('business_id', 'biz-2');
    rememberBusinessTimezone('biz-2', 'Asia/Tokyo');
    expect(todayIn()).toBe('2026-12-03');
  });

  it('falls back to this computer’s date, never UTC’s, when the time zone is not known', () => {
    expect(todayIn()).toBe(new Date().toLocaleDateString('en-CA'));
  });
});
