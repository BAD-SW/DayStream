import { defineConfig, devices } from '@playwright/test';
import { CLIENT_URL } from './lib/env';

/**
 * Browser end-to-end tests. One Playwright test per test-book case
 * (docs/e2e/suites/*.md), titled with the case ID (e.g. "SMK-04 · ...").
 *
 * Runs against the local dev copy (ports from the repo-root .env).
 * One worker: cases share the dev database and the login rate limit
 * (10 auth requests per minute), so they run in order.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'report', open: 'never' }],
    ['json', { outputFile: 'results/results.json' }],
  ],
  outputDir: 'results/artifacts',
  use: {
    baseURL: CLIENT_URL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
    locale: 'en-GB',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      dependencies: ['setup'],
    },
  ],
});
