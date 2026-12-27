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
 *   U1  /c/new with prompt, q and submit in other cases, repeated and encoded: each only fills the box
 *   U2  the same on an existing conversation's address
 *
 * Setup's Start a chat sends its first hello itself, from the setup page's own navigation state (never from the
 * address), once:
 *   S1  Start a chat: the address carries no prompt or submit, the hello goes out once, and the reply is shown
 *   S2  a reload once the reply is shown sends nothing more: the conversation's address, then setup's own entry
 *       (a regression row)
 *   S3  a reload while the reply is still coming sends nothing more (a regression row)
 *   S4  Back to setup and Forward again once the reply is shown send nothing more (a regression row)
 *   S5  Back to setup and Forward again while the reply is still coming send nothing more (a regression row)
 *   S6  the chat's lists not loaded by Start a chat: the hello is in the box, nothing is sent; Send sends it
 *   S8  the lists failing: the chat opens, the hello is in the box, and nothing is sent
 *   S9  the lists not loaded, then the person's own New chat: nothing is sent
 *   S10 the lists not loaded, then an agent picked once the chat is up: nothing is sent
 *   S11 the lists not loaded, then a new chat opened by an in-app address (as the schedule panel's
 *       "open agent" does): nothing is sent
 *   S13 from a conversation, setup opened in-app, Start a chat: a new chat opens and the hello goes out once
 *
 * Start a chat turns setup access off before it opens the chat. With that request held 3 s, the person leaves:
 *   S12  by the Finish card's Open settings: they stay on Settings, and nothing is sent
 *   S12b by another in-app link to Settings: the same
 *   S12c from a conversation, by opening that earlier conversation again: they stay on it, and nothing is sent
 *   S12d by an in-app address on setup itself, so setup stays open: they stay there, and nothing is sent
 *
 * In S6 and S9 to S11 the chat's lists come in a set time after the Start a chat click (`LISTS_AFTER_CLICK_MS`).
 *   C1  a typed message and a Send click send it
 *   C2  the shipped librechat.yaml sets interface.autoSubmitFromUrl to false
 */
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page, Request, Response } from '@playwright/test';
import {
  STUB_REPLY,
  api,
  createAgent,
  login,
  needsRealGateway,
  openMindStoneMenu,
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

/** The hello setup's Start a chat sends (`com_mindstone_onb_first_message`). */
const HELLO = 'Hi! I just finished setting you up.';

/** The sends in `list` that carry the hello. */
const helloSends = (list: Send[]) => list.filter(({ body }) => body.text === HELLO);
/** The sends in `list` that carry any text, as the failure message shows them. */
const texts = (list: Send[]) => list.map(({ t, url, body }) => ({ t, url, text: body.text }));

/** How many stored user turns of the page's user hold `text`, across all their conversations. */
async function storedTurns(page: Page, text: string) {
  const { token } = await session(page);
  const headers = { Authorization: `Bearer ${token}` };
  const listed = await page.request.get('/api/convos?limit=100', { headers });
  expect(listed.status()).toBe(200);
  const { conversations = [] } = (await listed.json()) as {
    conversations?: Array<{ conversationId: string }>;
  };
  let count = 0;
  for (const { conversationId } of conversations) {
    const answer = await page.request.get(`/api/messages/${conversationId}`, { headers });
    expect(answer.status()).toBe(200);
    const messages = (await answer.json()) as Array<{ isCreatedByUser?: boolean; text?: string }>;
    count += messages.filter((message) => message.isCreatedByUser && message.text === text).length;
  }
  return count;
}

/** Signs the Admin in and runs setup's last steps (memory skipped, no connector, About you saved) to Finish. */
/** Runs setup's last steps (memory skipped, no connector, About you saved) to Finish; returns Start a chat. */
async function throughSetup(page: Page) {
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
  return startChat;
}

/**
 * Signs the Admin in and opens setup at its last steps, then to Finish. `lists.gated`: the chat's list requests
 * wait from setup's first load until the row calls `openLists`. `lists.fail`: they fail.
 */
async function toFinish(browser: Browser, lists?: { gated?: boolean; fail?: boolean }) {
  const page = await login(browser, 'admin');
  await hostSettingTrue(page.context());
  expect(await pageReadsTrue(page), 'the page reads the host setting as true').toBe(true);
  // A new chat opens on the last agent chosen. This harness also offers other endpoints, so the Admin chooses
  // MindStone's default agent once first, as an install that offers only MindStone has it.
  await page.goto('/c/new?endpoint=MindStone&model=mindstone/default');
  await expect(page.getByTestId('model-selector-button')).toContainText('Juniper');
  const openLists = lists?.gated ? await gateLists(page.context()) : () => undefined;
  if (lists?.fail) await failLists(page.context());
  await page.goto('/mindstone/onboarding?step=memory');
  const startChat = await throughSetup(page);
  return { page, startChat, openLists, before: await storedTurns(page, HELLO) };
}

/** Clicks Start a chat and waits for the hello to go out once; the address it opened carries no message. */
async function startTheChat(
  page: Page,
  startChat: ReturnType<Page['getByRole']>,
  sends: { list: Send[] },
) {
  const opened: string[] = [];
  const onNavigated = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === page.mainFrame()) opened.push(frame.url());
  };
  page.on('framenavigated', onNavigated);
  try {
    await startChat.click();
    await expect.poll(() => helloSends(sends.list).length, { timeout: 20_000 }).toBe(1);
  } finally {
    page.off('framenavigated', onNavigated);
  }
  // In-app navigations don't fire framenavigated; the address is read from the page as well.
  opened.push(page.url());
  for (const address of opened.filter((url) => /\/c\//.test(url))) {
    const search = new URL(address).searchParams;
    for (const key of [...search.keys()]) {
      expect(['prompt', 'q', 'submit'], `Start a chat's address: ${address}`).not.toContain(
        key.toLowerCase(),
      );
    }
  }
}

/** Waits for the stub's reply on screen and the conversation's own address; returns that address. */
async function replyShown(page: Page) {
  await expect(page.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({ timeout: 30_000 });
  await page.waitForURL(/\/c\/(?!new)[^/?]+/);
  return page.url();
}

/** Waits WAIT_MS, then requires that the hello went out exactly once, ever, and is stored once. */
async function sentOnce(page: Page, sends: { list: Send[] }, before: number, from: number) {
  await page.waitForTimeout(WAIT_MS);
  expect(texts(sends.list.slice(from)), 'a message went out after the first hello').toEqual([]);
  expect(texts(helloSends(sends.list)), 'the hello went out once').toHaveLength(1);
  await expect
    .poll(() => storedTurns(page, HELLO), { timeout: 20_000, message: 'the hello is stored once' })
    .toBe(before + 1);
}

test("S1: setup's Start a chat: no prompt or submit in the address, the hello goes out once, and the reply is shown", async ({
  browser,
}) => {
  const { page, startChat, before } = await toFinish(browser);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    expect(helloSends(sends.list)[0].body.text).toBe(HELLO);
    await replyShown(page);
    await expect(box(page)).toHaveValue('');
    await sentOnce(page, sends, before, 1);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

/** Waits WAIT_MS on the page as it is now, and requires that nothing more went out since `from`. */
async function nothingMore(page: Page, sends: { list: Send[] }, from: number, what: string) {
  await page.waitForTimeout(WAIT_MS);
  expect(texts(sends.list.slice(from)), `a message went out on ${what}`).toEqual([]);
}

/**
 * Setup's own entry, the `/c/new` that Start a chat opened, sits between setup and the conversation: a new chat
 * moves on to an entry of its own (`useNewConvo`), which becomes the conversation's address. These rows open
 * setup's entry again as a new page (a reload of it, or Forward from setup) as well as the conversation's.
 */
// A regression row: no build of this page was found that makes it fail, the flag not required included (it
// fills a link's box instead: L1, L3). A reload starts with the chat's lists not loaded, so the take only fills the box.
test("S2: a reload after setup's hello sends nothing more: the conversation's address, then setup's own entry", async ({
  browser,
}) => {
  const { page, startChat, before } = await toFinish(browser);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    const chat = await replyShown(page);
    const from = sends.list.length;
    await page.reload();
    expect(page.url()).toBe(chat);
    await expect(page.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 30_000,
    });
    await nothingMore(page, sends, from, "a reload of the conversation's address");
    await page.goBack();
    await expect(page).toHaveURL(/\/c\/new$/);
    await page.reload();
    await expect(page).toHaveURL(/\/c\/new$/);
    await sentOnce(page, sends, before, from);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

// A regression row: no build of this page was found that makes it fail, the flag not required included (it
// fills a link's box instead: L1, L3). A reload starts with the chat's lists not loaded, so the take only fills the box.
test("S3: a reload while setup's hello is still being answered sends nothing more", async ({
  browser,
}) => {
  const { page, startChat, before } = await toFinish(browser);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    // The harness holds each model call for 1.5 s: the reply is still coming.
    const from = sends.list.length;
    await page.reload();
    await sentOnce(page, sends, before, from);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

/**
 * Back to setup, past its own entry, then Forward through it to the conversation's address. Back sends nothing.
 * Coming back to a chat page by Forward from another page sends the conversation's last turn to it once more: the
 * chat page does the same after a typed first message. So every request after Forward must be the hello's own
 * request again (the same `clientRequestId` and `messageId`), and the server must answer it as already settled,
 * with no new reply (no `streamId`). The rows also count the stored turns.
 */
async function backToSetupAndForward(page: Page, sends: { list: Send[] }, from: number) {
  const [hello] = helloSends(sends.list);
  expect(hello, 'the hello went out').toBeTruthy();
  const answers: Array<{ body: Record<string, unknown>; answer: Record<string, unknown> }> = [];
  const onResponse = async (response: Response) => {
    const request = response.request();
    if (request.method() !== 'POST' || !CHAT.test(request.url())) return;
    let body: Record<string, unknown> = {};
    let answer: Record<string, unknown> = {};
    try {
      body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      answer = (await response.json()) as Record<string, unknown>;
    } catch {
      answer = { unreadable: true };
    }
    answers.push({ body, answer });
  };
  await page.goBack();
  await expect(page).toHaveURL(/\/c\/new$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/mindstone\/onboarding/);
  await nothingMore(page, sends, from, 'Back');
  page.on('response', onResponse);
  try {
    await page.goForward();
    await expect(page).toHaveURL(/\/c\//);
    await page.waitForTimeout(WAIT_MS);
    await page.goForward();
    await page.waitForTimeout(WAIT_MS);
  } finally {
    page.off('response', onResponse);
  }
  const sent = sends.list.slice(from);
  expect(answers.length, 'every request after Forward was answered').toBe(sent.length);
  for (const { body, answer } of answers) {
    expect(
      { clientRequestId: body.clientRequestId, messageId: body.messageId, text: body.text },
      'a request after Forward is the hello again',
    ).toEqual({
      clientRequestId: hello.body.clientRequestId,
      messageId: hello.body.messageId,
      text: HELLO,
    });
    expect(
      { status: answer.status, streamId: answer.streamId ?? null },
      'the server answers it with no new reply',
    ).toEqual({ status: 'settled', streamId: null });
  }
  console.log(
    `after Forward: ${answers.length} request(s), each the hello again, answered as settled`,
  );
}

/** Waits WAIT_MS, then requires the hello stored once, ever, with nothing sent to another conversation. */
async function storedOnce(page: Page, before: number) {
  await page.waitForTimeout(WAIT_MS);
  await expect
    .poll(() => storedTurns(page, HELLO), { timeout: 20_000, message: 'the hello is stored once' })
    .toBe(before + 1);
}

// A regression row: no build of this page was found that makes it fail, the flag not required included. Back
// stays inside the chat route, and Forward from setup is taken over by the chat page's own replay of the last
// turn (see backToSetupAndForward).
test("S4: Back to setup and Forward again after setup's hello and its reply send nothing more", async ({
  browser,
}) => {
  const { page, startChat, before } = await toFinish(browser);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    await replyShown(page);
    const from = sends.list.length;
    await backToSetupAndForward(page, sends, from);
    await storedOnce(page, before);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

// A regression row: no build of this page was found that makes it fail, the flag not required included. Back
// stays inside the chat route, and Forward from setup is taken over by the chat page's own replay of the last
// turn (see backToSetupAndForward).
test("S5: Back to setup and Forward again while setup's hello is still being answered send nothing more", async ({
  browser,
}) => {
  const { page, startChat, before } = await toFinish(browser);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    await page.waitForURL(/\/c\/(?!new)[^/?]+/);
    const from = sends.list.length;
    await backToSetupAndForward(page, sends, from);
    await storedOnce(page, before);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

/** The chat's lists (models and endpoints). */
const LISTS = /\/api\/(models|endpoints)/;
/** The list requests wait until the returned function is called. */
async function gateLists(context: BrowserContext) {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  await context.route(LISTS, async (route) => {
    await opened;
    await route.continue().catch(() => undefined);
  });
  return () => open();
}
/** Each list request fails. */
async function failLists(context: BrowserContext) {
  await context.route(LISTS, (route) => route.abort());
}
/** When the chat's lists come in, counted from the Start a chat click. */
const LISTS_AFTER_CLICK_MS = 3_000;
/** Clicks Start a chat and lets the chat's lists in `LISTS_AFTER_CLICK_MS` after the click. */
async function clickWithListsLater(
  startChat: ReturnType<Page['getByRole']>,
  openLists: () => void,
) {
  await startChat.click();
  setTimeout(openLists, LISTS_AFTER_CLICK_MS);
}

/** An in-app navigation with no state, as the app's own links make. */
async function goInApp(page: Page, to: string) {
  await page.evaluate((address) => {
    window.history.pushState({ usr: null, key: `own-${Date.now()}`, idx: 99 }, '', address);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, to);
}

/** Waits until the chat page's lists have arrived and the page has settled, then requires no hello sent. */
async function noHelloSent(page: Page, sends: { list: Send[] }, what: string) {
  await page.waitForTimeout(LISTS_AFTER_CLICK_MS + WAIT_MS);
  expect(texts(helloSends(sends.list)), `setup's hello went out on its own (${what})`).toEqual([]);
}

test('S6: the lists not loaded by Start a chat: the hello is in the box and nothing is sent; Send sends it', async ({
  browser,
}) => {
  const { page, startChat, openLists } = await toFinish(browser, { gated: true });
  const sends = watchSends(page, Date.now());
  try {
    await clickWithListsLater(startChat, openLists);
    await page.waitForURL(/\/c\//, { timeout: 20_000 });
    await expect(box(page)).toHaveValue(HELLO, { timeout: 30_000 });
    await page.waitForTimeout(WAIT_MS);
    expect(texts(helloSends(sends.list)), 'a message went out with no click').toEqual([]);
    await page.getByTestId('send-button').click();
    await expect.poll(() => helloSends(sends.list).length, { timeout: 20_000 }).toBe(1);
    await replyShown(page);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S8: the lists failing: the chat opens, the hello is in the box, and nothing is sent', async ({
  browser,
}) => {
  const { page, startChat } = await toFinish(browser, { fail: true });
  const sends = watchSends(page, Date.now());
  try {
    await startChat.click();
    await page.waitForURL(/\/c\//, { timeout: 20_000 });
    // The chat page's own lists load again.
    await page.context().unroute(LISTS);
    await page.reload();
    await expect(box(page)).toHaveValue(HELLO, { timeout: 30_000 });
    await page.waitForTimeout(WAIT_MS);
    expect(texts(helloSends(sends.list)), 'a message went out with no click').toEqual([]);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test("S9: the lists not loaded, then the person's own New chat: nothing is sent", async ({
  browser,
}) => {
  const { page, startChat, openLists } = await toFinish(browser, { gated: true });
  const sends = watchSends(page, Date.now());
  try {
    await clickWithListsLater(startChat, openLists);
    await page.waitForURL(/\/c\//, { timeout: 20_000 });
    await page.getByTestId('new-chat-button').click();
    await noHelloSent(page, sends, 'New chat');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S10: the lists not loaded, then an agent picked once the chat is up: nothing is sent', async ({
  browser,
}) => {
  const { page, startChat, openLists } = await toFinish(browser, { gated: true });
  const sends = watchSends(page, Date.now());
  try {
    await clickWithListsLater(startChat, openLists);
    await page.waitForURL(/\/c\//, { timeout: 20_000 });
    const menu = await openMindStoneMenu(page);
    await menu.getByRole('option', { name: /Threat Analyst/ }).click();
    await expect(page.getByTestId('model-selector-button')).toContainText('Threat Analyst');
    await noHelloSent(page, sends, 'an agent pick');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S11: the lists not loaded, then a new chat opened by an in-app address: nothing is sent', async ({
  browser,
}) => {
  const { page, startChat, openLists } = await toFinish(browser, { gated: true });
  const sends = watchSends(page, Date.now());
  try {
    await clickWithListsLater(startChat, openLists);
    await page.waitForURL(/\/c\//, { timeout: 20_000 });
    // What the schedule panel's "open agent" does: navigate('/c/new?agent_id=...').
    await goInApp(page, '/c/new?agent_id=analyst');
    await noHelloSent(page, sends, 'an in-app address');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S13: from a conversation, setup opened in-app, Start a chat: a new chat opens and the hello goes out once', async ({
  browser,
}) => {
  const page = await login(browser, 'admin');
  await hostSettingTrue(page.context());
  await page.goto('/c/new?endpoint=MindStone&model=mindstone/default');
  await expect(page.getByTestId('model-selector-button')).toContainText('Juniper');
  // A conversation of the Admin's own, open in the chat page.
  const first = `S13-FIRST-${run}`;
  await box(page).fill(first);
  await page.getByTestId('send-button').click();
  const earlier = new URL(await replyShown(page)).pathname;
  // Setup opened in-app, as Your setup's Change links open it.
  await goInApp(page, '/mindstone/onboarding?step=memory');
  const startChat = await throughSetup(page);
  const before = await storedTurns(page, HELLO);
  const sends = watchSends(page, Date.now());
  try {
    await startTheChat(page, startChat, sends);
    const chat = new URL(await replyShown(page)).pathname;
    expect(chat, 'a new chat opened, not the earlier conversation').not.toBe(earlier);
    await sentOnce(page, sends, before, 1);
  } finally {
    sends.stop();
  }
  await page.context().close();
});

/** Holds Start a chat's request that turns setup access off for 3 s, as a slow gateway would. */
const TURN_OFF_MS = 3_000;
async function holdTurnOff(page: Page) {
  await page.route('**/api/mindstone/admin/permissions/advanced', async (route) => {
    if (route.request().method() === 'POST') {
      await new Promise((resolve) => setTimeout(resolve, TURN_OFF_MS));
    }
    await route.continue().catch(() => undefined);
  });
}

/** Waits past the held turn-off and the chat's own work, then requires the page still at `where` and no hello. */
async function leftAndStayed(page: Page, sends: { list: Send[] }, where: RegExp, what: string) {
  await page.waitForTimeout(TURN_OFF_MS + WAIT_MS);
  expect(
    texts(helloSends(sends.list)),
    `setup's hello went out after the person left (${what})`,
  ).toEqual([]);
  expect(page.url(), `Start a chat moved the person off the page they chose (${what})`).toMatch(
    where,
  );
}

test('S12: Start a chat turning access off, the person opens Settings from Finish: they stay there, and nothing is sent', async ({
  browser,
}) => {
  const { page, startChat } = await toFinish(browser);
  await holdTurnOff(page);
  const sends = watchSends(page, Date.now());
  try {
    await startChat.click();
    await page.waitForTimeout(500);
    await page.getByRole('link', { name: 'Open settings', exact: true }).click();
    await expect(page).toHaveURL(/\/mindstone$/);
    await leftAndStayed(page, sends, /\/mindstone$/, 'Open settings');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S12b: Start a chat turning access off, the person goes to Settings by another in-app link: they stay there, and nothing is sent', async ({
  browser,
}) => {
  const { page, startChat } = await toFinish(browser);
  await holdTurnOff(page);
  const sends = watchSends(page, Date.now());
  try {
    await startChat.click();
    await page.waitForTimeout(500);
    await goInApp(page, '/mindstone');
    await expect(page).toHaveURL(/\/mindstone$/);
    await leftAndStayed(page, sends, /\/mindstone$/, 'an in-app link to Settings');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S12c: from a conversation, Start a chat turning access off, the person opens that conversation again: they stay on it, and nothing is sent', async ({
  browser,
}) => {
  const page = await login(browser, 'admin');
  await hostSettingTrue(page.context());
  await page.goto('/c/new?endpoint=MindStone&model=mindstone/default');
  await expect(page.getByTestId('model-selector-button')).toContainText('Juniper');
  await box(page).fill(`S12C-FIRST-${run}`);
  await page.getByTestId('send-button').click();
  const earlier = new URL(await replyShown(page)).pathname;
  await goInApp(page, '/mindstone/onboarding?step=memory');
  const startChat = await throughSetup(page);
  await holdTurnOff(page);
  const sends = watchSends(page, Date.now());
  try {
    await startChat.click();
    await page.waitForTimeout(500);
    await goInApp(page, earlier);
    await expect(page).toHaveURL(new RegExp(`${earlier}$`));
    await leftAndStayed(page, sends, new RegExp(`${earlier}$`), 'the earlier conversation');
  } finally {
    sends.stop();
  }
  await page.context().close();
});

test('S12d: Start a chat turning access off, the person opens an address on setup itself: they stay there, and nothing is sent', async ({
  browser,
}) => {
  const { page, startChat } = await toFinish(browser);
  await holdTurnOff(page);
  const sends = watchSends(page, Date.now());
  try {
    await startChat.click();
    await page.waitForTimeout(500);
    // Setup stays open: only its address changes.
    await goInApp(page, '/mindstone/onboarding?step=about');
    await expect(page).toHaveURL(/\/mindstone\/onboarding\?step=about$/);
    await leftAndStayed(
      page,
      sends,
      /\/mindstone\/onboarding\?step=about$/,
      'an address on setup itself',
    );
  } finally {
    sends.stop();
  }
  await page.context().close();
});

/**
 * Chat addresses carrying the message parameters, each with what the box then holds. The parameter names are read
 * as written, so `PROMPT` and `Q` fill nothing; no case of `submit` sends.
 */
const variants = (tag: string) => {
  const x = `${tag}-${run}`;
  return [
    { query: `prompt=${x}&submit=true`, box: x },
    { query: `prompt=${x}&SUBMIT=TRUE`, box: x },
    { query: `prompt=${x}&Submit=True&submit=1`, box: x },
    { query: `prompt=${x}&submit=true&submit=true`, box: x },
    { query: `q=${x}&submit=true`, box: x },
    { query: `prompt=first-${x}&prompt=${x}&submit=true`, box: x },
    { query: `%70rompt=${x}&%73ubmit=%74rue`, box: x },
    { query: `prompt=${x}%26submit%3Dtrue`, box: `${x}&submit=true` },
    { query: `PROMPT=${x}&submit=true`, box: '' },
    { query: `Q=${x}&SUBMIT=true`, box: '' },
  ];
};

/** Opens each variant on `path` in its own tab, `together` at a time: each only fills the box. */
async function eachOnlyFills(path: string, tag: string, together = 5) {
  const list = variants(tag);
  for (let i = 0; i < list.length; i += together) {
    await Promise.all(
      list.slice(i, i + together).map(async ({ query, box: text }) => {
        const tab = await context.newPage();
        try {
          await opensPrefilled(tab, `${path}?${query}`, text);
        } finally {
          await tab.close();
        }
      }),
    );
  }
}

test('U1: /c/new with prompt, q and submit in other cases, repeated or encoded: each only fills the box', async () => {
  await eachOnlyFills('/c/new', 'U1');
});

test("U2: an existing conversation's address with prompt, q and submit in other cases, repeated or encoded: each only fills the box", async () => {
  const tab = await context.newPage();
  const first = `U2-FIRST-${run}`;
  const id = await sendTyped(tab, first);
  const { token } = await session(tab);
  const turns = async () => {
    const answer = await tab.request.get(`/api/messages/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(answer.status()).toBe(200);
    return ((await answer.json()) as Array<{ isCreatedByUser?: boolean }>).filter(
      (message) => message.isCreatedByUser,
    ).length;
  };
  expect(await turns()).toBe(1);
  // One tab at a time: an existing conversation's page sends only once its messages have loaded, and tabs of the
  // same conversation opened together can delay that past the wait, so a send would go unseen.
  await eachOnlyFills(`/c/${id}`, 'U2', 1);
  expect(await turns(), 'the conversation got no new turn').toBe(1);
  await tab.close();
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
