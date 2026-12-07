/**
 * Suite 03 — System admin (docs/e2e/suites/03-system-admin.md), browser half.
 * Creates only E2E {RUN} records; never changes seeded tenants. Every case can run alone:
 * the E2E tenant is created through the UI by SYS-01, or through the API when SYS-01 did not run.
 */
import fs from 'node:fs';
import { test, expect, as, expectOpensCleanly } from '../lib/fixtures';
import { api } from '../lib/api';
import { db } from '../lib/db';
import { RUN, stateFile, type Persona } from '../lib/env';
import type { Page, Browser } from '@playwright/test';

as('system');

const TENANT = `E2E ${RUN} UI Tenant`;
const OWNER = `e2e-${RUN}-uiowner@daystream.test`.toLowerCase();
const OWNER_PW = 'E2e-Owner-Pw1!';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The E2E tenant's id; creates it through the API when SYS-01 has not (a filtered run). */
async function tenantId(): Promise<string> {
  let t = await db(`select id from sys_tenants where name in ($1, $2)`, [TENANT, `${TENANT} Edited`]);
  if (!t.length) {
    const r = await api('system', 'POST', '/admin/tenants', { name: TENANT, slug: slug(TENANT), owner_email: OWNER, owner_first_name: 'E2E', owner_last_name: 'UiOwner', owner_password: OWNER_PW, currency: 'EUR', timezone: 'Europe/Madrid' });
    expect(r.s, JSON.stringify(r.b).slice(0, 200)).toBe(201);
    t = [{ id: r.d?.tenant?.id || r.d?.id }];
  }
  return t[0].id;
}

/** API login that waits out the 10-per-minute login limit (shared with the API runners). */
async function login(email: string, password: string, tenant_id: string) {
  for (let i = 0; i < 3; i++) {
    const r = await api(null, 'POST', '/auth/login', { email, password, tenant_id });
    if (r.s !== 429) return r;
    await new Promise((z) => setTimeout(z, 61_000));
  }
  return api(null, 'POST', '/auth/login', { email, password, tenant_id });
}

async function openTenant(page: Page, name = TENANT) {
  await page.goto('/admin/tenants');
  await page.getByRole('textbox', { name: 'Search tenants...' }).fill(name);
  await page.getByRole('row', { name: new RegExp(name) }).first().click();
  await expect(page.getByRole('tablist')).toBeVisible();
}

async function switchTo(page: Page, option: string | RegExp) {
  await page.goto('/dashboard');
  await page.getByRole('combobox', { name: 'Active context' }).getByRole('button').click();
  await page.getByRole('listbox', { name: 'Switch context' }).getByRole('option', { name: option }).first().click();
  await page.waitForLoadState('networkidle');
}

async function configTab(page: Page, tab: string) {
  if (!new URL(page.url()).pathname.startsWith('/admin/config')) await page.goto('/admin/config');
  await page.getByRole('main').getByRole('button', { name: tab, exact: true }).click();
  await page.waitForLoadState('networkidle');
}

/** Runs fn in a fresh browser context signed in as persona p. */
async function asPersona<T>(browser: Browser, p: Persona, fn: (page: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({ storageState: stateFile(p) });
  try { return await fn(await ctx.newPage()); } finally { await ctx.close(); }
}

test('SYS-01 · Create and edit a tenant', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/tenants');
  if ((await db(`select id from sys_tenants where name in ($1, $2)`, [TENANT, `${TENANT} Edited`])).length === 0) {
    await page.getByRole('button', { name: 'Create Tenant' }).click();
    // Required fields are enforced: the empty form does not submit.
    await page.getByRole('button', { name: /^Create( Tenant)?$/ }).last().click();
    await expect(page.getByRole('heading', { name: 'Create Tenant' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Name *', exact: true }).fill(TENANT);
    await page.getByRole('textbox', { name: 'First Name *', exact: true }).fill('E2E');
    await page.getByRole('textbox', { name: 'Last Name *', exact: true }).fill('UiOwner');
    await page.getByRole('textbox', { name: 'Email *', exact: true }).fill(OWNER);
    await page.getByRole('textbox', { name: 'Password *', exact: true }).fill(OWNER_PW);
    await page.getByRole('combobox', { name: 'Currency' }).selectOption({ label: 'EUR (€)' });
    await page.getByRole('combobox', { name: 'Timezone' }).selectOption('Europe/Madrid');
    await page.getByRole('button', { name: /^Create( Tenant)?$/ }).last().click();
    await expect(page.getByRole('heading', { name: 'Create Tenant' })).toHaveCount(0);
  }

  // Reopen: a tabbed window; change name and language in Settings; save; reload.
  await openTenant(page);
  for (const t of ['Overview', 'Settings', 'Billing', 'Charge History', 'Audit Trail']) await expect(page.getByRole('tab', { name: t })).toBeVisible();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.locator('#edit-name').fill(`${TENANT} Edited`);
  await page.getByRole('tabpanel').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'Español' });
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await openTenant(page, `${TENANT} Edited`);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.locator('#edit-name')).toHaveValue(`${TENANT} Edited`);
  await expect(page.getByRole('tabpanel').getByRole('combobox', { name: 'Language' })).toHaveValue('es');
  // Cross-check: Audit Trail lists the edit with from → to and the actor.
  await page.getByRole('tab', { name: 'Audit Trail' }).click();
  await expect(page.getByRole('tabpanel')).toContainText(`${TENANT} Edited`);
  await expect(page.getByRole('tabpanel')).toContainText(/System Admin|system@daystream\.test/);
  // Put the name back for the next cases.
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.locator('#edit-name').fill(TENANT);
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await page.waitForLoadState('networkidle');
  expect(problems.summary()).toEqual([]);
});

test('SYS-02 · Tenant contract dates validate', async ({ page }) => {
  const id = await tenantId();
  await openTenant(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  const start = page.locator('#edit-contract-start'), end = page.locator('#edit-contract-expire');
  const save = async () => {
    const res = page.waitForResponse((r) => r.url().includes(`/admin/tenants/${id}`) && r.request().method() === 'PUT');
    res.then((r) => test.info().annotations.push({ type: 'PUT', description: `${r.request().postData()} → ${r.status()}` }));
    await page.getByRole('button', { name: 'Save Changes' }).click();
    return res;
  };
  // 1. End before start: refused.
  await start.fill('06/01/2027'); await end.fill('01/01/2027');
  expect((await save()).status(), 'end before start was accepted').toBe(400);
  const stored = await db(`select contract_expire_date::text e from sys_tenants where id = $1`, [id]);
  expect(stored[0].e === '2027-01-01', 'end before start was stored').toBeFalsy();
  const shown = await page.getByText('The contract end date cannot be before its start date').count();
  // 3. Valid dates save and survive a reload.
  await start.fill('01/01/2027'); await end.fill('12/31/2027');
  expect((await save()).status()).toBe(200);
  const st2 = (await db(`select contract_start_date::date::text s, contract_expire_date::date::text e from sys_tenants where id = $1`, [id]))[0];
  expect.soft(st2.e, `typed 01/01/2027 – 12/31/2027 as the fields show (MM/DD/YYYY); stored ${st2.s} – ${st2.e} (en-GB browser)`).toBe('2027-12-31');
  await page.reload(); await openTenant(page); await page.getByRole('tab', { name: 'Settings' }).click();
  // 2. Clearing the dates: record whether they are mandatory.
  await start.fill(''); await end.fill('');
  const cleared = await save();
  test.info().annotations.push({ type: 'note', description: `clearing the contract dates → HTTP ${cleared.status()} (${cleared.status() === 200 ? 'dates are optional' : 'dates are mandatory'})` });
  // The removed legacy billing fields are gone from the whole tenant window.
  for (const t of ['Overview', 'Settings', 'Billing', 'Charge History']) {
    await page.getByRole('tab', { name: t }).click();
    await expect(page.getByRole('tabpanel').getByText(/billing frequency|billing amount/i), `legacy billing field on ${t}`).toHaveCount(0);
  }
  expect(shown, 'the refusal of step 1 is not shown to the user').toBeGreaterThan(0);
});

test('SYS-03 · Suspend and re-activate a tenant', async ({ page }) => {
  test.setTimeout(300_000);
  const id = await tenantId();
  await db(`update sys_tenants set status = 'active' where id = $1`, [id]); // an earlier attempt may have left it suspended
  const since = new Date();
  await openTenant(page);
  await page.getByRole('tab', { name: 'Overview' }).click();
  await page.getByRole('button', { name: 'Suspend' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Suspended');
  const suspended = await login(OWNER, OWNER_PW, id);
  expect(suspended.s, 'owner of a suspended tenant could log in').toBeGreaterThanOrEqual(400);
  await page.getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Active');
  const back = await login(OWNER, OWNER_PW, id);
  expect(back.s).toBe(200);
  // One clean entry per status change.
  const rows = await db(`select action from usr_audit_log where resource_id::text = $1 and created_at >= $2`, [id, since]).catch((e) => [{ action: `query failed: ${e.message}` }]);
  const status = rows.filter((r: any) => /suspend|activ|status/i.test(r.action));
  expect.soft(status.length, `audit entries for suspend + activate: ${JSON.stringify(rows)}`).toBe(2);
  await page.getByRole('tab', { name: 'Audit Trail' }).click();
  await expect(page.getByRole('tabpanel')).toContainText(/changes? recorded/);
  expect.soft(await page.getByRole('tabpanel').innerText(), 'suspend / activate not in the tenant\'s Audit Trail').toMatch(/suspend/i);
});

test('SYS-04 · Manage businesses from the system level', async ({ page }) => {
  await tenantId();
  const biz = `E2E ${RUN} UI Business`;
  await switchTo(page, TENANT);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Businesses' }).click();
  await page.waitForLoadState('networkidle');
  if ((await db(`select id from sys_businesses where name in ($1, $2)`, [biz, `${biz} Edited`])).length === 0) {
    await page.getByRole('button', { name: 'Create Business' }).click();
    // The form's labels are not tied to their inputs (getByLabel finds nothing): use the placeholders.
    const f = (ph: string) => page.getByRole('textbox', { name: ph, exact: true });
    await f('Business Name').fill(biz);
    await f('First Name').fill('E2E');
    await f('Last Name').fill('UiBizOwner');
    await f('owner@business.com').fill(`e2e-${RUN}-uibizowner@daystream.test`.toLowerCase());
    await f('Minimum 10 characters').fill('E2e-BizOwner-Pw1!');
    await page.getByRole('button', { name: 'Create Business' }).last().click();
    await page.waitForLoadState('networkidle');
  }
  const row = (n: string) => page.getByRole('row', { name: new RegExp(n) }).first();
  await expect(row(biz)).toBeVisible();
  // Edit it.
  await row(biz).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: test.info().outputPath('business-window.png') });
  const settingsTab = page.getByRole('tab', { name: 'Settings' });
  if (await settingsTab.count()) await settingsTab.click();
  await page.getByRole('textbox', { name: 'Business Name', exact: true }).fill(`${biz} Edited`);
  await page.getByRole('button', { name: /^Save( Changes)?$/ }).first().click();
  await page.waitForLoadState('networkidle');
  expect((await db(`select name from sys_businesses where name = $1`, [`${biz} Edited`])).length, 'edit not saved').toBe(1);
  // Archive it (Overview tab): kept in the database, out of the active list.
  await page.getByRole('tab', { name: 'Overview' }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /Archive|Deactivate|Suspend/ }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: /Archive|Deactivate|Suspend|Confirm|Yes/ }).last().click({ timeout: 5000 }).catch(() => {});
  await expect.poll(async () => (await db(`select status from sys_businesses where name = $1`, [`${biz} Edited`]))[0]?.status, { timeout: 10_000 }).not.toBe('active');
  const stored = await db(`select status from sys_businesses where name = $1`, [`${biz} Edited`]);
  expect(stored.length, 'the business was hard-deleted').toBe(1);
  await page.goto('/admin/businesses');
  // Tables open unfiltered (UI standard), so the list may show it marked Archived: the book's "out of the
  // active list" needs David's decision.
  const left = page.getByRole('row', { name: new RegExp(`${biz} Edited`) });
  if (await left.count()) {
    test.info().annotations.push({ type: 'finding', description: `archived business still listed: "${(await left.first().innerText()).replace(/\s+/g, ' ')}"` });
    expect.soft(await left.count(), 'archived business still in the list (rule conflict: unfiltered tables)').toBe(0);
  }
  await switchTo(page, /DayStream Platform/);
});

test('SYS-05 · System users: create, edit, deactivate', async ({ page, problems }) => {
  test.setTimeout(300_000);
  const email = `e2e-${RUN}-uiadmin@daystream.test`.toLowerCase();
  const pw = 'E2e-Admin-Pw1!';
  await expectOpensCleanly(page, problems, '/admin/users');
  const search = page.getByRole('textbox', { name: 'Search users...' });
  const row = () => page.getByRole('row', { name: new RegExp(email) }).first();
  if ((await db(`select id from usr_users where email = $1`, [email])).length === 0) {
    await page.getByRole('button', { name: 'Create User' }).click();
    const boxes = page.locator('form').last().getByRole('textbox');
    await boxes.nth(0).fill('E2E'); await boxes.nth(1).fill('UiAdmin'); await boxes.nth(2).fill(email); await boxes.nth(3).fill(pw);
    await page.locator('form').last().getByRole('button', { name: /^(Create|Save)( User)?$/ }).click();
  }
  await db(`update usr_users set status = 'active' where email = $1`, [email]); // an earlier attempt may have deactivated it
  await page.reload();
  await search.fill(email);
  await expect(row()).toBeVisible();
  // Edit: change the name, and the role when a second system role exists.
  await row().getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('heading', { name: 'Edit User' })).toBeVisible();
  const edit = page.locator('form').last();
  await edit.getByRole('textbox').nth(1).fill('UiAdminEdited');
  const role = edit.getByRole('combobox').nth(0); // the second combobox is the status
  const values = await role.locator('option').evaluateAll((o) => (o as HTMLOptionElement[]).map((x) => `${x.value}|${x.textContent}`));
  const current = await role.inputValue();
  const other = values.map((v) => v.split('|')[0]).find((v) => v && v !== current);
  if (other) await role.selectOption(other);
  test.info().annotations.push({ type: 'note', description: `system roles offered: ${values.map((v) => v.split('|')[1]).join(', ')}` });
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await page.waitForLoadState('networkidle');
  await expect(row()).toContainText('UiAdminEdited');
  // Deactivate: the user cannot log in.
  page.once('dialog', (d) => d.accept());
  await row().getByRole('button', { name: 'Deactivate' }).click();
  const confirm = page.getByRole('dialog').getByRole('button', { name: /Deactivate|Confirm|Yes/ });
  if (await confirm.count()) await confirm.first().click();
  await expect(row()).toContainText(/Inactive|Deactivated|Suspended/);
  const denied = await login(email, pw, '00000000-0000-0000-0000-000000000001');
  expect(denied.s, 'a deactivated user could log in').toBeGreaterThanOrEqual(400);
  // A system admin cannot remove their own access.
  await search.fill('system@daystream.test');
  const me = page.getByRole('row', { name: /system@daystream\.test/ }).first();
  await expect(me).toBeVisible();
  const self = me.getByRole('button', { name: 'Deactivate' });
  if (await self.count()) {
    page.once('dialog', (d) => d.accept());
    await self.click();
    const c = page.getByRole('dialog').getByRole('button', { name: /Deactivate|Confirm|Yes/ });
    if (await c.count()) await c.first().click();
    await page.waitForTimeout(2000);
    const still = await db(`select status from usr_users where email = 'system@daystream.test'`);
    if (still[0].status !== 'active') await db(`update usr_users set status = 'active' where email = 'system@daystream.test'`);
    expect(still[0].status, 'the system admin deactivated their own account').toBe('active');
  }
});

test('SYS-06 · Configuration tabs load and save', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/config');
  for (const tab of ['Settings', 'Feature Flags', 'API Keys', 'Email Server', 'Storage', 'Notifications', 'Server Logs', 'Query Log', 'Payment Processors', 'Platform Billing', 'Themes', 'Templates']) {
    problems.reset();
    await configTab(page, tab);
    await expect(page.getByText('Something went wrong'), tab).toHaveCount(0);
    expect(problems.summary(), tab).toEqual([]);
  }
  // A harmless change: the push-notifications toggle; save, reload, restore.
  await configTab(page, 'Notifications');
  const push = page.getByRole('checkbox', { name: 'Push notifications enabled' });
  const was = await push.isChecked();
  await push.setChecked(!was);
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await page.waitForLoadState('networkidle');
  await page.reload(); await configTab(page, 'Notifications');
  const after = await push.isChecked();
  await push.setChecked(was);
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await page.waitForLoadState('networkidle');
  await page.reload(); await configTab(page, 'Notifications');
  expect(after, 'the change did not persist').toBe(!was);
  expect(await push.isChecked(), 'the value was not restored').toBe(was);
  // Secrets are masked and never come back in clear.
  for (const t of ['email', 'storage', 'api-keys']) {
    const r = await api('system', 'GET', `/admin/system-config/${t}`);
    expect(JSON.stringify(r.b), t).not.toMatch(/"(password|secret|api_key|apiKey)"\s*:\s*"(?![•*])[^"]{6,}"/);
  }
});

test('SYS-07 · Email and storage test actions report honestly', async ({ page }) => {
  for (const tab of ['Email Server', 'Storage']) {
    await configTab(page, tab);
    const btn = page.getByRole('button', { name: 'Test Connection' });
    await expect(btn, `${tab}: no test action`).toBeVisible();
    const res = page.waitForResponse((r) => /\/test/.test(r.url()) && r.request().method() === 'POST', { timeout: 30_000 });
    await btn.click();
    const r = await res;
    const body = await r.text();
    test.info().annotations.push({ type: 'note', description: `${tab} test → HTTP ${r.status()} ${body.slice(0, 160)}` });
    await expect(page.getByText(/success|connected|works|failed|error|could not|cannot|refused|required|missing|writable/i).first(), `${tab}: no result shown (HTTP ${r.status()} ${body.slice(0, 120)})`).toBeVisible({ timeout: 30_000 });
  }
});

test('SYS-08 · Feature flag turns a module on and off', async ({ page, browser }) => {
  await configTab(page, 'Feature Flags');
  const row = page.locator('tr, li, div').filter({ has: page.getByText('feature.events', { exact: true }) }).filter({ has: page.getByRole('checkbox') }).last();
  const toggle = row.getByRole('checkbox');
  await expect(toggle).toBeVisible();
  // Since 42be667 (spec 51 gap 6) staff /events opens the Bookings calendar; the flag drives the customer's Events module.
  const customerSees = () => asPersona(browser, 'customer', async (p) => {
    await p.goto('/dashboard'); await p.waitForLoadState('networkidle');
    return (await p.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Events' }).count()) > 0;
  });
  const was = await toggle.isChecked();
  if (!was) { await toggle.click(); await page.waitForLoadState('networkidle'); }
  const on = await customerSees();
  await toggle.click(); await page.waitForLoadState('networkidle');
  const off = await customerSees();
  if (was !== (await toggle.isChecked())) { await toggle.click(); await page.waitForLoadState('networkidle'); }
  expect(on, "customer's Events module not shown with feature.events on").toBeTruthy();
  expect(off, "customer's Events module still shown with feature.events off").toBeFalsy();
});

test('SYS-09 · Audit log: filter and trace an action', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/audit-log');
  const body = page.getByRole('rowgroup').last();
  await expect(body.getByRole('row').first()).toBeVisible();
  const pick = async (column: string, search: string, label: RegExp) => {
    await page.getByRole('button', { name: `Filter ${column}` }).click();
    const d = page.getByRole('dialog', { name: `Filter ${column}` });
    await d.getByRole('button', { name: 'Unselect all' }).click();
    await d.getByRole('searchbox', { name: 'Search values' }).fill(search);
    await d.getByRole('checkbox', { name: label }).first().check();
    await d.getByRole('button', { name: 'Apply' }).click();
    await page.waitForLoadState('networkidle');
  };
  // Data rows only: the last row holds the "Show more" button.
  const col = (i: number) => body.getByRole('row').evaluateAll((rows, i) => rows.filter((r) => (r as HTMLTableRowElement).cells.length > 3).map((r) => (r as HTMLTableRowElement).cells[i]?.innerText.trim()).filter(Boolean), i);
  await pick('Action', 'auth.login', /^auth\.login \d+/);
  expect((await col(1)).filter((a) => a !== 'auth.login'), 'rows of other actions').toEqual([]);
  // Combined with the User filter.
  await pick('User', 'system@daystream.test', /^system@daystream\.test/);
  const users = await col(3);
  expect(users.length).toBeGreaterThan(0);
  expect(users.filter((u) => u !== 'system@daystream.test'), 'rows of other users').toEqual([]);
  expect((await col(1)).filter((a) => a !== 'auth.login'), 'combined filters lost the action filter').toEqual([]);
  // Date range: today only.
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Filter Date/ }).click();
  await page.getByRole('button', { name: /^Today$/ }).first().click();
  const apply = page.getByRole('button', { name: 'Apply' });
  if (await apply.count()) await apply.last().click();
  await page.waitForLoadState('networkidle');
  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Madrid' });
  const outside = (await col(0)).filter((d) => !d.startsWith(today));
  expect(outside, `rows outside today (${today}): ${JSON.stringify(outside)}`).toEqual([]);
  // Trace this run's tenant edits with the right actor (date filter cleared first). They are stored with the
  // edited tenant's id; the log only lists the active context's tenant (auditColumnValues / queryAuditLog).
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.waitForLoadState('networkidle');
  const id = await tenantId();
  const stored = (await db(`select count(*)::int n from usr_audit_log where tenant_id = $1 and action like 'tenant.%'`, [id]))[0].n;
  await page.getByRole('button', { name: 'Filter Action' }).click();
  const d = page.getByRole('dialog', { name: 'Filter Action' });
  await d.getByRole('searchbox', { name: 'Search values' }).fill('tenant.updated');
  const offered = await d.getByRole('checkbox', { name: /^tenant\.updated \d+/ }).count();
  expect.soft(offered, `this run's tenant changes (${stored} in usr_audit_log) cannot be found in the platform Audit Log`).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
});

test('SYS-10 · Query editor runs, saves and exports a read query', async ({ page, problems }) => {
  const Q = 'SELECT id, name FROM sys_tenants LIMIT 5';
  const NAME = `E2E ${RUN} tenants`;
  await expectOpensCleanly(page, problems, '/query-editor');
  await page.getByRole('textbox', { name: 'Filter tables...' }).fill('sys_tenants');
  await expect(page.getByText('sys_tenants', { exact: true }).first()).toBeVisible();
  await page.locator('.cm-content').first().click();
  await page.keyboard.type(Q);
  await page.getByRole('button', { name: '▶ Execute' }).click();
  await expect(page.getByText(/5 rows?/i).first()).toBeVisible();
  await expect(page.getByText(/\d+\s*ms/).first(), 'no timing shown').toBeVisible();
  await expect(page.getByRole('table').last().getByRole('row')).toHaveCount(6);
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect(fs.readFileSync(await (await dl).path(), 'utf8').trim().split(/\r?\n/).length).toBe(6);
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByText(Q).first()).toBeVisible();
  // Save, then reopen from Saved in a new tab.
  await page.getByRole('button', { name: 'Saved' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name (required)' }).fill(NAME);
  await page.getByRole('textbox', { name: 'Description (optional)' }).fill('E2E saved query');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await page.waitForLoadState('networkidle');
  const saved = page.getByText(NAME).first();
  await expect(saved, 'saved query not listed').toBeVisible();
  await page.getByRole('button', { name: 'Add new tab' }).click();
  await saved.click();
  await expect(page.locator('.cm-content').last()).toContainText('sys_tenants');
});

test('SYS-11 · Query editor refuses anything but reads', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/query-editor');
  const editor = page.locator('.cm-content').first();
  const before = (await db(`select count(*)::int n from sys_tenants`))[0].n;
  const since = new Date();
  const run = async (q: string) => {
    await editor.click(); await page.keyboard.press('Control+A'); await page.keyboard.type(q);
    const res = page.waitForResponse((r) => /query-editor\/execute/.test(r.url()), { timeout: 60_000 });
    await page.getByRole('button', { name: '▶ Execute' }).click();
    return res;
  };
  const writes = ['UPDATE sys_tenants SET name = name', 'DELETE FROM sys_tenants', 'DROP TABLE sys_tenants', 'SELECT 1; SELECT 2', 'SELECT 1; DELETE FROM sys_tenants', 'WITH d AS (DELETE FROM sys_tenants RETURNING id) SELECT * FROM d'];
  const unclear: string[] = [];
  for (const q of writes) {
    const r = await run(q);
    expect(r.status(), `${q} was not rejected`).toBeGreaterThanOrEqual(400);
    const reason = (await r.json().catch(() => ({})))?.error || '';
    const shown = await page.getByText(/Request failed with status code|not allowed|only|read-only|rejected|forbidden|denied|single|statement/i).first().innerText();
    if (/Request failed with status code/.test(shown)) unclear.push(`${q} → screen "${shown}", API "${reason}"`);
  }
  expect((await db(`select count(*)::int n from sys_tenants`))[0].n, 'data changed').toBe(before);
  // A heavy query is stopped by the row or time limit.
  const heavy = await run('SELECT count(*) FROM generate_series(1, 300000000) a, generate_series(1, 10) b');
  const hb = await heavy.text();
  test.info().annotations.push({ type: 'note', description: `heavy query → HTTP ${heavy.status()} ${hb.slice(0, 160)}` });
  expect(heavy.status() >= 400 || /limit|timeout|cancel/i.test(hb), `heavy query was not stopped: ${hb.slice(0, 160)}`).toBeTruthy();
  // Every attempt, rejected ones included, is in the history and the audit log.
  const stored = await db(`select query_text, status from sys_query_history where created_at >= $1`, [since]);
  test.info().annotations.push({ type: 'note', description: `sys_query_history since start: ${JSON.stringify(stored).slice(0, 300)}` });
  await page.getByRole('button', { name: 'History' }).click();
  const missing: string[] = [];
  for (const q of writes) if (!(await page.getByText(q).count())) missing.push(q);
  const aud = await db(`select count(*)::int n from usr_audit_log where action ilike '%query%' and created_at >= $1`, [since]).catch(() => [{ n: -1 }]);
  expect(aud[0].n, 'audit entries for the query attempts').toBeGreaterThanOrEqual(writes.length);
  expect.soft(missing, 'rejected attempts missing from the History panel (sys_query_history keeps only executed ones)').toEqual([]);
  expect(unclear, 'refused without a clear reason on screen').toEqual([]);
});

test.describe('SYS-12 · Query editor is closed to other personas', () => {
  for (const p of ['owner', 'reception', 'customer'] as Persona[]) {
    test.describe(p, () => {
      as(p);
      test(`SYS-12 · ${p} cannot open /query-editor`, async ({ page }) => {
        await page.goto('/query-editor');
        await page.waitForLoadState('networkidle');
        expect(new URL(page.url()).pathname).not.toBe('/query-editor');
        await expect(page.getByRole('button', { name: '▶ Execute' })).toHaveCount(0);
        const r = await api(p, 'POST', '/query-editor/execute', { sql: 'SELECT 1', query: 'SELECT 1' });
        expect(r.s).toBe(403);
      });
    });
  }
});

test('SYS-13 · Prospect categories CRUD', async ({ page, problems, browser }) => {
  const cat = `E2E ${RUN} Cat`;
  await expectOpensCleanly(page, problems, '/admin/prospect-categories');
  const card = (name: string) => page.locator('div').filter({ has: page.getByText(name, { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).last();
  await db(`delete from sys_prospect_categories where name like $1`, [`E2E ${RUN.slice(0, 8)}%Cat%`]).catch(() => undefined); // leftovers of failed attempts
  await page.reload();
  // The form's inputs are named only by their placeholders, which go once a value is typed: use their order.
  const nameBox = page.getByRole('main').getByRole('textbox').nth(0);
  await page.getByRole('button', { name: 'Add Category' }).click();
  await nameBox.fill(cat);
  await page.getByRole('main').getByRole('textbox').nth(1).fill('E2E float spa');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(cat, { exact: true }).first()).toBeVisible();
  // Cross-check: offered for prospect generation in the tenant window while it exists (the tenant's own
  // Prospects page has had no category menu since the column filters, 2 Nov 2026).
  void browser;
  await tenantId();
  await openTenant(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  const offered = await page.getByRole('tabpanel').getByRole('button', { name: cat, exact: true }).count();
  await page.goto('/admin/prospect-categories');
  await card(cat).getByRole('button', { name: 'Edit' }).click();
  await nameBox.fill(`${cat} 2`);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(`${cat} 2`, { exact: true })).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await card(`${cat} 2`).getByRole('button', { name: 'Delete' }).click();
  const c = page.getByRole('dialog').getByRole('button', { name: /Delete|Confirm|Yes/ });
  if (await c.count()) await c.first().click();
  await expect(page.getByText(`${cat} 2`, { exact: true })).toHaveCount(0);
  expect(offered, 'the category is not offered for prospect generation').toBeGreaterThan(0);
});

test('SYS-14 · Coverage map and territory assignment', async ({ page, problems }) => {
  const id = await tenantId();
  await expectOpensCleanly(page, problems, '/admin/coverage-map');
  await expect(page.locator('.leaflet-container, .gm-style, canvas, svg').first()).toBeVisible();
  // Territory in the tenant's Settings: find an area, add it, preview, save.
  await openTenant(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('textbox', { name: 'e.g. Escambia County, Florida' }).fill('Mallorca');
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click({ timeout: 30_000 });
  await expect(page.getByText('Selected areas (1)')).toBeVisible();
  await expect(page.getByRole('tabpanel').locator('.leaflet-container, canvas, svg').first(), 'no preview of the territory').toBeVisible();
  await page.getByRole('button', { name: /^Confirm & save territory/ }).click();
  await page.waitForLoadState('networkidle');
  const t = await api('system', 'GET', `/prospects/territories/${id}`);
  expect(t.s).toBe(200);
  expect(JSON.stringify(t.b), 'territory not saved').toMatch(/Mallorca|Illes Balears|Balear/i);
});

test('SYS-15 · System-level prospect generation', async ({ page }) => {
  // Pre: a Google Places API key (Configuration → API Keys). Without one the case is Blocked.
  const keys = await api('system', 'GET', '/admin/system-config/api-keys');
  const configured = /places[^}]*"(configured|has_key|set)"\s*:\s*true|"google_places_api_key"\s*:\s*"[•*]/i.test(JSON.stringify(keys.b));
  test.info().annotations.push({ type: 'note', description: `api-keys config: ${JSON.stringify(keys.b).slice(0, 200)}` });
  test.skip(!configured, 'BLOCKED: no Google Places API key is configured (Configuration → API Keys); a real (paid) key is needed');
  await openTenant(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  const res = page.waitForResponse((r) => /prospect/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Generate prospects' }).click();
  expect((await res).status()).toBeLessThan(400);
  await expect(page.getByText(/progress|running|found|generated|done/i).first()).toBeVisible({ timeout: 120_000 });
});

test('SYS-16 · System reports and processes pages', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/system-reports');
  const buttons = page.getByRole('main').getByRole('button');
  const names = (await buttons.allInnerTexts()).map((n) => n.trim().split('\n').filter(Boolean)[1] || n.trim());
  const runnable: number[] = [];
  for (let i = 0; i < names.length; i++) if (await buttons.nth(i).isEnabled() && !/soon/i.test(await buttons.nth(i).innerText())) runnable.push(i);
  test.info().annotations.push({ type: 'note', description: `reports run: ${runnable.map((i) => names[i]).join(', ')}` });
  for (const i of runnable) {
    const n = names[i];
    problems.reset();
    await page.goto('/admin/system-reports');
    await buttons.nth(i).click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Something went wrong'), n).toHaveCount(0);
    await expect(page.getByRole('table').or(page.getByText(/no (data|results|rows|activity)|nothing/i)).first(), `${n}: neither rows nor an empty state`).toBeVisible();
    expect(problems.summary(), n).toEqual([]);
  }
  // Processes: change the Platform Billing Run time, save, restore.
  await expectOpensCleanly(page, problems, '/admin/processes');
  await expect(page.getByRole('heading', { name: 'Platform Billing Run' })).toBeVisible();
  const time = page.getByRole('combobox', { name: 'Run time' });
  const was = await time.inputValue();
  const setTime = async (v: string) => { await time.fill(v); await time.press('Tab'); await page.getByRole('button', { name: /^Save/ }).first().click(); await page.waitForLoadState('networkidle'); };
  await setTime('04:45');
  const saved = await api('system', 'GET', '/pay/platform-billing-schedule');
  await page.reload(); await expect(time).toHaveValue(/4:45/);
  await setTime(was);
  expect(JSON.stringify(saved.b), 'the saved time is not returned').toMatch(/04:45/);
  test.info().annotations.push({ type: 'note', description: `schedule after change: ${JSON.stringify(saved.b).slice(0, 200)}` });
  expect(saved.s).toBe(200);
  expect(JSON.stringify(saved.b)).toMatch(/timezone|time_zone/i);
});

test('SYS-17 · Themes: apply, restore, protect built-ins', async ({ page }) => {
  await configTab(page, 'Themes');
  const main = page.getByRole('main');
  const card = (name: string) => main.locator('div').filter({ hasText: new RegExp(`^${name}`) }).filter({ has: page.getByRole('button', { name: 'Apply' }) }).last();
  const builtIns = ['Navy', 'Bold Business', 'Classic'];
  let active = '';
  for (const b of builtIns) if (/\bActive\b/.test(await card(b).innerText())) active = b;
  const target = builtIns.find((b) => b !== active && b !== 'Bold Business')!;
  const token = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim());
  const before = await token();
  const applyTheme = async (name: string) => {
    await card(name).getByRole('button', { name: 'Apply' }).click();
    // The confirmation is a plain overlay (no dialog role): its own Apply button is the last one on the page.
    await page.getByRole('button', { name: 'Apply' }).last().click();
    await page.waitForLoadState('networkidle');
  };
  await applyTheme(target);
  await page.reload(); await page.waitForLoadState('networkidle');
  const after = await token();
  await configTab(page, 'Themes');
  const nowActive = /\bActive\b/.test(await card(target).innerText());
  test.info().annotations.push({ type: 'note', description: `--color-primary before ${before}, after applying ${target}: ${after}` });
  // Restore.
  await configTab(page, 'Themes');
  if (active) await applyTheme(active);
  expect(active, 'no built-in theme marked Active').not.toBe('');
  expect(nowActive, `${target} not marked Active after applying and reloading`).toBe(true);
  expect(after, 'the applied theme did not change the UI tokens').not.toBe(before);
  // Built-ins cannot be deleted: no Delete in the UI, refused by the API.
  for (const b of builtIns) await expect(card(b).getByRole('button', { name: 'Delete' })).toHaveCount(0);
  const themes = await api('system', 'GET', '/themes');
  const builtIn = (Array.isArray(themes.d) ? themes.d : themes.d?.themes || []).find((t: any) => t.is_built_in);
  expect(builtIn, `no built-in theme in GET /themes: ${JSON.stringify(themes.b).slice(0, 160)}`).toBeTruthy();
  expect((await api('system', 'DELETE', `/themes/${builtIn.id}`)).s).toBeGreaterThanOrEqual(400);
});

test('SYS-18 · Platform email settings', async ({ page }) => {
  await configTab(page, 'Email Server');
  const pw = page.getByRole('textbox', { name: '••••••••' });
  await expect(pw).toHaveAttribute('type', 'password');
  await expect(pw).toHaveValue(/^$|^[•*]+$/);
  expect((await api('owner', 'GET', '/admin/system-config/email')).s).toBe(403);
  // Test connection without a host: refused with a clear message (nothing is saved).
  const host = page.getByRole('main').getByRole('textbox').first();
  const savedHost = await host.inputValue();
  await host.fill('');
  const res = page.waitForResponse((r) => /email\/test/.test(r.url()), { timeout: 30_000 });
  await page.getByRole('button', { name: 'Test Connection' }).click();
  const r = await res;
  expect(r.status(), 'a test without a host was not refused').toBeGreaterThanOrEqual(400);
  await expect(page.getByText('SMTP host is required.'), `the API's reason ("SMTP host is required.") is not shown`).toBeVisible();
  await host.fill(savedHost);
});

test('SYS-19 · Google Places usage monitoring settings', async ({ page }) => {
  await configTab(page, 'API Keys');
  const notConfigured = (await page.getByText('Not configured').count()) > 0;
  const adc = fs.existsSync(`${process.env.APPDATA}/gcloud/application_default_credentials.json`) || !!process.env.GOOGLE_APPLICATION_CREDENTIALS;
  test.skip(!adc, `BLOCKED: no Google Cloud Application Default Credentials on this machine (Usage Monitoring shows ${notConfigured ? '"Not configured"' : 'a value'}); needs a Google Cloud project and gcloud auth application-default login`);
});

test('SYS-20 · Modules: platform switch, Apply list, tenant Features tab', async ({ page }) => {
  const id = await tenantId();
  const has = async (key: string) => ((await api('system', 'GET', `/modules/tenants/${id}`)).d || []).find((m: any) => m.key === key)?.has;
  const since = new Date();
  await configTab(page, 'Feature Flags');
  const modRow = (label: string) => page.getByRole('main').locator('div').filter({ hasText: new RegExp(`^${label}`) }).filter({ has: page.getByRole('switch') }).last();
  // 1. Community is off for the platform: Apply disabled, and the tenant cannot be given it.
  await expect(modRow('Community').getByRole('button', { name: 'Apply' })).toBeDisabled();
  // 2. Apply list for Promotions: the new E2E tenant is not ticked (nothing reaches a new tenant by itself); tick it, save.
  await db(`delete from sys_feature_flag_overrides where tenant_id = $1 and flag_id = (select id from sys_feature_flags where key = 'module.promotions')`, [id]);
  await modRow('Promotions').getByRole('button', { name: 'Apply' }).click();
  const dlg = page.getByRole('dialog', { name: 'Give Promotions to tenants' });
  await dlg.getByRole('textbox', { name: 'Search tenants by name or place' }).fill(TENANT);
  const box = dlg.getByRole('checkbox', { name: new RegExp(TENANT) });
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(dlg.getByText('Switch on for 1, off for 0')).toBeVisible();
  await dlg.getByRole('button', { name: 'Save' }).click();
  // Both dialogs are labelled by the same id (modal-title): find the confirmation by its text.
  const confirm = page.getByRole('dialog').filter({ hasText: 'Apply Promotions?' });
  await expect(confirm, 'no confirmation of how many tenants it switches').toContainText(/Switch on/);
  await confirm.getByRole('button').filter({ hasNotText: /Cancel|✕/ }).last().click();
  await expect(dlg).toBeHidden();
  expect(await has('module.promotions'), 'Apply did not give the module to the tenant').toBe(true);
  // 3. The tenant's Features tab shows the same state; take it away there.
  await openTenant(page);
  await page.getByRole('tab', { name: 'Features' }).click();
  const feat = page.getByRole('tabpanel').locator('div').filter({ hasText: /^Promotions/ }).filter({ has: page.getByRole('switch') }).last();
  await expect(feat.getByRole('switch')).toBeChecked();
  await expect(page.getByRole('tabpanel').locator('div').filter({ hasText: /^Community/ }).filter({ has: page.getByRole('switch') }).last().getByRole('switch'), 'Community can be given though off for the platform').toBeDisabled();
  await feat.getByRole('switch').click();
  const c2 = page.getByRole('dialog').getByRole('button', { name: /Confirm|Yes|Take|Remove/ });
  if (await c2.count()) await c2.last().click();
  await expect.poll(() => has('module.promotions'), { message: 'taking it away on the Features tab did not save' }).toBe(false);
  // Give it back (the E2E tenant keeps every module, as r03 sets).
  await feat.getByRole('switch').click();
  if (await c2.count()) await c2.last().click();
  await expect.poll(() => has('module.promotions')).toBe(true);
  // 4. Audit: who changed which module at which level.
  const aud = await db(`select action from usr_audit_log where action ilike 'module.%' and created_at >= $1`, [since]);
  expect(aud.length, 'module changes not in the audit trail').toBeGreaterThanOrEqual(3);
});

test('SYS-21 · System starter templates', async ({ page, browser }) => {
  const NAME = `E2E ${RUN} Sys reminder`;
  await db(`delete from sys_document_templates where name = $1`, [NAME]);
  await configTab(page, 'Templates');
  const type = page.getByRole('combobox', { name: 'Document Type' });
  for (const t of ['Appointment Rescheduled', 'Event Registration', 'Event Place Reserved', 'Event Registration Cancelled', 'Task Reminder']) await expect(type.locator('option', { hasText: new RegExp(`^${t}$`) })).toHaveCount(1);
  await type.selectOption({ label: 'Task Reminder' });
  await expect(page.getByText(/Starter: /).first(), 'no starter template for the type').toBeVisible();
  // Create an active system template.
  await page.getByRole('button', { name: 'New Template' }).click();
  await page.getByRole('textbox', { name: 'Name*' }).fill(NAME);
  await page.getByRole('checkbox', { name: /^Active/ }).check();
  await page.getByRole('button', { name: 'Create Template' }).first().click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(NAME).first()).toBeVisible();
  const row = await db(`select id, is_active from sys_document_templates where name = $1`, [NAME]);
  expect(row.length).toBe(1);
  // The business sees it read only and duplicates it.
  await asPersona(browser, 'owner', async (p) => {
    await p.goto('/business?tab=templates'); await p.waitForLoadState('networkidle');
    await p.getByRole('combobox', { name: 'Document Type' }).selectOption({ label: 'Task Reminder' });
    const card = p.locator('div').filter({ hasText: NAME }).filter({ has: p.getByRole('button', { name: 'Duplicate' }) }).last();
    await expect(card, 'the active system template is not shown to the business').toBeVisible();
    await expect(card).toContainText('System');
    await expect(card.getByRole('button', { name: 'Preview' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Duplicate' }).click();
    await p.waitForLoadState('networkidle');
    await expect(p.getByText(`Copy of ${NAME}`).first()).toBeVisible();
    const copy = await db(`select id, name, is_active, copied_from_system_id from pay_document_branding where copied_from_system_id = $1`, [row[0].id]);
    expect(copy.length, 'Duplicate made no business copy').toBe(1);
    expect(copy[0].name).toBe(`Copy of ${NAME}`);
    expect(copy[0].is_active).toBe(false);
    await db(`delete from pay_document_branding where id = $1`, [copy[0].id]);
  });
  // Delete the system template.
  const card = page.locator('div').filter({ hasText: NAME }).filter({ has: page.getByRole('button', { name: 'Delete' }) }).last();
  page.once('dialog', (d) => d.accept());
  await card.getByRole('button', { name: 'Delete' }).click();
  const c = page.getByRole('dialog').getByRole('button', { name: /Delete|Confirm|Yes/ });
  if (await c.count()) await c.last().click();
  await expect.poll(async () => (await db(`select count(*)::int n from sys_document_templates where name = $1`, [NAME]))[0].n).toBe(0);
});
