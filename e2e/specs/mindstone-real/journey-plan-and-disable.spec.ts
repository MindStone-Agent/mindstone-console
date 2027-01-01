/**
 * Two journey steps, in a real browser against the real gateway, with what the page did recorded as evidence:
 *
 *   JP1  one plan card through a chat and after a new chat (the UAT journey's J12 plan step): the Admin's chat writes a
 *        plan (the harness's tool model calls the gateway's `todo` tool) and the page holds exactly one plan card, its
 *        own; a new chat writes another, and the page holds exactly one plan card, the new chat's: with the new chat
 *        loaded at /c/new (JP1a, as J12 does) and opened
 *        from the open chat in the same page (JP1b). Every moment two or more plan cards are in the page is
 *        recorded, with each card's steps and its ancestors. Needs the tool model (E2E_REAL_TOOL_MODEL=1).
 *   JP2  Disable on the Users page while the account's reply is waiting on the model (the UAT journey's J16 U4):
 *        "Disabled <email>" shows, and every request the Admin's page makes from the click on is recorded (method,
 *        path, status and time). The account is enabled again at the end.
 */
import { writeFileSync } from 'fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  PEOPLE,
  STUB_REPLY,
  api,
  control,
  login,
  needsRealGateway,
  openMindStoneMenu,
  registerPeople,
  session,
} from './real';

needsRealGateway();

/** Keeps `value` as a JSON file in the row's output folder, and attaches it to the report. */
async function keep(name: string, value: unknown) {
  const info = test.info();
  const path = info.outputPath(name);
  writeFileSync(path, JSON.stringify(value, null, 2));
  await info.attach(name, { path, contentType: 'application/json' });
}

let admin: Page;
let two: Page;

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  admin = await login(browser, 'admin');
  two = await login(browser, 'two');
  expect((await session(admin)).role).toBe('ADMIN');
});

test.afterAll(async () => {
  await control('POST', '/__control/latency', {});
  for (const page of [admin, two]) {
    await page?.context().close();
  }
});

/**
 * Starts a new chat on Juniper and sends `message`; resolves once the chat has its own address. `inPage`: the new
 * chat is opened from the open one with the New chat button, in the same page, not by loading /c/new.
 */
async function send(page: Page, message: string, inPage = false) {
  if (inPage) {
    await page.getByTestId('new-chat-button').first().click();
    await page.waitForURL(/\/c\/new/, { timeout: 30_000 });
  } else {
    await page.goto('/c/new');
  }
  const menu = await openMindStoneMenu(page);
  await menu.getByRole('option').filter({ hasText: 'Juniper' }).first().click();
  await expect(page.getByTestId('model-selector-name').first()).toHaveText('Juniper');
  await page.getByTestId('text-input').fill(message);
  await page.getByTestId('send-button').click();
  await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
}

/** Every plan card in the page now: its text and its ancestors, nearest first. */
async function planCards(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="ms-plan"]')].map((card) => {
      const chain: string[] = [];
      for (
        let el: Element | null = card.parentElement;
        el && el !== document.body;
        el = el.parentElement
      ) {
        const id = el.getAttribute('data-testid');
        chain.push(`${el.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ''}`);
      }
      // The card's parent's children, in order: where each card sits beside the composer.
      const siblings = [...(card.parentElement?.children ?? [])].map(
        (el) => el.getAttribute('data-testid') ?? el.tagName.toLowerCase(),
      );
      return {
        text: (card as HTMLElement).innerText,
        path: location.pathname,
        ancestors: chain,
        siblings,
      };
    }),
  );
}

/**
 * A chat that writes a plan, then another chat that writes a second one, opened by loading /c/new (as the journey's
 * J12 does) or from the open chat in the same page (`inPage`). The page must hold one plan card, the second chat's.
 */
async function twoPlans(label: string, inPage: boolean) {
  test.skip(
    process.env.E2E_REAL_TOOL_MODEL !== '1',
    'needs the tool model (E2E_REAL_TOOL_MODEL=1)',
  );
  const info = test.info();
  // Every moment the page holds two or more plan cards, from each load on.
  await admin.addInitScript(() => {
    const seen: Array<{ at: number; path: string; cards: string[] }> = [];
    (window as unknown as { __planCards: typeof seen }).__planCards = seen;
    new MutationObserver(() => {
      const cards = [...document.querySelectorAll('[data-testid="ms-plan"]')];
      if (cards.length > 1) {
        seen.push({
          at: Date.now(),
          path: location.pathname,
          cards: cards.map((card) => (card as HTMLElement).innerText.replace(/\s+/g, ' ')),
        });
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const one = `${label}one`;
  const two = `${label}two`;
  await send(admin, `E2E-PLAN-${one} write a plan for three small texts`);
  await expect(admin.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
    timeout: 60_000,
  });
  await expect(admin.getByTestId('ms-plan').first()).toBeVisible({ timeout: 30_000 });
  // Settled for a while, then what the page holds, kept as evidence before it is judged.
  await admin.waitForTimeout(10_000);
  const firstCards = await planCards(admin);
  await keep(`${label}-first-chat.json`, { url: admin.url(), cards: firstCards });
  await admin.screenshot({ path: info.outputPath(`${label}-first-chat.png`) });
  expect(firstCards.map((card) => card.text.includes(`Tagline ${one}`))).toEqual([true]);
  const first = admin.url();

  await send(admin, `E2E-PLAN-${two} write another plan for three small texts`, inPage);
  await expect(admin.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
    timeout: 60_000,
  });
  await expect(admin.getByTestId('ms-plan').filter({ hasText: `Tagline ${two}` })).toBeVisible({
    timeout: 30_000,
  });
  // Settled: whatever is still there now stays.
  await admin.waitForTimeout(3_000);
  const cards = await planCards(admin);
  const moments = await admin.evaluate(
    () => (window as unknown as { __planCards: unknown[] }).__planCards,
  );
  const evidence = { first, second: admin.url(), cards, moments };
  await keep(`${label}-plan-cards.json`, evidence);
  await admin.screenshot({ path: info.outputPath(`${label}-plan-cards.png`) });
  // The journey's own check: strict, one card.
  await expect(admin.getByTestId('ms-plan'), JSON.stringify(evidence)).toBeVisible();
  expect(cards.map((card) => card.text.includes(`Tagline ${two}`))).toEqual([true]);
  expect(moments).toEqual([]);
}

test('JP1a: a new chat loaded at /c/new after a chat with a plan holds one plan card, the new chat’s', async () => {
  await twoPlans('jp1a', false);
});

test('JP1b: a new chat opened in the same page after a chat with a plan holds one plan card, the new chat’s', async () => {
  await twoPlans('jp1b', true);
});

test('JP2: Disable on the Users page says "Disabled <email>" while the account’s reply waits on the model', async () => {
  const info = test.info();
  const email = PEOPLE.two.email;
  // The model holds each request for 20 s: the reply is still waiting when the Admin disables the account.
  await control('POST', '/__control/latency', { ms: 20_000 });
  await two.goto('/c/new');
  await two.getByTestId('text-input').fill('Tell me a long story.');
  await two.getByTestId('send-button').click();
  await expect(two.getByRole('button', { name: 'Stop generating', exact: true })).toBeVisible({
    timeout: 30_000,
  });

  await admin.goto('/mindstone/users');
  const row = admin.getByTestId(`ms-user-${email}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const requests: Array<{ method: string; path: string; status: number | string; ms: number }> = [];
  const started = new Map<unknown, number>();
  const t0 = Date.now();
  admin.on('request', (r) => started.set(r, Date.now()));
  admin.on('requestfinished', async (r) => {
    const response = await r.response();
    requests.push({
      method: r.method(),
      path: new URL(r.url()).pathname,
      status: response?.status() ?? 'none',
      ms: Date.now() - (started.get(r) ?? t0),
    });
  });
  admin.on('requestfailed', (r) =>
    requests.push({
      method: r.method(),
      path: new URL(r.url()).pathname,
      status: `failed: ${r.failure()?.errorText ?? '?'}`,
      ms: Date.now() - (started.get(r) ?? t0),
    }),
  );
  await row.getByRole('button', { name: 'Disable', exact: true }).click();
  await row.getByRole('button', { name: 'Disable account', exact: true }).click();
  let shownAfter: number | undefined;
  try {
    await expect(admin.getByRole('status')).toContainText(`Disabled ${email}`, {
      timeout: 60_000,
    });
    shownAfter = Date.now() - t0;
  } finally {
    // The page's reloads after the change (the list and the Teams links) finish too.
    await admin.waitForTimeout(3_000);
    await keep('jp2-disable-requests.json', {
      shownAfterMs: shownAfter ?? null,
      status: await admin.getByRole('status').allInnerTexts(),
      requests: requests.filter((r) => r.path.startsWith('/api/')),
    });
    await admin.screenshot({ path: info.outputPath('jp2-disabled.png') });
    // Put the account back as it was.
    await control('POST', '/__control/latency', {});
    const users = await api(admin, 'GET', `/api/mindstone-users?q=${encodeURIComponent(email)}`);
    const id = (
      users.json as unknown as { users?: Array<{ id: string; email: string }> }
    ).users?.find((u) => u.email === email)?.id;
    if (id) await api(admin, 'POST', `/api/mindstone-users/${id}/enable`, {});
  }
  // Disabled in under 20 s: the Disable doesn't wait for the held model request to end on its own.
  expect(shownAfter).toBeLessThan(20_000);
});
