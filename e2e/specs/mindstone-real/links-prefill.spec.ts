/**
 * A Console link fills the message box and waits for Send, against the real gateway
 * (e2e/playwright.config.mindstone-real.ts). A link's `prompt` (or `q`) is put in the box and nothing is sent until
 * the person presses Send, with `submit=true` in the link and whatever the host's `interface.autoSubmitFromUrl`
 * says. A link doesn't set the chat's custom instructions (`promptPrefix`).
 *
 * Every row here runs with the host setting `true`: the page's `/api/config` answer is rewritten to say so (and the
 * page is checked to read `true`), so the Console's own rule is what each row shows. The shipped
 * mindstone/librechat.yaml sets it to `false`; C2 reads that answer as the server gives it.
 *
 *   L1  a new tab, a configured agent: prompt and submit=true fill the box, and nothing is sent
 *   L2  a new tab, the user's own agent, with q: the same
 *   L3  only prompt and submit=true: the same
 *   L4  an existing conversation's address with prompt and submit=true: the same
 *   L5  a reload of a chat tab whose address holds prompt and submit=true: the same
 *   L6  a link with promptPrefix: the first message's body and the saved conversation hold none
 *   L7  an existing conversation's address with promptPrefix: the same
 *   P1  setup's Start a chat (an in-app navigation to /c/new?prompt=...&submit=true): the first hello is in the
 *       box, and nothing is sent
 *   C1  a typed message and a Send click send it
 *   C2  the shipped librechat.yaml sets interface.autoSubmitFromUrl to false
 */
import { expect, test } from '@playwright/test';
import type { BrowserContext, Page, Request } from '@playwright/test';
import {
  STUB_REPLY,
  api,
  createAgent,
  login,
  needsRealGateway,
  registerPeople,
  session,
} from './real';

needsRealGateway();

/** Longer than any send a link made before: 0.6 s at once, about 4.5 s after its settings, 3 s past them at most. */
const WAIT_MS = 12_000;
const CONFIG = /\/api\/config(\?.*)?$/;
const CHAT = /\/api\/agents\/chat/;
const run = Date.now().toString(36);

let context: BrowserContext;
let ownAgent: string;

type Send = { t: number; url: string; body: Record<string, unknown> };

/** Every chat message the tab sends from now on, with its time since `started` and its body. */
function watchSends(tab: Page, started: number) {
  const list: Send[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === 'POST' && CHAT.test(request.url())) {
      let body: Record<string, unknown> = {};
      try {
        body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      } catch {
        body = {};
      }
      list.push({ t: Date.now() - started, url: request.url(), body });
    }
  };
  tab.on('request', onRequest);
  return { list, stop: () => tab.off('request', onRequest) };
}

const box = (tab: Page) => tab.getByTestId('text-input');

/** The host setting `true`, on the `/api/config` answer every page of `context` reads. */
async function hostSettingTrue(context: BrowserContext) {
  await context.route(CONFIG, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.interface = { ...(json.interface ?? {}), autoSubmitFromUrl: true };
    await route.fulfill({ response, json });
  });
}

/** Whether the page reads the host setting as `true` from `/api/config`, as the chat form does. */
async function pageReadsTrue(page: Page) {
  const { token } = await session(page);
  return page.evaluate(async (bearer) => {
    const answer = await fetch('/api/config', { headers: { Authorization: `Bearer ${bearer}` } });
    return (await answer.json())?.interface?.autoSubmitFromUrl;
  }, token);
}

/** Opens `link` in `tab`: no message may go out within WAIT_MS of the load, and the box then holds `text`. */
async function opensPrefilled(tab: Page, link: string, text: string, load = () => tab.goto(link)) {
  const started = Date.now();
  const sends = watchSends(tab, started);
  try {
    await load();
    await tab.waitForTimeout(Math.max(0, WAIT_MS - (Date.now() - started)));
    expect(
      sends.list.map(({ t, url, body }) => ({ t, url, text: body.text })),
      'a message went out with no click',
    ).toEqual([]);
    await expect(box(tab)).toHaveValue(text);
  } finally {
    sends.stop();
  }
}

/** Types `text` in a new chat with a configured agent and clicks Send; returns the chat's id once the reply shows. */
async function sendTyped(tab: Page, text: string) {
  const sends = watchSends(tab, Date.now());
  try {
    await tab.goto(`/c/new?endpoint=MindStone&model=mindstone/analyst`);
    await expect(tab.getByTestId('model-selector-button')).toContainText('Threat Analyst');
    await box(tab).fill(text);
    await tab.getByTestId('send-button').click();
    await expect.poll(() => sends.list.length, { timeout: 20_000 }).toBe(1);
    expect(sends.list[0].body.text).toBe(text);
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 30_000,
    });
    await tab.waitForURL(/\/c\/(?!new)[^/?]+/);
    return new URL(tab.url()).pathname.split('/').pop() as string;
  } finally {
    sends.stop();
  }
}

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  const page = await login(browser, 'one');
  context = page.context();
  await hostSettingTrue(context);
  await page.goto('/c/new');
  expect(await pageReadsTrue(page), 'the page reads the host setting as true').toBe(true);
  // One own agent for L2, reused when a worker starts again after a failed row.
  const listed = await api(page, 'GET', '/api/mindstone/agents');
  expect(listed.status).toBe(200);
  ownAgent =
    listed.json.agents?.find((agent) => agent.name === 'Research')?.id ??
    (await createAgent(page, 'Research', 'Looks things up.')).id;
  await page.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('C1: a typed message and a Send click send it', async () => {
  const tab = await context.newPage();
  const id = await sendTyped(tab, `C1-TYPED-${run}`);
  expect(id).toBeTruthy();
  await tab.close();
});

test('L1: a new tab, a configured agent: prompt and submit=true fill the box and nothing is sent', async () => {
  const tab = await context.newPage();
  const text = `L1-NEWTAB-${run}`;
  await opensPrefilled(
    tab,
    `/c/new?endpoint=MindStone&model=mindstone/analyst&prompt=${text}&submit=true`,
    text,
  );
  await tab.close();
});

test("L2: a new tab, the user's own agent, with q: the box is filled and nothing is sent", async () => {
  const tab = await context.newPage();
  const text = `L2-OWN-${run}`;
  await opensPrefilled(
    tab,
    `/c/new?endpoint=MindStone&model=mindstone/${ownAgent}&q=${text}&submit=true`,
    text,
  );
  await tab.close();
});

test('L3: only prompt and submit=true: the box is filled and nothing is sent', async () => {
  const tab = await context.newPage();
  const text = `L3-ONLY-${run}`;
  await opensPrefilled(tab, `/c/new?prompt=${text}&submit=true`, text);
  await tab.close();
});

test("L4: an existing conversation's address with prompt and submit=true: the box is filled and nothing is sent", async () => {
  const tab = await context.newPage();
  const id = await sendTyped(tab, `L4-FIRST-${run}`);
  const text = `L4-EXISTING-${run}`;
  await opensPrefilled(tab, `/c/${id}?prompt=${text}&submit=true`, text);
  await tab.close();
});

test('L5: a reload of a chat tab whose address holds prompt and submit=true: the box is filled and nothing is sent', async () => {
  const tab = await context.newPage();
  await tab.goto('/c/new');
  await expect(box(tab)).toBeVisible();
  const text = `L5-RELOAD-${run}`;
  const link = `/c/new?endpoint=MindStone&model=mindstone/analyst&prompt=${text}&submit=true`;
  // In-app navigation on a chat page that has already loaded: the address keeps the link's prompt and submit.
  await tab.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, link);
  await expect.poll(() => new URL(tab.url()).searchParams.get('submit')).toBe('true');
  await opensPrefilled(tab, link, text, () => tab.reload());
  await tab.close();
});

test('L6: a link with promptPrefix: the first message and the saved conversation hold none', async () => {
  const tab = await context.newPage();
  const prefix = `L6-PREFIX-${run}`;
  const text = `L6-TEXT-${run}`;
  const sends = watchSends(tab, Date.now());
  try {
    await tab.goto(
      `/c/new?endpoint=MindStone&model=mindstone/analyst&promptPrefix=${prefix}&prompt=${text}`,
    );
    await expect(box(tab)).toHaveValue(text);
    await tab.getByTestId('send-button').click();
    await expect.poll(() => sends.list.length, { timeout: 20_000 }).toBe(1);
    const [first] = sends.list;
    expect(first.body.text).toBe(text);
    expect(first.body.promptPrefix ?? null, 'the first body').toBeNull();
    expect(JSON.stringify(first.body)).not.toContain(prefix);
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 30_000,
    });
    await tab.waitForURL(/\/c\/(?!new)[^/?]+/);
    const id = new URL(tab.url()).pathname.split('/').pop() as string;
    const { token } = await session(tab);
    const saved = await tab.request.get(`/api/convos/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(saved.status()).toBe(200);
    const convo = await saved.json();
    expect(convo.conversationId).toBe(id);
    expect(convo.promptPrefix ?? null, 'the saved conversation').toBeNull();
    expect(JSON.stringify(convo)).not.toContain(prefix);
  } finally {
    sends.stop();
  }
  await tab.close();
});

test("L7: an existing conversation's address with promptPrefix: the next message and the saved conversation hold none", async () => {
  const tab = await context.newPage();
  const id = await sendTyped(tab, `L7-FIRST-${run}`);
  const prefix = `L7-PREFIX-${run}`;
  const text = `L7-TEXT-${run}`;
  const sends = watchSends(tab, Date.now());
  try {
    await tab.goto(
      `/c/${id}?endpoint=MindStone&model=mindstone/analyst&promptPrefix=${prefix}&prompt=${text}`,
    );
    await expect(box(tab)).toHaveValue(text);
    await tab.getByTestId('send-button').click();
    await expect.poll(() => sends.list.length, { timeout: 20_000 }).toBe(1);
    const [first] = sends.list;
    expect(first.body.text).toBe(text);
    expect(first.body.promptPrefix ?? null, 'the first body').toBeNull();
    expect(JSON.stringify(first.body)).not.toContain(prefix);
    await expect(tab.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 30_000,
    });
    const { token } = await session(tab);
    const saved = await tab.request.get(`/api/convos/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(saved.status()).toBe(200);
    const convo = await saved.json();
    expect(convo.conversationId).toBe(id);
    expect(convo.promptPrefix ?? null, 'the saved conversation').toBeNull();
    expect(JSON.stringify(convo)).not.toContain(prefix);
  } finally {
    sends.stop();
  }
  await tab.close();
});

test("P1: setup's Start a chat: the first hello is in the box and nothing is sent", async ({
  browser,
}) => {
  // The Admin runs setup's last steps: memory skipped, no connector, About you saved, then Finish.
  const page = await login(browser, 'admin');
  const admin = page.context();
  await hostSettingTrue(admin);
  expect(await pageReadsTrue(page), 'the page reads the host setting as true').toBe(true);
  await page.goto('/mindstone/onboarding?step=memory');
  const access = page.getByRole('heading', { name: 'Turn on setup access' });
  const skipMemory = page.getByTestId('ms-onb-memory-skip');
  await expect(access.or(skipMemory)).toBeVisible();
  if (await access.isVisible()) {
    await page.getByLabel('Confirmation').fill('enable advanced settings');
    await page.getByRole('button', { name: 'Turn on', exact: true }).click();
  }
  await skipMemory.click();
  await expect(page.locator('#ms-onb-connectors')).toBeVisible();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.locator('#ms-onb-about')).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'MindStone is set up' })).toBeVisible();
  const startChat = page.getByRole('button', { name: 'Start a chat', exact: true });
  await expect(startChat).toBeEnabled();
  const started = Date.now();
  const sends = watchSends(page, started);
  try {
    await startChat.click();
    await page.waitForURL(/\/c\/new/);
    await page.waitForTimeout(Math.max(0, WAIT_MS - (Date.now() - started)));
    expect(
      sends.list.map(({ t, url, body }) => ({ t, url, text: body.text })),
      'a message went out with no click',
    ).toEqual([]);
    await expect(box(page)).toHaveValue('Hi! I just finished setting you up.');
  } finally {
    sends.stop();
  }
  await admin.close();
});

test('C2: the shipped librechat.yaml sets interface.autoSubmitFromUrl to false', async () => {
  const tab = await context.newPage();
  // An API request from the test, which the page's rewrite of /api/config doesn't touch.
  const { token } = await session(tab);
  const answer = await tab.request.get('/api/config', {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(answer.status()).toBe(200);
  expect((await answer.json())?.interface?.autoSubmitFromUrl).toBe(false);
  await tab.close();
});
