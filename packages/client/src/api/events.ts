import { apiClient } from './client';
import type { PaymentRule } from './services';
import type { NoShowPreview, NoShowFeeOutcome } from './bookings';

// Events of a business (spec 51, gap 6): on the Bookings calendar beside appointments, each set up on
// its own (staff, place or resources, capacity or no limit, registration, check-in, free or paid).
// The apiClient adds the active business_id to every call.

export type PlaceKind = 'location' | 'outside';
export type EventStatus = 'draft' | 'published' | 'cancelled' | 'completed';

export interface EventStaff { user_id: string; role: 'lead' | 'assistant'; name: string | null }
export interface EventResource { resource_id: string; name: string }

export interface Event {
  id: string; tenant_id: string; business_id: string;
  title: string; slug: string; description: string | null;
  category_id: string | null; category_name: string | null; category_colour: string | null;
  start_time: string; end_time: string;
  place_kind: PlaceKind; location_id: string | null; location_name: string | null;
  place_name: string | null; place_address: string | null;
  /** null: no limit on the number of people. */
  capacity: number | null;
  registration_required: boolean; check_in_required: boolean; is_free: boolean;
  /** The registration fee per person, in cents; null for a free event. */
  fee_cents: number | null;
  who_can_register: WhoCanRegister;
  /** Hours a waiting-list offer holds the place on a paid event (never past the start). */
  offer_hold_hours: number;
  /** The Reservation Payment Rule of a paid event: what registering asks of the customer's card. */
  payment_rule: PaymentRule;
  /** Late-cancel fee (cents) and from how many hours before the start it applies; no-show fee (cents). Null: none. */
  late_cancel_fee_cents: number | null; late_cancel_hours: number | null; no_show_fee_cents: number | null;
  /** People counted at an event without registration. */
  headcount: number | null;
  status: EventStatus;
  tax_category_id: string | null; cover_image_path: string | null; tags: string[] | null;
  cancellation_policy: string | null;
  /** Set while the event is deleted (archived); it can be restored. */
  deleted_at: string | null;
  /** After a date, time or place change with people registered: they may cancel for a full refund until then. */
  change_refund_until: string | null;
  registered: number; registrations_count: number; checked_in: number; waiting: number;
  staff: EventStaff[]; resources: EventResource[];
  /** A repeating event's session: its schedule and the schedule's date it is for; null for a single event. */
  schedule_id: string | null; occurs_on: string | null;
  /** Changed, cancelled or deleted on its own: later schedule changes leave it. */
  changed_from_schedule: boolean;
}

export type { PaymentRule };

/** Who may register themselves: everyone, members (an active membership at the business), or first-time customers. */
export type WhoCanRegister = 'everyone' | 'members' | 'first_time';

/** What an event clashes with (a warning; the event is saved anyway). */
export interface Clash {
  kind: 'appointment' | 'event' | 'closed';
  who: { type: 'staff' | 'resource'; id: string; name: string } | null;
  what: string | null; start_time: string | null; end_time: string | null;
  booking_id?: string; event_id?: string;
}

/** A date, time or place change with people registered (decision 14). */
export interface MaterialChange { registrations: number; refund_until: string; refund_days: number }

/** The result of saving an event: the event, what it clashes with and, after a material change, the notice to offer. */
export interface SavedEvent extends Event { clashes: Clash[]; material_change?: MaterialChange }

export interface EventInput {
  title?: string; description?: string | null; category_id?: string | null;
  start_time?: string; end_time?: string;
  place_kind?: PlaceKind; location_id?: string | null; place_name?: string | null; place_address?: string | null;
  capacity?: number | null; registration_required?: boolean; check_in_required?: boolean; is_free?: boolean;
  fee_cents?: number | null; who_can_register?: WhoCanRegister; offer_hold_hours?: number; payment_rule?: PaymentRule;
  late_cancel_fee_cents?: number | null; late_cancel_hours?: number | null; no_show_fee_cents?: number | null;
  tax_category_id?: string | null; cover_image_path?: string | null; tags?: string[] | null; cancellation_policy?: string | null;
  staff?: Array<{ user_id: string; role?: 'lead' | 'assistant' }>;
  resource_ids?: string[];
}

export interface EventListParams {
  category_id?: string; status?: string; from?: string; to?: string; search?: string; staff_id?: string;
  deleted?: boolean; page?: number; limit?: number;
}
export interface ListMeta { page: number; limit: number; total: number }

export async function getEvents(params?: EventListParams): Promise<{ data: Event[]; meta: ListMeta }> {
  const res = await apiClient.get('/v1/events', { params });
  return { data: res.data.data, meta: res.data.meta };
}
export async function getEvent(id: string): Promise<Event> {
  const res = await apiClient.get(`/v1/events/${id}`); return res.data.data;
}
export async function createEvent(data: EventInput): Promise<SavedEvent> {
  const res = await apiClient.post('/v1/events', data); return res.data.data;
}
export async function updateEvent(id: string, data: EventInput): Promise<SavedEvent> {
  const res = await apiClient.put(`/v1/events/${id}`, data); return res.data.data;
}

// ── Repeating events (spec 51, gap 6, stage 2) ───────────────────────────────

/** "This session" or "this and later sessions" of a repeating event. */
export type Scope = 'this' | 'later';
export type Ends = 'never' | 'on' | 'after';
export interface RepeatInput {
  /** 0 Sunday … 6 Saturday */
  weekdays: number[];
  /** 1 = every week */
  every_weeks?: number;
  ends: Ends;
  ends_on?: string | null;
  ends_after?: number | null;
}
export interface ScheduleSession {
  id: string; occurs_on: string; start_time: string; end_time: string; status: EventStatus;
  changed_from_schedule: boolean; deleted: boolean; registered: number;
}
export interface Schedule {
  id: string; business_id: string;
  weekdays: number[]; every_weeks: number; starts_on: string; ends: Ends; ends_on: string | null; ends_after: number | null;
  /** "HH:MM" in the business's time zone */
  start_time: string; duration_minutes: number;
  made_until: string | null; publish: boolean; status: 'active' | 'ended' | 'cancelled';
  sessions: ScheduleSession[];
}
export interface SessionClashes { event_id: string; occurs_on: string; clashes: Clash[] }
export interface SessionPreview { occurs_on: string; start_time: string; end_time: string; clashes: Clash[] }

/** The sessions a repeat would make in the next 12 weeks, each with its clash warnings (more: there are more after). */
export async function previewSchedule(data: {
  event: EventInput & { start_time: string; end_time: string }; repeat: RepeatInput;
  exclude_schedule_id?: string | null; exclude_event_id?: string | null;
}): Promise<{ sessions: SessionPreview[]; more: boolean }> {
  const res = await apiClient.post('/v1/events/schedules/preview', data); return res.data.data;
}
/** Make a saved event repeat (it becomes the first session; its registration fee is copied), or repeat the details given. */
export async function createSchedule(data: { from_event_id: string; repeat: RepeatInput } | { event: EventInput; repeat: RepeatInput }): Promise<{
  schedule: Schedule; first_event_id: string | null; clashes: SessionClashes[];
}> {
  const res = await apiClient.post('/v1/events/schedules', data); return res.data.data;
}
export async function getSchedule(id: string): Promise<Schedule> {
  const res = await apiClient.get(`/v1/events/schedules/${id}`); return res.data.data;
}
/** A session's people to tell after its date, time or place changed (decision 14). */
export interface SessionMaterialChange extends MaterialChange { event_id: string; occurs_on: string | null }
export interface LaterChange {
  /** The session that now stands for the one changed (remade on its new day when it moved). */
  event_id: string | null; event: Event | null; schedule_id: string;
  changed: number; remade: number; removed: number;
  material_changes: SessionMaterialChange[];
  clashes: SessionClashes[];
}
/** Change this session and every later one; `repeat` changes the days of the sessions to come. */
export async function updateLaterSessions(id: string, data: EventInput & { repeat?: RepeatInput }): Promise<LaterChange> {
  const res = await apiClient.put(`/v1/events/${id}`, { ...data, scope: 'later' }); return res.data.data;
}
/** What an event at this time would clash with, before it is saved; `event_id` leaves the event itself out. */
export async function checkClashes(data: {
  start_time: string; end_time: string; staff_ids: string[]; resource_ids: string[];
  location_id?: string | null; event_id?: string | null;
}): Promise<Clash[]> {
  const res = await apiClient.post('/v1/events/check-clashes', data); return res.data.data;
}
export async function setHeadcount(id: string, headcount: number | null): Promise<Event> {
  const res = await apiClient.put(`/v1/events/${id}/headcount`, { headcount }); return res.data.data;
}
export async function publishEvent(id: string, scope: Scope = 'this'): Promise<Event & { published?: number }> {
  const res = await apiClient.put(`/v1/events/${id}/publish`, { scope }); return res.data.data;
}
/** Back to draft, only while nobody is registered or waiting (decision 14). */
export async function unpublishEvent(id: string, scope: Scope = 'this'): Promise<Event & { unpublished?: number; kept?: number }> {
  const res = await apiClient.put(`/v1/events/${id}/unpublish`, { scope }); return res.data.data;
}
/** Cancel the event; for a repeating event, this session or it and every later one (the schedule stops). */
export async function cancelEvent(id: string, scope: Scope = 'this'): Promise<Event & { cancelled?: number }> {
  const res = await apiClient.put(`/v1/events/${id}/cancel`, { scope }); return res.data.data;
}
/** What cancelling the event will do: registrations cancelled, paid registrations refunded (and where to). */
export interface CancelPreview { status: string; registrations: number; waiting: number; paid_registrations: number; refund_amount: number; currency: string; refund_to: 'card' | 'credit'; /** Sessions cancelled (repeating events) */ sessions?: number }
export async function getCancelPreview(id: string, scope: Scope = 'this'): Promise<CancelPreview> {
  const res = await apiClient.get(`/v1/events/${id}/cancel-preview`, { params: { scope } }); return res.data.data;
}
/** Delete = archive (restorable). Refused while the event has registrations or a waiting list. */
export async function deleteEvent(id: string): Promise<Event> {
  const res = await apiClient.delete(`/v1/events/${id}`); return res.data.data;
}
export async function restoreEvent(id: string): Promise<Event> {
  const res = await apiClient.put(`/v1/events/${id}/restore`); return res.data.data;
}

// ── History ──────────────────────────────────────────────────────────────────

export interface EventHistoryEntry {
  id: string; at: string;
  /** event.created, event.updated, event.published, event.unpublished, event.cancelled, event.deleted, event.restored, event.completed */
  action: string;
  /** The staff member; null when the system did it. */
  who: string | null;
  details: (Record<string, unknown> & { clashes?: Clash[] }) | null;
}
export async function getEventHistory(id: string): Promise<EventHistoryEntry[]> {
  const res = await apiClient.get(`/v1/events/${id}/history`); return res.data.data;
}

// ── Categories (Business Setup) ──────────────────────────────────────────────

export interface EventCategory {
  id: string; business_id: string; name: string; description: string | null; colour: string | null;
  display_order: number; status: 'active' | 'archived';
  /** Events in the category (not deleted). */
  events: number;
}
export async function getEventCategories(opts?: { archived?: boolean }): Promise<EventCategory[]> {
  const res = await apiClient.get('/v1/events/categories', { params: opts?.archived ? { archived: 'true' } : undefined });
  return res.data.data;
}
export async function createEventCategory(data: { name: string; description?: string | null; colour?: string | null; display_order?: number }): Promise<EventCategory> {
  const res = await apiClient.post('/v1/events/categories', data); return res.data.data;
}
/** Archive a category with `status: 'archived'`; its events keep it. */
export async function updateEventCategory(id: string, data: { name?: string; description?: string | null; colour?: string | null; display_order?: number; status?: 'active' | 'archived' }): Promise<EventCategory> {
  const res = await apiClient.put(`/v1/events/categories/${id}`, data); return res.data.data;
}

// ── Who's coming ─────────────────────────────────────────────────────────────

export interface Registration {
  id: string; event_id: string; customer_id: string;
  /** The membership that admits the customer (a plan that includes event admission); they do not pay for themselves. */
  member_enrollment_id: string | null;
  /** The event's registration fee per person (cents), the fee's order status and what was paid. */
  fee_cents: number | null; order_status: string | null; amount_paid: number;
  /** The customer's card held for the place (the rule takes a card). */
  payment_method_id: string | null;
  /** A no-show's fee when one applied: charged, unpaid (an open order) or waived. */
  no_show_fee_status: 'charged' | 'unpaid' | 'waived' | null;
  /** The late-cancel fee kept or charged when it was cancelled. */
  late_cancel_fee_cents: number | null;
  status: 'pending' | 'confirmed' | 'cancelled' | 'attended' | 'no_show' | string;
  reference_number: string; group_size: number; pay_at: 'online' | 'reception' | null;
  /** 'door': recorded at the door of an event without registration. */
  source: 'registered' | 'door';
  checked_in_at: string | null; first_name: string | null; last_name: string | null; email: string | null;
}
export async function getRegistrations(eventId: string, params?: { status?: string; page?: number; limit?: number }): Promise<{ data: Registration[]; meta: ListMeta }> {
  const res = await apiClient.get(`/v1/events/${eventId}/registrations`, { params });
  return { data: res.data.data, meta: res.data.meta };
}
/** Staff register a customer of the event's business; 202 with `waitlisted` when the event is full. */
export async function registerForEvent(eventId: string, data: {
  customer_id: string; group_size?: number; source?: 'registered' | 'door';
  /** A saved card of the customer held for the place (the rule takes a card). */
  payment_method_id?: string;
  /** Or a card just captured in the browser (Stripe: { paymentMethodId }; the test processor: {}). */
  card_capture?: Record<string, unknown>;
}): Promise<Registration & { waitlisted?: boolean; position?: number; payment?: OnlinePayment; take_payment?: boolean }> {
  const res = await apiClient.post(`/v1/events/${eventId}/register`, data); return res.data.data;
}
/**
 * Staff cancel a place, as for an appointment: `lateFee` applies the event's late-cancel fee (kept from the refund,
 * or charged when nothing was paid), else waived; `refundTo` where any refund goes (or none; the setting's place by
 * default); `reason` is told to the customer in the cancellation email.
 */
export async function cancelRegistration(registrationId: string, opts: { lateFee?: 'apply' | 'waive'; refundTo?: 'original' | 'account_credit' | 'none'; reason?: string } = {}): Promise<Registration & {
  refund: { amount: number; to: 'card' | 'credit' } | null;
  late_cancel: { kept: number; charged: number; charge_status: 'charged' | 'unpaid' | null } | null;
}> {
  const res = await apiClient.put(`/v1/events/registrations/${registrationId}/cancel`, { late_fee: opts.lateFee ?? 'waive', refund_to: opts.refundTo, reason: opts.reason }); return res.data.data;
}
/** What marking the person a no-show would charge, and to which card (an appointment's preview shape). */
export async function getNoShowPreview(registrationId: string): Promise<NoShowPreview & { can_mark: boolean }> {
  const res = await apiClient.get(`/v1/events/registrations/${registrationId}/no-show-preview`); return res.data.data;
}
/** Mark a person a no-show once the event has ended; `charge`: charge the no-show fee when one applies. */
export async function markNoShow(registrationId: string, charge: boolean): Promise<{ registration_id: string; fee: NoShowFeeOutcome }> {
  const res = await apiClient.put(`/v1/events/registrations/${registrationId}/no-show`, { charge }); return res.data.data;
}
export async function checkInRegistration(registrationId: string): Promise<Registration> {
  const res = await apiClient.put(`/v1/events/registrations/${registrationId}/check-in`); return res.data.data;
}
export async function checkInByReference(eventId: string, referenceNumber: string): Promise<Registration> {
  const res = await apiClient.post(`/v1/events/${eventId}/check-in/qr`, { reference_number: referenceNumber });
  return res.data.data;
}
export async function exportAttendees(eventId: string): Promise<Blob> {
  const res = await apiClient.get(`/v1/events/${eventId}/attendees/export`, { responseType: 'blob' });
  return res.data;
}
/** Reception: open the registration fee's order so it can be paid through Checkout. */
/** `checkIn`: opened from Check in, so paying the fee checks the person in too. */
export async function openRegistrationCheckout(registrationId: string, opts: { checkIn?: boolean } = {}): Promise<{ order_id: string; business_id: string }> {
  const res = await apiClient.post(`/v1/events/registrations/${registrationId}/checkout`, { check_in: opts.checkIn === true });
  return res.data.data;
}

export interface WaitlistEntry {
  id: string; event_id: string; customer_id: string; position: number;
  /** notified: offered a place, held until expires_at. */
  status: 'waiting' | 'notified' | 'confirmed' | 'expired' | 'cancelled' | string;
  group_size: number; notified_at: string | null; expires_at: string | null;
  first_name: string | null; last_name: string | null; email: string | null; created_at: string;
}
export async function getWaitlist(eventId: string): Promise<WaitlistEntry[]> {
  const res = await apiClient.get(`/v1/events/${eventId}/waitlist`); return res.data.data;
}
/** Staff give a waiting person their place now (a fee to pay at reception; a member admitted is confirmed). */
export async function confirmWaitlist(waitlistId: string): Promise<{ registration: Registration }> {
  const res = await apiClient.put(`/v1/events/waitlist/${waitlistId}/confirm`); return res.data.data;
}

// ── Messages and figures ─────────────────────────────────────────────────────

export interface Communication {
  id: string; subject: string; content: string; communication_type: string; recipient_count: number | string; sent_at: string;
}
export async function getCommunications(eventId: string): Promise<Communication[]> {
  const res = await apiClient.get(`/v1/events/${eventId}/communications`); return res.data.data;
}
export async function sendCommunication(eventId: string, data: { subject: string; content: string }): Promise<Communication> {
  const res = await apiClient.post(`/v1/events/${eventId}/communications`, data); return res.data.data;
}
export interface EventReport {
  registrations?: { confirmed?: number; cancelled?: number; total?: number };
  revenue?: number; attendanceRate?: number; capacityUtilization?: number; waitlistSize?: number; cancellationRate?: number;
}
export async function getEventReport(eventId: string): Promise<EventReport> {
  const res = await apiClient.get(`/v1/events/${eventId}/reports`); return res.data.data;
}

// ── Events for customers (THE-20) ────────────────────────────────────────────

export interface CustomerEventSummary {
  id: string; slug: string; title: string; description: string | null;
  start_time: string; end_time: string;
  /** The location's name, or the outside place's. */
  location_name: string | null; place_kind: PlaceKind; place_address: string | null;
  category_name: string | null;
  host_business_id: string | null; host_business_name: string | null; timezone: string; currency: string;
  /** null: no limit. */
  capacity: number | null; places_left: number | null;
  is_free: boolean; registration_required: boolean;
  /** The registration fee per person (cents); null for a free event. */
  fee_cents: number | null;
  who_can_register: WhoCanRegister;
  /** Whether this customer may register themselves, and why not. */
  can_register: boolean; cannot_register_reason: string | null;
  /** Their membership includes event admission: they do not pay for themselves. */
  member_admission: boolean;
  /** What registering asks of their card (paid events). */
  payment_rule: PaymentRule;
  my_status?: 'registered' | 'awaiting_payment' | 'waitlisted' | null;
}
export interface CustomerRegistration {
  id: string; status: string; pay_at: 'online' | 'reception' | null; group_size: number;
  /** Admitted by their membership: they do not pay for themselves. */
  member_admitted: boolean;
  reference_number: string; order_number: string | null; paid: boolean; amount: number;
  awaiting_payment: 'online' | 'reception' | null; hold_expires_at: string | null;
  can_cancel: boolean; cancel_until: string | null; cancel_blocked_reason: string | null; refund_to: 'card' | 'credit' | null;
  /** The late-cancel fee cancelling now would cost (0: none), and from when it applies. */
  late_cancel_fee?: number; late_cancel_from?: string | null;
  /** The event's date, time or place changed: cancelling gives a full refund until cancel_until. */
  changed_event?: boolean;
}
export interface CustomerEventDetail extends CustomerEventSummary {
  status: string; open_for_registration: boolean; is_member: boolean; is_first_time: boolean; tax_rate: number;
  pay_options: { online: boolean; reception: boolean };
  cancellation: { allowed: boolean; hours_before: number | null; refund_to: 'card' | 'credit' };
  my_registrations: CustomerRegistration[];
  /** notified: a place is offered and held until expires_at; registering takes it. */
  my_waitlist: { id: string; status: string; position: number; expires_at: string | null; group_size: number }[];
}
export interface MyEventRow extends Partial<CustomerRegistration> {
  kind: 'registration' | 'waitlist'; id: string; status: string; event_id: string; title: string;
  start_time: string; end_time: string; location_name: string | null; host_business_name: string | null;
  timezone: string; currency: string; event_status: string; upcoming: boolean; position?: number;
}
export interface OnlinePayment {
  order_id: string; provider_reference: string; client_secret: string | null; publishable_key?: string; amount: number; currency: string;
}

export async function getCustomerEvents(): Promise<CustomerEventSummary[]> {
  const res = await apiClient.get('/v1/events/customer/events'); return res.data.data;
}
export async function getCustomerEvent(id: string): Promise<CustomerEventDetail> {
  const res = await apiClient.get(`/v1/events/customer/events/${id}`); return res.data.data;
}
export async function getMyEvents(): Promise<MyEventRow[]> {
  const res = await apiClient.get('/v1/events/customer/my-events'); return res.data.data;
}
export async function payRegistration(registrationId: string, providerReference: string) {
  const res = await apiClient.post(`/v1/events/customer/registrations/${registrationId}/pay`, { provider_reference: providerReference });
  return res.data.data;
}
export async function cancelMyRegistration(registrationId: string) {
  const res = await apiClient.put(`/v1/events/customer/registrations/${registrationId}/cancel`);
  return res.data.data as { refund: { amount: number; to: 'card' | 'credit'; status: string } | null };
}
export async function leaveWaitlist(waitlistId: string) {
  const res = await apiClient.delete(`/v1/events/customer/waitlist/${waitlistId}`); return res.data.data;
}

// ── Calendar ─────────────────────────────────────────────────────────────────

/** An event as GET /bookings/calendar returns it, in `events` beside the appointments. */
export interface CalendarEvent {
  id: string; title: string; status: EventStatus; start_time: string; end_time: string;
  category_id: string | null; category_name: string | null; category_colour: string | null;
  place_kind: PlaceKind; location_id: string | null; location_name: string | null;
  staff: Array<{ user_id: string; name: string | null; role: string }>;
  resources: Array<{ resource_id: string; name: string }>;
  capacity: number | null; registered: number; checked_in: number; headcount: number | null;
  registration_required: boolean; check_in_required: boolean; is_free: boolean;
  /** The schedule a repeating session belongs to, or null for a single event. */
  schedule_id: string | null;
}

// ── Addresses ────────────────────────────────────────────────────────────────

/** The New Event window, prefilled, returning to `returnTo` (a /bookings… address). */
export function newEventPath(p: { date?: string; time?: string | null; staffId?: string; locationId?: string }, returnTo: string): string {
  const q = new URLSearchParams();
  if (p.date) q.set('date', p.date);
  if (p.time) q.set('time', p.time);
  if (p.staffId) q.set('staff', p.staffId);
  if (p.locationId) q.set('location', p.locationId);
  q.set('return', returnTo);
  return `/bookings/events/new?${q.toString()}`;
}
/** An event's window, returning to `returnTo`. */
export function eventPath(id: string, returnTo: string): string {
  return `/bookings/events/${id}?return=${encodeURIComponent(returnTo)}`;
}

// ── Cards for registering (part 5b-2) ────────────────────────────────────────

/** A card capture for registering a customer on an event whose rule takes a card. */
export async function beginEventCardSession(eventId: string, customerId: string): Promise<{ provider: string; clientSecret?: string; publishableKey?: string }> {
  const res = await apiClient.post(`/v1/events/${eventId}/card-session`, { customer_id: customerId });
  return res.data.data;
}
