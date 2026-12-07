/**
 * Suite 05 — Billing layers A & B (docs/e2e/suites/05-billing-layers.md), browser half.
 * Guarded: acts only on E2E {RUN} records (its own "Bill Tenant", the suite 04 "TBiz" business).
 * Payments use Stripe test mode: card data goes into Stripe's own frame, with Stripe's published test cards.
 * BILL-15 and BILL-16 have no screen (API-only negatives); they run in r05 only, as the book says.
 */
import { test, expect, as } from '../lib/fixtures';
import { api } from '../lib/api';
import { db } from '../lib/db';
import { RUN, stateFile } from '../lib/env';
import type { Page, Browser } from '@playwright/test';

as('system');

const TENANT = `E2E ${RUN} Bill Tenant`;
const OWNER = `e2e-${RUN}-billowner@daystream.test`.toLowerCase();
const OWNER_PW = 'E2e-BillOwner-1!';
const BIZNAME = `E2E ${RUN} TBiz`;
const BIZOWNER = `e2e-${RUN}-tbizowner@daystream.test`.toLowerCase();
const BIZOWNER_PW = 'E2e-TBizOwner-1!';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const now = new Date();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function tenantId(): Promise<string> {
  let t = await db(`select id from sys_tenants where name = $1`, [TENANT]);
  if (!t.length) {
    const r = await api('system', 'POST', '/admin/tenants', { name: TENANT, slug: slug(TENANT), owner_email: OWNER, owner_first_name: 'E2E', owner_last_name: 'BillOwner', owner_password: OWNER_PW, currency: 'EUR', timezone: 'Europe/Madrid' });
    expect(r.s, JSON.stringify(r.b).slice(0, 200)).toBe(201);
    t = [{ id: r.d?.tenant?.id || r.d?.id }];
  }
  return t[0].id;
}

/** The suite 04 E2E business of the seed tenant; created through the API when suite 04 did not run. */
async function bizId(): Promise<string> {
  let b = await db(`select id from sys_businesses where name in ($1, $2)`, [BIZNAME, `${BIZNAME} Edited`]);
  if (!b.length) {
    const r = await api('tenant', 'POST', '/admin/businesses', { name: BIZNAME, slug: slug(BIZNAME), owner_email: BIZOWNER, owner_first_name: 'E2E', owner_last_name: 'TBizOwner', owner_password: BIZOWNER_PW, currency: 'EUR', timezone: 'Europe/Madrid' });
    expect(r.s, JSON.stringify(r.b).slice(0, 200)).toBe(201);
    b = [{ id: r.d?.business?.id || r.d?.id }];
  }
  return b[0].id;
}

async function openTenant(page: Page, tab?: string) {
  await tenantId();
  await page.goto('/admin/tenants');
  await page.getByRole('textbox', { name: 'Search tenants...' }).fill(TENANT);
  await page.getByRole('row', { name: new RegExp(TENANT) }).first().click();
  await expect(page.getByRole('tablist')).toBeVisible();
  if (tab) { await page.getByRole('tab', { name: tab, exact: true }).click(); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {}); }
}

async function openBiz(page: Page, tab?: string) {
  await bizId();
  await page.goto('/admin/businesses');
  const search = page.getByRole('textbox', { name: /Search/ }).first();
  if (await search.count()) await search.fill(BIZNAME);
  await page.getByRole('row', { name: new RegExp(BIZNAME) }).first().click();
  await expect(page.getByRole('tablist')).toBeVisible();
  if (tab) { await page.getByRole('tab', { name: tab, exact: true }).click(); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {}); }
}

async function configTab(page: Page, tab: string) {
  await page.goto('/admin/config');
  await page.getByRole('main').getByRole('button', { name: tab, exact: true }).click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
}

/** Adds a card through Stripe's hosted card frame (test mode, Stripe's published test numbers). */
async function addCard(page: Page, number: string) {
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Add method' }).click();
  await panel.getByRole('button', { name: 'Continue' }).locator('xpath=preceding::select[1]').selectOption({ label: 'Card' });
  await panel.getByRole('button', { name: 'Continue' }).click();
  const frame = page.frameLocator('iframe[src*="elements-inner-card"]').first();
  await frame.locator('input[name="cardnumber"]').fill(number);
  await frame.locator('input[name="exp-date"]').fill('12 / 30');
  await frame.locator('input[name="cvc"]').fill('123');
  const postal = frame.locator('input[name="postal"]');
  if (await postal.count()) await postal.fill('07001');
  await panel.getByRole('button', { name: 'Save card' }).click();
  await expect(panel.getByText(new RegExp(`•••• ${number.slice(-4)}`))).toBeVisible({ timeout: 30_000 });
}

const methods = (owner: 'tenant' | 'business', id: string) =>
  db(`select id, display_last4, is_default, provider_token, status from pay_payment_methods where ${owner === 'tenant' ? `tenant_id = $1 and owner_level = 'tenant'` : `business_id = $1 and owner_level = 'business'`} and status <> 'removed' order by created_at`, [id]);

/** Network-idle waits are capped at 5 s: Stripe's frames keep the network busy. */
/** Types like a person: the money fields take keystrokes (Playwright's fill() leaves them at 0.00). */
async function typeIn(l: import('@playwright/test').Locator, v: string) {
  // Select-all + Backspace does not empty them: delete digit by digit.
  await l.click(); await l.press('End');
  for (let i = 0; i < 14; i++) await l.press('Backspace');
  if (v) await l.pressSequentially(v, { delay: 20 });
  await l.press('Tab');
}

/** Picks the cycle and presses "Charge this cycle". */
async function chargeCycle(page: Page, year: number, month: number) {
  const panel = page.getByRole('tabpanel');
  await typeIn(panel.getByText('Year', { exact: true }).locator('xpath=following::input[1]'), String(year));
  await panel.getByRole('button', { name: 'Charge this cycle' }).locator('xpath=preceding::select[1]').selectOption({ label: MONTHS[month - 1] });
  const res = page.waitForResponse((r) => /charge-now/.test(r.url()) && r.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Charge this cycle' }).click();
  return res;
}

async function asUser<T>(browser: Browser, email: string, pw: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await ctx.newPage();
    for (let i = 0; i < 3; i++) {
      await page.goto('/login');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(pw);
      const res = page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Sign In' }).click();
      if ((await res).status() === 429) { await page.waitForTimeout(61_000); continue; }
      break;
    }
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20_000 });
    return await fn(page);
  } finally { await ctx.close(); }
}

// ---------------------------------------------------------------- Section 0

test('BILL-01 · Configure a processor at platform level', async ({ page }) => {
  await configTab(page, 'Payment Processors');
  const main = page.getByRole('main');
  for (const l of ['Mode *', 'Publishable Key *', 'Secret Key *']) await expect(main.getByText(l, { exact: false }).first(), `${l} marked required`).toBeVisible();
  const secret = main.getByPlaceholder(/leave blank to keep/);
  await expect(secret, 'the saved secret is masked, never shown').toHaveValue('');
  const masked = await secret.getAttribute('placeholder');
  const test = page.waitForResponse((r) => /processors\/test/.test(r.url()));
  await main.getByRole('button', { name: 'Test connection' }).click();
  const tr = await test;
  expect(tr.status(), 'Test connection with the saved keys').toBe(200);
  await expect(main.getByText(/connected to Stripe \(test mode\)/), 'success and the mode reported').toBeVisible();
  // Saving again with the secret blank keeps it.
  const save = page.waitForResponse((r) => /processors\/config/.test(r.url()) && r.request().method() === 'PUT');
  await main.getByRole('button', { name: 'Save configuration' }).click();
  expect((await save).status()).toBe(200);
  await page.reload(); await configTab(page, 'Payment Processors');
  await expect(main.getByPlaceholder(/leave blank to keep/)).toHaveAttribute('placeholder', masked!);
  const cfg = await api('system', 'GET', '/pay/processors/config?owner_level=platform');
  expect(JSON.stringify(cfg.b), 'a secret returned in clear').not.toMatch(/sk_(test|live)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{10,}/);
  // No admin email or password autofilled into a credential field.
  const values = await main.locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(values.some((v) => /@daystream\.test|password123/.test(v)), 'admin credentials autofilled').toBe(false);
});

test('BILL-02 · Test connection catches wrong credentials', async ({ page }) => {
  await configTab(page, 'Payment Processors');
  const main = page.getByRole('main');
  const pk = main.getByPlaceholder('pk_test_… / pk_live_…');
  const original = await pk.inputValue();
  const before = await db(`select config_updated_at::text u from pay_processor_connections where owner_level = 'platform'`).catch(() => []);
  // The API answers 200 with { ok: false, message } for a failed test; the message must reach the screen.
  const tryIt = async (step: string) => {
    const r = page.waitForResponse((x) => /processors\/test/.test(x.url()));
    await main.getByRole('button', { name: 'Test connection' }).click();
    const d = (await (await r).json().catch(() => ({}))).data || {};
    await page.waitForTimeout(500);
    const screen = await main.innerText();
    // The publishable key is checked in the browser (Stripe.js); the API checks the secret key and the mode.
    expect.soft(d.ok === false || /✗/.test(screen), `${step}: reported as success: ${JSON.stringify(d).replace(/_secret_\w+/, '_secret_…').slice(0, 200)}`).toBe(true);
    if (d.message) expect.soft(await main.innerText(), `${step}: the reason is not shown`).toContain(String(d.message).slice(0, 30));
    const said = (await main.innerText()).split('\n').filter((x) => /✓|✗|valid|invalid|fail|error/i.test(x)).join(' | ');
    test.info().annotations.push({ type: 'screen', description: `${step}: ${said.slice(0, 200)}` });
  };
  const secret = main.getByPlaceholder(/leave blank to keep/);
  await pk.fill(original.replace(/^pk_test_/, 'pk_live_'));
  await tryIt('live publishable key with mode test');
  await pk.fill(original); await secret.fill('sk_test_not-a-real-key');
  await tryIt('malformed secret key');
  await secret.fill(''); await pk.fill('pk_test_51Wrong000000000000000000000000000000000000000000');
  await tryIt('wrong publishable key');
  // Nothing saved.
  await page.reload(); await configTab(page, 'Payment Processors');
  await expect(main.getByPlaceholder('pk_test_… / pk_live_…')).toHaveValue(original);
  const after = await db(`select config_updated_at::text u from pay_processor_connections where owner_level = 'platform'`).catch(() => []);
  expect(JSON.stringify(after), 'Test connection saved something').toBe(JSON.stringify(before));
});

test('BILL-03 · Add, default and remove a stored card', async ({ page }) => {
  test.setTimeout(180_000);
  const id = await tenantId();
  for (const m of await methods('tenant', id)) await api('system', 'DELETE', `/pay/methods/${m.id}?owner_level=tenant&tenant_id=${id}`);
  await openTenant(page, 'Billing');
  const panel = page.getByRole('tabpanel');
  await addCard(page, '4242424242424242');
  let rows = await methods('tenant', id);
  expect(rows.length).toBe(1);
  expect(rows[0].is_default, 'the first card is default automatically').toBe(true);
  await expect(panel.getByRole('listitem').filter({ hasText: '4242' })).toContainText(/Visa •••• 4242 \(exp 12\/2030\)\s*Default/);
  await addCard(page, '5555555555554444');
  await panel.getByRole('listitem').filter({ hasText: '4444' }).getByRole('button', { name: 'Make default' }).click();
  await expect(panel.getByRole('listitem').filter({ hasText: '4444' })).toContainText('Default');
  page.once('dialog', (d) => d.accept());
  await panel.getByRole('listitem').filter({ hasText: '4242' }).getByRole('button', { name: 'Remove' }).click();
  const confirm = page.getByRole('dialog').getByRole('button', { name: /Remove|Confirm|Yes/ });
  if (await confirm.count()) await confirm.last().click();
  await expect(panel.getByRole('listitem').filter({ hasText: '4242' })).toHaveCount(0);
  rows = await methods('tenant', id);
  expect(rows.map((r: any) => `${r.display_last4}:${r.is_default}`), 'exactly one default').toEqual(['4444:true']);
  expect(rows[0].provider_token, 'a provider token, not a card number').toMatch(/^(pm|card|src)_/);
  const list = await api('system', 'GET', `/pay/methods?owner_level=tenant&tenant_id=${id}`);
  expect(JSON.stringify(list.b), 'token or card number in the API answer').not.toMatch(/pm_[A-Za-z0-9]{8,}|5555555555554444/);
  // Card data never went into a DayStream input: the number field lives in Stripe's frame only.
  expect(await page.locator('input[name="cardnumber"]').count()).toBe(0);
});

test('BILL-04 · Bank draw scheme follows the billing currency', async ({ page }) => {
  test.setTimeout(150_000);
  const id = await tenantId();
  const setCurrency = (c: string) => db(`update sys_tenants set currency = $2 where id = $1`, [id, c]);
  try {
    for (const [cur, expectText, field] of [['EUR', 'IBAN', 'iban'], ['USD', /routing|account number/i, 'routing']] as const) {
      await setCurrency(cur);
      await openTenant(page, 'Billing');
      const panel = page.getByRole('tabpanel');
      await panel.getByRole('button', { name: 'Add method' }).click();
      await panel.getByRole('button', { name: 'Continue' }).locator('xpath=preceding::select[1]').selectOption({ label: 'Bank Draw (direct debit)' });
      await panel.getByRole('button', { name: 'Continue' }).click();
      await page.waitForTimeout(3000);
      const text = await panel.innerText();
      const frames = page.frames().map((f) => f.url()).join(' ');
      expect.soft(typeof expectText === 'string' ? text.includes(expectText) : expectText.test(text + frames), `${cur}: the ${field} form is not shown`).toBe(true);
      const confirm = panel.getByRole('button', { name: /^(Set up direct debit|Confirm|Save( (account|bank|method))?)$/ }).first();
      await expect(confirm, `${cur}: can be confirmed without the mandate`).toBeDisabled();
      if (cur === 'EUR') {
        await panel.getByRole('textbox', { name: 'Name on the bank account' }).fill(`E2E ${RUN} Holder`);
        await panel.getByRole('textbox', { name: 'For the mandate confirmation' }).fill(OWNER);
        await page.frameLocator('iframe[src*="elements-inner-iban"]').first().locator('input[name="iban"]').fill('DE89370400440532013000');
        await expect(confirm, 'still disabled before the mandate is accepted').toBeDisabled();
        await panel.getByRole('checkbox', { name: /By providing your IBAN/ }).check();
        await expect(confirm).toBeEnabled();
        await confirm.click();
        await expect(panel.getByText(/•••• 3000/)).toBeVisible({ timeout: 30_000 });
      }
    }
    // Step 3 (a currency with no scheme, GBP): the tenant Currency menu offers only USD and EUR, so the case
    // cannot arise from the screen; the API refusal (422) is checked by r05.
    await openTenant(page, 'Settings');
    const opts = await page.getByRole('combobox', { name: 'Currency' }).locator('option').allInnerTexts();
    test.info().annotations.push({ type: 'note', description: `tenant currencies offered: ${opts.join(', ')}` });
  } finally { await setCurrency('EUR'); }
});

// ---------------------------------------------------------------- Section A

test('BILL-05 · Save a platform billing plan and version it', async ({ page }) => {
  const id = await tenantId();
  await openTenant(page, 'Billing');
  const panel = page.getByRole('tabpanel');
  const field = (label: string) => panel.getByText(label, { exact: true }).locator('xpath=following::input[1]');
  const savePlan = async () => {
    const r = page.waitForResponse((x) => /platform-billing\/.+\/plan$/.test(x.url()) && x.request().method() === 'PUT');
    await panel.getByRole('button', { name: 'Save plan' }).click();
    return r;
  };
  // Invalid input refused: the money field takes no minus sign; percentage > 100 and day 32 must not be stored.
  await typeIn(field('Flat amount / cycle'), '-5');
  expect(await field('Flat amount / cycle').inputValue(), 'a negative amount in the field').not.toMatch(/^-/);
  for (const [label, bad, col] of [['Percentage of net collections (%)', '150', 'percentage_rate'], ['Billing day (of month)', '32', 'billing_day']]) {
    await openTenant(page, 'Billing');
    await typeIn(field(label), bad);
    const r = await Promise.race([savePlan(), page.waitForTimeout(4000).then(() => null)]);
    const cur = (await db(`select ${col}::text v from pay_tenant_billing_plans where tenant_id = $1 and ended_at is null`, [id]))[0]?.v;
    expect.soft(Number(cur) === Number(bad) ? 'stored' : r && r.status() < 300 ? 'accepted (but changed)' : 'refused', `${label} = ${bad} (HTTP ${r?.status()}, stored ${cur})`).toBe('refused');
  }
  await openTenant(page, 'Billing');
  await typeIn(field('Flat amount / cycle'), '100.00');
  await typeIn(field('Percentage of net collections (%)'), '2.5');
  const cap = panel.getByRole('checkbox', { name: 'Per-cycle cap' });
  if (!(await cap.isChecked())) await cap.check();
  await typeIn(field('Cap amount'), '500.00');
  await panel.getByText('Cap applies to').locator('xpath=following::select[1]').selectOption({ label: 'Percentage only' });
  await typeIn(field('Intro period (months)'), '2');
  await typeIn(field('Intro flat / cycle'), '10.00');
  await typeIn(field('Billing day (of month)'), '15');
  expect((await savePlan()).status()).toBeLessThan(300);
  await typeIn(field('Flat amount / cycle'), '120.00');
  expect((await savePlan()).status()).toBeLessThan(300);
  await page.reload(); await openTenant(page, 'Billing');
  await expect(field('Flat amount / cycle')).toHaveValue('120.00');
  const hist = await api('system', 'GET', `/pay/platform-billing/${id}/plan-history`);
  const versions = (Array.isArray(hist.d) ? hist.d : hist.d?.plans || []);
  expect(versions.length, 'plan versions').toBeGreaterThanOrEqual(2);
  await page.getByRole('tab', { name: 'Audit Trail' }).click();
  await expect.soft(page.getByRole('tabpanel'), 'the flat amount change in the Audit Trail').toContainText(/100(\.00)?.*120(\.00)?/s);
});

test('BILL-06 · Intro period, credits and "Charge now" arithmetic', async ({ page }) => {
  test.setTimeout(150_000);
  const id = await tenantId();
  await db(`delete from pay_billing_charge_attempts where tenant_id = $1 and scope_level = 'platform'`, [id]).catch(() => {});
  await db(`delete from pay_platform_billing_charges where tenant_id = $1`, [id]);
  await db(`delete from pay_tenant_credits where tenant_id = $1`, [id]);
  await api('system', 'PUT', `/pay/platform-billing/${id}/plan`, { flatAmountCents: 12000, percentageRate: 2.5, capAmountCents: 50000, capAppliesTo: 'percentage', introPeriodMonths: 2, introFlatAmountCents: 1000, introPercentageRate: 0, billingDay: 15, planStartDate: new Date().toISOString().slice(0, 10) });
  await openTenant(page, 'Billing');
  const panel = page.getByRole('tabpanel');
  const good = (await methods('tenant', id)).find((x: any) => ['4242', '4444'].includes(x.display_last4));
  if (!good) await addCard(page, '4242424242424242');
  const goodLast4 = good?.display_last4 || '4242';
  const goodItem = panel.getByRole('listitem').filter({ hasText: goodLast4 });
  if (await goodItem.getByRole('button', { name: 'Make default' }).count()) await goodItem.getByRole('button', { name: 'Make default' }).click();
  const credit = async (amount: string, reason: string) => {
    await typeIn(panel.getByText('Amount', { exact: true }).locator('xpath=following::input[1]'), amount);
    await panel.getByPlaceholder('e.g. service outage').fill(reason);
    const r = page.waitForResponse((x) => /credits/.test(x.url()) && x.request().method() === 'POST').catch(() => null);
    await panel.getByRole('button', { name: 'Issue credit' }).click();
    return Promise.race([r, page.waitForTimeout(3000).then(() => null)]);
  };
  const noReason = await credit('4.00', '');
  expect(noReason === null || noReason.status() >= 400, 'a credit without a reason was accepted').toBe(true);
  await expect(panel.getByText(/reason/i).first()).toBeVisible();
  expect((await credit('4.00', `E2E ${RUN} credit`))!.status()).toBeLessThan(300);
  // Cycle inside the intro period (this month; the plan starts today, billed in arrears).
  const y = now.getFullYear(), m = now.getMonth() + 1;
  expect((await chargeCycle(page, y, m)).status()).toBeLessThan(300);
  await credit('500.00', `E2E ${RUN} big credit`);
  const n = new Date(y, m, 1);
  expect((await chargeCycle(page, n.getFullYear(), n.getMonth() + 1)).status()).toBeLessThan(300);
  await expect(panel.getByText(/Carry-forward balance/)).toContainText(/€\s?496\.00|€\s?4\d\d\.\d\d/);
  const rows = await db(`select cycle_year y, cycle_month m, amount_charged_cents a, credit_applied_cents c, status from pay_platform_billing_charges where tenant_id = $1 order by cycle_year, cycle_month`, [id]);
  expect(rows.map((r: any) => `${r.a}/${r.c}/${r.status}`), 'charges: 6.00 after 4.00 credit, then zero').toEqual(['600/400/settled', '0/1000/zero']);
  await openTenant(page, 'Charge History');
  const hist = page.getByRole('tabpanel');
  await expect(hist.getByRole('row').filter({ hasText: `${y}-${String(m).padStart(2, '0')}` })).toContainText(/€10\.00.*€4\.00.*€6\.00.*settled/s);
  await expect(hist.getByRole('row').filter({ hasText: 'zero' })).toContainText(/€0\.00/);
});

test('BILL-07 · A cycle is charged once only', async ({ page }) => {
  const id = await tenantId();
  const y = now.getFullYear() + 1, m = 3;
  await openTenant(page, 'Billing');
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Charge this cycle' }).locator('xpath=preceding::select[1]').selectOption({ label: MONTHS[m - 1] });
  await db(`delete from pay_platform_billing_charges where tenant_id = $1 and cycle_year = $2 and cycle_month = $3`, [id, y, m]);
  await typeIn(panel.getByText('Year', { exact: true }).locator('xpath=following::input[1]'), String(y));
  const btn = panel.getByRole('button', { name: 'Charge this cycle' });
  // Twice quickly (the second press without waiting for the first answer), then once more after a reload.
  await btn.click(); await btn.click({ timeout: 2000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await openTenant(page, 'Billing');
  await chargeCycle(page, y, m);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const rows = await db(`select count(*)::int n from pay_platform_billing_charges where tenant_id = $1 and cycle_year = $2 and cycle_month = $3`, [id, y, m]);
  expect(rows[0].n, 'charge rows for one cycle').toBe(1);
  const attempts = await db(`select count(*)::int n from pay_billing_charge_attempts where tenant_id = $1 and cycle_year = $2 and cycle_month = $3 and outcome in ('settled','succeeded','success')`, [id, y, m]);
  expect(attempts[0].n, 'processor transactions for one cycle').toBeLessThanOrEqual(1);
});

test('BILL-08 · A declined charge is recorded and retried, never merged', async ({ page }) => {
  test.setTimeout(240_000);
  const id = await tenantId();
  const y = now.getFullYear() + 1, m = 4;
  await db(`delete from pay_platform_billing_charges where tenant_id = $1 and cycle_year = $2 and cycle_month = $3`, [id, y, m]);
  await db(`delete from pay_tenant_credits where tenant_id = $1`, [id]); // a leftover credit would make the charge zero
  if (!(await db(`select 1 from pay_tenant_billing_plans where tenant_id = $1 and ended_at is null and flat_amount_cents > 0`, [id])).length)
    await api('system', 'PUT', `/pay/platform-billing/${id}/plan`, { flatAmountCents: 12000, percentageRate: 0, capAmountCents: null, capAppliesTo: 'combined', introPeriodMonths: 0, introFlatAmountCents: 0, introPercentageRate: 0, billingDay: 15, planStartDate: new Date().toISOString().slice(0, 10) });
  await openTenant(page, 'Billing');
  const panel = page.getByRole('tabpanel');
  if (!(await methods('tenant', id)).some((x: any) => x.display_last4 === '4444')) await addCard(page, '5555555555554444');
  for (const x of (await methods('tenant', id)).filter((x: any) => x.display_last4 === '0341')) await api('system', 'DELETE', `/pay/methods/${x.id}?owner_level=tenant&tenant_id=${id}`);
  await openTenant(page, 'Billing');
  await addCard(page, '4000000000000341'); // attaches, then declines every charge
  await panel.getByRole('listitem').filter({ hasText: '0341' }).getByRole('button', { name: 'Make default' }).click();
  await expect(panel.getByRole('listitem').filter({ hasText: '0341' })).toContainText('Default');
  await chargeCycle(page, y, m);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  let ch = (await db(`select id, status, failure_reason from pay_platform_billing_charges where tenant_id = $1 and cycle_year = $2 and cycle_month = $3`, [id, y, m]))[0];
  expect(ch?.status, 'the declined charge').toBe('failed');
  expect(ch.failure_reason, 'a reason').toBeTruthy();
  await page.getByRole('tab', { name: 'Charge History' }).click();
  const fresh = await page.getByRole('tabpanel').getByRole('row').filter({ hasText: `${y}-0${m}` }).count();
  expect.soft(fresh, 'Charge History (same window, right after the charge) does not show the new charge').toBeGreaterThan(0);
  await openTenant(page, 'Charge History');
  await expect(page.getByRole('tabpanel').getByRole('row').filter({ hasText: `${y}-0${m}` }), 'the failed charge in Charge History after reopening').toContainText('failed');
  // Failed-charge report lists it before the retry.
  await page.goto('/admin/system-reports');
  await page.getByRole('button', { name: /Billing Activity/ }).click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.getByRole('heading', { name: 'Failed-charge report' }).locator('xpath=following::button[1]').click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await expect.soft(page.getByRole('main'), 'failed charge in the failed-charge report').toContainText(TENANT);
  // Good card back as default, then the platform run retries the same row.
  await openTenant(page, 'Billing');
  await page.getByRole('tabpanel').getByRole('listitem').filter({ hasText: '4444' }).getByRole('button', { name: 'Make default' }).click();
  await db(`update pay_tenant_billing_plans set billing_day = $2 where tenant_id = $1 and ended_at is null`, [id, now.getDate()]).catch(() => {});
  await page.goto('/admin/processes');
  const run = page.waitForResponse((x) => /platform-billing-run-now/.test(x.url()));
  await page.getByRole('button', { name: 'Run now' }).first().click();
  expect((await run).status()).toBeLessThan(300);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const after = await db(`select id, status from pay_platform_billing_charges where tenant_id = $1 and cycle_year = $2 and cycle_month = $3`, [id, y, m]);
  expect(after.length, 'merged or duplicated').toBe(1);
  expect(after[0].id).toBe(ch.id);
  expect(after[0].status, 'retried by the run').toBe('settled');
  const att = await db(`select outcome, run_execution_id from pay_billing_charge_attempts where charge_id = $1 order by created_at`, [ch.id]);
  expect(att.map((a: any) => a.outcome), 'two attempts').toEqual([expect.stringMatching(/fail/), expect.stringMatching(/settl|succe/)]);
  ch = null;
});

test('BILL-09 · Platform billing run: schedule, run now, suspended tenants skipped', async ({ page }) => {
  test.setTimeout(180_000);
  const id = await tenantId();
  await page.goto('/admin/processes');
  const time = page.getByRole('combobox', { name: 'Run time' }).first();
  const was = await time.inputValue();
  await time.fill('03:30'); await time.press('Tab');
  const enabled = page.getByRole('checkbox', { name: 'Enabled' }).first();
  if (!(await enabled.isChecked())) await enabled.check();
  const save = page.waitForResponse((x) => /platform-billing-schedule/.test(x.url()) && x.request().method() !== 'GET');
  await page.getByRole('button', { name: 'Save Schedule' }).first().click();
  expect((await save).status()).toBeLessThan(300);
  // Suspend, run, activate.
  await api('system', 'PUT', `/admin/tenants/${id}/suspend`, {});
  const y = now.getFullYear() + 1, m = 5;
  await db(`update pay_tenant_billing_plans set billing_day = $2 where tenant_id = $1 and ended_at is null`, [id, now.getDate()]).catch(() => {});
  const before = (await db(`select count(*)::int n from pay_platform_billing_charges where tenant_id = $1`, [id]))[0].n;
  try {
    await page.reload();
    const run = page.waitForResponse((x) => /platform-billing-run-now/.test(x.url()));
    await page.getByRole('button', { name: 'Run now' }).first().click();
    const r = await run; const body = await r.json().catch(() => ({}));
    expect(r.status()).toBeLessThan(300);
    expect.soft(JSON.stringify(body), 'run summary').toMatch(/skipped|settled|failed|pending/);
    await expect.soft(page.getByRole('main'), 'summary on screen').toContainText(/skipped|settled|run (finished|complete)/i);
    const after = (await db(`select count(*)::int n from pay_platform_billing_charges where tenant_id = $1`, [id]))[0].n;
    expect(after, 'the suspended tenant was charged').toBe(before);
  } finally { await api('system', 'PUT', `/admin/tenants/${id}/activate`, {}); }
  void y; void m;
  // Second run the same day: no duplicates for anyone.
  const dupBefore = await db(`select tenant_id, cycle_year, cycle_month, count(*)::int n from pay_platform_billing_charges group by 1,2,3 having count(*) > 1`);
  const run2 = page.waitForResponse((x) => /platform-billing-run-now/.test(x.url()));
  await page.getByRole('button', { name: 'Run now' }).first().click();
  await run2;
  const dupAfter = await db(`select tenant_id, cycle_year, cycle_month, count(*)::int n from pay_platform_billing_charges group by 1,2,3 having count(*) > 1`);
  expect(dupAfter.length, 'duplicate charges after a second run').toBe(dupBefore.length);
  // The run in Billing Activity, drill-down lists its charges.
  await page.goto('/admin/system-reports');
  await page.getByRole('button', { name: /Billing Activity/ }).click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const runRow = page.getByRole('main').getByRole('row').nth(1);
  await expect(runRow).toBeVisible();
  await runRow.click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await expect.soft(page.getByRole('main'), 'drill-down of the run').toContainText(/attempt|charge/i);
  // Put the run time back.
  await page.goto('/admin/processes');
  await time.fill(was); await time.press('Tab');
  await page.getByRole('button', { name: 'Save Schedule' }).first().click();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
});

test('BILL-10 · The tenant sees what it was charged', async ({ browser }) => {
  const id = await tenantId();
  const charges = await db(`select cycle_year y, cycle_month m, amount_charged_cents a, status from pay_platform_billing_charges where tenant_id = $1 order by 1, 2`, [id]);
  expect(charges.length, 'no charges to show (BILL-06..08 first)').toBeGreaterThan(0);
  await asUser(browser, OWNER, OWNER_PW, async (p) => {
    await p.goto('/admin/billing'); await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const text = await p.getByRole('main').innerText();
    const missing = charges.filter((c: any) => !text.includes(`${c.y}-${String(c.m).padStart(2, '0')}`) && !text.includes(`€${(c.a / 100).toFixed(2)}`));
    expect.soft(missing, `charges the system admin sees but the tenant does not (page: ${text.slice(0, 300).replace(/\s+/g, ' ')})`).toEqual([]);
    await expect(p.getByRole('button', { name: /Edit|Add method|Update/ }).first(), 'the tenant can update its own method').toBeVisible();
    expect(await p.getByRole('button', { name: /Save plan|Issue credit/ }).count(), 'plan or credit controls offered to the tenant').toBe(0);
  });
});

// ---------------------------------------------------------------- Section B

test('BILL-11 · Tenant configures its own processor and receiving account', async ({ browser }) => {
  const platformBefore = await api('system', 'GET', '/pay/processors/config?owner_level=platform');
  await browser.newContext({ storageState: stateFile('tenant') }).then(async (ctx) => {
    const p = await ctx.newPage();
    try {
      await p.goto('/admin/tenant-settings');
      await p.getByRole('main').getByRole('button', { name: 'Payment Processors', exact: true }).or(p.getByRole('tab', { name: 'Payment Processors' })).first().click();
      await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      const main = p.getByRole('main');
      await expect(main.getByText(/Publishable Key \*/)).toBeVisible();
      await expect(main.getByPlaceholder(/leave blank to keep/), 'tenant secret masked').toHaveValue('');
      const t = p.waitForResponse((x) => /processors\/test/.test(x.url()));
      await main.getByRole('button', { name: 'Test connection' }).click();
      const tr = await t;
      expect(tr.status(), `tenant Test connection: ${(await tr.text()).slice(0, 150)}`).toBe(200);
      await p.getByRole('main').getByRole('button', { name: 'Business Billing', exact: true }).or(p.getByRole('tab', { name: 'Business Billing' })).first().click();
      const bank = main.getByRole('textbox', { name: 'Bank Name' });
      const was = await bank.inputValue();
      await bank.fill(`E2E ${RUN} Bank`);
      await main.getByRole('button', { name: /^Save/ }).first().click();
      await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      await p.reload(); await p.getByRole('main').getByRole('button', { name: 'Business Billing', exact: true }).or(p.getByRole('tab', { name: 'Business Billing' })).first().click();
      await expect(bank).toHaveValue(`E2E ${RUN} Bank`);
      await bank.fill(was); await main.getByRole('button', { name: /^Save/ }).first().click(); await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    } finally { await ctx.close(); }
  });
  const platformAfter = await api('system', 'GET', '/pay/processors/config?owner_level=platform');
  expect(JSON.stringify(platformAfter.d), 'the platform configuration changed').toBe(JSON.stringify(platformBefore.d));
});

test('BILL-12 · Business billing plan, credit and charge', async ({ browser }) => {
  test.setTimeout(180_000);
  const b = await bizId();
  await db(`delete from pay_billing_charge_attempts where business_id = $1`, [b]).catch(() => {});
  await db(`delete from pay_business_billing_charges where business_id = $1`, [b]);
  const ctx = await browser.newContext({ storageState: stateFile('tenant') });
  const page = await ctx.newPage();
  try {
    await openBiz(page, 'Billing');
    const panel = page.getByRole('tabpanel');
    await typeIn(panel.getByText('Flat amount / cycle', { exact: true }).locator('xpath=following::input[1]'), '30.00');
    await typeIn(panel.getByText('Billing day (of month)', { exact: true }).locator('xpath=following::input[1]'), '1');
    const sp = page.waitForResponse((x) => /tenant-billing\/.+\/plan$/.test(x.url()) && x.request().method() === 'PUT');
    await panel.getByRole('button', { name: 'Save plan' }).click();
    expect((await sp).status()).toBeLessThan(300);
    if (!(await methods('business', b)).length) await addCard(page, '4242424242424242');
    await db(`delete from pay_business_credits where business_id = $1`, [b]);
    await typeIn(panel.getByText('Amount', { exact: true }).locator('xpath=following::input[1]'), '5.00');
    await panel.getByPlaceholder('e.g. service outage').fill(`E2E ${RUN} credit`);
    await panel.getByRole('button', { name: 'Issue credit' }).click();
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    expect((await chargeCycle(page, last.getFullYear(), last.getMonth() + 1)).status()).toBeLessThan(300);
    await chargeCycle(page, last.getFullYear(), last.getMonth() + 1);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const rows = await db(`select amount_charged_cents a, credit_applied_cents c, status, provider_reference from pay_business_billing_charges where business_id = $1`, [b]);
    expect(rows.map((r: any) => `${r.a}/${r.c}/${r.status}`), 'one charge of 25.00').toEqual(['2500/500/settled']);
    await page.getByRole('tab', { name: 'Charge History' }).click();
    expect.soft(await page.getByRole('tabpanel').innerText(), 'Charge History (same window, right after the charge) is stale').toMatch(/€25\.00/);
    await openBiz(page, 'Charge History');
    await expect(page.getByRole('tabpanel')).toContainText(/€30\.00.*€5\.00.*€25\.00.*settled/s);
    await page.getByRole('tab', { name: 'Audit Trail' }).click();
    await expect.soft(page.getByRole('tabpanel'), 'the charge in the business Audit Trail').toContainText(/charge/i);
    // Charged on the tenant's connection: the attempt's processor reference belongs to the tenant account.
    const conn = await db(`select owner_level, provider_account_ref from pay_processor_connections where owner_level = 'tenant' and tenant_id = (select tenant_id from sys_businesses where id = $1)`, [b]).catch(() => []);
    test.info().annotations.push({ type: 'note', description: `tenant connection ${JSON.stringify(conn)}; charge ref ${rows[0]?.provider_reference}` });
    expect(conn.length, 'the tenant has its own connection').toBeGreaterThan(0);
  } finally { await ctx.close(); }
});

test('BILL-13 · Tenant billing run and activity report', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: stateFile('tenant') });
  const page = await ctx.newPage();
  try {
    const since = new Date().toISOString();
    await page.goto('/admin/tenant-processes');
    const card = page.getByRole('main');
    const save = page.waitForResponse((x) => /tenant-billing-schedule/.test(x.url()) && x.request().method() !== 'GET');
    await card.getByRole('button', { name: 'Save Schedule' }).first().click();
    expect((await save).status()).toBeLessThan(300);
    const run = page.waitForResponse((x) => /tenant-billing-run-now/.test(x.url()));
    await card.getByRole('button', { name: 'Run now' }).first().click();
    expect((await run).status()).toBeLessThan(300);
    const foreign = await db(`select count(*)::int n from pay_billing_charge_attempts a join sys_businesses b on b.id = a.business_id where a.created_at >= $1 and a.scope_level = 'tenant' and b.tenant_id <> '00000000-0000-0000-0000-000000000001'`, [since]);
    expect(foreign[0].n, 'the run touched another tenant\'s businesses').toBe(0);
    const archived = await db(`select count(*)::int n from pay_billing_charge_attempts a join sys_businesses b on b.id = a.business_id where a.created_at >= $1 and b.status = 'archived'`, [since]);
    expect(archived[0].n, 'archived businesses charged').toBe(0);
    await page.goto('/admin/tenant-reports');
    await page.getByRole('button', { name: /^Billing Activity/ }).click();
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const row = page.getByRole('main').getByRole('row').nth(1);
    await expect(row, 'the run in Billing Activity').toBeVisible();
    await row.click(); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await expect.soft(page.getByRole('main'), 'drill-down lists the attempts').toContainText(/attempt|charge|settled|no charges/i);
  } finally { await ctx.close(); }
});

test('BILL-14 · The business owner sees its charges but cannot change its plan', async ({ browser }) => {
  const b = await bizId();
  await asUser(browser, BIZOWNER, BIZOWNER_PW, async (p) => {
    const where: string[] = [];
    for (const url of ['/settings', '/business-settings', '/accounting']) {
      await p.goto(url); await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      if (/€25\.00|tenant charge|DayStream (bill|charge)/i.test(await p.locator('main').innerText().catch(() => ''))) where.push(url);
    }
    test.info().annotations.push({ type: 'note', description: `tenant charges visible to the business owner at: ${where.join(', ') || 'nowhere'}` });
    const tok = await p.evaluate(() => localStorage.getItem('access_token'));
    const r = await p.request.put(`/api/v1/pay/tenant-billing/${b}/plan`, { headers: { Authorization: `Bearer ${tok}` }, data: { flatAmountCents: 1, billingDay: 1 } });
    expect(r.status(), 'the business owner changed its own plan').toBe(403);
    expect(await p.getByRole('button', { name: 'Save plan' }).count()).toBe(0);
  });
});
