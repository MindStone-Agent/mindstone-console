/**
 * An open tab whose session's account changes loads fresh as the account now signed in (real gateway, real
 * server). User one works in a tab; User two then signs in in the same browser, so the session cookie is his.
 * The tab's next refresh answers for User two. The only stand-in is one 401, once, on one request; the refresh
 * and everything after it are the server's own. `SESSION_EXPIRY=45000` runs the early-refresh row (P2) alone.
 *
 * Every `/api/` request is recorded with the user its token belongs to. A fresh load is seen when the tab's next
 * document starts: its first request carries no token at all.
 */
import { expect, test } from '@playwright/test';
import { LocalStorageKeys, LOCAL_STORAGE_KEYS_NOT_PER_USER } from 'librechat-data-provider';
import type { APIRequestContext, BrowserContext, Page, Request, TestInfo } from '@playwright/test';
import { PASSWORD, PEOPLE, login, needsRealGateway, registerPeople, session } from './real';

needsRealGateway();

const SHORT_EXPIRY = Number(process.env.SESSION_EXPIRY || 0) > 0;
const CHAT_SEND = /\/api\/agents\/chat\/(?!abort|resume|steer|active|status|stream)[^/?]+$/;
/** The keys, and key prefixes, one account's own state is kept under in localStorage: every
 * `LocalStorageKeys` value except the ones the code lists as not per user. */
const PER_USER_KEYS = (Object.values(LocalStorageKeys) as string[]).filter(
  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),
);
const isPerUserKey = (key: string) => PER_USER_KEYS.some((prefix) => key.startsWith(prefix));

/** Whether `text` holds `marker` as written or base64 encoded (drafts are kept encoded). */
function holds(text: string, marker: string) {
  return text.includes(marker) || text.includes(Buffer.from(marker).toString('base64'));
}

type Seen = { t: number; method: string; url: string; as: string; type: string; body: string };

let ids = { one: '', two: '' };

function tokenUser(authorization: string | undefined): string {
  if (!authorization?.startsWith('Bearer ')) return 'none';
  try {
    const payload = JSON.parse(
      Buffer.from(authorization.slice(7).split('.')[1], 'base64url').toString('utf8'),
    ) as { id?: string };
    return String(payload.id ?? '?');
  } catch {
    return 'bad';
  }
}

function who(as: string) {
  if (as === ids.one) return 'ONE';
  if (as === ids.two) return 'TWO';
  return as;
}

/** Records every `/api/` request the context's pages make, with its token's user. */
function record(context: BrowserContext) {
  const start = Date.now();
  const seen: Seen[] = [];
  context.on('request', (r: Request) => {
    const url = r.url();
    if (!/\/api\//.test(url)) return;
    seen.push({
      t: Date.now() - start,
      method: r.method(),
      url: url.replace(/^https?:\/\/[^/]+/, ''),
      as: who(tokenUser(r.headers()['authorization'])),
      type: r.resourceType(),
      body: r.postData() ?? '',
    });
  });
  return seen;
}

/** The requests after `from`, up to the next document's first request (one with no token), when there is one. */
function beforeFreshLoad(seen: Seen[], from: number) {
  const after = seen.slice(from);
  const fresh = after.findIndex((s) => s.as === 'none');
  return fresh === -1 ? after : after.slice(0, fresh);
}

async function signInForm(page: Page, person: 'one' | 'two') {
  await page.goto('/login');
  await page.fill('#email', PEOPLE[person].email);
  await page.fill('#password', PASSWORD);
  await page.click('[data-testid="login-button"]');
  await page.waitForURL(/\/c\//, { timeout: 60_000 });
  await page.getByTestId('text-input').waitFor();
}

async function send(page: Page, text: string) {
  await page.getByTestId('text-input').fill(text);
  await page.getByTestId('send-button').click();
}

/** User two signs in in the same browser (as another tab would): the session cookie is now his. */
async function twoSignsInHere(context: BrowserContext) {
  const two = await context.request.post('/api/auth/login', {
    data: { email: PEOPLE.two.email, password: PASSWORD },
  });
  expect(two.status()).toBe(200);
}

/** One 401, once, on the first request `match` accepts; everything else goes to the server. */
async function one401(page: Page, match: (r: Request) => boolean) {
  const state = { fired: '' };
  await page.route(
    (url) => /\/api\//.test(url.pathname) && !/\/api\/auth\//.test(url.pathname),
    async (route) => {
      const r = route.request();
      if (!state.fired && match(r)) {
        state.fired = `${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: '{"message":"Unauthorized"}',
        });
        return;
      }
      await route.fallback();
    },
  );
  return state;
}

const isChatSend = (r: Request) =>
  r.method() === 'POST' && CHAT_SEND.test(new URL(r.url()).pathname);
const isAxiosGet = (r: Request) => r.method() === 'GET' && r.resourceType() === 'xhr';

/** Marks the page's current document; the mark is gone once the page has loaded fresh. */
async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
  });
}
async function sameDocument(page: Page) {
  return page
    .evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true)
    .catch(() => false);
}

async function loadedFresh(page: Page, seen: Seen[], from: number) {
  await expect
    .poll(
      async () =>
        seen.slice(from).some((s) => s.as === 'none') &&
        /\/c\/new$/.test(new URL(page.url()).pathname) &&
        !(await sameDocument(page)),
      { timeout: 30_000, intervals: [500] },
    )
    .toBe(true);
  await page.getByTestId('text-input').waitFor();
}

/** What an account holds, read through a fresh sign-in that shares no cookies with the browser. */
async function history(
  playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } },
  baseURL: string,
  person: 'one' | 'two',
) {
  const ctx = await playwright.request.newContext({ baseURL });
  const res = await ctx.post('/api/auth/login', {
    data: { email: PEOPLE[person].email, password: PASSWORD },
  });
  expect(res.status()).toBe(200);
  const { token } = (await res.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  const list = (await (await ctx.get('/api/convos?limit=100', { headers })).json()) as {
    conversations?: Array<{ conversationId: string }>;
  };
  let text = '';
  for (const c of list.conversations ?? []) {
    text += await (await ctx.get(`/api/messages/${c.conversationId}`, { headers })).text();
  }
  await ctx.dispose();
  return text;
}

async function attach(testInfo: TestInfo, seen: Seen[]) {
  await testInfo.attach('requests', {
    body: seen.map((s) => `${s.t} ${s.method} ${s.url} as=${s.as} ${s.type}`).join('\n'),
    contentType: 'text/plain',
  });
}

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  const a = await login(browser, 'one');
  const b = await login(browser, 'two');
  ids = { one: (await session(a)).id, two: (await session(b)).id };
  await a.context().close();
  await b.context().close();
});

test.describe('the default token life', () => {
  test.skip(SHORT_EXPIRY, 'runs with the default SESSION_EXPIRY');

  test('control: a refresh for the same account keeps the tab, and the request is sent again and answered', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await markDocument(page);
    const answers: Array<{ as: string; status: number }> = [];
    page.on('response', (r) => {
      if (isChatSend(r.request())) {
        answers.push({
          as: who(tokenUser(r.request().headers()['authorization'])),
          status: r.status(),
        });
      }
    });
    const from = seen.length;
    const stub = await one401(page, isChatSend);
    await send(page, 'CONTROL-ONE-TEXT');
    await expect.poll(() => answers.some((a) => a.status === 200), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3_000);
    await attach(testInfo, seen);

    expect(stub.fired).toMatch(/^POST /);
    expect(answers).toEqual([
      { as: 'ONE', status: 401 },
      { as: 'ONE', status: 200 },
    ]);
    expect(seen.slice(from).filter((s) => s.as === 'none')).toEqual([]);
    expect(await sameDocument(page)).toBe(true);
    await context.close();
  });

  test('P1: after a 401, a refresh for another account sends nothing again and the tab loads fresh', async ({
    browser,
    playwright,
    baseURL,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await send(page, 'P1-ONE-FIRST-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    const stub = await one401(page, isChatSend);
    await send(page, 'P1-ONE-SECOND-TEXT');
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(2_000);
    await attach(testInfo, seen);

    expect(stub.fired).toMatch(/^POST /);
    const sendsAsTwo = seen
      .slice(from)
      .filter((s) => s.method === 'POST' && CHAT_SEND.test(s.url) && s.as === 'TWO');
    expect(sendsAsTwo).toEqual([]);
    expect(await history(playwright, baseURL as string, 'two')).not.toContain('P1-ONE-SECOND-TEXT');
    await loadedFresh(page, seen, from);
    await context.close();
  });

  test('reverse read: after the change, the tab loads fresh before it reads the model names or a plan', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await send(page, 'REVERSE-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const oneConvo = page.url().split('/c/')[1];
    await page.waitForTimeout(3_000);
    await page
      .locator(
        '[data-testid="new-chat-button"]:visible, [data-testid="header-new-chat-button"]:visible',
      )
      .first()
      .click({ timeout: 10_000 });
    await page.waitForURL(/\/c\/new$/, { timeout: 30_000 });
    await page.waitForTimeout(2_000);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    const stub = await one401(page, isAxiosGet);
    // She opens her conversation again (its messages and plan) and the model menu (the names).
    await page.evaluate((id) => {
      window.history.pushState({}, '', `/c/${id}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, oneConvo);
    await page.waitForTimeout(3_000);
    await page
      .getByTestId('model-selector-button')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    await page.waitForTimeout(3_000);
    await page.keyboard.press('Escape').catch(() => undefined);
    await loadedFresh(page, seen, from).catch(() => undefined);
    await attach(testInfo, seen);

    expect(stub.fired).toMatch(/^GET /);
    const shownAsOne = beforeFreshLoad(seen, from);
    expect(
      shownAsOne.filter(
        (s) => s.as === 'TWO' && /mindstone-model-names|mindstone-plan/.test(s.url),
      ),
    ).toEqual([]);
    expect(shownAsOne.filter((s) => s.as === 'TWO')).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });

  test('late 401: a 401 that arrives while the tab loads fresh does not send it to sign-in, and the tab lands on a new chat', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    const documents: string[] = [];
    page.on('request', (r) => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) {
        documents.push(new URL(r.url()).pathname);
      }
    });
    const visits: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visits.push(new URL(frame.url()).pathname);
    });
    await signInForm(page, 'one');
    await send(page, 'LATE-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const oneConvo = page.url().split('/c/')[1];
    await page.waitForTimeout(3_000);
    await page
      .locator(
        '[data-testid="new-chat-button"]:visible, [data-testid="header-new-chat-button"]:visible',
      )
      .first()
      .click({ timeout: 10_000 });
    await page.waitForURL(/\/c\/new$/, { timeout: 30_000 });
    await page.waitForTimeout(2_000);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    const visitsFrom = visits.length;
    const documentsFrom = documents.length;
    // The fresh load's document is held until the late answers below have been handled.
    let documentStarted!: () => void;
    const started = new Promise<void>((resolve) => (documentStarted = resolve));
    let releaseDocument!: () => void;
    const released = new Promise<void>((resolve) => (releaseDocument = resolve));
    await page.route(
      (url) => /\/c\/new$/.test(url.pathname),
      async (route) => {
        if (!route.request().isNavigationRequest()) {
          await route.fallback();
          return;
        }
        documentStarted();
        await released;
        await route.fallback().catch(() => undefined);
      },
    );
    // The first GET answers 401 at once, which starts the refresh (for User two). Every other GET
    // already sent is held, and answers 401 only once the fresh load's document has been requested.
    const stub = { first: '', late: [] as string[], released: false };
    await page.route(
      (url) => /\/api\//.test(url.pathname) && !/\/api\/auth\//.test(url.pathname),
      async (route) => {
        const r = route.request();
        if (stub.released || !isAxiosGet(r)) {
          await route.fallback();
          return;
        }
        const what = `${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`;
        if (stub.first) {
          await started;
          stub.late.push(what);
        } else {
          stub.first = what;
        }
        await route
          .fulfill({
            status: 401,
            contentType: 'application/json',
            body: '{"message":"Unauthorized"}',
          })
          .catch(() => undefined);
      },
    );
    // She opens her conversation again, so its requests go out together.
    await page.evaluate((id) => {
      window.history.pushState({}, '', `/c/${id}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, oneConvo);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([started, new Promise((resolve) => (timer = setTimeout(resolve, 30_000)))]);
    clearTimeout(timer);
    // A timer here, not the page's: the page's own waits hold while its navigation is held.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    stub.released = true;
    releaseDocument();
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(3_000);
    await attach(testInfo, seen);

    expect(stub.first).toMatch(/^GET /);
    expect(stub.late.length).toBeGreaterThan(0);
    expect(documents.slice(documentsFrom).filter((p) => /\/login$/.test(p))).toEqual([]);
    expect(visits.slice(visitsFrom).filter((p) => /\/login$/.test(p))).toEqual([]);
    expect(seen.slice(from).filter((s) => s.as === 'TWO' && s.url.includes(oneConvo))).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });

  test("text: after the change, the tab's typed text is sent only by the tab that loads fresh", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await send(page, 'TEXT-ONE-FIRST');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await page.waitForTimeout(3_000);

    await twoSignsInHere(context);
    const from = seen.length;
    await one401(page, isChatSend);
    await send(page, 'TEXT-ONE-SECOND');
    await page.waitForTimeout(8_000);
    await attach(testInfo, seen);

    expect(seen.length).toBeGreaterThan(from);
    const carrying = seen.filter(
      (s) => s.as === 'TWO' && /TEXT-ONE-(FIRST|SECOND)/.test(`${s.url} ${s.body}`),
    );
    expect(carrying).toEqual([]);
    await context.close();
  });

  test('storage: the fresh load starts with no chat setup or draft from before the change', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    // The localStorage each document starts from, read before the app runs.
    await page.addInitScript(() => {
      (window as unknown as { __storageAtLoad?: string }).__storageAtLoad = JSON.stringify(
        Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
      );
    });
    await signInForm(page, 'one');
    await page.goto(
      '/c/new?endpoint=MindStone&model=mindstone/analyst&promptPrefix=STORAGE-ONE-PREFIX',
    );
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(3_000);
    await send(page, 'STORAGE-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    await page.getByTestId('text-input').fill('STORAGE-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    const hers = await page.evaluate(() =>
      Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k) ?? ''])),
    );
    const herKeys = Object.keys(hers).filter((k) => /^(lastConversationSetup|textDraft_)/.test(k));
    // Her setup and her draft are both kept, before the change.
    expect(holds(Object.values(hers).join('\n'), 'STORAGE-ONE-PREFIX')).toBe(true);
    expect(holds(Object.values(hers).join('\n'), 'STORAGE-ONE-DRAFT')).toBe(true);
    expect(herKeys.length).toBeGreaterThan(0);
    // Every other key kept for one account, as itself and as a prefix (the way per-conversation keys
    // are written). The mark is a JSON string, so the app can still parse a key it reads.
    await page.evaluate((keys) => {
      const mark = JSON.stringify('STORAGE-ONE-MARK');
      for (const key of keys) {
        localStorage.setItem(key, localStorage.getItem(key) ?? mark);
        localStorage.setItem(`${key}row`, mark);
      }
    }, PER_USER_KEYS);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    await one401(page, isAxiosGet);
    await loadedFresh(page, seen, from);
    const atLoad = JSON.parse(
      await page.evaluate(
        () => (window as unknown as { __storageAtLoad?: string }).__storageAtLoad ?? '{}',
      ),
    ) as Record<string, string>;
    const shown = await page.getByTestId('text-input').inputValue();

    const sent = seen.length;
    await send(page, 'STORAGE-TWO-TEXT');
    await expect
      .poll(() => seen.slice(sent).some((s) => s.method === 'POST' && CHAT_SEND.test(s.url)), {
        timeout: 30_000,
      })
      .toBe(true);
    await attach(testInfo, seen);
    const first = seen
      .slice(sent)
      .find((s) => s.method === 'POST' && CHAT_SEND.test(s.url)) as Seen;

    expect(PER_USER_KEYS.length).toBeGreaterThan(0);
    expect(Object.keys(atLoad).filter(isPerUserKey)).toEqual([]);
    expect(holds(JSON.stringify(atLoad), 'STORAGE-ONE-MARK')).toBe(false);
    expect(holds(JSON.stringify(atLoad), 'STORAGE-ONE-PREFIX')).toBe(false);
    expect(holds(JSON.stringify(atLoad), 'STORAGE-ONE-DRAFT')).toBe(false);
    expect(shown).not.toContain('STORAGE-ONE-DRAFT');
    expect(first.as).toBe('TWO');
    expect(first.body).toContain('STORAGE-TWO-TEXT');
    expect(holds(first.body, 'STORAGE-ONE-PREFIX')).toBe(false);
    expect(holds(first.body, 'STORAGE-ONE-DRAFT')).toBe(false);
    await context.close();
  });
});

test.describe('a short token life', () => {
  test.skip(!SHORT_EXPIRY, 'runs with SESSION_EXPIRY=45000');

  test('P2: an early refresh for another account sends the waiting message nowhere, and the tab loads fresh', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await page.goto('/c/new?endpoint=MindStone&model=mindstone/analyst&promptPrefix=P2-ONE-PREFIX');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(3_000);
    await send(page, 'P2-ONE-FIRST-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    await send(page, 'P2-ONE-SECOND-TEXT');
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(2_000);
    await attach(testInfo, seen);

    expect(seen.slice(0, from).some((s) => s.url.startsWith('/api/auth/refresh'))).toBe(true);
    const carrying = seen.filter((s) => s.as === 'TWO' && s.body.includes('P2-ONE-SECOND-TEXT'));
    expect(carrying).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });
});
