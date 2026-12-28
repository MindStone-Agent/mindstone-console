/**
 * Users' agents turned on and off from the Console's Settings (console #387, MindStone-Agent #555), in a real browser
 * against the real gateway built from source (e2e/playwright.config.mindstone-real.ts). No stand-in: the gateway
 * checks the Console's signature and the advanced-settings permission, runs the migration, restarts itself under the
 * harness's supervisor (exit 75, started again) and answers the doctor from the new process.
 *
 * - UA-H1 the harness starts the gateway again when it exits 75 after a requested restart: a new process, with a new
 *   bootId, in the same runtime folder.
 * - UA-H2 a gateway the harness starts without E2E_REAL_HOLD_TURNS=1 has no turn pause: the hold-turns control
 *   refuses and says how to start the harness, and the gateway accepts a turn-on (it refuses one while
 *   MINDSTONE_TEST_TURN_PAUSE_FILE is set).
 * - UA-J1 an Admin turns on advanced settings and then Users' agents from Settings: the migration line, the restart
 *   and the wait, the doctor's identity line from the new process, and the card reads On.
 * - UA-J2 the same Admin turns them off: the restart and the wait, the card reads Off, and a User agent made while
 *   they were on is still on disk.
 *
 * The harness starts with Users' agents on, so the spec turns them off first (a config write, read per request) and
 * puts them back on at the end for any spec after it. Three restarts per run, under the gateway's 5 in 10 minutes.
 */
import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { control, createAgent, login, needsRealGateway, registerPeople, session } from './real';

needsRealGateway();
test.describe.configure({ mode: 'serial' });

const PHRASE = 'enable advanced settings';
/** A restart takes about 3 s on the gateway; the card waits up to 60 s. */
const BACK_MS = 90_000;

type Status = { bootId?: string; multiUser?: { enabled?: boolean } };

/** One request to the Console's admin proxy as the page's signed-in Admin: { status, json }. */
async function admin(page: Page, method: 'GET' | 'PUT' | 'POST', route: string, data?: unknown) {
  const { token } = await session(page);
  const response = await page.request.fetch(`/api/mindstone/admin/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    ...(data === undefined ? {} : { data }),
    timeout: 60_000,
  });
  let json: Record<string, unknown> = {};
  try {
    json = await response.json();
  } catch {
    json = {};
  }
  return { status: response.status(), json };
}

/** The status's bootId once a process other than `oldBootId` answers. */
async function newBoot(page: Page, oldBootId: string) {
  let status: Status = {};
  await expect
    .poll(
      async () => {
        const read = await admin(page, 'GET', 'status');
        status = read.json as Status;
        return (
          read.status === 200 && typeof status.bootId === 'string' && status.bootId !== oldBootId
        );
      },
      { timeout: BACK_MS, intervals: [1_000] },
    )
    .toBe(true);
  return status;
}

/** The folder named `name` under `root`, at most four levels down, or undefined. */
function findFolder(root: string, name: string, depth = 4): string | undefined {
  if (depth < 0) return undefined;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(root, entry.name);
    if (entry.name === name) return full;
    const found = findFolder(full, name, depth - 1);
    if (found) return found;
  }
  return undefined;
}

let page: Page;
/** A User agent made while Users' agents were on, for UA-J2. */
let agentId: string;

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  await control('POST', '/__control/config', { multiUser: { enabled: false } });
  page = await login(browser, 'admin');
  // Advanced settings start off, so UA-J1 turns them on from the page.
  await admin(page, 'POST', 'permissions/advanced', { enabled: false });
});

test.afterAll(async () => {
  await control('POST', '/__control/config', { multiUser: { enabled: true } });
  await page?.context().close();
});

test('UA-H1: the harness starts the gateway again when it exits 75 after a requested restart', async () => {
  const before = (await control('GET', '/__control/info')) as {
    gatewayPid: number;
    gatewayStarts: number;
    runtime: string;
  };
  const status = await admin(page, 'GET', 'status');
  expect(status.status).toBe(200);
  const oldBootId = (status.json as Status).bootId as string;
  expect(typeof oldBootId).toBe('string');
  const restart = await admin(page, 'POST', 'restart', {});
  expect([restart.status, restart.json.bootId]).toEqual([202, oldBootId]);
  await newBoot(page, oldBootId);
  const after = (await control('GET', '/__control/info')) as typeof before;
  expect(after.gatewayStarts).toBe(before.gatewayStarts + 1);
  expect(after.gatewayPid).not.toBe(before.gatewayPid);
  expect(after.runtime).toBe(before.runtime);
});

test('UA-H2: a gateway the harness starts without the flag has no pause variable, which a turn-on proves', async () => {
  // The gateway refuses a turn-on (409 test_pause_set) while the variable is set: here it accepts one. Turned off
  // again at once, before any restart, so the process stays as it was.
  const granted = await admin(page, 'POST', 'permissions/advanced', {
    enabled: true,
    confirm: PHRASE,
  });
  expect(granted.status).toBe(200);
  const read = await admin(page, 'GET', 'users-agents');
  expect([read.status, read.json.enabled]).toEqual([200, false]);
  const on = await admin(
    page,
    'PUT',
    `users-agents?ifMatch=${encodeURIComponent(read.json.etag as string)}`,
    { enabled: true },
  );
  expect([on.status, on.json.code ?? null, on.json.actions]).toEqual([200, null, ['turned_on']]);
  const off = await admin(page, 'PUT', 'users-agents', { enabled: false });
  expect([off.status, off.json.actions]).toEqual([200, ['turned_off']]);
  await admin(page, 'POST', 'permissions/advanced', { enabled: false });
  // The run says so, and the controls that need the variable refuse, saying how to start the harness.
  const info = (await control('GET', '/__control/info')) as { holdTurns: boolean };
  expect(info.holdTurns).toBe(false);
  for (const [method, route, body] of [
    ['POST', '/__control/hold-turns', { on: true }],
    ['GET', '/__control/turn-held', undefined],
  ] as const) {
    const response = await fetch(`${process.env.E2E_REAL_CONTROL_URL}${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect([route, response.status]).toEqual([route, 400]);
    expect(((await response.json()) as { error: string }).error).toContain('E2E_REAL_HOLD_TURNS=1');
  }
});

test('UA-J1: an Admin with advanced settings turns Users agents on from Settings, and the gateway comes back as a new process', async ({
  browser,
}) => {
  const before = (await admin(page, 'GET', 'status')).json as Status;
  await page.goto('/mindstone');
  const card = page.getByTestId('ms-users-agents');
  await expect(card.getByTestId('ms-users-agents-state')).toContainText("Users' agents: Off.");
  // Without advanced settings there is no switch.
  await expect(card.getByTestId('ms-users-agents-locked')).toBeVisible();
  await expect(card.getByTestId('ms-users-agents-switch')).toHaveCount(0);

  const advanced = page.locator('section[aria-labelledby="ms-advanced"]');
  await advanced.getByRole('textbox').fill(PHRASE);
  await advanced.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(card.getByTestId('ms-users-agents-switch')).toHaveText("Turn on Users' agents");

  await card.getByTestId('ms-users-agents-switch').click();
  await expect(card.getByTestId('ms-users-agents-confirm')).toContainText(
    "the Console's signing key is required",
  );
  await card.getByTestId('ms-users-agents-confirm-button').click();
  const result = card.getByTestId('ms-users-agents-result');
  await expect(result).toContainText(/The multi-user migration ran \(version \d+/);
  await expect(result).toContainText(
    "The gateway is back as a new process, with Users' agents on.",
    {
      timeout: BACK_MS,
    },
  );
  await expect(card.getByTestId('ms-users-agents-doctor-multiUser.identity')).toContainText(
    /^Pass: /,
    {
      timeout: 30_000,
    },
  );
  await expect(card.getByTestId('ms-users-agents-state')).toContainText("Users' agents: On.");
  await expect(card.getByTestId('ms-users-agents-failure')).toHaveText('');

  const after = (await admin(page, 'GET', 'status')).json as Status;
  expect(after.bootId).not.toBe(before.bootId);
  expect(after.multiUser?.enabled).toBe(true);

  // A User makes an agent of their own while they're on, for UA-J2.
  const user = await login(browser, 'one');
  agentId = (await createAgent(user, 'Notes helper', 'Keeps my notes.')).id;
  expect(agentId).toMatch(/^ua-/);
  await user.context().close();
});

test('UA-J2: the Admin turns Users agents off from Settings; the gateway comes back, and the agents stay on disk', async () => {
  test.skip(!agentId, 'needs UA-J1');
  const before = (await admin(page, 'GET', 'status')).json as Status;
  await page.goto('/mindstone');
  const card = page.getByTestId('ms-users-agents');
  await expect(card.getByTestId('ms-users-agents-state')).toContainText("Users' agents: On.");
  await card.getByTestId('ms-users-agents-switch').click();
  await expect(card.getByTestId('ms-users-agents-confirm')).toContainText(
    'stay on this server, unchanged, and nobody reads them',
  );
  await card.getByTestId('ms-users-agents-confirm-button').click();
  await expect(card.getByTestId('ms-users-agents-result')).toContainText(
    "The gateway is back as a new process, with Users' agents off.",
    { timeout: BACK_MS },
  );
  await expect(card.getByTestId('ms-users-agents-state')).toContainText("Users' agents: Off.");
  await expect(card.getByTestId('ms-users-agents-failure')).toHaveText('');

  const after = (await admin(page, 'GET', 'status')).json as Status;
  expect(after.bootId).not.toBe(before.bootId);
  expect(after.multiUser?.enabled).toBe(false);
  const { runtime } = (await control('GET', '/__control/info')) as { runtime: string };
  const folder = findFolder(runtime, agentId);
  expect(folder, `${agentId} under ${runtime}`).toBeTruthy();
  expect(fs.statSync(folder as string).isDirectory()).toBe(true);
});
