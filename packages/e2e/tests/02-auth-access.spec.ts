/**
 * Suite 02 — Authentication, access control & isolation (docs/e2e/suites/02-auth-access.md), browser half.
 * API-only cases (AUTH-04, 05, 11, 14, 15, 16, 17, 21) have no screen: they run in the API runners r02/r02b/r02c.
 */
import crypto from 'node:crypto';
import { test, expect, as, uiLogin, userOf, expectOpensCleanly } from '../lib/fixtures';
import { api, BIZ } from '../lib/api';
import { db } from '../lib/db';
import { RUN, TENANT_ID, stateFile, type Persona } from '../lib/env';
import type { Page } from '@playwright/test';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
async function sidebar(page: Page) {
  await page.goto('/dashboard');
  await page.waitForLoadState('networkidle');
  const links = (await nav(page).getByRole('link').allInnerTexts()).map((s) => s.replace(/\s+Off$/, '').replace(/\s+/g, ' ').trim());
  return links.filter((l) => !/^DayStream/.test(l) && l !== 'Dashboard');
}
async function tiles(page: Page) {
  const t = await page.getByRole('region', { name: 'Modules' }).getByRole('button').allInnerTexts();
  return t.map((s) => s.split('\n').map((x) => x.trim()).filter(Boolean)).map((p) => (p.length > 1 ? p[1] : p[0]).replace(/ \(Disabled\)$/, '')).filter((x) => x !== 'Reset tile order');
}
const sorted = (a: string[]) => [...a].sort();

test.describe('AUTH-01 · Login with valid credentials', () => {
  test('AUTH-01 · owner logs in at /login and the session survives a reload', async ({ page }) => {
    await uiLogin(page, 'owner');
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('banner')).toContainText('DayStream');
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
    const u = userOf('owner');
    await expect(page.getByRole('banner').getByText(`${u.first_name} ${u.last_name}`)).toBeVisible();
    // Cross-check: the session's own token reads this user's context.
    const token = await page.evaluate(() => localStorage.getItem('access_token'));
    const r = await fetch(`${new URL(page.url()).origin.replace(/:\d+$/, ':' + (process.env.SERVER_PORT || '3001'))}/api/v1/admin/my-context?business_id=${BIZ}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    expect(r?.status).toBe(200);
    expect(JSON.stringify(await r!.json())).toContain(BIZ);
  });
});

test.describe('AUTH-02 · Login refused with bad credentials', () => {
  test('AUTH-02 · wrong password and unknown email get the same message', async ({ page }) => {
    const attempt = async (email: string) => {
      await page.goto('/login');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill('Wrong-Passw0rd!');
      let res = page.waitForResponse((r) => r.url().includes('/auth/login'));
      await page.getByRole('button', { name: 'Sign In' }).click();
      let st = (await res).status();
      if (st === 429) { await page.waitForTimeout(61_000); res = page.waitForResponse((r) => r.url().includes('/auth/login')); await page.getByRole('button', { name: 'Sign In' }).click(); st = (await res).status(); }
      expect(st).toBe(401);
      await expect(page).toHaveURL(/\/login/);
      const msg = (await page.locator('form p').first().innerText()).trim();
      expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBeNull();
      return { msg, pw: await page.locator('#password').inputValue() };
    };
    const a = await attempt('owner@transcend.test');
    const b = await attempt(`e2e-${RUN}-nobody@daystream.test`);
    expect(a.msg).toBe(b.msg);
    expect(a.msg).not.toMatch(/password is wrong|no account|not found|unknown/i);
    expect(a.pw, 'password field not cleared').toBe('');
  });
});

test.describe('AUTH-03 · Password reset with a token', () => {
  test.describe.configure({ timeout: 300_000 });
  test('AUTH-03 · reset through /forgot-password and /reset-password', async ({ page }) => {
    const email = `e2e-${RUN}-reset@daystream.test`.toLowerCase();
    const created = await api('owner', 'POST', `/staff?business_id=${BIZ}`, { first_name: 'E2E', last_name: `Reset ${RUN}`, email, password: 'OldPassw0rd!23', business_id: BIZ });
    expect(created.s, JSON.stringify(created.b).slice(0, 200)).toBe(201);
    // The case makes 7 auth requests (2 forgot, 3 reset, 2 logins): start in a fresh rate-limit minute.
    await page.waitForTimeout(61_000);

    // 1. Request a reset on the screen; an unknown email shows the same confirmation.
    const confirmation = async (addr: string) => {
      await page.goto('/forgot-password');
      await page.getByRole('textbox').first().fill(addr);
      let res = page.waitForResponse((r) => r.url().includes('/auth/forgot-password'));
      await page.getByRole('button', { name: 'Send reset link' }).click();
      if ((await res).status() === 429) { // the screen shows the confirmation even when rate limited: wait and resend
        await page.waitForTimeout(61_000);
        await page.goto('/forgot-password');
        await page.getByRole('textbox').first().fill(addr);
        res = page.waitForResponse((r) => r.url().includes('/auth/forgot-password'));
        await page.getByRole('button', { name: 'Send reset link' }).click();
      }
      expect((await res).status()).toBe(200);
      await expect(page.getByText(/a password reset link has been sent/)).toBeVisible();
      return (await page.getByText(/a password reset link has been sent/).innerText()).replace(addr, '<email>');
    };
    expect(await confirmation(email)).toBe(await confirmation(`e2e-${RUN}-unknown@daystream.test`));
    const issued = await db(`select count(*)::int n from usr_password_reset_tokens t join usr_users u on u.id=t.user_id where u.email=$1 and used_at is null and expires_at > now()`, [email]);
    expect(issued[0].n, 'no reset token issued').toBeGreaterThan(0);

    // 2. The emailed token is not readable locally: replace it with a known one (as the API runner does).
    const raw = crypto.randomBytes(32).toString('hex');
    await db(`update usr_password_reset_tokens set used_at = now() where user_id = (select id from usr_users where email=$1) and used_at is null`, [email]);
    await db(`insert into usr_password_reset_tokens (user_id, token_hash, expires_at) select id, $2, now() + interval '15 minutes' from usr_users where email=$1`, [email, crypto.createHash('sha256').update(raw).digest('hex')]);

    // A tampered token is refused on the screen.
    const setPw = async (token: string, pw: string) => {
      await page.goto(`/reset-password?token=${token}`);
      await page.locator('#pw').fill(pw);
      await page.locator('#pw2').fill(pw);
      await page.getByRole('button', { name: 'Reset password' }).click();
    };
    await setPw(raw.slice(0, -2) + 'zz', 'NewPassw0rd!45');
    await expect(page.getByText(/Could not reset|invalid|expired/i).first()).toBeVisible();
    // 3. The real token sets the new password.
    await setPw(raw, 'NewPassw0rd!45');
    await expect(page.getByText(/Your password has been reset/)).toBeVisible();
    // The token works once only.
    await setPw(raw, 'Another0ne!67');
    await expect(page.getByText(/Could not reset|invalid|expired|used/i).first()).toBeVisible();

    // 4. Old password fails, new one works (through /login).
    const tryLogin = async (pw: string) => {
      await page.goto('/login');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(pw);
      let res = page.waitForResponse((r) => r.url().includes('/auth/login'));
      await page.getByRole('button', { name: 'Sign In' }).click();
      let st = (await res).status();
      if (st === 429) { await page.waitForTimeout(61_000); res = page.waitForResponse((r) => r.url().includes('/auth/login')); await page.getByRole('button', { name: 'Sign In' }).click(); st = (await res).status(); }
      return st;
    };
    expect(await tryLogin('OldPassw0rd!23')).toBe(401);
    expect(await tryLogin('NewPassw0rd!45')).toBe(200);
    await expect(page).toHaveURL(/\/dashboard/);
  });
});

// AUTH-06 / 07 / 08 / 09: sidebar per persona and role; dashboard tiles show the same modules.
const EXPECTED: Partial<Record<Persona, string[]>> = {
  system: ['Tenants', 'Coverage Map', 'Prospect Categories', 'Reports', 'Users', 'Configuration', 'Processes', 'Audit Log', 'Query Editor'],
  tenant: ['Businesses', 'Prospects', 'Users', 'Billing', 'Reports', 'Processes', 'Settings'],
  owner: ['Inbox', 'People', 'Bookings/Orders', 'Schedule', 'Offerings', 'Accounting', 'Reports', 'Marketing', 'Business Setup', 'Website', 'Settings', 'Time Clock', 'Timesheets', 'My Hours'],
  manager: ['Inbox', 'People', 'Bookings/Orders', 'Schedule', 'Offerings', 'Reports', 'Business Setup', 'Time Clock', 'Timesheets', 'My Hours'],
  reception: ['Inbox', 'People', 'Bookings/Orders', 'Time Clock', 'My Hours'],
  therapist: ['People', 'Bookings/Orders', 'Time Clock', 'My Hours'], // no Inbox for therapists (THE-18 as approved)
  customer: ['Bookings/Orders', 'Messages'],
};
const CASE: Record<string, string> = { system: 'AUTH-06', tenant: 'AUTH-07', owner: 'AUTH-08', manager: 'AUTH-08', reception: 'AUTH-08', therapist: 'AUTH-08', customer: 'AUTH-09' };
for (const p of Object.keys(EXPECTED) as Persona[]) {
  test.describe(`${CASE[p]} · ${p}`, () => {
    as(p);
    test(`${CASE[p]} · ${p}: sidebar shows exactly the expected modules`, async ({ page }) => {
      expect(sorted(await sidebar(page))).toEqual(sorted(EXPECTED[p]!));
    });
    test(`${CASE[p]} · ${p}: dashboard tiles show the same modules as the sidebar`, async ({ page }) => {
      const side = await sidebar(page);
      expect(sorted(await tiles(page))).toEqual(sorted(side.filter((s) => s !== 'Dashboard')));
    });
  });
}

test.describe('AUTH-10 · Direct URLs are refused', () => {
  const cases: [Persona, string[]][] = [
    ['reception', ['/accounting', '/payroll', '/settings', '/marketing', '/staff', '/admin/tenants', '/query-editor']],
    ['customer', ['/customers', '/staff', '/reports', '/admin/businesses']],
  ];
  for (const [p, routes] of cases) {
    test.describe(p, () => {
      as(p);
      for (const r of routes) {
        test(`AUTH-10 · ${p} typing ${r} sees no data`, async ({ page }) => {
          const ok2xx: string[] = [];
          page.on('response', (res) => { if (res.url().includes('/api/v1/') && res.status() < 300 && res.request().method() === 'GET' && !/\/(auth|profile|notifications|business-settings|modules|settings\/(display|language)|admin\/my-context|i18n)/.test(res.url())) ok2xx.push(res.url()); });
          await page.goto(r);
          await page.waitForLoadState('networkidle');
          const redirected = new URL(page.url()).pathname !== r;
          const denied = await page.getByText(/access denied|not authori[sz]ed|no permission|don.t have (access|permission)|only for/i).count();
          expect(redirected || denied > 0, `${r}: page rendered for ${p}`).toBeTruthy();
          if (!redirected) expect(ok2xx, `${r}: data loaded`).toEqual([]);
        });
      }
    });
  }
});

test.describe('AUTH-12 · Context switcher: system looks into a tenant and a business', () => {
  as('system');
  test('AUTH-12 · platform → tenant → business, survives navigation and reload, and back', async ({ page }) => {
    await page.goto('/dashboard');
    const sw = page.getByRole('combobox', { name: 'Active context' }).getByRole('button');
    await sw.click();
    await page.getByRole('option', { name: /Spain DMA SRL/ }).click();
    await expect(nav(page).getByRole('link', { name: 'Businesses' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Tenants' })).toHaveCount(0);
    await expect(sw).toBeEnabled();
    await sw.click();
    await page.getByRole('option', { name: 'Transcend Health' }).click();
    await expect(nav(page).getByRole('link', { name: 'People' })).toBeVisible();
    await expect(sw).toContainText('Transcend Health');
    // The context survives three pages and a reload; lists carry that business id.
    const ids = new Set<string>();
    page.on('request', (r) => { const m = r.url().match(/business_id=([0-9a-f-]{36})/); if (m) ids.add(m[1]); });
    for (const link of ['People', 'Offerings', 'Bookings/Orders']) {
      await nav(page).getByRole('link', { name: link }).click();
      await page.waitForLoadState('networkidle');
      await expect(sw).toContainText('Transcend Health');
    }
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(sw).toContainText('Transcend Health');
    const th = await db(`select id from sys_businesses where name = 'Transcend Health' limit 1`);
    expect([...ids], 'business ids used by the pages').toEqual([th[0].id]);
    // Back to platform.
    await sw.click();
    await page.getByRole('option', { name: /DayStream Platform/ }).click();
    await expect(nav(page).getByRole('link', { name: 'Tenants' })).toBeVisible();
  });
});

test.describe('AUTH-13 · Context switching never raises privileges (screen)', () => {
  test.describe('tenant', () => {
    as('tenant');
    test('AUTH-13 · tenant switcher lists only this tenant and its businesses', async ({ page }) => {
      await page.goto('/dashboard');
      const sw = page.getByRole('combobox', { name: 'Active context' }).getByRole('button');
      await sw.click();
      const options = (await page.getByRole('listbox', { name: 'Switch context' }).getByRole('option').allInnerTexts()).map((s) => s.replace('✓', '').trim());
      const mine = await db(`select name from sys_businesses where tenant_id = $1 and deleted_at is null`, [TENANT_ID]).catch(async () => db(`select name from sys_businesses where tenant_id = $1`, [TENANT_ID]));
      const tenant = await db(`select name from sys_tenants where id = $1`, [TENANT_ID]);
      const allowed = new Set([tenant[0].name, ...mine.map((b: any) => b.name)]);
      expect(options.filter((o) => !allowed.has(o)), 'options outside this tenant').toEqual([]);
      expect(options.some((o) => /DayStream Platform/.test(o))).toBeFalsy();
    });
  });
  for (const p of ['owner', 'reception'] as Persona[]) {
    test.describe(p, () => {
      as(p);
      test(`AUTH-13 · ${p} has no other tenant and no platform scope`, async ({ page }) => {
        await page.goto('/dashboard');
        await page.waitForLoadState('networkidle');
        const combo = page.getByRole('combobox', { name: 'Active context' });
        if (await combo.count()) {
          await combo.getByRole('button').click();
          await expect(page.getByRole('option', { name: /DayStream Platform/ })).toHaveCount(0);
          await expect(page.getByRole('group', { name: 'Tenants' })).toHaveCount(0);
        }
      });
    });
  }
});

test.describe('AUTH-18 · Sensitive actions are audited', () => {
  as('system');
  test('AUTH-18 · audit log lists this run’s logins and resets, read-only', async ({ page, problems }) => {
    await expectOpensCleanly(page, problems, '/admin/audit-log');
    for (const a of ['auth.login', 'auth.password_reset_requested', 'auth.password_reset']) {
      await expect(page.getByText(a, { exact: true }).first(), `audit log shows ${a}`).toBeVisible();
    }
    await expect(page.getByRole('main').getByRole('button', { name: /delete|edit/i })).toHaveCount(0);
  });
});

test('AUTH-19 · Logout revokes the refresh token', async ({ page }) => {
  await uiLogin(page, 'owner');
  const refresh = await page.evaluate(() => localStorage.getItem('refresh_token'));
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
  const r = await api(null, 'POST', '/auth/refresh', { refresh_token: refresh });
  expect(r.s).toBe(401);
  const left = await page.evaluate(() => Object.keys(localStorage));
  expect(left.filter((k) => !/theme|lang|i18n|ds_base_theme|format/i.test(k)), 'left in local storage').toEqual([]);
  const row = await db(`select revoked_at from usr_refresh_tokens where token_hash = $1`, [crypto.createHash('sha256').update(refresh!).digest('hex')]).catch(() => []);
  if (row.length) expect(row[0].revoked_at).not.toBeNull();
});

test.describe('AUTH-20 · Each role can use every module its sidebar offers', () => {
  for (const p of ['owner', 'manager', 'reception'] as Persona[]) {
    test.describe(p, () => {
      as(p);
      test(`AUTH-20 · ${p}: no 403 on any sidebar screen`, async ({ page }) => {
        const forbidden: string[] = [];
        page.on('response', (r) => { if (r.status() === 403) forbidden.push(`${new URL(page.url()).pathname} → ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); });
        await page.goto('/dashboard');
        const hrefs = await nav(page).getByRole('link').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href')!));
        for (const h of hrefs) { await page.goto(h); await page.waitForLoadState('networkidle'); }
        expect(forbidden).toEqual([]);
      });
    });
  }
  test.describe('reception filters (D-8)', () => {
    as('reception');
    test('AUTH-20 · reception: /bookings filters are filled', async ({ page }) => {
      const r = page.waitForResponse((x) => x.url().includes('/bookings/filters'));
      await page.goto('/bookings');
      expect((await r).status()).toBe(200);
      const body = await (await r).json();
      expect((body.data?.staff || []).length, 'staff filter empty').toBeGreaterThan(0);
      expect((body.data?.services || []).length, 'service filter empty').toBeGreaterThan(0);
    });
  });
});
