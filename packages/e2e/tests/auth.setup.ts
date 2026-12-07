import { test as setup, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNTS, stateFile, type Persona } from '../lib/env';
import { uiLogin } from '../lib/fixtures';

/**
 * Logs in once per persona through the real /login form and saves the session
 * plus the user returned by the API (7 logins: within the 10/min limit).
 * This is step 1 of SMK-01; the rest of SMK-01 runs in suite 00.
 */
for (const p of Object.keys(ACCOUNTS) as Persona[]) {
  setup(`login ${p}`, async ({ page }) => {
    const loginResponse = page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST');
    await uiLogin(page, p);
    const body = await (await loginResponse).json();
    await expect(page).not.toHaveURL(/\/login/);
    fs.mkdirSync(path.dirname(stateFile(p)), { recursive: true });
    await page.context().storageState({ path: stateFile(p) });
    fs.writeFileSync(stateFile(p).replace('.json', '.user.json'), JSON.stringify(body.data.user, null, 1));
  });
}
