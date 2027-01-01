import crypto from 'crypto';
import path from 'path';
import { defineConfig, devices } from '@playwright/test';
import { getLocalE2EEnv } from './setup/env';

/**
 * The MindStone Console in a real browser against the real MindStone-Agent gateway, built from source (console #268).
 * No stand-in: the gateway decides who owns which agent, checks the Console's signature and answers with its own
 * refusals. The model is MindStone-Agent's own stub and MongoDB is in memory, so there is no Docker and nothing
 * leaves the machine. e2e/setup/real-mindstone-gateway.js starts the gateway and holds the controls a spec uses to
 * make it refuse the Console's signing, stop answering, hold a turn or keep a removal from finishing.
 *
 *   E2E_MSA_DIR=/path/to/MindStone-Agent npm run e2e:mindstone-real
 *
 * E2E_MSA_DIR is a MindStone-Agent checkout (main aeb9de7e or later); it is installed and built when needed, unless
 * E2E_MSA_SKIP_BUILD=1. Ports: MINDSTONE_SMOKE_PORT_BASE (default 19800) plus 210 for the Console, 220 for the
 * gateway, 230 for the model stub, 240 for the controls and 250 for the memory MongoDB; the run refuses to start when
 * one of the first four is taken. Every run
 * starts from an empty database and a new gateway runtime folder.
 *
 * The Console's signing key is made here, once per run: the private key goes to the Console, the public key to the
 * gateway's config. It is kept in this process's environment, so the workers (which load this file again) see the
 * same values, and the specs find the controls at E2E_REAL_CONTROL_URL.
 */
const rootPath = path.resolve(__dirname, '..');
const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE || 19800);
const ports = {
  console: base + 210,
  gateway: base + 220,
  stub: base + 230,
  control: base + 240,
  mongo: base + 250,
};

function consoleSigningKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    // The forms MindStone-Agent's scripts/lib/sign-identity.mjs uses: the 32-byte seed and the 32-byte public key.
    privateKey: `ed25519-priv:${pkcs8.subarray(pkcs8.length - 32).toString('base64')}`,
    publicKey: `ed25519:${spki.subarray(spki.length - 32).toString('base64')}`,
  };
}

if (!process.env.E2E_REAL_RUN) {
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
    E2E_BASE_URL: process.env.E2E_BASE_URL || `http://127.0.0.1:${ports.console}`,
  });
}
const baseURL = process.env.E2E_BASE_URL as string;
const gatewayURL = `http://127.0.0.1:${ports.gateway}`;

export default defineConfig({
  testDir: 'specs/mindstone-real',
  // Its rows hold a turn, so it runs with the turn pause, in e2e/playwright.config.mindstone-real-hold.ts.
  testIgnore: 'harness.spec.ts',
  outputDir: 'specs/.test-results/mindstone-real',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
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
  /** Chromium by default. `E2E_REAL_WEBKIT=1` adds WebKit, for a machine that has it installed
   * (`npx playwright install webkit`); run it with `--project=webkit`. */
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env.E2E_REAL_WEBKIT === '1'
      ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }]
      : []),
  ],
  webServer: [
    {
      command: `node ${path.resolve(rootPath, 'e2e/setup/real-mindstone-gateway.js')}`,
      cwd: rootPath,
      url: `${process.env.E2E_REAL_CONTROL_URL}/__health`,
      // A first run builds MindStone-Agent.
      timeout: 900_000,
      reuseExistingServer: false,
      // SIGTERM and a wait, so the harness stops its processes and removes the run's runtime folder; without it
      // the runner kills the process group at once and nothing is cleaned up.
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      stdout: 'pipe',
      env: {
        ...(process.env as Record<string, string>),
        E2E_REAL_GATEWAY_PORT: String(ports.gateway),
        E2E_REAL_STUB_PORT: String(ports.stub),
        E2E_REAL_CONTROL_PORT: String(ports.control),
      },
    },
    {
      command: `node ${path.resolve(rootPath, 'e2e/setup/start-server.js')}`,
      cwd: rootPath,
      url: `${baseURL}/health`,
      timeout: 180_000,
      reuseExistingServer: false,
      // As above: the memory MongoDB is stopped and its folder removed.
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      env: {
        ...getLocalE2EEnv(),
        E2E_USE_MEMORY_MONGO: 'true',
        E2E_MONGO_PORT: String(ports.mongo),
        CONFIG_PATH: path.resolve(rootPath, 'mindstone/librechat.yaml'),
        MINDSTONE_GATEWAY_URL: `${gatewayURL}/v1`,
        MINDSTONE_GATEWAY_TOKEN: process.env.E2E_REAL_GATEWAY_TOKEN as string,
        MINDSTONE_ADMIN_TOKEN: process.env.E2E_REAL_ADMIN_TOKEN as string,
        MINDSTONE_IDENTITY_SIGNING_KEY: process.env.E2E_REAL_CONSOLE_PRIVATE_KEY as string,
        ALLOW_EMAIL_LOGIN: 'true',
        ALLOW_SOCIAL_LOGIN: 'false',
        CHECK_BALANCE: 'false',
        TITLE_CONVO: 'false',
        ILLEGAL_MODEL_REQ_SCORE: '1',
      },
    },
  ],
});
