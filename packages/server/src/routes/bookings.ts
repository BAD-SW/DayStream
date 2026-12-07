import { emitEvent } from '../services/integration-webhooks.service';
import { createActivity } from '../services/customer-activity.service';
import { Router, Request, Response } from 'express';
import { parseColumnFilters } from '../utils/column-filters';
import Joi from 'joi';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext } from '../auth/tenant-context';
import { requirePermission, requireAnyPermission, requireTenantLevel } from '../auth/permissions';
import { CheckInRefused, checkInByBookingId } from '../services/checkin.service';
import { notifyArrival } from '../services/arrival-alert.service';
import { sendReadyNotification } from '../services/booking-notifications.service';
import { validate } from '../middleware/validate';
import { success, error } from '../utils/response';
import { adminPool } from '../db/pool';
import * as availabilityService from '../services/availability.service';
import * as reservationCard from '../services/reservation-card.service';

/** A booking refused by a business rule (a plain message for the user), as opposed to a failure. */
function isBookingRefusal(err: any): boolean {
  return err instanceof Error && !(err as any).severity && !/^(TypeError|ReferenceError|RangeError|SyntaxError)$/.test(err.name)
    && ((err as any).code === undefined || (err as any).code === 'BOOKING_RULE');
}

export const bookingsRouter = Router();

bookingsRouter.use(authenticate);
bookingsRouter.use(tenantContext);

function isCustomerRole(req: Request): boolean {
  return ((req as AuthenticatedRequest).user.role || '').trim().toLowerCase() === 'customer';
}

/**
 * Customer-role users hold bookings:read but may only see their own bookings.
 * Returns undefined for any other role (no restriction), the caller's customer id
 * in the business when they have a customer record there, or null when they have none.
 * A customer login is matched to its customer record by email.
 */
async function ownCustomerScope(req: Request, businessId: string): Promise<string | null | undefined> {
  if (!isCustomerRole(req)) return undefined;
  const authReq = req as AuthenticatedRequest;
  const { rows } = await adminPool.query(
    `SELECT c.id FROM cus_customers c
       JOIN usr_users u ON LOWER(u.email) = LOWER(c.email)
      WHERE u.id = $1 AND c.business_id = $2
      ORDER BY c.created_at ASC LIMIT 1`,
    [authReq.user.sub, businessId],
  );
  return rows[0]?.id ?? null;
}

/** Whole-business read views (calendar, recurring series) reject customer-role callers. */
function rejectCustomerRole(req: Request, res: Response): boolean {
  if (!isCustomerRole(req)) return false;
  error(res, msg('errors:bookings.insufficientPermissions'), 'FORBIDDEN', 403);
  return true;
}

// ============================================================
// Availability
// ============================================================

// GET /api/v1/bookings/availability — Get available slots
bookingsRouter.get('/availability', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const serviceId = req.query.service_id as string;
    const businessId = req.query.business_id as string;
    const dateFrom = req.query.date_from as string;
    const dateTo = req.query.date_to as string;

    if (!serviceId || !businessId || !dateFrom || !dateTo) {
      error(res, msg('errors:bookings.serviceIdBusinessIdDateFrom'), 'VALIDATION_ERROR', 400);
      return;
    }

    const slots = await availabilityService.getAvailableSlots({
      serviceId,
      businessId,
      dateFrom,
      dateTo,
      staffId: req.query.staff_id as string,
      locationId: req.query.location_id as string,
      variantId: req.query.variant_id as string,
    });

    success(res, slots, { count: slots.length });
  } catch (err: any) {
    console.error('Failed to calculate availability', err?.message || err);
    error(res, msg('errors:bookings.failedToCalculateAvailability'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/availability/combinations — Rich multi-filter data
bookingsRouter.get('/availability/combinations', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const serviceId = req.query.service_id as string;
    const businessId = req.query.business_id as string;
    const dateFrom = req.query.date_from as string;
    const dateTo = req.query.date_to as string;

    if (!serviceId || !businessId || !dateFrom || !dateTo) {
      error(res, msg('errors:bookings.serviceIdBusinessIdDateFrom'), 'VALIDATION_ERROR', 400);
      return;
    }

    const result = await availabilityService.getAvailabilityCombinations({
      serviceId,
      businessId,
      dateFrom,
      dateTo,
      staffId: req.query.staff_id as string,
      locationId: req.query.location_id as string,
      variantId: req.query.variant_id as string,
    });

    success(res, result);
  } catch (err: any) {
    console.error('Failed to calculate availability combinations', err?.message || err);
    error(res, msg('errors:bookings.failedToCalculateAvailabilityCombinations'), 'INTERNAL_ERROR', 500);
  }
});

/** Whether every active location for a business is closed on a given date (override, else regular hours). */
export async function isDayClosedForBusiness(businessId: string, dateStr: string): Promise<boolean> {
  const { rows: locs } = await adminPool.query(
    "SELECT id FROM sys_locations WHERE business_id = $1 AND status = 'active'",
    [businessId],
  );
  if (locs.length === 0) return false; // no locations configured — don't block on closure

  const dayOfWeek = new Date(dateStr + 'T12:00:00Z').getUTCDay();

  for (const loc of locs) {
    const { rows: overrides } = await adminPool.query(
      'SELECT is_closed FROM sys_location_hour_overrides WHERE location_id = $1 AND override_date = $2',
      [loc.id, dateStr],
    );
    if (overrides.length > 0) {
      if (!overrides[0].is_closed) return false; // at least one location open via override
      continue;
    }
    const { rows: hours } = await adminPool.query(
      'SELECT is_closed FROM sys_location_hours WHERE location_id = $1 AND day_of_week = $2',
      [loc.id, dayOfWeek],
    );
    if (hours.length === 0 || !hours[0].is_closed) return false; // at least one location open
  }
  return true; // every location closed
}

/**
 * Decide a day's availability status from its slot list. A slot's `capacity_remaining` of
 * `undefined` means the slot carries no resource-capacity constraint (unlimited), so it must
 * default to `Infinity`, not `1` — defaulting to `1` would wrongly mark unconstrained days
 * unavailable for any participantCount > 1.
 */
export function computeDayStatus(
  slots: Array<{ capacity_remaining?: number }>,
  participantCount: number,
  isClosed: boolean,
): 'available' | 'unavailable' | 'closed' {
  if (slots.length === 0) return isClosed ? 'closed' : 'unavailable';
  const hasCapacity = slots.some((slot) => (slot.capacity_remaining ?? Infinity) >= participantCount);
  return hasCapacity ? 'available' : 'unavailable';
}

export function getDaysInMonth(month: string): string[] {
  const [year, mon] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const days: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    days.push(`${year}-${String(mon).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return days;
}

// GET /api/v1/bookings/availability/days — Per-day availability status for a month (feature 32)
bookingsRouter.get('/availability/days', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const serviceId = req.query.service_id as string;
    const variantId = req.query.variant_id as string;
    const businessId = req.query.business_id as string;
    const month = req.query.month as string;

    if (!serviceId || !variantId || !businessId || !month) {
      error(res, msg('errors:bookings.serviceIdVariantIdBusinessId'), 'VALIDATION_ERROR', 400);
      return;
    }
    if (!/^\d{4}-\d{2}$/.test(month)) {
      error(res, msg('errors:bookings.monthMustBeInYyyyMm'), 'VALIDATION_ERROR', 400);
      return;
    }

    const participantCountRaw = req.query.participant_count as string | undefined;
    const participantCount = participantCountRaw ? parseInt(participantCountRaw, 10) : 1;

    const days = getDaysInMonth(month);
    const result: Record<string, 'available' | 'unavailable' | 'closed'> = {};
    // Free start times per day (New Appointment month: many / a few / none, NA round 8), for the staff
    // member and location chosen when given.
    const freeTimes: Record<string, number> = {};
    const staffId = (req.query.staff_id as string) || undefined;
    const locationId = (req.query.location_id as string) || undefined;
    let timezone = 'UTC';

    for (const day of days) {
      const availability = await availabilityService.getAvailabilityCombinations({
        serviceId, businessId, variantId, dateFrom: day, dateTo: day, staffId, locationId,
      });
      timezone = availability.timezone;

      const isClosed = availability.slots.length === 0 ? await isDayClosedForBusiness(businessId, day) : false;
      result[day] = computeDayStatus(availability.slots, participantCount, isClosed);
      freeTimes[day] = new Set(availability.slots.filter((s) => (s.capacity_remaining ?? 1) >= participantCount).map((s) => s.start_time)).size;
    }

    success(res, { timezone, days: result, free_times: freeTimes });
  } catch (err: any) {
    console.error('Failed to load day availability', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadDayAvailability'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/calendar — (registered before /:id)
import * as calendarServiceForward from '../services/booking-calendar.service';
import * as changeRules from '../services/booking-change-rules.service';
import * as notificationsServiceForward from '../services/booking-notifications.service';

bookingsRouter.get('/calendar', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    if (rejectCustomerRole(req, res)) return;
    const view = (req.query.view as string) || 'day';
    if (!['day', 'week', 'month'].includes(view)) { error(res, msg('errors:bookings.viewMustBeDayWeekOr'), 'VALIDATION_ERROR', 400); return; }
    const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const serviceIds = (req.query.service_id as string | undefined)?.split(',').filter(Boolean);
    const result = await calendarServiceForward.getCalendar({
      businessId, view: view as 'day' | 'week' | 'month', date,
      staffId: req.query.staff_id as string, resourceId: req.query.resource_id as string,
      serviceIds, status: req.query.status as string,
      locationId: (req.query.location_id as string) || undefined,
      // The first day of the person's week (0 Sunday, 1 Monday, 6 Saturday); Monday when not given.
      weekStart: req.query.week_start === '0' ? 0 : req.query.week_start === '6' ? 6 : 1,
    });
    success(res, result);
  } catch (err: any) {
    console.error('Failed to load calendar', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadCalendar'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/filters — (registered before /:id)
// What the bookings list needs to render for ANY business user: the business time zone
// (times are shown in business-local time) and the staff / service names for its filters.
// The full staff, services and business endpoints need staff:read / services:read /
// settings:*, which front-line staff do not hold; this exposes names only.
import * as staffServiceForward from '../services/staff.service';
import * as locationHoursServiceForward from '../services/location-hours.service';

bookingsRouter.get('/filters', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    if (rejectCustomerRole(req, res)) return;
    const authReq = req as AuthenticatedRequest;
    const biz = await adminPool.query(
      'SELECT timezone, currency FROM sys_businesses WHERE id = $1 AND tenant_id = $2', [businessId, authReq.tenantId],
    );
    if (!biz.rows[0]) { error(res, msg('errors:bookings.businessNotFound'), 'NOT_FOUND', 404); return; }
    const [staff, services, primaryLocation, locations] = await Promise.all([
      staffServiceForward.getStaffList(authReq.tenantId, { status: 'active', businessId, page: 1, limit: 200 }),
      adminPool.query(`SELECT id, name, status, calendar_color FROM svc_services WHERE business_id = $1 AND status <> 'archived' ORDER BY name`, [businessId]),
      adminPool.query(`SELECT id FROM sys_locations WHERE business_id = $1 ORDER BY is_primary DESC, display_order, name LIMIT 1`, [businessId]),
      // the calendar's Location select (shown when there are several)
      adminPool.query(`SELECT id, name, is_primary FROM sys_locations WHERE business_id = $1 AND status = 'active' ORDER BY is_primary DESC, display_order, name`, [businessId]),
    ]);
    // Opening hours of the primary location size the calendar's time axis. Served here because
    // the locations endpoints need settings:read, which staff roles do not have.
    const locationHours = primaryLocation.rows[0]
      ? await locationHoursServiceForward.getLocationHours(primaryLocation.rows[0].id)
      : [];
    success(res, {
      timezone: biz.rows[0].timezone || 'UTC',
      currency: biz.rows[0].currency || null,
      staff: (staff.staff as any[]).map((s) => ({ user_id: s.user_id, first_name: s.first_name, last_name: s.last_name })),
      services: services.rows,
      location_hours: locationHours,
      locations: locations.rows,
    });
  } catch (err: any) {
    console.error('Failed to load booking filters', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadBookingFilters'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/rules — (registered before /:id)
import * as rulesServiceForward from '../services/booking-rules.service';

bookingsRouter.get('/rules', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    const serviceId = req.query.service_id as string;
    if (!businessId || !serviceId) { error(res, msg('errors:bookings.businessIdAndServiceIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const rules = await rulesServiceForward.getBookingRulesSummary(serviceId, businessId);
    if (!rules) { error(res, msg('errors:bookings.serviceNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rules);
  } catch (err: any) {
    console.error('Failed to get rules', err?.message || err);
    error(res, msg('errors:bookings.failedToGetRules'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/recurring/:seriesId — (registered before /:id to avoid conflict)
// Actual handler defined below with other recurring routes, but route registered here for ordering
import * as recurringServiceForward from '../services/recurring-bookings.service';
bookingsRouter.get('/recurring/:seriesId', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    if (rejectCustomerRole(req, res)) return;
    const series = await recurringServiceForward.getSeriesById(req.params.seriesId, businessId);
    if (!series) { error(res, msg('errors:bookings.seriesNotFound'), 'NOT_FOUND', 404); return; }
    success(res, series);
  } catch (err: any) {
    console.error('Failed to get series', err?.message || err);
    error(res, msg('errors:bookings.failedToGetSeries'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// Booking CRUD
// ============================================================

import * as bookingService from '../services/booking.service';

// A membership or package chosen to pay (spec 51, gap 19).
const benefitSchema = Joi.object({
  kind: Joi.string().valid('membership', 'package').required(),
  source_id: Joi.string().uuid().required(),
  item_id: Joi.string().uuid().required(),
});

const createBookingSchema = Joi.object({
  business_id: Joi.string().uuid().required(),
  customer_id: Joi.string().uuid().allow(null, ''),
  walk_in_name: Joi.string().max(100).allow('', null),
  service_id: Joi.string().uuid().required(),
  variant_id: Joi.string().uuid().required(),
  staff_id: Joi.string().uuid().allow(null),
  resource_id: Joi.string().uuid().allow(null),
  location_id: Joi.string().uuid().allow(null),
  start_time: Joi.string().isoDate().required(),
  notes: Joi.string().max(500).allow('', null),
  override_rules: Joi.boolean().default(false),
  participant_count: Joi.number().integer().min(1).default(1),
  // The customer's saved card held for the reservation (Reservation Payment Rule "Card required").
  payment_method_id: Joi.string().uuid().allow(null),
  // The membership or package that pays for it (spec 51, gap 19): held with the booking.
  benefit: benefitSchema.allow(null),
  // The add-ons chosen (svc_addons ids) (spec 51, gap 15)
  addons: Joi.array().items(Joi.string().uuid()).max(50).default([]),
});

// POST /api/v1/bookings — Create booking
bookingsRouter.post('/', requirePermission('bookings:*'), validate(createBookingSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // The membership or package chosen must cover it before the booking is made (spec 51, gap 19).
    const benefits = await import('../services/benefits.service');
    if (req.body.benefit) {
      if (!req.body.customer_id) { error(res, msg('errors:bookings.chooseACustomerToPayWith'), 'VALIDATION_ERROR', 400); return; }
      const { rows: v } = await adminPool.query('SELECT duration FROM svc_variants WHERE id = $1', [req.body.variant_id]);
      const option = await benefits.optionFor({
        businessId: req.body.business_id, customerId: req.body.customer_id, itemType: 'service', itemId: req.body.service_id,
        variantId: req.body.variant_id, on: req.body.start_time, quantity: req.body.participant_count, minutes: v[0]?.duration ?? null,
      }, req.body.benefit);
      if (!option || !option.covers) {
        error(res, option ? `${option.name} does not cover this: ${option.reason}` : 'This customer has no such membership or package for this.', 'NOT_COVERED', 409);
        return;
      }
    }
    // The add-ons chosen must be offered on the service (spec 51, gap 15), checked before booking.
    const addonsService = await import('../services/addons.service');
    try { await addonsService.assertOffered(req.body.service_id, req.body.business_id, req.body.addons || []); }
    catch (e) { if (e instanceof addonsService.AddonError) { error(res, e.message, 'VALIDATION_ERROR', 400); return; } throw e; }
    // Reservation Payment Rule (spec 51, gap 5): "Card required" needs one of the customer's saved
    // cards, unless a membership or package pays for it (owner, 23 Nov 2026).
    let heldCardId: string | null;
    try {
      heldCardId = await reservationCard.cardForNewBooking({
        serviceId: req.body.service_id, businessId: req.body.business_id,
        customerId: req.body.customer_id || null, paymentMethodId: req.body.payment_method_id || null,
        covered: !!req.body.benefit,
      });
    } catch (e) {
      if (e instanceof reservationCard.ReservationCardError) { error(res, e.message, e.code, 400); return; }
      throw e;
    }
    const booking = await bookingService.createBooking({
      businessId: req.body.business_id,
      heldCardId,
      customerId: req.body.customer_id || undefined,
      walkInName: req.body.walk_in_name,
      serviceId: req.body.service_id,
      variantId: req.body.variant_id,
      staffId: req.body.staff_id,
      resourceId: req.body.resource_id,
      locationId: req.body.location_id || undefined,
      startTime: req.body.start_time,
      notes: req.body.notes,
      createdBy: authReq.user.sub,
      tenantId: authReq.tenantId,
      overrideRules: req.body.override_rules,
      participantCount: req.body.participant_count,
      // An appointment made by staff is not held to the service's minimum notice (that is for
      // customers booking themselves). Hours, staff, resources and clashes still apply.
      // its add-ons (spec 51, gap 15), already checked above
      addonIds: req.body.addons || [],
    });

    emitEvent(authReq.tenantId, 'booking.created', {
      id: booking.id, business_id: booking.business_id, booking_reference: booking.booking_reference, customer_id: booking.customer_id,
      service_id: booking.service_id, staff_id: booking.staff_id, start_time: booking.start_time, end_time: booking.end_time, status: booking.status,
    });
    // Hold the allowance for it; if it was taken in the meantime, the booking stands and says so.
    let benefitError: string | null = null;
    if (req.body.benefit) {
      try { await benefits.setBookingBenefit(booking.id, req.body.benefit, authReq.user.sub); }
      catch (e) { if (e instanceof benefits.BenefitError) benefitError = e.message; else throw e; }
    }
    success(res, { ...booking, addons: await addonsService.bookingAddons(booking.id), benefit: await benefits.bookingBenefit(booking.id), benefit_error: benefitError }, undefined, 201);
  } catch (err: any) {
    if (messageHas(err.message, 'not found')) {
      error(res, err.message, 'NOT_FOUND', 404);
    } else if ((isMessage(err.message, 'errors:booking.staffMemberHasAConflictingBooking', 'errors:booking.resourceHasAConflictingBookingAt', 'errors:booking.customerHasAConflictingBookingAt', 'errors:slotHold.staffHasAConflictingBookingAt') || err.message.includes('conflict')) || (isMessage(err.message, 'errors:staff.failedToGetCapacityConfig', 'errors:staff.failedToUpdateCapacityConfig', 'errors:staff.failedToCreateCapacityOverride', 'errors:booking.onlySpotSRemainingExceedsResource', 'errors:eventRegistration.eventIsAtCapacity', 'errors:resourceBookings.resourceAtCapacityForThisTime', 'errors:service.sharedGroupServicesRequireCapacityOf') || err.message.includes('capacity')) || (isMessage(err.message, 'errors:booking.bookingIsWithinTheMinimumAdvance', 'errors:booking.bookingsCanBeMadeAtMost') || err.message.includes('advance booking')) || (isMessage(err.message, 'errors:clock.noStaffProfileIsLinkedTo', 'errors:staff.noStaffProfileLinkedToThis', 'errors:staff.noStaffProfileLinked', 'errors:staff.noStaffProfileLinkedToThis2', 'errors:booking.noStaffAvailableForTheSelected') || err.message.includes('No staff'))) {
      error(res, err.message, 'CONFLICT', 409);
    } else if (err instanceof Error && !(err as any).severity && !/^(TypeError|ReferenceError|RangeError|SyntaxError)$/.test(err.name) && ((err as any).code === undefined || (err as any).code === 'BOOKING_RULE')) {
      // Closed that day, outside opening hours, provider not available, daily limit reached,
      // resource under maintenance, service paused... The person booking needs the reason;
      // they used to get "Failed to create booking".
      error(res, err.message, 'BOOKING_NOT_ALLOWED', 409);
    } else {
      console.error('Booking creation error:', err);
      error(res, msg('errors:bookings.failedToCreateBooking'), 'INTERNAL_ERROR', 500);
    }
  }
});

// --- Appointment history storage (spec 51, gap 18): the tenant's schedule for moving long-past
// history to file storage, on the tenant's Processes page. One run per tenant, all its businesses.

// GET /api/v1/bookings/history-storage
bookingsRouter.get('/history-storage', requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const { getArchiveSchedule } = await import('../services/booking-history.service');
    success(res, await getArchiveSchedule((req as AuthenticatedRequest).tenantId!));
  } catch (err: any) { console.error('Failed to read the history storage schedule', err?.message || err); error(res, msg('errors:bookings.failedToReadTheSchedule'), 'INTERNAL_ERROR', 500); }
});

const historyStorageSchema = Joi.object({
  scheduleTime: Joi.string().pattern(/^\d{2}:\d{2}$/).required(),
  scheduleTimezone: Joi.string().min(1).max(64).required(),
  enabled: Joi.boolean().default(true),
  months: Joi.number().integer().min(1).max(120).required(),
});

// PUT /api/v1/bookings/history-storage
bookingsRouter.put('/history-storage', requireTenantLevel(), requirePermission('settings:*'), validate(historyStorageSchema), async (req: Request, res: Response) => {
  try {
    const { saveArchiveSchedule } = await import('../services/booking-history.service');
    success(res, await saveArchiveSchedule((req as AuthenticatedRequest).tenantId!, req.body));
  } catch (err: any) { console.error('Failed to save the history storage schedule', err?.message || err); error(res, msg('errors:bookings.failedToSaveTheSchedule'), 'INTERNAL_ERROR', 500); }
});

// POST /api/v1/bookings/history-storage/run-now
bookingsRouter.post('/history-storage/run-now', requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const { runArchiveNow } = await import('../services/booking-history.service');
    success(res, await runArchiveNow((req as AuthenticatedRequest).tenantId!));
  } catch (err: any) { console.error('Failed to move appointment history', err?.message || err); error(res, err?.message || 'Failed to run', 'INTERNAL_ERROR', 500); }
});

// GET /api/v1/bookings/benefits?business_id&customer_id&service_id&variant_id&start_time&date&participants&booking_id
// Every membership and package of the customer for this service and option, each covering it or
// not (with why not), with used and left; and, for an existing booking, what it is held against
// (its own hold is not counted against it). Spec 51, gap 19.
bookingsRouter.get('/benefits', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    if (!q.business_id || !q.customer_id || !q.service_id) { error(res, msg('errors:bookings.businessIdCustomerIdAndService'), 'VALIDATION_ERROR', 400); return; }
    const benefits = await import('../services/benefits.service');
    let held: Awaited<ReturnType<typeof benefits.bookingBenefit>> = null;
    if (q.booking_id) {
      const { rows } = await adminPool.query('SELECT id FROM apt_bookings WHERE id = $1 AND business_id = $2', [q.booking_id, q.business_id]);
      if (!rows[0]) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
      held = await benefits.bookingBenefit(q.booking_id);
    }
    const { rows: v } = q.variant_id
      ? await adminPool.query('SELECT duration FROM svc_variants WHERE id = $1 AND service_id = $2', [q.variant_id, q.service_id])
      : { rows: [] as Array<{ duration: number }> };
    const options = await benefits.benefitOptions({
      businessId: q.business_id, customerId: q.customer_id, itemType: 'service', itemId: q.service_id, variantId: q.variant_id || null,
      // the time booked, else the day chosen (before its time), else now
      on: q.start_time || (q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null), quantity: Math.max(1, Number(q.participants) || 1), minutes: v[0]?.duration ?? null,
    }, { exceptUseIds: held && held.status === 'held' ? [held.id] : [] });
    success(res, { options, held });
  } catch (err: any) {
    console.error('Failed to load memberships and packages', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadMembershipsAndPackages'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings — List bookings
// GET /api/v1/bookings/column-values?column= — the values of one column, for its filter list.
bookingsRouter.get('/column-values', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const ownCustomerId = await ownCustomerScope(req, businessId);
    if (ownCustomerId === null) { success(res, []); return; }
    success(res, await bookingService.getBookingColumnValues({
      businessId, customerId: ownCustomerId ?? undefined, columns: parseColumnFilters(req.query.cf),
    }, String(req.query.column || '')));
  } catch (err: any) {
    console.error('Failed to list column values', err?.message || err);
    error(res, msg('errors:bookings.failedToListColumnValues'), 'INTERNAL_ERROR', 500);
  }
});

bookingsRouter.get('/', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const ownCustomerId = await ownCustomerScope(req, businessId);
    if (ownCustomerId === null) {
      success(res, [], { page, limit, total: 0, totalPages: 0 });
      return;
    }

    const result = await bookingService.getBookings({
      businessId,
      dateFrom: req.query.date_from as string,
      dateTo: req.query.date_to as string,
      // Staff only: earlier appointments never finished stay in the list to be cleared up (owner, 3 Dec 2026).
      openBefore: !ownCustomerId && req.query.open_before === 'true',
      status: req.query.status as string,
      customerId: ownCustomerId ?? (req.query.customer_id as string),
      customerSearch: ownCustomerId ? undefined : (req.query.customer_search as string),
      staffId: req.query.staff_id as string,
      serviceId: req.query.service_id as string,
      columns: parseColumnFilters(req.query.cf),
      page,
      limit,
      order: req.query.order === 'desc' ? 'desc' : 'asc',
    });

    // A customer reads the service and option names in their language (Phase 44, requirement 9.5); staff keep the business's own.
    if (ownCustomerId) {
      const { localizeNames } = await import('../services/offering-translations.service');
      const { requestLanguageCode } = await import('../i18n');
      result.bookings = await localizeNames(result.bookings, [
        { entity: 'service', idKey: 'service_id', nameKey: 'service_name' },
        { entity: 'service_option', idKey: 'variant_id', nameKey: 'variant_name' },
      ], requestLanguageCode());
    }
    success(res, result.bookings, {
      page: result.page,
      limit: result.limit,
      total: result.total,
      totalPages: Math.ceil(result.total / result.limit),
    });
  } catch (err: any) {
    console.error('Failed to list bookings', err?.message || err);
    error(res, msg('errors:bookings.failedToListBookings'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/waiting — customers who have checked in today and not started: the waiting list.
// Before the /:id routes.
bookingsRouter.get('/waiting', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    success(res, await bookingService.getWaitingList(businessId));
  } catch (err: any) {
    console.error('Failed to load waiting list', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadTheWaitingList'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/customer-cancel: a customer cancels their own appointment
// (THE-20), within the business's appointment cancellation settings. A visit paid in
// advance is refunded to the card or given as account credit, as the business set it.
bookingsRouter.put('/:id/customer-cancel', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const ownCustomerId = await ownCustomerScope(req, businessId);
    const booking = await bookingService.getBookingById(req.params.id, businessId);
    if (!booking || !ownCustomerId || booking.customer_id !== ownCustomerId) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    if (!['pending', 'confirmed'].includes(booking.status)) { error(res, msg('errors:bookings.thisAppointmentCanNoLongerBe'), 'INVALID_TRANSITION', 409); return; }

    const { getCancelSettings, customerCancelWindow } = await import('../services/customer-cancellation.service');
    const settings = await getCancelSettings(businessId, 'appointments');
    const window = customerCancelWindow(settings, booking.start_time);
    if (!window.allowed) { error(res, window.reason || 'It can no longer be cancelled online', 'CANCEL_NOT_ALLOWED', 409); return; }

    // Paid in advance: refund the visit's lines of its completed order first; if the refund
    // fails, the appointment stays as it was.
    let refund: any = null;
    const { rows: orders } = await adminPool.query(
      `SELECT o.id FROM fin_orders o WHERE o.booking_id = $1 AND o.business_id = $2 AND o.status IN ('completed', 'partially_refunded') LIMIT 1`,
      [booking.id, businessId],
    );
    if (orders[0]) {
      const { rows: lines } = await adminPool.query(
        `SELECT id, quantity - refunded_quantity AS left FROM fin_order_items
          WHERE order_id = $1 AND quantity > refunded_quantity AND (booking_id = $2 OR (booking_id IS NULL AND item_type = 'service'))`,
        [orders[0].id, booking.id],
      );
      if (lines.length > 0) {
        const { refundOrderLines } = await import('../services/order-refund.service');
        refund = await refundOrderLines({
          businessId, tenantId: authReq.tenantId, orderId: orders[0].id,
          lines: lines.map((l: any) => ({ orderItemId: l.id, quantity: Number(l.left) })),
          reason: 'Appointment cancelled by the customer', processedBy: authReq.user.sub,
          refundTo: settings.cancel_refund_to === 'credit' ? 'account_credit' : 'original',
          allowServiceLines: true,
        });
        if (refund.status === 'failed') { error(res, refund.failureReason || 'The refund failed', 'REFUND_FAILED', 502); return; }
      }
    }

    const result = await lifecycleService.cancelBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId, 'Cancelled by the customer');
    if (!result.success) { error(res, result.error || 'Failed to cancel', 'INVALID_TRANSITION', 409); return; }
    emitEvent(authReq.tenantId, 'booking.cancelled', { id: req.params.id, business_id: businessId, reason: 'Cancelled by the customer' });
    success(res, {
      ...result.booking,
      refund: refund ? { amount: refund.amountCents, to: settings.cancel_refund_to, status: refund.status, reference: refund.referenceNumber } : null,
    });
  } catch (err: any) {
    console.error('Failed to cancel booking', err?.message || err);
    error(res, err?.message || 'Failed to cancel booking', 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/:id — Get booking detail
bookingsRouter.get('/:id', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const booking = await bookingService.getBookingById(req.params.id, businessId);
    if (!booking) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    const ownCustomerId = await ownCustomerScope(req, businessId);
    if (ownCustomerId !== undefined && (ownCustomerId === null || booking.customer_id !== ownCustomerId)) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }

    // What staff may change (CAL-19, CAL-22): the edit screen opens as View appointment when read_only
    const change_rules = await changeRules.getChangeRules(booking, businessId);
    success(res, { ...booking, change_rules });
  } catch (err: any) {
    console.error('Failed to get booking', err?.message || err);
    error(res, msg('errors:bookings.failedToGetBooking'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// Booking Lifecycle (Status Transitions)
// ============================================================

import * as lifecycleService from '../services/booking-lifecycle.service';

const cancelSchema = Joi.object({
  reason: Joi.string().max(500).allow('', null),
  // CAL-5 (9 Nov 2026): a paid appointment cancelled by staff: no refund, back to the payment, or account credit
  refund_to: Joi.string().valid('none', 'original', 'account_credit'),
});

// PUT /api/v1/bookings/:id/addons/:bookingAddonId/remove — take off an add-on already paid (spec 51,
// gap 15, criterion 9: it was not available on the day), refunding it to the payment, as account
// credit, or not at all (an alternative given). The refund comes first; if it fails nothing changes.
const removePaidAddonSchema = Joi.object({
  refund_to: Joi.string().valid('none', 'original', 'account_credit').required(),
  reason: Joi.string().max(300).allow('', null),
});
bookingsRouter.put('/:id/addons/:bookingAddonId/remove', requirePermission('bookings:*'), validate(removePaidAddonSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const { rows: ba } = await adminPool.query(
      `SELECT ba.id, ba.name, b.status AS booking_status FROM apt_booking_addons ba JOIN apt_bookings b ON b.id = ba.booking_id
        WHERE ba.id = $1 AND ba.booking_id = $2 AND ba.business_id = $3 AND ba.status = 'active'`,
      [req.params.bookingAddonId, req.params.id, businessId]);
    if (!ba[0]) { error(res, msg('errors:bookings.addOnNotFoundOnThis'), 'NOT_FOUND', 404); return; }
    if (['completed', 'cancelled', 'no_show'].includes(ba[0].booking_status)) { error(res, msg('errors:bookings.thisAppointmentCanNoLongerBe2'), 'INVALID_TRANSITION', 400); return; }
    // its line on a paid order, and what is left to refund of it
    const { rows: line } = await adminPool.query(
      `SELECT oi.id, oi.order_id, oi.quantity - oi.refunded_quantity AS left,
              CASE WHEN oi.quantity > 0 THEN (oi.total_price * (oi.quantity - oi.refunded_quantity)) / oi.quantity ELSE 0 END AS amount
         FROM fin_order_items oi JOIN fin_orders o ON o.id = oi.order_id
        WHERE oi.booking_addon_id = $1 AND o.status IN ('completed', 'partially_refunded') AND oi.quantity > oi.refunded_quantity
        ORDER BY o.completed_at LIMIT 1`, [ba[0].id]);
    const refundTo = req.body.refund_to as 'none' | 'original' | 'account_credit';
    let refund: { amountCents: number; status: string; referenceNumber: string } | null = null;
    if (line[0] && refundTo !== 'none') {
      const { refundOrderLines } = await import('../services/order-refund.service');
      refund = await refundOrderLines({
        businessId, tenantId: authReq.tenantId, orderId: line[0].order_id,
        lines: [{ orderItemId: line[0].id, quantity: Number(line[0].left) }],
        reason: req.body.reason ? `Add-on removed: ${req.body.reason}` : `Add-on removed: ${ba[0].name}`,
        processedBy: authReq.user.sub, refundTo, allowServiceLines: true,
      });
      if (refund.status === 'failed') { error(res, msg('errors:bookings.theRefundFailed'), 'REFUND_FAILED', 502); return; }
    }
    const history = await import('../services/booking-history.service');
    const before = await history.snapshotBooking(req.params.id);
    await adminPool.query(`UPDATE apt_booking_addons SET status = 'removed', removed_at = NOW(), removed_by = $2 WHERE id = $1`, [ba[0].id, authReq.user.sub]);
    const money = (c: number) => (c / 100).toFixed(2);
    const what = !line[0] ? 'not paid'
      : refundTo === 'none' ? 'not refunded'
      : refund && refund.amountCents > 0 ? `refunded ${money(refund.amountCents)}${refundTo === 'account_credit' ? ' as account credit' : ' to the payment'}`
      : 'given back to the package';
    await history.recordChanges(req.params.id, before, {
      userId: authReq.user.sub, reason: `Removed after payment, ${what}${req.body.reason ? `: ${req.body.reason}` : ''}`,
    });
    const { bookingAddons } = await import('../services/addons.service');
    success(res, {
      addons: await bookingAddons(req.params.id),
      refund: refund ? { amount: refund.amountCents, to: refundTo, status: refund.status, reference: refund.referenceNumber } : null,
    });
  } catch (err: any) {
    if (err?.name === 'OrderRefundError' || ['CUSTOMER_REQUIRED', 'NOTHING_TO_REFUND', 'ORDER_NOT_REFUNDABLE', 'NO_CONNECTION', 'ITEM_NOT_REFUNDABLE'].includes(err?.code)) { error(res, err.message, err.code || 'REFUND_REFUSED', 409); return; }
    console.error('Failed to remove a paid add-on', err?.message || err);
    error(res, msg('errors:bookings.theAddOnCouldNotBe'), 'INTERNAL_ERROR', 500);
  }
});

/** The refundable lines of a booking's completed order (the visit itself). */
async function bookingRefundLines(bookingId: string, businessId: string): Promise<{ orderId: string | null; lines: Array<{ id: string; left: number; amount: number }> }> {
  const { rows: orders } = await adminPool.query(
    `SELECT o.id FROM fin_orders o WHERE o.booking_id = $1 AND o.business_id = $2 AND o.status IN ('completed', 'partially_refunded') LIMIT 1`,
    [bookingId, businessId],
  );
  if (!orders[0]) return { orderId: null, lines: [] };
  const { rows: lines } = await adminPool.query(
    `SELECT id, quantity - refunded_quantity AS left,
            CASE WHEN quantity > 0 THEN (total_price * (quantity - refunded_quantity)) / quantity ELSE 0 END AS amount
       FROM fin_order_items
      WHERE order_id = $1 AND quantity > refunded_quantity AND (booking_id = $2 OR (booking_id IS NULL AND item_type = 'service'))`,
    [orders[0].id, bookingId],
  );
  return { orderId: orders[0].id, lines: lines.map((l: any) => ({ id: l.id, left: Number(l.left), amount: Number(l.amount) })) };
}

// POST /api/v1/bookings/payment-quote — the numbers of the payment step (PAY-1 A) before the booking exists
bookingsRouter.post('/payment-quote', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const b = req.body || {};
    if (!b.business_id || !b.service_id || !b.variant_id) { error(res, msg('errors:bookings.businessIdServiceIdAndVariant'), 'VALIDATION_ERROR', 400); return; }
    const { quote } = await import('../services/booking-payment.service');
    const { businessPublishableKey } = await import('../services/walkin-payment.service');
    const q = await quote({
      businessId: b.business_id, customerId: b.customer_id || null, serviceId: b.service_id, variantId: b.variant_id,
      participants: b.participant_count, promoCode: b.promo_code || null, useCredit: !!b.use_credit, userId: authReq.user.sub,
      // the membership or package that pays (spec 51, gap 19), when it is for, and an existing booking
      benefit: b.benefit || null, startTime: b.start_time || null, bookingId: b.booking_id || null,
      // the add-ons chosen (spec 51, gap 15)
      addons: Array.isArray(b.addons) ? b.addons.filter((x: unknown): x is string => typeof x === 'string') : [],
    });
    // The card field for a walk-in's new card is shown before anything is charged; it needs the
    // business's publishable key (not a secret).
    success(res, { ...q, publishable_key: (await businessPublishableKey(b.business_id).catch(() => undefined)) || null });
  } catch (err: any) {
    if (err?.code === 'NOT_FOUND') { error(res, err.message, 'NOT_FOUND', 404); return; }
    console.error('Failed to quote payment', err?.message || err);
    error(res, msg('errors:bookings.failedToWorkOutThePayment'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/bookings/:id/pay — pay the booking just made in the window (PAY-1 A)
bookingsRouter.post('/:id/pay', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const booking = await bookingService.getBookingById(req.params.id, businessId);
    if (!booking) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    const b = req.body || {};
    const { payBooking } = await import('../services/booking-payment.service');
    success(res, await payBooking({
      businessId, bookingId: booking.id, customerId: booking.customer_id, serviceId: booking.service_id, variantId: booking.variant_id,
      participants: booking.participant_count, promoCode: b.promo_code || null, useCredit: !!b.use_credit,
      // the membership or package chosen (spec 51, gap 19); absent: whatever the booking is held against
      ...(b.benefit !== undefined ? { benefit: b.benefit } : {}),
      method: b.method, paymentMethodId: b.payment_method_id || null, giftCardCode: b.gift_card_code || null, reference: b.reference || null,
      cashReceived: b.cash_received ?? null, userId: authReq.user.sub,
    }));
  } catch (err: any) {
    // a refused payment: the booking stays, unpaid, and the answer says why
    if (err?.code) { error(res, err.message, err.code, err.code === 'PAYMENT_DECLINED' ? 402 : 400); return; }
    console.error('Failed to pay booking', err?.message || err);
    error(res, err?.message || 'Failed to pay the booking', 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/:id/history?business_id= — everything that happened to the appointment,
// newest first, in plain words, with who made each change and where it came from (spec 51, gap 18).
// Staff only: a customer's own login does not see it.
bookingsRouter.get('/:id/history', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    if (isCustomerRole(req)) { error(res, msg('errors:bookings.notAvailable'), 'FORBIDDEN', 403); return; }
    const { rows } = await adminPool.query('SELECT 1 FROM apt_bookings WHERE id = $1 AND business_id = $2', [req.params.id, businessId]);
    if (!rows[0]) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    const { getBookingHistory, sourceLabel } = await import('../services/booking-history.service');
    const entries = await getBookingHistory(req.params.id);
    success(res, entries.map((e) => ({ ...e, source_label: sourceLabel(e.source) })));
  } catch (err: any) {
    console.error('Failed to load the appointment history', err?.message || err);
    error(res, msg('errors:bookings.failedToLoadTheHistory'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/:id/cancel-preview — what cancelling now means (CAL-5): the fee and what was paid
bookingsRouter.get('/:id/cancel-preview', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const { rows } = await adminPool.query(
      `SELECT b.*, s.cancellation_policy_id FROM apt_bookings b JOIN svc_services s ON s.id = b.service_id WHERE b.id = $1 AND b.business_id = $2`,
      [req.params.id, businessId],
    );
    if (!rows[0]) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    const fee = await lifecycleService.cancellationFeeFor(rows[0], businessId);
    const paid = await bookingRefundLines(req.params.id, businessId);
    const { getCancelSettings } = await import('../services/customer-cancellation.service');
    const settings = await getCancelSettings(businessId, 'appointments');
    success(res, {
      fee,
      paid_amount: paid.lines.reduce((x, l) => x + l.amount, 0),
      refund_default: settings.cancel_refund_to === 'credit' ? 'account_credit' : 'original',
    });
  } catch (err: any) {
    console.error('Failed to preview cancellation', err?.message || err);
    error(res, msg('errors:bookings.failedToPreviewCancellation'), 'INTERNAL_ERROR', 500);
  }
});

const rescheduleSchema = Joi.object({
  start_time: Joi.string().isoDate().required(),
  staff_id: Joi.string().uuid().allow(null),
});

// PUT /api/v1/bookings/:id/confirm
bookingsRouter.put('/:id/confirm', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const result = await lifecycleService.confirmBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    success(res, result.booking);
  } catch (err: any) {
    console.error('Failed to confirm booking', err?.message || err);
    error(res, msg('errors:bookings.failedToConfirmBooking'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/cancel
bookingsRouter.put('/:id/cancel', requirePermission('bookings:*'), validate(cancelSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    // Paid and a refund chosen: refund the visit's lines first; if the refund fails the appointment stays as it was
    let refund: any = null;
    const refundTo = req.body.refund_to as 'none' | 'original' | 'account_credit' | undefined;
    if (refundTo && refundTo !== 'none') {
      const current = await bookingService.getBookingById(req.params.id, businessId);
      if (!current) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
      if (!['pending', 'confirmed'].includes(current.status)) { error(res, msg('errors:bookings.thisAppointmentCanNoLongerBe'), 'INVALID_TRANSITION', 400); return; }
      const paid = await bookingRefundLines(req.params.id, businessId);
      if (paid.orderId && paid.lines.reduce((x, l) => x + l.amount, 0) > 0) {
        const { refundOrderLines } = await import('../services/order-refund.service');
        refund = await refundOrderLines({
          businessId, tenantId: authReq.tenantId, orderId: paid.orderId,
          lines: paid.lines.map((l) => ({ orderItemId: l.id, quantity: l.left })),
          reason: req.body.reason ? `Appointment cancelled: ${req.body.reason}` : 'Appointment cancelled', processedBy: authReq.user.sub,
          refundTo, allowServiceLines: true,
        });
        if (refund.status === 'failed') { error(res, refund.failureReason || 'The refund failed', 'REFUND_FAILED', 502); return; }
      }
    }

    const result = await lifecycleService.cancelBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId, req.body.reason);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    emitEvent(authReq.tenantId, 'booking.cancelled', { id: req.params.id, business_id: businessId, reason: req.body.reason || null });
    success(res, { ...result.booking, cancellation_fee: result.cancellation_fee, refund: refund ? { amount: refund.amountCents, to: refundTo, status: refund.status, reference: refund.referenceNumber } : null });
  } catch (err: any) {
    // refund refused (e.g. account credit for a walk-in, nothing left to refund): say why; the appointment stays as it was
    if (err?.name === 'OrderRefundError' || ['CUSTOMER_REQUIRED', 'NOTHING_TO_REFUND', 'ORDER_NOT_REFUNDABLE', 'NO_CONNECTION', 'ITEM_NOT_REFUNDABLE'].includes(err?.code)) { error(res, err.message, err.code || 'REFUND_REFUSED', 409); return; }
    console.error('Failed to cancel booking', err?.message || err);
    error(res, msg('errors:bookings.failedToCancelBooking'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/check-in — the staff Check-in button. Goes through the same check-in rules and
// record as the kiosk and the phone link. Outside the window it answers 409 CHECK_IN_REFUSED with the reason;
// repeating it with { override: true, reason } checks the customer in anyway and keeps the reason.
// Front desk holds checkin:*, so either permission is enough.
bookingsRouter.put('/:id/check-in', requireAnyPermission('bookings:*', 'checkin:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const existing = await bookingService.getBookingById(req.params.id, businessId);
    if (!existing) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }

    if (existing.customer_id) {
      const override = req.body?.override === true
        ? { reason: String(req.body.reason || 'Checked in by staff outside the check-in rules').slice(0, 500) }
        : undefined;
      try {
        await checkInByBookingId(req.params.id, authReq.tenantId, authReq.user.sub, businessId, override);
      } catch (e) {
        if (e instanceof CheckInRefused) { error(res, e.message, 'CHECK_IN_REFUSED', 409); return; }
        throw e;
      }
      success(res, await bookingService.getBookingById(req.params.id, businessId));
      return;
    }

    // A walk-in by name has no customer to record a check-in against: plain status change.
    const result = await lifecycleService.checkInBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) { error(res, result.error!, 'INVALID_TRANSITION', 400); return; }
    await notifyArrival(req.params.id);
    success(res, result.booking);
  } catch (err: any) {
    console.error('Check-in error:', err);
    error(res, msg('errors:bookings.failedToCheckIn'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/start — start the session of a customer who is waiting.
bookingsRouter.put('/:id/start', requireAnyPermission('bookings:*', 'checkin:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await lifecycleService.startBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    success(res, result.booking);
  } catch (err: any) {
    console.error('Failed to start session', err?.message || err);
    error(res, msg('errors:bookings.failedToStartTheSession'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/ready — tell a waiting customer "ready for you" (their screen and an email).
bookingsRouter.put('/:id/ready', requireAnyPermission('bookings:*', 'checkin:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await lifecycleService.markReady(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    const emailed = result.customer ? await sendReadyNotification(req.params.id) : false;
    success(res, { ...result.booking, emailed });
  } catch (err: any) {
    console.error('Failed to call customer in', err?.message || err);
    error(res, msg('errors:bookings.failedToSendTheMessage'), 'INTERNAL_ERROR', 500);
  }
});
// PUT /api/v1/bookings/:id/complete
bookingsRouter.put('/:id/complete', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const result = await lifecycleService.completeBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    success(res, result.booking);
  } catch (err: any) {
    console.error('Failed to complete booking', err?.message || err);
    error(res, msg('errors:bookings.failedToCompleteBooking'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/reset
bookingsRouter.put('/:id/reset', requireAnyPermission('bookings:*', 'checkin:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const result = await lifecycleService.resetBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId);
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    success(res, result.booking);
  } catch (err: any) {
    console.error('Failed to reset booking', err?.message || err);
    error(res, msg('errors:bookings.failedToResetBooking'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/:id/no-show-preview — the no-show fee and the card it would be charged to
bookingsRouter.get('/:id/no-show-preview', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const preview = await lifecycleService.getNoShowPreview(req.params.id, businessId);
    if (!preview) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    success(res, preview);
  } catch (err: any) {
    console.error('Failed to preview no-show', err?.message || err);
    error(res, msg('errors:bookings.failedToPreviewNoShow'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/no-show — body { charge?: boolean }: false waives the option's fee
bookingsRouter.put('/:id/no-show', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const charge = req.body?.charge;
    if (charge !== undefined && typeof charge !== 'boolean') { error(res, msg('errors:bookings.chargeMustBeTrueOrFalse'), 'VALIDATION_ERROR', 400); return; }

    const result = await lifecycleService.noShowBooking(req.params.id, businessId, authReq.user.sub, authReq.tenantId, { charge });
    if (!result.success) {
      const status = isMessage(result.error, 'errors:bookings.bookingNotFound', 'errors:charts.bookingNotFound', 'errors:checkIn.bookingNotFound', 'errors:resources.bookingNotFound', 'errors:addons.bookingNotFound', 'errors:checkinQr.bookingNotFound', 'errors:checkout.bookingNotFound', 'errors:widgetBooking.bookingNotFound') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'INVALID_TRANSITION', status);
      return;
    }
    success(res, { ...result.booking, no_show_fee: result.no_show_fee ?? 0, fee: result.fee });
  } catch (err: any) {
    console.error('Failed to mark no-show', err?.message || err);
    error(res, msg('errors:bookings.failedToMarkNoShow'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/reschedule
bookingsRouter.put('/:id/reschedule', requirePermission('bookings:*'), validate(rescheduleSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const result = await lifecycleService.rescheduleBooking(
      req.params.id, businessId, req.body.start_time, req.body.staff_id,
      authReq.user.sub, authReq.tenantId,
    );

    if (!result.success) {
      const status = messageHas(result.error, 'not found') ? 404 : 400;
      error(res, result.error!, status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', status);
      return;
    }
    success(res, result.booking);
  } catch (err: any) {
    console.error('Failed to reschedule booking', err?.message || err);
    error(res, msg('errors:bookings.failedToRescheduleBooking'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id — Full booking update (change service, variant, staff, time, notes)
const updateBookingSchema = Joi.object({
  service_id: Joi.string().uuid(),
  variant_id: Joi.string().uuid(),
  staff_id: Joi.string().uuid().allow(null),
  location_id: Joi.string().uuid(),
  start_time: Joi.string().isoDate(),
  notes: Joi.string().allow('', null),
  customer_id: Joi.string().uuid().allow(null),
  walk_in_name: Joi.string().allow('', null),
  participant_count: Joi.number().integer().min(1),
  override_rules: Joi.boolean(),
  // Swap the card held for the reservation (null removes it where the service does not need one)
  payment_method_id: Joi.string().uuid().allow(null),
  // Pay with another membership or package, or normally (null) (spec 51, gap 19)
  benefit: benefitSchema.allow(null),
  // The appointment's add-ons from now on (svc_addons ids) (spec 51, gap 15)
  addons: Joi.array().items(Joi.string().uuid()).max(50),
});

bookingsRouter.put('/:id', requirePermission('bookings:*'), validate(updateBookingSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const existing = await bookingService.getBookingById(req.params.id, businessId);
    if (!existing) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    // What it was before, for its history: each field changed is recorded before and after (spec 51, gap 18).
    const history = await import('../services/booking-history.service');
    const before = await history.snapshotBooking(req.params.id);

    // Build update fields
    const updates: Record<string, any> = {};
    if (req.body.service_id !== undefined) updates.service_id = req.body.service_id;
    if (req.body.variant_id !== undefined) updates.variant_id = req.body.variant_id;
    if (req.body.staff_id !== undefined) updates.staff_id = req.body.staff_id;
    // the location can change with the day and time (CAL-19: also for paid future bookings)
    if (req.body.location_id !== undefined) updates.location_id = req.body.location_id;
    if (req.body.customer_id !== undefined) updates.customer_id = req.body.customer_id;
    if (req.body.walk_in_name !== undefined) updates.walk_in_name = req.body.walk_in_name || null;
    if (req.body.participant_count !== undefined) updates.participant_count = req.body.participant_count;
    if (req.body.notes !== undefined) updates.notes = req.body.notes;

    // The held card (Reservation Payment Rule, spec 51 gap 5). A card belongs to one customer, so a
    // change of customer drops the old one; a service with "Card required" must still end up with a card.
    {
      const finalCustomer: string | null = updates.customer_id !== undefined ? updates.customer_id : existing.customer_id;
      const finalService: string = updates.service_id || existing.service_id;
      const customerChanged = updates.customer_id !== undefined && String(updates.customer_id ?? '') !== String(existing.customer_id ?? '');
      let card: string | null = customerChanged ? null : (existing.payment_method_id ?? null);
      if (req.body.payment_method_id !== undefined) card = req.body.payment_method_id;
      try {
        if (card && finalCustomer) await reservationCard.assertCustomerCard(card, businessId, finalCustomer);
        if (!finalCustomer) card = null;
        // Only asked when the card, the customer or the service changes, so a booking made before the
        // service needed a card can still be edited.
        const serviceChanged = updates.service_id !== undefined && updates.service_id !== existing.service_id;
        const cardTouched = req.body.payment_method_id !== undefined || customerChanged || serviceChanged;
        // Paid with a membership or package (chosen now, or held already): no card is needed.
        const coveredNow = req.body.benefit !== undefined
          ? !!req.body.benefit
          : !!(await (await import('../services/benefits.service')).bookingBenefit(req.params.id));
        if (!card && cardTouched && !coveredNow && await reservationCard.cardIsRequired(finalService, businessId, finalCustomer)) {
          throw new reservationCard.ReservationCardError(msg('errors:bookings.thisServiceNeedsACardFor'), 'CARD_REQUIRED');
        }
      } catch (e) {
        if (e instanceof reservationCard.ReservationCardError) { error(res, e.message, e.code, 400); return; }
        throw e;
      }
      if (card !== (existing.payment_method_id ?? null)) {
        updates.payment_method_id = card;
        updates.card_saved_at = card ? new Date().toISOString() : null;
        updates.card_saved_by = card ? authReq.user.sub : null;
      }
    }

    // Pay with another membership or package, or normally (spec 51, gap 19).
    const benefits = await import('../services/benefits.service');
    const setBenefit = async (): Promise<string | null> => {
      if (req.body.benefit === undefined) return null;
      try { await benefits.setBookingBenefit(req.params.id, req.body.benefit, authReq.user.sub); return null; }
      catch (e) { if (e instanceof benefits.BenefitError) return e.message; throw e; }
    };
    // The add-ons (spec 51, gap 15): those chosen now, checked against the service it will have; or,
    // when the service changes, those the new service does not offer are dropped (and said so).
    const addonsService = await import('../services/addons.service');
    const finalServiceId: string = updates.service_id || existing.service_id;
    const serviceChanging = updates.service_id !== undefined && updates.service_id !== existing.service_id;
    if (req.body.addons !== undefined) {
      try { await addonsService.assertOffered(finalServiceId, businessId, (req.body.addons as string[]).filter((id) => !(existing.addons || []).some((a: { addon_id: string }) => a.addon_id === id) || serviceChanging)); }
      catch (e) { if (e instanceof addonsService.AddonError) { error(res, e.message, 'VALIDATION_ERROR', 400); return; } throw e; }
    }
    const applyAddons = async (): Promise<string[]> => {
      if (req.body.addons !== undefined) await addonsService.setBookingAddons(req.params.id, businessId, req.body.addons, authReq.user.sub);
      const dropped = serviceChanging ? await addonsService.dropUnofferedAddons(req.params.id, businessId, authReq.user.sub) : [];
      // An open order of the appointment follows (design 15.3).
      if (req.body.addons !== undefined || dropped.length > 0) {
        const { syncBookingOrder } = await import('../services/checkout.service');
        await syncBookingOrder(req.params.id);
      }
      return dropped;
    };

    if (Object.keys(updates).length === 0 && !req.body.start_time) {
      if (req.body.addons !== undefined) {
        try { await applyAddons(); }
        catch (e) { if (e instanceof addonsService.AddonError) { error(res, e.message, 'VALIDATION_ERROR', 400); return; } throw e; }
        await history.recordChanges(req.params.id, before, { userId: authReq.user.sub });
      }
      const benefitError = await setBenefit();
      if (benefitError) { error(res, benefitError, 'NOT_COVERED', 409); return; }
      success(res, { ...existing, addons: await addonsService.bookingAddons(req.params.id), benefit: await benefits.bookingBenefit(req.params.id) });
      return;
    }

    // A change of time, provider, service, variant, customer or headcount is checked exactly
    // like a new booking (opening hours, provider availability, conflicts, resources, capacity)
    // and the end time and price follow the variant. The edit screen used to write these
    // straight to the record, so it could double-book and kept the old length and price.
    const same = (k: string) => (k === 'start_time'
      ? new Date(req.body.start_time).getTime() === new Date(existing.start_time).getTime()
      : String(req.body[k] ?? '') === String((existing as any)[k] ?? ''));
    const slotChange = ['service_id', 'variant_id', 'staff_id', 'start_time', 'participant_count', 'customer_id']
      .some((k) => req.body[k] !== undefined && req.body[k] !== '' && !same(k));
    // CAL-19 / CAL-22 (11 Nov): started bookings can be corrected (staff, service, customer) until
    // checkout but not moved; paid ones keep their service, option, headcount and customer.
    const changed = (k: string) => req.body[k] !== undefined && req.body[k] !== '' && !same(k);
    const rules = await changeRules.getChangeRules(existing, businessId);
    const refused = changeRules.checkChange(rules, {
      start_time: changed('start_time') ? req.body.start_time : null,
      staff: changed('staff_id'),
      offering: changed('service_id') || changed('variant_id') || changed('participant_count'),
      customer: changed('customer_id'),
    });
    if (refused) { error(res, refused, 'INVALID_TRANSITION', 400); return; }
    if (changed('location_id') && !rules.can_move) { error(res, rules.reason || 'This booking can not be moved to another location.', 'INVALID_TRANSITION', 400); return; }

    const saved = await bookingService.withBookingLock(businessId, async () => {
      if (slotChange) {
        const offeringChanged = (req.body.service_id !== undefined && !same('service_id')) || (req.body.variant_id !== undefined && !same('variant_id'));
        const plan = await bookingService.planBookingChange({
          businessId, tenantId: authReq.tenantId, createdBy: authReq.user.sub,
          customerId: (updates.customer_id !== undefined ? updates.customer_id : existing.customer_id) || undefined,
          walkInName: updates.walk_in_name ?? existing.walk_in_name ?? undefined,
          serviceId: updates.service_id || existing.service_id,
          variantId: updates.variant_id || existing.variant_id,
          staffId: (updates.staff_id !== undefined ? updates.staff_id : existing.staff_id) || undefined,
          resourceId: (req.body.service_id !== undefined && !same('service_id')) ? undefined : (existing.resource_id || undefined),
          startTime: new Date(req.body.start_time || existing.start_time).toISOString(),
          participantCount: updates.participant_count ?? existing.participant_count ?? 1,
          overrideRules: req.body.override_rules === true,
          excludeBookingId: existing.id,
        });
        updates.start_time = plan.start_time;
        updates.end_time = plan.end_time;
        if (plan.staff_id) updates.staff_id = plan.staff_id;
        if (plan.resource_id) updates.resource_id = plan.resource_id;
        if (offeringChanged) { updates.price = plan.price; updates.booking_type = plan.booking_type; }
      }

    // Build SQL update
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;
    for (const [key, val] of Object.entries(updates)) {
      fields.push(`${key} = $${idx++}`);
      values.push(val);
    }
    fields.push('updated_at = NOW()');
    values.push(req.params.id, businessId);

    const { rows } = await adminPool.query(
      `UPDATE apt_bookings SET ${fields.join(', ')} WHERE id = $${idx++} AND business_id = $${idx} RETURNING *`,
      values,
    );
      return rows[0] || null;
    });

    if (!saved) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    if (slotChange && saved.customer_id && new Date(saved.start_time).getTime() !== new Date(existing.start_time).getTime()) {
      await createActivity({
        customerId: saved.customer_id, businessId, activityType: 'booking',
        description: `Booking ${saved.booking_reference} moved`,
        metadata: { booking_id: saved.id, old_start: existing.start_time, new_start: saved.start_time },
        createdBy: authReq.user.sub,
      }).catch(() => undefined);

      // Appointment reschedule email — this edit path moves the time without going
      // through rescheduleBooking, so fire the notice here too (old → new time).
      // Hydrate for service/staff names; skip when no customer email. Non-blocking.
      bookingService.getBookingById(saved.id, businessId)
        .then((full) => {
          if (full?.customer_email) return notificationsServiceForward.queueBookingReschedule(full, full.customer_email, existing.start_time);
        })
        .catch(() => undefined);
    }
    let addonsDropped: string[] = [];
    let addonsError: string | null = null;
    try { addonsDropped = await applyAddons(); }
    catch (e) { if (e instanceof addonsService.AddonError) addonsError = e.message; else throw e; }
    await history.recordChanges(req.params.id, before, { userId: authReq.user.sub });
    // The membership or package: the one chosen now, or the one held, checked again after the change.
    let benefitError = await setBenefit();
    if (req.body.benefit === undefined && slotChange) benefitError = await benefits.recheckBookingBenefit(req.params.id, authReq.user.sub);
    success(res, {
      ...saved, addons: await addonsService.bookingAddons(req.params.id), addons_dropped: addonsDropped, addons_error: addonsError,
      benefit: await benefits.bookingBenefit(req.params.id), benefit_error: benefitError,
    });
  } catch (err: any) {
    if (isBookingRefusal(err)) { error(res, err.message, /conflict/i.test(err.message) ? 'CONFLICT' : 'BOOKING_NOT_ALLOWED', 409); return; }
    console.error('Failed to update booking', err?.message || err);
    error(res, msg('errors:bookings.failedToUpdateBooking'), 'INTERNAL_ERROR', 500);
  }
});

// Update payment (spec 51, gap 22): how a saved appointment will be paid, and changing it.
const paymentStatus = { NOT_FOUND: 404, NOT_CHANGEABLE: 409, INVALID: 400, NOT_COVERED: 409 } as const;

// GET /api/v1/bookings/:id/payment — what pays for it now, and whether that can change
bookingsRouter.get('/:id/payment', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = req.query.business_id as string;
  if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
  const appointmentPayment = await import('../services/appointment-payment.service');
  try {
    success(res, await appointmentPayment.getAppointmentPayment(req.params.id, businessId));
  } catch (e) {
    if (e instanceof appointmentPayment.AppointmentPaymentError) { error(res, e.message, e.code, paymentStatus[e.code]); return; }
    console.error('Failed to read booking payment', (e as Error)?.message || e);
    error(res, msg('errors:bookings.failedToUpdateBooking'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/:id/payment — pay with this card or bank account, or this membership or package
const changePaymentSchema = Joi.object({
  payment_method_id: Joi.string().uuid(),
  benefit: benefitSchema,
}).xor('payment_method_id', 'benefit');
bookingsRouter.put('/:id/payment', requirePermission('bookings:*'), validate(changePaymentSchema), async (req: Request, res: Response) => {
  const authReq = req as AuthenticatedRequest;
  const businessId = req.query.business_id as string;
  if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
  const appointmentPayment = await import('../services/appointment-payment.service');
  try {
    const choice = req.body.benefit ? { benefit: req.body.benefit } : { payment_method_id: req.body.payment_method_id as string };
    success(res, await appointmentPayment.changeAppointmentPayment(req.params.id, businessId, choice, authReq.user.sub));
  } catch (e) {
    if (e instanceof appointmentPayment.AppointmentPaymentError) { error(res, e.message, e.code, paymentStatus[e.code]); return; }
    console.error('Failed to change booking payment', (e as Error)?.message || e);
    error(res, msg('errors:bookings.failedToUpdateBooking'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/bookings/:id/ical — Download iCal file
bookingsRouter.get('/:id/ical', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const booking = await bookingService.getBookingById(req.params.id, businessId);
    if (!booking) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }
    const ownCustomerId = await ownCustomerScope(req, businessId);
    if (ownCustomerId !== undefined && (ownCustomerId === null || booking.customer_id !== ownCustomerId)) { error(res, msg('errors:bookings.bookingNotFound'), 'NOT_FOUND', 404); return; }

    const ical =notificationsServiceForward.generateICal({
      booking_reference: booking.booking_reference,
      service_name: booking.service_name,
      start_time: booking.start_time,
      end_time: booking.end_time,
      staff_name: booking.staff_first_name ? `${booking.staff_first_name} ${booking.staff_last_name}` : undefined,
    });

    res.setHeader('Content-Type', 'text/calendar');
    res.setHeader('Content-Disposition', `attachment; filename="${booking.booking_reference}.ics"`);
    res.send(ical);
  } catch (err: any) {
    console.error('Failed to generate iCal', err?.message || err);
    error(res, msg('errors:bookings.failedToGenerateIcal'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// Slot Holds
// ============================================================

import * as holdService from '../services/slot-hold.service';

const createHoldSchema = Joi.object({
  business_id: Joi.string().uuid().required(),
  service_id: Joi.string().uuid().required(),
  variant_id: Joi.string().uuid().required(),
  staff_id: Joi.string().uuid().allow(null),
  resource_id: Joi.string().uuid().allow(null),
  start_time: Joi.string().isoDate().required(),
  end_time: Joi.string().isoDate().required(),
});

// POST /api/v1/bookings/hold — Hold a slot
bookingsRouter.post('/hold', requirePermission('bookings:*'), validate(createHoldSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const hold = await holdService.createHold({
      businessId: req.body.business_id,
      serviceId: req.body.service_id,
      variantId: req.body.variant_id,
      staffId: req.body.staff_id,
      resourceId: req.body.resource_id,
      startTime: req.body.start_time,
      endTime: req.body.end_time,
      heldBy: authReq.user.sub,
    });
    success(res, hold, undefined, 201);
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:slotHold.thisSlotIsAlreadyBeingHeld') || err.message.includes('already being held')) || (isMessage(err.message, 'errors:booking.staffMemberHasAConflictingBooking', 'errors:booking.resourceHasAConflictingBookingAt', 'errors:booking.customerHasAConflictingBookingAt', 'errors:slotHold.staffHasAConflictingBookingAt') || err.message.includes('conflict'))) {
      error(res, err.message, 'CONFLICT', 409);
    } else {
      error(res, msg('errors:bookings.failedToHoldSlot'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/bookings/hold/:id — Release a held slot
bookingsRouter.delete('/hold/:id', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const released = await holdService.releaseHold(req.params.id, authReq.user.sub);
    if (!released) { error(res, msg('errors:bookings.holdNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { released: true });
  } catch (err: any) {
    console.error('Failed to release hold', err?.message || err);
    error(res, msg('errors:bookings.failedToReleaseHold'), 'INTERNAL_ERROR', 500);
  }
});

// ============================================================
// Waitlist
// ============================================================

import * as waitlistService from '../services/waitlist.service';

const joinWaitlistSchema = Joi.object({
  customer_id: Joi.string().uuid().required(),
  slot_start_time: Joi.string().isoDate().required(),
  slot_end_time: Joi.string().isoDate().required(),
});

// POST /api/v1/bookings/:id/waitlist — Join waitlist (id = service_id here)
bookingsRouter.post('/:id/waitlist', requirePermission('bookings:*'), validate(joinWaitlistSchema), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    // Both the session's service and the person must belong to this business.
    const { rows: ownRows } = await adminPool.query(
      `SELECT (SELECT COUNT(*) FROM svc_services WHERE id = $1 AND business_id = $3)::int AS svc,
              (SELECT COUNT(*) FROM cus_customers WHERE id = $2 AND business_id = $3)::int AS cust`,
      [req.params.id, req.body.customer_id, businessId],
    );
    if (!ownRows[0].svc) { error(res, msg('errors:bookings.serviceNotFound'), 'NOT_FOUND', 404); return; }
    if (!ownRows[0].cust) { error(res, msg('errors:bookings.customerNotFound'), 'NOT_FOUND', 404); return; }

    const entry = await waitlistService.joinWaitlist(
      businessId, req.params.id, req.body.customer_id,
      req.body.slot_start_time, req.body.slot_end_time,
    );
    success(res, entry, undefined, 201);
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:membership.alreadyOnThisPlan', 'errors:waitlist.alreadyOnTheWaitlistForThis') || err.message.includes('Already on')) || messageHas(err.message, 'full')) {
      error(res, err.message, 'CONFLICT', 409);
    } else {
      console.error('Failed to join waitlist', err?.message || err);
      error(res, msg('errors:bookings.failedToJoinWaitlist'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/bookings/:id/waitlist — Leave waitlist
bookingsRouter.delete('/:id/waitlist', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const customerId = req.query.customer_id as string;
    const slotStartTime = req.query.slot_start_time as string;
    if (!customerId || !slotStartTime) {
      error(res, msg('errors:bookings.customerIdAndSlotStartTime'), 'VALIDATION_ERROR', 400);
      return;
    }

    const removed = await waitlistService.leaveWaitlist(req.params.id, slotStartTime, customerId, req.query.business_id as string | undefined);
    if (!removed) { error(res, msg('errors:bookings.waitlistEntryNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { removed: true });
  } catch (err: any) {
    console.error('Failed to leave waitlist', err?.message || err);
    error(res, msg('errors:bookings.failedToLeaveWaitlist'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/bookings/waitlist/:entryId/confirm — Confirm waitlist promotion
bookingsRouter.put('/waitlist/:entryId/confirm', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // Resolve customer from user
    const customerId = req.query.customer_id as string;
    if (!customerId) { error(res, msg('errors:bookings.customerIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await waitlistService.confirmPromotion(req.params.entryId, customerId, { businessId, tenantId: authReq.tenantId, userId: authReq.user.sub });
    if (!result.confirmed) {
      error(res, result.error!, 'VALIDATION_ERROR', 400);
      return;
    }
    success(res, { confirmed: true, booking: result.booking });
  } catch (err: any) {
    console.error('Failed to confirm waitlist', err?.message || err);
    error(res, msg('errors:bookings.failedToConfirmWaitlist'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// Recurring Bookings
// ============================================================

import * as recurringService from '../services/recurring-bookings.service';
import { msg, isMessage, messageHas } from '../i18n';

const createRecurringSchema = Joi.object({
  business_id: Joi.string().uuid().required(),
  customer_id: Joi.string().uuid().required(),
  service_id: Joi.string().uuid().required(),
  variant_id: Joi.string().uuid().required(),
  staff_id: Joi.string().uuid().allow(null),
  recurrence_pattern: Joi.string().valid('weekly', 'biweekly', 'monthly').required(),
  day_of_week: Joi.number().integer().min(0).max(6).allow(null),
  day_of_month: Joi.number().integer().min(1).max(31).allow(null),
  start_time: Joi.string().pattern(/^\d{2}:\d{2}$/).required(),
  end_type: Joi.string().valid('ongoing', 'count', 'date').default('ongoing'),
  end_count: Joi.number().integer().min(1).allow(null),
  end_date: Joi.string().isoDate().allow(null),
});

// POST /api/v1/bookings/recurring — Create recurring series
bookingsRouter.post('/recurring', requirePermission('bookings:*'), validate(createRecurringSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await recurringService.createRecurringSeries({
      businessId: req.body.business_id,
      customerId: req.body.customer_id,
      serviceId: req.body.service_id,
      variantId: req.body.variant_id,
      staffId: req.body.staff_id,
      recurrencePattern: req.body.recurrence_pattern,
      dayOfWeek: req.body.day_of_week,
      dayOfMonth: req.body.day_of_month,
      startTime: req.body.start_time,
      endType: req.body.end_type,
      endCount: req.body.end_count,
      endDate: req.body.end_date,
      createdBy: authReq.user.sub,
      tenantId: authReq.tenantId,
    });

    success(res, result, undefined, 201);
  } catch (err: any) {
    if (messageHas(err.message, 'required')) {
      error(res, err.message, 'VALIDATION_ERROR', 400);
    } else {
      error(res, msg('errors:bookings.failedToCreateRecurringSeries'), 'INTERNAL_ERROR', 500);
    }
  }
});

// (GET /api/v1/bookings/recurring/:seriesId registered above, before /:id)

// PUT /api/v1/bookings/recurring/:seriesId/cancel — Cancel future occurrences
bookingsRouter.put('/recurring/:seriesId/cancel', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:bookings.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }

    const result = await recurringService.cancelSeries(req.params.seriesId, businessId, authReq.user.sub, authReq.tenantId);
    success(res, result);
  } catch (err: any) {
    console.error('Failed to cancel series', err?.message || err);
    error(res, msg('errors:bookings.failedToCancelSeries'), 'INTERNAL_ERROR', 500);
  }
});


// (Calendar and Rules routes registered above, before /:id)
// (iCal route uses /:id/ical which is fine since it's a sub-path)
