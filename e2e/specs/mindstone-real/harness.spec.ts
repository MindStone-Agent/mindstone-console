/**
 * The real-gateway harness's controls, each shown making the gateway give the answer a page will have to show
 * (console #268). Read through the Console's user agents router as a signed-in User, as a page reads them, so a page
 * spec can rely on each control. The pages that show these answers add their own rows on top. Every row resets or
 * uses the turn pause, so this spec runs with e2e/playwright.config.mindstone-real-hold.ts
 * (`npm run e2e:mindstone-real-hold`), which starts the harness with E2E_REAL_HOLD_TURNS=1.
 *
 *   H1  signing refused: the router answers 502 with the gateway's code and sentence, never 401; restored, 200
 *   H2  the gateway stopped past the router's 15 s: 504 gateway_timeout; resumed, 200
 *   H3  a held turn: a DELETE of that agent waits for it, longer than the usual 15 s and within 45 s, then 200
 *   H4  an unremovable folder: the DELETE answers 202 with finished: false and the agent is listed under
 *       `removing`; once removable, the owner's DELETE with no etag finishes it
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  STUB_REPLY,
  api,
  control,
  createAgent,
  login,
  namesHold,
  needsRealGateway,
  openMindStoneMenu,
  registerPeople,
} from './real';

needsRealGateway();
test.describe.configure({ mode: 'serial' });

const LIST = '/api/mindstone/agents';
let page: Page;

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  page = await login(browser, 'two');
});

test.afterAll(async () => {
  await control('POST', '/__control/signing', { refuse: false });
  await control('POST', '/__control/hold-turns', { on: false });
  await page?.context().close();
});

test("H1: with the Console's signature refused, the router answers 502 with the gateway's code", async () => {
  await control('POST', '/__control/signing', { refuse: true });
  try {
    const refused = await api(page, 'GET', LIST);
    expect(refused.status).toBe(502);
    expect(refused.json).toMatchObject({
      ok: false,
      code: 'identity_signature_invalid',
      error: "The request's identity signature isn't valid.",
    });
  } finally {
    await control('POST', '/__control/signing', { refuse: false });
  }
  expect((await api(page, 'GET', LIST)).status).toBe(200);
});

test("H2: with the gateway stopped past the router's 15 s, the router answers 504", async () => {
  await control('POST', '/__control/pause', { ms: 17_000 });
  const late = await api(page, 'GET', LIST);
  expect(late.status).toBe(504);
  expect(late.json).toEqual({
    ok: false,
    error: "the MindStone gateway didn't answer in time; it may still finish",
    code: 'gateway_timeout',
  });
  expect(late.ms).toBeGreaterThanOrEqual(14_500);
  await expect
    .poll(async () => (await api(page, 'GET', LIST)).status, { timeout: 30_000 })
    .toBe(200);
});

test('H3: a DELETE of an agent whose turn is held waits past the usual 15 s, within 45 s, then removes it', async () => {
  const held = await createAgent(page, 'Held', 'Holds a turn.');
  await namesHold(page, `mindstone/${held.id}`);
  await page.goto('/c/new');
  await control('POST', '/__control/hold-turns', { on: true });
  try {
    const menu = await openMindStoneMenu(page);
    await menu.getByRole('option').filter({ hasText: 'Held' }).first().click();
    await page.getByTestId('text-input').fill('Hold this turn');
    await page.getByTestId('send-button').click();
    await expect
      .poll(async () => (await control('GET', '/__control/turn-held')).reached, { timeout: 30_000 })
      .toBe(true);
    const removal = api(
      page,
      'DELETE',
      `${LIST}/${held.id}?ifMatch=${encodeURIComponent(held.etag)}`,
    );
    // Released after the router's usual 15 s, inside the gateway's 30 s wait and the router's 45 s.
    await page.waitForTimeout(17_000);
    await control('POST', '/__control/hold-turns', { on: false });
    const removed = await removal;
    expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    expect(removed.ms).toBeGreaterThan(15_000);
    expect(removed.ms).toBeLessThan(45_000);
  } finally {
    await control('POST', '/__control/hold-turns', { on: false });
  }
  await expect(page.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({ timeout: 30_000 });
  const listed = await api(page, 'GET', LIST);
  expect((listed.json.agents ?? []).map((agent) => agent.id)).not.toContain(held.id);
});

test("H4: an agent whose folder can't be removed: 202 with finished: false, listed under removing, then finished", async () => {
  const stuck = await createAgent(page, 'Stuck', 'Can not be removed yet.');
  await control('POST', '/__control/unremovable', { agentId: stuck.id, on: true });
  let unfinished;
  try {
    unfinished = await api(
      page,
      'DELETE',
      `${LIST}/${stuck.id}?ifMatch=${encodeURIComponent(stuck.etag)}`,
    );
    expect(unfinished.status, JSON.stringify(unfinished.json)).toBe(202);
    expect(unfinished.json).toMatchObject({ ok: true, finished: false });
    expect(unfinished.json.error).toMatch(/again/);
    const listed = await api(page, 'GET', LIST);
    expect((listed.json.agents ?? []).map((agent) => agent.id)).not.toContain(stuck.id);
    expect(listed.json.removing).toEqual([{ id: stuck.id, name: 'Stuck', status: 'removing' }]);
  } finally {
    await control('POST', '/__control/unremovable', { agentId: stuck.id, on: false });
  }
  const finished = await api(page, 'DELETE', `${LIST}/${stuck.id}`);
  expect(finished.status, JSON.stringify(finished.json)).toBe(200);
  expect((await api(page, 'GET', LIST)).json.removing).toEqual([]);
});
