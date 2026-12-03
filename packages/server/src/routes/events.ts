import { createActivity } from '../services/customer-activity.service';
import { Router, Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext, callerScope, ownCustomerIds } from '../auth/tenant-context';
import { adminPool } from '../db/pool';
import { requirePermission } from '../auth/permissions';
import { validate } from '../middleware/validate';
import { success, error } from '../utils/response';
import * as categoriesService from '../services/event-categories.service';
import * as eventService from '../services/event.service';
import * as schedules from '../services/event-schedules.service';
import * as ticketsService from '../services/event-tickets.service';
import * as registrationService from '../services/event-registration.service';
import * as waitlistService from '../services/event-waitlist.service';
import * as checkinService from '../services/event-checkin.service';
import * as commsService from '../services/event-communications.service';
import * as reportsService from '../services/event-reports.service';
import * as customerEvents from '../services/customer-events.service';
import { msg, isMessage, messageHas } from '../i18n';

export const eventsRouter = Router();

eventsRouter.use(authenticate);
eventsRouter.use(tenantContext);

// Every event belongs to one business (spec 51, gap 6, criterion 12). A record addressed by id on these
// routes must be of the business the request works in (its business_id, which tenantContext has checked
// the caller may use), or it does not exist for them. A customer's own routes (/customer/...) check the
// customer's records themselves.
const UUID = /^[0-9a-f-]{36}$/i;
function requestBusinessId(req: Request): string | null {
  const id = (req.query.business_id || req.body?.business_id) as string | undefined;
  return id && UUID.test(id) ? id : null;
}
function inOwnBusiness(sql: string, what: string) {
  return (req: Request, res: Response, next: NextFunction, id: string): void => {
    (async () => {
      const authReq = req as AuthenticatedRequest;
      const { rows } = UUID.test(id || '') ? await adminPool.query(sql, [id]) : { rows: [] as Array<{ tenant_id: string; business_id: string }> };
      const row = rows[0];
      const scope = await callerScope(authReq.user.sub);
      const sameTenant = !!row && (scope?.level === 'system' || row.tenant_id === authReq.tenantId);
      const customerRoute = req.path.startsWith('/customer/');
      if (!sameTenant || (!customerRoute && row.business_id !== requestBusinessId(req))) {
        res.status(404).json({ error: msg('errors:events.notFound', { what }), code: 'NOT_FOUND' });
        return;
      }
      next();
    })().catch(next);
  };
}
eventsRouter.param('id', inOwnBusiness('SELECT tenant_id, business_id FROM evt_events WHERE id = $1', 'Event'));
eventsRouter.param('cid', inOwnBusiness('SELECT tenant_id, business_id FROM evt_categories WHERE id = $1', 'Category'));
eventsRouter.param('rid', inOwnBusiness('SELECT e.tenant_id, e.business_id FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id WHERE r.id = $1', 'Registration'));
eventsRouter.param('wid', inOwnBusiness('SELECT e.tenant_id, e.business_id FROM evt_waitlist w JOIN evt_events e ON e.id = w.event_id WHERE w.id = $1', 'Waitlist entry'));

/** The business of a staff request (required on the staff routes). */
function businessOf(req: Request, res: Response): string | null {
  const id = requestBusinessId(req);
  if (!id) error(res, msg('errors:events.businessIdRequired'), 'VALIDATION_ERROR', 400);
  return id;
}

// Events are part of Bookings (gap 6): staff who may change bookings manage events.
const canManageEvents = (req: Request): boolean =>
  ((req as AuthenticatedRequest).user.permissions || []).some((p: string) => p === 'bookings:*' || p === '*:*');

function customerEventError(res: Response, err: any, fallback: string): void {
  if (err instanceof customerEvents.CustomerEventError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, err?.message || err);
  error(res, err?.message || fallback, 'INTERNAL_ERROR', 500);
}

// ============================================================
// Events for customers (THE-20): the organisation's events, their own registrations,
// paying online, cancelling within the hosting business's limits. A customer has no
// events permission; what they may see and do is decided by their own customer records.
// ============================================================

eventsRouter.get('/customer/events', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    success(res, await customerEvents.listForCustomer(authReq.tenantId, await ownCustomerIds(req)));
  } catch (err: any) { customerEventError(res, err, 'Failed to load events'); }
});

eventsRouter.get('/customer/my-events', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    success(res, await customerEvents.myEvents(authReq.tenantId, await ownCustomerIds(req)));
  } catch (err: any) { customerEventError(res, err, 'Failed to load your events'); }
});

eventsRouter.get('/customer/events/:id', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    success(res, await customerEvents.eventForCustomer(authReq.tenantId, req.params.id, await ownCustomerIds(req)));
  } catch (err: any) { customerEventError(res, err, 'Failed to load event'); }
});

/** The registration is one of the caller's own (or the caller manages events). */
async function ownRegistration(req: Request, rid: string) {
  const { rows } = await adminPool.query('SELECT id, customer_id, event_id, order_id, status FROM evt_registrations WHERE id = $1', [rid]);
  const own = await ownCustomerIds(req);
  if (!rows[0] || (!canManageEvents(req) && !own.includes(rows[0].customer_id))) return null;
  return rows[0];
}

// Finish an online payment: the card was confirmed in the browser; the server verifies it at
// the provider, completes the order and confirms the place.
eventsRouter.post('/customer/registrations/:rid/pay', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const reg = await ownRegistration(req, req.params.rid);
    if (!reg) { error(res, msg('errors:events.registrationNotFound'), 'NOT_FOUND', 404); return; }
    const ref = req.body.provider_reference as string;
    if (!ref) { error(res, msg('errors:events.providerReferenceRequired'), 'VALIDATION_ERROR', 400); return; }
    if (!reg.order_id) { error(res, msg('errors:events.thisRegistrationHasNoOnlinePayment'), 'CONFLICT', 409); return; }
    const { rows: o } = await adminPool.query('SELECT business_id, status FROM fin_orders WHERE id = $1', [reg.order_id]);
    const checkout = await import('../services/checkout.service');
    // A place released while the card was being confirmed: the order is open again so the
    // money taken is recorded, then the place is given back if one is free, or refunded.
    const released = reg.status === 'cancelled';
    if (o[0]?.status === 'voided' && released) await adminPool.query(`UPDATE fin_orders SET status = 'open' WHERE id = $1`, [reg.order_id]);
    if (o[0]?.status !== 'completed') {
      try {
        await checkout.completeOrder(reg.order_id, o[0].business_id, { paymentMethod: 'card', oneTimeChargeRef: ref, checkedOutBy: authReq.user.sub });
      } catch (e: any) { error(res, e.message || 'The payment was not completed', e.code || 'PAYMENT_DECLINED', 402); return; }
    }
    if (released) {
      const { rows: ev } = await adminPool.query(
        `SELECT e.capacity, (SELECT COALESCE(SUM(r.group_size), 0)::int FROM evt_registrations r WHERE r.event_id = e.id AND ${customerEvents.HOLDS_PLACE}) AS taken,
                (SELECT group_size FROM evt_registrations WHERE id = $2) AS size
           FROM evt_events e WHERE e.id = $1`, [reg.event_id, reg.id]);
      if (ev[0] && ev[0].taken + ev[0].size <= ev[0].capacity) {
        await adminPool.query(`UPDATE evt_registrations SET status = 'confirmed', cancelled_at = NULL, hold_expires_at = NULL WHERE id = $1`, [reg.id]);
      } else {
        await adminPool.query(`UPDATE evt_registrations SET status = 'pending' WHERE id = $1`, [reg.id]);
        const out = await customerEvents.cancelOwnRegistration({ registrationId: reg.id, tenantId: authReq.tenantId, userId: authReq.user.sub, byCustomer: false });
        error(res, msg('errors:events.thePlaceWasReleasedBeforeThe'), 'PLACE_RELEASED', 409);
        void out; return;
      }
    }
    const paidReg = await customerEvents.markRegistrationPaid(reg.id);
    await customerEvents.queueEventEmail(reg.id, 'confirmed');
    success(res, paidReg);
  } catch (err: any) { customerEventError(res, err, 'Failed to finish the payment'); }
});

eventsRouter.put('/customer/registrations/:rid/cancel', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const reg = await ownRegistration(req, req.params.rid);
    if (!reg) { error(res, msg('errors:events.registrationNotFound'), 'NOT_FOUND', 404); return; }
    const out = await customerEvents.cancelOwnRegistration({ registrationId: reg.id, tenantId: authReq.tenantId, userId: authReq.user.sub, byCustomer: true });
    const { rows: info } = await adminPool.query('SELECT c.business_id, e.title FROM cus_customers c, evt_events e WHERE c.id = $1 AND e.id = $2', [reg.customer_id, reg.event_id]);
    if (info[0]) {
      await createActivity({
        customerId: reg.customer_id, businessId: info[0].business_id, activityType: 'event',
        description: `Cancelled the registration for the event: ${info[0].title}`,
        metadata: { event_id: reg.event_id, registration_id: reg.id }, createdBy: authReq.user.sub,
      }).catch(() => undefined);
    }
    success(res, out);
  } catch (err: any) { customerEventError(res, err, 'Failed to cancel'); }
});

eventsRouter.delete('/customer/waitlist/:wid', async (req: Request, res: Response) => {
  try {
    const { rows } = await adminPool.query('SELECT customer_id FROM evt_waitlist WHERE id = $1', [req.params.wid]);
    const own = await ownCustomerIds(req);
    if (!rows[0] || (!canManageEvents(req) && !own.includes(rows[0].customer_id))) { error(res, msg('errors:events.waitlistEntryNotFound'), 'NOT_FOUND', 404); return; }
    const { rows: done } = await adminPool.query(
      `UPDATE evt_waitlist SET status = 'cancelled' WHERE id = $1 AND status IN ('waiting', 'notified') RETURNING *`, [req.params.wid]);
    if (!done[0]) { error(res, msg('errors:events.youAreNoLongerOnThis'), 'CONFLICT', 409); return; }
    success(res, done[0]);
  } catch (err: any) { customerEventError(res, err, 'Failed to leave the waitlist'); }
});

// Reception takes the payment of a place held for payment at reception: the ticket's order
// is opened in the hosting business and paid through checkout, which confirms the place.
eventsRouter.post('/registrations/:rid/checkout', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows } = await adminPool.query('SELECT status, ticket_tier_id FROM evt_registrations WHERE id = $1', [req.params.rid]);
    if (rows[0]?.status !== 'pending') { error(res, msg('errors:events.onlyAPlaceWaitingForPayment'), 'CONFLICT', 409); return; }
    const { orderId, hostId } = await customerEvents.createTicketOrder(req.params.rid, authReq.user.sub);
    success(res, { order_id: orderId, business_id: hostId });
  } catch (err: any) { customerEventError(res, err, 'Failed to open the payment'); }
});

// ============================================================
// Categories (before /:id): a business's own, in place of event types (criterion 11)
// ============================================================

function categoryError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof categoriesService.EventCategoryError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, (err as Error)?.message || err);
  error(res, fallback, 'INTERNAL_ERROR', 500);
}

eventsRouter.get('/categories', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await categoriesService.listCategories(businessId, { includeArchived: req.query.archived === 'true' })); }
  catch (err) { categoryError(res, err, 'Failed to list categories'); }
});

eventsRouter.post('/categories', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try { success(res, await categoriesService.createCategory(authReq.tenantId, businessId, req.body, authReq.user.sub), undefined, 201); }
  catch (err) { categoryError(res, err, 'Failed to create the category'); }
});

eventsRouter.put('/categories/:cid', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const category = await categoriesService.updateCategory(req.params.cid, authReq.tenantId, businessId, req.body, authReq.user.sub);
    if (!category) { error(res, msg('errors:eventCategories.notFound'), 'NOT_FOUND', 404); return; }
    success(res, category);
  } catch (err) { categoryError(res, err, 'Failed to save the category'); }
});

// ============================================================
// Registration management (before /:id to avoid conflict)
// ============================================================

eventsRouter.put('/registrations/:rid/cancel', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const reg = await registrationService.cancelRegistration(req.params.rid, authReq.tenantId);
    await customerEvents.queueEventEmail(reg.id, 'cancelled');
    success(res, reg);
  } catch (err: any) { error(res, err.message || 'Failed to cancel', 'NOT_FOUND', 404); }
});

eventsRouter.put('/registrations/:rid/transfer', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const reg = await registrationService.transferRegistration(req.params.rid, req.body.customer_id, authReq.tenantId);
    success(res, reg);
  } catch (err: any) { error(res, err.message || 'Failed to transfer', 'NOT_FOUND', 404); }
});

eventsRouter.put('/registrations/:rid/check-in', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const reg = await checkinService.checkInManual(req.params.rid);
    success(res, reg);
  } catch (err: any) { error(res, err.message || 'Failed to check in', 'NOT_FOUND', 404); }
});

// Waitlist confirm
// A paid ticket is held as "pending" until it is paid; staff confirm it when the money is in.
eventsRouter.put('/registrations/:rid/confirm', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try { success(res, await registrationService.confirmRegistration(req.params.rid)); }
  catch (err: any) { error(res, err.message || 'Failed to confirm', 'CONFLICT', 409); }
});

eventsRouter.put('/waitlist/:wid/confirm', async (req: Request, res: Response) => {
  try {
    const { rows: w } = await adminPool.query('SELECT event_id, customer_id, ticket_tier_id FROM evt_waitlist WHERE id = $1', [req.params.wid]);
    const own = await ownCustomerIds(req);
    if (!canManageEvents(req) && !own.includes(w[0]?.customer_id)) { error(res, msg('errors:events.insufficientPermissions'), 'FORBIDDEN', 403); return; }
    const entry = await waitlistService.confirmWaitlistSpot(req.params.wid);
    // Taking the place means being registered (confirming used to change the entry only).
    const registration = await registrationService.registerForEvent(w[0].event_id, { customerId: w[0].customer_id, ticketTierId: w[0].ticket_tier_id || undefined, groupSize: 1 } as any);
    await customerEvents.queueEventEmail(registration.id, registration.status === 'confirmed' ? 'confirmed' : 'reserved');
    success(res, { ...entry, registration });
  } catch (err: any) { error(res, err.message || 'Failed to confirm', 'NOT_FOUND', 404); }
});

// ============================================================
// Events: one business's, with their settings, staff and resources (criteria 3-12)
// ============================================================

function eventError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof eventService.EventChangeError) { error(res, err.message, err.code, err.status); return; }
  if (err instanceof categoriesService.EventCategoryError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, (err as Error)?.message || err);
  error(res, fallback, 'INTERNAL_ERROR', 500);
}

const staffSchema = Joi.object({ user_id: Joi.string().uuid().required(), role: Joi.string().valid('lead', 'assistant') });
const eventFields = {
  title: Joi.string().trim().min(1).max(200),
  description: Joi.string().allow('', null).max(10000),
  category_id: Joi.string().uuid().allow(null, ''),
  start_time: Joi.string().isoDate(),
  end_time: Joi.string().isoDate(),
  place_kind: Joi.string().valid('location', 'outside'),
  location_id: Joi.string().uuid().allow(null, ''),
  place_name: Joi.string().allow('', null).max(200),
  place_address: Joi.string().allow('', null).max(500),
  capacity: Joi.number().integer().min(1).allow(null),
  registration_required: Joi.boolean(),
  check_in_required: Joi.boolean(),
  is_free: Joi.boolean(),
  tax_category_id: Joi.string().uuid().allow(null, ''),
  cover_image_path: Joi.string().allow('', null).max(500),
  tags: Joi.array().items(Joi.string().max(50)).max(20).allow(null),
  cancellation_policy: Joi.string().allow('', null).max(2000),
  staff: Joi.array().items(staffSchema).max(20),
  resource_ids: Joi.array().items(Joi.string().uuid()).max(20),
};
const createEventSchema = Joi.object({ ...eventFields, title: eventFields.title.required(), start_time: eventFields.start_time.required(), end_time: eventFields.end_time.required(), business_id: Joi.string().uuid() });
// Repeating events (stage 2, criterion 10; design 6.7).
const repeatSchema = Joi.object({
  weekdays: Joi.array().items(Joi.number().integer().min(0).max(6)).min(1).max(7).required(),
  every_weeks: Joi.number().integer().min(1).max(52),
  ends: Joi.string().valid('never', 'on', 'after').required(),
  ends_on: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow(null, ''),
  ends_after: Joi.number().integer().min(1).max(500).allow(null),
});
const tierSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(), description: Joi.string().allow('', null).max(500),
  price: Joi.number().integer().min(0).required(), quantity_available: Joi.number().integer().min(1).allow(null),
  eligibility_type: Joi.string().valid('all', 'members_only', 'first_time'),
});
const scopeField = { scope: Joi.string().valid('this', 'later') };
const updateEventSchema = Joi.object({ ...eventFields, ...scopeField, repeat: repeatSchema, tiers: Joi.array().items(tierSchema).max(20), business_id: Joi.string().uuid() }).min(1);
const scheduleSchema = Joi.object({
  business_id: Joi.string().uuid(),
  event: Joi.object({ ...eventFields, title: eventFields.title.required(), start_time: eventFields.start_time.required(), end_time: eventFields.end_time.required() }),
  from_event_id: Joi.string().uuid(),
  repeat: repeatSchema.required(),
  tiers: Joi.array().items(tierSchema).max(20),
}).xor('event', 'from_event_id');
const previewSchema = Joi.object({
  business_id: Joi.string().uuid(),
  event: Joi.object({ ...eventFields, start_time: eventFields.start_time.required(), end_time: eventFields.end_time.required() }).required(),
  repeat: repeatSchema.required(),
  exclude_schedule_id: Joi.string().uuid().allow(null, ''),
  exclude_event_id: Joi.string().uuid().allow(null, ''),
});
const scopeSchema = Joi.object({ ...scopeField, business_id: Joi.string().uuid() });
const scopeOf = (req: Request): schedules.Scope => (req.body?.scope === 'later' || req.query.scope === 'later' ? 'later' : 'this');

// An event's tax category must be one of its business's (THE-20).
async function taxCategoryProblem(req: Request, businessId: string): Promise<string | null> {
  const id = req.body.tax_category_id;
  if (id === undefined || id === null || id === '') return null;
  const { rows } = UUID.test(id) ? await adminPool.query(
    'SELECT 1 FROM svc_tax_categories WHERE id = $1 AND business_id = $2', [id, businessId]) : { rows: [] as unknown[] };
  return rows.length ? null : msg('errors:events.taxCategoryNotFound');
}

eventsRouter.get('/', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const result = await eventService.getEvents(businessId, {
      categoryId: req.query.category_id as string, status: req.query.status as string,
      from: req.query.from as string, to: req.query.to as string, search: req.query.search as string,
      staffId: req.query.staff_id as string, deleted: req.query.deleted === 'true',
      page: req.query.page ? parseInt(req.query.page as string, 10) : 1,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
    });
    success(res, result.events, { page: result.page, limit: result.limit, total: result.total });
  } catch (err) { eventError(res, err, msg('errors:events.failedToListEvents')); }
});

eventsRouter.post('/', requirePermission('bookings:*'), validate(createEventSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const taxProblem = await taxCategoryProblem(req, businessId);
    if (taxProblem) { error(res, taxProblem, 'VALIDATION_ERROR', 400); return; }
    success(res, await eventService.createEvent(authReq.tenantId, businessId, req.body, authReq.user.sub), undefined, 201);
  } catch (err) { eventError(res, err, msg('errors:events.failedToCreateEvent')); }
});

// What an event at this time would clash with, before it is saved (criterion 14: a warning, never a refusal).
const clashCheckSchema = Joi.object({
  business_id: Joi.string().uuid(),
  start_time: Joi.string().isoDate().required(),
  end_time: Joi.string().isoDate().required(),
  staff_ids: Joi.array().items(Joi.string().uuid()).max(20).default([]),
  resource_ids: Joi.array().items(Joi.string().uuid()).max(20).default([]),
  location_id: Joi.string().uuid().allow(null, ''),
  event_id: Joi.string().uuid().allow(null, ''),
});
// The sessions a repeat would make in the next 12 weeks, each with its clash warnings.
eventsRouter.post('/schedules/preview', requirePermission('bookings:*'), validate(previewSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    success(res, await schedules.previewSessions(businessId, {
      event: req.body.event, repeat: req.body.repeat,
      excludeScheduleId: req.body.exclude_schedule_id || null, excludeEventId: req.body.exclude_event_id || null,
    }));
  } catch (err) { eventError(res, err, msg('errors:events.failedToGetEvent')); }
});

// Make an event repeat: from a saved event (it becomes the first session) or from the details given.
eventsRouter.post('/schedules', requirePermission('bookings:*'), validate(scheduleSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    if (req.body.event) {
      req.body.tax_category_id = req.body.event.tax_category_id;
      const taxProblem = await taxCategoryProblem(req, businessId);
      if (taxProblem) { error(res, taxProblem, 'VALIDATION_ERROR', 400); return; }
    }
    success(res, await schedules.createSchedule(authReq.tenantId, businessId, {
      event: req.body.event, repeat: req.body.repeat, tiers: req.body.tiers, fromEventId: req.body.from_event_id,
    }, authReq.user.sub), undefined, 201);
  } catch (err) { eventError(res, err, msg('errors:events.failedToCreateEvent')); }
});

eventsRouter.get('/schedules/:sid', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const schedule = UUID.test(req.params.sid) ? await schedules.getSchedule(req.params.sid, businessId) : null;
    if (!schedule) { error(res, msg('errors:eventSchedule.notFound'), 'NOT_FOUND', 404); return; }
    success(res, schedule);
  } catch (err) { eventError(res, err, msg('errors:events.failedToGetEvent')); }
});

eventsRouter.post('/check-clashes', requirePermission('bookings:*'), validate(clashCheckSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const { eventClashes } = await import('../services/busy-times.service');
    success(res, await eventClashes({
      businessId, start: req.body.start_time, end: req.body.end_time,
      staffIds: req.body.staff_ids, resourceIds: req.body.resource_ids,
      locationId: req.body.location_id || null, excludeEventId: req.body.event_id || null,
    }));
  } catch (err) { eventError(res, err, msg('errors:events.failedToGetEvent')); }
});

eventsRouter.get('/:id', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const event = await eventService.getEventById(req.params.id, businessId);
    if (!event) { error(res, msg('errors:events.eventNotFound'), 'NOT_FOUND', 404); return; }
    success(res, event);
  } catch (err) { eventError(res, err, msg('errors:events.failedToGetEvent')); }
});

eventsRouter.put('/:id', requirePermission('bookings:*'), validate(updateEventSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const taxProblem = await taxCategoryProblem(req, businessId);
    if (taxProblem) { error(res, taxProblem, 'VALIDATION_ERROR', 400); return; }
    const { business_id: _b, scope, repeat, tiers, ...input } = req.body;
    void _b;
    // A repeating session: this session only (marked as changed from its schedule), or this and later.
    const out = await schedules.changeSession(req.params.id, authReq.tenantId, businessId, { scope: scope === 'later' ? 'later' : 'this', input, repeat, tiers }, authReq.user.sub);
    if (out.scope === 'this') {
      if (!out.event) { error(res, msg('errors:events.eventNotFound'), 'NOT_FOUND', 404); return; }
      success(res, out.event);
      return;
    }
    const { scope: _s, ...later } = out;
    void _s;
    success(res, { ...later, event: later.event_id ? await eventService.getEventById(later.event_id, businessId) : null });
  } catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

// People counted at an event without registration (criterion 7).
eventsRouter.put('/:id/headcount', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const value = req.body.headcount === null || req.body.headcount === '' ? null : Number(req.body.headcount);
    const event = await eventService.setHeadcount(req.params.id, businessId, value);
    if (!event) { error(res, msg('errors:events.eventNotFound'), 'NOT_FOUND', 404); return; }
    success(res, event);
  } catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

// Back to draft, only while nobody is registered or waiting (decision 14).
eventsRouter.put('/:id/unpublish', requirePermission('bookings:*'), validate(scopeSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const out = await schedules.unpublishSessions(req.params.id, authReq.tenantId, businessId, scopeOf(req), authReq.user.sub);
    success(res, { ...out.event, unpublished: out.unpublished, kept: out.kept });
  }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

eventsRouter.put('/:id/publish', requirePermission('bookings:*'), validate(scopeSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const out = await schedules.publishSessions(req.params.id, authReq.tenantId, businessId, scopeOf(req), authReq.user.sub);
    success(res, { ...out.event, published: out.published });
  }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

eventsRouter.get('/:id/cancel-preview', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await schedules.cancelPreview(req.params.id, businessId, scopeOf(req))); }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

eventsRouter.put('/:id/cancel', requirePermission('bookings:*'), validate(scopeSchema), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try {
    const out = await schedules.cancelSessions(req.params.id, authReq.tenantId, businessId, scopeOf(req), authReq.user.sub);
    success(res, { ...out.event, cancelled: out.cancelled });
  }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

// Delete archives the event (it can be restored); refused while people are registered or waiting.
eventsRouter.delete('/:id', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try { success(res, await schedules.archiveSession(req.params.id, authReq.tenantId, businessId, authReq.user.sub)); }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

eventsRouter.put('/:id/restore', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const authReq = req as AuthenticatedRequest;
  try { success(res, await schedules.restoreSession(req.params.id, authReq.tenantId, businessId, authReq.user.sub)); }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

// The event's history (design 6.6): what was done to it and by whom, newest first.
eventsRouter.get('/:id/history', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    const entries = await eventService.eventHistory(req.params.id, businessId);
    if (!entries) { error(res, msg('errors:events.eventNotFound'), 'NOT_FOUND', 404); return; }
    success(res, entries);
  } catch (err) { eventError(res, err, msg('errors:events.failedToGetEvent')); }
});

eventsRouter.put('/:id/complete', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await eventService.completeEvent(req.params.id, (req as AuthenticatedRequest).tenantId, businessId)); }
  catch (err) { eventError(res, err, msg('errors:events.failedToUpdateEvent')); }
});

// ============================================================
// Ticket Tiers
// ============================================================

eventsRouter.get('/:id/tickets', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const tiers = await ticketsService.getTiers(req.params.id);
    success(res, tiers);
  } catch (err: any) { console.error('Failed to list tiers', err?.message || err); error(res, msg('errors:events.failedToListTiers'), 'INTERNAL_ERROR', 500); }
});

const ELIGIBILITY = ['all', 'members_only', 'first_time', 'custom'];

eventsRouter.post('/:id/tickets', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    if (req.body.eligibility_type !== undefined && !ELIGIBILITY.includes(req.body.eligibility_type)) {
      error(res, msg('errors:events.eligibilityTypeMustBeOneOf', { ELIGIBILITY: ELIGIBILITY.join(', ') }), 'VALIDATION_ERROR', 400); return;
    }
    const tier = await ticketsService.createTier(req.params.id, {
      name: req.body.name, description: req.body.description,
      price: req.body.price, quantityAvailable: req.body.quantity_available,
      availabilityStart: req.body.availability_start, availabilityEnd: req.body.availability_end,
      eligibilityType: req.body.eligibility_type, eligibilityConfig: req.body.eligibility_config,
      displayOrder: req.body.display_order,
    });
    success(res, tier, undefined, 201);
  } catch (err: any) { console.error('Failed to create tier', err?.message || err); error(res, msg('errors:events.failedToCreateTier'), 'INTERNAL_ERROR', 500); }
});

eventsRouter.put('/:id/tickets/:tid', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const tier = await ticketsService.updateTier(req.params.tid, req.params.id, req.body);
    if (!tier) { error(res, msg('errors:events.tierNotFound'), 'NOT_FOUND', 404); return; }
    success(res, tier);
  } catch (err: any) { console.error('Failed to update tier', err?.message || err); error(res, msg('errors:events.failedToUpdateTier'), 'INTERNAL_ERROR', 500); }
});

eventsRouter.delete('/:id/tickets/:tid', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const deleted = await ticketsService.deleteTier(req.params.tid, req.params.id);
    if (!deleted) { error(res, msg('errors:events.tierNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { deleted: true });
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:events.failedToListRegistrations', 'errors:eventTickets.cannotDeleteTierWithExistingRegistrations', 'errors:event.theEventWasNotCancelledOf') || err.message?.includes('registrations'))) error(res, err.message, 'VALIDATION_ERROR', 400);
    else error(res, msg('errors:events.failedToDeleteTier'), 'INTERNAL_ERROR', 500);
  }
});

// ============================================================
// Registration
// ============================================================

eventsRouter.post('/:id/register', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // A customer registers themself; staff who manage events register anyone of the organisation.
    const own = await ownCustomerIds(req);
    const customerId = req.body.customer_id as string;
    if (!canManageEvents(req) && !own.includes(customerId)) { error(res, msg('errors:events.youCanRegisterYourselfOnly'), 'FORBIDDEN', 403); return; }
    // Staff register a customer of the event's business (criterion 12); a customer registers themself.
    const { rows: person } = UUID.test(customerId || '') ? await adminPool.query(
      `SELECT 1 FROM cus_customers c JOIN sys_businesses b ON b.id = c.business_id
        WHERE c.id = $1 AND b.tenant_id = $2 AND c.status = 'active'
          AND ($3::boolean = false OR c.business_id = (SELECT business_id FROM evt_events WHERE id = $4))`,
      [customerId, authReq.tenantId, canManageEvents(req), req.params.id]) : { rows: [] as unknown[] };
    if (person.length === 0) { error(res, msg('errors:events.customerNotFound'), 'NOT_FOUND', 404); return; }
    const groupSize = req.body.group_size === undefined ? 1 : req.body.group_size;
    if (!Number.isInteger(groupSize) || groupSize < 1 || groupSize > 20) { error(res, msg('errors:events.groupSizeMustBeBetween1'), 'VALIDATION_ERROR', 400); return; }
    const payAt = req.body.pay_at === undefined ? 'reception' : req.body.pay_at;
    if (!['online', 'reception'].includes(payAt)) { error(res, msg('errors:events.payAtMustBeOnlineOr'), 'VALIDATION_ERROR', 400); return; }
    const byCustomer = !canManageEvents(req);
    try {
      await customerEvents.assertNotAlreadyRegistered(req.params.id, customerId);
      // A customer may choose only a ticket that is on sale and that they are eligible for
      // (members-only tickets need an active membership at the hosting business).
      let tier: any = null;
      if (byCustomer) tier = await customerEvents.assertCustomerMayRegister(req.params.id, req.body.ticket_tier_id, own);
      else if (req.body.ticket_tier_id) {
        const { rows: t } = await adminPool.query('SELECT price FROM evt_ticket_tiers WHERE id = $1 AND event_id = $2', [req.body.ticket_tier_id, req.params.id]);
        tier = t[0] || null;
      }
      const paid = !!tier && tier.price > 0;
      const hostId = paid ? await customerEvents.hostBusinessId(req.params.id) : null;
      if (paid && payAt === 'online' && !(await customerEvents.canPayOnline(hostId))) {
        error(res, msg('errors:events.payingOnlineIsNotAvailableFor'), 'VALIDATION_ERROR', 400); return;
      }
      // A paid ticket is sold by the hosting business, to the person's record there.
      const registrant = paid && hostId ? await customerEvents.hostCustomerId(hostId, customerId, authReq.user.sub) : customerId;
      const reg = await registrationService.registerForEvent(req.params.id, {
        customerId: registrant, ticketTierId: req.body.ticket_tier_id,
        attendeeInfo: req.body.attendee_info, groupSize, payAt,
        source: !byCustomer && req.body.source === 'door' ? 'door' : 'registered',
      });
      let payment: any = null;
      if (paid && payAt === 'online') {
        try {
          const { orderId } = await customerEvents.createTicketOrder(reg.id, authReq.user.sub);
          const { beginOneTimeOrderCharge } = await import('../services/walkin-payment.service');
          const session = await beginOneTimeOrderCharge(hostId!, orderId);
          payment = {
            order_id: orderId, provider_reference: session.providerReference, client_secret: session.clientSecret,
            publishable_key: session.publishableKey, amount: session.amountCents, currency: session.currency,
          };
        } catch (e: any) {
          await customerEvents.cancelOwnRegistration({ registrationId: reg.id, tenantId: authReq.tenantId, userId: authReq.user.sub, byCustomer: false }).catch(() => undefined);
          throw new customerEvents.CustomerEventError(e?.message || 'The online payment could not be started', 502, 'PAYMENT_UNAVAILABLE');
        }
      }
      // On the person's timeline, like a booking.
      const { rows: info } = await adminPool.query(
        'SELECT c.business_id, e.title FROM cus_customers c, evt_events e WHERE c.id = $1 AND e.id = $2', [customerId, req.params.id]);
      if (info[0]) {
        await createActivity({
          customerId, businessId: info[0].business_id, activityType: 'event',
          description: `Registered for the event: ${info[0].title}`,
          metadata: { event_id: req.params.id, registration_id: reg.id }, createdBy: authReq.user.sub,
        }).catch(() => undefined);
      }
      if (reg.status === 'confirmed') await customerEvents.queueEventEmail(reg.id, 'confirmed');
      else if (payAt === 'reception') await customerEvents.queueEventEmail(reg.id, 'reserved');
      success(res, { ...reg, payment }, undefined, 201);
    } catch (err: any) {
      // Full: the person goes on the waitlist instead of being turned away.
      if (!(isMessage(err.message, 'errors:eventRegistration.eventIsAtCapacity', 'errors:resourceBookings.resourceAtCapacityForThisTime') || err.message?.includes('at capacity'))) throw err;
      const entry = await waitlistService.addToWaitlist(req.params.id, customerId, req.body.ticket_tier_id);
      success(res, { waitlisted: true, ...entry }, undefined, 202);
    }
  } catch (err: any) {
    if (err instanceof customerEvents.CustomerEventError) error(res, err.message, err.code, err.status);
    else if ((isMessage(err.message, 'errors:staff.failedToGetCapacityConfig', 'errors:staff.failedToUpdateCapacityConfig', 'errors:staff.failedToCreateCapacityOverride', 'errors:booking.onlySpotSRemainingExceedsResource', 'errors:eventRegistration.eventIsAtCapacity', 'errors:resourceBookings.resourceAtCapacityForThisTime', 'errors:service.sharedGroupServicesRequireCapacityOf') || err.message?.includes('capacity')) || (isMessage(err.message, 'errors:eventRegistration.ticketTierSoldOut') || err.message?.includes('sold out'))) error(res, err.message, 'CONFLICT', 409);
    else error(res, err.message || 'Failed to register', 'VALIDATION_ERROR', 400);
  }
});

eventsRouter.get('/:id/registrations', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const result = await registrationService.getRegistrations(req.params.id, {
      status: req.query.status as string, customerId: req.query.customer_id as string,
      page: req.query.page ? parseInt(req.query.page as string, 10) : 1,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
    });
    success(res, result.registrations, { page: result.page, limit: result.limit, total: result.total });
  } catch (err: any) { console.error('Failed to list registrations', err?.message || err); error(res, msg('errors:events.failedToListRegistrations'), 'INTERNAL_ERROR', 500); }
});

// ============================================================
// Waitlist
// ============================================================

eventsRouter.get('/:id/waitlist', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const waitlist = await waitlistService.getWaitlist(req.params.id);
    success(res, waitlist);
  } catch (err: any) { console.error('Failed to get waitlist', err?.message || err); error(res, msg('errors:events.failedToGetWaitlist'), 'INTERNAL_ERROR', 500); }
});

// ============================================================
// Check-In
// ============================================================

eventsRouter.post('/:id/check-in/qr', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const reg = await checkinService.checkInByReference(req.body.reference_number, req.params.id);
    success(res, reg);
  } catch (err: any) { error(res, err.message || 'Check-in failed', 'NOT_FOUND', 404); }
});

eventsRouter.get('/:id/attendees', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const attendees = await checkinService.getAttendees(req.params.id);
    success(res, attendees);
  } catch (err: any) { console.error('Failed to get attendees', err?.message || err); error(res, msg('errors:events.failedToGetAttendees'), 'INTERNAL_ERROR', 500); }
});

eventsRouter.get('/:id/attendees/export', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const data = await reportsService.exportAttendeeList(req.params.id);
    success(res, data);
  } catch (err: any) { console.error('Failed to export', err?.message || err); error(res, msg('errors:events.failedToExport'), 'INTERNAL_ERROR', 500); }
});

// ============================================================
// Communications
// ============================================================

eventsRouter.post('/:id/communications', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const record = await commsService.sendAdHoc(req.params.id, req.body.subject, req.body.content);
    success(res, record, undefined, 201);
  } catch (err: any) { console.error('Failed to send', err?.message || err); error(res, msg('errors:events.failedToSend'), 'INTERNAL_ERROR', 500); }
});

eventsRouter.get('/:id/communications', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const history = await commsService.getCommunicationHistory(req.params.id);
    success(res, history);
  } catch (err: any) { console.error('Failed to get history', err?.message || err); error(res, msg('errors:events.failedToGetHistory'), 'INTERNAL_ERROR', 500); }
});

// ============================================================
// Reports (per-event)
// ============================================================

eventsRouter.get('/:id/reports', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const report = await reportsService.getEventReport(req.params.id);
    success(res, report);
  } catch (err: any) { console.error('Failed to get report', err?.message || err); error(res, msg('errors:events.failedToGetReport'), 'INTERNAL_ERROR', 500); }
});
