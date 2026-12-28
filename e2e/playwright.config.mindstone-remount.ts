import crypto from 'crypto';
import path from 'path';
import { defineConfig, devices } from '@playwright/test';
import { getLocalE2EEnv } from './setup/env';

/**
 * The real-gateway rows that restart the Console (console #288): e2e/specs/mindstone-real/no-resend.spec.ts. The
 * same real MindStone-Agent gateway as e2e/playwright.config.mindstone-real.ts, with its tool model
 * (E2E_REAL_TOOL_MODEL=1) and a counting proxy in front of it (base+250), so a row can count the Console's chat
 * requests to the gateway, the model requests and a tool's side effects.
 *
 * The spec starts the Console itself, so a row can stop it and start it again the way an update or a reboot does:
 * without Redis (USE_REDIS=false), its generation jobs and their duplicate claims are in memory and a restart loses
 * them. Its MongoDB is a separate in-memory server the spec runs (base+260), so the saved chats and the sign-in
 * survive the restart.
 *
 *   E2E_MSA_DIR=/path/to/MindStone-Agent npx playwright test --config=e2e/playwright.config.mindstone-remount.ts
 *
 * Ports: MINDSTONE_SMOKE_PORT_BASE (default 19800) plus 210 for the Console, 220 for the gateway, 230 for the model
 * stub, 240 for the controls, 250 for the counting proxy and 260 for the Console's MongoDB.
 */
const rootPath = path.resolve(__dirname, '..');
const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE || 19800);
const ports = {
  console: base + 210,
  gateway: base + 220,
  stub: base + 230,
  control: base + 240,
  proxy: base + 250,
  mongo: base + 260,
};

function consoleSigningKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privateKey: `ed25519-priv:${pkcs8.subarray(pkcs8.length - 32).toString('base64')}`,
    publicKey: `ed25519:${spki.subarray(spki.length - 32).toString('base64')}`,
  };
}

if (!process.env.E2E_REAL_RUN) {
  // Before the Console's environment below, which takes its HOST and PORT from E2E_BASE_URL.
  process.env.E2E_BASE_URL = process.env.E2E_BASE_URL || `http://127.0.0.1:${ports.console}`;
  const keys = consoleSigningKeys();
  const random = crypto.randomBytes(12).toString('hex');
  Object.assign(process.env, {
    E2E_REAL_RUN: random,
    E2E_REAL_CONSOLE_PRIVATE_KEY: keys.privateKey,
    E2E_REAL_CONSOLE_PUBLIC_KEY: keys.publicKey,
    E2E_REAL_GATEWAY_TOKEN: `e2e-real-gateway-${random}`,
    E2E_REAL_ADMIN_TOKEN: `e2e-real-admin-${random}`,
    E2E_REAL_CONTROL_URL: `http://127.0.0.1:${ports.control}`,
    E2E_REAL_STUB_REPLY: process.env.E2E_REAL_STUB_REPLY || 'Stub model reply.',
    E2E_REMOUNT_MONGO_PORT: String(ports.mongo),
    // The Console's environment, made once here so a restarted Console keeps the same secrets (and the sign-in).
    E2E_REMOUNT_CONSOLE_ENV: JSON.stringify({
      ...getLocalE2EEnv(),
      E2E_USE_MEMORY_MONGO: 'false',
      USE_REDIS: 'false',
      CONFIG_PATH: path.resolve(rootPath, 'mindstone/librechat.yaml'),
      MINDSTONE_GATEWAY_URL: `http://127.0.0.1:${ports.proxy}/v1`,
      MINDSTONE_GATEWAY_TOKEN: `e2e-real-gateway-${random}`,
      MINDSTONE_ADMIN_TOKEN: `e2e-real-admin-${random}`,
      MINDSTONE_IDENTITY_SIGNING_KEY: keys.privateKey,
      ALLOW_EMAIL_LOGIN: 'true',
      ALLOW_SOCIAL_LOGIN: 'false',
      CHECK_BALANCE: 'false',
      TITLE_CONVO: 'false',
      ILLEGAL_MODEL_REQ_SCORE: '1',
    }),
  });
}
const baseURL = process.env.E2E_BASE_URL as string;

export default defineConfig({
  testDir: 'specs/mindstone-real',
  testMatch: 'no-resend.spec.ts',
  outputDir: 'specs/.test-results/mindstone-remount',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  reporter: [['list']],
  use: {
    baseURL,
    video: 'off',
    trace: 'retain-on-failure',
    ignoreHTTPSErrors: true,
    headless: true,
    screenshot: 'only-on-failure',
  },
  expect: { timeout: 20_000 },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `node ${path.resolve(rootPath, 'e2e/setup/real-mindstone-gateway.js')}`,
      cwd: rootPath,
      url: `${process.env.E2E_REAL_CONTROL_URL}/__health`,
      timeout: 900_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      stdout: 'pipe',
      env: {
        ...(process.env as Record<string, string>),
        E2E_REAL_GATEWAY_PORT: String(ports.gateway),
        E2E_REAL_STUB_PORT: String(ports.stub),
        E2E_REAL_CONTROL_PORT: String(ports.control),
        E2E_REAL_PROXY_PORT: String(ports.proxy),
        E2E_REAL_TOOL_MODEL: '1',
      },
    },
  ],
});
