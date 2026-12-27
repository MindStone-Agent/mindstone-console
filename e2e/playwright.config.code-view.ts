import { defineConfig, devices } from '@playwright/test';
import mockConfig from './playwright.config.mock';

/**
 * The Code view's editor and the diagram frame, in Chromium and Firefox, against the production
 * build served by the real Console server with its default Content Security Policy enforced.
 * Every host other than the install is unreachable: Chromium resolves no other name, and every
 * spec refuses and records any request to another host.
 *
 *   npx playwright test --config e2e/playwright.config.code-view.ts
 */
const ENFORCED_DEFAULT_CSP = { CSP_ENABLED: 'true', CSP_REPORT_ONLY: 'false' };

const webServers = [mockConfig.webServer ?? []].flat();

export default defineConfig({
  ...mockConfig,
  /** `specs/mock/code-view-bundle.spec.ts` also runs in the mock suite; `code-view/` needs the
   * enforced policy this config sets. */
  testDir: '.',
  testMatch: /(?:specs\/mock|code-view)\/code-view-[a-z-]+\.spec\.ts$/,
  outputDir: 'specs/.test-results/code-view',
  use: {
    ...mockConfig.use,
    video: 'off',
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
        },
      },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
  ],
  webServer: webServers.map((server) =>
    /start-server(-cluster)?\.js/.test(server.command)
      ? { ...server, env: { ...server.env, ...ENFORCED_DEFAULT_CSP } }
      : server,
  ),
});
