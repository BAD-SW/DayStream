import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { applyDisplayFormats } from '../../utils/displayFormats';
import type { Clash } from '../../api/events';
import {
  changedGroups, checkInState, clashMessage, diffInput, errorText, fitToRoom, fromWallMinutes, roomLimit, shiftEnd, tierQuantity, wallMinutes,
} from './eventHelpers';

describe('check-in rule (criterion 8)', () => {
  it('starts on when registration is required, off when it is not', () => {
    expect(checkInState(true, true, null)).toEqual({ value: true, locked: false });
    expect(checkInState(false, true, null)).toEqual({ value: false, locked: false });
  });
  it('keeps what the person chose while the event is free', () => {
    expect(checkInState(true, true, false)).toEqual({ value: false, locked: false });
    expect(checkInState(false, true, true)).toEqual({ value: true, locked: false });
  });
  it('is on and locked while the event is paid, whatever was chosen', () => {
    expect(checkInState(false, false, false)).toEqual({ value: true, locked: true });
    expect(checkInState(true, false, null)).toEqual({ value: true, locked: true });
  });
});

describe('clash wording (criterion 14)', () => {
  beforeEach(() => applyDisplayFormats({ time: '24' }));
  afterEach(() => applyDisplayFormats(null));
  const staff = { type: 'staff', id: 'u1', name: 'Anna' } as const;
  const room = { type: 'resource', id: 'r1', name: 'Studio room' } as const;
  const at = (start: string, end: string) => ({ start_time: start, end_time: end });

  it('says who is busy with what and when, in the business time zone', () => {
    const c: Clash = { kind: 'appointment', who: staff, what: 'Massage', ...at('2026-12-05T15:00:00Z', '2026-12-05T16:00:00Z') };
    expect(clashMessage(c, 'America/New_York', 'x')).toEqual({ key: 'clash.staffAppointment', values: { who: 'Anna', what: 'Massage', when: '10:00–11:00' } });
  });
  it('picks the wording for a resource taken by an event', () => {
    const c: Clash = { kind: 'event', who: room, what: 'Yoga', ...at('2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z') };
    const m = clashMessage(c, 'UTC', 'x');
    expect(m.key).toBe('clash.resourceEvent');
    expect(m.values).toMatchObject({ who: 'Studio room', what: 'Yoga', when: '10:00–11:00' });
  });
  it('covers a staff member in another event and a clash with no one named', () => {
    expect(clashMessage({ kind: 'event', who: staff, what: 'Yoga', ...at('2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z') }, 'UTC', 'x').key).toBe('clash.staffEvent');
    expect(clashMessage({ kind: 'appointment', who: null, what: null, ...at('2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z') }, 'UTC', 'another booking'))
      .toEqual({ key: 'clash.appointment', values: { who: '', what: 'another booking', when: '10:00–11:00' } });
  });
  it('says the location is closed, with no times', () => {
    const m = clashMessage({ kind: 'closed', who: null, what: null, start_time: null, end_time: null }, 'UTC', 'x');
    expect(m.key).toBe('clash.closed');
    expect(m.values.when).toBe('');
  });
  it('adds the day when the clash is on another day than the event', () => {
    const c: Clash = { kind: 'appointment', who: staff, what: 'Massage', ...at('2026-12-06T10:00:00Z', '2026-12-06T11:00:00Z') };
    expect(clashMessage(c, 'UTC', 'x', '2026-12-05', (d) => `day ${d}`).values.when).toBe('day 2026-12-06 10:00–11:00');
  });
});

describe('event times', () => {
  it('counts wall-clock minutes and converts back, across midnight', () => {
    expect(fromWallMinutes(wallMinutes('2026-12-05', '23:30') + 60)).toEqual({ date: '2026-12-06', time: '00:30' });
  });
  it('keeps the length when the start moves', () => {
    const end = shiftEnd({ date: '2026-12-05', time: '10:00' }, { date: '2026-12-05', time: '11:30' }, { date: '2026-12-07', time: '14:00' });
    expect(end).toEqual({ date: '2026-12-07', time: '15:30' });
  });
});

describe('saving', () => {
  it('sends only the fields that changed', () => {
    expect(diffInput({ title: 'A', capacity: 10, staff: [{ user_id: 'u1' }] }, { title: 'B', capacity: 10, staff: [{ user_id: 'u1' }] })).toEqual({ title: 'B' });
    expect(diffInput({ capacity: 10 }, { capacity: null })).toEqual({ capacity: null });
  });
  it('turns a ticket quantity into a number or no limit', () => {
    expect(tierQuantity({ quantity: '12', unlimited: false })).toBe(12);
    expect(tierQuantity({ quantity: '12', unlimited: true })).toBeNull();
    expect(tierQuantity({ quantity: 'abc', unlimited: false })).toBeNull();
  });
  it('reads the server message out of an error, else the fallback', () => {
    expect(errorText({ response: { data: { error: 'Nope' } } }, 'fallback')).toBe('Nope');
    expect(errorText({ response: { data: { error: { message: 'Deep' } } } }, 'fallback')).toBe('Deep');
    expect(errorText({}, 'fallback')).toBe('fallback');
  });
});

describe('history', () => {
  it('groups the fields of an update in plain words and leaves out the clashes', () => {
    expect(changedGroups({ start_time: 'a', end_time: 'b', title: 'x', location_id: 'l', clashes: [] })).toEqual(['when', 'title', 'place']);
    expect(changedGroups(null)).toEqual([]);
  });
});

describe('roomLimit and fitToRoom', () => {
  const rooms = [{ id: 'gym', name: 'Gym', capacity: 10 }, { id: 'speaker', name: 'Speaker', capacity: 1 }];
  it('is the resource that holds the most, and none outside or without resources', () => {
    expect(roomLimit(rooms, ['gym', 'speaker'], false)).toEqual({ capacity: 10, name: 'Gym' });
    expect(roomLimit(rooms, ['speaker'], false)).toEqual({ capacity: 1, name: 'Speaker' });
    expect(roomLimit(rooms, [], false)).toBeNull();
    expect(roomLimit(rooms, ['gym'], true)).toBeNull();
  });
  it('turns no limit, nothing or too many into what the room holds, and keeps a smaller number', () => {
    const gym = { capacity: 10, name: 'Gym' };
    expect(fitToRoom('', true, gym)).toEqual({ capacity: '10', noLimit: false });
    expect(fitToRoom('35', false, gym)).toEqual({ capacity: '10', noLimit: false });
    expect(fitToRoom('', false, gym)).toEqual({ capacity: '10', noLimit: false });
    expect(fitToRoom('8', false, gym)).toEqual({ capacity: '8', noLimit: false });
    expect(fitToRoom('35', false, null)).toEqual({ capacity: '35', noLimit: false });
    expect(fitToRoom('', true, null)).toEqual({ capacity: '', noLimit: true });
  });
});
