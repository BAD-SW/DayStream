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
import * as registrationService from '../services/event-registration.service';
import * as waitlistService from '../services/event-waitlist.service';
import * as checkinService from '../services/event-checkin.service';
import * as commsService from '../services/event-communications.service';
import * as reportsService from '../services/event-reports.service';
import * as customerEvents from '../services/customer-events.service';
import { EventFeeError } from '../services/event-fees.service';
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
  if (err instanceof EventFeeError) { error(res, err.message, err.code, err.status); return; }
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
    success(res, await customerEvents.finishRegistrationPayment(reg.id, String(req.body.provider_reference || ''), authReq.user.sub, authReq.tenantId));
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
    // An offer given back: the places go to the next people in line.
    await waitlistService.promoteFromWaitlist(done[0].event_id).catch(() => undefined);
    success(res, done[0]);
  } catch (err: any) { customerEventError(res, err, 'Failed to leave the waitlist'); }
});

// Reception takes the payment of a place held for payment at reception (or at the door): the
// registration fee's order is opened in the hosting business and paid through Checkout, which
// confirms the place.
eventsRouter.post('/registrations/:rid/checkout', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows } = await adminPool.query('SELECT status FROM evt_registrations WHERE id = $1', [req.params.rid]);
    if (rows[0]?.status !== 'pending') { error(res, msg('errors:events.onlyAPlaceWaitingForPayment'), 'CONFLICT', 409); return; }
    // Opened from Check in: once the fee is paid the person is checked in too (part 5b-2). Pay now: paid only.
    await adminPool.query('UPDATE evt_registrations SET check_in_on_payment = $2 WHERE id = $1', [req.params.rid, req.body?.check_in === true]);
    const { orderId, hostId } = await customerEvents.createRegistrationOrder(req.params.rid, authReq.user.sub);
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

// Staff cancelling a place refund it through the same path as a customer cancelling (design 6.10):
// what was paid goes back as the business set it (card or account credit), the open order is voided,
// the waiting list is offered the place and the customer is told. Staff are not held to the
// customers' cancellation limits.
eventsRouter.put('/registrations/:rid/cancel', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // As for an appointment: staff decide whether the late-cancel fee applies ('apply', else waived), where
    // any refund goes (or none), and may give a reason, told to the customer.
    const refundTo = ['original', 'account_credit', 'none'].includes(req.body?.refund_to) ? req.body.refund_to : undefined;
    success(res, await customerEvents.cancelOwnRegistration({
      registrationId: req.params.rid, tenantId: authReq.tenantId, userId: authReq.user.sub, byCustomer: false,
      lateFee: req.body?.late_fee === 'apply' ? 'apply' : 'waive', refundTo,
      reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null,
    }));
  } catch (err: any) { customerEventError(res, err, 'Failed to cancel'); }
});

// No-show, as for an appointment (part 5c): what marking the person a no-show would charge, and to which card.
eventsRouter.get('/registrations/:rid/no-show-preview', requirePermission('bookings:read'), async (req: Request, res: Response) => {
  try {
    const { noShowPreview } = await import('../services/event-fees.service');
    success(res, await noShowPreview(req.params.rid, (req as AuthenticatedRequest).tenantId));
  } catch (err: any) { customerEventError(res, err, 'Failed to preview the no-show'); }
});

// Staff mark a person a no-show, as for an appointment, charging the no-show fee or not (their choice).
eventsRouter.put('/registrations/:rid/no-show', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { markNoShow } = await import('../services/event-fees.service');
    success(res, await markNoShow(req.params.rid, req.body?.charge !== false, authReq.user.sub, authReq.tenantId));
  } catch (err: any) { customerEventError(res, err, 'Failed to mark the no-show'); }
});

eventsRouter.put('/registrations/:rid/check-in', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const reg = await checkinService.checkInManual(req.params.rid);
    success(res, reg);
  } catch (err: any) {
    // The registration fee is still to pay: the screen opens Checkout for it (design 6.9).
    if (err instanceof checkinService.FeeUnpaidError) { error(res, err.message, err.code, 409); return; }
    error(res, err.message || 'Failed to check in', 'NOT_FOUND', 404);
  }
});

// A registration with a fee to pay is held as "pending" until it is paid; staff confirm it when the money is in.
eventsRouter.put('/registrations/:rid/confirm', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try { success(res, await registrationService.confirmRegistration(req.params.rid)); }
  catch (err: any) { error(res, err.message || 'Failed to confirm', 'CONFLICT', 409); }
});

// Staff give a waiting person their place now (stage 5b): they are registered for the people of their
// entry, with a registration fee to pay at reception (a member admitted by their membership is
// confirmed). A customer takes an offer by registering (POST /:id/register).
eventsRouter.put('/waitlist/:wid/confirm', requirePermission('bookings:*'), async (req: Request, res: Response) => {
  try {
    const { rows: w } = await adminPool.query(
      `SELECT event_id, customer_id, group_size FROM evt_waitlist WHERE id = $1 AND status IN ('waiting', 'notified')`, [req.params.wid]);
    if (!w[0]) { error(res, msg('errors:events.waitlistEntryNotFound'), 'NOT_FOUND', 404); return; }
    const registration = await registrationService.registerForEvent(w[0].event_id, {
      customerId: w[0].customer_id, groupSize: w[0].group_size, payAt: 'reception', waitlistEntryId: req.params.wid,
    });
    await customerEvents.queueEventEmail(registration.id, registration.status === 'confirmed' ? 'confirmed' : 'reserved');
    success(res, { registration });
  } catch (err: any) {
    if (isMessage(err.message, 'errors:eventRegistration.eventIsAtCapacity')) { error(res, err.message, 'CONFLICT', 409); return; }
    error(res, err.message || 'Failed to confirm', 'NOT_FOUND', 404);
  }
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
  // The registration fee per person, in cents (design 6.9); null for a free event.
  fee_cents: Joi.number().integer().min(1).max(100000000).allow(null),
  who_can_register: Joi.string().valid('everyone', 'members', 'first_time'),
  // How long a waiting-list offer holds the place on a paid event (stage 5b).
  offer_hold_hours: Joi.number().integer().min(1).max(168),
  // The Reservation Payment Rule of a paid event (part 5b-2).
  payment_rule: Joi.string().valid('no_card', 'card_required', 'charge_at_booking'),
  // Late-cancel and no-show fees (part 5c): fixed amounts in cents; null or 0: none.
  late_cancel_fee_cents: Joi.number().integer().min(0).max(100000000).allow(null),
  late_cancel_hours: Joi.number().integer().min(1).max(720).allow(null),
  no_show_fee_cents: Joi.number().integer().min(0).max(100000000).allow(null),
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
const scopeField = { scope: Joi.string().valid('this', 'later') };
const updateEventSchema = Joi.object({ ...eventFields, ...scopeField, repeat: repeatSchema, business_id: Joi.string().uuid() }).min(1);
const scheduleSchema = Joi.object({
  business_id: Joi.string().uuid(),
  event: Joi.object({ ...eventFields, title: eventFields.title.required(), start_time: eventFields.start_time.required(), end_time: eventFields.end_time.required() }),
  from_event_id: Joi.string().uuid(),
  repeat: repeatSchema.required(),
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

// The two card rules of the Reservation Payment Rule need the business to take payments online (part 5b-2).
async function paymentRuleProblem(rule: unknown, businessId: string): Promise<string | null> {
  if (rule !== 'card_required' && rule !== 'charge_at_booking') return null;
  return (await customerEvents.canPayOnline(businessId)) ? null : msg('errors:event.paymentRuleNeedsOnlinePayments');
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
    const ruleProblem = await paymentRuleProblem(req.body.payment_rule, businessId);
    if (ruleProblem) { error(res, ruleProblem, 'VALIDATION_ERROR', 400); return; }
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
      const ruleProblem = await paymentRuleProblem(req.body.event.payment_rule, businessId);
      if (ruleProblem) { error(res, ruleProblem, 'VALIDATION_ERROR', 400); return; }
    }
    success(res, await schedules.createSchedule(authReq.tenantId, businessId, {
      event: req.body.event, repeat: req.body.repeat, fromEventId: req.body.from_event_id,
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
    const ruleProblem = await paymentRuleProblem(req.body.payment_rule, businessId);
    if (ruleProblem) { error(res, ruleProblem, 'VALIDATION_ERROR', 400); return; }
    const { business_id: _b, scope, repeat, ...input } = req.body;
    void _b;
    // A repeating session: this session only (marked as changed from its schedule), or this and later.
    const out = await schedules.changeSession(req.params.id, authReq.tenantId, businessId, { scope: scope === 'later' ? 'later' : 'this', input, repeat }, authReq.user.sub);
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
    const byCustomer = !canManageEvents(req);
    // Who joins the waiting list when the event is full: the person's record at the hosting business,
    // with the card chosen for them kept (not charged) for when they accept an offer.
    let waitlistCustomer = customerId;
    let waitlistCard: string | null = null;
    try {
      await customerEvents.assertNotAlreadyRegistered(req.params.id, customerId);
      // A customer registers themself only for an event open to them (criterion 7: everyone,
      // members, or first-time customers); staff can register anyone of the business.
      if (byCustomer) await customerEvents.assertCustomerMayRegister(req.params.id, own);
      const { paid, paymentRule } = await customerEvents.registrationTerms(req.params.id);
      const hostId = paid ? await customerEvents.hostBusinessId(req.params.id) : null;
      // The registration fee is sold by the hosting business, to the person's record there.
      const registrant = paid && hostId ? await customerEvents.hostCustomerId(hostId, customerId, authReq.user.sub) : customerId;
      waitlistCustomer = registrant;
      // Nothing to pay: a free event, or a member admitted by their membership coming alone.
      const admitted = paid && hostId ? !!(await registrationService.admissionEnrollment(adminPool, registrant, hostId)) : false;
      const toPay = paid && registrationService.chargedPeople(groupSize, admitted ? 'member' : null) > 0;
      // The event's Reservation Payment Rule decides how the fee is paid (part 5b-2), not the customer:
      // charged at reservation is paid online by a customer and at Checkout straight away by staff;
      // otherwise it is paid at reception, a card held for the place when the rule asks for one.
      const rule = toPay ? paymentRule : 'no_card';
      const payAt: 'online' | 'reception' = rule === 'charge_at_booking' && byCustomer ? 'online' : 'reception';
      if (payAt === 'online' && !(await customerEvents.canPayOnline(hostId))) {
        error(res, msg('errors:events.payingOnlineIsNotAvailableFor'), 'VALIDATION_ERROR', 400); return;
      }
      // A person with a live waiting-list offer takes it by registering: its held places are theirs (stage 5b).
      const offer = await customerEvents.liveOfferFor(req.params.id, customerId);
      // The card held for the place: a saved card of theirs, or one just captured. Joining the waiting
      // list never takes a card (owner), so a full event goes to the waiting list without one.
      let paymentMethodId: string | null = null;
      if (rule === 'card_required') {
        const { assertCustomerCard } = await import('../services/reservation-card.service');
        if (typeof req.body.payment_method_id === 'string' && req.body.payment_method_id) {
          await assertCustomerCard(req.body.payment_method_id, hostId!, registrant);
          paymentMethodId = req.body.payment_method_id;
        } else if (req.body.card_capture && typeof req.body.card_capture === 'object') {
          const { storePaymentMethod } = await import('../services/payment-methods.service');
          paymentMethodId = (await storePaymentMethod({ ownerLevel: 'customer', tenantId: authReq.tenantId, businessId: hostId, customerId: registrant }, 'card', req.body.card_capture)).id;
        }
        // A card chosen goes with them to the waiting list if the event is full (kept, not charged).
        waitlistCard = paymentMethodId;
        if (!paymentMethodId) {
          if (await registrationService.hasRoomFor(req.params.id, groupSize, offer?.id ?? null)) {
            throw new customerEvents.CustomerEventError(msg('errors:eventOffers.addACard'), 400, 'CARD_REQUIRED');
          }
          throw new Error(msg('errors:eventRegistration.eventIsAtCapacity'));
        }
      }
      const reg = await registrationService.registerForEvent(req.params.id, {
        customerId: registrant,
        attendeeInfo: req.body.attendee_info, groupSize, payAt,
        source: !byCustomer && req.body.source === 'door' ? 'door' : 'registered',
        waitlistEntryId: offer?.id,
        paymentMethodId,
      });
      let payment: any = null;
      if (toPay && payAt === 'online') {
        try {
          const { orderId } = await customerEvents.createRegistrationOrder(reg.id, authReq.user.sub);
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
      // Charged at reservation, registered by staff: the fee is taken at Checkout now, as for an appointment.
      const takePayment = rule === 'charge_at_booking' && !byCustomer && reg.status === 'pending';
      if (reg.status === 'confirmed') await customerEvents.queueEventEmail(reg.id, 'confirmed');
      else if (payAt === 'reception' && !takePayment) await customerEvents.queueEventEmail(reg.id, 'reserved');
      success(res, { ...reg, payment, take_payment: takePayment }, undefined, 201);
    } catch (err: any) {
      // Full: the person goes on the waitlist instead of being turned away, and is told they are waiting.
      if (!(isMessage(err.message, 'errors:eventRegistration.eventIsAtCapacity', 'errors:resourceBookings.resourceAtCapacityForThisTime') || err.message?.includes('at capacity'))) throw err;
      const entry = await waitlistService.addToWaitlist(req.params.id, waitlistCustomer, groupSize, waitlistCard);
      const { queueWaitlistEmail } = await import('../services/event-offers.service');
      await queueWaitlistEmail(entry.id, 'joined');
      success(res, { waitlisted: true, ...entry }, undefined, 202);
    }
  } catch (err: any) {
    if (err instanceof customerEvents.CustomerEventError) error(res, err.message, err.code, err.status);
    else if ((isMessage(err.message, 'errors:staff.failedToGetCapacityConfig', 'errors:staff.failedToUpdateCapacityConfig', 'errors:staff.failedToCreateCapacityOverride', 'errors:booking.onlySpotSRemainingExceedsResource', 'errors:eventRegistration.eventIsAtCapacity', 'errors:resourceBookings.resourceAtCapacityForThisTime', 'errors:service.sharedGroupServicesRequireCapacityOf') || err.message?.includes('capacity'))) error(res, err.message, 'CONFLICT', 409);
    else error(res, err.message || 'Failed to register', 'VALIDATION_ERROR', 400);
  }
});

// A card capture for registering on an event whose rule takes a card (part 5b-2): for the person's record at
// the hosting business. A customer for themself; staff for a customer of the business.
eventsRouter.post('/:id/card-session', async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const customerId = String(req.body.customer_id || '');
    const own = await ownCustomerIds(req);
    if (!canManageEvents(req) && !own.includes(customerId)) { error(res, msg('errors:events.youCanRegisterYourselfOnly'), 'FORBIDDEN', 403); return; }
    const hostId = await customerEvents.hostBusinessId(req.params.id);
    if (!hostId || !UUID.test(customerId)) { error(res, msg('errors:events.customerNotFound'), 'NOT_FOUND', 404); return; }
    const registrant = await customerEvents.hostCustomerId(hostId, customerId, authReq.user.sub);
    const { beginCaptureSession } = await import('../services/payment-methods.service');
    success(res, await beginCaptureSession({ ownerLevel: 'customer', tenantId: authReq.tenantId, businessId: hostId, customerId: registrant }, 'card'), undefined, 201);
  } catch (err: any) {
    if (err?.code === 'NO_CONNECTION') { error(res, err.message, 'NO_CONNECTION', 409); return; }
    customerEventError(res, err, 'Failed to start the card capture');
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
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!subject || !content) return error(res, msg('errors:events.messageNeedsSubjectAndText'), 'VALIDATION_ERROR', 400);
    const record = await commsService.sendAdHoc(req.params.id, subject.slice(0, 300), content);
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
