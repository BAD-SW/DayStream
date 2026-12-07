import { describe, expect, it } from 'vitest';
import { eventMatchesFilters } from '../src/pages/Bookings';
import type { Event } from '../src/api/events';

// Events in the Bookings list (spec 51, gap 6): the list's date and staff filters apply to events;
// a filter on what only appointments have leaves events out.

const event = (over: Partial<Event> = {}): Event => ({
  id: 'e1', tenant_id: 't', business_id: 'b', title: 'Yoga', slug: 'yoga', description: null,
  category_id: null, category_name: null, category_colour: null,
  start_time: '2026-12-02T19:00:00Z', end_time: '2026-12-02T20:00:00Z',
  place_kind: 'location', location_id: 'l', location_name: 'Studio', place_name: null, place_address: null,
  capacity: 12, registration_required: true, check_in_required: true, is_free: true, headcount: null,
  status: 'published', tax_category_id: null, cover_image_path: null, tags: null, cancellation_policy: null,
  deleted_at: null, change_refund_until: null, registered: 3, registrations_count: 3, checked_in: 0, waiting: 0,
  staff: [{ user_id: 'anna', role: 'lead', name: 'Anna' }], resources: [],
  schedule_id: null, occurs_on: null, changed_from_schedule: false, ...over,
});

describe('eventMatchesFilters', () => {
  it('shows events when nothing is filtered', () => {
    expect(eventMatchesFilters(event(), {}, 'UTC')).toBe(true);
  });

  it('applies the staff filter, with "no staff" for events nobody leads', () => {
    expect(eventMatchesFilters(event(), { staff_first_name: { values: ['anna'] } }, 'UTC')).toBe(true);
    expect(eventMatchesFilters(event(), { staff_first_name: { values: ['ben'] } }, 'UTC')).toBe(false);
    expect(eventMatchesFilters(event({ staff: [] }), { staff_first_name: { values: [''] } }, 'UTC')).toBe(true);
  });

  it('applies the date filter on the business day', () => {
    expect(eventMatchesFilters(event(), { start_time: { from: '2026-12-02', to: '2026-12-02' } }, 'UTC')).toBe(true);
    expect(eventMatchesFilters(event(), { start_time: { from: '2026-12-03' } }, 'UTC')).toBe(false);
    // 19:00 UTC on 2 Dec is still 2 Dec in New York, and 3 Dec in Tokyo.
    expect(eventMatchesFilters(event(), { start_time: { to: '2026-12-02' } }, 'Asia/Tokyo')).toBe(false);
  });

  it('leaves events out when filtering on appointment-only columns', () => {
    expect(eventMatchesFilters(event(), { service_name: { values: ['svc'] } }, 'UTC')).toBe(false);
    expect(eventMatchesFilters(event(), { customer_first_name: { contains: 'ann' } }, 'UTC')).toBe(false);
    expect(eventMatchesFilters(event(), { status: { values: ['confirmed'] } }, 'UTC')).toBe(false);
    expect(eventMatchesFilters(event(), { status: { values: [] } }, 'UTC')).toBe(true);
  });
});
