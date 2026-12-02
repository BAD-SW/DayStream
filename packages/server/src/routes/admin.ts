import { Router, Request, Response } from 'express';
import { parseColumnFilters } from '../utils/column-filters';
import Joi from 'joi';
import { SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE } from '@daystream/shared';
import multer from 'multer';
import { validate } from '../middleware/validate';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { requirePermission, requireTenantLevel } from '../auth/permissions';
import { tenantContext, callerScope, clearScopeCache } from '../auth/tenant-context';
import * as tenantService from '../services/tenant.service';
import * as configService from '../services/config.service';
import * as featureFlagService from '../services/feature-flag.service';
import { logAudit, queryAuditLog } from '../services/audit.service';
import { hashPassword } from '../services/auth.service';
import { storage } from '../services/storage.service';
import { storagePaths, pathFromReference } from '../utils/storage-paths';
import { success, error } from '../utils/response';
import { adminPool } from '../db/pool';
import { msg, isMessage, messageHas } from '../i18n';

const uploadLogo = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// Curated font list (ui-guidelines-and-theming.md §7) — not free-text, to avoid the
// licensing/glyph/hinting risk of arbitrary uploaded fonts.
const CURATED_FONTS = ['System Default', 'Inter', 'Merriweather', 'Source Sans 3'];
const VALID_FONT_SIZES = [14, 15, 16, 17];

export const adminRouter = Router();

// All admin routes require authentication
adminRouter.use(authenticate);

// Admin changes are what alter who may use the application (suspending a tenant, archiving a
// business, deactivating a user, changing a role). The scope check remembers each login for a
// short while; forget that after every admin change so it takes effect at once, in both
// directions (a re-activated tenant is not kept waiting).
adminRouter.use((req: Request, res: Response, next) => {
  if (req.method !== 'GET') res.on('finish', clearScopeCache);
  next();
});

/**
 * Calculate the next billing date based on last billing date (or signup date as fallback) and frequency.
 * Logic: advance from the reference date by the frequency interval until the date is in the future.
 */
function calculateNextBillingDate(lastBillingDate: string | null, signupDate: string | null, frequency: string): string | null {
  const refDateStr = lastBillingDate || signupDate;
  if (!refDateStr) return null;
  const ref = new Date(refDateStr);
  if (isNaN(ref.getTime())) return null;

  const now = new Date();
  let next = new Date(ref);

  const addInterval = (d: Date): Date => {
    const result = new Date(d);
    switch (frequency) {
      case 'monthly': result.setMonth(result.getMonth() + 1); break;
      case 'quarterly': result.setMonth(result.getMonth() + 3); break;
      case 'semi-annual': result.setMonth(result.getMonth() + 6); break;
      case 'annual': result.setFullYear(result.getFullYear() + 1); break;
      default: result.setMonth(result.getMonth() + 1);
    }
    return result;
  };

  // Advance until next billing date is in the future
  while (next <= now) {
    next = addInterval(next);
  }

  return next.toISOString().split('T')[0];
}
// --- Tenant Management (Super Admin only) ---

const createTenantSchema = Joi.object({
  name: Joi.string().min(2).max(255).required(),
  slug: Joi.string().allow('').max(100).pattern(/^[a-z0-9-]+$/),
  owner_email: Joi.string().email({ tlds: false }).required(),
  owner_first_name: Joi.string().min(1).max(100).required(),
  owner_last_name: Joi.string().min(1).max(100).required(),
  owner_password: Joi.string().min(10).required(),
  default_language: Joi.string().valid(...SUPPORTED_LANGUAGES).default(DEFAULT_LANGUAGE),
  currency: Joi.string().length(3).uppercase().default('EUR'),
  timezone: Joi.string().max(50).default('UTC'),
});

// POST /api/v1/admin/tenants — Create a new tenant
adminRouter.post('/tenants', requirePermission('*:*'), validate(createTenantSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await tenantService.createTenant(req.body, authReq.user.sub);
    success(res, result, undefined, 201);
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:admin.aTenantWithThisSlugAlready', 'errors:tenant.aTenantWithThisSlugAlready') || err.message.includes('slug already exists'))) {
      error(res, err.message, 'SLUG_EXISTS', 409);
    } else {
      error(res, msg('errors:admin.tenantCreationFailed'), 'INTERNAL_ERROR', 500);
    }
  }
});

// GET /api/v1/admin/tenants — List all tenants
adminRouter.get('/tenants', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const tenants = await tenantService.getTenants();
    success(res, tenants);
  } catch (err: any) {
    console.error('Failed to list tenants', err?.message || err);
    error(res, msg('errors:admin.failedToListTenants'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/tenants/:id — Get tenant detail (includes owner)
adminRouter.get('/tenants/:id', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const tenant = await tenantService.getTenantById(req.params.id);
    if (!tenant) {
      error(res, msg('errors:admin.tenantNotFound'), 'NOT_FOUND', 404);
      return;
    }
    // Fetch owner (first tenant_owner user for this tenant)
    const { rows: ownerRows } = await adminPool.query(
      `SELECT id, email, first_name, last_name FROM usr_users WHERE tenant_id = $1 AND role = 'tenant_owner' ORDER BY created_at ASC LIMIT 1`,
      [req.params.id],
    );
    const owner = ownerRows[0] || null;
    success(res, { ...tenant, owner });
  } catch (err: any) {
    console.error('Failed to get tenant', err?.message || err);
    error(res, msg('errors:admin.failedToGetTenant'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/tenants/:id — Update tenant
const updateTenantSchema = Joi.object({
  name: Joi.string().min(2).max(255),
  slug: Joi.string().min(2).max(100).pattern(/^[a-z0-9-]+$/),
  default_language: Joi.string().valid(...SUPPORTED_LANGUAGES),
  currency: Joi.string().length(3).uppercase(),
  timezone: Joi.string().max(50),
  owner_email: Joi.string().email({ tlds: false }),
  owner_first_name: Joi.string().min(1).max(100),
  owner_last_name: Joi.string().min(1).max(100),
  contract_start_date: Joi.string().isoDate().allow(null, ''),
  contract_expire_date: Joi.string().isoDate().allow(null, ''),
}).min(1);

adminRouter.put('/tenants/:id', requirePermission('*:*'), validate(updateTenantSchema), async (req: Request, res: Response) => {
  try {
    const tenant = await tenantService.getTenantById(req.params.id);
    if (!tenant) {
      error(res, msg('errors:admin.tenantNotFound'), 'NOT_FOUND', 404);
      return;
    }

    // Separate tenant fields from owner fields
    const { owner_email, owner_first_name, owner_last_name, ...tenantFields } = req.body;

    // A contract cannot end before it starts (comparing with the stored date when only one is sent).
    const dateOnly = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : null);
    const startDate = 'contract_start_date' in tenantFields ? dateOnly(tenantFields.contract_start_date) : dateOnly((tenant as any).contract_start_date);
    const endDate = 'contract_expire_date' in tenantFields ? dateOnly(tenantFields.contract_expire_date) : dateOnly((tenant as any).contract_expire_date);
    if (startDate && endDate && endDate < startDate) {
      error(res, msg('errors:admin.theContractEndDateCannotBe'), 'VALIDATION_ERROR', 400);
      return;
    }

    // Check slug uniqueness if changing
    if (tenantFields.slug && tenantFields.slug !== tenant.slug) {
      const { rows: existing } = await adminPool.query(
        'SELECT id FROM sys_tenants WHERE slug = $1 AND id != $2',
        [tenantFields.slug, req.params.id],
      );
      if (existing.length > 0) {
        error(res, msg('errors:admin.aTenantWithThisSlugAlready'), 'SLUG_EXISTS', 409);
        return;
      }
    }

    // Update tenant record. Tenant billing terms now live in the Billing Plan system
    // (pay_tenant_billing_plans), so there's no recurring-billing auto-calc here.
    const tenantEntries = Object.entries(tenantFields);
    if (tenantEntries.length > 0) {
      const fields: string[] = [];
      const values: any[] = [];
      let idx = 1;
      for (const [key, val] of tenantEntries) {
        fields.push(`${key} = $${idx++}`);
        values.push(val);
      }
      fields.push('updated_at = NOW()');
      values.push(req.params.id);
      await adminPool.query(
        `UPDATE sys_tenants SET ${fields.join(', ')} WHERE id = $${idx}`,
        values,
      );
    }

    // Update owner user if any owner fields provided
    if (owner_email || owner_first_name || owner_last_name) {
      const ownerFields: string[] = [];
      const ownerValues: any[] = [];
      let oidx = 1;
      if (owner_email) { ownerFields.push(`email = $${oidx++}`); ownerValues.push(owner_email); }
      if (owner_first_name) { ownerFields.push(`first_name = $${oidx++}`); ownerValues.push(owner_first_name); }
      if (owner_last_name) { ownerFields.push(`last_name = $${oidx++}`); ownerValues.push(owner_last_name); }
      ownerFields.push(`updated_at = NOW()`);
      ownerValues.push(req.params.id);
      await adminPool.query(
        `UPDATE usr_users SET ${ownerFields.join(', ')} WHERE tenant_id = $${oidx} AND role = 'tenant_owner'`,
        ownerValues,
      );
    }

    // Return updated tenant with owner
    const updated = await tenantService.getTenantById(req.params.id);
    const { rows: ownerRows } = await adminPool.query(
      `SELECT id, email, first_name, last_name FROM usr_users WHERE tenant_id = $1 AND role = 'tenant_owner' ORDER BY created_at ASC LIMIT 1`,
      [req.params.id],
    );

    // Audit: record which tenant fields changed (from → to).
    const authReq = req as AuthenticatedRequest;
    const changes: { field: string; from: any; to: any }[] = [];
    for (const [key, val] of Object.entries(tenantFields)) {
      const before = (tenant as any)[key];
      if (String(before ?? '') !== String(val ?? '')) changes.push({ field: key, from: before ?? null, to: val });
    }
    if (owner_email && owner_email !== (tenant as any).owner_email) changes.push({ field: 'owner_email', from: (tenant as any).owner_email ?? null, to: owner_email });
    if (owner_first_name) changes.push({ field: 'owner_first_name', from: null, to: owner_first_name });
    if (owner_last_name) changes.push({ field: 'owner_last_name', from: null, to: owner_last_name });
    if (changes.length > 0) {
      await logAudit({
        tenantId: req.params.id, userId: authReq.user.sub, action: 'tenant.updated',
        resourceType: 'tenant', resourceId: req.params.id, details: { changes },
      });
    }

    success(res, { ...updated, owner: ownerRows[0] || null });
  } catch (err: any) {
    console.error('Failed to update tenant', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateTenant'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/tenants/:id/suspend
adminRouter.put('/tenants/:id/suspend', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const tenant = await tenantService.updateTenantStatus(req.params.id, 'suspended', authReq.user.sub);
    success(res, tenant);
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:tenant.cannotTransitionFromTo') || err.message.includes('Cannot transition'))) {
      error(res, err.message, 'INVALID_TRANSITION', 400);
    } else if (isMessage(err.message, 'errors:admin.tenantNotFound', 'errors:prospects.tenantNotFound', 'errors:tenant.tenantNotFound')) {
      error(res, err.message, 'NOT_FOUND', 404);
    } else {
      error(res, msg('errors:admin.failedToSuspendTenant'), 'INTERNAL_ERROR', 500);
    }
  }
});

// PUT /api/v1/admin/tenants/:id/activate
adminRouter.put('/tenants/:id/activate', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const tenant = await tenantService.updateTenantStatus(req.params.id, 'active', authReq.user.sub);
    success(res, tenant);
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:tenant.cannotTransitionFromTo') || err.message.includes('Cannot transition'))) {
      error(res, err.message, 'INVALID_TRANSITION', 400);
    } else if (isMessage(err.message, 'errors:admin.tenantNotFound', 'errors:prospects.tenantNotFound', 'errors:tenant.tenantNotFound')) {
      error(res, err.message, 'NOT_FOUND', 404);
    } else {
      error(res, msg('errors:admin.failedToActivateTenant'), 'INTERNAL_ERROR', 500);
    }
  }
});

// --- Businesses (Tenant Owner) ---

// GET /api/v1/admin/businesses — List businesses for current tenant
adminRouter.get('/businesses', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const scope = await callerScope(authReq.user.sub);
    const ownOnly = scope?.level === 'business' ? scope.businessId : null;
    const { rows: allRows } = await adminPool.query(
      'SELECT id, name, slug, status, email, phone, address, default_language, currency, timezone, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme, favicon_url, billing_frequency, billing_amount, billing_method, created_at, updated_at FROM sys_businesses WHERE tenant_id = $1 ORDER BY name',
      [authReq.tenantId],
    );
    // A business user's token is tied to one business: the rest of the portfolio is the tenant's.
    const rows = scope?.level === 'business' ? allRows.filter((b: any) => b.id === ownOnly) : allRows;
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to list businesses', err?.message || err);
    error(res, msg('errors:admin.failedToListBusinesses'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/admin/businesses — Create a business (with owner user)
adminRouter.post('/businesses', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { name, slug, email, phone, address, default_language, currency, timezone, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme, favicon_url, billing_frequency, billing_amount, billing_method, signup_date, next_billing_date, owner_email, owner_first_name, owner_last_name, owner_password } = req.body;
    if (!name) { error(res, msg('errors:admin.nameIsRequired'), 'VALIDATION_ERROR', 400); return; }
    if (!owner_email || !owner_first_name || !owner_last_name || !owner_password) {
      error(res, msg('errors:admin.ownerDetailsEmailFirstNameLast'), 'VALIDATION_ERROR', 400);
      return;
    }
    if (owner_password.length < 10) {
      error(res, msg('errors:admin.ownerPasswordMustBeAtLeast'), 'VALIDATION_ERROR', 400);
      return;
    }

    const tenantId = authReq.tenantId;
    const businessSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const freq = billing_frequency || 'monthly';
    const signupDt = signup_date || new Date().toISOString().split('T')[0];
    const nextBilling = next_billing_date || calculateNextBillingDate(null, signupDt, freq);

    const client = await adminPool.connect();
    try {
      await client.query('BEGIN');

      // Create the business. Appearance fields (primary/secondary color, font family/size)
      // are intentionally optional — NULL means "not customized, inherit the tenant's
      // theme" (see 104_theme_cascade.sql) rather than forcing a hardcoded default here.
      const { rows: bizRows } = await client.query(
        `INSERT INTO sys_businesses (tenant_id, name, slug, email, phone, address, default_language, currency, timezone, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme, favicon_url, billing_frequency, billing_amount, billing_method, signup_date, next_billing_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING *`,
        [tenantId, name, businessSlug, email || null, phone || null, address || null, default_language || 'en', currency || 'EUR', timezone || 'UTC', primary_color || null, secondary_color || null, title_color || null, font_family || null, base_font_size || null, base_theme || null, favicon_url || null, freq, billing_amount ?? 0, billing_method || 'tbd', signupDt, nextBilling],
      );
      const business = bizRows[0];

      // Check owner email uniqueness
      const { rows: existingUser } = await client.query(
        'SELECT id FROM usr_users WHERE email = $1 AND tenant_id = $2',
        [owner_email, tenantId],
      );
      if (existingUser.length > 0) {
        await client.query('ROLLBACK');
        error(res, msg('errors:admin.aUserWithThisEmailAlready'), 'EMAIL_EXISTS', 409);
        return;
      }

      // Create business owner user
      const passwordHash = await hashPassword(owner_password);
      const { rows: userRows } = await client.query(
        `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, persona, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'business_owner', 'business', 'active')
         RETURNING id, email, first_name, last_name, role, persona`,
        [tenantId, business.id, owner_email, owner_first_name, owner_last_name, passwordHash],
      );
      const owner = userRows[0];

      // Assign Business Owner role
      const { rows: roleRows } = await client.query(
        "SELECT id FROM usr_roles WHERE tenant_id = $1 AND name = 'Business Owner'",
        [tenantId],
      );
      if (roleRows.length > 0) {
        await client.query(
          'INSERT INTO usr_user_roles (user_id, role_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [owner.id, roleRows[0].id, tenantId],
        );
      }

      // Every business keeps books: give it the standard chart of accounts now. Without it the
      // first sale has no Cash or Revenue account to post to and is left out of the ledger.
      await client.query('SELECT seed_chart_of_accounts($1)', [business.id]);

      // Create staff profile for the business owner
      const { rows: staffRefRows } = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM stf_profiles WHERE tenant_id = $1',
        [tenantId],
      );
      const staffRef = `STF-${String((staffRefRows[0].cnt || 0) + 1).padStart(3, '0')}`;
      await client.query(
        `INSERT INTO stf_profiles (tenant_id, user_id, staff_ref, first_name, last_name, email, employment_type, status, show_on_directory, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'full_time', 'active', true, $2)`,
        [tenantId, owner.id, staffRef, owner_first_name, owner_last_name, owner_email],
      );

      // Auto-create default location
      await client.query(
        `INSERT INTO sys_locations (business_id, name, slug, status, is_primary, timezone)
         VALUES ($1, $2, $3, 'active', true, $4)`,
        [business.id, name, businessSlug, timezone || 'UTC'],
      );

      await client.query('COMMIT');

      success(res, { ...business, owner }, undefined, 201);
    } catch (innerErr) {
      await client.query('ROLLBACK');
      throw innerErr;
    } finally {
      client.release();
    }
  } catch (err: any) {
    if (messageHas(err.message, 'unique') || err.code === '23505') {
      error(res, msg('errors:admin.aBusinessWithThisUrlAlias'), 'SLUG_EXISTS', 409);
    } else {
      error(res, msg('errors:admin.failedToCreateBusiness'), 'INTERNAL_ERROR', 500);
    }
  }
});

// PUT /api/v1/admin/businesses/:id — Update a business
adminRouter.put('/businesses/:id', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { name, slug, email, phone, address, default_language, currency, timezone, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme, favicon_url, status, billing_frequency, billing_amount, billing_method } = req.body;
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;
    if (name !== undefined) { fields.push(`name = $${idx++}`); values.push(name); }
    if (slug !== undefined) { fields.push(`slug = $${idx++}`); values.push(slug); }
    if (email !== undefined) { fields.push(`email = $${idx++}`); values.push(email); }
    if (phone !== undefined) { fields.push(`phone = $${idx++}`); values.push(phone); }
    if (address !== undefined) { fields.push(`address = $${idx++}`); values.push(address); }
    if (default_language !== undefined) { fields.push(`default_language = $${idx++}`); values.push(default_language); }
    if (currency !== undefined) { fields.push(`currency = $${idx++}`); values.push(currency); }
    if (timezone !== undefined) { fields.push(`timezone = $${idx++}`); values.push(timezone); }
    if (primary_color !== undefined) { fields.push(`primary_color = $${idx++}`); values.push(primary_color); }
    if (secondary_color !== undefined) { fields.push(`secondary_color = $${idx++}`); values.push(secondary_color); }
    if (title_color !== undefined) { fields.push(`title_color = $${idx++}`); values.push(title_color); }
    if (font_family !== undefined) { fields.push(`font_family = $${idx++}`); values.push(font_family); }
    if (base_font_size !== undefined) { fields.push(`base_font_size = $${idx++}`); values.push(base_font_size); }
    if (base_theme !== undefined) { fields.push(`base_theme = $${idx++}`); values.push(base_theme); }
    if (favicon_url !== undefined) { fields.push(`favicon_url = $${idx++}`); values.push(favicon_url); }
    if (status !== undefined) { fields.push(`status = $${idx++}`); values.push(status); }
    if (billing_frequency !== undefined) { fields.push(`billing_frequency = $${idx++}`); values.push(billing_frequency); }
    if (billing_amount !== undefined) { fields.push(`billing_amount = $${idx++}`); values.push(billing_amount); }
    if (billing_method !== undefined) { fields.push(`billing_method = $${idx++}`); values.push(billing_method); }
    if (req.body.signup_date !== undefined) { fields.push(`signup_date = $${idx++}`); values.push(req.body.signup_date); }
    if (req.body.next_billing_date !== undefined) { fields.push(`next_billing_date = $${idx++}`); values.push(req.body.next_billing_date); }
    // Auto-calculate next_billing_date if frequency or signup_date changed but next_billing_date wasn't explicitly set
    if (req.body.next_billing_date === undefined && (req.body.billing_frequency || req.body.signup_date)) {
      // Fetch current record to get the full context
      const { rows: currentRows } = await adminPool.query('SELECT signup_date, billing_frequency, last_billing_date FROM sys_businesses WHERE id = $1 AND tenant_id = $2', [req.params.id, authReq.tenantId]);
      if (currentRows.length > 0) {
        const lastBilling = currentRows[0].last_billing_date;
        const signupDt = req.body.signup_date || currentRows[0].signup_date;
        const freq = req.body.billing_frequency || currentRows[0].billing_frequency;
        const nextBilling = calculateNextBillingDate(lastBilling, signupDt, freq);
        if (nextBilling) { fields.push(`next_billing_date = $${idx++}`); values.push(nextBilling); }
      }
    }
    if (fields.length === 0) { error(res, msg('errors:admin.noFieldsToUpdate'), 'VALIDATION_ERROR', 400); return; }
    fields.push('updated_at = NOW()');
    values.push(req.params.id, authReq.tenantId);
    const { rows: beforeRows } = await adminPool.query('SELECT * FROM sys_businesses WHERE id = $1 AND tenant_id = $2', [req.params.id, authReq.tenantId]);
    const { rows } = await adminPool.query(
      `UPDATE sys_businesses SET ${fields.join(', ')} WHERE id = $${idx++} AND tenant_id = $${idx} RETURNING *`,
      values,
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }

    // Audit: which fields changed (from → to), as for tenants.
    const changes: { field: string; from: any; to: any }[] = [];
    for (const key of Object.keys(rows[0])) {
      if (key === 'updated_at') continue;
      const from = beforeRows[0]?.[key];
      const to = rows[0][key];
      if (String(from ?? '') !== String(to ?? '')) changes.push({ field: key, from: from ?? null, to: to ?? null });
    }
    if (changes.length > 0) {
      await logAudit({
        tenantId: authReq.tenantId, userId: authReq.user.sub, action: 'business.updated',
        resourceType: 'business', resourceId: req.params.id, details: { changes },
      });
    }
    success(res, rows[0]);
  } catch (err: any) {
    if (err.code === '23505') {
      error(res, msg('errors:admin.aBusinessWithThisUrlAlias'), 'SLUG_EXISTS', 409);
    } else {
      error(res, msg('errors:admin.failedToUpdateBusiness'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/admin/businesses/:id — Archive a business
adminRouter.delete('/businesses/:id', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows } = await adminPool.query(
      `UPDATE sys_businesses SET status = 'archived', updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING id, name, status`,
      [req.params.id, authReq.tenantId],
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to archive business', err?.message || err);
    error(res, msg('errors:admin.failedToArchiveBusiness'), 'INTERNAL_ERROR', 500);
  }
});

// --- Configuration (Business Owner+, requires tenant context) ---

// GET /api/v1/admin/config — Get all config for current tenant
adminRouter.get('/config', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const config = await configService.getAllConfig(authReq.tenantId);
    // Which keys this tenant has explicitly overridden vs. inherited from the platform
    // default — the theme cascade UI needs this to show "customized" vs "inherited".
    const overridden = await configService.getOverriddenKeys(authReq.tenantId, Object.keys(config));
    success(res, config, { overridden: Array.from(overridden) });
  } catch (err: any) {
    console.error('Failed to get configuration', err?.message || err);
    error(res, msg('errors:admin.failedToGetConfiguration'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/config/:key
adminRouter.get('/config/:key', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const value = await configService.getConfig(authReq.tenantId, req.params.key);
    if (value === undefined) {
      error(res, msg('errors:admin.configurationKeyNotFound'), 'NOT_FOUND', 404);
      return;
    }
    success(res, { key: req.params.key, value });
  } catch (err: any) {
    console.error('Failed to get configuration', err?.message || err);
    error(res, msg('errors:admin.failedToGetConfiguration'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/config/:key
const updateConfigSchema = Joi.object({
  value: Joi.alternatives().try(Joi.string(), Joi.number(), Joi.boolean()).required(),
});

adminRouter.put('/config/:key', tenantContext, requirePermission('settings:*'), validate(updateConfigSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    await configService.setConfig(authReq.tenantId, req.params.key, req.body.value, authReq.user.sub);
    success(res, { key: req.params.key, value: req.body.value });
  } catch (err: any) {
    if ((isMessage(err.message, 'errors:config.configurationKeyDoesNotExist', 'errors:customerNotes.noteCategoryDoesNotExistFor') || err.message.includes('does not exist'))) {
      error(res, err.message, 'NOT_FOUND', 404);
    } else {
      error(res, msg('errors:admin.failedToUpdateConfiguration'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/admin/config/:key — Reset a tenant override back to the system default
adminRouter.delete('/config/:key', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    await configService.deleteConfig(authReq.tenantId, req.params.key);
    const value = await configService.getConfig(authReq.tenantId, req.params.key);
    success(res, { key: req.params.key, value });
  } catch (err: any) {
    console.error('Failed to reset configuration', err?.message || err);
    error(res, msg('errors:admin.failedToResetConfiguration'), 'INTERNAL_ERROR', 500);
  }
});

// --- System Default Theme (Super Admin only) ---
// The top of the theme cascade: system default -> tenant override (sys_tenant_configurations,
// above) -> business override (sys_businesses columns). Editing here changes the
// `default_value` on sys_configuration_definitions itself, which every tenant/business
// that hasn't customized a given field already falls back to via config.service.ts's
// COALESCE — so this needs no separate propagation logic.

const THEME_KEYS = ['brand.primary_color', 'brand.secondary_color', 'brand.logo_url', 'brand.font_family', 'brand.base_font_size', 'brand.base_theme', 'brand.favicon_url', 'brand.title_color'];
const VALID_BASE_THEMES = ['classic', 'bold-business', 'navy'];

adminRouter.get('/system-theme', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const { rows } = await adminPool.query(
      'SELECT key, default_value FROM sys_configuration_definitions WHERE key = ANY($1)',
      [THEME_KEYS],
    );
    const result: Record<string, string> = {};
    for (const row of rows) result[row.key] = row.default_value;
    success(res, result);
  } catch (err: any) {
    console.error('Failed to get system theme', err?.message || err);
    error(res, msg('errors:admin.failedToGetSystemTheme'), 'INTERNAL_ERROR', 500);
  }
});

const systemThemeSchema = Joi.object({
  primary_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/),
  secondary_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/),
  logo_url: Joi.string().uri().allow(''),
  font_family: Joi.string().valid(...CURATED_FONTS),
  base_font_size: Joi.number().valid(...VALID_FONT_SIZES),
  base_theme: Joi.string().valid(...VALID_BASE_THEMES),
  favicon_url: Joi.string().uri().allow(''),
  title_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/).allow(''),
}).min(1);

adminRouter.put('/system-theme', requirePermission('*:*'), validate(systemThemeSchema), async (req: Request, res: Response) => {
  try {
    const fieldToKey: Record<string, string> = {
      primary_color: 'brand.primary_color',
      secondary_color: 'brand.secondary_color',
      logo_url: 'brand.logo_url',
      font_family: 'brand.font_family',
      base_font_size: 'brand.base_font_size',
      base_theme: 'brand.base_theme',
      favicon_url: 'brand.favicon_url',
      title_color: 'brand.title_color',
    };
    for (const [field, key] of Object.entries(fieldToKey)) {
      if (req.body[field] !== undefined) {
        await adminPool.query(
          'UPDATE sys_configuration_definitions SET default_value = $1 WHERE key = $2',
          [String(req.body[field]), key],
        );
      }
    }
    const { rows } = await adminPool.query(
      'SELECT key, default_value FROM sys_configuration_definitions WHERE key = ANY($1)',
      [THEME_KEYS],
    );
    const result: Record<string, string> = {};
    for (const row of rows) result[row.key] = row.default_value;
    success(res, result);
  } catch (err: any) {
    console.error('Failed to update system theme', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateSystemTheme'), 'INTERNAL_ERROR', 500);
  }
});

// --- Feature Flags ---

// GET /api/v1/admin/feature-flags — List all flags
adminRouter.get('/feature-flags', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const flags = await featureFlagService.evaluateAllFlags({ tenantId: authReq.tenantId });
    success(res, flags);
  } catch (err: any) {
    console.error('Failed to get feature flags', err?.message || err);
    error(res, msg('errors:admin.failedToGetFeatureFlags'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/feature-flags/:key — Update global flag (Super Admin)
const updateFlagSchema = Joi.object({
  enabled: Joi.boolean().required(),
});

adminRouter.put('/feature-flags/:key', requirePermission('*:*'), validate(updateFlagSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    await adminPool.query(
      'UPDATE sys_feature_flags SET enabled = $1, updated_at = NOW() WHERE key = $2',
      [req.body.enabled, req.params.key],
    );
    featureFlagService.invalidateFlagCache();
    await logAudit({
      tenantId: authReq.user.tid || 'system',
      userId: authReq.user.sub,
      action: 'feature_flag.updated',
      resourceType: 'feature_flag',
      details: { key: req.params.key, enabled: req.body.enabled, scope: 'global' },
    });
    success(res, { key: req.params.key, enabled: req.body.enabled });
  } catch (err: any) {
    console.error('Failed to update feature flag', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateFeatureFlag'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/feature-flags/:key/override — Tenant override
adminRouter.put('/feature-flags/:key/override', tenantContext, requirePermission('settings:*'), validate(updateFlagSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // Get flag ID
    const { rows } = await adminPool.query('SELECT id FROM sys_feature_flags WHERE key = $1', [req.params.key]);
    if (rows.length === 0) {
      error(res, msg('errors:admin.featureFlagNotFound'), 'NOT_FOUND', 404);
      return;
    }

    await adminPool.query(
      `INSERT INTO sys_feature_flag_overrides (flag_id, tenant_id, enabled)
       VALUES ($1, $2, $3)
       ON CONFLICT (flag_id, tenant_id) DO UPDATE SET enabled = $3`,
      [rows[0].id, authReq.tenantId, req.body.enabled],
    );
    featureFlagService.invalidateFlagCache();
    await logAudit({
      tenantId: authReq.tenantId,
      userId: authReq.user.sub,
      action: 'feature_flag.override',
      resourceType: 'feature_flag',
      details: { key: req.params.key, enabled: req.body.enabled, scope: 'tenant' },
    });
    success(res, { key: req.params.key, enabled: req.body.enabled, scope: 'tenant' });
  } catch (err: any) {
    console.error('Failed to update feature flag override', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateFeatureFlagOverride'), 'INTERNAL_ERROR', 500);
  }
});


// --- Audit Log ---

// GET /api/v1/admin/audit-log — Query audit log
// GET /api/v1/admin/audit-log/column-values?column= — the values of one column, for its filter list.
adminRouter.get('/audit-log/column-values', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { auditColumnValues } = await import('../services/audit.service');
    success(res, await auditColumnValues(authReq.tenantId, String(req.query.column || ''), parseColumnFilters(req.query.cf)));
  } catch (err: any) {
    console.error('Failed to list column values', err?.message || err);
    error(res, msg('errors:admin.failedToListColumnValues'), 'INTERNAL_ERROR', 500);
  }
});

adminRouter.get('/audit-log', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await queryAuditLog(authReq.tenantId, {
      columns: parseColumnFilters(req.query.cf),
      userId: req.query.user_id as string,
      action: req.query.action as string,
      resourceType: req.query.resource_type as string,
      startDate: req.query.start_date as string,
      endDate: req.query.end_date as string,
      page: req.query.page ? parseInt(req.query.page as string, 10) : 1,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
    });
    success(res, result.entries, { page: result.page, limit: result.limit, total: result.total });
  } catch (err: any) {
    console.error('Failed to query audit log', err?.message || err);
    error(res, msg('errors:admin.failedToQueryAuditLog'), 'INTERNAL_ERROR', 500);
  }
});

// --- Context Switcher: self-service display info ---

// GET /api/v1/admin/my-context — Current user's own tenant/business display info
// (name + primary_color only — used to label the Context Switcher's default context
// before any switch has occurred; scoped strictly to the caller's own JWT tenant and,
// optionally, a business_id they already have access to within that tenant).
adminRouter.get('/my-context', tenantContext, async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows: tenantRows } = await adminPool.query(
      'SELECT id, name FROM sys_tenants WHERE id = $1',
      [authReq.tenantId],
    );
    if (tenantRows.length === 0) {
      error(res, msg('errors:admin.tenantNotFound'), 'NOT_FOUND', 404);
      return;
    }

    let business: {
      id: string; name: string; primary_color: string | null; timezone: string | null;
      secondary_color: string | null; font_family: string | null; base_font_size: number | null; logo_url: string | null;
      title_color: string | null; base_theme: string | null; favicon_url: string | null;
    } | null = null;
    const businessId = req.query.business_id as string | undefined;
    if (businessId) {
      const { rows: bizRows } = await adminPool.query(
        'SELECT id, name, primary_color, timezone, secondary_color, font_family, base_font_size, logo_url, title_color, base_theme, favicon_url FROM sys_businesses WHERE id = $1 AND tenant_id = $2',
        [businessId, authReq.tenantId],
      );
      business = bizRows[0] || null;
    }

    success(res, { tenant: tenantRows[0], business });
  } catch (err: any) {
    console.error('Failed to get context info', err?.message || err);
    error(res, msg('errors:admin.failedToGetContextInfo'), 'INTERNAL_ERROR', 500);
  }
});

// --- Tenant Billing Self-Service ---

// GET /api/v1/admin/my-billing — Tenant views their own billing info (read-only terms + editable payment method)
adminRouter.get('/my-billing', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows } = await adminPool.query(
      `SELECT currency, last_billing_date, contract_start_date, contract_expire_date,
              payment_bank_name, payment_account_holder, payment_account_number, payment_routing_number, payment_iban,
              payment_card_last4, payment_card_brand, payment_card_exp
       FROM sys_tenants WHERE id = $1`,
      [authReq.tenantId],
    );
    if (rows.length === 0) { error(res, msg('errors:admin.tenantNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to get billing info', err?.message || err);
    error(res, msg('errors:admin.failedToGetBillingInfo'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/my-billing/payment-method — Tenant updates their own payment method
adminRouter.put('/my-billing/payment-method', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { payment_bank_name, payment_account_holder, payment_account_number, payment_routing_number, payment_iban, payment_card_last4, payment_card_brand, payment_card_exp } = req.body;
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;
    if (payment_bank_name !== undefined) { fields.push(`payment_bank_name = $${idx++}`); values.push(payment_bank_name); }
    if (payment_account_holder !== undefined) { fields.push(`payment_account_holder = $${idx++}`); values.push(payment_account_holder); }
    if (payment_account_number !== undefined) { fields.push(`payment_account_number = $${idx++}`); values.push(payment_account_number); }
    if (payment_routing_number !== undefined) { fields.push(`payment_routing_number = $${idx++}`); values.push(payment_routing_number); }
    if (payment_iban !== undefined) { fields.push(`payment_iban = $${idx++}`); values.push(payment_iban); }
    if (payment_card_last4 !== undefined) { fields.push(`payment_card_last4 = $${idx++}`); values.push(payment_card_last4); }
    if (payment_card_brand !== undefined) { fields.push(`payment_card_brand = $${idx++}`); values.push(payment_card_brand); }
    if (payment_card_exp !== undefined) { fields.push(`payment_card_exp = $${idx++}`); values.push(payment_card_exp); }
    if (fields.length === 0) { error(res, msg('errors:admin.noFieldsToUpdate'), 'VALIDATION_ERROR', 400); return; }
    fields.push('updated_at = NOW()');
    values.push(authReq.tenantId);
    await adminPool.query(`UPDATE sys_tenants SET ${fields.join(', ')} WHERE id = $${idx}`, values);
    success(res, { message: 'Payment method updated' });
  } catch (err: any) {
    console.error('Failed to update payment method', err?.message || err);
    error(res, msg('errors:admin.failedToUpdatePaymentMethod'), 'INTERNAL_ERROR', 500);
  }
});


// --- Tenant Reports ---

// GET /api/v1/admin/reports/tenant-revenue
adminRouter.get('/reports/tenant-revenue', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows: bizRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND status = 'active'",
      [authReq.tenantId],
    );
    // Placeholder: real revenue would come from payment/billing ledger
    // Calculate expected remaining revenue for the current month
    // Businesses whose next_billing_date is this month (haven't been billed yet)
    const { rows: expectedMtdRows } = await adminPool.query(
      `SELECT COALESCE(SUM(billing_amount), 0) as expected_remaining_mtd
       FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' AND billing_amount > 0
       AND next_billing_date >= date_trunc('month', NOW())
       AND next_billing_date < date_trunc('month', NOW()) + INTERVAL '1 month'`,
      [authReq.tenantId],
    );
    // Calculate expected remaining revenue for the year
    const { rows: expectedRows } = await adminPool.query(
      `SELECT COALESCE(SUM(
        billing_amount * (
          CASE billing_frequency
            WHEN 'monthly' THEN (12 - EXTRACT(MONTH FROM NOW())::int)
            WHEN 'quarterly' THEN GREATEST(0, 4 - CEIL(EXTRACT(MONTH FROM NOW()) / 3.0)::int)
            WHEN 'semi-annual' THEN GREATEST(0, 2 - CEIL(EXTRACT(MONTH FROM NOW()) / 6.0)::int)
            WHEN 'annual' THEN CASE WHEN EXTRACT(MONTH FROM next_billing_date) > EXTRACT(MONTH FROM NOW()) THEN 1 ELSE 0 END
            ELSE 0
          END
        )
      ), 0) as expected_remaining
       FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' AND billing_amount > 0`,
      [authReq.tenantId],
    );
    success(res, {
      total_revenue_ytd: 0,
      total_revenue_ytd_prior: 0,
      month_revenue: 0,
      month_revenue_prior: 0,
      active_businesses: parseInt(bizRows[0].count),
      expected_remaining: parseInt(expectedRows[0].expected_remaining),
      expected_remaining_mtd: parseInt(expectedMtdRows[0].expected_remaining_mtd),
    });
  } catch (err: any) {
    console.error('Failed to get revenue report', err?.message || err);
    error(res, msg('errors:admin.failedToGetRevenueReport'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-customers
adminRouter.get('/reports/tenant-customers', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // Active businesses
    const { rows: activeRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND status = 'active'",
      [authReq.tenantId],
    );
    // Active businesses same time prior year
    const { rows: activePriorRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' AND created_at <= (NOW() - INTERVAL '1 year')",
      [authReq.tenantId],
    );
    // New this month
    const { rows: newRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND created_at >= date_trunc('month', NOW())",
      [authReq.tenantId],
    );
    // New same month prior year
    const { rows: newPriorRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND created_at >= date_trunc('month', NOW() - INTERVAL '1 year') AND created_at < date_trunc('month', NOW() - INTERVAL '1 year') + INTERVAL '1 month'",
      [authReq.tenantId],
    );
    // Churned this month (status changed to archived/suspended this month)
    const { rows: churnedRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND status != 'active' AND updated_at >= date_trunc('month', NOW())",
      [authReq.tenantId],
    );
    // Churned same month prior year
    const { rows: churnedPriorRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE tenant_id = $1 AND status != 'active' AND updated_at >= date_trunc('month', NOW() - INTERVAL '1 year') AND updated_at < date_trunc('month', NOW() - INTERVAL '1 year') + INTERVAL '1 month'",
      [authReq.tenantId],
    );
    success(res, {
      active_businesses: parseInt(activeRows[0].count),
      active_businesses_prior: parseInt(activePriorRows[0].count),
      new_this_month: parseInt(newRows[0].count),
      new_this_month_prior: parseInt(newPriorRows[0].count),
      churned_this_month: parseInt(churnedRows[0].count),
      churned_this_month_prior: parseInt(churnedPriorRows[0].count),
    });
  } catch (err: any) {
    console.error('Failed to get business report', err?.message || err);
    error(res, msg('errors:admin.failedToGetBusinessReport'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-bookings
adminRouter.get('/reports/tenant-bookings', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // Get business IDs for this tenant
    const { rows: bizRows } = await adminPool.query(
      'SELECT id FROM sys_businesses WHERE tenant_id = $1',
      [authReq.tenantId],
    );
    const bizIds = bizRows.map((r: any) => r.id);
    if (bizIds.length === 0) {
      success(res, { total_bookings: 0, month_bookings: 0, completed: 0, cancellation_rate: 0 });
      return;
    }
    const { rows: totalRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM apt_bookings WHERE business_id = ANY($1)`,
      [bizIds],
    );
    const { rows: monthRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM apt_bookings WHERE business_id = ANY($1) AND created_at >= date_trunc('month', NOW())`,
      [bizIds],
    );
    const { rows: completedRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM apt_bookings WHERE business_id = ANY($1) AND status = 'completed'`,
      [bizIds],
    );
    const { rows: cancelledRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM apt_bookings WHERE business_id = ANY($1) AND status = 'cancelled'`,
      [bizIds],
    );
    const total = parseInt(totalRows[0].count);
    const cancelled = parseInt(cancelledRows[0].count);
    success(res, {
      total_bookings: total,
      month_bookings: parseInt(monthRows[0].count),
      completed: parseInt(completedRows[0].count),
      cancellation_rate: total > 0 ? Math.round((cancelled / total) * 100) : 0,
    });
  } catch (err: any) {
    console.error('Failed to get booking report', err?.message || err);
    error(res, msg('errors:admin.failedToGetBookingReport'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-memberships
adminRouter.get('/reports/tenant-memberships', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows: bizRows } = await adminPool.query(
      'SELECT id FROM sys_businesses WHERE tenant_id = $1',
      [authReq.tenantId],
    );
    const bizIds = bizRows.map((r: any) => r.id);
    if (bizIds.length === 0) {
      success(res, { active_members: 0, new_this_month: 0, monthly_revenue: 0, churn_rate: 0 });
      return;
    }
    const { rows: activeRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM mem_memberships WHERE business_id = ANY($1) AND status = 'active'`,
      [bizIds],
    );
    const { rows: newRows } = await adminPool.query(
      `SELECT COUNT(*) as count FROM mem_memberships WHERE business_id = ANY($1) AND status = 'active' AND created_at >= date_trunc('month', NOW())`,
      [bizIds],
    );
    success(res, {
      active_members: parseInt(activeRows[0].count),
      new_this_month: parseInt(newRows[0].count),
      monthly_revenue: 0, // Placeholder: would sum from billing records
      churn_rate: 0, // Placeholder: would calculate from cancellations
    });
  } catch (err: any) {
    console.error('Failed to get membership report', err?.message || err);
    error(res, msg('errors:admin.failedToGetMembershipReport'), 'INTERNAL_ERROR', 500);
  }
});


// --- Tenant Report Details ---

// GET /api/v1/admin/reports/tenant-revenue/detail
adminRouter.get('/reports/tenant-revenue/detail', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const type = req.query.type as string;
    if (type === 'businesses') {
      const { rows } = await adminPool.query(
        "SELECT name, status, created_at FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' ORDER BY name",
        [authReq.tenantId],
      );
      success(res, rows);
    } else if (type === 'expected') {
      const { rows } = await adminPool.query(
        `SELECT name, billing_amount, billing_frequency,
          billing_amount * (
            CASE billing_frequency
              WHEN 'monthly' THEN (12 - EXTRACT(MONTH FROM NOW())::int)
              WHEN 'quarterly' THEN GREATEST(0, 4 - CEIL(EXTRACT(MONTH FROM NOW()) / 3.0)::int)
              WHEN 'semi-annual' THEN GREATEST(0, 2 - CEIL(EXTRACT(MONTH FROM NOW()) / 6.0)::int)
              WHEN 'annual' THEN CASE WHEN EXTRACT(MONTH FROM next_billing_date) > EXTRACT(MONTH FROM NOW()) THEN 1 ELSE 0 END
              ELSE 0
            END
          ) as expected_remaining
         FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' AND billing_amount > 0
         ORDER BY expected_remaining DESC`,
        [authReq.tenantId],
      );
      success(res, rows);
    } else if (type === 'expected_mtd') {
      const { rows } = await adminPool.query(
        `SELECT name, billing_amount, next_billing_date
         FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' AND billing_amount > 0
         AND next_billing_date >= date_trunc('month', NOW())
         AND next_billing_date < date_trunc('month', NOW()) + INTERVAL '1 month'
         ORDER BY next_billing_date`,
        [authReq.tenantId],
      );
      success(res, rows);
    } else {
      // Revenue per business YTD - placeholder until payment ledger exists
      const { rows } = await adminPool.query(
        "SELECT name, 0 as revenue FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' ORDER BY name",
        [authReq.tenantId],
      );
      success(res, rows);
    }
  } catch (err: any) {
    console.error('Failed to get revenue detail', err?.message || err);
    error(res, msg('errors:admin.failedToGetRevenueDetail'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-customers/detail
adminRouter.get('/reports/tenant-customers/detail', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const type = req.query.type as string;
    let query = 'SELECT name, status, created_at, updated_at FROM sys_businesses WHERE tenant_id = $1';
    if (type === 'active') {
      query += " AND status = 'active'";
    } else if (type === 'new') {
      query += " AND created_at >= date_trunc('month', NOW())";
    } else if (type === 'churned') {
      query += " AND status != 'active' AND updated_at >= date_trunc('month', NOW())";
    }
    query += ' ORDER BY created_at DESC LIMIT 100';
    const { rows } = await adminPool.query(query, [authReq.tenantId]);
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to get business detail', err?.message || err);
    error(res, msg('errors:admin.failedToGetBusinessDetail'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-bookings/detail
adminRouter.get('/reports/tenant-bookings/detail', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const type = req.query.type as string;
    const { rows: bizRows } = await adminPool.query('SELECT id FROM sys_businesses WHERE tenant_id = $1', [authReq.tenantId]);
    const bizIds = bizRows.map((r: any) => r.id);
    if (bizIds.length === 0) { success(res, []); return; }

    let query = `SELECT b.id, b.status, b.start_time, b.created_at,
                   COALESCE(u.first_name || ' ' || u.last_name, 'Unknown') as customer_name,
                   COALESCE(s.name, 'Unknown') as service_name
                 FROM apt_bookings b
                 LEFT JOIN usr_users u ON b.customer_id = u.id
                 LEFT JOIN svc_services s ON b.service_id = s.id
                 WHERE b.business_id = ANY($1)`;
    if (type === 'month') {
      query += " AND b.created_at >= date_trunc('month', NOW())";
    }
    query += ' ORDER BY b.created_at DESC LIMIT 100';
    const { rows } = await adminPool.query(query, [bizIds]);
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to get booking detail', err?.message || err);
    error(res, msg('errors:admin.failedToGetBookingDetail'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/tenant-memberships/detail
adminRouter.get('/reports/tenant-memberships/detail', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const type = req.query.type as string;
    const { rows: bizRows } = await adminPool.query('SELECT id FROM sys_businesses WHERE tenant_id = $1', [authReq.tenantId]);
    const bizIds = bizRows.map((r: any) => r.id);
    if (bizIds.length === 0) { success(res, []); return; }

    let query = `SELECT m.id, m.status, m.created_at,
                   COALESCE(u.first_name || ' ' || u.last_name, 'Unknown') as customer_name,
                   COALESCE(mp.name, 'Unknown') as plan_name
                 FROM mem_memberships m
                 LEFT JOIN usr_users u ON m.customer_id = u.id
                 LEFT JOIN mem_plans mp ON m.plan_id = mp.id
                 WHERE m.business_id = ANY($1)`;
    if (type === 'active') {
      query += " AND m.status = 'active'";
    } else if (type === 'new') {
      query += " AND m.status = 'active' AND m.created_at >= date_trunc('month', NOW())";
    }
    query += ' ORDER BY m.created_at DESC LIMIT 100';
    const { rows } = await adminPool.query(query, [bizIds]);
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to get membership detail', err?.message || err);
    error(res, msg('errors:admin.failedToGetMembershipDetail'), 'INTERNAL_ERROR', 500);
  }
});


// --- System KPIs ---

// GET /api/v1/admin/reports/system-kpis
adminRouter.get('/reports/system-kpis', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const { rows: tenantRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_tenants WHERE status = 'active'",
    );
    const { rows: bizRows } = await adminPool.query(
      "SELECT COUNT(*) as count FROM sys_businesses WHERE status = 'active'",
    );
    // Platform revenue is now tracked in the Billing Plan ledger
    // (pay_platform_billing_charges), not on sys_tenants. These remain placeholders
    // until that ledger is surfaced here.
    success(res, {
      total_tenants: parseInt(tenantRows[0].count),
      total_businesses: parseInt(bizRows[0].count),
      platform_revenue_ytd: 0,
      platform_revenue_ytd_prior: 0,
      platform_revenue_mtd: 0,
      platform_revenue_mtd_prior: 0,
      expected_remaining_mtd: 0,
    });
  } catch (err: any) {
    console.error('Failed to get system KPIs', err?.message || err);
    error(res, msg('errors:admin.failedToGetSystemKpis'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/reports/system-revenue/detail
adminRouter.get('/reports/system-revenue/detail', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const type = req.query.type as string;
    if (type === 'ytd' || type === 'mtd') {
      // Revenue per tenant - placeholder until payment ledger exists
      const { rows } = await adminPool.query(
        "SELECT name, 0 as revenue FROM sys_tenants WHERE status = 'active' ORDER BY name",
      );
      success(res, rows);
    } else if (type === 'expected_mtd') {
      // Expected revenue now derives from the Billing Plan ledger
      // (pay_platform_billing_charges), not from removed sys_tenants columns.
      success(res, []);
    } else {
      success(res, []);
    }
  } catch (err: any) {
    console.error('Failed to get system revenue detail', err?.message || err);
    error(res, msg('errors:admin.failedToGetSystemRevenueDetail'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// --- User Management (Super Admin only) ---
// ============================================================

const PLATFORM_TENANT_ID = '00000000-0000-0000-0000-000000000001';
const PLATFORM_BUSINESS_ID = '00000000-0000-0000-0000-000000000002';

// GET /api/v1/admin/users — List system and tenant-level users
adminRouter.get('/users', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const persona = req.query.persona as string; // 'system' | 'tenant' | undefined (all)
    const tenantId = req.query.tenant_id as string;

    let query = `SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.persona, u.status, u.tenant_id, u.business_id, u.created_at,
                        t.name as tenant_name
                 FROM usr_users u
                 LEFT JOIN sys_tenants t ON u.tenant_id = t.id
                 WHERE u.persona IN ('system', 'tenant')`;
    const params: any[] = [];
    let idx = 1;

    if (persona) {
      query += ` AND u.persona = $${idx++}`;
      params.push(persona);
    }
    if (tenantId) {
      query += ` AND u.tenant_id = $${idx++}`;
      params.push(tenantId);
    }

    query += ' ORDER BY u.persona, u.last_name, u.first_name';

    const { rows } = await adminPool.query(query, params);
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to list users', err?.message || err);
    error(res, msg('errors:admin.failedToListUsers'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/users/:id — Get user detail
adminRouter.get('/users/:id', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const { rows } = await adminPool.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.persona, u.status, u.tenant_id, u.business_id, u.created_at, u.updated_at,
              t.name as tenant_name, b.name as business_name
       FROM usr_users u
       LEFT JOIN sys_tenants t ON u.tenant_id = t.id
       LEFT JOIN sys_businesses b ON u.business_id = b.id
       WHERE u.id = $1 AND u.persona IN ('system', 'tenant')`,
      [req.params.id],
    );
    if (rows.length === 0) {
      error(res, msg('errors:admin.userNotFound'), 'NOT_FOUND', 404);
      return;
    }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to get user', err?.message || err);
    error(res, msg('errors:admin.failedToGetUser'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/admin/users — Create a system or tenant user
const createUserSchema = Joi.object({
  email: Joi.string().email({ tlds: false }).required(),
  first_name: Joi.string().min(1).max(100).required(),
  last_name: Joi.string().min(1).max(100).required(),
  password: Joi.string().min(10).required(),
  persona: Joi.string().valid('system', 'tenant').required(),
  role: Joi.string().valid('system_admin', 'system_support', 'tenant_owner', 'tenant_manager').required(),
  tenant_id: Joi.string().uuid().when('persona', { is: 'tenant', then: Joi.required(), otherwise: Joi.forbidden() }),
});

adminRouter.post('/users', requirePermission('*:*'), validate(createUserSchema), async (req: Request, res: Response) => {
  try {
    const { email, first_name, last_name, password, persona, role, tenant_id } = req.body;

    // Determine tenant and business assignment
    let assignedTenantId: string;
    let assignedBusinessId: string;

    if (persona === 'system') {
      // System users belong to the platform tenant/business
      assignedTenantId = PLATFORM_TENANT_ID;
      assignedBusinessId = PLATFORM_BUSINESS_ID;
    } else {
      // Tenant users belong to specified tenant + its default business
      assignedTenantId = tenant_id;
      const { rows: bizRows } = await adminPool.query(
        "SELECT id FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at LIMIT 1",
        [tenant_id],
      );
      if (bizRows.length === 0) {
        error(res, msg('errors:admin.tenantHasNoActiveBusinessCreate'), 'VALIDATION_ERROR', 400);
        return;
      }
      assignedBusinessId = bizRows[0].id;
    }

    // Check email uniqueness within tenant
    const { rows: existing } = await adminPool.query(
      'SELECT id FROM usr_users WHERE email = $1 AND tenant_id = $2',
      [email, assignedTenantId],
    );
    if (existing.length > 0) {
      error(res, msg('errors:admin.aUserWithThisEmailAlready'), 'EMAIL_EXISTS', 409);
      return;
    }

    // Create user
    const passwordHash = await hashPassword(password);
    const { rows: userRows } = await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, persona, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')
       RETURNING id, email, first_name, last_name, role, persona, tenant_id, business_id, status, created_at`,
      [assignedTenantId, assignedBusinessId, email, first_name, last_name, passwordHash, role, persona],
    );
    const user = userRows[0];

    // Assign appropriate role
    const roleMapping: Record<string, string> = {
      system_admin: '00000000-0000-0000-0000-000000000100', // Super Admin
      system_support: '00000000-0000-0000-0000-000000000100', // Super Admin (can refine later)
      tenant_owner: '00000000-0000-0000-0000-000000000101', // Business Owner (system role)
      tenant_manager: '00000000-0000-0000-0000-000000000102', // Manager (system role)
    };
    const roleId = roleMapping[role];
    if (roleId) {
      await adminPool.query(
        'INSERT INTO usr_user_roles (user_id, role_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [user.id, roleId, assignedTenantId],
      );
    }

    const authReq = req as AuthenticatedRequest;
    await logAudit({
      tenantId: assignedTenantId,
      userId: authReq.user.sub,
      action: 'user.created',
      resourceType: 'user',
      resourceId: user.id,
      details: { email, role, persona },
    });

    success(res, user, undefined, 201);
  } catch (err: any) {
    console.error('Failed to create user', err?.message || err);
    error(res, msg('errors:admin.failedToCreateUser'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/users/:id — Update a system or tenant user
const updateUserSchema = Joi.object({
  email: Joi.string().email({ tlds: false }),
  first_name: Joi.string().min(1).max(100),
  last_name: Joi.string().min(1).max(100),
  role: Joi.string().valid('system_admin', 'system_support', 'tenant_owner', 'tenant_manager'),
  status: Joi.string().valid('active', 'inactive'),
  password: Joi.string().min(10),
}).min(1);

adminRouter.put('/users/:id', requirePermission('*:*'), validate(updateUserSchema), async (req: Request, res: Response) => {
  try {
    // Verify user exists and is system/tenant level
    const { rows: existingRows } = await adminPool.query(
      "SELECT * FROM usr_users WHERE id = $1 AND persona IN ('system', 'tenant')",
      [req.params.id],
    );
    if (existingRows.length === 0) {
      error(res, msg('errors:admin.userNotFound'), 'NOT_FOUND', 404);
      return;
    }

    const { email, first_name, last_name, role, status, password } = req.body;

    const isSelf = req.params.id === (req as AuthenticatedRequest).user.sub;
    if (isSelf && (status === 'inactive' || (role !== undefined && role !== existingRows[0].role))) {
      error(res, msg('errors:admin.youCannotDeactivateYourOwnAccount'), 'VALIDATION_ERROR', 400);
      return;
    }
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (email !== undefined) { fields.push(`email = $${idx++}`); values.push(email); }
    if (first_name !== undefined) { fields.push(`first_name = $${idx++}`); values.push(first_name); }
    if (last_name !== undefined) { fields.push(`last_name = $${idx++}`); values.push(last_name); }
    if (role !== undefined) { fields.push(`role = $${idx++}`); values.push(role); }
    if (status !== undefined) { fields.push(`status = $${idx++}`); values.push(status); }
    if (password) {
      const passwordHash = await hashPassword(password);
      fields.push(`password_hash = $${idx++}`);
      values.push(passwordHash);
    }

    fields.push('updated_at = NOW()');
    values.push(req.params.id);

    const { rows } = await adminPool.query(
      `UPDATE usr_users SET ${fields.join(', ')} WHERE id = $${idx} RETURNING id, email, first_name, last_name, role, persona, status, tenant_id, business_id, updated_at`,
      values,
    );

    success(res, rows[0]);
  } catch (err: any) {
    if (err.code === '23505') {
      error(res, msg('errors:admin.aUserWithThisEmailAlready2'), 'EMAIL_EXISTS', 409);
    } else {
      error(res, msg('errors:admin.failedToUpdateUser'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/admin/users/:id — Deactivate a system or tenant user
adminRouter.delete('/users/:id', requirePermission('*:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;

    // Prevent self-deletion
    if (req.params.id === authReq.user.sub) {
      error(res, msg('errors:admin.cannotDeactivateYourOwnAccount'), 'VALIDATION_ERROR', 400);
      return;
    }

    const { rows } = await adminPool.query(
      `UPDATE usr_users SET status = 'inactive', updated_at = NOW()
       WHERE id = $1 AND persona IN ('system', 'tenant')
       RETURNING id, email, status`,
      [req.params.id],
    );
    if (rows.length === 0) {
      error(res, msg('errors:admin.userNotFound'), 'NOT_FOUND', 404);
      return;
    }

    await logAudit({
      tenantId: PLATFORM_TENANT_ID,
      userId: authReq.user.sub,
      action: 'user.deactivated',
      resourceType: 'user',
      resourceId: req.params.id,
      details: { email: rows[0].email },
    });

    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to deactivate user', err?.message || err);
    error(res, msg('errors:admin.failedToDeactivateUser'), 'INTERNAL_ERROR', 500);
  }
});


// ============================================================
// --- Tenant User Management (Tenant Owner) ---
// ============================================================

// GET /api/v1/admin/tenant-users — List users in current tenant
adminRouter.get('/tenant-users', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { rows } = await adminPool.query(
      `SELECT id, email, first_name, last_name, role, persona, status, business_id, created_at
       FROM usr_users WHERE tenant_id = $1 AND persona = 'tenant'
       ORDER BY last_name, first_name`,
      [authReq.tenantId],
    );
    success(res, rows);
  } catch (err: any) {
    console.error('Failed to list tenant users', err?.message || err);
    error(res, msg('errors:admin.failedToListTenantUsers'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/admin/tenant-users — Create a user in current tenant
const createTenantUserSchema = Joi.object({
  email: Joi.string().email({ tlds: false }).required(),
  first_name: Joi.string().min(1).max(100).required(),
  last_name: Joi.string().min(1).max(100).required(),
  password: Joi.string().min(10).required(),
});

adminRouter.post('/tenant-users', tenantContext, requireTenantLevel(), requirePermission('settings:*'), validate(createTenantUserSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { email, first_name, last_name, password } = req.body;
    const tenantId = authReq.tenantId;

    // Get default business for this tenant
    const { rows: bizRows } = await adminPool.query(
      "SELECT id FROM sys_businesses WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at LIMIT 1",
      [tenantId],
    );
    if (bizRows.length === 0) {
      error(res, msg('errors:admin.noActiveBusinessFoundForThis'), 'VALIDATION_ERROR', 400);
      return;
    }
    const businessId = bizRows[0].id;

    // Check email uniqueness within tenant
    const { rows: existing } = await adminPool.query(
      'SELECT id FROM usr_users WHERE email = $1 AND tenant_id = $2',
      [email, tenantId],
    );
    if (existing.length > 0) {
      error(res, msg('errors:admin.aUserWithThisEmailAlready2'), 'EMAIL_EXISTS', 409);
      return;
    }

    // Create user with tenant_owner role
    const passwordHash = await hashPassword(password);
    const { rows: userRows } = await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, persona, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'tenant_owner', 'tenant', 'active')
       RETURNING id, email, first_name, last_name, role, persona, status, business_id, created_at`,
      [tenantId, businessId, email, first_name, last_name, passwordHash],
    );
    const user = userRows[0];

    // Assign Tenant Owner role from tenant-specific roles
    const { rows: roleRows } = await adminPool.query(
      "SELECT id FROM usr_roles WHERE tenant_id = $1 AND name = 'Tenant Owner'",
      [tenantId],
    );
    if (roleRows.length > 0) {
      await adminPool.query(
        'INSERT INTO usr_user_roles (user_id, role_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [user.id, roleRows[0].id, tenantId],
      );
    }

    await logAudit({
      tenantId,
      userId: authReq.user.sub,
      action: 'tenant_user.created',
      resourceType: 'user',
      resourceId: user.id,
      details: { email, role: 'tenant_owner' },
    });

    success(res, user, undefined, 201);
  } catch (err: any) {
    console.error('Failed to create user', err?.message || err);
    error(res, msg('errors:admin.failedToCreateUser'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/tenant-users/:id — Update a tenant user
const updateTenantUserSchema = Joi.object({
  email: Joi.string().email({ tlds: false }),
  first_name: Joi.string().min(1).max(100),
  last_name: Joi.string().min(1).max(100),
  status: Joi.string().valid('active', 'inactive'),
  password: Joi.string().min(10),
}).min(1);

adminRouter.put('/tenant-users/:id', tenantContext, requireTenantLevel(), requirePermission('settings:*'), validate(updateTenantUserSchema), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;

    // Verify user belongs to this tenant
    const { rows: existingRows } = await adminPool.query(
      "SELECT * FROM usr_users WHERE id = $1 AND tenant_id = $2 AND persona = 'tenant'",
      [req.params.id, authReq.tenantId],
    );
    if (existingRows.length === 0) {
      error(res, msg('errors:admin.userNotFound'), 'NOT_FOUND', 404);
      return;
    }

    const { email, first_name, last_name, status, password } = req.body;
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (email !== undefined) { fields.push(`email = $${idx++}`); values.push(email); }
    if (first_name !== undefined) { fields.push(`first_name = $${idx++}`); values.push(first_name); }
    if (last_name !== undefined) { fields.push(`last_name = $${idx++}`); values.push(last_name); }
    if (status !== undefined) { fields.push(`status = $${idx++}`); values.push(status); }
    if (password) {
      const passwordHash = await hashPassword(password);
      fields.push(`password_hash = $${idx++}`);
      values.push(passwordHash);
    }

    fields.push('updated_at = NOW()');
    values.push(req.params.id, authReq.tenantId);

    const { rows } = await adminPool.query(
      `UPDATE usr_users SET ${fields.join(', ')} WHERE id = $${idx++} AND tenant_id = $${idx}
       RETURNING id, email, first_name, last_name, role, persona, status, business_id, updated_at`,
      values,
    );

    success(res, rows[0]);
  } catch (err: any) {
    if (err.code === '23505') {
      error(res, msg('errors:admin.aUserWithThisEmailAlready2'), 'EMAIL_EXISTS', 409);
    } else {
      error(res, msg('errors:admin.failedToUpdateUser'), 'INTERNAL_ERROR', 500);
    }
  }
});

// DELETE /api/v1/admin/tenant-users/:id — Deactivate a tenant user
adminRouter.delete('/tenant-users/:id', tenantContext, requireTenantLevel(), requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;

    // Prevent self-deactivation
    if (req.params.id === authReq.user.sub) {
      error(res, msg('errors:admin.cannotDeactivateYourOwnAccount'), 'VALIDATION_ERROR', 400);
      return;
    }

    const { rows } = await adminPool.query(
      `UPDATE usr_users SET status = 'inactive', updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2 AND persona = 'tenant'
       RETURNING id, email, status`,
      [req.params.id, authReq.tenantId],
    );
    if (rows.length === 0) {
      error(res, msg('errors:admin.userNotFound'), 'NOT_FOUND', 404);
      return;
    }

    await logAudit({
      tenantId: authReq.tenantId,
      userId: authReq.user.sub,
      action: 'tenant_user.deactivated',
      resourceType: 'user',
      resourceId: req.params.id,
      details: { email: rows[0].email },
    });

    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to deactivate user', err?.message || err);
    error(res, msg('errors:admin.failedToDeactivateUser'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/businesses/:id/settings — Get business system settings
adminRouter.get('/businesses/:id/settings', tenantContext, requirePermission('settings:read'), async (req: Request, res: Response) => {
  try {
    const { rows } = await adminPool.query(
      'SELECT scheduling_mode FROM sys_businesses WHERE id = $1',
      [req.params.id],
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to get settings', err?.message || err);
    error(res, msg('errors:admin.failedToGetSettings'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/businesses/:id/settings — Update business system settings
adminRouter.put('/businesses/:id/settings', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (req.body.scheduling_mode !== undefined) {
      fields.push(`scheduling_mode = $${idx++}`);
      values.push(req.body.scheduling_mode);
    }

    if (fields.length === 0) { error(res, msg('errors:admin.noSettingsToUpdate'), 'VALIDATION_ERROR', 400); return; }
    fields.push('updated_at = NOW()');
    values.push(req.params.id);

    const { rows } = await adminPool.query(
      `UPDATE sys_businesses SET ${fields.join(', ')} WHERE id = $${idx} RETURNING scheduling_mode`,
      values,
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to update settings', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateSettings'), 'INTERNAL_ERROR', 500);
  }
});

// --- The business's languages (Phase 44, requirement 8) ---

// GET /api/v1/admin/businesses/:id/languages — { default_language, languages } (the full set, default first)
adminRouter.get('/businesses/:id/languages', tenantContext, requirePermission('settings:read'), async (req: Request, res: Response) => {
  try {
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const { getBusinessLanguages } = await import('../services/business-languages.service');
    const result = await getBusinessLanguages(req.params.id);
    if (!result) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { default_language: result.defaultLanguage, languages: result.languages });
  } catch (err) {
    console.error('Failed to get business languages', (err as Error).message);
    error(res, msg('errors:admin.failedToGetSettings'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/businesses/:id/languages — { languages }: the languages it supports (the default is always kept)
adminRouter.put('/businesses/:id/languages', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const languages = req.body?.languages;
    if (!Array.isArray(languages) || languages.some((l: unknown) => typeof l !== 'string')) {
      error(res, msg('errors:validation'), 'VALIDATION_ERROR', 400); return;
    }
    const { setBusinessLanguages } = await import('../services/business-languages.service');
    const result = await setBusinessLanguages(req.params.id, languages as string[]);
    if (!result) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, { default_language: result.defaultLanguage, languages: result.languages });
  } catch (err) {
    console.error('Failed to save business languages', (err as Error).message);
    error(res, msg('errors:admin.failedToUpdateSettings'), 'INTERNAL_ERROR', 500);
  }
});

// --- The business's appointment reminders (spec 51, gap 21; Settings → System → Reminders) ---

// GET /api/v1/admin/businesses/:id/reminders — { hours, own }: the reminder times in hours before (longest
// first) and whether the business set them (else the tenant's or the standard 24 and 2 hours)
adminRouter.get('/businesses/:id/reminders', tenantContext, requirePermission('settings:read'), async (req: Request, res: Response) => {
  try {
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const { reminderSetting } = await import('../services/booking-notifications.service');
    success(res, await reminderSetting(req.params.id, (req as AuthenticatedRequest).tenantId));
  } catch (err) {
    console.error('Failed to get reminder times', (err as Error).message);
    error(res, msg('errors:admin.failedToGetSettings'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/businesses/:id/reminders — { hours }: whole hours before the appointment; [] sends none.
// The reminders of upcoming appointments are redone with the new times.
adminRouter.put('/businesses/:id/reminders', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const authReq = req as AuthenticatedRequest;
    const { setBusinessReminderHours } = await import('../services/booking-notifications.service');
    const saved = await setBusinessReminderHours(req.params.id, authReq.tenantId, req.body?.hours, authReq.user.sub);
    if (!saved) { error(res, msg('errors:admin.reminderTimesInvalid'), 'VALIDATION_ERROR', 400); return; }
    success(res, saved);
  } catch (err) {
    console.error('Failed to save reminder times', (err as Error).message);
    error(res, msg('errors:admin.failedToUpdateSettings'), 'INTERNAL_ERROR', 500);
  }
});

// --- Booking widget settings (spec 38 R14 / R19) ---

/** The caller may manage this business: it is in their tenant and, for a business user, it is their own. */
async function ownBusiness(req: Request, businessId: string): Promise<boolean> {
  const authReq = req as AuthenticatedRequest;
  const { rows } = await adminPool.query(
    `SELECT b.id, u.business_id AS user_business
       FROM sys_businesses b LEFT JOIN usr_users u ON u.id = $3
      WHERE b.id = $1 AND b.tenant_id = $2`,
    [businessId, authReq.tenantId, authReq.user.sub],
  );
  return !!rows[0] && (!rows[0].user_business || rows[0].user_business === businessId);
}

const WIDGET_DEFAULTS = { is_enabled: false, require_payment_before_confirmation: true, allowed_origins: [] as string[] };

// GET /api/v1/admin/businesses/:id/widget-config — Booking widget settings (defaults when never saved)
adminRouter.get('/businesses/:id/widget-config', tenantContext, requirePermission('settings:read'), async (req: Request, res: Response) => {
  try {
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const { rows } = await adminPool.query(
      'SELECT is_enabled, require_payment_before_confirmation, allowed_origins FROM wgt_widget_configs WHERE business_id = $1',
      [req.params.id],
    );
    success(res, rows[0] ? { ...rows[0], allowed_origins: rows[0].allowed_origins || [] } : WIDGET_DEFAULTS);
  } catch (err: any) {
    console.error('Failed to get the widget settings', err?.message || err);
    error(res, msg('errors:admin.failedToGetTheWidgetSettings'), 'INTERNAL_ERROR', 500);
  }
});

// PUT /api/v1/admin/businesses/:id/widget-config — Switch the widget on or off, payment rule, allowed websites
adminRouter.put('/businesses/:id/widget-config', tenantContext, requirePermission('settings:*'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    if (!(await ownBusiness(req, req.params.id))) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }

    const { is_enabled, require_payment_before_confirmation, allowed_origins } = req.body || {};
    if (typeof is_enabled !== 'boolean' || typeof require_payment_before_confirmation !== 'boolean' || !Array.isArray(allowed_origins)) {
      error(res, msg('errors:admin.isEnabledRequirePaymentBeforeConfirmation'), 'VALIDATION_ERROR', 400); return;
    }
    // A website is given as its origin: scheme and host, no path (that is what a browser sends).
    const origins: string[] = [];
    for (const raw of allowed_origins) {
      let origin: string;
      try { origin = new URL(String(raw).trim()).origin; } catch { origin = 'null'; }
      if (origin === 'null' || !/^https?:\/\//.test(origin)) {
        error(res, msg('errors:admin.isNotAWebsiteAddressUse', { raw }), 'VALIDATION_ERROR', 400); return;
      }
      if (!origins.includes(origin)) origins.push(origin);
    }

    const { rows } = await adminPool.query(
      `INSERT INTO wgt_widget_configs (tenant_id, business_id, is_enabled, require_payment_before_confirmation, allowed_origins)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id) DO UPDATE
         SET is_enabled = EXCLUDED.is_enabled,
             require_payment_before_confirmation = EXCLUDED.require_payment_before_confirmation,
             allowed_origins = EXCLUDED.allowed_origins,
             updated_at = NOW()
       RETURNING is_enabled, require_payment_before_confirmation, allowed_origins`,
      [authReq.tenantId, req.params.id, is_enabled, require_payment_before_confirmation, origins.length ? origins : null],
    );
    await logAudit({
      tenantId: authReq.tenantId, userId: authReq.user.sub, action: 'widget.config_updated', resourceType: 'business', resourceId: req.params.id,
      details: { is_enabled, require_payment_before_confirmation, allowed_origins: origins },
    });
    success(res, { ...rows[0], allowed_origins: rows[0].allowed_origins || [] });
  } catch (err: any) {
    console.error('Failed to save the widget settings', err?.message || err);
    error(res, msg('errors:admin.failedToSaveTheWidgetSettings'), 'INTERNAL_ERROR', 500);
  }
});

// GET /api/v1/admin/businesses/:id/appearance — Get per-business theme (ui-guidelines-and-theming.md §7)
adminRouter.get('/businesses/:id/appearance', tenantContext, requirePermission('settings:read'), async (req: Request, res: Response) => {
  try {
    const { rows } = await adminPool.query(
      'SELECT logo_url, favicon_url, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme FROM sys_businesses WHERE id = $1',
      [req.params.id],
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to get appearance settings', err?.message || err);
    error(res, msg('errors:admin.failedToGetAppearanceSettings'), 'INTERNAL_ERROR', 500);
  }
});

const appearanceSchema = Joi.object({
  // All fields nullable: null means "not customized, inherit from the tenant/platform
  // default" (see 104_theme_cascade.sql) rather than a forced concrete value.
  primary_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/).allow(null),
  secondary_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/).allow(null),
  title_color: Joi.string().pattern(/^#[0-9A-Fa-f]{6}$/).allow(null),
  font_family: Joi.string().valid(...CURATED_FONTS).allow(null),
  base_font_size: Joi.number().valid(...VALID_FONT_SIZES).allow(null),
  base_theme: Joi.string().valid(...VALID_BASE_THEMES).allow(null),
  favicon_url: Joi.string().uri().allow(null, ''),
}).min(1);

// PUT /api/v1/admin/businesses/:id/appearance — Update per-business theme
adminRouter.put('/businesses/:id/appearance', tenantContext, requirePermission('settings:*'), validate(appearanceSchema), async (req: Request, res: Response) => {
  try {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    for (const key of ['primary_color', 'secondary_color', 'title_color', 'font_family', 'base_font_size', 'base_theme', 'favicon_url'] as const) {
      if (req.body[key] !== undefined) {
        fields.push(`${key} = $${idx++}`);
        values.push(req.body[key] === '' ? null : req.body[key]);
      }
    }

    fields.push('updated_at = NOW()');
    values.push(req.params.id);

    const { rows } = await adminPool.query(
      `UPDATE sys_businesses SET ${fields.join(', ')} WHERE id = $${idx}
       RETURNING logo_url, favicon_url, primary_color, secondary_color, title_color, font_family, base_font_size, base_theme`,
      values,
    );
    if (rows.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to update appearance settings', err?.message || err);
    error(res, msg('errors:admin.failedToUpdateAppearanceSettings'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/admin/businesses/:id/logo — Upload business logo
adminRouter.post('/businesses/:id/logo', tenantContext, requirePermission('settings:*'), uploadLogo.single('logo'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    if (!req.file) { error(res, msg('errors:admin.noLogoFileProvided'), 'VALIDATION_ERROR', 400); return; }

    const { rows: before } = await adminPool.query('SELECT tenant_id, logo_url FROM sys_businesses WHERE id = $1', [req.params.id]);
    if (before.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const ext = req.file.originalname.split('.').pop() || 'png';
    const relativePath = storagePaths.businessLogo(before[0].tenant_id, req.params.id, ext);
    await storage.save(relativePath, req.file.buffer);
    const logoUrl = storage.getUrl(relativePath);

    const { rows } = await adminPool.query(
      'UPDATE sys_businesses SET logo_url = $1, updated_at = NOW() WHERE id = $2 RETURNING logo_url',
      [logoUrl, req.params.id],
    );
    // The replaced logo is removed (with any folder it leaves empty).
    const oldPath = pathFromReference(before[0].logo_url);
    if (oldPath && oldPath !== relativePath) await storage.delete(oldPath).catch(() => {});
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to upload logo', err?.message || err);
    error(res, msg('errors:admin.failedToUploadLogo'), 'INTERNAL_ERROR', 500);
  }
});

// POST /api/v1/admin/businesses/:id/favicon — Upload business favicon (mirrors /logo above)
adminRouter.post('/businesses/:id/favicon', tenantContext, requirePermission('settings:*'), uploadLogo.single('favicon'), async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    if (!req.file) { error(res, msg('errors:admin.noFaviconFileProvided'), 'VALIDATION_ERROR', 400); return; }

    const { rows: before } = await adminPool.query('SELECT tenant_id, favicon_url FROM sys_businesses WHERE id = $1', [req.params.id]);
    if (before.length === 0) { error(res, msg('errors:admin.businessNotFound'), 'NOT_FOUND', 404); return; }
    const ext = req.file.originalname.split('.').pop() || 'png';
    const relativePath = storagePaths.businessFavicon(before[0].tenant_id, req.params.id, ext);
    await storage.save(relativePath, req.file.buffer);
    const faviconUrl = storage.getUrl(relativePath);

    const { rows } = await adminPool.query(
      'UPDATE sys_businesses SET favicon_url = $1, updated_at = NOW() WHERE id = $2 RETURNING favicon_url',
      [faviconUrl, req.params.id],
    );
    const oldPath = pathFromReference(before[0].favicon_url);
    if (oldPath && oldPath !== relativePath) await storage.delete(oldPath).catch(() => {});
    success(res, rows[0]);
  } catch (err: any) {
    console.error('Failed to upload favicon', err?.message || err);
    error(res, msg('errors:admin.failedToUploadFavicon'), 'INTERNAL_ERROR', 500);
  }
});
