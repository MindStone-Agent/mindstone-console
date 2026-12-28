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

/** The sessionStorage each document starts from, read before the app runs. */
async function readSessionAtLoad(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __sessionAtLoad?: string }).__sessionAtLoad = JSON.stringify({
      ...sessionStorage,
    });
  });
}
async function sessionAtLoad(page: Page) {
  return JSON.parse(
    await page.evaluate(
      () => (window as unknown as { __sessionAtLoad?: string }).__sessionAtLoad ?? '{}',
    ),
  ) as Record<string, string>;
}

/** The main frame's visits (path and query), same-document ones included. */
function watchVisits(page: Page) {
  const visits: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      const url = new URL(frame.url());
      visits.push(`${url.pathname}${url.search}`);
    }
  });
  return visits;
}

/** Holds the fresh load's `/c/new` document until `release()`; says whether its request failed. */
async function holdFreshDocument(page: Page) {
  let documentStarted!: () => void;
  const started = new Promise<void>((resolve) => (documentStarted = resolve));
  let releaseDocument!: () => void;
  const released = new Promise<void>((resolve) => (releaseDocument = resolve));
  const state = { started: false, failed: false, documents: 0 };
  page.on('requestfailed', (r) => {
    if (r.isNavigationRequest() && /\/c\/new$/.test(new URL(r.url()).pathname)) {
      state.failed = true;
    }
  });
  await page.route(
    (url) => /\/c\/new$/.test(url.pathname),
    async (route) => {
      if (!route.request().isNavigationRequest()) {
        await route.fallback();
        return;
      }
      state.documents += 1;
      if (state.started) {
        await route.fallback();
        return;
      }
      state.started = true;
      documentStarted();
      await released;
      await route.fallback().catch(() => undefined);
    },
  );
  return {
    state,
    /** Resolves once the fresh load's document has been requested (or after 30 s). */
    async waitStarted() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([started, new Promise((r) => (timer = setTimeout(r, 30_000)))]);
      clearTimeout(timer);
    },
    release: () => releaseDocument(),
  };
}

/** A timer here, not the page's: the page's own waits hold while its navigation is held. */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts the change from the tab: the next axios GET answers 401 and the refresh is the server's. */
async function startChange(page: Page) {
  const stub = await one401(page, isAxiosGet);
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  return stub;
}

type PendingAction =
  | 'sign out'
  | 'router navigate'
  | 'Navigate element'
  | 'history back'
  | 'history go -1';

/**
 * Arms an action the page itself runs once the fresh load has started (the request layer's latch is
 * set), `delayMs` later. Playwright's own page calls wait while the page's navigation is held, so the
 * action is the page's. What it did is read back from the main frame's visits.
 */
async function armPendingAction(page: Page, action: PendingAction, delayMs = 500) {
  await page.evaluate(
    ([what, delay]) => {
      const visible = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
          (el) => el.offsetParent !== null,
        );
      const press = (el: HTMLElement | undefined) => {
        if (!el) return false;
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
          el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
        }
        el.click();
        return true;
      };
      const timer = setInterval(() => {
        const state = (
          window as unknown as { __librechatAuthRecovery?: { freshLoadStarted?: boolean } }
        ).__librechatAuthRecovery;
        if (state?.freshLoadStarted !== true) return;
        clearInterval(timer);
        setTimeout(() => {
          if (what === 'sign out') {
            press(visible('[data-testid="nav-user"]'));
            setTimeout(() => {
              const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              press(items.find((el) => el.textContent?.trim() === 'Log out'));
            }, 300);
          } else if (what === 'router navigate') {
            press(visible('[data-testid="convo-item"] a') ?? visible('[data-testid="convo-item"]'));
          } else if (what === 'history back' || what === 'history go -1') {
            /** Marked in this tab's sessionStorage, which the fresh page inherits, once going back ran. */
            window.addEventListener(
              'popstate',
              () => sessionStorage.setItem('e2e-went-back', '1'),
              {
                once: true,
              },
            );
            if (what === 'history back') {
              window.history.back();
            } else {
              // What the router's `navigate(-1)` calls, as the skill form's Cancel does.
              window.history.go(-1);
            }
          } else {
            window.history.pushState({}, '', '/register');
            window.dispatchEvent(new PopStateEvent('popstate'));
          }
        }, delay);
      }, 5);
    },
    [action, delayMs] as const,
  );
}

/** The write helper's refusals the page logs (`localStorage write refused [bucket]: key`). */
function watchRefusals(page: Page) {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (message.text().startsWith('localStorage write refused')) {
      refused.push(message.text());
    }
  });
  return refused;
}

/** Every localStorage key and value of the page's document. */
async function storageOf(page: Page) {
  return page.evaluate(() =>
    Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k) ?? ''])),
  );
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

  test('user query 401: a 401 on the user query during the change still lands the tab on a new chat', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await readSessionAtLoad(page);
    const visits = watchVisits(page);
    await signInForm(page, 'one');
    await send(page, 'USERQ-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const oneConvo = page.url().split('/c/')[1];
    await page.waitForTimeout(3_000);

    // Her conversation loads again; its user query is held, and answers 401 once User two has signed in.
    let releaseUser!: () => void;
    const userReleased = new Promise<void>((resolve) => (releaseUser = resolve));
    let userHeld!: () => void;
    const held = new Promise<void>((resolve) => (userHeld = resolve));
    const user = { calls: 0 };
    await page.route(
      (url) => url.pathname === '/api/user',
      async (route) => {
        user.calls += 1;
        if (user.calls !== 1) {
          await route.fallback();
          return;
        }
        userHeld();
        await userReleased;
        await route
          .fulfill({
            status: 401,
            contentType: 'application/json',
            body: '{"message":"Unauthorized"}',
          })
          .catch(() => undefined);
      },
    );
    const fresh = await holdFreshDocument(page);
    await page.goto(`/c/${oneConvo}`, { waitUntil: 'commit' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([held, new Promise((resolve) => (timer = setTimeout(resolve, 30_000)))]);
    clearTimeout(timer);
    await twoSignsInHere(context);
    const from = seen.length;
    const visitsFrom = visits.length;
    releaseUser();
    await fresh.waitStarted();
    await pause(2_000);
    fresh.release();
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(4_000);
    await attach(testInfo, seen);
    await testInfo.attach('visits', { body: visits.join('\n'), contentType: 'text/plain' });

    expect(user.calls).toBeGreaterThan(0);
    expect(fresh.state.started).toBe(true);
    // The failed user query sent the old page to sign-in, with the page it was on as its target.
    expect(
      visits
        .slice(visitsFrom)
        .some((v) => v.startsWith('/login?redirect_to=') && v.includes(oneConvo)),
    ).toBe(true);
    expect(Object.keys(await sessionAtLoad(page))).not.toContain('post_login_redirect_to');
    expect(seen.slice(from).filter((s) => s.as === 'TWO' && s.url.includes(oneConvo))).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });

  test('sign-out: signing out while the tab loads fresh still lands it on a new chat', async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await readSessionAtLoad(page);
    const visits = watchVisits(page);
    await signInForm(page, 'one');
    await send(page, 'SIGNOUT-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const oneConvo = page.url().split('/c/')[1];
    await page.waitForTimeout(3_000);
    await markDocument(page);

    await twoSignsInHere(context);
    const from = seen.length;
    const visitsFrom = visits.length;
    const fresh = await holdFreshDocument(page);
    // She signs out while the fresh load's document is on its way.
    await armPendingAction(page, 'sign out', 0);
    const stub = await startChange(page);
    await fresh.waitStarted();
    await pause(3_000);
    const pendingVisits = visits.slice(visitsFrom);
    fresh.release();
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(4_000);
    await attach(testInfo, seen);
    await testInfo.attach('visits', { body: visits.join('\n'), contentType: 'text/plain' });

    expect(stub.fired).toMatch(/^GET /);
    expect(fresh.state.started).toBe(true);
    // The sign-out reached the sign-in page while the load was pending. A logout lands on a plain
    // sign-in page, so it has no target to save; the user query row covers a saved target.
    expect(pendingVisits.some((v) => v.startsWith('/login'))).toBe(true);
    expect(Object.keys(await sessionAtLoad(page))).not.toContain('post_login_redirect_to');
    expect(seen.slice(from).filter((s) => s.as === 'TWO' && s.url.includes(oneConvo))).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });

  /** Whether a navigation inside the page can cancel the fresh load once it has started. */
  for (const kind of [
    'router navigate',
    'Navigate element',
    'timer in the auth-redirect hook',
  ] as const) {
    test(`pending load: a ${kind} while the fresh load is on its way still ends on a new chat`, async ({
      browser,
    }, testInfo) => {
      const context = await browser.newContext();
      const seen = record(context);
      const page = await context.newPage();
      const visits = watchVisits(page);
      await signInForm(page, 'one');
      await send(page, `PENDING-ONE-TEXT-${kind.replace(/\W/g, '')}`);
      await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      await page.waitForTimeout(3_000);
      if (kind === 'router navigate') {
        // A new chat page that lists her conversation in the sidebar, loaded fresh.
        await page.goto('/c/new');
        await page.getByTestId('text-input').waitFor();
        await page.getByTestId('convo-item').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(2_000);
      }
      await markDocument(page);

      await twoSignsInHere(context);
      const from = seen.length;
      const visitsFrom = visits.length;
      const fresh = await holdFreshDocument(page);
      // The sidebar's conversation link navigates with the router; the `/register` route renders
      // `<Navigate to="/login" replace>`; signed out, the chat route's auth-redirect hook navigates
      // after its 300 ms timer.
      await armPendingAction(page, kind === 'timer in the auth-redirect hook' ? 'sign out' : kind);
      await startChange(page);
      await fresh.waitStarted();
      await pause(3_000);
      const pendingVisits = visits.slice(visitsFrom);
      fresh.release();
      await loadedFresh(page, seen, from).catch(() => undefined);
      await attach(testInfo, seen);
      await testInfo.attach('pending visits', {
        body: pendingVisits.join('\n'),
        contentType: 'text/plain',
      });

      expect(fresh.state.started).toBe(true);
      if (kind === 'Navigate element') {
        // The page is moved to `/register` with a `popstate`, which also starts the held load
        // again, so this case shows only that the tab still ends on a new chat; the router navigate
        // case shows a same-document navigation leaves the load alone.
        expect(pendingVisits.some((v) => v.startsWith('/login')) || fresh.state.documents > 1).toBe(
          true,
        );
      } else {
        // The in-page navigation ran while the load was held, and the load was not canceled.
        expect(
          pendingVisits.filter((v) =>
            kind === 'router navigate' ? /^\/c\/[0-9a-f-]{36}$/.test(v) : v.startsWith('/login'),
          ).length,
        ).toBeGreaterThan(0);
        expect(fresh.state.failed).toBe(false);
      }
      await loadedFresh(page, seen, from);
      await context.close();
    });
  }

  /** Going back in the tab's history while the fresh load is on its way: the tab still ends on a
   * new chat. Each pushes a same-document entry first, so going back stays in the page. */
  for (const kind of ['history back', 'history go -1'] as const) {
    test(`pending load: a ${kind} while the fresh load is on its way still ends on a new chat`, async ({
      browser,
    }, testInfo) => {
      const context = await browser.newContext();
      const seen = record(context);
      const page = await context.newPage();
      const visits = watchVisits(page);
      await signInForm(page, 'one');
      await send(page, `PENDING-ONE-TEXT-${kind.replace(/\W/g, '')}`);
      await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      await page.waitForTimeout(3_000);
      await page.evaluate(() => window.history.pushState({}, '', '/c/new?entry=1'));
      await markDocument(page);

      await twoSignsInHere(context);
      const from = seen.length;
      const visitsFrom = visits.length;
      const fresh = await holdFreshDocument(page);
      await armPendingAction(page, kind);
      await startChange(page);
      await fresh.waitStarted();
      await pause(3_000);
      const pendingVisits = visits.slice(visitsFrom);
      fresh.release();
      await loadedFresh(page, seen, from).catch(() => undefined);
      await attach(testInfo, seen);
      await testInfo.attach('pending visits', {
        body: pendingVisits.join('\n'),
        contentType: 'text/plain',
      });
      console.log(
        `PENDING_RESULT ${JSON.stringify({
          kind,
          firstLoadFailed: fresh.state.failed,
          documents: fresh.state.documents,
          pendingVisits,
        })}`,
      );

      expect(fresh.state.started).toBe(true);
      await loadedFresh(page, seen, from);
      // Going back ran while the load was held, and if it canceled the load, a second one started.
      expect(await page.evaluate(() => sessionStorage.getItem('e2e-went-back'))).toBe('1');
      if (fresh.state.failed) {
        expect(fresh.state.documents).toBeGreaterThan(1);
      }
      await context.close();
    });
  }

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
    await page.goto('/c/new?endpoint=MindStone&model=mindstone/analyst');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(3_000);
    await send(page, 'STORAGE-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    await page.getByTestId('text-input').fill('STORAGE-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    // Her chat setup carries custom instructions of her own. A link no longer sets them, so they
    // are written into the setup the page saved, as setting them in the chat would.
    await page.evaluate((key) => {
      const setup = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...setup, promptPrefix: 'STORAGE-ONE-PREFIX' }));
    }, `${LocalStorageKeys.LAST_CONVO_SETUP}_0`);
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
      // The owner key is written only by the app; a mark there would turn its guard on this tab.
      for (const key of keys.filter((k) => k !== 'storageOwner')) {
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
  test("owned: his other tab's chat setup and draft, saved while this tab's fresh load is on its way, survive it", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await page.addInitScript(() => {
      (window as unknown as { __storageAtLoad?: string }).__storageAtLoad = JSON.stringify(
        Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
      );
    });
    await signInForm(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    await page.getByTestId('text-input').fill('OWNED-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    const herTab = await page.evaluate(() => sessionStorage.getItem('librechat-tab-session') ?? '');
    expect(herTab).not.toBe('');
    await markDocument(page);

    // He signs in, and his tab of the app loads as him, so the saved data is his from here.
    await twoSignsInHere(context);
    const his = await context.newPage();
    await his.goto('/c/new');
    await his.getByTestId('text-input').waitFor();
    await his.waitForTimeout(2_000);
    // A draft in one of his conversations, saved before her tab's change arrives.
    await send(his, 'OWNED-TWO-TEXT');
    await his.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await his.waitForTimeout(3_000);
    // Opened again, so the draft is kept under the conversation's own id, not the new chat's.
    await his.reload();
    await his.getByTestId('text-input').waitFor();
    await his.waitForTimeout(2_000);
    await his.getByTestId('text-input').fill('OWNED-TWO-EARLY');
    await his.waitForTimeout(3_000);
    const early = (stored: Record<string, string>) =>
      Object.entries(stored).some(
        ([k, v]) =>
          k.startsWith('textDraft_') && k !== 'textDraft_new' && holds(v, 'OWNED-TWO-EARLY'),
      );
    expect(early(await storageOf(his))).toBe(true);
    const from = seen.length;
    const fresh = await holdFreshDocument(page);
    await startChange(page);
    await fresh.waitStarted();
    // While her tab's fresh load is held, another tab of his opens and saves a chat setup, a draft
    // and its live record; his first tab stays on its conversation, with its draft.
    // A link no longer sets custom instructions, so his setup is marked with a model setting.
    const later = await context.newPage();
    await later.goto('/c/new?endpoint=MindStone&model=mindstone/analyst&temperature=0.4271');
    await later.getByTestId('text-input').waitFor();
    await later.waitForTimeout(2_000);
    await later.getByTestId('text-input').fill('OWNED-TWO-DRAFT');
    await later.waitForTimeout(3_000);
    const hisTab = await later.evaluate(
      () => sessionStorage.getItem('librechat-tab-session') ?? '',
    );
    const pick = (stored: Record<string, string>) => ({
      setup: Object.entries(stored).some(
        ([k, v]) => k.startsWith('lastConversationSetup') && holds(v, '0.4271'),
      ),
      draft: Object.entries(stored).some(
        ([k, v]) => k.startsWith('textDraft_') && holds(v, 'OWNED-TWO-DRAFT'),
      ),
      live: `librechat-live-tab:${hisTab}` in stored,
    });
    const during = pick(await storageOf(his));
    fresh.release();
    await loadedFresh(page, seen, from);
    await page.waitForTimeout(2_000);
    const after = pick(await storageOf(his));
    const atLoad = JSON.parse(
      await page.evaluate(
        () => (window as unknown as { __storageAtLoad?: string }).__storageAtLoad ?? '{}',
      ),
    ) as Record<string, string>;
    await attach(testInfo, seen);

    expect(during).toEqual({ setup: true, draft: true, live: true });
    // All three are there when her tab's fresh page starts, with the draft saved before the change:
    // neither clear in her old page removed them.
    expect(pick(atLoad)).toEqual({ setup: true, draft: true, live: true });
    expect(early(atLoad)).toBe(true);
    expect(early(await storageOf(his))).toBe(true);
    // His draft stays after it. The chat setup is the account's last one, shared by his tabs, and the
    // fresh page, his too, saves its own over it. The live record is a sanity line only: his tab
    // writes it again every 10 s, so a removal of it could be hidden.
    expect({ draft: after.draft, live: after.live }).toEqual({ draft: true, live: true });
    // Nothing her old page wrote is there when the fresh page starts.
    expect(holds(JSON.stringify(atLoad), 'OWNED-ONE-DRAFT')).toBe(false);
    expect(`librechat-live-tab:${herTab}` in atLoad).toBe(false);
    expect(atLoad.storageOwner).toBe(ids.two);
    await context.close();
  });

  test('unowned: with the saved data still hers, the clear before the fresh load runs before the page is left', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const seen = record(context);
    const page = await context.newPage();
    await signInForm(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    await page.getByTestId('text-input').fill('UNOWNED-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    const before = await storageOf(page);
    expect(Object.values(before).some((v) => holds(v, 'UNOWNED-ONE-DRAFT'))).toBe(true);
    expect(before.storageOwner).toBe(ids.one);
    await markDocument(page);

    // The cookie is his, and no page of this browser recorded him as the owner.
    await twoSignsInHere(context);
    const from = seen.length;
    const fresh = await holdFreshDocument(page);
    await startChange(page);
    await fresh.waitStarted();
    await pause(2_000);
    // Read while the old page is still live: no `pagehide` has run yet.
    const reader = await context.newPage();
    await reader.goto('/health');
    const during = await storageOf(reader);
    await reader.close();
    fresh.release();
    await loadedFresh(page, seen, from);

    expect(Object.values(during).some((v) => holds(v, 'UNOWNED-ONE-DRAFT'))).toBe(false);
    expect(Object.keys(during).filter((k) => k.startsWith('textDraft_'))).toEqual([]);
    expect('storageOwner' in during).toBe(false);
    await context.close();
  });

  test("door: once the saved data is his, her old page's new-chat draft and first-pane setup are refused at the write helper", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const refused = watchRefusals(page);
    await signInForm(page, 'one');
    await send(page, 'DOOR-ONE-TEXT');
    await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const herConvo = new URL(page.url()).pathname.split('/').pop() ?? '';
    expect(herConvo).not.toBe('');
    await page.waitForTimeout(3_000);
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    await markDocument(page);

    // He signs in, and his tab of the app loads as him, so the saved data is his from here.
    await twoSignsInHere(context);
    const his = await context.newPage();
    await his.goto('/c/new');
    await his.getByTestId('text-input').waitFor();
    await his.waitForTimeout(2_000);
    await his.getByTestId('text-input').fill('DOOR-TWO-DRAFT');
    await his.waitForTimeout(3_000);
    const DRAFT = `${LocalStorageKeys.TEXT_DRAFT}new`;
    const SETUP = `${LocalStorageKeys.LAST_CONVO_SETUP}_0`;
    const before = await storageOf(his);
    expect(before[LocalStorageKeys.STORAGE_OWNER]).toBe(ids.two);
    expect(holds(before[DRAFT] ?? '', 'DOOR-TWO-DRAFT')).toBe(true);

    // Her old page, still her document with her token, writes both keys: a new-chat draft, and the
    // first pane's setup as she opens her conversation in the app.
    await page.getByTestId('text-input').fill('DOOR-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    // Her one conversation, from her list.
    await page.locator('[data-testid="convo-item"]').first().click({ timeout: 10_000 });
    await page.waitForURL(new RegExp(`/c/${herConvo}$`), { timeout: 30_000 });
    await page.waitForTimeout(3_000);
    expect(await sameDocument(page)).toBe(true);
    const during = await storageOf(his);

    // Both writes reached the helper and were refused there; his values are untouched.
    expect(refused).toEqual(
      expect.arrayContaining([
        `localStorage write refused [owner guard]: ${DRAFT}`,
        `localStorage write refused [owner guard]: ${SETUP}`,
      ]),
    );
    expect(holds(during[DRAFT] ?? '', 'DOOR-TWO-DRAFT')).toBe(true);
    expect(holds(JSON.stringify(during), 'DOOR-ONE-DRAFT')).toBe(false);
    expect(during[SETUP] ?? '').not.toContain(herConvo);

    // Her tab then loads fresh, as him: what his tab wrote is still what is saved.
    const seen = record(context);
    const from = seen.length;
    await startChange(page);
    await loadedFresh(page, seen, from);
    await page.waitForTimeout(2_000);
    const after = await storageOf(his);
    expect(holds(after[DRAFT] ?? '', 'DOOR-TWO-DRAFT')).toBe(true);
    expect(holds(JSON.stringify(after), 'DOOR-ONE-DRAFT')).toBe(false);
    expect(after[SETUP] ?? '').not.toContain(herConvo);
    await context.close();
  });

  test('reload: with no account change, a reload keeps the draft, and no write is refused', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const refused = watchRefusals(page);
    await signInForm(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    await page.getByTestId('text-input').fill('RELOAD-ONE-DRAFT');
    await page.waitForTimeout(3_000);
    await page.reload();
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    const drafts = await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('textDraft_')),
    );
    expect(drafts.length).toBeGreaterThan(0);
    await expect(page.getByTestId('text-input')).toHaveValue(/RELOAD-ONE-DRAFT/);
    expect(refused).toEqual([]);
    await context.close();
  });

  test('side panel: its layout is saved through the write helper and is still there after a reload', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const refused = watchRefusals(page);
    await signInForm(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    const layoutKeys = async () =>
      Object.entries(await storageOf(page)).filter(([k]) =>
        k.startsWith('react-resizable-panels:side-panel-layout'),
      );
    const saved = await layoutKeys();
    expect(saved.length).toBeGreaterThan(0);
    expect(Object.keys(JSON.parse(saved[0][1]) as Record<string, number>)).toContain(
      'messages-view',
    );
    await page.reload();
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    expect(await layoutKeys()).toEqual(saved);
    expect(refused).toEqual([]);
    await context.close();
  });

  test('sign-out alone: a plain sign-out, with no account change, logs no refused write', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const refused = watchRefusals(page);
    await signInForm(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(2_000);
    await page.getByTestId('text-input').fill('SIGNOUT-ALONE-DRAFT');
    await page.waitForTimeout(3_000);
    await page.getByTestId('nav-user').first().click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await page.waitForTimeout(3_000);
    expect(refused).toEqual([]);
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
    // Her text is typed after a setup wait, and Send is clicked only while the page is still hers.
    // Setup, not a check: her page has finished loading and its message box takes text. A page
    // still loading times out here as an error, never as a pass or a leak.
    await page.waitForFunction(
      () => {
        const box = document.querySelector<HTMLTextAreaElement>('[data-testid="text-input"]');
        return document.readyState === 'complete' && box != null && !box.disabled;
      },
      undefined,
      { timeout: 30_000 },
    );
    await page.getByTestId('text-input').fill('P2-ONE-SECOND-TEXT');

    // Setup, not a check: her page refreshes every second or two with this token life, and a
    // refresh of hers still on its way as he signs in sets her session cookie again after his.
    // So he signs in until the browser's session cookie is his.
    const sessionCookieOf = async () => {
      const cookie = (await context.cookies()).find((c) => c.name === 'refreshToken');
      try {
        const payload = cookie?.value.split('.')[1] ?? '';
        return String(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).id ?? '');
      } catch {
        return '';
      }
    };
    for (let attempt = 0; ; attempt += 1) {
      await twoSignsInHere(context);
      await pause(300);
      if ((await sessionCookieOf()) === ids.two) break;
      if (attempt === 4) throw new Error('setup: his sign-in did not stick in the browser');
    }
    const from = seen.length;
    // The waiting message is sent from her document only: the check and the click run in one step
    // in the page, so the click never lands in, or waits on, the page the fresh load brings.
    const clicked = await page
      .evaluate(() => {
        if ((window as unknown as { __sameDocument?: boolean }).__sameDocument !== true) {
          return false;
        }
        document.querySelector<HTMLButtonElement>('[data-testid="send-button"]')?.click();
        return true;
      })
      .catch(() => false);
    await loadedFresh(page, seen, from).catch(() => undefined);
    await page.waitForTimeout(2_000);
    await attach(testInfo, seen);
    console.log(`P2_RESULT ${JSON.stringify({ clicked })}`);

    expect(seen.slice(0, from).some((s) => s.url.startsWith('/api/auth/refresh'))).toBe(true);
    const carrying = seen.filter((s) => s.as === 'TWO' && s.body.includes('P2-ONE-SECOND-TEXT'));
    expect(carrying).toEqual([]);
    await loadedFresh(page, seen, from);
    await context.close();
  });
});
