import { Router, Request, Response } from 'express';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext, callerScope } from '../auth/tenant-context';
import { requirePermission, requireTenantLevel } from '../auth/permissions';
import { success, error } from '../utils/response';
import * as modules from '../services/modules.service';
import { ModuleError } from '../services/modules.service';
import { msg } from '../i18n';

/**
 * Modules per business (spec 51, gap 20; design 20.4): the platform, the tenant, the business, and the business's
 * own choice. The system administrator works on the platform and tenants, the tenant on its businesses, the
 * business owner on their own business.
 */
export const modulesRouter = Router();
modulesRouter.use(authenticate);
modulesRouter.use(tenantContext);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(res: Response, err: unknown, fallback: string) {
  if (err instanceof ModuleError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, (err as Error)?.message || err);
  error(res, fallback, 'INTERNAL_ERROR', 500);
}

/** The business a request is for: the one named, else the caller's own. */
async function businessOf(req: Request): Promise<string | null> {
  const named = typeof req.query.business_id === 'string' ? req.query.business_id : null;
  if (named && UUID.test(named)) return named;
  const scope = await callerScope((req as AuthenticatedRequest).user.sub);
  return scope?.businessId ?? null;
}

function idList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && UUID.test(v))) return null;
  return value as string[];
}

// ── Everyone: what the active business uses ──────────────────────────────────

modulesRouter.get('/mine', async (req: Request, res: Response) => {
  try {
    const businessId = await businessOf(req);
    success(res, businessId ? Array.from(await modules.modulesInUse(businessId)) : []);
  } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

// ── System administrator: the platform and tenants ───────────────────────────

const system = requirePermission('*:*');

modulesRouter.get('/platform', system, async (_req: Request, res: Response) => {
  try { success(res, await modules.platformModules()); } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

modulesRouter.put('/platform/:key', system, async (req: Request, res: Response) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') { error(res, msg('errors:modules.enabledRequired'), 'VALIDATION_ERROR', 400); return; }
    const authReq = req as AuthenticatedRequest;
    success(res, await modules.setPlatform(req.params.key, req.body.enabled, authReq.user.sub, authReq.tenantId));
  } catch (err) { fail(res, err, 'Failed to change the module'); }
});

modulesRouter.get('/platform/:key/tenants', system, async (req: Request, res: Response) => {
  try { success(res, await modules.tenantsForModule(req.params.key)); } catch (err) { fail(res, err, 'Failed to load the tenants'); }
});

modulesRouter.put('/platform/:key/tenants', system, async (req: Request, res: Response) => {
  try {
    const ids = idList(req.body?.tenant_ids);
    if (!ids) { error(res, msg('errors:modules.tenantIdsRequired'), 'VALIDATION_ERROR', 400); return; }
    success(res, await modules.setTenantsForModule(req.params.key, ids, (req as AuthenticatedRequest).user.sub));
  } catch (err) { fail(res, err, 'Failed to apply the module'); }
});

modulesRouter.get('/tenants/:tenantId', system, async (req: Request, res: Response) => {
  try {
    if (!UUID.test(req.params.tenantId)) { error(res, msg('errors:modules.tenantNotFound'), 'NOT_FOUND', 404); return; }
    success(res, await modules.tenantModules(req.params.tenantId));
  } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

modulesRouter.put('/tenants/:tenantId/:key', system, async (req: Request, res: Response) => {
  try {
    if (!UUID.test(req.params.tenantId)) { error(res, msg('errors:modules.tenantNotFound'), 'NOT_FOUND', 404); return; }
    if (typeof req.body?.has !== 'boolean') { error(res, msg('errors:modules.hasRequired'), 'VALIDATION_ERROR', 400); return; }
    success(res, await modules.setTenantModule(req.params.tenantId, req.params.key, req.body.has, (req as AuthenticatedRequest).user.sub));
  } catch (err) { fail(res, err, 'Failed to change the module'); }
});

// ── Tenant: its businesses ───────────────────────────────────────────────────

const tenantLevel = [requireTenantLevel(), requirePermission('settings:*')];

modulesRouter.get('/tenant', ...tenantLevel, async (req: Request, res: Response) => {
  try { success(res, await modules.modulesOfTenant((req as AuthenticatedRequest).tenantId)); } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

modulesRouter.get('/tenant/:key/businesses', ...tenantLevel, async (req: Request, res: Response) => {
  try { success(res, await modules.businessesForModule((req as AuthenticatedRequest).tenantId, req.params.key)); } catch (err) { fail(res, err, 'Failed to load the businesses'); }
});

modulesRouter.put('/tenant/:key/businesses', ...tenantLevel, async (req: Request, res: Response) => {
  try {
    const ids = idList(req.body?.business_ids);
    if (!ids) { error(res, msg('errors:modules.businessIdsRequired'), 'VALIDATION_ERROR', 400); return; }
    const authReq = req as AuthenticatedRequest;
    success(res, await modules.setBusinessesForModule(authReq.tenantId, req.params.key, ids, authReq.user.sub));
  } catch (err) { fail(res, err, 'Failed to apply the module'); }
});

modulesRouter.get('/businesses/:businessId', ...tenantLevel, async (req: Request, res: Response) => {
  try {
    if (!UUID.test(req.params.businessId)) { error(res, msg('errors:modules.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, await modules.modulesOfBusinessForTenant((req as AuthenticatedRequest).tenantId, req.params.businessId));
  } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

modulesRouter.put('/businesses/:businessId/:key', ...tenantLevel, async (req: Request, res: Response) => {
  try {
    if (!UUID.test(req.params.businessId)) { error(res, msg('errors:modules.businessNotFound'), 'NOT_FOUND', 404); return; }
    if (typeof req.body?.has !== 'boolean') { error(res, msg('errors:modules.hasRequired'), 'VALIDATION_ERROR', 400); return; }
    const authReq = req as AuthenticatedRequest;
    success(res, await modules.setBusinessModule(authReq.tenantId, req.params.businessId, req.params.key, req.body.has, authReq.user.sub));
  } catch (err) { fail(res, err, 'Failed to change the module'); }
});

// ── The business owner: their own choice ─────────────────────────────────────

modulesRouter.get('/business', requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const businessId = typeof req.query.business_id === 'string' && UUID.test(req.query.business_id) ? req.query.business_id : null;
    if (!businessId) { error(res, msg('errors:modules.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    success(res, await modules.ownModules(businessId));
  } catch (err) { fail(res, err, 'Failed to load the modules'); }
});

modulesRouter.put('/business/:key', requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const businessId = typeof req.query.business_id === 'string' && UUID.test(req.query.business_id) ? req.query.business_id : null;
    if (!businessId) { error(res, msg('errors:modules.businessIdRequired'), 'VALIDATION_ERROR', 400); return; }
    if (typeof req.body?.in_use !== 'boolean') { error(res, msg('errors:modules.inUseRequired'), 'VALIDATION_ERROR', 400); return; }
    success(res, await modules.setInUse(businessId, req.params.key, req.body.in_use, (req as AuthenticatedRequest).user.sub));
  } catch (err) { fail(res, err, 'Failed to change the module'); }
});
