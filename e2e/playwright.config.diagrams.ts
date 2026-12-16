import path from 'path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Diagram rendering in Chromium, against the client's own Vite dev server serving
 * `client/test/browser/diagrams.html`. No backend, database or model is involved.
 *
 *   npx playwright test --config e2e/playwright.config.diagrams.ts
 */
const port = Number(process.env.E2E_DIAGRAMS_PORT || 47841);

export default defineConfig({
  testDir: 'diagrams',
  outputDir: 'diagrams/.results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: process.env.CI ? [['line']] : [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${port}`,
    headless: true,
  },
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    cwd: path.resolve(__dirname, '../client'),
    url: `http://localhost:${port}/test/browser/diagrams.html`,
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: 'pipe',
  },
});
