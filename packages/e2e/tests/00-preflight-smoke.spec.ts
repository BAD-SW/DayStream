/**
 * Suite 00 — Preflight & smoke (docs/e2e/suites/00-preflight-smoke.md), browser half.
 * PRE-01/02/03/06/07/08/09 are environment checks with no screen: they run in the
 * API runner (r00) and the command-line steps only.
 */
import { test, expect, as, expectOpensCleanly, userOf, uiLogin, tokenOf } from '../lib/fixtures';
import { api, BIZ } from '../lib/api';
import { API_URL, ACCOUNTS, stateFile, type Persona } from '../lib/env';

test.describe('Preflight', () => {
  test('PRE-04 · Client is up on the configured port', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
    await expect(page.locator('#email')).toBeVisible();
    await expect(page).toHaveTitle(/DayStream/i);
  });

  test('PRE-05 · API documentation loads', async ({ page }) => {
    await page.goto(`${API_URL}/api/docs`);
    await expect(page.locator('.swagger-ui').first()).toBeVisible();
    await expect(page.locator('.opblock-tag').first()).toBeVisible();
  });
});

test.describe('SMK-01 · Login and dashboard, every persona', () => {
  for (const p of Object.keys(ACCOUNTS) as Persona[]) {
    test.describe(p, () => {
      as(p);
      test(`SMK-01 · ${p} lands on a dashboard with their name`, async ({ page, problems }) => {
        await expectOpensCleanly(page, problems, '/dashboard');
        const u = userOf(p);
        expect(u.role).toBe(ACCOUNTS[p].role);
        await expect(page.getByRole('banner').getByText(`${u.first_name} ${u.last_name}`)).toBeVisible();
        await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
        if (p === 'customer') {
          await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' })).toHaveCount(0);
        }
      });
    });
  }
});

test.describe('SMK-02 · System admin screens open', () => {
  as('system');
  for (const r of ['/admin/tenants', '/admin/coverage-map', '/admin/prospect-categories', '/admin/system-reports', '/admin/users', '/admin/config', '/admin/processes', '/admin/audit-log', '/query-editor']) {
    test(`SMK-02 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r);
      if (r === '/admin/tenants' || r === '/admin/audit-log') {
        await expect(page.getByRole('row').nth(1), `${r} lists no rows`).toBeVisible();
      }
    });
  }
});

test.describe('SMK-03 · Tenant admin screens open', () => {
  as('tenant');
  for (const r of ['/admin/businesses', '/admin/prospects', '/admin/tenant-users', '/admin/billing', '/admin/tenant-reports', '/admin/tenant-processes', '/admin/tenant-settings']) {
    test(`SMK-03 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r);
      if (r === '/admin/businesses') await expect(page.getByRole('row').nth(1), 'no business listed').toBeVisible();
    });
  }
});

test.describe('SMK-04 · Business day-to-day screens open', () => {
  as('owner');
  for (const r of ['/customers', '/bookings', '/bookings/calendar', '/schedule', '/clock', '/clock/admin', '/clock/mine', '/offers', '/business', '/accounting', '/payroll', '/reports', '/campaigns', '/cms', '/settings']) {
    test(`SMK-04 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r, { allowRedirect: r === '/bookings' });
      await expect(page.getByRole('banner')).toContainText('DayStream'); // active business …0002 is named "DayStream"
      if (r === '/customers' || r === '/offers') await expect(page.getByRole('row').nth(1), `${r} shows no seeded data`).toBeVisible();
    });
  }
});

test.describe('SMK-05 · Business secondary screens open', () => {
  as('owner');
  for (const r of ['/customers/segments', '/business?tab=migration', '/offers/categories', '/orders', '/checkout', '/memberships', '/memberships/plans', '/pricing/rules', '/pricing/codes', '/payments', '/staff', '/staff/leave', '/staff/calendar', '/resources', '/resources/calendar', '/settings/locations', '/reports/scheduled', '/cms/blog', '/cms/media', '/integrations']) {
    test(`SMK-05 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r);
    });
  }
});

test.describe('SMK-06 · Detail pages open from their lists', () => {
  as('owner');
  const cases: [string, string, RegExp][] = [
    ['customer', '/customers', /\/customers\/[0-9a-f-]{36}/],
    ['service', '/offers', /\/(offers|services)\/[0-9a-f-]{36}/],
    ['staff member', '/staff', /\/staff\/[0-9a-f-]{36}/],
    ['resource', '/resources', /\/resources\/[0-9a-f-]{36}/],
    ['location', '/settings/locations', /\/locations\/[0-9a-f-]{36}/],
  ];
  for (const [what, list, detail] of cases) {
    test(`SMK-06 · first ${what} opens with all tabs`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, list);
      await page.getByRole('row').nth(1).click();
      await page.waitForURL(detail);
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
      const tabs = page.getByRole('tab');
      for (let i = 0; i < (await tabs.count()); i++) {
        await tabs.nth(i).click();
        await page.waitForLoadState('networkidle');
        await expect(page.getByText('Something went wrong'), `tab ${i + 1}`).toHaveCount(0);
      }
      expect(problems.summary()).toEqual([]);
    });
  }
  test('SMK-06 · a booking opens for editing', async ({ page, problems }) => {
    const r = await api('owner', 'GET', `/bookings?business_id=${BIZ}&limit=1`);
    expect(r.s).toBe(200);
    const id = (r.d?.[0] || r.d?.items?.[0])?.id;
    expect(id, 'no booking in the seed business').toBeTruthy();
    await expectOpensCleanly(page, problems, `/bookings/${id}/edit`, { allowRedirect: true });
  });
});

test.describe('SMK-07 · Customer self-service opens', () => {
  as('customer');
  for (const r of ['/dashboard', '/bookings', '/profile']) {
    test(`SMK-07 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r);
      if (r === '/bookings') {
        await expect(page.getByRole('heading', { name: 'My Bookings' })).toBeVisible();
        for (const b of ['New Appointment', 'New Sale', 'Orders', 'Calendar']) {
          await expect(page.getByRole('main').getByRole('button', { name: b, exact: true }), `staff control "${b}"`).toHaveCount(0);
        }
      }
    });
  }
  for (const r of ['/customers', '/clock', '/bookings/calendar', '/checkout']) {
    test(`SMK-07 · ${r} sends the customer to /dashboard`, async ({ page }) => {
      await page.goto(r);
      await page.waitForURL('**/dashboard');
    });
  }
});

test.describe('SMK-08 · Public pages open without login', () => {
  for (const r of ['/login', '/forgot-password', '/kiosk']) {
    test(`SMK-08 · ${r}`, async ({ page, problems }) => {
      await expectOpensCleanly(page, problems, r);
    });
  }
  test('SMK-08 · booking widget lists bookable offerings', async ({ page, problems }) => {
    const r = await api('owner', 'GET', `/services?business_id=${BIZ}&status=active&limit=1`);
    const svc = r.d?.[0];
    expect(svc, 'no active service').toBeTruthy();
    await expectOpensCleanly(page, problems, `/booking-widget?business_id=${BIZ}&product_id=${svc.id}`);
    await expect(page.getByText(svc.name).first()).toBeVisible();
  });
});

test.describe('SMK-09 · Protected routes reject anonymous users', () => {
  for (const r of ['/customers', '/admin/tenants', '/query-editor']) {
    test(`SMK-09 · ${r} sends to /login`, async ({ page }) => {
      await page.goto(r);
      await page.waitForURL('**/login');
    });
  }
  test('SMK-09 · API without a token is 401', async () => {
    const r = await api(null, 'GET', `/customers?business_id=${BIZ}`);
    expect(r.s).toBe(401);
  });
});

test('SMK-10 · Logout ends the session', async ({ page }) => {
  await uiLogin(page, 'owner'); // own session, so the saved one stays valid
  const refresh = await page.evaluate(() => localStorage.getItem('refresh_token'));
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
  await page.goBack();
  await page.reload();
  await page.waitForURL('**/login');
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  const r = await api(null, 'POST', '/auth/refresh', { refresh_token: refresh });
  expect(r.s, 'old refresh token still works').toBeGreaterThanOrEqual(400);
});

test.describe('SMK-11 · Theme toggle works and persists', () => {
  as('owner');
  test('SMK-11 · dark ↔ light survives a reload', async ({ page }) => {
    await page.goto('/dashboard');
    const toDark = page.getByRole('button', { name: 'Switch to dark mode' });
    await expect(toDark).toBeVisible();
    const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('header, [role=banner]')!).backgroundColor);
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
    const before = await bg();
    await toDark.click();
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark');
    await expect.poll(bg, { message: 'page colours did not change' }).not.toBe(before);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark');
    await page.getByRole('button', { name: 'Switch to light mode' }).click(); // leave it as found
    await expect(toDark).toBeVisible();
  });
});
