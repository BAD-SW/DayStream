import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { app } from '../src/app';
import { adminPool } from '../src/db/pool';
import * as authService from '../src/services/auth.service';
import { removeTestData } from './helpers/cleanup';
import { clearModuleCache, modulesInUse } from '../src/services/modules.service';
import { setModuleChecks } from '../src/middleware/require-module';
import { clearScopeCache } from '../src/auth/tenant-context';

// Spec 51, gap 20 (Requirement 20; design 20): modules per business, level by level.

interface Res { statusCode: number; body: any }
function request(method: string, path: string, body?: unknown, token?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port: address.port, path, method,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); try { resolve({ statusCode: res.statusCode!, body: JSON.parse(d) }); } catch { resolve({ statusCode: res.statusCode!, body: d }); } });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}

let T1: string; let T2: string; let B1: string; let B2: string;
let SYSTEM: string; let TENANT: string; let OWNER: string; let OTHER_TENANT: string;
const userIds: string[] = [];

async function tenant(slug: string) {
  return (await adminPool.query(
    `INSERT INTO sys_tenants (name, slug, status) VALUES ($1, $1, 'active')
     ON CONFLICT (slug) DO UPDATE SET status = 'active' RETURNING id`, [slug])).rows[0].id as string;
}
async function business(tenantId: string, slug: string) {
  return (await adminPool.query(
    `INSERT INTO sys_businesses (tenant_id, name, slug, status, timezone, currency) VALUES ($1, $2, $2, 'active', 'Europe/Madrid', 'EUR')
     ON CONFLICT (tenant_id, slug) DO UPDATE SET status = 'active' RETURNING id`, [tenantId, slug])).rows[0].id as string;
}
async function user(tenantId: string, businessId: string, email: string, role: string, persona: string, permissions: string[]) {
  const id = (await adminPool.query(
    `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
     VALUES ($1, $2, $3, 'Mod', 'Tester', 'hashed', $4, 'active', $5)
     ON CONFLICT (tenant_id, email) DO UPDATE SET business_id = EXCLUDED.business_id, role = EXCLUDED.role, persona = EXCLUDED.persona, status = 'active'
     RETURNING id`, [tenantId, businessId, email, role, persona])).rows[0].id as string;
  userIds.push(id);
  return authService.generateAccessToken(id, tenantId, role, permissions);
}
const uses = async (businessId: string) => { clearModuleCache(); return Array.from(await modulesInUse(businessId)).sort(); };

describe('Modules per business (spec 51, gap 20)', () => {
  beforeAll(async () => {
    T1 = await tenant('mod-test-tenant-1');
    T2 = await tenant('mod-test-tenant-2');
    B1 = await business(T1, 'mod-test-biz-1');
    B2 = await business(T1, 'mod-test-biz-2');
    const B3 = await business(T2, 'mod-test-biz-3');
    // Clean start: nothing given to these tenants or businesses, every module on for the platform but Community.
    await adminPool.query(`DELETE FROM sys_feature_flag_overrides WHERE tenant_id = ANY($1::uuid[])`, [[T1, T2]]);
    await adminPool.query(`DELETE FROM sys_business_modules WHERE business_id = ANY($1::uuid[])`, [[B1, B2, B3]]);
    await adminPool.query(`UPDATE sys_feature_flags SET enabled = (key <> 'module.community') WHERE kind = 'module'`);
    SYSTEM = await user(T1, B1, 'mod-test-system@example.com', 'system_admin', 'system', ['*:*']);
    TENANT = await user(T1, B1, 'mod-test-tenant@example.com', 'tenant_owner', 'tenant', ['settings:*']);
    OWNER = await user(T1, B1, 'mod-test-owner@example.com', 'business_owner', 'business', ['settings:*', 'services:*', 'memberships:*']);
    OTHER_TENANT = await user(T2, B3, 'mod-test-tenant2@example.com', 'tenant_owner', 'tenant', ['settings:*']);
    clearScopeCache(); clearModuleCache();
  });
  afterAll(async () => {
    setModuleChecks(false);
    await adminPool.query(`UPDATE sys_feature_flags SET enabled = (key <> 'module.community') WHERE kind = 'module'`);
    await removeTestData({ businessIds: [B1, B2], tenantIds: [T1, T2], userIds });
    clearModuleCache();
  });

  it('a new tenant and its businesses start with no switchable module', async () => {
    expect(await uses(B1)).toEqual([]);
    const shown = await request('GET', `/api/v1/modules/tenants/${T1}`, undefined, SYSTEM);
    expect(shown.statusCode).toBe(200);
    expect(shown.body.data.every((m: any) => m.has === false)).toBe(true);
    expect(shown.body.data.map((m: any) => m.key)).toContain('module.products');
  });

  it('Apply makes the tenants that have a module exactly those ticked', async () => {
    // The list is every tenant: the others keep what they have (the development database's real tenants).
    const before = await request('GET', '/api/v1/modules/platform/module.products/tenants', undefined, SYSTEM);
    const others = before.body.data.tenants.filter((t: any) => t.has && t.id !== T1 && t.id !== T2).map((t: any) => t.id as string);
    const out = await request('PUT', '/api/v1/modules/platform/module.products/tenants', { tenant_ids: [...others, T1, T2] }, SYSTEM);
    expect(out.statusCode).toBe(200);
    expect(out.body.data).toEqual({ on: 2, off: 0 });
    const again = await request('PUT', '/api/v1/modules/platform/module.products/tenants', { tenant_ids: [...others, T1] }, SYSTEM);
    expect(again.body.data).toEqual({ on: 0, off: 1 });
    const list = await request('GET', '/api/v1/modules/platform/module.products/tenants', undefined, SYSTEM);
    const mine = list.body.data.tenants.filter((t: any) => t.id === T1 || t.id === T2).map((t: any) => [t.id, t.has]);
    expect(mine).toEqual(expect.arrayContaining([[T1, true], [T2, false]]));
    // Given to the tenant only: its businesses do not have it yet.
    expect(await uses(B1)).toEqual([]);
  });

  it('the tenant gives a module only to its own businesses, and only what it has; a business uses it straight away', async () => {
    expect((await request('PUT', `/api/v1/modules/tenant/module.memberships/businesses`, { business_ids: [B1] }, TENANT)).statusCode).toBe(409);
    const apply = await request('PUT', '/api/v1/modules/tenant/module.products/businesses', { business_ids: [B1, B2] }, TENANT);
    expect(apply.body.data).toEqual({ on: 2, off: 0 });
    expect(await uses(B1)).toEqual(['module.products']);
    expect(await uses(B2)).toEqual(['module.products']);
    // Another tenant's businesses are not in reach.
    expect([403, 404]).toContain((await request('GET', `/api/v1/modules/businesses/${B1}`, undefined, OTHER_TENANT)).statusCode);
    // A business owner cannot give themselves modules, nor change the platform.
    expect((await request('GET', '/api/v1/modules/tenant', undefined, OWNER)).statusCode).toBe(403);
    expect((await request('PUT', '/api/v1/modules/platform/module.products', { enabled: false }, OWNER)).statusCode).toBe(403);
  });

  it('the business decides itself; the menus read what it uses', async () => {
    const own = await request('GET', `/api/v1/modules/business?business_id=${B1}`, undefined, OWNER);
    expect(own.body.data.map((m: any) => [m.key, m.in_use])).toEqual([['module.products', true]]);
    expect((await request('PUT', `/api/v1/modules/business/module.products?business_id=${B1}`, { in_use: false }, OWNER)).statusCode).toBe(200);
    expect(await uses(B1)).toEqual([]);
    const mine = await request('GET', `/api/v1/modules/mine?business_id=${B1}`, undefined, OWNER);
    expect(mine.body.data).toEqual([]);
    // A module it was not given cannot be switched on.
    expect((await request('PUT', `/api/v1/modules/business/module.services?business_id=${B1}`, { in_use: true }, OWNER)).statusCode).toBe(409);
    await request('PUT', `/api/v1/modules/business/module.products?business_id=${B1}`, { in_use: true }, OWNER);
  });

  it('taking a module away hides it below and keeps the choices there; giving it back restores them', async () => {
    // B2's owner switched it off for themselves.
    await adminPool.query(`UPDATE sys_business_modules SET in_use = false WHERE business_id = $1`, [B2]);
    // The platform switches it off: nobody has it.
    await request('PUT', '/api/v1/modules/platform/module.products', { enabled: false }, SYSTEM);
    expect(await uses(B1)).toEqual([]);
    // It cannot be given while off for the platform.
    expect((await request('PUT', `/api/v1/modules/tenants/${T2}/module.products`, { has: true }, SYSTEM)).statusCode).toBe(409);
    await request('PUT', '/api/v1/modules/platform/module.products', { enabled: true }, SYSTEM);
    expect(await uses(B1)).toEqual(['module.products']);
    // The tenant loses it, then gets it back: B1 uses it again, B2 is still off by its own choice.
    await request('PUT', `/api/v1/modules/tenants/${T1}/module.products`, { has: false }, SYSTEM);
    expect(await uses(B1)).toEqual([]);
    await request('PUT', `/api/v1/modules/tenants/${T1}/module.products`, { has: true }, SYSTEM);
    expect(await uses(B1)).toEqual(['module.products']);
    expect(await uses(B2)).toEqual([]);
    // The tenant takes it from B1 and gives it back one business at a time.
    await request('PUT', `/api/v1/modules/businesses/${B1}/module.products`, { has: false }, TENANT);
    expect(await uses(B1)).toEqual([]);
    await request('PUT', `/api/v1/modules/businesses/${B1}/module.products`, { has: true }, TENANT);
    expect(await uses(B1)).toEqual(['module.products']);
  });

  it('a module that is off refuses new use; what is in force carries on; reads stay open', async () => {
    setModuleChecks(true);
    try {
      // Products in use: a product can be made.
      const made = await request('POST', `/api/v1/merchandise?business_id=${B1}`, { name: 'Mod Oil', price: 1000 }, OWNER);
      expect(made.statusCode).not.toBe(403);
      // Memberships not in use: a new plan is refused with the module's name; reading is not.
      const refused = await request('POST', `/api/v1/memberships/plans?business_id=${B1}`, { name: 'Gold' }, OWNER);
      expect(refused.statusCode).toBe(403);
      expect(refused.body).toMatchObject({ code: 'MODULE_OFF', module: 'module.memberships' });
      expect(refused.body.error).toMatch(/Memberships/);
      expect((await request('GET', `/api/v1/memberships/plans?business_id=${B1}`, undefined, OWNER)).statusCode).not.toBe(403);
      // Winding down a membership already sold is not refused by the module check.
      const cancel = await request('PUT', `/api/v1/memberships/00000000-0000-0000-0000-000000000099/cancel?business_id=${B1}`, {}, OWNER);
      expect(cancel.body.code).not.toBe('MODULE_OFF');
    } finally {
      setModuleChecks(false);
    }
  });

  it('Checkout sells only what is in use; a new appointment needs Services', async () => {
    setModuleChecks(true);
    try {
      const fake = '00000000-0000-0000-0000-000000000098';
      const membershipLine = await request('POST', `/api/v1/checkout/orders/${fake}/items?business_id=${B1}`, { item_type: 'membership', item_name: 'Gold', quantity: 1, unit_price: 1000 }, OWNER);
      expect(membershipLine.body).toMatchObject({ code: 'MODULE_OFF', module: 'module.memberships' });
      const productLine = await request('POST', `/api/v1/checkout/orders/${fake}/items?business_id=${B1}`, { item_type: 'product', item_name: 'Oil', quantity: 1, unit_price: 1000 }, OWNER);
      expect(productLine.body.code).not.toBe('MODULE_OFF');
      // Services not given to B1 yet: a new appointment is refused.
      const booking = await request('POST', `/api/v1/bookings?business_id=${B1}`, {}, OWNER);
      expect(booking.body).toMatchObject({ code: 'MODULE_OFF', module: 'module.services' });
    } finally {
      setModuleChecks(false);
    }
  });

  it('says what carries on before a module is switched off, and records every change in the audit trail', async () => {
    await request('PUT', `/api/v1/modules/tenants/${T1}/module.services`, { has: true }, SYSTEM);
    await request('PUT', `/api/v1/modules/businesses/${B1}/module.services`, { has: true }, TENANT);
    const own = await request('GET', `/api/v1/modules/business?business_id=${B1}`, undefined, OWNER);
    const services = own.body.data.find((m: any) => m.key === 'module.services');
    expect(services.carries_on).toMatchObject({ what: 'upcoming_appointments', count: expect.any(Number) });
    const { rows } = await adminPool.query(
      `SELECT action FROM usr_audit_log WHERE resource_type = 'module' AND tenant_id = ANY($1::uuid[]) ORDER BY created_at`, [[T1, T2]]);
    const actions = new Set(rows.map((r) => r.action));
    expect(actions).toEqual(new Set(['module.platform', 'module.tenant', 'module.business', 'module.in_use']));
  });
});
