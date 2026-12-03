import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import i18n from '../src/i18n';
import type { CalendarEvent } from '../src/api/events';

vi.mock('../src/api/bookings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/bookings')>();
  return { ...actual, getCalendar: vi.fn(), getBookingFilters: vi.fn() };
});
import * as bookingsApi from '../src/api/bookings';
import {
  BookingCalendar, QuickFilterBar, TimeGrid, NewChoiceMenu, buildServiceColorMap,
  EVENT_FILTER_ALL, eventCategoryPills, eventCountText, eventLabel, eventsForStaff, eventsOnDay,
  isEventVisible, stripEvents, toggleEventCategory,
} from '../src/pages/BookingCalendar';

const tr = (k: string, o?: Record<string, unknown>) => i18n.t(`calendar:${k}`, o) as string;

const ev = (o: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', title: 'Sound bath', status: 'published', start_time: '2099-03-10T10:00:00.000Z', end_time: '2099-03-10T11:00:00.000Z',
  category_id: 'c1', category_name: 'Workshops', category_colour: '#336699',
  place_kind: 'location', location_id: 'l1', location_name: 'Studio', staff: [{ user_id: 's1', name: 'Sam', role: 'host' }], resources: [],
  capacity: 12, registered: 5, checked_in: 0, headcount: null, registration_required: true, check_in_required: false, is_free: true, ...o,
});

describe('event helpers', () => {
  it('labels with registered / capacity, no limit, or the headcount', () => {
    expect(eventCountText(ev(), tr)).toBe('5 / 12');
    expect(eventCountText(ev({ capacity: null }), tr)).toBe('5 · no limit');
    expect(eventCountText(ev({ registration_required: false, headcount: 7 }), tr)).toBe('7 here');
    expect(eventCountText(ev({ registration_required: false, headcount: null }), tr)).toBe('');
    expect(eventLabel(ev(), tr)).toBe('Sound bath · 5 / 12');
    expect(eventLabel(ev({ registration_required: false }), tr)).toBe('Sound bath');
  });

  it('puts an event in the column of each assigned staff member', () => {
    const two = ev({ id: 'e2', staff: [{ user_id: 's1', name: null, role: 'host' }, { user_id: 's2', name: null, role: 'host' }] });
    const events = [ev(), two, ev({ id: 'e3', staff: [] })];
    expect(eventsForStaff(events, 's1').map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(eventsForStaff(events, 's2').map((e) => e.id)).toEqual(['e2']);
  });

  it('the strip holds events without staff and, when asked, events whose staff have no column', () => {
    const events = [ev(), ev({ id: 'e2', staff: [] }), ev({ id: 'e3', staff: [{ user_id: 'off', name: null, role: 'host' }] })];
    expect(stripEvents(events, null).map((e) => e.id)).toEqual(['e2']);
    expect(stripEvents(events, new Set(['s1'])).map((e) => e.id)).toEqual(['e2', 'e3']);
  });

  it('takes the events starting on a business day', () => {
    const events = [ev(), ev({ id: 'late', start_time: '2099-03-10T23:30:00.000Z' })];
    expect(eventsOnDay(events, '2099-03-10', 'UTC').map((e) => e.id)).toEqual(['e1', 'late']);
    // in Auckland (UTC+13 in March 2099) the late one is already the next day
    expect(eventsOnDay(events, '2099-03-10', 'Pacific/Auckland').map((e) => e.id)).toEqual(['e1']);
    expect(eventsOnDay(events, '2099-03-11', 'Pacific/Auckland').map((e) => e.id)).toEqual(['late']);
  });

  it('builds one pill per category present, No category last, and filters by them', () => {
    const events = [ev(), ev({ id: 'b', category_id: 'c2', category_name: 'Classes' }), ev({ id: 'n', category_id: null, category_name: null }), ev({ id: 'd' })];
    expect(eventCategoryPills(events)).toEqual([{ key: 'c2', name: 'Classes' }, { key: 'c1', name: 'Workshops' }, { key: 'none', name: null }]);
    expect(events.every((e) => isEventVisible(e, EVENT_FILTER_ALL))).toBe(true);
    const f = toggleEventCategory(EVENT_FILTER_ALL, 'c1');
    expect(events.filter((e) => isEventVisible(e, f)).map((e) => e.id)).toEqual(['b', 'n']);
    expect(isEventVisible(ev({ category_id: null }), toggleEventCategory(EVENT_FILTER_ALL, 'none'))).toBe(false);
    expect(isEventVisible(ev(), { ...EVENT_FILTER_ALL, all: false })).toBe(false);
    expect(toggleEventCategory(f, 'c1').hiddenCategories.size).toBe(0);
  });
});

describe('event pills', () => {
  it('shows Events and the categories, and reports toggles', () => {
    const onEventFilter = vi.fn();
    const events = [ev(), ev({ id: 'n', category_id: null, category_name: null })];
    render(<QuickFilterBar services={[]} selected="all" onChange={() => {}} colorMap={new Map()} events={events} eventFilter={EVENT_FILTER_ALL} onEventFilter={onEventFilter} />);
    expect(screen.getByTestId('events-pill')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Workshops' }));
    expect(onEventFilter).toHaveBeenLastCalledWith(expect.objectContaining({ all: true, hiddenCategories: new Set(['c1']) }));
    expect(screen.getByRole('button', { name: 'No category' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('events-pill'));
    expect(onEventFilter).toHaveBeenLastCalledWith(expect.objectContaining({ all: false }));
  });

  it('keeps service pills as they were and shows no event pills without events', () => {
    const services = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }];
    render(<QuickFilterBar services={services} selected="all" onChange={() => {}} colorMap={buildServiceColorMap(services)} events={[]} eventFilter={EVENT_FILTER_ALL} onEventFilter={() => {}} />);
    expect(screen.queryByTestId('events-pill')).toBeNull();
    expect(screen.getByText('Alpha')).toBeInTheDocument();
  });

  it('with Events off the category pills are gone', () => {
    render(<QuickFilterBar services={[]} selected="all" onChange={() => {}} colorMap={new Map()} events={[ev()]} eventFilter={{ ...EVENT_FILTER_ALL, all: false }} onEventFilter={() => {}} />);
    expect(screen.getByTestId('events-pill')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: 'Workshops' })).toBeNull();
  });
});

describe('TimeGrid with events', () => {
  const col = (o: object) => ({ key: 'k', date: '2099-03-10', header: 'H', bookings: [], onNew: () => {}, label: () => '', ...o });
  const grid = (columns: object[], onEventClick = vi.fn(), stripSpan = false) => render(
    <TimeGrid hourRange={{ start: 8, end: 21 }} timezone="UTC" columns={columns as never} dayHours={{}} colorMap={new Map()} onBookingClick={() => {}} onEventClick={onEventClick} stripSpan={stripSpan} ghost={null} />,
  );

  it('draws an event box with its title, count and category colour, and opens it', () => {
    const onEventClick = vi.fn();
    grid([col({ events: [ev()] })], onEventClick);
    const box = screen.getByTestId('calendar-event');
    expect(box).toHaveTextContent('Sound bath · 5 / 12');
    expect(box.style.getPropertyValue('--sc')).toBe('#336699');
    expect(box).toHaveAttribute('aria-label', expect.stringContaining('Event: Sound bath'));
    fireEvent.click(box);
    expect(onEventClick).toHaveBeenCalledWith('e1');
  });

  it('falls back to the neutral colour without a category colour', () => {
    grid([col({ events: [ev({ category_colour: null })] })]);
    expect(screen.getByTestId('calendar-event').style.getPropertyValue('--sc')).toBe('var(--idle)');
  });

  it('puts overlapping events side by side in the same column', () => {
    grid([col({ events: [ev(), ev({ id: 'e2', title: 'Other' })] })]);
    const [a, b] = screen.getAllByTestId('calendar-event');
    expect(a.style.width).toBe(b.style.width);
    expect(a.style.left).not.toBe(b.style.left);
  });

  it('shows the strip above the grid, once across a Day and per column in a Week', () => {
    const chip = ev({ id: 's', title: 'Open house', staff: [] });
    const { unmount } = grid([col({ key: 'a', strip: [chip] }), col({ key: 'b' })], vi.fn(), true);
    expect(screen.getAllByTestId('event-chip')).toHaveLength(1);
    expect(within(screen.getByTestId('event-chip')).getByText('Open house', { exact: false })).toBeInTheDocument();
    unmount();
    grid([col({ key: 'a', strip: [chip] }), col({ key: 'b', strip: [chip] })]);
    expect(screen.getAllByTestId('event-chip')).toHaveLength(2);
  });

  it('has no strip row without strip events', () => {
    grid([col({})]);
    expect(screen.queryByTestId('event-chip')).toBeNull();
  });
});

describe('NewChoiceMenu', () => {
  it('offers both choices, focuses the first, closes on Escape', () => {
    const onAppointment = vi.fn(); const onEvent = vi.fn(); const onClose = vi.fn();
    render(<NewChoiceMenu draft={{ x: 10, y: 10 }} onAppointment={onAppointment} onEvent={onEvent} onClose={onClose} />);
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['New appointment', 'New event']);
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();
    fireEvent.click(items[1]);
    expect(onEvent).toHaveBeenCalled();
    fireEvent.keyDown(items[1], { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('BookingCalendar page with events', () => {
  const Where = () => { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; };
  const staffDay = {
    view: 'day', date: '2099-03-10', start_date: '2099-03-10', end_date: '2099-03-10', bookings: [],
    day_staff: [{ id: 's1', name: 'Sam', service_ids: [] }, { id: 's2', name: 'Alex', service_ids: [] }],
    day_hours: {}, day_services: [], slot_capacity: {},
    events: [ev(), ev({ id: 'free', title: 'Open house', staff: [], start_time: '2099-03-10T12:00:00.000Z', end_time: '2099-03-10T13:00:00.000Z' })],
  };
  const page = (search: string) => render(
    <MemoryRouter initialEntries={[`/bookings/calendar${search}`]}>
      <Routes><Route path="/bookings/calendar" element={<BookingCalendar />} /><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  );

  beforeEach(() => {
    localStorage.setItem('business_id', 'b1');
    vi.mocked(bookingsApi.getBookingFilters).mockResolvedValue({ timezone: 'UTC', services: [], locations: [], location_hours: [] } as never);
    vi.mocked(bookingsApi.getCalendar).mockResolvedValue(staffDay as never);
  });

  it('Day by staff: the event is in its staff column and the staffless one in the strip', async () => {
    page('?date=2099-03-10&view=day&by=staff');
    const box = await screen.findByTestId('calendar-event');
    expect(box).toHaveTextContent('Sound bath');
    expect(box.closest('[data-col]')).toHaveAttribute('data-col', 'st:s1');
    expect(screen.getByTestId('event-chip')).toHaveTextContent('Open house');
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('/bookings/events/e1?return='));
  });

  it('hiding events with the Events pill removes the boxes and the strip', async () => {
    page('?date=2099-03-10&view=day&by=staff');
    await screen.findByTestId('calendar-event');
    fireEvent.click(screen.getByTestId('events-pill'));
    expect(screen.queryByTestId('calendar-event')).toBeNull();
    expect(screen.queryByTestId('event-chip')).toBeNull();
  });

  it('New event in the toolbar opens the new event window for the shown day, returning here', async () => {
    page('?date=2099-03-10&view=day&by=staff');
    await screen.findByTestId('calendar-event');
    fireEvent.click(screen.getByRole('button', { name: 'New event' }));
    const where = (await screen.findByTestId('where')).textContent || '';
    expect(where).toContain('/bookings/events/new?');
    expect(where).toContain('date=2099-03-10');
    expect(decodeURIComponent(where)).toContain('return=/bookings/calendar?date=2099-03-10&view=day&by=staff');
  });

  it('"+" in a staff column asks, and New event carries the time and the staff member', async () => {
    page('?date=2099-03-10&view=day&by=staff');
    await screen.findByTestId('calendar-event');
    const cell = document.querySelector('[data-col="st:s2"][data-m="540"]') as HTMLElement;
    fireEvent.click(cell.querySelector('button.cnew') as HTMLElement);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New event' }));
    const where = (await screen.findByTestId('where')).textContent || '';
    expect(where).toContain('date=2099-03-10');
    expect(where).toContain('time=09%3A00');
    expect(where).toContain('staff=s2');
  });

  it('Day by service has an Events column holding the day\'s events, no strip', async () => {
    vi.mocked(bookingsApi.getCalendar).mockResolvedValue({ ...staffDay, day_services: [] } as never);
    page('?date=2099-03-10&view=day&by=service');
    const boxes = await screen.findAllByTestId('calendar-event');
    expect(boxes).toHaveLength(2);
    for (const b of boxes) expect(b.closest('[data-col]')).toHaveAttribute('data-col', 'events');
    expect(screen.queryByTestId('event-chip')).toBeNull();
  });

  it('Week: staffless events are chips in the strip, others boxes', async () => {
    vi.mocked(bookingsApi.getCalendar).mockResolvedValue({ ...staffDay, view: 'week' } as never);
    page('?date=2099-03-10&view=week');
    expect(await screen.findByTestId('calendar-event')).toHaveTextContent('Sound bath');
    expect(screen.getByTestId('event-chip')).toHaveTextContent('Open house');
  });

  it('Month: an event chip opens its window', async () => {
    vi.mocked(bookingsApi.getCalendar).mockResolvedValue({ ...staffDay, view: 'month', days: [], capacity_days: {}, services: [] } as never);
    page('?date=2099-03-10&view=month');
    const chip = (await screen.findAllByTestId('month-event'))[0];
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('/bookings/events/'));
  });
});
