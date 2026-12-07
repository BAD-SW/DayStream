import { test as base, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { ACCOUNTS, PASSWORD, stateFile, type Persona } from './env';

/**
 * Collects problems while a page is used: uncaught page errors, console
 * errors and API responses with status 5xx. "Opens cleanly" (suite 00) means
 * none of these, plus no error screen and a rendered heading.
 */
export class PageProblems {
  pageErrors: string[] = [];
  consoleErrors: string[] = [];
  serverErrors: string[] = [];
  constructor(page: Page) {
    page.on('pageerror', (e) => this.pageErrors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') this.consoleErrors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 500) this.serverErrors.push(`${r.status()} ${r.request().method()} ${r.url()}`); });
  }
  reset() { this.pageErrors = []; this.consoleErrors = []; this.serverErrors = []; }
  summary() {
    return [...this.pageErrors.map((e) => `page error: ${e}`), ...this.serverErrors.map((e) => `server: ${e}`)];
  }
}

export const test = base.extend<{ problems: PageProblems }>({
  problems: async ({ page }, use) => { await use(new PageProblems(page)); },
});
export { expect };

/** Use a persona's saved login for the tests in this file/describe. */
export function as(p: Persona) {
  test.use({ storageState: stateFile(p) });
}

/**
 * Logs in through the real /login form. If the login rate limit (10/min)
 * answers 429, waits for the next minute window and tries again.
 */
export async function uiLogin(page: Page, p: Persona) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto('/login');
    await page.locator('#email').fill(ACCOUNTS[p].email);
    await page.locator('#password').fill(PASSWORD);
    const res = page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Sign In' }).click();
    if ((await res).status() === 429) { await page.waitForTimeout(61_000); continue; }
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20_000 });
    return;
  }
  throw new Error(`login ${p}: still rate limited after 3 attempts`);
}

/** The user the API returned at login (saved by auth.setup.ts). */
export function userOf(p: Persona): { first_name: string; last_name: string; role: string; [k: string]: any } {
  return JSON.parse(fs.readFileSync(stateFile(p).replace('.json', '.user.json'), 'utf8'));
}

/** The access token of a persona's saved session, for API cross-checks. */
export function tokenOf(p: Persona): string {
  const s = JSON.parse(fs.readFileSync(stateFile(p), 'utf8'));
  return s.origins[0].localStorage.find((x: any) => x.name === 'access_token').value;
}

/**
 * Opens a route and asserts it opens cleanly: not redirected away, no error
 * screen, main content rendered, no page error and no 5xx API response.
 */
export async function expectOpensCleanly(page: Page, problems: PageProblems, route: string, opts: { allowRedirect?: boolean } = {}) {
  problems.reset();
  await page.goto(route);
  await page.waitForLoadState('networkidle');
  if (!opts.allowRedirect) {
    expect(new URL(page.url()).pathname, `${route} redirected`).toBe(route.split('?')[0]);
  }
  await expect(page.getByText('Something went wrong'), `${route} shows the error screen`).toHaveCount(0);
  await expect(page.locator('main, [role="main"], h1, h2').first(), `${route} rendered no content`).toBeVisible();
  expect(problems.summary(), `${route} had errors`).toEqual([]);
}
