import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext, recordScopeIn } from '../auth/tenant-context';
import { requirePermission } from '../auth/permissions';
import { validate } from '../middleware/validate';
import { success, error } from '../utils/response';
import * as plansService from '../services/membership-plans.service';
import * as membershipService from '../services/membership.service';
import { msg, isMessage, messageHas } from '../i18n';

export const membershipsRouter = Router();

// Records on these routes are addressed by id alone: each must belong to a business the caller
// can reach, or it does not exist for them. (They were readable, and some changeable, from any
// other organisation.)
membershipsRouter.param('id', recordScopeIn(['mbr_plans', 'mbr_enrollments', 'mem_plans', 'mem_memberships'], 'Membership'));

membershipsRouter.use(authenticate);
membershipsRouter.use(tenantContext);

// ============================================================
// Membership Plans
// ============================================================

const createPlanSchema = Joi.object({
  business_id: Joi.string().uuid().required(),
  name: Joi.string().min(1).max(200).required(),
  description: Joi.string().max(2000).allow('', null),
  plan_type: Joi.string().valid('unlimited', 'credit', 'hybrid', 'punch_card', 'intro_package').required(),
  billing_cycle: Joi.string().valid('monthly', 'quarterly', 'annually', 'one_time').required(),
  price: Joi.number().integer().min(0).required(),
  credits_per_cycle: Joi.number().integer().min(1).allow(null),
  credit_validity_days: Joi.number().integer().min(1).allow(null),
  rollover_policy: Joi.string().valid('none', 'limited', 'unlimited').default('none'),
  max_rollover_credits: Joi.number().integer().min(1).allow(null),
  total_sessions: Joi.number().integer().min(1).allow(null),
  expiration_days: Joi.number().integer().min(1).allow(null),
  is_intro_only: Joi.boolean().default(false),
  max_frequency_per_day: Joi.number().integer().min(1).allow(null),
  trial_days: Joi.number().integer().min(0).default(0),
  max_pause_days_per_year: Joi.number().integer().min(0).default(30),
  max_pauses_per_year: Joi.number().integer().min(0).default(2),
  max_additional_members: Joi.number().integer().min(0).default(0),
  shared_credits: Joi.boolean().default(false),
  display_order: Joi.number().integer().min(0).default(0),
  includes_event_admission: Joi.boolean().default(false),
});

const updatePlanSchema = Joi.object({
  name: Joi.string().min(1).max(200),
  description: Joi.string().max(2000).allow('', null),
  plan_type: Joi.string().valid('unlimited', 'credit', 'hybrid', 'punch_card', 'intro_package'),
  billing_cycle: Joi.string().valid('monthly', 'quarterly', 'annually', 'one_time'),
  price: Joi.number().integer().min(0),
  status: Joi.string().valid('active', 'archived'),
  credits_per_cycle: Joi.number().integer().min(1).allow(null),
  credit_validity_days: Joi.number().integer().min(1).allow(null),
  rollover_policy: Joi.string().valid('none', 'limited', 'unlimited'),
  max_rollover_credits: Joi.number().integer().min(1).allow(null),
  total_sessions: Joi.number().integer().min(1).allow(null),
  expiration_days: Joi.number().integer().min(1).allow(null),
  max_frequency_per_day: Joi.number().integer().min(1).allow(null),
  trial_days: Joi.number().integer().min(0),
  max_pause_days_per_year: Joi.number().integer().min(0),
  max_pauses_per_year: Joi.number().integer().min(0),
  max_additional_members: Joi.number().integer().min(0),
  shared_credits: Joi.boolean(),
  display_order: Joi.number().integer().min(0),
  includes_event_admission: Joi.boolean(),
}).min(1);

// GET /api/v1/memberships/plans
membershipsRouter.get('/plans', requirePermission('services:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await membershipService.getPlans({
      businessId,
      status: req.query.status as string,
      search: req.query.search as string,
      page: req.query.page ? parseInt(req.query.page as string, 10) : 1,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
    });
    success(res, result.plans, { total: result.total, page: result.page, limit: result.limit });
  } catch (err: any) { console.error('Failed to list plans', err?.message || err); error(res, msg('errors:memberships.failedToListPlans'), 'INTERNAL_ERROR', 500); }
});

// POST /api/v1/memberships/plans
membershipsRouter.post('/plans', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const plan = await membershipService.createPlan({
      businessId: req.body.business_id,
      name: req.body.name,
      description: req.body.description,
      shortDescription: req.body.short_description,
      billingFrequency: req.body.billing_frequency,
      price: req.body.price,
      trialDays: req.body.trial_days,
      discountServicesPct: req.body.discount_services_pct,
      discountMerchandisePct: req.body.discount_merchandise_pct,
      displayOrder: req.body.display_order,
      includesEventAdmission: req.body.includes_event_admission === true,
    });
    success(res, plan, undefined, 201);
  } catch (err: any) { console.error('Failed to create plan', err?.message || err); error(res, msg('errors:memberships.failedToCreatePlan'), 'INTERNAL_ERROR', 500); }
});

// GET /api/v1/memberships/plans/:id
membershipsRouter.get('/plans/:id', requirePermission('services:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const plan = await membershipService.getPlanById(req.params.id, businessId);
    if (!plan) { error(res, msg('errors:memberships.planNotFound'), 'NOT_FOUND', 404); return; }
    success(res, plan);
  } catch (err: any) { console.error('Failed to get plan', err?.message || err); error(res, msg('errors:memberships.failedToGetPlan'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/plans/:id
membershipsRouter.put('/plans/:id', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const plan = await membershipService.updatePlan(req.params.id, businessId, req.body);
    if (!plan) { error(res, msg('errors:memberships.planNotFound'), 'NOT_FOUND', 404); return; }
    success(res, plan);
  } catch (err: any) { console.error('Failed to update plan', err?.message || err); error(res, msg('errors:memberships.failedToUpdatePlan'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/plans/:id/archive
membershipsRouter.put('/plans/:id/archive', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const archived = await membershipService.archivePlan(req.params.id, businessId);
    if (!archived) { error(res, msg('errors:memberships.planNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { archived: true });
  } catch (err: any) { console.error('Failed to archive plan', err?.message || err); error(res, msg('errors:memberships.failedToArchivePlan'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/plans/:id/activate
membershipsRouter.put('/plans/:id/activate', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const activated = await membershipService.activatePlan(req.params.id, businessId);
    if (!activated) { error(res, msg('errors:memberships.planNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { activated: true });
  } catch (err: any) { console.error('Failed to activate plan', err?.message || err); error(res, msg('errors:memberships.failedToActivatePlan'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/plans/:id/pause
membershipsRouter.put('/plans/:id/pause', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const paused = await membershipService.pausePlan(req.params.id, businessId);
    if (!paused) { error(res, msg('errors:memberships.planNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { paused: true });
  } catch (err: any) { console.error('Failed to pause plan', err?.message || err); error(res, msg('errors:memberships.failedToPausePlan'), 'INTERNAL_ERROR', 500); }
});

// ============================================================
// Memberships (enrollments)
// ============================================================

const createMembershipSchema = Joi.object({
  business_id: Joi.string().uuid().required(),
  customer_id: Joi.string().uuid().required(),
  plan_id: Joi.string().uuid().required(),
  start_date: Joi.string().isoDate().default(() => new Date().toISOString().split('T')[0]),
});

// POST /api/v1/memberships — Enroll customer
membershipsRouter.post('/', requirePermission('services:*'), validate(createMembershipSchema), async (req: Request, res: Response) => {
  try {
    const enrollment = await membershipService.enrollCustomer({
      planId: req.body.plan_id,
      businessId: req.body.business_id,
      customerId: req.body.customer_id,
      startDate: req.body.start_date,
    });
    success(res, enrollment, undefined, 201);
  } catch (err: any) {
    if (messageHas(err.message, 'not found')) {
      error(res, err.message, 'NOT_FOUND', 404);
    } else if (err.code === 'PLAN_NOT_ACTIVE') {
      error(res, err.message, 'PLAN_NOT_ACTIVE', 409);
    } else if (err.code === 'ALREADY_ENROLLED_IN_PLAN') {
      error(res, err.message, 'ALREADY_ENROLLED_IN_PLAN', 409);
    } else { error(res, msg('errors:memberships.failedToEnrollCustomer'), 'INTERNAL_ERROR', 500); }
  }
});

// GET /api/v1/memberships — List enrollments
membershipsRouter.get('/', requirePermission('services:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const enrollments = await membershipService.getEnrollments(businessId, {
      customerId: req.query.customer_id as string,
      planId: req.query.plan_id as string,
      status: req.query.status as string,
    });
    success(res, enrollments);
  } catch (err: any) { console.error('Failed to list enrollments', err?.message || err); error(res, msg('errors:memberships.failedToListEnrollments'), 'INTERNAL_ERROR', 500); }
});

// GET /api/v1/memberships/:id
membershipsRouter.get('/:id', requirePermission('services:read'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const enrollment = await membershipService.getEnrollmentById(req.params.id, businessId);
    if (!enrollment) { error(res, msg('errors:memberships.enrollmentNotFound'), 'NOT_FOUND', 404); return; }
    success(res, enrollment);
  } catch (err: any) { console.error('Failed to get enrollment', err?.message || err); error(res, msg('errors:memberships.failedToGetEnrollment'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/:id/pause
membershipsRouter.put('/:id/pause', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const maxPauseDays = req.body.max_pause_days ? parseInt(req.body.max_pause_days) : undefined;
    const paused = await membershipService.pauseEnrollment(req.params.id, businessId, maxPauseDays);
    if (!paused) { error(res, msg('errors:memberships.enrollmentNotFoundOrNotActive'), 'NOT_FOUND', 404); return; }
    success(res, { paused: true });
  } catch (err: any) { console.error('Failed to pause enrollment', err?.message || err); error(res, msg('errors:memberships.failedToPauseEnrollment'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/:id/resume
membershipsRouter.put('/:id/resume', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const resumed = await membershipService.resumeEnrollment(req.params.id, businessId);
    if (!resumed) { error(res, msg('errors:memberships.enrollmentNotFoundOrNotPaused'), 'NOT_FOUND', 404); return; }
    success(res, { resumed: true });
  } catch (err: any) { console.error('Failed to resume enrollment', err?.message || err); error(res, msg('errors:memberships.failedToResumeEnrollment'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/:id/change-plan
membershipsRouter.put('/:id/change-plan', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const { plan_id } = req.body;
    if (!plan_id) { error(res, msg('errors:memberships.planIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await membershipService.changePlan(req.params.id, businessId, plan_id);
    success(res, result);
  } catch (err: any) {
    if (messageHas(err.message, 'not found') || (isMessage(err.message, 'errors:membership.alreadyOnThisPlan', 'errors:waitlist.alreadyOnTheWaitlistForThis') || err.message.includes('Already on'))) { error(res, err.message, 'VALIDATION_ERROR', 400); return; }
    error(res, msg('errors:memberships.failedToChangePlan'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/memberships/:id/cancel
membershipsRouter.put('/:id/cancel', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const cancelled = await membershipService.cancelEnrollment(req.params.id, businessId);
    if (!cancelled) { error(res, msg('errors:memberships.enrollmentNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { cancelled: true });
  } catch (err: any) { console.error('Failed to cancel enrollment', err?.message || err); error(res, msg('errors:memberships.failedToCancelEnrollment'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/:id/payment-method — set/change/clear the card the
// recurring renewal charges. null clears the pin (falls back to the customer's default).
membershipsRouter.put('/:id/payment-method', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const businessId = req.query.business_id as string;
    if (!businessId) { error(res, msg('errors:memberships.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    const result = await membershipService.setEnrollmentPaymentMethod(
      req.params.id, businessId, req.body.payment_method_id ?? null,
    );
    success(res, result);
  } catch (err: any) {
    const codes: Record<string, number> = { ENROLLMENT_NOT_FOUND: 404, METHOD_NOT_FOUND: 404, METHOD_NOT_CUSTOMER: 409 };
    if (err?.code && codes[err.code]) { error(res, err.message, err.code, codes[err.code]); return; }
    console.error('Failed to set enrollment payment method', err?.message || err);
    error(res, msg('errors:memberships.failedToSetPaymentMethod'), 'INTERNAL_ERROR', 500);
  }
});

// --- Plan Items ---

// GET /api/v1/memberships/plans/:id/items
membershipsRouter.get('/plans/:id/items', requirePermission('services:read'), async (req: Request, res: Response) => {
  try {
    const items = await membershipService.getPlanItems(req.params.id);
    success(res, items);
  } catch (err: any) { console.error('Failed to get plan items', err?.message || err); error(res, msg('errors:memberships.failedToGetPlanItems'), 'INTERNAL_ERROR', 500); }
});

// POST /api/v1/memberships/plans/:id/items
membershipsRouter.post('/plans/:id/items', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const item = await membershipService.addPlanItem({
      planId: req.params.id,
      itemType: req.body.item_type,
      serviceId: req.body.service_id,
      merchandiseId: req.body.merchandise_id,
      variantId: req.body.variant_id,
      quantityPerPeriod: req.body.quantity_per_period,
      accessFrequency: req.body.access_frequency,
    });
    success(res, item, undefined, 201);
  } catch (err: any) { console.error('Failed to add plan item', err?.message || err); error(res, msg('errors:memberships.failedToAddPlanItem'), 'INTERNAL_ERROR', 500); }
});

// DELETE /api/v1/memberships/plans/:id/items/:itemId
membershipsRouter.delete('/plans/:id/items/:itemId', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const deleted = await membershipService.removePlanItem(req.params.itemId);
    if (!deleted) { error(res, msg('errors:memberships.itemNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { deleted: true });
  } catch (err: any) { console.error('Failed to remove plan item', err?.message || err); error(res, msg('errors:memberships.failedToRemovePlanItem'), 'INTERNAL_ERROR', 500); }
});

// PUT /api/v1/memberships/plans/:id/items/:itemId
membershipsRouter.put('/plans/:id/items/:itemId', requirePermission('services:*'), async (req: Request, res: Response) => {
  try {
    const updated = await membershipService.updatePlanItem(req.params.itemId, {
      quantityPerPeriod: req.body.quantity_per_period,
      variantId: req.body.variant_id,
      accessFrequency: req.body.access_frequency,
    });
    if (!updated) { error(res, msg('errors:memberships.itemNotFound'), 'NOT_FOUND', 404); return; }
    success(res, updated);
  } catch (err: any) { console.error('Failed to update plan item', err?.message || err); error(res, msg('errors:memberships.failedToUpdatePlanItem'), 'INTERNAL_ERROR', 500); }
});
