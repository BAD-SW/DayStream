import type { PoolClient } from 'pg';
import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * Modules per business (spec 51, gap 20; design 20). A module is used by a business only when four levels have it on:
 * the platform (`sys_feature_flags.enabled`), the tenant (`sys_feature_flag_overrides`, given by the system
 * administrator), the business (`sys_business_modules.granted`, given by the tenant) and the business's own choice
 * (`sys_business_modules.in_use`). Each level gives only what it has; taking a module away at a level keeps the
 * choices below it, so giving it back restores them.
 */

export interface ModuleDef {
  id: string;
  key: string;
  label: string;
  description: string | null;
  /** 'offerings' for the Offerings tabs; null for a main menu item. */
  parent_key: string | null;
  display_order: number;
  /** On for the platform. */
  enabled: boolean;
}

export class ModuleError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message); this.name = 'ModuleError'; }
}

// Tests make their own businesses without modules: the checks are on everywhere but in tests, where a test of
// the modules switches them on for itself.
let checking = process.env.NODE_ENV !== 'test';
export function setModuleChecks(on: boolean): void { checking = on; }
export function moduleChecksOn(): boolean { return checking; }

const TTL_MS = 30_000;
let defsCache: { at: number; defs: ModuleDef[] } | null = null;
const inUseCache = new Map<string, { at: number; keys: Set<string> }>();

/** Forget what is remembered (after any change). */
export function clearModuleCache(): void {
  defsCache = null;
  inUseCache.clear();
}

/** The modules, in menu order. */
export async function listModules(): Promise<ModuleDef[]> {
  if (defsCache && Date.now() - defsCache.at < TTL_MS) return defsCache.defs;
  const { rows } = await adminPool.query<ModuleDef>(
    `SELECT id, key, COALESCE(label, key) AS label, description, parent_key, display_order, enabled
       FROM sys_feature_flags WHERE kind = 'module' ORDER BY display_order, key`);
  defsCache = { at: Date.now(), defs: rows };
  return rows;
}

async function moduleByKey(key: string): Promise<ModuleDef> {
  const def = (await listModules()).find((m) => m.key === key);
  if (!def) throw new ModuleError(msg('errors:modules.unknownModule', { key }), 404, 'NOT_FOUND');
  return def;
}

/** The modules a business uses: on for the platform, given to its tenant, given to it, and switched on by it. */
export async function modulesInUse(businessId: string): Promise<Set<string>> {
  const hit = inUseCache.get(businessId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.keys;
  const { rows } = await adminPool.query<{ key: string }>(
    `SELECT f.key
       FROM sys_feature_flags f
       JOIN sys_businesses b ON b.id = $1
       JOIN sys_feature_flag_overrides o ON o.flag_id = f.id AND o.tenant_id = b.tenant_id AND o.enabled
       JOIN sys_business_modules bm ON bm.flag_id = f.id AND bm.business_id = b.id AND bm.granted AND bm.in_use
      WHERE f.kind = 'module' AND f.enabled`,
    [businessId]);
  const keys = new Set(rows.map((r) => r.key));
  inUseCache.set(businessId, { at: Date.now(), keys });
  return keys;
}

export async function isModuleInUse(businessId: string, key: string): Promise<boolean> {
  return (await modulesInUse(businessId)).has(key);
}

async function audit(tenantId: string, userId: string | null, action: string, def: ModuleDef, details: Record<string, unknown>) {
  await logAudit({ tenantId, userId: userId ?? undefined, action, resourceType: 'module', resourceId: def.id, details: { module: def.key, ...details } });
}

// ── Platform (system administrator) ─────────────────────────────────────────

/** The modules with their platform state and how many tenants have each. */
export async function platformModules() {
  const defs = await listModules();
  const { rows } = await adminPool.query<{ flag_id: string; n: number }>(
    `SELECT flag_id, COUNT(*)::int AS n FROM sys_feature_flag_overrides WHERE enabled GROUP BY flag_id`);
  return defs.map((d) => ({ ...d, tenants: rows.find((r) => r.flag_id === d.id)?.n ?? 0 }));
}

export async function setPlatform(key: string, enabled: boolean, userId: string, actorTenantId: string) {
  const def = await moduleByKey(key);
  await adminPool.query('UPDATE sys_feature_flags SET enabled = $2, updated_at = NOW() WHERE id = $1', [def.id, enabled]);
  clearModuleCache();
  await audit(actorTenantId, userId, 'module.platform', def, { enabled });
  return { ...def, enabled };
}

/** Every tenant, with whether it has the module (the Apply list). */
export async function tenantsForModule(key: string) {
  const def = await moduleByKey(key);
  const { rows } = await adminPool.query(
    `SELECT t.id, t.name, t.slug, t.status, t.territory_address, t.timezone, COALESCE(o.enabled, false) AS has
       FROM sys_tenants t LEFT JOIN sys_feature_flag_overrides o ON o.tenant_id = t.id AND o.flag_id = $1
      ORDER BY t.name`,
    [def.id]);
  return { module: def, tenants: rows };
}

async function setTenantRow(db: Pick<PoolClient, 'query'>, flagId: string, tenantId: string, has: boolean, userId: string) {
  await db.query(
    `INSERT INTO sys_feature_flag_overrides (flag_id, tenant_id, enabled, updated_by, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (flag_id, tenant_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [flagId, tenantId, has, userId]);
}

function assertPlatformOn(def: ModuleDef) {
  if (!def.enabled) throw new ModuleError(msg('errors:modules.offForPlatform', { module: def.label }), 409, 'MODULE_OFF_FOR_PLATFORM');
}

/** Make the tenants that have the module exactly these (Apply). Returns how many were switched on and off. */
export async function setTenantsForModule(key: string, tenantIds: string[], userId: string) {
  const def = await moduleByKey(key);
  const wanted = new Set(tenantIds);
  if (wanted.size > 0) assertPlatformOn(def);
  const { tenants } = await tenantsForModule(key);
  const known = new Set(tenants.map((t) => t.id as string));
  for (const id of wanted) if (!known.has(id)) throw new ModuleError(msg('errors:modules.tenantNotFound'), 404, 'NOT_FOUND');
  const on = tenants.filter((t) => !t.has && wanted.has(t.id));
  const off = tenants.filter((t) => t.has && !wanted.has(t.id));
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');
    for (const t of on) await setTenantRow(client, def.id, t.id, true, userId);
    for (const t of off) await setTenantRow(client, def.id, t.id, false, userId);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  clearModuleCache();
  for (const t of on) await audit(t.id, userId, 'module.tenant', def, { has: true, via: 'apply' });
  for (const t of off) await audit(t.id, userId, 'module.tenant', def, { has: false, via: 'apply' });
  return { on: on.length, off: off.length };
}

/** One tenant's modules: on for the platform, whether the tenant has each, and how many of its businesses do. */
export async function tenantModules(tenantId: string) {
  const defs = await listModules();
  const { rows } = await adminPool.query<{ flag_id: string; has: boolean; businesses: number }>(
    `SELECT f.id AS flag_id, COALESCE(o.enabled, false) AS has,
            (SELECT COUNT(*)::int FROM sys_business_modules bm JOIN sys_businesses b ON b.id = bm.business_id
              WHERE bm.flag_id = f.id AND bm.granted AND b.tenant_id = $1) AS businesses
       FROM sys_feature_flags f LEFT JOIN sys_feature_flag_overrides o ON o.flag_id = f.id AND o.tenant_id = $1
      WHERE f.kind = 'module'`,
    [tenantId]);
  return defs.map((d) => {
    const r = rows.find((x) => x.flag_id === d.id);
    return { ...d, has: !!r?.has, businesses: r?.businesses ?? 0 };
  });
}

export async function setTenantModule(tenantId: string, key: string, has: boolean, userId: string) {
  const def = await moduleByKey(key);
  if (has) assertPlatformOn(def);
  const { rows } = await adminPool.query('SELECT 1 FROM sys_tenants WHERE id = $1', [tenantId]);
  if (!rows[0]) throw new ModuleError(msg('errors:modules.tenantNotFound'), 404, 'NOT_FOUND');
  await setTenantRow(adminPool, def.id, tenantId, has, userId);
  clearModuleCache();
  await audit(tenantId, userId, 'module.tenant', def, { has });
  return { key, has };
}

// ── Tenant ───────────────────────────────────────────────────────────────────

async function tenantHas(tenantId: string, def: ModuleDef): Promise<boolean> {
  if (!def.enabled) return false;
  const { rows } = await adminPool.query('SELECT enabled FROM sys_feature_flag_overrides WHERE flag_id = $1 AND tenant_id = $2', [def.id, tenantId]);
  return !!rows[0]?.enabled;
}

function assertTenantHas(has: boolean, def: ModuleDef) {
  if (!has) throw new ModuleError(msg('errors:modules.notGivenToOrganisation', { module: def.label }), 409, 'MODULE_NOT_GIVEN');
}

/** The modules the tenant has (on for the platform and given to it), with how many of its businesses have each. */
export async function modulesOfTenant(tenantId: string) {
  return (await tenantModules(tenantId)).filter((m) => m.enabled && m.has);
}

/** The tenant's businesses, with whether each has the module (the Apply list). */
export async function businessesForModule(tenantId: string, key: string) {
  const def = await moduleByKey(key);
  assertTenantHas(await tenantHas(tenantId, def), def);
  const { rows } = await adminPool.query(
    `SELECT b.id, b.name, b.slug, b.status, COALESCE(bm.granted, false) AS has
       FROM sys_businesses b LEFT JOIN sys_business_modules bm ON bm.business_id = b.id AND bm.flag_id = $2
      WHERE b.tenant_id = $1 ORDER BY b.name`,
    [tenantId, def.id]);
  return { module: def, businesses: rows };
}

async function setBusinessRow(db: Pick<PoolClient, 'query'>, tenantId: string, businessId: string, flagId: string, granted: boolean, userId: string) {
  // A business given the module uses it straight away; given back, it keeps the owner's own choice.
  await db.query(
    `INSERT INTO sys_business_modules (tenant_id, business_id, flag_id, granted, in_use, updated_by) VALUES ($1, $2, $3, $4, true, $5)
     ON CONFLICT (business_id, flag_id) DO UPDATE SET granted = EXCLUDED.granted, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [tenantId, businessId, flagId, granted, userId]);
}

/** Make the tenant's businesses that have the module exactly these (Apply). */
export async function setBusinessesForModule(tenantId: string, key: string, businessIds: string[], userId: string) {
  const { module: def, businesses } = await businessesForModule(tenantId, key);
  const wanted = new Set(businessIds);
  const known = new Set(businesses.map((b) => b.id as string));
  for (const id of wanted) if (!known.has(id)) throw new ModuleError(msg('errors:modules.businessNotFound'), 404, 'NOT_FOUND');
  const on = businesses.filter((b) => !b.has && wanted.has(b.id));
  const off = businesses.filter((b) => b.has && !wanted.has(b.id));
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');
    for (const b of on) await setBusinessRow(client, tenantId, b.id, def.id, true, userId);
    for (const b of off) await setBusinessRow(client, tenantId, b.id, def.id, false, userId);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  clearModuleCache();
  for (const b of on) await audit(tenantId, userId, 'module.business', def, { business_id: b.id, business: b.name, has: true, via: 'apply' });
  for (const b of off) await audit(tenantId, userId, 'module.business', def, { business_id: b.id, business: b.name, has: false, via: 'apply' });
  return { on: on.length, off: off.length };
}

async function assertBusinessOfTenant(tenantId: string, businessId: string): Promise<string> {
  const { rows } = await adminPool.query('SELECT name FROM sys_businesses WHERE id = $1 AND tenant_id = $2', [businessId, tenantId]);
  if (!rows[0]) throw new ModuleError(msg('errors:modules.businessNotFound'), 404, 'NOT_FOUND');
  return rows[0].name as string;
}

/** One business, for its tenant: every module the tenant has, and whether the business has it. */
export async function modulesOfBusinessForTenant(tenantId: string, businessId: string) {
  await assertBusinessOfTenant(tenantId, businessId);
  const mine = await modulesOfTenant(tenantId);
  const { rows } = await adminPool.query<{ flag_id: string; granted: boolean }>(
    'SELECT flag_id, granted FROM sys_business_modules WHERE business_id = $1', [businessId]);
  return mine.map((m) => ({ ...m, has: !!rows.find((r) => r.flag_id === m.id)?.granted }));
}

export async function setBusinessModule(tenantId: string, businessId: string, key: string, has: boolean, userId: string) {
  const name = await assertBusinessOfTenant(tenantId, businessId);
  const def = await moduleByKey(key);
  if (has) assertTenantHas(await tenantHas(tenantId, def), def);
  await setBusinessRow(adminPool, tenantId, businessId, def.id, has, userId);
  clearModuleCache();
  await audit(tenantId, userId, 'module.business', def, { business_id: businessId, business: name, has });
  return { key, has };
}

// ── The business's own choice ────────────────────────────────────────────────

/** What carries on for a business when a module is switched off (criterion 11): a count and what it counts. */
export async function carriesOn(businessId: string, key: string): Promise<{ count: number; what: string } | null> {
  const count = async (sql: string) => Number((await adminPool.query<{ n: number }>(sql, [businessId])).rows[0]?.n ?? 0);
  switch (key) {
    case 'module.memberships':
      return { what: 'active_memberships', count: await count(`SELECT COUNT(*)::int AS n FROM mbr_enrollments WHERE business_id = $1 AND status = 'active'`) };
    case 'module.packages':
      return { what: 'active_packages', count: await count(`SELECT COUNT(*)::int AS n FROM pkg_purchases WHERE business_id = $1 AND status = 'active'`) };
    case 'module.promotions':
      return { what: 'active_promotions', count: await count(
        `SELECT COUNT(*)::int AS n FROM prm_promotions WHERE business_id = $1 AND status = 'active' AND (date_to IS NULL OR date_to >= CURRENT_DATE)`) };
    case 'module.services':
      return { what: 'upcoming_appointments', count: await count(
        `SELECT COUNT(*)::int AS n FROM apt_bookings WHERE business_id = $1 AND status IN ('confirmed', 'pending') AND start_time > NOW()`) };
    default:
      return null;
  }
}

/** The modules a business has been given, with whether it uses each, and what would carry on if switched off. */
export async function ownModules(businessId: string) {
  const { rows: biz } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  if (!biz[0]) throw new ModuleError(msg('errors:modules.businessNotFound'), 404, 'NOT_FOUND');
  const mine = await modulesOfTenant(biz[0].tenant_id);
  const { rows } = await adminPool.query<{ flag_id: string; granted: boolean; in_use: boolean }>(
    'SELECT flag_id, granted, in_use FROM sys_business_modules WHERE business_id = $1', [businessId]);
  const out = [];
  for (const m of mine) {
    const r = rows.find((x) => x.flag_id === m.id);
    if (!r?.granted) continue;
    out.push({ ...m, in_use: r.in_use, carries_on: r.in_use ? await carriesOn(businessId, m.key) : null });
  }
  return out;
}

export async function setInUse(businessId: string, key: string, inUse: boolean, userId: string) {
  const def = await moduleByKey(key);
  const { rows } = await adminPool.query(
    `SELECT bm.id, b.tenant_id FROM sys_business_modules bm JOIN sys_businesses b ON b.id = bm.business_id
      WHERE bm.business_id = $1 AND bm.flag_id = $2 AND bm.granted`, [businessId, def.id]);
  if (!rows[0] || !(await tenantHas(rows[0].tenant_id, def))) {
    throw new ModuleError(msg('errors:modules.notGivenToBusiness', { module: def.label }), 409, 'MODULE_NOT_GIVEN');
  }
  await adminPool.query('UPDATE sys_business_modules SET in_use = $2, updated_by = $3, updated_at = NOW() WHERE id = $1', [rows[0].id, inUse, userId]);
  clearModuleCache();
  await audit(rows[0].tenant_id, userId, 'module.in_use', def, { business_id: businessId, in_use: inUse });
  return { key, in_use: inUse };
}
