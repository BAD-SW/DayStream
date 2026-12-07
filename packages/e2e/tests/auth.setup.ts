import { test as setup, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNTS, stateFile, type Persona } from '../lib/env';
import { uiLogin } from '../lib/fixtures';
import { freshToken } from '../lib/api';

/**
 * Logs in once per persona through the real /login form and saves the session
 * plus the user returned by the API (7 logins: within the 10/min limit).
 * This is step 1 of SMK-01; the rest of SMK-01 runs in suite 00.
 */
for (const p of Object.keys(ACCOUNTS) as Persona[]) {
  setup(`login ${p}`, async ({ page }) => {
    // REUSE_SESSIONS=1: keep a saved session that still refreshes (no new login; used while the
    // API runners share the login rate limit). A full run logs every persona in through /login.
    if (process.env.REUSE_SESSIONS === '1' && fs.existsSync(stateFile(p))) {
      try { await freshToken(p); return; } catch { /* log in below */ }
    }
    const loginResponse = page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST');
    await uiLogin(page, p);
    const body = await (await loginResponse).json();
    await expect(page).not.toHaveURL(/\/login/);
    fs.mkdirSync(path.dirname(stateFile(p)), { recursive: true });
    await page.context().storageState({ path: stateFile(p) });
    fs.writeFileSync(stateFile(p).replace('.json', '.user.json'), JSON.stringify(body.data.user, null, 1));
  });
}
