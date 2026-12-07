import { apiClient } from './client';
import { rememberBusinessTimezone } from '../utils/zonedTime';
import type { CalendarEvent } from './events';

// --- Types ---

export interface Booking {
  id: string;
  booking_reference: string;
  service_id: string;
  service_name: string;
  /** The add-ons, comma-separated (spec 51, gap 15). */
  addon_names?: string | null;
  variant_id: string;
  variant_name?: string;
  customer_id: string | null;
  customer_first_name: string | null;
  customer_last_name: string | null;
  customer_email?: string;
  walk_in_name?: string | null;
  /** The customer's saved card held for the reservation, charged at Checkout (spec 51, gap 5). */
  payment_method_id?: string | null;
  staff_id: string | null;
  staff_first_name?: string;
  staff_last_name?: string;
  resource_id: string | null;
  participant_count: number;
  start_time: string;
  end_time: string;
  status: string;
  booking_type: string;
  price: number;
  notes?: string;
  created_at: string;
  recurring_series_id?: string;
  waitlist_entry_id?: string;
  no_show_fee?: number | null;
}

export interface AvailableSlot {
  start_time: string;
  end_time: string;
  duration: number;
  available_staff: Array<{ id: string; first_name: string; last_name: string }>;
  capacity_remaining?: number;
}

export interface CalendarDay {
  date: string;
  count: number;
}

export type PaymentStatus = 'paid' | 'partial' | 'unpaid';

export interface CalendarBooking {
  id: string;
  service_id: string;
  service_name: string;
  customer_name: string;
  staff_id: string | null;
  staff_name: string;
  start_time: string;
  end_time: string;
  status: string;
  booking_type: string;
  booking_reference: string;
  resource_id: string | null;
  resource_capacity: number | null;
  service_max_capacity: number | null;
  participant_count: number;
  participants?: number;
  payment_status: PaymentStatus;
}

/** A contiguous window during which a resource's or staff member's concurrent headcount (booked)
 *  and capacity ceiling stayed constant. */
export interface CapacitySegment {
  start_time: string;
  end_time: string;
  booked: number;
  capacity: number;
}

export interface ResourceBlock {
  start_time: string;
  end_time: string;
  reason: string | null;
}

export interface CalendarResponse {
  view: 'day' | 'week' | 'month';
  date: string;
  start_date: string;
  end_date: string;
  bookings?: CalendarBooking[];
  /** Scheduled events of the range, beside the bookings (spec 51, gap 6). */
  events?: CalendarEvent[];
  days?: CalendarDay[];
  resourceTimelines?: Record<string, CapacitySegment[]>;
  staffTimelines?: Record<string, CapacitySegment[]>;
  resourceBlocks?: Record<string, ResourceBlock[]>;
}

// --- Availability ---

export async function getAvailability(businessId: string, serviceId: string, dateFrom: string, dateTo: string, staffId?: string, variantId?: string) {
  const params = new URLSearchParams({ business_id: businessId, service_id: serviceId, date_from: dateFrom, date_to: dateTo });
  if (staffId) params.set('staff_id', staffId);
  if (variantId) params.set('variant_id', variantId);
  const res = await apiClient.get(`/v1/bookings/availability?${params}`);
  return res.data.data as AvailableSlot[];
}

export type DayStatus = 'available' | 'unavailable' | 'closed';

export interface DayAvailabilityResponse {
  timezone: string;
  days: Record<string, DayStatus>;
}

export async function getAvailabilityDays(businessId: string, serviceId: string, variantId: string, month: string, participantCount?: number): Promise<DayAvailabilityResponse> {
  const params = new URLSearchParams({ business_id: businessId, service_id: serviceId, variant_id: variantId, month });
  if (participantCount) params.set('participant_count', String(participantCount));
  const res = await apiClient.get(`/v1/bookings/availability/days?${params}`);
  return res.data.data;
}

// --- Booking CRUD ---

export async function createBooking(data: {
  business_id: string; customer_id?: string; walk_in_name?: string; service_id: string; variant_id: string;
  staff_id?: string; start_time: string; notes?: string; override_rules?: boolean; participant_count?: number; location_id?: string;
  /** The customer's saved card held for the reservation (Reservation Payment Rule "Card required"). */
  payment_method_id?: string | null;
  /** The membership or package that pays (spec 51, gap 19). */
  benefit?: BenefitRef | null;
}) {
  const res = await apiClient.post('/v1/bookings', data);
  return res.data.data;
}

export interface BookingFilters {
  timezone: string;
  currency: string | null;
  staff: Array<{ user_id: string; first_name: string; last_name: string }>;
  services: Array<{ id: string; name: string; status?: string; calendar_color?: string | null }>;
  location_hours?: Array<{ day_of_week: number; is_closed: boolean; open_time: string | null; close_time: string | null }>;
  locations?: Array<{ id: string; name: string; is_primary: boolean }>;
}

export async function getBookingFilters(businessId: string): Promise<BookingFilters> {
  const res = await apiClient.get('/v1/bookings/filters', { params: { business_id: businessId } });
  // Kept for the screens that need today where the business is but do not load its time zone.
  rememberBusinessTimezone(businessId, res.data.data?.timezone);
  return res.data.data;
}

export async function getBookings(businessId: string, filters?: { status?: string; customer_id?: string; customer_search?: string; staff_id?: string; service_id?: string; date_from?: string; date_to?: string;
  /** Also earlier appointments that were never finished (staff only; spec 51, gap 21). */
  open_before?: boolean; page?: number; limit?: number; order?: 'asc' | 'desc'; columns?: Record<string, { values?: string[]; contains?: string; from?: string; to?: string }> }) {
  const params = new URLSearchParams({ business_id: businessId });
  if (filters?.status) params.set('status', filters.status);
  if (filters?.customer_id) params.set('customer_id', filters.customer_id);
  if (filters?.customer_search) params.set('customer_search', filters.customer_search);
  if (filters?.staff_id) params.set('staff_id', filters.staff_id);
  if (filters?.service_id) params.set('service_id', filters.service_id);
  if (filters?.date_from) params.set('date_from', filters.date_from);
  if (filters?.date_to) params.set('date_to', filters.date_to);
  if (filters?.open_before) params.set('open_before', 'true');
  if (filters?.page) params.set('page', String(filters.page));
  if (filters?.limit) params.set('limit', String(filters.limit));
  if (filters?.order) params.set('order', filters.order);
  if (filters?.columns && Object.keys(filters.columns).length) params.set('cf', JSON.stringify(filters.columns));
  const res = await apiClient.get(`/v1/bookings?${params}`);
  return res.data;
}

/** Every value of one bookings column (with counts) among the bookings matching the other filters. */
export async function getBookingColumnValues(businessId: string, column: string, columns: Record<string, unknown>): Promise<Array<{ value: string; label: string; count: number }>> {
  const params = new URLSearchParams({ business_id: businessId, column });
  if (Object.keys(columns).length) params.set('cf', JSON.stringify(columns));
  const res = await apiClient.get(`/v1/bookings/column-values?${params}`);
  return res.data.data;
}

export async function getBooking(id: string, businessId: string): Promise<Booking> {
  const res = await apiClient.get(`/v1/bookings/${id}?business_id=${businessId}`);
  return res.data.data;
}

// --- Lifecycle ---

export async function confirmBooking(id: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/confirm?business_id=${businessId}`);
  return res.data.data;
}

export async function cancelBooking(id: string, businessId: string, reason?: string, refundTo?: 'none' | 'original' | 'account_credit') {
  const res = await apiClient.put(`/v1/bookings/${id}/cancel?business_id=${businessId}`, refundTo ? { reason, refund_to: refundTo } : { reason });
  return res.data.data;
}

/** What cancelling now means (CAL-5): the fee and what was paid. */
export async function getCancelPreview(id: string, businessId: string): Promise<{ fee: number; paid_amount: number; refund_default: 'original' | 'account_credit' }> {
  const res = await apiClient.get(`/v1/bookings/${id}/cancel-preview?business_id=${businessId}`);
  return res.data.data;
}

/**
 * The staff Check-in button. The server applies the check-in window rules and answers 409 with code
 * CHECK_IN_REFUSED when they stop it; repeat the call with an override (and the reason) to check in anyway.
 */
export async function checkInBooking(id: string, businessId: string, override?: { reason: string }) {
  const res = await apiClient.put(`/v1/bookings/${id}/check-in?business_id=${businessId}`, override ? { override: true, reason: override.reason } : undefined);
  return res.data.data;
}

/** Start the session of a customer who is waiting. */
export async function startBooking(id: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/start?business_id=${businessId}`);
  return res.data.data;
}

/** Tell a waiting customer "ready for you" (their screen, and an email when they have an address). */
export async function readyBooking(id: string, businessId: string): Promise<{ emailed: boolean }> {
  const res = await apiClient.put(`/v1/bookings/${id}/ready?business_id=${businessId}`);
  return res.data.data;
}

export interface WaitingEntry {
  id: string;
  customer_id: string | null;
  customer_name: string;
  service_name: string;
  staff_name: string | null;
  start_time: string;
  checked_in_at: string;
  ready_at: string | null;
  forms_outstanding: number;
}

/** Customers who have checked in today and not started: the waiting list. */
export async function getWaitingList(businessId: string): Promise<WaitingEntry[]> {
  const res = await apiClient.get('/v1/bookings/waiting', { params: { business_id: businessId } });
  return res.data.data;
}

export async function completeBooking(id: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/complete?business_id=${businessId}`);
  return res.data.data;
}

export interface NoShowBenefit { kind: 'membership' | 'package'; name: string }
export interface NoShowPreview {
  fee: number;
  has_customer: boolean;
  card: { id: string; label: string } | null;
  /** Reserved with a membership or package: the no-show is charged to it, not to a card. */
  benefit: NoShowBenefit | null;
}
export interface NoShowFeeOutcome {
  status: 'none' | 'waived' | 'charged' | 'unpaid' | 'benefit';
  amount: number;
  reason?: 'no_customer' | 'no_card' | 'declined';
  card_label?: string;
  order_id?: string;
  order_number?: string;
  benefit?: NoShowBenefit;
}

/** Take off an add-on already paid (spec 51, gap 15), refunded to the payment, as account credit, or not. */
export async function removePaidAddon(bookingId: string, businessId: string, bookingAddonId: string, refundTo: 'none' | 'original' | 'account_credit', reason?: string): Promise<{
  addons: Array<{ id: string; addon_id: string; name: string; price: number; paid: boolean }>;
  refund: { amount: number; to: string; status: string; reference: string } | null;
}> {
  const res = await apiClient.put(`/v1/bookings/${bookingId}/addons/${bookingAddonId}/remove?business_id=${businessId}`, { refund_to: refundTo, reason: reason || null });
  return res.data.data;
}

export async function getNoShowPreview(id: string, businessId: string): Promise<NoShowPreview> {
  const res = await apiClient.get(`/v1/bookings/${id}/no-show-preview?business_id=${businessId}`);
  return res.data.data;
}

/** Mark a no-show. charge = false waives the option's no-show fee. */
export async function noShowBooking(id: string, businessId: string, charge = true): Promise<Booking & { no_show_fee: number; fee?: NoShowFeeOutcome }> {
  const res = await apiClient.put(`/v1/bookings/${id}/no-show?business_id=${businessId}`, { charge });
  return res.data.data;
}

export async function resetBooking(id: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/reset?business_id=${businessId}`);
  return res.data.data;
}

export async function rescheduleBooking(id: string, businessId: string, startTime: string, staffId?: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/reschedule?business_id=${businessId}`, { start_time: startTime, staff_id: staffId });
  return res.data.data;
}

export async function updateBooking(id: string, businessId: string, data: {
  service_id?: string; variant_id?: string; staff_id?: string | null;
  start_time?: string; notes?: string | null; customer_id?: string | null;
  walk_in_name?: string | null; participant_count?: number; location_id?: string;
  payment_method_id?: string | null;
  /** Pay with another membership or package, or normally (null) (spec 51, gap 19). */
  benefit?: BenefitRef | null;
}) {
  const res = await apiClient.put(`/v1/bookings/${id}?business_id=${businessId}`, data);
  return res.data.data;
}

// --- Slot Holds ---

export async function holdSlot(data: { business_id: string; service_id: string; variant_id: string; staff_id?: string; start_time: string; end_time: string }) {
  const res = await apiClient.post('/v1/bookings/hold', data);
  return res.data.data;
}

export async function releaseHold(holdId: string) {
  await apiClient.delete(`/v1/bookings/hold/${holdId}`);
}

// --- Calendar ---

export async function getCalendar(businessId: string, view: 'day' | 'week' | 'month', date: string, filters?: { staff_id?: string; service_ids?: string[]; location_id?: string; week_start?: 0 | 1 | 6 }): Promise<CalendarResponse> {
  const params = new URLSearchParams({ business_id: businessId, view, date });
  if (filters?.staff_id) params.set('staff_id', filters.staff_id);
  if (filters?.location_id) params.set('location_id', filters.location_id);
  if (filters?.week_start !== undefined) params.set('week_start', String(filters.week_start));
  if (filters?.service_ids?.length) params.set('service_id', filters.service_ids.join(','));
  const res = await apiClient.get(`/v1/bookings/calendar?${params}`);
  return res.data.data;
}

// --- Rules ---

export async function getBookingRules(businessId: string, serviceId: string) {
  const res = await apiClient.get(`/v1/bookings/rules?business_id=${businessId}&service_id=${serviceId}`);
  return res.data.data;
}

// --- Recurring Series ---

export async function getRecurringSeries(seriesId: string, businessId: string) {
  const res = await apiClient.get(`/v1/bookings/recurring/${seriesId}?business_id=${businessId}`);
  return res.data.data;
}

export async function cancelRecurringSeries(seriesId: string, businessId: string, reason?: string) {
  const res = await apiClient.put(`/v1/bookings/recurring/${seriesId}/cancel?business_id=${businessId}`, { reason });
  return res.data.data;
}

// --- Waitlist ---

export async function confirmWaitlistEntry(entryId: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/waitlist/${entryId}/confirm?business_id=${businessId}`);
  return res.data.data;
}

// ── Customer cancellation (THE-20) ───────────────────────────────────────────

export interface CancelSettings {
  customer_cancel_enabled: boolean;
  customer_cancel_hours: number;
  cancel_refund_to: 'card' | 'credit';
  /** Events: days to cancel for a full refund after a date, time or place change (decision 14). */
  change_refund_days?: number;
}

/** The business's customer cancellation settings for events and appointments, and its time zone. */
export async function getCancellationSettings(businessId: string) {
  const res = await apiClient.get('/v1/cancellation-settings', { params: { business_id: businessId } });
  return res.data.data as { events: CancelSettings; appointments: CancelSettings; timezone: string };
}

export async function saveCancellationSettings(businessId: string, kind: 'events' | 'appointments', values: Partial<CancelSettings>) {
  const res = await apiClient.put('/v1/cancellation-settings', { business_id: businessId, kind, ...values });
  return res.data.data as CancelSettings;
}

/** A customer cancels their own appointment, within the business's settings. */
export async function customerCancelBooking(id: string, businessId: string) {
  const res = await apiClient.put(`/v1/bookings/${id}/customer-cancel?business_id=${businessId}`);
  return res.data.data as Booking & { refund: { amount: number; to: 'card' | 'credit'; status: string } | null };
}

// --- Paying with a membership or package (spec 51, gap 19) ---

/** A membership or package chosen to pay: the enrollment or purchase, and its item. */
export interface BenefitRef { kind: 'membership' | 'package'; source_id: string; item_id: string }

export interface BenefitOption extends BenefitRef {
  name: string;
  unit: 'uses' | 'sessions' | 'minutes' | 'items';
  /** In the window (membership) or in total (package); null: without limit. */
  allowance: number | null;
  used: number; held: number; left: number | null; needed: number;
  frequency: string | null; window_start: string | null; window_end: string | null;
  expires_at: string | null;
  covers: boolean; reason: string | null;
}

/** A use of an allowance (held for a booking or line, used when paid). */
export interface BenefitUse {
  id: string; kind: 'membership' | 'package'; status: 'held' | 'used' | 'released'; name: string;
  enrollment_id: string | null; plan_item_id: string | null; purchase_id: string | null; package_item_id: string | null;
  booking_id: string | null; order_item_id: string | null;
}

export const refOf = (u: BenefitUse): BenefitRef => (u.kind === 'membership'
  ? { kind: 'membership', source_id: u.enrollment_id || '', item_id: u.plan_item_id || '' }
  : { kind: 'package', source_id: u.purchase_id || '', item_id: u.package_item_id || '' });
export const sameRef = (a: BenefitRef | null | undefined, b: BenefitRef | null | undefined) =>
  !!a && !!b && a.kind === b.kind && a.source_id === b.source_id && a.item_id === b.item_id;

/** The customer's memberships and packages for a service and option; for a booking, what it is held against. */
export async function getBookingBenefits(businessId: string, args: {
  customerId: string; serviceId: string; variantId?: string | null; startTime?: string | null; participants?: number; bookingId?: string | null;
  /** The day chosen (YYYY-MM-DD) before its time: allowances are counted for that day. */
  date?: string | null;
}): Promise<{ options: BenefitOption[]; held: BenefitUse | null }> {
  const res = await apiClient.get('/v1/bookings/benefits', {
    params: {
      business_id: businessId, customer_id: args.customerId, service_id: args.serviceId, variant_id: args.variantId || undefined,
      start_time: args.startTime || undefined, date: args.date || undefined, participants: args.participants || 1, booking_id: args.bookingId || undefined,
    },
  });
  return res.data.data;
}

// --- Appointment reminders (spec 51, gap 21): when they go out, set by the business ---

/** The reminder times in whole hours before the appointment (longest first), and whether the business set them. */
export interface ReminderSetting { hours: number[]; own: boolean }

export async function getReminderSetting(businessId: string): Promise<ReminderSetting> {
  const res = await apiClient.get(`/v1/admin/businesses/${businessId}/reminders`);
  return res.data.data;
}

/** The business's reminder times from now on (an empty list: no reminders). */
export async function saveReminderHours(businessId: string, hours: number[]): Promise<ReminderSetting> {
  const res = await apiClient.put(`/v1/admin/businesses/${businessId}/reminders`, { hours });
  return res.data.data;
}

// --- Update payment on a saved appointment (spec 51, gap 22) ---

/** How a saved appointment will be paid, and whether that can change (with why not). */
export interface AppointmentPayment {
  kind: 'card' | 'bank' | 'membership' | 'package' | 'none';
  payment_method_id: string | null;
  brand: string | null;
  last4: string | null;
  benefit: BenefitRef | null;
  benefit_name: string | null;
  rule: 'no_card' | 'card_required' | 'charge_at_booking';
  can_change: boolean;
  reason: string | null;
}

export async function getAppointmentPayment(id: string, businessId: string): Promise<AppointmentPayment> {
  const res = await apiClient.get(`/v1/bookings/${id}/payment`, { params: { business_id: businessId } });
  return res.data.data;
}

/** Pay with this card or bank account, or with this membership or package, from now on. */
export async function changeAppointmentPayment(id: string, businessId: string,
  choice: { payment_method_id: string } | { benefit: BenefitRef }): Promise<AppointmentPayment> {
  const res = await apiClient.put(`/v1/bookings/${id}/payment`, choice, { params: { business_id: businessId } });
  return res.data.data;
}

// --- Appointment history storage (spec 51, gap 18): the tenant's schedule ---

export interface HistoryStorageSchedule {
  enabled: boolean; scheduleTime: string; scheduleTimezone: string; months: number;
  lastRunAt: string | null; lastRunStatus: string | null; lastError: string | null; nextRunAt: string | null;
  /** Appointments whose history is in the database, and in files. */
  inTable: number; archived: number;
}

export async function getHistoryStorage(): Promise<HistoryStorageSchedule> {
  const res = await apiClient.get('/v1/bookings/history-storage');
  return res.data.data;
}
export async function saveHistoryStorage(s: { scheduleTime: string; scheduleTimezone: string; enabled: boolean; months: number }): Promise<HistoryStorageSchedule> {
  const res = await apiClient.put('/v1/bookings/history-storage', s);
  return res.data.data;
}
export async function runHistoryStorageNow(): Promise<{ archived: number; entries: number; failed: number }> {
  const res = await apiClient.post('/v1/bookings/history-storage/run-now');
  return res.data.data;
}