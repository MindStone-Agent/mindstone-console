/**
 * A new chat's first turn that ends before the page opens its reply stream (console #282), against the real gateway
 * (e2e/playwright.config.mindstone-real.ts). The stream request then answers 404, because the server has already
 * cleaned up the finished job. The page must find the conversation that turn saved, show its reply and move to its
 * address, without a reload.
 *
 * A fast model alone doesn't make that happen every time: the page usually opens its stream before the gateway has
 * finished, even with no model delay. So the fast rows set the model hold to 0 (`POST /__control/latency`) and also
 * hold the page's own stream request until the server says the job is over (`GET /api/agents/chat/status/<id>`
 * answers `active: false`). Each of them checks first that the stream request answered 404; a run that didn't take
 * that path fails, it doesn't pass.
 *
 *   F1  a fast new chat: the reply is on screen, the address is the new conversation's, the chat is in the sidebar
 *   F2  a turn at normal speed (the 1.5 s hold, no stream hold) is unchanged (control)
 *   F3  a second chat started right after the first: its page never shows the first chat, has its own address, and
 *       its next message goes to it
 *   N1  a fast new chat whose conversation can't be found (the lookup answers 404): the page goes back to a new chat
 */
import { expect, test } from '@playwright/test';
import type { Page, Request, Route } from '@playwright/test';
import { STUB_REPLY, control, login, needsRealGateway, registerPeople, session } from './real';

needsRealGateway();

const CHAT = /\/api\/agents\/chat\/MindStone$/;
const STREAM = '**/api/agents/chat/stream/**';
const run = Date.now().toString(36);

const box = (tab: Page) => tab.getByTestId('text-input');
const rows = (tab: Page) => tab.getByTestId('convo-item');
const pathname = (tab: Page) => new URL(tab.url()).pathname;

type Watch = {
  /** The conversation ids the start answers gave, in order. */
  ids: string[];
  /** Every stream request's answer: its id and status. */
  streams: Array<{ id: string; status: number }>;
  /** The conversation lookups the routed "not found" answered. */
  missing: string[];
  loads: number;
  /** Each chat message the page sends (a retried start counts again): its text and the `conversationId` it names. */
  sent: Array<{ text?: string; conversationId?: string }>;
};

/**
 * Watches one tab's chat traffic. With `hold`, each stream request waits until the server says that job is over, so
 * it answers 404. With `missing`, the lookup of each new conversation (`GET /api/convos/<id>`) answers 404.
 */
async function watch(tab: Page, opts: { hold: boolean; missing?: boolean }): Promise<Watch> {
  const seen: Watch = { ids: [], streams: [], missing: [], loads: 0, sent: [] };
  tab.on('request', (request) => {
    if (request.method() === 'POST' && CHAT.test(new URL(request.url()).pathname)) {
      let body: { text?: string; conversationId?: string } = {};
      try {
        body = (request.postDataJSON() ?? {}) as { text?: string; conversationId?: string };
      } catch {
        body = {};
      }
      seen.sent.push({ text: body.text, conversationId: body.conversationId });
    }
  });
  tab.on('load', () => {
    seen.loads += 1;
  });
  tab.on('response', async (response) => {
    const url = new URL(response.url());
    if (response.request().method() === 'POST' && CHAT.test(url.pathname)) {
      const json = await response.json().catch(() => ({}));
      if (typeof json.conversationId === 'string') {
        seen.ids.push(json.conversationId);
      }
    }
    if (url.pathname.startsWith('/api/agents/chat/stream/')) {
      seen.streams.push({ id: url.pathname.split('/').pop() as string, status: response.status() });
    }
  });
  if (opts.hold) {
    await tab.route(STREAM, async (route: Route, request: Request) => {
      const id = new URL(request.url()).pathname.split('/').pop() as string;
      const { token } = await session(tab);
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const status = await tab.request.get(`/api/agents/chat/status/${id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await status.json().catch(() => ({}));
        if (status.status() === 200 && json.active === false) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await route.continue().catch(() => undefined);
    });
  }
  if (opts.missing) {
    await tab.route('**/api/convos/*', async (route: Route, request: Request) => {
      const id = new URL(request.url()).pathname.split('/').pop() as string;
      if (request.method() === 'GET' && seen.ids.includes(id)) {
        seen.missing.push(id);
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Conversation not found' }),
        });
        return;
      }
      await route.fallback();
    });
  }
  return seen;
}

/** Opens a new chat with the configured analyst and marks the document, so a reload would show. */
async function openNewChat(tab: Page) {
  await tab.goto('/c/new?endpoint=MindStone&model=mindstone/analyst');
  await expect(tab.getByTestId('model-selector-button')).toContainText('Threat Analyst');
  await tab.evaluate(() => {
    (window as unknown as { __c282Doc?: string }).__c282Doc = 'kept';
  });
}

async function send(tab: Page, text: string) {
  await box(tab).fill(text);
  await tab.getByTestId('send-button').click();
}

/** The stream request for `id` answered 404: this run took the path the row is about. */
async function took404(seen: Watch, index: number) {
  await expect.poll(() => seen.ids.length, { timeout: 30_000 }).toBeGreaterThan(index);
  const id = seen.ids[index];
  await expect
    .poll(() => seen.streams.filter((s) => s.id === id).map((s) => s.status), { timeout: 30_000 })
    .toContain(404);
  return id;
}

/** How many conversations the server lists for the tab's user, and whether `id` is one of them. */
async function listed(tab: Page, id: string) {
  const { token } = await session(tab);
  const response = await tab.request.get('/api/convos?limit=100', {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status()).toBe(200);
  const json = (await response.json()) as { conversations?: Array<{ conversationId: string }> };
  const ids = (json.conversations ?? []).map((c) => c.conversationId);
  return { count: ids.length, has: ids.includes(id) };
}

/** The sidebar shows as many rows as the server lists, the new conversation among them. */
async function sidebarHolds(tab: Page, id: string) {
  const server = await listed(tab, id);
  expect(server.has).toBe(true);
  await expect.poll(() => rows(tab).count(), { timeout: 15_000 }).toBe(server.count);
}

async function documentKept(tab: Page, seen: Watch) {
  expect(await tab.evaluate(() => (window as unknown as { __c282Doc?: string }).__c282Doc)).toBe(
    'kept',
  );
  expect(seen.loads).toBe(0);
}

test.beforeAll(async ({ request }) => {
  await registerPeople(request);
});

test.afterAll(async () => {
  await control('POST', '/__control/latency', {});
});

test('F1: a fast new chat shows its reply at its own address, with no reload', async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 0 });
  const tab = await login(browser, 'one');
  try {
    await openNewChat(tab);
    const seen = await watch(tab, { hold: true });
    const marker = `F1-FAST-${run}`;
    await send(tab, marker);
    const id = await took404(seen, 0);

    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 15_000,
    });
    await expect(tab.getByText(marker, { exact: true })).toHaveCount(1);
    await expect.poll(() => pathname(tab), { timeout: 15_000 }).toBe(`/c/${id}`);
    await sidebarHolds(tab, id);
    await documentKept(tab, seen);
  } finally {
    await tab.context().close();
  }
});

test('F2: a turn at normal speed is unchanged (control)', async ({ browser }) => {
  await control('POST', '/__control/latency', {});
  const tab = await login(browser, 'one');
  try {
    await openNewChat(tab);
    const seen = await watch(tab, { hold: false });
    const marker = `F2-NORMAL-${run}`;
    await send(tab, marker);

    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 30_000,
    });
    await expect(tab.getByText(marker, { exact: true })).toHaveCount(1);
    await expect.poll(() => seen.ids.length).toBe(1);
    const id = seen.ids[0];
    await expect.poll(() => pathname(tab), { timeout: 15_000 }).toBe(`/c/${id}`);
    await sidebarHolds(tab, id);
    expect(seen.streams.filter((s) => s.id === id).map((s) => s.status)).toEqual([200]);
    expect(seen.streams.some((s) => s.status === 404)).toBe(false);
    await documentKept(tab, seen);
  } finally {
    await tab.context().close();
  }
});

test("F3: a second chat started right after the first never shows the first's reply", async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 0 });
  const tab = await login(browser, 'one');
  try {
    await openNewChat(tab);
    const seen = await watch(tab, { hold: true });
    const first = `F3-FIRST-${run}`;
    await send(tab, first);
    const firstId = await took404(seen, 0);
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 15_000,
    });
    await expect.poll(() => pathname(tab), { timeout: 15_000 }).toBe(`/c/${firstId}`);

    await tab
      .getByTestId('new-chat-button')
      .or(tab.getByTestId('header-new-chat-button'))
      .first()
      .click();
    await expect.poll(() => pathname(tab)).toBe('/c/new');
    await expect(tab.getByText(first, { exact: true })).toHaveCount(0);

    // From the second send on, any appearance of the first chat's message is recorded, with the address.
    await tab.evaluate((text) => {
      const page = window as unknown as { __c282Leaks: string[] };
      page.__c282Leaks = [];
      new MutationObserver(() => {
        if (document.body.innerText.includes(text)) {
          page.__c282Leaks.push(location.pathname);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, first);
    const second = `F3-SECOND-${run}`;
    await send(tab, second);
    const secondId = await took404(seen, 1);
    expect(secondId).not.toBe(firstId);

    await expect(tab.getByText(second, { exact: true })).toHaveCount(1, { timeout: 15_000 });
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 15_000,
    });
    await expect.poll(() => pathname(tab), { timeout: 15_000 }).toBe(`/c/${secondId}`);
    await expect(tab.getByText(first, { exact: true })).toHaveCount(0);
    const leaks = await tab.evaluate(
      () => (window as unknown as { __c282Leaks: string[] }).__c282Leaks,
    );
    expect(leaks).toEqual([]);
    await sidebarHolds(tab, firstId);
    await sidebarHolds(tab, secondId);

    // The page holds the second chat, not only its address: a next message goes to it.
    const followUp = `F3-NEXT-${run}`;
    await send(tab, followUp);
    await expect
      .poll(() => seen.sent.filter((m) => m.text === followUp).length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    expect([
      ...new Set(seen.sent.filter((m) => m.text === followUp).map((m) => m.conversationId)),
    ]).toEqual([secondId]);
    await expect(tab.getByText(followUp, { exact: true })).toHaveCount(1, { timeout: 15_000 });
    await expect(tab.getByText(STUB_REPLY, { exact: true })).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => pathname(tab)).toBe(`/c/${secondId}`);
    expect(
      await tab.evaluate(() => (window as unknown as { __c282Leaks: string[] }).__c282Leaks),
    ).toEqual([]);
    await documentKept(tab, seen);
  } finally {
    await tab.context().close();
  }
});

test("N1: a fast new chat whose conversation can't be found goes back to a new chat", async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 0 });
  const tab = await login(browser, 'one');
  try {
    await openNewChat(tab);
    const seen = await watch(tab, { hold: true, missing: true });
    const marker = `N1-MISSING-${run}`;
    await send(tab, marker);
    const id = await took404(seen, 0);

    // Back to an empty new chat: not the missing conversation's address, and none of its turn.
    await expect.poll(() => pathname(tab), { timeout: 15_000 }).toBe('/c/new');
    await expect(tab.getByText(marker, { exact: true })).toHaveCount(0, { timeout: 15_000 });
    await expect(tab.getByText(STUB_REPLY, { exact: true })).toHaveCount(0);
    await expect(box(tab)).toBeEditable();
    expect(seen.missing).toContain(id);
    await documentKept(tab, seen);
  } finally {
    await tab.context().close();
  }
});
