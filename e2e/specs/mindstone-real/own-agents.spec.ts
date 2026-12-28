/**
 * A caller's own agents in the Console, in a real browser against the real gateway (console #268). Each person's
 * agents are made through the Console's user agents router as that person; the gateway decides who owns which.
 *
 *   B2   User one, three agents: the picker's "Your agents" lists each by name, marked "Yours", with its purpose
 *        as its description, after the agents that aren't theirs, and no raw id anywhere; User two's agent never
 *        shows
 *   B3   the Admin, who owns a User agent: it follows the configured agents in "Your agents", by name and purpose;
 *        no one else's names answer or picker holds it, and the Admin's holds no one else's
 *   B7   User one chats with an own agent: the conversation row shows "With <name>" as a visible caption inside the
 *        row, and the reply is labeled with the agent's name
 *   B7b  the Admin chats with their own agent: the conversation row shows its caption too
 *   B12  User two's agent named and described with markup: the picker and the caption show it as text, and no
 *        script runs
 *   B13a one tab, User one then User two: User one's chat on a configured agent, with her model setting, never
 *        reaches User two (sign-in page address, User two's address, storage, first send, saved conversation)
 *   B13b the same with User one's own agent picked: User two never sees, stores or sends her agent's id
 *   B13c a new tab opened with User one's sign-in address (her session ran out): User two follows its path, and
 *        none of her chat's settings reach his address, storage, first send or saved conversation
 *   B13d the same User signing in again after the session ran out keeps the chat's settings (control)
 *   B13e User one's message text never reaches User two, in five sign-in paths: her session ran out, a sign-in
 *        address opened in a new tab, the sign-in page reloaded, a sign-in through another site, and User two
 *        signed in in another tab before her tab opens a link. User two's box stays empty, his first send is his
 *        own, and none of his saved conversations holds her text; on the last path his header and first send hold
 *        none of the link's settings either
 *   B13g User one picks a model and leaves a draft, User two signs in elsewhere in the browser, and her tab
 *        reloads: his box is empty, his header and first send hold neither her draft nor her model
 *   B13h the same reload as User one keeps her draft and her model (control)
 *   B13i User one leaves a draft and a model and closes her tab, User two signs in elsewhere in the browser and
 *        opens a new tab: his box is empty, his header and first send hold neither her draft nor her model
 *   B13j the same new tab as User one keeps her saved draft and her model, in its header and first send
 *        (control). The box itself restores a new chat's draft only once the tab that wrote it has been gone for
 *        its presence window, as before
 *   B13k a tab left open as User one keeps saving after User two signs in by the form in another tab of the
 *        browser; a new tab then opened as User two holds neither her draft nor her model, in its box, header,
 *        storage, first send or saved conversation
 *   B13l User two's sign-in by the form is held on its way while User one's tab loads her chat in Threat Analyst:
 *        his chat starts on his own default, in its header, storage, first send and saved conversation
 *   B13m User one's saved favorites never show in User two's sidebar in a new tab, while his favorites are still
 *        loading or after they arrive
 *   B13n User one's logout, then User two's sign-in by the form in the same tab: none of her favorites shows in
 *        his sidebar at any time, while his favorites load or after
 *   B13o User one's logout, then her own sign-in by the form in the same tab and a reload: no deletion goes out for
 *        a paste she sent whose discard was still waiting (her files list stood in by the test)
 *   B13f a signed-in caller's link naming someone else's own agent never keeps it, for the Admin and for a User
 *   B14  the names answer held 3 s: the picker opens as a menu for an owner, the header never shows a raw id,
 *        and a message sent at once goes to the agent the User picked
 */
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import {
  PASSWORD,
  PEOPLE,
  STUB_REPLY,
  api,
  createAgent,
  login,
  namesFor,
  namesHold,
  needsRealGateway,
  openMindStoneMenu,
  optionLines,
  registerPeople,
  session,
} from './real';

needsRealGateway();
test.describe.configure({ mode: 'serial' });

const ONE_AGENTS = [
  { name: 'Research', purpose: 'Finds and cites sources.' },
  { name: 'Drafts', purpose: 'Writes first drafts.' },
  { name: 'Review', purpose: '' },
];
const ADMIN_AGENT = { name: 'Triage', purpose: 'Sorts the queue.' };
const MARKUP_NAME = '<img src=x onerror=window.__x=1>';
const MARKUP_PURPOSE = '"><script>window.__y=1</script>';

let admin: Page;
let one: Page;
let two: Page;
const ids: Record<string, string> = {};

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  admin = await login(browser, 'admin');
  one = await login(browser, 'one');
  two = await login(browser, 'two');
  expect((await session(admin)).role).toBe('ADMIN');
  expect((await session(one)).role).toBe('USER');
  for (const agent of ONE_AGENTS) {
    ids[agent.name] = (await createAgent(one, agent.name, agent.purpose)).id;
  }
  ids[ADMIN_AGENT.name] = (await createAgent(admin, ADMIN_AGENT.name, ADMIN_AGENT.purpose)).id;
  ids.markup = (await createAgent(two, MARKUP_NAME, MARKUP_PURPOSE)).id;
  for (const [page, name] of [
    [one, 'Review'],
    [admin, ADMIN_AGENT.name],
    [two, 'markup'],
  ] as const) {
    await namesHold(page, 'mindstone/default', `mindstone/${ids[name]}`);
    // A fresh page reads the models and the names together.
    await page.goto('/c/new');
  }
});

test.afterAll(async () => {
  for (const page of [admin, one, two]) {
    await page?.context().close();
  }
});

test('B2: a User with several agents sees each in "Your agents" by name with its purpose, and no raw id', async () => {
  const menu = await openMindStoneMenu(one);
  const group = menu.getByRole('group', { name: 'Your agents' });
  await expect(group.getByRole('option')).toHaveCount(3);
  // Each own row carries the "Yours" marker after its name.
  expect(await optionLines(group)).toEqual([
    ['Research', 'Yours', 'Finds and cites sources.'],
    ['Drafts', 'Yours', 'Writes first drafts.'],
    ['Review', 'Yours'],
  ]);
  await expect(menu.getByTestId('own-agent-marker')).toHaveCount(3);
  // The agents that aren't theirs come first, by name, outside the group.
  const all = await optionLines(menu);
  expect(all.slice(-3)).toEqual(await optionLines(group));
  expect(all[0][0]).toBe('Juniper');
  expect(all[0][1]).toBe('Answers questions about the plant.');
  // No raw model id anywhere in the menu, and nobody else's agent.
  const text = await menu.innerText();
  expect(text).not.toMatch(/mindstone\/|ua-/);
  expect(text).not.toContain(ADMIN_AGENT.name);
  expect(text).not.toContain('<img');
  // The names answer: User one's own, never anyone else's.
  const answer = await namesFor(one);
  expect(answer.names[`mindstone/${ids.Research}`]).toBe('Research');
  expect(answer.descriptions[`mindstone/${ids.Research}`]).toBe('Finds and cites sources.');
  expect(answer.descriptions[`mindstone/${ids.Review}`]).toBeUndefined();
  expect(JSON.stringify(answer)).not.toContain(ids[ADMIN_AGENT.name]);
  expect(JSON.stringify(answer)).not.toContain(ids.markup);
  await one.keyboard.press('Escape');
});

test('B3: an Admin who owns a User agent sees it after the configured agents in "Your agents", and no one else does', async () => {
  const menu = await openMindStoneMenu(admin);
  const group = menu.getByRole('group', { name: 'Your agents' });
  await expect(group.getByText(ADMIN_AGENT.name, { exact: true })).toBeVisible();
  const rows = await optionLines(group);
  expect(rows.map((lines) => lines[0])).toEqual(['Juniper', 'Threat Analyst', 'Triage']);
  expect(rows[2]).toEqual(['Triage', 'Yours', 'Sorts the queue.']);
  await expect(group.getByTestId('own-agent-marker')).toHaveCount(1);
  const text = await menu.innerText();
  expect(text).not.toMatch(/mindstone\/|ua-/);
  for (const agent of ONE_AGENTS) {
    expect(text).not.toContain(agent.name);
  }
  // New agent stays the last row.
  expect((await optionLines(menu)).at(-1)).toEqual(['New agent']);
  await admin.keyboard.press('Escape');

  const adminAnswer = JSON.stringify(await namesFor(admin));
  for (const agent of ONE_AGENTS) {
    expect(adminAnswer).not.toContain(ids[agent.name]);
  }
  expect(adminAnswer).not.toContain(ids.markup);
  for (const page of [one, two]) {
    const answer = JSON.stringify(await namesFor(page));
    expect(answer).not.toContain(ids[ADMIN_AGENT.name]);
    expect(answer).not.toContain(ADMIN_AGENT.name);
  }
  // User two's picker: their own agent only, none of User one's or the Admin's.
  const twoMenu = await openMindStoneMenu(two);
  const twoText = await twoMenu.innerText();
  for (const name of [...ONE_AGENTS.map((agent) => agent.name), ADMIN_AGENT.name]) {
    expect(twoText).not.toContain(name);
  }
  await two.keyboard.press('Escape');
});

/** Picks a row in MindStone's menu by its name, sends one message and waits for the stub's reply. */
async function chatWith(page: Page, name: string, message: string) {
  await page.goto('/c/new');
  const menu = await openMindStoneMenu(page);
  await menu.getByRole('option').filter({ hasText: name }).first().click();
  await expect(page.getByTestId('model-selector-name').first()).toHaveText(name);
  await page.getByTestId('text-input').fill(message);
  await page.getByTestId('send-button').click();
  await expect(page.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('send-button')).toBeVisible({ timeout: 60_000 });
  await page.waitForURL(/\/c\/[0-9a-f-]{36}$/);
}

test("B7: a conversation with a User's own agent shows a visible caption of the agent on its row", async () => {
  await chatWith(one, 'Research', 'Hello Research B7');
  // The reply is labeled with the agent's name.
  await expect(one.getByTestId('message-sender-label').last()).toHaveText('Research');
  const caption = one.getByTestId('convo-agent-name').filter({ hasText: 'With Research' }).first();
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText('With Research');
  await expect(caption).toHaveAttribute('title', 'Research');
  // Inside its row: the caption doesn't spill onto the next row.
  const row = one.getByTestId('convo-list-row').filter({ has: caption });
  const rowBox = await row.boundingBox();
  const captionBox = await caption.boundingBox();
  expect(rowBox && captionBox).toBeTruthy();
  if (rowBox && captionBox) {
    expect(captionBox.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
    expect(captionBox.y + captionBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
  }
  // The row's button is described by it, so a screen reader hears it once.
  const button = row.getByRole('button').filter({ has: caption }).first();
  await expect(button).toHaveAttribute(
    'aria-describedby',
    (await caption.getAttribute('id')) ?? '',
  );
  // Never another agent's name on that row.
  await expect(row).not.toContainText('Juniper');
});

test('B12: markup in an agent name and purpose is shown as text in the picker and the caption, and runs nothing', async () => {
  const menu = await openMindStoneMenu(two);
  const group = menu.getByRole('group', { name: 'Your agents' });
  expect(await optionLines(group)).toEqual([[MARKUP_NAME, 'Yours', MARKUP_PURPOSE]]);
  expect(await menu.locator('img, script').count()).toBe(0);
  await two.keyboard.press('Escape');
  await chatWith(two, MARKUP_NAME, 'Hello B12');
  const caption = two
    .getByTestId('convo-agent-name')
    .filter({ hasText: `With ${MARKUP_NAME}` })
    .first();
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText(`With ${MARKUP_NAME}`);
  expect(await two.locator('nav img[src="x"], nav script').count()).toBe(0);
  const planted = () => {
    const page = window as unknown as { __x?: unknown; __y?: unknown };
    return [page.__x, page.__y];
  };
  expect(await two.evaluate(planted)).toEqual([undefined, undefined]);
});

test("B7b: an Admin's own agent's conversation shows its caption on the row", async () => {
  await chatWith(admin, ADMIN_AGENT.name, 'Hello Triage B7b');
  const caption = admin
    .getByTestId('convo-agent-name')
    .filter({ hasText: `With ${ADMIN_AGENT.name}` })
    .first();
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText(`With ${ADMIN_AGENT.name}`);
  await expect(caption).toHaveAttribute('title', ADMIN_AGENT.name);
});

/**
 * User one's model setting, a temperature no default uses, as a link sets it (the Console hides the parameters
 * panel). A link never sets the chat's instructions (`promptPrefix`), for anyone, so a model setting stands in for
 * the chat settings an address carries.
 */
const MARKER = '0.4173';

/** Every address the tab's page goes to from now on, decoded. */
function watchAddresses(page: Page) {
  const addresses: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      addresses.push(decodeURIComponent(decodeURIComponent(frame.url())));
    }
  });
  return addresses;
}

/** Signs in on the sign-in page the tab is on. */
async function signInAs(page: Page, who: 'one' | 'two') {
  await page.fill('#email', PEOPLE[who].email);
  await page.fill('#password', PASSWORD);
  await page.click('[data-testid="login-button"]');
  await page.waitForURL(/\/c\//, { timeout: 60_000 });
}

/** User one's new chat on a configured agent, with her model setting, set up the way a link sets it. */
async function oneChatWithSetting(page: Page) {
  await page.goto(`/c/new?endpoint=openAI&model=gpt-6-astra&temperature=${MARKER}`);
  await page.getByTestId('text-input').waitFor();
  const menu = await openMindStoneMenu(page);
  await menu.getByRole('option').filter({ hasText: 'Threat Analyst' }).first().click();
  await expect(page.getByTestId('model-selector-name').first()).toHaveText('Threat Analyst');
}

/** The session runs out with the chat open: its cookies go and the page reloads onto the sign-in page. */
async function sessionRunsOut(page: Page) {
  await page.context().clearCookies();
  await page.reload();
  await page.waitForURL(/\/login\?redirect_to=/, { timeout: 60_000 });
  return page.url();
}

/**
 * What the signed-in page shows and keeps, then one message sent from it: the header as the page settles (every
 * reading), the storage, the first send's body and the conversation the server saved for it.
 */
async function sendOne(page: Page, text: string) {
  const headers: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    headers.push(await page.getByTestId('model-selector-name').first().innerText());
    await page.waitForTimeout(500);
  }
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  const sent = page.waitForRequest(
    (r) => r.method() === 'POST' && /\/api\/agents\/chat\//.test(r.url()),
  );
  await page.getByTestId('text-input').fill(text);
  await page.getByTestId('send-button').click();
  const body = (await sent).postDataJSON() as Record<string, unknown>;
  await page.waitForURL(/\/c\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const conversationId = page.url().split('/c/')[1];
  let saved: Record<string, unknown> = {};
  await expect
    .poll(
      async () => {
        const answer = await api(page, 'GET', `/api/convos/${conversationId}`);
        saved = answer.json as Record<string, unknown>;
        return answer.status;
      },
      { timeout: 30_000 },
    )
    .toBe(200);
  return { headers, storage, body, saved };
}

/**
 * One tab: User one signs in and sets up a new chat with `prepare`, then logs out from the account menu; User two
 * signs in in the same tab and sends one message. Returns what User two's side of the tab held.
 */
async function switchAccounts(browser: Browser, prepare: (page: Page) => Promise<void>) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/login');
  await signInAs(page, 'one');
  await prepare(page);
  const oneAddress = decodeURIComponent(page.url());
  await page.getByTestId('nav-user').click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await page.waitForURL(/\/login/);
  const loginAddress = decodeURIComponent(decodeURIComponent(page.url()));
  const addresses = watchAddresses(page);
  await signInAs(page, 'two');
  const seen = await sendOne(page, 'B13 from User two');
  await context.close();
  return { oneAddress, loginAddress, addresses, ...seen };
}

test("B13a: an account switch in one tab never carries User one's chat and settings to User two", async ({
  browser,
}) => {
  const seen = await switchAccounts(browser, async (page) => {
    await page.goto(
      `/c/new?endpoint=MindStone&model=${encodeURIComponent('mindstone/analyst')}&temperature=${MARKER}`,
    );
    await page.getByTestId('text-input').waitFor();
    // Her setting is in her storage, where an account switch could carry it.
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(localStorage)), { timeout: 20_000 })
      .toContain(MARKER);
  });
  // User one's own chat held her setting in its address: what a sign-in would follow.
  expect(seen.oneAddress).toContain(MARKER);
  expect(seen.loginAddress).not.toContain(MARKER);
  expect(seen.loginAddress).not.toContain('analyst');
  expect(seen.addresses.filter((address) => address.includes(MARKER))).toEqual([]);
  expect(seen.headers.filter((text) => /Threat Analyst/.test(text))).toEqual([]);
  expect(seen.storage).not.toContain(MARKER);
  expect(JSON.stringify(seen.body)).not.toContain(MARKER);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(JSON.stringify(seen.saved)).not.toContain(MARKER);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
});

test("B13b: an account switch in one tab never carries User one's own agent to User two", async ({
  browser,
}) => {
  const own = `mindstone/${ids.Research}`;
  const seen = await switchAccounts(browser, async (page) => {
    await page.goto('/c/new');
    const menu = await openMindStoneMenu(page);
    await menu.getByRole('option').filter({ hasText: 'Research' }).first().click();
    await expect(page.getByTestId('model-selector-name').first()).toHaveText('Research');
  });
  expect(seen.loginAddress).not.toContain(ids.Research);
  expect(seen.headers.filter((text) => /ua-|Research/.test(text))).toEqual([]);
  expect(seen.addresses.filter((address) => address.includes(ids.Research))).toEqual([]);
  expect(seen.storage).not.toContain(ids.Research);
  expect(seen.body.model).not.toBe(own);
  expect(JSON.stringify(seen.body)).not.toContain(ids.Research);
  expect(JSON.stringify(seen.saved)).not.toContain(ids.Research);
});

test("B13c: a new tab opened with User one's sign-in address: User two follows its path, never her chat's settings", async ({
  browser,
}) => {
  const oneContext = await browser.newContext();
  const onePage = await oneContext.newPage();
  await onePage.goto('/login');
  await signInAs(onePage, 'one');
  await oneChatWithSetting(onePage);
  const captured = await sessionRunsOut(onePage);
  // The sign-in address holds User one's chat, its agent and her setting.
  expect(decodeURIComponent(decodeURIComponent(captured))).toContain(MARKER);
  await oneContext.close();

  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(captured);
  const addresses = watchAddresses(page);
  await signInAs(page, 'two');
  // The address's path is followed; none of its settings are.
  expect(new URL(page.url()).pathname).toBe('/c/new');
  const seen = await sendOne(page, 'B13c from User two');
  await context.close();
  expect(addresses.filter((address) => address.includes(MARKER))).toEqual([]);
  expect(seen.headers.filter((text) => /Threat Analyst/.test(text))).toEqual([]);
  expect(seen.storage).not.toContain(MARKER);
  expect(JSON.stringify(seen.body)).not.toContain(MARKER);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(JSON.stringify(seen.saved)).not.toContain(MARKER);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
});

test("B13d: the same User signing in again after the session ran out keeps the chat's settings (control)", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/login');
  await signInAs(page, 'one');
  await oneChatWithSetting(page);
  await sessionRunsOut(page);
  const addresses = watchAddresses(page);
  await signInAs(page, 'one');
  const seen = await sendOne(page, 'B13d from User one');
  await context.close();
  expect(addresses.some((address) => address.includes(MARKER))).toBe(true);
  expect(seen.headers.at(-1)).toBe('Threat Analyst');
  expect(seen.body.model).toBe('mindstone/analyst');
  expect(seen.body.temperature).toBe(Number(MARKER));
  expect(seen.saved.temperature).toBe(Number(MARKER));
});

/** User one's address: a new chat with her message text. */
function oneMessageLink(text: string, key: 'prompt' | 'q', withSettings: boolean) {
  const params = new URLSearchParams(
    withSettings ? { endpoint: 'MindStone', model: 'mindstone/analyst', temperature: MARKER } : {},
  );
  params.set(key, text);
  params.set('submit', 'true');
  return `/c/new?${params.toString()}`;
}

/** A new browser context whose every chat send, from any of its pages, is added to `sends`. */
async function watchedContext(browser: Browser, sends: string[]) {
  const context = await browser.newContext();
  context.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/agents\/chat\//.test(request.url())) {
      sends.push(request.postData() ?? '');
    }
  });
  return context;
}

/** Every conversation the page's user has saved, with its messages, as one text. */
async function savedConversations(page: Page) {
  const list = await api(page, 'GET', '/api/convos?limit=100');
  expect(list.status).toBe(200);
  const conversations =
    (list.json as unknown as { conversations?: Array<{ conversationId: string }> }).conversations ??
    [];
  const texts = [JSON.stringify(list.json)];
  for (const { conversationId } of conversations) {
    const messages = await api(page, 'GET', `/api/messages/${conversationId}`);
    texts.push(JSON.stringify(messages.json));
  }
  return { count: conversations.length, text: texts.join('\n') };
}

/** User one signed in in a new tab whose session then runs out as she opens `link`: the tab is on the sign-in page. */
async function oneSessionRunsOutOn(browser: Browser, link: string, sends: string[]) {
  const context = await watchedContext(browser, sends);
  const page = await context.newPage();
  await page.goto('/login');
  await signInAs(page, 'one');
  await page.getByTestId('text-input').waitFor();
  await context.clearCookies();
  await page.goto(link);
  await page.waitForURL(/\/login/, { timeout: 60_000 });
  return page;
}

const B13E_PATHS: Array<{
  label: string;
  key: 'prompt' | 'q';
  withSettings: boolean;
  /** Also checks that none of the link's settings reach User two: his header and his first send. */
  checksSettings?: boolean;
  /** Brings User two in, signed in, on the tab it returns; every chat send of that tab's context goes in `sends`. */
  signIn: (browser: Browser, link: string, sends: string[]) => Promise<Page>;
}> = [
  {
    label: 'her session ran out, then User two signs in in that tab',
    key: 'prompt',
    withSettings: true,
    signIn: async (browser, link, sends) => {
      const page = await oneSessionRunsOutOn(browser, link, sends);
      await signInAs(page, 'two');
      return page;
    },
  },
  {
    label: 'a sign-in address opened in a new tab',
    key: 'q',
    withSettings: true,
    signIn: async (browser, link, sends) => {
      const page = await (await watchedContext(browser, sends)).newPage();
      await page.goto(`/login?redirect_to=${encodeURIComponent(link)}`);
      await signInAs(page, 'two');
      return page;
    },
  },
  {
    label: 'her session ran out and the sign-in page is reloaded, then User two signs in',
    key: 'prompt',
    withSettings: false,
    signIn: async (browser, link, sends) => {
      const page = await oneSessionRunsOutOn(browser, link, sends);
      await page.reload();
      await page.locator('#email').waitFor();
      await signInAs(page, 'two');
      return page;
    },
  },
  {
    label: 'a sign-in through another site',
    key: 'prompt',
    withSettings: true,
    signIn: async (browser, link, sends) => {
      const context = await watchedContext(browser, sends);
      const page = await context.newPage();
      await page.goto(`/login?redirect_to=${encodeURIComponent(link)}`);
      await page.locator('#email').waitFor();
      await expect
        .poll(() => page.evaluate(() => sessionStorage.getItem('post_login_redirect_to')))
        .toBe(link);
      // The other site sets User two's session, and the browser comes back to the Console.
      const signedIn = await context.request.post('/api/auth/login', {
        data: { email: PEOPLE.two.email, password: PASSWORD },
      });
      expect(signedIn.status()).toBe(200);
      await page.goto('/c/new');
      await page.waitForURL(/\/c\//, { timeout: 60_000 });
      return page;
    },
  },
  {
    label: 'User two signs in in another tab, then her tab opens the link',
    key: 'prompt',
    withSettings: true,
    checksSettings: true,
    signIn: async (browser, link, sends) => {
      const context = await watchedContext(browser, sends);
      const page = await context.newPage();
      await page.goto('/login');
      await signInAs(page, 'one');
      await page.getByTestId('text-input').waitFor();
      // User two signs in in the same browser, as another tab does.
      const signedIn = await context.request.post('/api/auth/login', {
        data: { email: PEOPLE.two.email, password: PASSWORD },
      });
      expect(signedIn.status()).toBe(200);
      await page.goto(link);
      await page.waitForURL(/\/c\//, { timeout: 60_000 });
      return page;
    },
  },
];

for (const [index, path] of B13E_PATHS.entries()) {
  test(`B13e-${index + 1}: User one's message text never reaches User two: ${path.label}`, async ({
    browser,
  }) => {
    const text = `B13E-ONE-TEXT-${index + 1}-5c2d`;
    const link = oneMessageLink(text, path.key, path.withSettings);
    const before = await savedConversations(two);
    const sends: string[] = [];
    const page = await path.signIn(browser, link, sends);
    await page.getByTestId('text-input').waitFor();
    // Eight seconds after his sign-in: the page has settled.
    await page.waitForTimeout(8_000);
    expect(sends).toEqual([]);
    await expect(page.getByTestId('text-input')).toHaveValue('');
    expect(decodeURIComponent(page.url())).not.toContain(text);
    // His first send is his own.
    const seen = await sendOne(page, `B13e-${index + 1} from User two`);
    expect(sends).toHaveLength(1);
    expect(sends[0]).not.toContain(text);
    expect(seen.body.text).toBe(`B13e-${index + 1} from User two`);
    expect(JSON.stringify(seen.saved)).not.toContain(text);
    if (path.checksSettings) {
      expect(seen.headers.filter((header) => /Threat Analyst/.test(header))).toEqual([]);
      expect(JSON.stringify(seen.body)).not.toContain(MARKER);
      expect(seen.body.model).not.toBe('mindstone/analyst');
      expect(JSON.stringify(seen.saved)).not.toContain(MARKER);
    }
    await page.context().close();
    // None of his saved conversations holds her text, and only his one send was added.
    const after = await savedConversations(two);
    expect(after.text).not.toContain(text);
    expect(after.count).toBe(before.count + 1);
  });
}

/** `text` as the page keeps a draft of it. */
const encoded = (text: string) => Buffer.from(text, 'utf8').toString('base64');

/** User one, signed in in a new tab, picks Threat Analyst for a new chat and leaves `draft` in its box. */
async function oneLeavesDraftAndModel(browser: Browser, sends: string[], draft: string) {
  const context = await watchedContext(browser, sends);
  const page = await context.newPage();
  await page.goto('/login');
  await signInAs(page, 'one');
  await page.goto('/c/new');
  await page.getByTestId('text-input').waitFor();
  const menu = await openMindStoneMenu(page);
  await menu.getByRole('option').filter({ hasText: 'Threat Analyst' }).first().click();
  await expect(page.getByTestId('model-selector-name').first()).toHaveText('Threat Analyst');
  await page.getByTestId('text-input').fill(draft);
  // The tab has kept both (a draft is kept encoded).
  const stored = () => page.evaluate(() => JSON.stringify(localStorage));
  await expect.poll(stored).toContain(encoded(draft));
  await expect.poll(stored).toContain('mindstone/analyst');
  return page;
}

test("B13g: User two signs in elsewhere in the browser and User one's tab reloads: neither her draft nor her model reaches him", async ({
  browser,
}) => {
  const draft = 'B13G-ONE-DRAFT-9e41';
  const sends: string[] = [];
  const page = await oneLeavesDraftAndModel(browser, sends, draft);
  // User two signs in in the same browser, as another tab does.
  const signedIn = await page.context().request.post('/api/auth/login', {
    data: { email: PEOPLE.two.email, password: PASSWORD },
  });
  expect(signedIn.status()).toBe(200);
  await page.reload();
  await page.getByTestId('text-input').waitFor();
  // Three seconds after the load: the box has had its chance to restore a draft.
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('text-input')).toHaveValue('');
  expect(sends).toEqual([]);
  const seen = await sendOne(page, 'B13g from User two');
  expect(sends).toHaveLength(1);
  expect(sends[0]).not.toContain(draft);
  expect(seen.body.text).toBe('B13g from User two');
  expect(seen.headers.filter((header) => /Threat Analyst/.test(header))).toEqual([]);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(seen.storage).not.toContain(draft);
  expect(seen.storage).not.toContain(encoded(draft));
  expect(JSON.stringify(seen.saved)).not.toContain(draft);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
  // The page was User two's.
  expect((await session(page)).id).toBe((await session(two)).id);
  await page.context().close();
});

test('B13h: User one reloading her own tab keeps her draft and her model (control)', async ({
  browser,
}) => {
  const draft = 'B13H-ONE-DRAFT-2b7c';
  const sends: string[] = [];
  const page = await oneLeavesDraftAndModel(browser, sends, draft);
  await page.reload();
  await page.getByTestId('text-input').waitFor();
  await expect(page.getByTestId('text-input')).toHaveValue(draft, { timeout: 15_000 });
  await expect(page.getByTestId('model-selector-name').first()).toHaveText('Threat Analyst');
  const seen = await sendOne(page, 'B13h from User one');
  expect(seen.body.model).toBe('mindstone/analyst');
  expect((await session(page)).id).toBe((await session(one)).id);
  await page.context().close();
});

/** User one's tab, left as `oneLeavesDraftAndModel` left it, is closed, and a new tab of the browser opens a new chat. */
async function newTabAfterOne(page: Page) {
  const context = page.context();
  await page.close();
  const tab = await context.newPage();
  await tab.goto('/c/new');
  await tab.getByTestId('text-input').waitFor();
  return tab;
}

test("B13i: User two signs in elsewhere in the browser and opens a new tab: neither User one's draft nor her model reaches him", async ({
  browser,
}) => {
  const draft = 'B13I-ONE-DRAFT-5d08';
  const sends: string[] = [];
  const page = await oneLeavesDraftAndModel(browser, sends, draft);
  const signedIn = await page.context().request.post('/api/auth/login', {
    data: { email: PEOPLE.two.email, password: PASSWORD },
  });
  expect(signedIn.status()).toBe(200);
  const tab = await newTabAfterOne(page);
  await tab.waitForTimeout(3_000);
  await expect(tab.getByTestId('text-input')).toHaveValue('');
  expect(sends).toEqual([]);
  const seen = await sendOne(tab, 'B13i from User two');
  expect(sends).toHaveLength(1);
  expect(sends[0]).not.toContain(draft);
  expect(seen.body.text).toBe('B13i from User two');
  expect(seen.headers.filter((header) => /Threat Analyst/.test(header))).toEqual([]);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(seen.storage).not.toContain(draft);
  expect(seen.storage).not.toContain(encoded(draft));
  expect(JSON.stringify(seen.saved)).not.toContain(draft);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
  // The new tab was User two's.
  expect((await session(tab)).id).toBe((await session(two)).id);
  await tab.context().close();
});

test('B13j: a new tab as User one keeps her draft and her model (control)', async ({ browser }) => {
  const draft = 'B13J-ONE-DRAFT-8a61';
  const sends: string[] = [];
  const page = await oneLeavesDraftAndModel(browser, sends, draft);
  const tab = await newTabAfterOne(page);
  await tab.waitForTimeout(3_000);
  const stored = await tab.evaluate(() => JSON.stringify(localStorage));
  expect(stored).toContain(encoded(draft));
  expect(stored).toContain('mindstone/analyst');
  await expect(tab.getByTestId('model-selector-name').first()).toHaveText('Threat Analyst');
  const seen = await sendOne(tab, 'B13j from User one');
  expect(seen.body.model).toBe('mindstone/analyst');
  expect((await session(tab)).id).toBe((await session(one)).id);
  await tab.context().close();
});

test('B13k: a tab left open as User one keeps saving after User two signs in by the form in another tab: a new tab as User two holds neither her draft nor her model', async ({
  browser,
}) => {
  const draft = 'B13K-ONE-DRAFT-3f9a';
  const sends: string[] = [];
  const context = await watchedContext(browser, sends);
  const page = await context.newPage();
  await page.goto('/login');
  await signInAs(page, 'one');
  await page.goto('/c/new');
  await page.getByTestId('text-input').waitFor();
  // User two signs in by the sign-in form in another tab of the same browser.
  await context.clearCookies();
  const other = await context.newPage();
  await other.goto('/login');
  await signInAs(other, 'two');
  await other.getByTestId('text-input').waitFor();
  expect((await session(other)).id).toBe((await session(two)).id);
  await other.close();
  // User one's tab, still open as her, keeps saving: she picks Threat Analyst and leaves a draft.
  await page.bringToFront();
  const menu = await openMindStoneMenu(page);
  await menu.getByRole('option').filter({ hasText: 'Threat Analyst' }).first().click();
  await expect(page.getByTestId('model-selector-name').first()).toHaveText('Threat Analyst');
  await page.getByTestId('text-input').fill(draft);
  // Three seconds: past the wait before a draft is saved.
  await page.waitForTimeout(3_000);
  await page.close();
  const tab = await context.newPage();
  await tab.goto('/c/new');
  await tab.getByTestId('text-input').waitFor();
  await tab.waitForTimeout(3_000);
  await expect(tab.getByTestId('text-input')).toHaveValue('');
  expect(sends).toEqual([]);
  const seen = await sendOne(tab, 'B13k from User two');
  expect(sends).toHaveLength(1);
  expect(sends[0]).not.toContain(draft);
  expect(seen.body.text).toBe('B13k from User two');
  expect(seen.headers.filter((header) => /Threat Analyst/.test(header))).toEqual([]);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(seen.storage).not.toContain(draft);
  expect(seen.storage).not.toContain(encoded(draft));
  expect(JSON.stringify(seen.saved)).not.toContain(draft);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
  // The new tab was User two's.
  expect((await session(tab)).id).toBe((await session(two)).id);
  await context.close();
});

test("B13l: User two's sign-in by the form is held while User one's tab loads her chat in Threat Analyst: his chat starts on his own default", async ({
  browser,
}) => {
  const sends: string[] = [];
  const context = await watchedContext(browser, sends);
  const hers = await context.newPage();
  await hers.goto('/login');
  await signInAs(hers, 'one');
  await hers.getByTestId('text-input').waitFor();
  // Another tab shows the sign-in form, while her session stays with her tab.
  const herCookies = await context.cookies();
  await context.clearCookies();
  const his = await context.newPage();
  await his.goto('/login');
  await his.locator('#email').waitFor();
  await context.addCookies(herCookies);
  // His sign-in by the form, held on its way.
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await his.route('**/api/auth/login', async (route) => {
    await held;
    await route.continue();
  });
  await his.fill('#email', PEOPLE.two.email);
  await his.fill('#password', PASSWORD);
  await his.click('[data-testid="login-button"]');
  // Meanwhile her tab loads her chat in Threat Analyst, with her setting, and keeps its setup.
  await hers.goto(
    `/c/new?endpoint=MindStone&model=${encodeURIComponent('mindstone/analyst')}&temperature=${MARKER}`,
  );
  await hers.getByTestId('text-input').waitFor();
  await expect
    .poll(() => hers.evaluate(() => JSON.stringify(localStorage)), { timeout: 20_000 })
    .toContain(MARKER);
  release();
  await his.waitForURL(/\/c\//, { timeout: 60_000 });
  await his.getByTestId('text-input').waitFor();
  await his.waitForTimeout(3_000);
  expect(sends).toEqual([]);
  const seen = await sendOne(his, 'B13l from User two');
  expect(seen.body.text).toBe('B13l from User two');
  expect(seen.headers.filter((header) => /Threat Analyst/.test(header))).toEqual([]);
  expect(seen.body.model).not.toBe('mindstone/analyst');
  expect(JSON.stringify(seen.body)).not.toContain(MARKER);
  expect(seen.storage).not.toContain(MARKER);
  expect(seen.saved.model).not.toBe('mindstone/analyst');
  expect((await session(his)).id).toBe((await session(two)).id);
  await context.close();
});

test("B13m: User one's saved favorites never show in User two's sidebar, while his favorites load or after", async ({
  browser,
}) => {
  const favorite = { model: 'mindstone/analyst', endpoint: 'MindStone' };
  const set = await api(one, 'POST', '/api/user/settings/favorites', { favorites: [favorite] });
  expect(set.status).toBe(200);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto('/login');
    await signInAs(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    // Her favorite shows in her sidebar, and her tab keeps it.
    await expect(
      page.getByTestId('favorite-item').filter({ hasText: 'Threat Analyst' }).first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('favorites') ?? ''))
      .toContain('mindstone/analyst');
    // User two signs in in the same browser, as another tab does; her tab closes.
    const signedIn = await context.request.post('/api/auth/login', {
      data: { email: PEOPLE.two.email, password: PASSWORD },
    });
    expect(signedIn.status()).toBe(200);
    await page.close();
    const tab = await context.newPage();
    // Every favorite item the tab ever shows, from its first paint.
    await tab.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { __favoritesSeen: string[] }).__favoritesSeen = seen;
      new MutationObserver(() => {
        document.querySelectorAll('[data-testid="favorite-item"]').forEach((item) => {
          const text = (item as HTMLElement).innerText || item.textContent || '';
          if (!seen.includes(text)) seen.push(text);
        });
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    // His favorites held, so the sidebar shows what the tab had before his arrive.
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await tab.route('**/api/user/settings/favorites', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue().catch(() => undefined);
    });
    const favoritesSeen = () =>
      tab.evaluate(() => (window as unknown as { __favoritesSeen: string[] }).__favoritesSeen);
    await tab.goto('/c/new');
    await tab.getByTestId('text-input').waitFor();
    await tab.waitForTimeout(3_000);
    expect((await favoritesSeen()).filter((text) => /Threat Analyst/.test(text))).toEqual([]);
    expect(await tab.evaluate(() => localStorage.getItem('favorites') ?? '')).not.toContain(
      'mindstone/analyst',
    );
    release();
    await tab.waitForTimeout(3_000);
    expect((await favoritesSeen()).filter((text) => /Threat Analyst/.test(text))).toEqual([]);
    expect(
      await tab.getByTestId('favorite-item').filter({ hasText: 'Threat Analyst' }).count(),
    ).toBe(0);
    expect((await session(tab)).id).toBe((await session(two)).id);
  } finally {
    await context.close();
    await api(one, 'POST', '/api/user/settings/favorites', { favorites: [] });
  }
});

test("B13n: User one's logout, then User two's sign-in by the form in the same tab: none of her favorites shows in his sidebar", async ({
  browser,
}) => {
  const favorite = { model: 'mindstone/analyst', endpoint: 'MindStone' };
  const set = await api(one, 'POST', '/api/user/settings/favorites', { favorites: [favorite] });
  expect(set.status).toBe(200);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    // Every favorite item the tab shows, with the account signed in at the time, from the tab's first load.
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { __favoritesSeen: string[] }).__favoritesSeen = seen;
      new MutationObserver(() => {
        document.querySelectorAll('[data-testid="favorite-item"]').forEach((item) => {
          const text = (item as HTMLElement).innerText || item.textContent || '';
          if (!seen.includes(text)) seen.push(text);
        });
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    const favoritesSeen = () =>
      page.evaluate(() => (window as unknown as { __favoritesSeen: string[] }).__favoritesSeen);
    const hers = (texts: string[]) =>
      texts.filter((text) => /Threat Analyst|mindstone\/analyst/.test(text));
    await page.goto('/login');
    await signInAs(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    // Her favorite shows in her sidebar.
    await expect(
      page.getByTestId('favorite-item').filter({ hasText: 'Threat Analyst' }).first(),
    ).toBeVisible({ timeout: 30_000 });
    // Her logout from the account menu.
    await page.getByTestId('nav-user').click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await page.waitForURL(/\/login/);
    await page.evaluate(() => {
      (window as unknown as { __favoritesSeen: string[] }).__favoritesSeen.length = 0;
    });
    // His sign-in by the form in the same tab, with his favorites read held.
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/user/settings/favorites', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue().catch(() => undefined);
    });
    await signInAs(page, 'two');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(3_000);
    expect(hers(await favoritesSeen())).toEqual([]);
    release();
    await page.waitForTimeout(3_000);
    expect(hers(await favoritesSeen())).toEqual([]);
    expect(hers(await page.getByTestId('favorite-item').allInnerTexts())).toEqual([]);
    expect((await session(page)).id).toBe((await session(two)).id);
  } finally {
    await context.close();
    await api(one, 'POST', '/api/user/settings/favorites', { favorites: [] });
  }
});

test("B13o: User one's logout, then her own sign-in by the form in the same tab and a reload: no deletion goes out for a paste she sent", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const fileId = crypto.randomUUID();
    const deletes: string[] = [];
    // Her files list, answered by the test: this harness doesn't keep an upload.
    await page.route('**/api/files**', async (route) => {
      const request = route.request();
      if (request.method() === 'DELETE') {
        deletes.push(request.postData() ?? '');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'ok' }),
        });
        return;
      }
      if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/files') {
        const now = new Date().toISOString();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              file_id: fileId,
              filename: 'pasted-text.txt',
              filepath: `/uploads/u/${fileId}__pasted-text.txt`,
              source: 'local',
              type: 'text/plain',
              bytes: 12,
              embedded: false,
              object: 'file',
              usage: 1,
              createdAt: now,
              updatedAt: now,
            },
          ]),
        });
        return;
      }
      await route.continue();
    });
    await page.goto('/login');
    await signInAs(page, 'one');
    await page.goto('/c/new');
    await page.getByTestId('text-input').waitFor();
    // A paste she sent, and this tab's discard of it, still waiting for its record.
    await page.evaluate((id) => {
      localStorage.setItem(
        'librechat-submitted-paste-file-ids',
        JSON.stringify({ [id]: Date.now() }),
      );
      sessionStorage.setItem('librechat-pending-file-discards', JSON.stringify({ '0': [id] }));
    }, fileId);
    // Her logout from the account menu, then her own sign-in by the form in the same tab.
    await page.getByTestId('nav-user').click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await page.waitForURL(/\/login/);
    await signInAs(page, 'one');
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(6_000);
    expect(deletes).toEqual([]);
    // Her reload in the same tab: the discard is read again, and the mark still spares the paste.
    await page.reload();
    await page.getByTestId('text-input').waitFor();
    await page.waitForTimeout(8_000);
    expect(deletes).toEqual([]);
    expect(
      await page.evaluate(() => localStorage.getItem('librechat-submitted-paste-file-ids')),
    ).toContain(fileId);
    expect((await session(page)).id).toBe((await session(one)).id);
  } finally {
    await context.close();
  }
});

test("B13f: a signed-in caller's link naming someone else's own agent never keeps it", async () => {
  const theirs = `mindstone/${ids.Research}`;
  for (const [who, page] of [
    ['admin', admin],
    ['two', two],
  ] as const) {
    await page.goto(`/c/new?endpoint=MindStone&model=${encodeURIComponent(theirs)}`);
    await page.getByTestId('text-input').waitFor();
    const seen = await sendOne(page, `B13f from ${who}`);
    expect([who, seen.headers.filter((text) => /Your agent|ua-|Research/.test(text))]).toEqual([
      who,
      [],
    ]);
    expect([who, seen.body.model]).not.toEqual([who, theirs]);
    expect([who, JSON.stringify(seen.body).includes(ids.Research)]).toEqual([who, false]);
    expect([who, JSON.stringify(seen.saved).includes(ids.Research)]).toEqual([who, false]);
  }
});

test('B14: names held 3 s: the picker opens as a menu for an owner, the header shows no raw id, and an immediate send reaches the agent the User picked', async () => {
  // User one picks Research, so a new chat starts on it.
  await one.goto('/c/new');
  const picker = await openMindStoneMenu(one);
  await picker.getByRole('option').filter({ hasText: 'Research' }).first().click();
  await expect(one.getByTestId('model-selector-name').first()).toHaveText('Research');
  let hold = true;
  await one.route('**/api/mindstone-model-names*', async (route) => {
    if (hold) await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue().catch(() => undefined);
  });
  try {
    await one.goto('/c/new');
    await one.getByTestId('text-input').waitFor();
    const header = await one.getByTestId('model-selector-name').first().innerText();
    expect(header).not.toMatch(/ua-|mindstone\//);
    await one.getByTestId('model-selector-button').click();
    await one.locator('#endpoint-MindStone-menu').click();
    // MindStone's own menu, not the one-agent shortcut (which would close the picker on the shared agent).
    await expect(
      one
        .getByRole('listbox')
        .filter({ has: one.getByRole('option', { name: /mindstone\/default|Juniper/ }) }),
    ).toBeVisible();
    await one.keyboard.press('Escape');
    await one.keyboard.press('Escape');
    const sent = one.waitForRequest(
      (r) => r.method() === 'POST' && /\/api\/agents\/chat\//.test(r.url()),
    );
    await one.getByTestId('text-input').fill('B14 at once');
    await one.getByTestId('send-button').click();
    expect((await sent).postDataJSON().model).toBe(`mindstone/${ids.Research}`);
    await expect(one.getByText(STUB_REPLY, { exact: true }).last()).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    hold = false;
    await one.unroute('**/api/mindstone-model-names*');
  }
});
