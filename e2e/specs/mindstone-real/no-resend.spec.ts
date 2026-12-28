/**
 * A finished turn is never sent again (console #288), against the real gateway, with the Console started by this
 * spec so a row can restart it (e2e/playwright.config.mindstone-remount.ts). Back, then Forward, mounts the chat
 * view again; before the fix, the finished turn's submission was still in the pane's state and its message was sent
 * again. While the Console kept running that was answered from memory; after a restart without Redis it started a
 * second turn and ran its tools again.
 *
 * Every row counts the page's chat requests (`POST /api/agents/chat/MindStone`) from the Back on, and the harness
 * counts the Console's chat requests to the gateway, the model requests and the tool model's side effects.
 *
 *   B1  a typed first message: Back then Forward sends nothing, and the reply is shown
 *   B2  a first message that runs a tool: the same, and the tool ran once
 *   B3  Back then Forward while the reply streams: nothing is sent, the page rejoins the stream, the reply shows
 *   B4  a follow-up typed after a first message is sent (control)
 *   B5  a tool turn, a Console restart without Redis, then Back and Forward: no second turn, no second tool run
 *   A1  the first message's request sent again by hand after a restart: answered settled, no second turn or tool run
 *   D1  the saved-conversation lookup fails (MongoDB refuses it): the start is refused with 503 and nothing starts
 *   C1  every stream request fails until the last retry: the new chat's saved reply is shown, and nothing is resent
 *   ST1 Stop while the reply streams, then Back and Forward: nothing is sent
 *   E1  a follow-up whose model call fails (the gateway's error is the reply), then Back and Forward: nothing
 *       is sent. The turn ends through the normal finish; E2 covers a server-sent error event
 *   N4  a first turn whose stream answers 404 (the job already finished), then Back and Forward: nothing is sent
 *   E2  a follow-up whose stream answers with a server-sent error event (the page's route answers it once the job
 *       is over), then Back and Forward: nothing is sent
 *   D2  a first message whose derived conversation is held by another user (put there in MongoDB, which today's
 *       id derivation never produces): chat start's access refusal, nothing starts, the other user's chat untouched
 *
 * The reopen row: a turn that runs a tool, an in-app move to Settings, and a way back to the conversation. Its
 * window opens at the move to Settings and closes at a probe message typed after the return: every chat request
 * in the window other than the probe's own would be a resend. A window that missed its events fails: the probe's
 * request must be seen and started once, and its reply saved, before anything is counted. No row waits on a clock.
 * Each one checks: no chat request in the window, no gateway chat request but the probe's, the tool's line count
 * unchanged, and the saved messages unchanged but for the probe and its reply.
 *   R1  in-app Back
 *   R2  an in-app move to the conversation's address (pushState)
 *   R3  Back, Forward, then Back
 *   R4  a Console restart without Redis, then Back
 *   R5  a follow-up that runs the tool, a Console restart without Redis, then Back
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { v5 as uuidv5 } from 'uuid';
import { Constants } from 'librechat-data-provider';
import { expect, test } from '@playwright/test';
import type { Page, Request, Route } from '@playwright/test';
import { STUB_REPLY, control, login, needsRealGateway, registerPeople, session } from './real';

needsRealGateway();
test.skip(
  !process.env.E2E_REMOUNT_CONSOLE_ENV,
  'run with e2e/playwright.config.mindstone-remount.ts',
);

const ROOT = path.resolve(__dirname, '../../..');
const BASE = process.env.E2E_BASE_URL as string;
const CHAT = /\/api\/agents\/chat\/MindStone$/;
const DB_NAME = 'MindStoneRemount';
/** The namespace the Console derives a new conversation's id with (api/server/controllers/agents/request.js). */
const NEW_CONVERSATION_NAMESPACE = 'd7f2518c-94b8-4fe8-97ad-2d4bdb2c9f43';
const LINK = '/c/new?endpoint=MindStone&model=mindstone/analyst';
const run = Date.now().toString(36);

type Mongo = { getUri: () => string; stop: () => Promise<boolean> };
let mongo: Mongo | undefined;
let consoleProcess: ChildProcess | undefined;

const mongoUri = () => `${mongo?.getUri()}${DB_NAME}`;

async function startConsole() {
  consoleProcess = spawn(process.execPath, [path.join(ROOT, 'e2e/setup/start-server.js')], {
    cwd: ROOT,
    env: {
      ...(process.env as Record<string, string>),
      ...JSON.parse(process.env.E2E_REMOUNT_CONSOLE_ENV as string),
      MONGO_URI: mongoUri(),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 240; i += 1) {
    const up = await fetch(`${BASE}/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (up) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('the Console did not start');
}

async function stopConsole() {
  const child = consoleProcess;
  if (!child || child.exitCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
}

/** The Console stops and starts again, as an update or a reboot does: its in-memory jobs and claims are gone. */
async function restartConsole() {
  await stopConsole();
  await startConsole();
}

/** Turns the MongoDB failpoint on or off: every `find` on the Console's conversations fails. */
async function conversationsLookupFails(on: boolean) {
  const { MongoClient } = await import('mongodb');
  const client = await MongoClient.connect(mongo?.getUri() as string);
  try {
    await client.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: on ? 'alwaysOn' : 'off',
      ...(on && {
        data: { failCommands: ['find'], errorCode: 2, namespace: `${DB_NAME}.conversations` },
      }),
    });
  } finally {
    await client.close();
  }
}

type Counts = { gatewayChat: number; modelCalls: number; sideEffects: number };
const counts = async (mark?: string) =>
  (await control('POST', '/__control/counts', mark ? { mark } : {})) as Counts;

type Post = {
  body: Record<string, unknown>;
  headers: Record<string, string>;
  answer?: string;
  conversationId?: string;
};

/** Every chat request the tab sends: its body, its headers and its answer's status word. */
function watchPosts(tab: Page) {
  const posts: Post[] = [];
  /** Each request's own entry: an answer goes only on the entry of the request it answers. */
  const entries = new Map<Request, Post>();
  tab.on('request', (request: Request) => {
    if (request.method() === 'POST' && CHAT.test(new URL(request.url()).pathname)) {
      let body: Record<string, unknown> = {};
      try {
        body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const entry: Post = { body, headers: request.headers() };
      entries.set(request, entry);
      posts.push(entry);
    }
  });
  tab.on('response', async (response) => {
    if (response.request().method() === 'POST' && CHAT.test(new URL(response.url()).pathname)) {
      const entry = entries.get(response.request());
      const json = await response.json().catch(() => ({}));
      if (entry) {
        entry.answer = `${response.status()} ${json.status ?? json.code ?? ''}`;
        entry.conversationId = json.conversationId;
      }
    }
  });
  tab.on('requestfailed', (request: Request) => {
    const entry = entries.get(request);
    if (entry && entry.answer === undefined) {
      entry.answer = `failed ${request.failure()?.errorText ?? ''}`;
    }
  });
  return posts;
}

const NOT_READY = '503 SERVER_NOT_READY';
/** The chat requests that carry `text`, leaving out the client's own readiness retries (a Console just started). */
const sentWith = (posts: Post[], text: string) =>
  posts.filter((p) => p.body.text === text && p.answer !== NOT_READY);
/** Waits until the message `text` was sent and started exactly once; returns that request. */
async function startedOnce(posts: Post[], text: string) {
  await expect
    .poll(() => sentWith(posts, text).map((p) => p.answer), { timeout: 60_000 })
    .toEqual(['200 started']);
  return sentWith(posts, text)[0];
}

/** Every stream request's answer: its path, query and status. */
function watchStreams(tab: Page) {
  const streams: Array<{ url: string; status: number }> = [];
  tab.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/agents/chat/stream/')) {
      streams.push({ url: response.url(), status: response.status() });
    }
  });
  return streams;
}

/** The setup page, then an in-app move to a new chat: Back from the chat leaves the chat route. */
async function openChatFromSetup(tab: Page) {
  await tab.goto('/mindstone/onboarding');
  await expect(tab.getByRole('heading', { name: 'MindStone', level: 2 })).toBeVisible({
    timeout: 30_000,
  });
  await tab.evaluate(() => {
    (window as unknown as { __c288Doc?: string }).__c288Doc = 'kept';
  });
  // An in-app move (the router hears the popstate), retried until the router has taken it.
  await expect
    .poll(
      async () => {
        await tab.evaluate((to) => {
          if (!window.location.pathname.startsWith('/c/')) {
            window.history.pushState({}, '', to);
            window.dispatchEvent(new PopStateEvent('popstate'));
          }
        }, LINK);
        return tab.getByTestId('text-input').isVisible();
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBe(true);
  await expect(tab.getByTestId('model-selector-button')).toContainText('Threat Analyst');
}

async function send(tab: Page, text: string) {
  await tab.getByTestId('text-input').fill(text);
  await tab.getByTestId('send-button').click();
}

async function replyShown(tab: Page) {
  await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({ timeout: 60_000 });
}

/**
 * Back until the setup page (the chat view unmounts), then Forward until the chat's own address (it mounts again).
 * The first Forward reaches the new-chat link's own history entry, a new chat that must not show the earlier turn
 * (`marker`); the next one reaches the conversation. Returns the chat requests sent from the first Back on.
 */
async function backThenForward(tab: Page, posts: Post[], marker?: string, waitMs = 6_000) {
  const before = posts.length;
  for (let i = 0; i < 4 && !new URL(tab.url()).pathname.startsWith('/mindstone'); i += 1) {
    await tab.goBack();
    await tab.waitForTimeout(800);
  }
  expect(new URL(tab.url()).pathname.startsWith('/mindstone')).toBe(true);
  for (let i = 0; i < 3; i += 1) {
    await tab.goForward();
    await tab.waitForTimeout(waitMs);
    if (new URL(tab.url()).pathname !== `/c/${Constants.NEW_CONVO}`) {
      break;
    }
    if (marker) {
      await expect(tab.getByText(marker, { exact: true })).toHaveCount(0);
    }
  }
  expect(await tab.evaluate(() => (window as unknown as { __c288Doc?: string }).__c288Doc)).toBe(
    'kept',
  );
  return posts.slice(before);
}

/** The page's own chat request sent again, as the page would: the same body and protocol header. */
const sendAgain = (tab: Page, token: string, post: Post, body = post.body) =>
  tab.request.post('/api/agents/chat/MindStone', {
    headers: {
      'content-type': 'application/json',
      'x-librechat-generation-protocol': post.headers['x-librechat-generation-protocol'] ?? '2',
      Authorization: `Bearer ${token}`,
    },
    data: body,
  });

const conversationIdOf = (tab: Page) => new URL(tab.url()).pathname.split('/').pop() as string;

test.beforeAll(async ({ request }) => {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  mongo = (await MongoMemoryServer.create({
    instance: {
      ip: '127.0.0.1',
      port: Number(process.env.E2E_REMOUNT_MONGO_PORT),
      args: ['--setParameter', 'enableTestCommands=1'],
    },
  })) as unknown as Mongo;
  await startConsole();
  await registerPeople(request);
});

test.afterAll(async () => {
  await control('POST', '/__control/latency', {}).catch(() => undefined);
  await control('POST', '/__control/model-fail', { on: false }).catch(() => undefined);
  await stopConsole();
  await mongo?.stop();
});

test('B1: after a typed first message, Back then Forward sends nothing and the reply is shown', async ({
  browser,
}) => {
  await control('POST', '/__control/latency', {});
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `B1-TYPED-${run}`);
  await replyShown(tab);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  const id = conversationIdOf(tab);
  const gateway = (await counts()).gatewayChat;

  const after = await backThenForward(tab, posts, `B1-TYPED-${run}`);
  expect(after).toEqual([]);
  expect((await counts()).gatewayChat).toBe(gateway);
  await replyShown(tab);
  expect(new URL(tab.url()).pathname).toBe(`/c/${id}`);
  await tab.context().close();
});

test('B2: after a first message that runs a tool, Back then Forward sends nothing and the tool ran once', async ({
  browser,
}) => {
  const mark = `b2${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `E2E-TOOL-${mark}`);
  await replyShown(tab);
  await expect.poll(async () => (await counts(mark)).sideEffects, { timeout: 30_000 }).toBe(1);
  const before = await counts(mark);

  const after = await backThenForward(tab, posts, `E2E-TOOL-${mark}`);
  expect(after).toEqual([]);
  expect(await counts(mark)).toEqual(before);
  await replyShown(tab);
  await tab.context().close();
});

test('B3: Back then Forward while the reply streams sends nothing, rejoins the stream, and the reply shows', async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 6000 });
  try {
    const tab = await login(browser, 'admin');
    const posts = watchPosts(tab);
    const streams = watchStreams(tab);
    await openChatFromSetup(tab);
    const gateway = (await counts()).gatewayChat;
    await send(tab, `B3-STREAMING-${run}`);
    await startedOnce(posts, `B3-STREAMING-${run}`);
    await tab.waitForTimeout(1500);
    const streamsBefore = streams.length;

    const after = await backThenForward(tab, posts, undefined, 1500);
    await replyShown(tab);
    expect(after).toEqual([]);
    expect(sentWith(posts, `B3-STREAMING-${run}`)).toHaveLength(1);
    expect(
      streams
        .slice(streamsBefore)
        .some((s) => new URL(s.url).searchParams.get('resume') === 'true'),
    ).toBe(true);
    expect((await counts()).gatewayChat).toBe(gateway + 1);
    await tab.context().close();
  } finally {
    await control('POST', '/__control/latency', {});
  }
});

test('B4: a follow-up typed after a first message is sent once (control)', async ({ browser }) => {
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `B4-FIRST-${run}`);
  await replyShown(tab);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  const gateway = (await counts()).gatewayChat;
  await startedOnce(posts, `B4-FIRST-${run}`);

  await send(tab, `B4-NEXT-${run}`);
  await startedOnce(posts, `B4-NEXT-${run}`);
  await expect(tab.getByText(`B4-NEXT-${run}`, { exact: true })).toBeVisible();

  expect((await counts()).gatewayChat).toBe(gateway + 1);
  await tab.context().close();
});

test('B5: a tool turn, a Console restart without Redis, then Back and Forward: no second turn, no second tool run', async ({
  browser,
}) => {
  const mark = `b5${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `E2E-TOOL-${mark}`);
  await replyShown(tab);
  await expect.poll(async () => (await counts(mark)).sideEffects, { timeout: 30_000 }).toBe(1);
  const before = await counts(mark);

  await restartConsole();
  const after = await backThenForward(tab, posts, `E2E-TOOL-${mark}`);
  expect(after).toEqual([]);
  expect(await counts(mark)).toEqual(before);
  await replyShown(tab);
  await tab.context().close();
});

test("A1: the first message's request sent again after a restart is answered settled: no second turn, no second tool run", async ({
  browser,
}) => {
  const mark = `a1${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `E2E-TOOL-${mark}`);
  await replyShown(tab);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  const id = conversationIdOf(tab);
  await expect.poll(async () => (await counts(mark)).sideEffects, { timeout: 30_000 }).toBe(1);
  const first = await startedOnce(posts, `E2E-TOOL-${mark}`);
  const before = await counts(mark);

  await restartConsole();
  const { token } = await session(tab);
  // A Console just started answers 503 SERVER_NOT_READY for a moment; the page retries the same way.
  let again = await sendAgain(tab, token, first);
  for (let i = 0; i < 60 && again.status() === 503; i += 1) {
    await tab.waitForTimeout(1000);
    again = await sendAgain(tab, token, first);
  }
  expect(again.status()).toBe(200);
  const json = await again.json();
  expect(json.status).toBe('settled');
  expect(json.conversationId).toBe(id);
  await tab.waitForTimeout(5000);
  expect(await counts(mark)).toEqual(before);
  await tab.context().close();
});

test('D1: when the saved-conversation lookup fails, a first message is refused with 503 and nothing starts', async ({
  browser,
}) => {
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `D1-TEMPLATE-${run}`);
  await replyShown(tab);
  const template = await startedOnce(posts, `D1-TEMPLATE-${run}`);
  const body = {
    ...template.body,
    text: `D1-REFUSED-${run}`,
    clientRequestId: `d1-${run}-request`,
    messageId: `d1-${run}-message`,
  };
  const before = await counts();

  await conversationsLookupFails(true);
  try {
    const { token } = await session(tab);
    const refused = await sendAgain(tab, token, template, body);
    expect(refused.status()).toBe(503);
    const answer = await refused.json();
    expect(answer.code).toBe('SERVER_NOT_READY');
    // The lookup's own refusal, not the Console's start-up one.
    expect(answer.error).toBe('The conversation could not be checked. Please retry shortly.');
    await tab.waitForTimeout(4000);
    const now = await counts();
    expect(now.gatewayChat).toBe(before.gatewayChat);
    expect(now.modelCalls).toBe(before.modelCalls);
  } finally {
    await conversationsLookupFails(false);
  }
  await tab.context().close();
});

test("C1: every stream request fails until the last retry: the new chat's saved reply is shown, and nothing is resent", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await control('POST', '/__control/latency', { ms: 0 });
  try {
    const tab = await login(browser, 'admin');
    const posts = watchPosts(tab);
    await openChatFromSetup(tab);
    let reachable = false;
    await tab.route('**/api/agents/chat/stream/**', async (route: Route) => {
      if (reachable) {
        await route.continue();
        return;
      }
      await route.abort('connectionfailed');
    });
    const marker = `C1-CEILING-${run}`;
    await send(tab, marker);

    const started = (await startedOnce(posts, marker)).conversationId as string;
    // Five retries (1, 2, 4, 8 and 16 s), then the status read settles the turn from what was saved.
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 90_000,
    });
    await expect(tab.getByText(marker, { exact: true }).last()).toBeVisible();
    // Kept in the sidebar: as many rows as the server lists, this conversation among them.
    const { token } = await session(tab);
    const listed = await tab.request.get('/api/convos?limit=100', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ids = ((await listed.json()).conversations ?? []).map(
      (c: { conversationId: string }) => c.conversationId,
    );
    expect(ids).toContain(started);
    await expect
      .poll(() => tab.getByTestId('convo-item').count(), { timeout: 15_000 })
      .toBe(ids.length);
    reachable = true;

    // The router stays on /c/new after the ceiling's read-back (as upstream's), so the turn shows there.
    const after = await backThenForward(tab, posts);
    expect(after).toEqual([]);
    await replyShown(tab);
    await tab.context().close();
  } finally {
    await control('POST', '/__control/latency', {});
  }
});

test('ST1: Stop while the reply streams, then Back and Forward: nothing is sent', async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 6000 });
  try {
    const tab = await login(browser, 'admin');
    const posts = watchPosts(tab);
    await openChatFromSetup(tab);
    await send(tab, `ST1-STOP-${run}`);
    const stop = tab.getByTestId('stop-generation-button');
    await expect(stop).toBeVisible({ timeout: 20_000 });
    await stop.click();
    await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 30_000 });
    await tab.waitForTimeout(2000);
    await startedOnce(posts, `ST1-STOP-${run}`);

    const after = await backThenForward(tab, posts);
    expect(after).toEqual([]);
    await tab.context().close();
  } finally {
    await control('POST', '/__control/latency', {});
  }
});

test('E1: a follow-up whose model call fails, then Back and Forward: nothing is sent', async ({
  browser,
}) => {
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `E1-FIRST-${run}`);
  await replyShown(tab);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  await control('POST', '/__control/model-fail', { on: true });
  try {
    await send(tab, `E1-FAILS-${run}`);
    await expect.poll(() => sentWith(posts, `E1-FAILS-${run}`).length, { timeout: 30_000 }).toBe(1);
    await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 60_000 });
    await tab.waitForTimeout(3000);
  } finally {
    await control('POST', '/__control/model-fail', { on: false });
  }
  const gateway = (await counts()).gatewayChat;

  const after = await backThenForward(tab, posts, `E1-FIRST-${run}`);
  expect(after).toEqual([]);
  expect((await counts()).gatewayChat).toBe(gateway);
  await tab.context().close();
});

test('N4: a first turn whose stream answers 404, then Back and Forward: nothing is sent', async ({
  browser,
}) => {
  await control('POST', '/__control/latency', { ms: 0 });
  try {
    const tab = await login(browser, 'admin');
    const posts = watchPosts(tab);
    const streams = watchStreams(tab);
    await openChatFromSetup(tab);
    let held = true;
    // The page's stream request waits until the server says the job is over, so it answers 404.
    await tab.route('**/api/agents/chat/stream/**', async (route: Route, request: Request) => {
      if (!held) {
        await route.continue();
        return;
      }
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
    await send(tab, `N4-FAST-${run}`);
    await expect.poll(() => streams.map((s) => s.status), { timeout: 30_000 }).toContain(404);
    await tab.waitForTimeout(2000);
    held = false;
    await startedOnce(posts, `N4-FAST-${run}`);

    const after = await backThenForward(tab, posts);
    expect(after).toEqual([]);
    await tab.context().close();
  } finally {
    await control('POST', '/__control/latency', {});
  }
});

/** Waits, inside a route, until the server says the job for this stream request is over. */
async function untilJobOver(tab: Page, request: Request) {
  const id = new URL(request.url()).pathname.split('/').pop() as string;
  const { token } = await session(tab);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const status = await tab.request.get(`/api/agents/chat/status/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await status.json().catch(() => ({}));
    if (status.status() === 200 && json.active === false) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('E2: a follow-up whose stream answers with a server-sent error event, then Back and Forward: nothing is sent', async ({
  browser,
}) => {
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  await send(tab, `E2-FIRST-${run}`);
  await replyShown(tab);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  let armed = true;
  // The follow-up's stream request gets a server-sent error event, once its job is over.
  await tab.route('**/api/agents/chat/stream/**', async (route: Route, request: Request) => {
    if (!armed) {
      await route.continue();
      return;
    }
    armed = false;
    await untilJobOver(tab, request);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: `event: error\ndata: ${JSON.stringify({ text: `E2-FORCED-ERROR-${run}` })}\n\n`,
    });
  });
  await send(tab, `E2-NEXT-${run}`);
  await startedOnce(posts, `E2-NEXT-${run}`);
  // The page shows the error card for the turn.
  await expect(tab.getByRole('alert').last()).toBeVisible({ timeout: 30_000 });
  await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 30_000 });
  await tab.waitForTimeout(2000);
  const gateway = (await counts()).gatewayChat;

  const after = await backThenForward(tab, posts, `E2-FIRST-${run}`);
  expect(after).toEqual([]);
  expect((await counts()).gatewayChat).toBe(gateway);
  await tab.context().close();
});

test("D2: a first message whose derived conversation is another user's gets chat start's access refusal, and nothing starts", async ({
  browser,
}) => {
  const holder = await login(browser, 'admin');
  const holderId = (await session(holder)).id;
  await holder.context().close();

  const tab = await login(browser, 'two');
  const posts = watchPosts(tab);
  await tab.goto(LINK);
  await expect(tab.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  await send(tab, `D2-TEMPLATE-${run}`);
  await replyShown(tab);
  const template = await startedOnce(posts, `D2-TEMPLATE-${run}`);
  const { id: callerId, token } = await session(tab);
  const clientRequestId = `d2-${run}-request`;
  const conversationId = uuidv5(`${callerId}:${clientRequestId}`, NEW_CONVERSATION_NAMESPACE);

  // Another user's conversation under the id this request derives.
  const { MongoClient } = await import('mongodb');
  const client = await MongoClient.connect(mongo?.getUri() as string);
  try {
    const conversations = client.db(DB_NAME).collection('conversations');
    await conversations.insertOne({
      conversationId,
      user: holderId,
      title: `D2-HELD-${run}`,
      endpoint: 'MindStone',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const before = JSON.stringify(await conversations.findOne({ conversationId, user: holderId }));
    const countsBefore = await counts();

    const answer = await sendAgain(tab, token, template, {
      ...template.body,
      text: `D2-REFUSED-${run}`,
      clientRequestId,
      messageId: `d2-${run}-message`,
    });
    const text = await answer.text();
    expect(text).toContain('User not authorized for this conversation');
    expect(text).not.toContain('"status":"settled"');
    expect(text).not.toContain('"status":"started"');
    expect(text).not.toContain(`D2-HELD-${run}`);

    await tab.waitForTimeout(4000);
    const countsAfter = await counts();
    expect(countsAfter.gatewayChat).toBe(countsBefore.gatewayChat);
    expect(countsAfter.modelCalls).toBe(countsBefore.modelCalls);
    expect(JSON.stringify(await conversations.findOne({ conversationId, user: holderId }))).toBe(
      before,
    );
    expect(await conversations.findOne({ conversationId, user: callerId })).toBeNull();
  } finally {
    await client.close();
  }
  await tab.context().close();
});

type Saved = { messageId: string; parentMessageId?: string; user: boolean; text?: string };

/** A conversation's saved messages, read through the Console's API as the page's user. */
async function savedMessages(tab: Page, id: string): Promise<Saved[]> {
  const { token } = await session(tab);
  const response = await tab.request.get(`/api/messages/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status()).toBe(200);
  const list = (await response.json()) as Array<{
    messageId: string;
    parentMessageId?: string;
    isCreatedByUser?: boolean;
    text?: string;
  }>;
  return list.map((m) => ({
    messageId: m.messageId,
    parentMessageId: m.parentMessageId,
    user: m.isCreatedByUser === true,
    text: m.text,
  }));
}

/** Waits until the user message `text` has a saved reply; returns the conversation's saved messages. */
async function replySaved(tab: Page, id: string, text: string) {
  let saved: Saved[] = [];
  await expect
    .poll(
      async () => {
        saved = await savedMessages(tab, id);
        const asked = saved.find((m) => m.user && m.text === text);
        return asked != null && saved.some((m) => !m.user && m.parentMessageId === asked.messageId);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return saved;
}

/** Each saved message once, as "u:<id>" or "a:<id>", in a fixed order. */
const savedIds = (saved: Saved[]) => saved.map((m) => `${m.user ? 'u' : 'a'}:${m.messageId}`).sort();

/** A turn that runs the tool for `mark`: started once, the tool ran once, its reply saved, the page idle. */
async function toolTurn(tab: Page, posts: Post[], mark: string) {
  const text = `E2E-TOOL-${mark}`;
  await send(tab, text);
  await startedOnce(posts, text);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  const id = conversationIdOf(tab);
  await expect.poll(async () => (await counts(mark)).sideEffects, { timeout: 30_000 }).toBe(1);
  await replySaved(tab, id, text);
  await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 30_000 });
  return id;
}

/** An in-app move (the router hears the popstate), with no reload. */
async function moveInApp(tab: Page, to: string) {
  await tab.evaluate((dest) => {
    window.history.pushState({}, '', dest);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, to);
}

/** On Settings, with the chat view gone. */
async function onSettings(tab: Page) {
  await tab.waitForURL(/\/mindstone$/);
  await expect(tab.getByTestId('text-input')).toHaveCount(0);
}

/** Back on the conversation, with the chat view mounted again and its reply shown. */
async function onConversation(tab: Page, id: string) {
  await tab.waitForURL(new RegExp(`/c/${id}$`));
  await expect(tab.getByTestId('text-input')).toBeVisible();
  await replyShown(tab);
}

type Reopen = 'back' | 'pushState' | 'backForwardBack';

/**
 * Leaves the conversation in-app for Settings, returns to it by `how`, then sends the probe that closes the window.
 * Checks the window: no chat request but the probe's, no gateway chat request but the probe's, the tool's line
 * count unchanged, and the saved messages unchanged but for the probe and its reply.
 */
async function reopenSendsNothing(
  tab: Page,
  posts: Post[],
  id: string,
  mark: string,
  how: Reopen,
  row: string,
) {
  const before = await counts(mark);
  const savedBefore = await savedMessages(tab, id);
  const postsBefore = posts.length;

  await moveInApp(tab, '/mindstone');
  await onSettings(tab);
  if (how === 'pushState') {
    await moveInApp(tab, `/c/${id}`);
  } else {
    await tab.goBack();
  }
  await onConversation(tab, id);
  if (how === 'backForwardBack') {
    await tab.goForward();
    await onSettings(tab);
    await tab.goBack();
    await onConversation(tab, id);
  }

  // The probe closes the window: it is sent only once the page is idle on the conversation again.
  await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 60_000 });
  const atProbe = await counts(mark);
  const savedAtProbe = await savedMessages(tab, id);
  const probe = `${row}-PROBE-${run}`;
  await send(tab, probe);
  const probePost = await startedOnce(posts, probe);
  expect(probePost.conversationId).toBe(id);
  const savedAfter = await replySaved(tab, id, probe);
  const after = await counts(mark);

  const inWindow = posts
    .slice(postsBefore)
    .filter((p) => p.body.text !== probe)
    .map((p) => ({
      text: p.body.text,
      parentMessageId: p.body.parentMessageId,
      answer: p.answer,
    }));
  const known = new Set(savedBefore.map((m) => m.messageId));
  const added = savedAfter.filter((m) => !known.has(m.messageId));
  console.log(
    `[reopen] ${row} ${how}: posts=${inWindow.length} ${JSON.stringify(inWindow)} ` +
      `gwChat ${before.gatewayChat}->${atProbe.gatewayChat}->${after.gatewayChat} ` +
      `model ${before.modelCalls}->${atProbe.modelCalls}->${after.modelCalls} ` +
      `tool ${before.sideEffects}->${atProbe.sideEffects}->${after.sideEffects} ` +
      `saved ${savedBefore.length}->${savedAtProbe.length}->${savedAfter.length} ` +
      `added ${JSON.stringify(added.map((m) => `${m.user ? 'u' : 'a'}:${m.text?.slice(0, 40)}`))}`,
  );

  expect(inWindow).toEqual([]);
  expect(atProbe.gatewayChat).toBe(before.gatewayChat);
  expect(after.gatewayChat).toBe(before.gatewayChat + 1);
  expect(atProbe.sideEffects).toBe(before.sideEffects);
  expect(after.sideEffects).toBe(before.sideEffects);
  expect(savedIds(savedAtProbe)).toEqual(savedIds(savedBefore));
  // Added since the leave: the probe and its reply, and nothing else.
  const addedAsked = added.filter((m) => m.user);
  expect(addedAsked.map((m) => m.text)).toEqual([probe]);
  expect(added.filter((m) => !m.user).map((m) => m.parentMessageId)).toEqual([
    addedAsked[0].messageId,
  ]);
}

test('R1: a tool turn, then in-app to Settings and Back: nothing is sent again', async ({
  browser,
}) => {
  const mark = `r1${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  const id = await toolTurn(tab, posts, mark);
  await reopenSendsNothing(tab, posts, id, mark, 'back', 'R1');
  await tab.context().close();
});

test("R2: a tool turn, then in-app to Settings and an in-app move to the conversation's address: nothing is sent again", async ({
  browser,
}) => {
  const mark = `r2${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  const id = await toolTurn(tab, posts, mark);
  await reopenSendsNothing(tab, posts, id, mark, 'pushState', 'R2');
  await tab.context().close();
});

test('R3: a tool turn, then in-app to Settings, Back, Forward and Back: nothing is sent again', async ({
  browser,
}) => {
  const mark = `r3${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  const id = await toolTurn(tab, posts, mark);
  await reopenSendsNothing(tab, posts, id, mark, 'backForwardBack', 'R3');
  await tab.context().close();
});

test('R4: a tool turn, a Console restart without Redis, then in-app to Settings and Back: nothing is sent again', async ({
  browser,
}) => {
  const mark = `r4${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  const id = await toolTurn(tab, posts, mark);
  await restartConsole();
  await reopenSendsNothing(tab, posts, id, mark, 'back', 'R4');
  await tab.context().close();
});

test('R5: a follow-up that runs the tool, a Console restart without Redis, then in-app to Settings and Back: nothing is sent again', async ({
  browser,
}) => {
  const mark = `r5${run}`;
  const tab = await login(browser, 'admin');
  const posts = watchPosts(tab);
  await openChatFromSetup(tab);
  const first = `R5-FIRST-${run}`;
  await send(tab, first);
  await startedOnce(posts, first);
  await tab.waitForURL(/\/c\/[0-9a-f-]{36}/);
  const id = conversationIdOf(tab);
  await replySaved(tab, id, first);
  await expect(tab.getByTestId('send-button')).toBeVisible({ timeout: 30_000 });
  expect(await toolTurn(tab, posts, mark)).toBe(id);
  const followUp = sentWith(posts, `E2E-TOOL-${mark}`)[0];
  expect(followUp.body.parentMessageId).not.toBe(Constants.NO_PARENT);
  await restartConsole();
  await reopenSendsNothing(tab, posts, id, mark, 'back', 'R5');
  await tab.context().close();
});
