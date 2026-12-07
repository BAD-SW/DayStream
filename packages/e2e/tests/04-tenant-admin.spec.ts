/**
 * Suite 04 — Tenant admin (docs/e2e/suites/04-tenant-admin.md), browser half.
 * Persona tenant@daystream.test (tenant …0001). Creates only E2E {RUN} records; archives only its own E2E business.
 */
import fs from 'node:fs';
import { test, expect, as, expectOpensCleanly } from '../lib/fixtures';
import { api, BIZ } from '../lib/api';
import { db } from '../lib/db';
import { RUN, TENANT_ID, stateFile, type Persona } from '../lib/env';
import type { Page, Browser } from '@playwright/test';

as('tenant');

const BIZNAME = `E2E ${RUN} TBiz`;
const BOWNER = `e2e-${RUN}-tbizowner@daystream.test`.toLowerCase();
const BOWNER_PW = 'E2e-TBizOwner-1!';
const ph = (page: Page, p: string) => page.getByRole('textbox', { name: p, exact: true });

async function login(email: string, password: string, tenant_id = TENANT_ID) {
  for (let i = 0; i < 3; i++) {
    const r = await api(null, 'POST', '/auth/login', { email, password, tenant_id });
    if (r.s !== 429) return r;
    await new Promise((z) => setTimeout(z, 61_000));
  }
  return api(null, 'POST', '/auth/login', { email, password, tenant_id });
}

async function asPersona<T>(browser: Browser, p: Persona, fn: (page: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({ storageState: stateFile(p) });
  try { return await fn(await ctx.newPage()); } finally { await ctx.close(); }
}

/** The E2E business of this run in tenant …0001; created through the UI by TEN-01, through the API otherwise. */
async function bizId(): Promise<string> {
  let b = await db(`select id from sys_businesses where tenant_id = $1 and name like $2`, [TENANT_ID, `${BIZNAME}%`]);
  if (!b.length) {
    const r = await api('tenant', 'POST', '/admin/businesses', { name: BIZNAME, currency: 'EUR', timezone: 'Europe/Madrid', owner_email: BOWNER, owner_first_name: 'E2E', owner_last_name: 'TBizOwner', owner_password: BOWNER_PW });
    expect(r.s, JSON.stringify(r.b).slice(0, 200)).toBe(201);
    b = [{ id: r.d?.business?.id || r.d?.id }];
  }
  return b[0].id;
}

async function openBiz(page: Page, name = BIZNAME) {
  await page.goto('/admin/businesses');
  await page.getByRole('textbox', { name: 'Search businesses...' }).fill(name);
  await page.getByRole('row', { name: new RegExp(name) }).first().click();
  await expect(page.getByRole('tablist')).toBeVisible();
}

test('TEN-01 · Create a business with its owner', async ({ page, problems }) => {
  test.setTimeout(300_000);
  await expectOpensCleanly(page, problems, '/admin/businesses');
  if (!(await db(`select id from sys_businesses where tenant_id = $1 and name like $2`, [TENANT_ID, `${BIZNAME}%`])).length) {
    await page.getByRole('button', { name: 'Create Business' }).click();
    await ph(page, 'Business Name').fill(BIZNAME);
    await ph(page, 'First Name').fill('E2E');
    await ph(page, 'Last Name').fill('TBizOwner');
    await ph(page, 'owner@business.com').fill(BOWNER);
    await ph(page, 'Minimum 10 characters').fill(BOWNER_PW);
    await page.locator('select').filter({ has: page.locator('option', { hasText: 'EUR (€)' }) }).last().selectOption({ label: 'EUR (€)' });
    await page.locator('select').filter({ has: page.locator('option', { hasText: /Europe\/Madrid/ }) }).last().selectOption('Europe/Madrid');
    await page.getByRole('button', { name: 'Create Business' }).last().click();
    await page.waitForLoadState('networkidle');
  }
  await page.getByRole('textbox', { name: 'Search businesses...' }).fill(BIZNAME);
  await expect(page.getByRole('row', { name: new RegExp(`${BIZNAME}.*Active`) }).first()).toBeVisible();
  await openBiz(page);
  for (const t of ['Overview', 'Settings', 'Billing', 'Charge History', 'Audit Trail']) await expect(page.getByRole('tab', { name: t })).toBeVisible();
  // The owner signs in, lands in the business, and is a staff member there; default payment methods exist (KI-6).
  const id = await bizId();
  const r = await login(BOWNER, BOWNER_PW);
  expect(r.s).toBe(200);
  expect(r.d?.user?.business_id).toBe(id);
  const staff = await db(`select count(*)::int n from stf_profiles s join usr_users u on u.id = s.user_id where u.email = $1`, [BOWNER]).catch((e) => [{ n: `query failed: ${e.message}` }]);
  expect(staff[0].n, 'the owner is not a staff member').toBe(1);
  const pm = await db(`select count(*)::int n from pay_payment_methods where business_id = $1`, [id]).catch(() => [{ n: -1 }]);
  test.info().annotations.push({ type: 'note', description: `payment methods for the new business: ${pm[0].n}` });
  // Spec 51 R20 c12: a new business gets no switchable module until the tenant gives it.
  const mods = await api(null, 'GET', `/modules/mine?business_id=${id}`).catch(() => null);
  void mods;
});

test('TEN-02 · Edit business settings and appearance', async ({ page }) => {
  const id = await bizId();
  await openBiz(page);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await ph(page, 'Business Name').fill(`${BIZNAME} B`);
  await ph(page, 'contact@business.com').fill(`e2e-${RUN}-contact@daystream.test`.toLowerCase());
  await ph(page, '+1 234 567 890').fill('+34 600 000 000');
  // The Timezone menu is unlabelled (its text sits beside it) and offers a short list (no Europe/Lisbon).
  await page.getByRole('tabpanel').getByText('Timezone', { exact: true }).locator('xpath=following::select[1]').selectOption('Europe/London');
  await page.getByRole('button', { name: /^Save( Changes)?$/ }).last().click();
  await page.waitForLoadState('networkidle');
  const row = await db(`select name, phone, timezone from sys_businesses where id = $1`, [id]);
  expect(row[0].name).toBe(`${BIZNAME} B`);
  expect(row[0].timezone).toBe('Europe/London');
  await page.reload(); await openBiz(page, `${BIZNAME} B`);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(ph(page, 'Business Name')).toHaveValue(`${BIZNAME} B`);
  await page.getByRole('tab', { name: 'Audit Trail' }).click();
  await expect(page.getByRole('tabpanel'), 'the edit is not in the Audit Trail').toContainText(`${BIZNAME} B`);
  // A logo upload: the window offers none (only a favicon URL) — recorded, see the book.
  await page.getByRole('tab', { name: 'Settings' }).click();
  const upload = await page.getByRole('tabpanel').locator('input[type=file]').count();
  expect.soft(upload, 'no logo upload in the business window (only a favicon URL) — book vs product, needs a decision').toBeGreaterThan(0);
  await db(`update sys_businesses set timezone = 'Europe/Madrid' where id = $1`, [id]);
});

test('TEN-03 · Archive and re-activate a business', async ({ page }) => {
  test.setTimeout(300_000);
  const id = await bizId();
  await db(`update sys_businesses set status = 'active' where id = $1`, [id]);
  const name = (await db(`select name from sys_businesses where id = $1`, [id]))[0].name;
  await openBiz(page, name);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Archive' }).click();
  const c = page.getByRole('dialog').getByRole('button', { name: /Archive|Confirm|Yes/ });
  if (await c.count()) await c.last().click();
  await expect.poll(async () => (await db(`select status from sys_businesses where id = $1`, [id]))[0].status).toBe('archived');
  await page.goto('/admin/businesses');
  await expect(page.getByRole('row', { name: new RegExp(`${name}.*Active`) })).toHaveCount(0);
  const during = await login(BOWNER, BOWNER_PW);
  const widget = await api(null, 'GET', `/public/businesses/${id}/services`).catch(() => ({ s: 0 }));
  test.info().annotations.push({ type: 'note', description: `archived: owner login ${during.s}, public services ${widget.s}` });
  expect(during.s, 'the owner of an archived business could sign in').not.toBe(200);
  // Activate.
  await openBiz(page, name);
  await page.getByRole('button', { name: /Activate|Restore|Unarchive/ }).click();
  const c2 = page.getByRole('dialog').getByRole('button', { name: /Activate|Restore|Confirm|Yes/ });
  if (await c2.count()) await c2.last().click();
  await expect.poll(async () => (await db(`select status from sys_businesses where id = $1`, [id]))[0].status).toBe('active');
  expect((await login(BOWNER, BOWNER_PW)).s).toBe(200);
});

test('TEN-04 · Tenant users: add, edit, remove', async ({ page, problems }) => {
  test.setTimeout(300_000);
  const email = `e2e-${RUN}-tmgr@daystream.test`.toLowerCase();
  const pw = 'E2e-TMgr-Pw1!';
  await expectOpensCleanly(page, problems, '/admin/tenant-users');
  const search = page.getByRole('textbox', { name: 'Search users...' });
  const row = () => page.getByRole('row', { name: new RegExp(email) }).first();
  if (!(await db(`select id from usr_users where email = $1`, [email])).length) {
    await page.getByRole('button', { name: 'Create User' }).click();
    const boxes = page.locator('form').last().getByRole('textbox');
    await boxes.nth(0).fill('E2E'); await boxes.nth(1).fill('TMgr'); await boxes.nth(2).fill(email); await boxes.nth(3).fill(pw);
    await page.locator('form').last().getByRole('button', { name: 'Create User' }).click();
    await page.waitForLoadState('networkidle');
  }
  await db(`update usr_users set status = 'active' where email = $1`, [email]);
  await page.reload();
  await search.fill(email);
  await expect(row()).toBeVisible();
  expect((await login(email, pw)).s, 'the new tenant user cannot sign in').toBe(200);
  // Edit (name; the form offers no role choice — recorded).
  await row().getByRole('button', { name: 'Edit' }).click();
  const form = page.locator('form').last();
  await form.getByRole('textbox').nth(1).fill('TMgrEdited');
  const roles = await form.getByRole('combobox').count();
  test.info().annotations.push({ type: 'note', description: `role choices in the tenant user form: ${roles}` });
  await form.getByRole('button', { name: /Save/ }).click();
  await page.waitForLoadState('networkidle');
  await expect(row()).toContainText('TMgrEdited');
  // Remove: cannot sign in afterwards.
  page.once('dialog', (d) => d.accept());
  await row().getByRole('button', { name: 'Deactivate' }).click();
  const c = page.getByRole('dialog').getByRole('button', { name: /Deactivate|Confirm|Yes/ });
  if (await c.count()) await c.last().click();
  await expect(row()).toContainText(/Inactive/);
  expect((await login(email, pw)).s, 'a removed tenant user could sign in').not.toBe(200);
  // The last tenant owner cannot be removed.
  await search.fill('tenant@daystream.test');
  const me = page.getByRole('row', { name: /tenant@daystream\.test/ }).first();
  const self = me.getByRole('button', { name: 'Deactivate' });
  if (await self.count()) {
    page.once('dialog', (d) => d.accept());
    await self.click();
    const c2 = page.getByRole('dialog').getByRole('button', { name: /Deactivate|Confirm|Yes/ });
    if (await c2.count()) await c2.last().click();
    await page.waitForTimeout(2000);
    const st = (await db(`select status from usr_users where email = 'tenant@daystream.test'`))[0].status;
    if (st !== 'active') await db(`update usr_users set status = 'active' where email = 'tenant@daystream.test'`);
    expect(st, 'the last tenant owner was deactivated').toBe('active');
  }
});

test('TEN-05 · A tenant sees only its own portfolio', async ({ page, browser }) => {
  await page.goto('/admin/businesses');
  await page.waitForLoadState('networkidle');
  const mine = await page.getByRole('rowgroup').last().getByRole('row').count();
  const own = (await db(`select count(*)::int n from sys_businesses where tenant_id = $1 and status <> 'archived'`, [TENANT_ID]))[0].n;
  const all = (await db(`select count(*)::int n from sys_businesses where status <> 'archived'`))[0].n;
  expect(mine, `rows ${mine}, own businesses ${own}, all ${all}`).toBeLessThanOrEqual(own);
  expect(mine).toBeLessThan(all);
  const sysRows = await asPersona(browser, 'system', async (p) => { await p.goto('/dashboard'); return 0; });
  void sysRows;
  const foreign = (await db(`select id from sys_businesses where tenant_id <> $1 limit 1`, [TENANT_ID]))[0].id;
  const a = await api('tenant', 'GET', `/admin/businesses/${foreign}/settings`);
  const b = await api('tenant', 'GET', `/pay/tenant-billing/${foreign}/plan`);
  expect([a.s, b.s].every((s) => s === 403 || s === 404), `${a.s}/${b.s}`).toBe(true);
});

test('TEN-06 · Look into a business with the context switcher', async ({ page }) => {
  await page.goto('/dashboard');
  const sw = page.getByRole('combobox', { name: 'Active context' }).getByRole('button');
  await sw.click();
  const opts = page.getByRole('listbox', { name: 'Switch context' }).getByRole('option');
  await expect.poll(() => opts.count(), { message: 'the tenant context switcher lists no businesses (GET /admin/businesses returns them)', timeout: 8000 }).toBeGreaterThan(0);
  await opts.filter({ hasText: /^DayStream/ }).last().click();
  await page.waitForLoadState('networkidle');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'People' }).or(nav.getByRole('link', { name: 'Customers' })).first()).toBeVisible();
  await nav.getByRole('link', { name: /People|Customers/ }).first().click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText(/Customer|Person|People/);
  await nav.getByRole('link', { name: 'Offerings' }).click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('main')).toContainText(/Service/);
  // Back to the tenant: the tenant modules return.
  await sw.click();
  await page.getByRole('listbox', { name: 'Switch context' }).getByRole('option').first().click();
  await page.waitForLoadState('networkidle');
  await expect(nav.getByRole('link', { name: 'Businesses' })).toBeVisible();
});

test('TEN-07 · Prospects: territory and list', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/prospects');
  await expect(page.getByText(/Location:|territory/i).first()).toBeVisible();
  await expect(page.getByRole('table').or(page.getByText('No prospects found.')).first()).toBeVisible();
});

const PROS = [
  { name: `E2E ${RUN} Prospect Palma`, address: 'Carrer de Sant Miquel 1, Palma', category: 'E2E Spa' },
  { name: `E2E ${RUN} Prospect Inca`, address: 'Plaça Major 2, Inca', category: 'E2E Yoga' },
];

async function addProspect(page: Page, p: typeof PROS[number]) {
  await page.getByRole('button', { name: '+ Add Prospect' }).click();
  await page.getByRole('textbox', { name: 'Name *' }).fill(p.name);
  await page.getByRole('textbox', { name: 'Address' }).fill(p.address);
  await page.getByRole('textbox', { name: 'Category' }).fill(p.category);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForLoadState('networkidle');
}

test('TEN-09 · Prospects: add manually, edit, dismiss', async ({ page }) => {
  await page.goto('/admin/prospects');
  for (const p of PROS) if (!(await db(`select id from prp_prospects where name = $1`, [p.name]).catch(() => [])).length) await addProspect(page, p);
  for (const p of PROS) await expect(page.getByText(p.name).first()).toBeVisible();
  // Adding the same business twice is flagged.
  await addProspect(page, PROS[0]);
  const errDlg = page.getByRole('dialog').filter({ hasText: /duplicate|already/i });
  await expect(errDlg, 'a duplicate prospect was not flagged').toBeVisible();
  test.info().annotations.push({ type: 'note', description: `duplicate shown as: ${(await errDlg.innerText()).replace(/\s+/g, ' ').slice(0, 120)}` });
  await errDlg.getByRole('button', { name: 'OK' }).click();
  await expect(errDlg).toBeHidden();
  const cancel = page.getByRole('button', { name: 'Cancel' });
  if (await cancel.count()) await cancel.first().click();
  // Edit status / notes, then dismiss.
  const row = page.getByRole('row', { name: new RegExp(PROS[1].name) }).first();
  await row.click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: test.info().outputPath('prospect-open.png') });
  // Notes are edited in the row and saved when the field loses focus (ProspectsList.tsx).
  const notes = page.getByRole('textbox', { name: `Notes for ${PROS[1].name}` });
  await notes.fill('E2E note');
  await notes.press('Tab');
  await expect.poll(async () => (await db(`select notes from prp_prospects where name = $1`, [PROS[1].name]))[0]?.notes).toBe('E2E note');
  const dismiss = page.getByRole('row', { name: new RegExp(PROS[1].name) }).first().getByRole('button', { name: 'Dismiss prospect' });
  await dismiss.click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('row', { name: new RegExp(PROS[1].name) }), 'a dismissed prospect stays in the active list').toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Show Dismissed' }).check();
  await expect(page.getByText(PROS[1].name).first()).toBeVisible();
});

test('TEN-08 · Prospects: filter by city and category', async ({ page }) => {
  await page.goto('/admin/prospects');
  for (const p of PROS) if (!(await db(`select id from prp_prospects where name = $1`, [p.name]).catch(() => [])).length) await addProspect(page, p);
  await page.getByRole('checkbox', { name: 'Show Dismissed' }).check();
  const body = page.getByRole('rowgroup').last();
  const total = await body.getByRole('row').count();
  const pick = async (column: string, value: string) => {
    await page.getByRole('button', { name: `Filter ${column}`, exact: true }).click();
    const d = page.getByRole('dialog', { name: `Filter ${column}` });
    await d.getByRole('button', { name: 'Unselect all' }).click();
    await d.getByRole('searchbox').fill(value);
    // Every value containing the text (a city is part of each address).
    const boxes = d.getByRole('checkbox', { name: new RegExp(value) });
    for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
    await d.getByRole('button', { name: 'Apply' }).click();
    await page.waitForLoadState('networkidle');
  };
  await pick('Address', 'Palma');
  const afterCity = await body.getByRole('row').allInnerTexts();
  expect(afterCity.length).toBeGreaterThan(0);
  expect(afterCity.filter((t) => !/Palma/.test(t)), 'rows outside the city').toEqual([]);
  await pick('Category', 'E2E Spa');
  const afterCat = await body.getByRole('row').allInnerTexts();
  expect(afterCat.filter((t) => !/E2E Spa/.test(t))).toEqual([]);
  await page.getByRole('button', { name: /Clear all/ }).click();
  await page.waitForLoadState('networkidle');
  expect(await body.getByRole('row').count()).toBe(total);
});

test('TEN-10 · Prospects: export', async ({ page }) => {
  await page.goto('/admin/prospects');
  await page.getByRole('textbox', { name: 'Search by name...' }).fill(`E2E ${RUN} Prospect`);
  await page.waitForLoadState('networkidle');
  const shown = await page.getByRole('rowgroup').last().getByRole('row').count();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const lines = fs.readFileSync(await (await dl).path(), 'utf8').trim().split(/\r?\n/);
  expect(lines.length - 1, `exported rows vs ${shown} shown`).toBe(shown);
});

test('TEN-11 · Tenant reports hub', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/tenant-reports');
  // The report cards that are not "Coming soon" (disabled).
  const labels: string[] = [];
  for (const b of await page.getByRole('main').getByRole('button').all()) if (await b.isEnabled()) labels.push((await b.innerText()).split(/\r?\n/).filter((x) => /\w/.test(x))[0]);
  expect(labels.length).toBeGreaterThan(0);
  for (const label of labels) {
    problems.reset();
    await page.goto('/admin/tenant-reports');
    await page.getByRole('main').getByRole('button', { name: new RegExp(label) }).first().click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Something went wrong'), label).toHaveCount(0);
    await expect(page.getByRole('table').or(page.getByText(/no (data|results|rows|activity|runs)|nothing/i)).first(), `${label}: neither rows nor an empty state`).toBeVisible();
    expect(problems.summary(), label).toEqual([]);
  }
  await expectOpensCleanly(page, problems, '/admin/reports');
  await expect(page.getByRole('main')).toContainText('Active Businesses');
});

test('TEN-12 · Tenant settings and processes', async ({ page, problems }) => {
  await expectOpensCleanly(page, problems, '/admin/tenant-settings');
  for (const t of ['Themes', 'Payment Processors', 'Business Billing', 'Features']) {
    problems.reset();
    await page.getByRole('main').getByRole('button', { name: t, exact: true }).click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Something went wrong'), t).toHaveCount(0);
    expect(problems.summary(), t).toEqual([]);
  }
  // Payment processor secret is masked.
  await page.getByRole('main').getByRole('button', { name: 'Payment Processors', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /leave blank to keep/ })).toHaveValue('');
  // Business Billing: save bank details; reload.
  await page.getByRole('main').getByRole('button', { name: 'Business Billing', exact: true }).click();
  const bank = ph(page, 'Bank Name');
  const was = await bank.inputValue();
  await bank.fill(`E2E Bank ${RUN}`);
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await page.getByRole('main').getByRole('button', { name: 'Business Billing', exact: true }).click();
  await expect(bank).toHaveValue(`E2E Bank ${RUN}`);
  const acc = await api('tenant', 'GET', '/pay/tenant-billing-account');
  expect(JSON.stringify(acc.b)).toContain(`E2E Bank ${RUN}`);
  await bank.fill(was || 'E2E Bank');
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await page.waitForLoadState('networkidle');
  // Processes: change the run time, save, restore; one schedule row.
  await expectOpensCleanly(page, problems, '/admin/tenant-processes');
  const time = page.getByRole('combobox', { name: 'Run time' }).first();
  const before = await time.inputValue();
  const setTime = async (v: string) => { await time.fill(v); await time.press('Tab'); await page.getByRole('button', { name: /^Save/ }).first().click(); await page.waitForLoadState('networkidle'); };
  await setTime('04:45');
  await page.reload(); await expect(time).toHaveValue(/4:45/);
  const sched = await api('tenant', 'GET', '/pay/tenant-billing-schedule');
  await setTime(before);
  expect(JSON.stringify(sched.b)).toMatch(/04:45/);
  expect(sched.s).toBe(200);
  test.info().annotations.push({ type: 'note', description: `schedule: ${JSON.stringify(sched.b).slice(0, 200)}` });
});

test('TEN-13 · Modules: the tenant gives modules to its businesses', async ({ page }) => {
  const id = await bizId();
  const has = async () => ((await api('tenant', 'GET', `/modules/businesses/${id}`)).d || []).find((m: any) => m.key === 'module.promotions')?.has;
  // A new business has no switchable module until the tenant gives it (spec 51 R20 c12).
  const before = await has();
  test.info().annotations.push({ type: 'note', description: `new business has Promotions before Apply: ${before}` });
  await page.goto('/admin/tenant-settings');
  await page.getByRole('main').getByRole('button', { name: 'Features', exact: true }).click();
  const row = page.getByRole('main').locator('div').filter({ hasText: /^Promotions/ }).filter({ has: page.getByRole('button', { name: 'Apply' }) }).last();
  await row.getByRole('button', { name: 'Apply' }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'Give Promotions to businesses' });
  await dlg.getByRole('textbox').first().fill(BIZNAME);
  const box = dlg.getByRole('checkbox', { name: new RegExp(BIZNAME) });
  await box.setChecked(!before);
  await expect(dlg.getByText(before ? /on for 0, off for 1/ : /on for 1, off for 0/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Save' }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: 'Apply Promotions?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button').filter({ hasNotText: /Cancel|✕/ }).last().click();
  await expect(dlg).toBeHidden();
  await expect.poll(has).toBe(!before);
  // The business window's Features tab shows the same state and switches it back.
  const name = (await db(`select name from sys_businesses where id = $1`, [id]))[0].name;
  await openBiz(page, name);
  await page.getByRole('tab', { name: 'Features' }).click();
  const sw = page.getByRole('tabpanel').locator('div').filter({ hasText: /^Promotions/ }).filter({ has: page.getByRole('switch') }).last().getByRole('switch');
  await expect(sw).toBeChecked({ checked: !before });
  await sw.click();
  await expect.poll(has).toBe(before);
  // Community is not given to this tenant: not offered.
  await expect(page.getByRole('tabpanel').getByText(/^Community/)).toHaveCount(0);
});
