import { apiClient } from './client';

/** Modules per business (spec 51, gap 20; design 20): the platform, the tenant, the business, the business's own choice. */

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
export interface PlatformModule extends ModuleDef { tenants: number }
export interface TenantModule extends ModuleDef { has: boolean; businesses: number }
export interface BusinessModuleForTenant extends TenantModule { has: boolean }
export interface OwnModule extends TenantModule {
  in_use: boolean;
  /** What carries on if it is switched off (a count of things in force), or null. */
  carries_on: { count: number; what: string } | null;
}
export interface ApplyRow { id: string; name: string; slug: string; status: string; has: boolean; territory_address?: string | null; timezone?: string | null }
export interface ApplyResult { on: number; off: number }

/** The modules the active business uses (the menus, Offerings tabs, Checkout and the customer's pages follow it). */
export async function getMyModules(businessId: string): Promise<string[]> {
  const res = await apiClient.get('/v1/modules/mine', { params: { business_id: businessId } }); return res.data.data;
}

// System administrator
export async function getPlatformModules(): Promise<PlatformModule[]> {
  const res = await apiClient.get('/v1/modules/platform'); return res.data.data;
}
export async function setPlatformModule(key: string, enabled: boolean): Promise<ModuleDef> {
  const res = await apiClient.put(`/v1/modules/platform/${key}`, { enabled }); return res.data.data;
}
export async function getModuleTenants(key: string): Promise<{ module: ModuleDef; tenants: ApplyRow[] }> {
  const res = await apiClient.get(`/v1/modules/platform/${key}/tenants`); return res.data.data;
}
export async function setModuleTenants(key: string, tenantIds: string[]): Promise<ApplyResult> {
  const res = await apiClient.put(`/v1/modules/platform/${key}/tenants`, { tenant_ids: tenantIds }); return res.data.data;
}
export async function getTenantModules(tenantId: string): Promise<TenantModule[]> {
  const res = await apiClient.get(`/v1/modules/tenants/${tenantId}`); return res.data.data;
}
export async function setTenantModule(tenantId: string, key: string, has: boolean): Promise<void> {
  await apiClient.put(`/v1/modules/tenants/${tenantId}/${key}`, { has });
}

// Tenant
export async function getOrganisationModules(): Promise<TenantModule[]> {
  const res = await apiClient.get('/v1/modules/tenant'); return res.data.data;
}
export async function getModuleBusinesses(key: string): Promise<{ module: ModuleDef; businesses: ApplyRow[] }> {
  const res = await apiClient.get(`/v1/modules/tenant/${key}/businesses`); return res.data.data;
}
export async function setModuleBusinesses(key: string, businessIds: string[]): Promise<ApplyResult> {
  const res = await apiClient.put(`/v1/modules/tenant/${key}/businesses`, { business_ids: businessIds }); return res.data.data;
}
export async function getBusinessModulesForTenant(businessId: string): Promise<BusinessModuleForTenant[]> {
  const res = await apiClient.get(`/v1/modules/businesses/${businessId}`); return res.data.data;
}
export async function setBusinessModuleForTenant(businessId: string, key: string, has: boolean): Promise<void> {
  await apiClient.put(`/v1/modules/businesses/${businessId}/${key}`, { has });
}

// The business owner
export async function getOwnModules(businessId: string): Promise<OwnModule[]> {
  const res = await apiClient.get('/v1/modules/business', { params: { business_id: businessId } }); return res.data.data;
}
export async function setOwnModule(businessId: string, key: string, inUse: boolean): Promise<void> {
  await apiClient.put(`/v1/modules/business/${key}`, { in_use: inUse }, { params: { business_id: businessId } });
}
