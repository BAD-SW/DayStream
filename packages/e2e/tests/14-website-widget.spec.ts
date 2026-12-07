/**
 * Suite 14 — Website, CMS & booking widget (docs/e2e/suites/14-website-widget.md), browser half.
 */
import { test, expect } from '../lib/fixtures';
import { api, BIZ } from '../lib/api';
import { RUN, TENANT_ID } from '../lib/env';

const MASSAGE = '6db67bf6-07a1-48ac-ad8b-53374bd3b17b'; // Sports Recovery Massage (seed business …0002)

/** Next weekday at least 3 days ahead, as the day number shown in the widget calendar. */
function bookableDay(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 3);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

test.describe('WEB-10 · Widget booking requires registration', () => {
  test('WEB-10 · a new visitor can create an account in the widget', async ({ page, problems }) => {
    const email = `e2e-${RUN}-widget@daystream.test`.toLowerCase();
    const day = bookableDay();
    await page.goto(`/booking-widget?business_id=${BIZ}&product_id=${MASSAGE}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    if (day.getMonth() !== new Date().getMonth()) await page.getByRole('button', { name: '›' }).click();
    await page.getByRole('main').getByRole('button', { name: String(day.getDate()), exact: true }).click();
    await page.getByRole('button', { name: /^10:00( AM)?$/ }).click();

    // Registration is mandatory: the next step is the login/register step.
    await expect(page.getByRole('heading', { name: 'Log in to continue' })).toBeVisible();
    await page.getByRole('button', { name: 'Create account' }).first().click();
    await page.getByRole('textbox', { name: 'First name' }).fill('E2E');
    await page.getByRole('textbox', { name: 'Last name' }).fill(`Widget ${RUN}`);
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await page.getByRole('textbox', { name: 'Password' }).fill('E2e-Passw0rd!');
    const reg = page.waitForResponse((r) => r.url().includes('/auth/register'));
    await page.getByRole('main').getByRole('button', { name: 'Create account' }).last().click();
    expect((await reg).status(), 'register response').toBe(201);
    await expect(page.getByRole('heading', { name: 'Create your account' })).toHaveCount(0);
    expect(problems.serverErrors).toEqual([]);

    // Cross-check: the new account logs in as a customer of this tenant.
    const login = await api(null, 'POST', '/auth/login', { email, password: 'E2e-Passw0rd!', tenant_id: TENANT_ID });
    expect(login.s).toBe(200);
    expect(login.d.user.role).toBe('customer');
  });
});
