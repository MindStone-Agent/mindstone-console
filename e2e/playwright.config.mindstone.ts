import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { getLocalE2EEnv, getE2EBaseURL } from './setup/env';

/**
 * The MindStone Console in a real browser against a stand-in MindStone gateway (console #263). The Console runs with
 * its real configuration (mindstone/librechat.yaml); only the gateway is replaced, by e2e/setup/fake-mindstone-gateway.js,
 * whose header names the gateway code it copies. Users are registered by the specs (the e2e server allows it).
 *
 * Run with `npm run e2e:mindstone` (it builds the client first). Ports: E2E_BASE_URL for the Console and
 * E2E_MINDSTONE_GATEWAY_PORT for the stand-in gateway. MongoDB: an in-memory server by default; set MONGO_URI and
 * E2E_USE_MEMORY_MONGO=false to use one of your own. Every spec starts from an empty database, so a run with your own
 * MongoDB needs a database no other run has used.
 */
const rootPath = path.resolve(__dirname, '..');
const baseURL = getE2EBaseURL();
const gatewayPort = process.env.E2E_MINDSTONE_GATEWAY_PORT || '8893';
const gatewayURL = `http://127.0.0.1:${gatewayPort}`;

export default defineConfig({
  testDir: 'specs/mindstone',
  outputDir: 'specs/.test-results/mindstone',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [['list']],
  use: {
    baseURL,
    video: 'off',
    trace: 'retain-on-failure',
    ignoreHTTPSErrors: true,
    headless: true,
    screenshot: 'only-on-failure',
  },
  expect: { timeout: 15_000 },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `node ${path.resolve(rootPath, 'e2e/setup/fake-mindstone-gateway.js')}`,
      url: `${gatewayURL}/__health`,
      timeout: 30_000,
      reuseExistingServer: false,
      env: { E2E_MINDSTONE_GATEWAY_PORT: gatewayPort },
    },
    {
      command: `node ${path.resolve(rootPath, 'e2e/setup/start-server.js')}`,
      cwd: rootPath,
      url: `${baseURL}/health`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        ...getLocalE2EEnv(),
        CONFIG_PATH: path.resolve(rootPath, 'mindstone/librechat.yaml'),
        MINDSTONE_GATEWAY_URL: `${gatewayURL}/v1`,
        MINDSTONE_GATEWAY_TOKEN: 'e2e-gateway-token',
        MINDSTONE_ADMIN_TOKEN: 'e2e-admin-token',
        MINDSTONE_IDENTITY_SIGNING_KEY: '',
        ALLOW_EMAIL_LOGIN: 'true',
        ALLOW_SOCIAL_LOGIN: 'false',
        CHECK_BALANCE: 'false',
        /** Titles come from the stand-in gateway; a spec finds a chat in the list by its title. */
        TITLE_CONVO: 'true',
        /** A violation would count here only if the Console refused a model; none of these turns should be refused. */
        ILLEGAL_MODEL_REQ_SCORE: '1',
      },
    },
  ],
});
