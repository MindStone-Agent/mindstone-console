/**
 * A chat whose agent left the model list (console #263), in a real browser: the Console sends the chat's own
 * `mindstone/<id>`, from the chat (opened by its URL or from the conversation list) and from a stale link, and shows
 * the gateway's answer. Nothing switches to another agent unsaid, and the header and the reply labels never claim
 * the default agent answered a turn it didn't.
 *
 * The install (e2e/setup/fake-mindstone-gateway.js): Rhea (`default`), Aria, Scout (Users could use it) and Vault
 * (Admins only). Ada is the Admin, Uma a User with her own User agent, Notes. Before the removal each opens a chat
 * with Scout and Uma one with Notes; then Scout and Vault are removed, and Notes is deleted. Each test stands on
 * its own after that setup, so any one of them can be run alone (`--grep`).
 *
 *   T1   Admin, Scout's chat opened by its URL: the refusal, the header and the label not Rhea
 *   T11  Admin, the same chat: Scout's earlier reply reads as the sender, "MindStone" (T1 checks the refusal's)
 *   T2   Admin, a stale link to Scout: the refusal
 *   T3   Admin, Scout's chat opened from the conversation list, with no page load: the refusal
 *   T4   User, Scout's chat by its URL: the refusal; Scout's earlier reply reads "MindStone"
 *   T5   User, a stale link to Scout: the refusal
 *   T6   User, a stale link to Vault (Admins only): the default agent answers, and nothing says Vault existed
 *   T7   User, a stale link to an id that never existed: the same page as T6, apart from the id
 *   T8   Admin, a stale link to an id that never existed: the gateway's refusal as plain text, no default answer
 *   T9   User, her deleted User agent's chat: one plain sentence, never a default answer
 *   T10  User, a stale link to another user's User agent: the same page as a ua- id that never existed
 */
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';

const GATEWAY = `http://127.0.0.1:${process.env.E2E_MINDSTONE_GATEWAY_PORT || '8893'}`;
const PASSWORD = 'e2e-mindstone-263-pass';
const ADMIN = { name: 'Ada', email: 'ada-263@example.test' };
const USER = { name: 'Uma', email: 'uma-263@example.test' };
const NOTES = 'ua-notes0000001';
const SCOUT_REMOVED = 'Scout was removed. Start a new chat with another agent.';
const DEFAULT_ANSWER = 'Rhea (default) answered.';
const unavailable = (id: string) =>
  `The agent ${id} isn't available. Start a new chat with another agent.`;
const link = (model: string) => `/c/new?endpoint=MindStone&model=${encodeURIComponent(model)}`;

/**
 * Opens a link that names a model, and waits for the chat to take it: the composer reads the link's settings and
 * then drops them from the address (useQueryParams), and a message sent before that can be lost to the new chat it
 * starts.
 */
async function openLink(page: Page, model: string) {
  await page.goto(link(model));
  await page.waitForURL((url) => url.pathname === '/c/new' && !url.searchParams.has('model'));
}

type GatewayEntry = {
  audience: string;
  userId: string | null;
  model: string;
  kind: 'answered' | 'refused' | 'utility';
  code?: string;
  runsAs?: string;
};

async function gatewayLog(): Promise<GatewayEntry[]> {
  return (await fetch(`${GATEWAY}/__log`)).json();
}
const chatTurns = async () => (await gatewayLog()).filter((entry) => entry.kind !== 'utility');
async function control(path: string, body: unknown = {}) {
  const response = await fetch(`${GATEWAY}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
}

async function login(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('[data-testid="login-button"]');
  await page.waitForURL(/\/c\//, { timeout: 60_000 });
  return page;
}

/** The signed-in user, and a token for the Console's own API, from the page's session. */
async function session(page: Page): Promise<{ token: string; id: string; role: string }> {
  const response = await page.request.post('/api/auth/refresh');
  expect(response.status()).toBe(200);
  const { token, user } = await response.json();
  return { token, id: String(user.id ?? user._id), role: user.role };
}

/** The error box a failed reply is drawn in (MessageContent's ErrorBox: role "alert"), inside the conversation. */
const errorBoxes = (page: Page) => page.locator('main').getByRole('alert');
const header = (page: Page) => page.getByTestId('model-selector-name').first();
const labels = (page: Page) => page.getByTestId('message-sender-label').allInnerTexts();

/**
 * Sends one message and waits for the gateway to receive its chat and the reply to show. Returns the gateway's
 * record of that chat. A `tag` lets the stand-in title the chat, so the conversation list can find it.
 */
async function send(page: Page, text: string, shows: string): Promise<GatewayEntry> {
  const before = (await chatTurns()).length;
  await page.getByTestId('text-input').fill(text);
  await page.getByTestId('send-button').click();
  await expect.poll(async () => (await chatTurns()).length, { timeout: 30_000 }).toBe(before + 1);
  await expect(page.getByText(shows, { exact: true }).last()).toBeVisible({ timeout: 30_000 });
  // The send button returns once the reply is done.
  await expect(page.getByTestId('send-button')).toBeVisible({ timeout: 30_000 });
  return (await chatTurns())[before];
}

/** What the conversation shows, for comparing two chats that must read alike apart from an id. */
async function shown(page: Page, id: string): Promise<string> {
  const text = await page.locator('main').innerText();
  return text
    .split(id)
    .join('<id>')
    .replace(/\b(now|\d+ (?:seconds?|minutes?) ago)\b/g, '<time>');
}

async function storedModel(page: Page, conversationId: string): Promise<string> {
  const { token } = await session(page);
  const response = await page.request.get(`/api/convos/${conversationId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).model;
}
const idOf = (page: Page) => new URL(page.url()).pathname.split('/').pop() as string;

test.describe.configure({ mode: 'serial' });

let admin: Page;
let user: Page;
let userId: string;
const chats: Record<'adminByUrl' | 'adminFromList' | 'userByUrl' | 'userNotes', string> = {
  adminByUrl: '',
  adminFromList: '',
  userByUrl: '',
  userNotes: '',
};

test.beforeAll(async ({ browser, request }) => {
  for (const person of [ADMIN, USER]) {
    const registered = await request.post('/api/auth/register', {
      data: {
        name: person.name,
        username: person.name.toLowerCase(),
        email: person.email,
        password: PASSWORD,
        confirm_password: PASSWORD,
      },
    });
    expect(registered.status(), `register ${person.email}`).toBe(200);
  }
  admin = await login(browser, ADMIN.email);
  user = await login(browser, USER.email);
  expect((await session(admin)).role).toBe('ADMIN');
  const userSession = await session(user);
  expect(userSession.role).toBe('USER');
  userId = userSession.id;
  await control('/__userAgent', { id: NOTES, owner: userId, name: 'Notes' });
  await control('/__userAgent', { id: 'ua-other000001', owner: 'someone-else', name: 'Ledger' });

  // Before the removal: each chat is answered by its own agent (the control for everything below).
  await openLink(admin, 'mindstone/scout');
  await expect(header(admin)).toHaveText('Scout');
  expect((await send(admin, 'Hello Scout TAG-adminurl', 'Scout (scout) answered.')).runsAs).toBe(
    'scout',
  );
  chats.adminByUrl = idOf(admin);
  await openLink(admin, 'mindstone/scout');
  expect((await send(admin, 'Hello Scout TAG-adminlist', 'Scout (scout) answered.')).runsAs).toBe(
    'scout',
  );
  chats.adminFromList = idOf(admin);
  await openLink(user, 'mindstone/scout');
  expect((await send(user, 'Hello Scout TAG-userurl', 'Scout (scout) answered.')).runsAs).toBe(
    'scout',
  );
  chats.userByUrl = idOf(user);
  await openLink(user, `mindstone/${NOTES}`);
  expect((await send(user, 'Hello Notes', `Notes (${NOTES}) answered.`)).runsAs).toBe(NOTES);
  chats.userNotes = idOf(user);

  await control('/__remove');
  await control('/__deleteUserAgent', { id: NOTES });
  // The admin proxy clears the Console's kept agent names after a removal; the stand-in's removal doesn't go
  // through it, so the names' 10 s are waited out.
  await admin.waitForTimeout(11_000);
});

test.afterAll(async () => {
  await admin?.context().close();
  await user?.context().close();
});

test("T1: an Admin's chat with a removed agent, opened by its URL, sends its id and shows the refusal", async () => {
  await admin.goto(`/c/${chats.adminByUrl}`);
  await expect(header(admin)).toHaveText('mindstone/scout');
  const turn = await send(admin, 'Are you still there?', SCOUT_REMOVED);
  expect(turn).toMatchObject({
    model: 'mindstone/scout',
    audience: 'owner',
    kind: 'refused',
    code: 'agent_removed',
  });
  await expect(header(admin)).toHaveText('mindstone/scout');
  expect((await labels(admin)).at(-1)).toBe('MindStone');
  expect(await storedModel(admin, chats.adminByUrl)).toBe('mindstone/scout');
  await expect(admin.getByText(DEFAULT_ANSWER)).toHaveCount(0);
});

test("T11: an Admin sees a removed agent's earlier reply labeled MindStone (T1 checks the refusal's label)", async () => {
  const names = admin.waitForResponse((response) =>
    response.url().includes('/api/mindstone-model-names'),
  );
  await admin.goto(`/c/${chats.adminByUrl}`);
  await names;
  await expect(admin.getByText('Scout (scout) answered.')).toBeVisible();
  // A label that would change on the names has changed by now.
  await admin.waitForTimeout(500);
  const shownLabels = await labels(admin);
  expect(shownLabels[0]).toBe('MindStone');
  expect(shownLabels.every((label) => label === 'MindStone')).toBe(true);
});

test("T2: an Admin's stale link to a removed agent sends its id and shows the refusal", async () => {
  await openLink(admin, 'mindstone/scout');
  await expect(header(admin)).toHaveText('mindstone/scout');
  const turn = await send(admin, 'From a stale link', SCOUT_REMOVED);
  expect(turn).toMatchObject({ model: 'mindstone/scout', kind: 'refused', code: 'agent_removed' });
  expect(await labels(admin)).toEqual(['MindStone']);
  expect(await storedModel(admin, idOf(admin))).toBe('mindstone/scout');
});

test("T3: an Admin's chat with a removed agent, opened from the conversation list, sends its id", async () => {
  await admin.goto('/c/new');
  const row = admin.getByTestId('convo-item').filter({ hasText: 'TAG-adminlist' });
  await expect(row).toHaveCount(1);
  await row.click();
  await admin.waitForURL(`**/c/${chats.adminFromList}`);
  await expect(header(admin)).toHaveText('mindstone/scout');
  const turn = await send(admin, 'Opened from the list', SCOUT_REMOVED);
  expect(turn).toMatchObject({ model: 'mindstone/scout', kind: 'refused', code: 'agent_removed' });
  await expect(admin.getByText(/is not available for MindStone/)).toHaveCount(0);
  await expect(errorBoxes(admin)).toHaveCount(0);
  expect((await labels(admin)).at(-1)).toBe('MindStone');
});

test("T4: a User's chat with a removed agent Users could use shows the refusal; its earlier reply reads MindStone", async () => {
  await user.goto(`/c/${chats.userByUrl}`);
  await expect(header(user)).toHaveText('mindstone/scout');
  const turn = await send(user, 'Are you still there?', SCOUT_REMOVED);
  expect(turn).toMatchObject({
    model: 'mindstone/scout',
    audience: 'non_owner',
    kind: 'refused',
    code: 'agent_removed',
  });
  expect(await labels(user)).toEqual(['MindStone', 'MindStone']);
  await expect(header(user)).not.toHaveText('Rhea');
  expect(await storedModel(user, chats.userByUrl)).toBe('mindstone/scout');
});

test("T5: a User's stale link to a removed agent Users could use shows the refusal", async () => {
  await openLink(user, 'mindstone/scout');
  const turn = await send(user, 'From a stale link', SCOUT_REMOVED);
  expect(turn).toMatchObject({ model: 'mindstone/scout', kind: 'refused', code: 'agent_removed' });
  expect(await labels(user)).toEqual(['MindStone']);
});

test("T6 and T7: a User's stale link to an Admins-only removed agent reads as one to an id that never existed", async () => {
  await openLink(user, 'mindstone/vault');
  await expect(header(user)).toHaveText('mindstone/vault');
  const vault = await send(user, 'Who is there?', DEFAULT_ANSWER);
  expect(vault).toMatchObject({ model: 'mindstone/vault', kind: 'answered', runsAs: 'default' });
  expect(await labels(user)).toEqual(['MindStone']);
  const vaultPage = await shown(user, 'vault');
  expect(vaultPage).not.toMatch(/Vault/);

  await openLink(user, 'mindstone/nobody263');
  await expect(header(user)).toHaveText('mindstone/nobody263');
  const nobody = await send(user, 'Who is there?', DEFAULT_ANSWER);
  expect(nobody).toMatchObject({
    model: 'mindstone/nobody263',
    kind: 'answered',
    runsAs: 'default',
  });
  expect(await shown(user, 'nobody263')).toBe(vaultPage);
});

test("T8: an Admin's stale link to an id that never existed shows the gateway's refusal as plain text", async () => {
  const refusal =
    "The model mindstone/nobody263 isn't available: no model provider on this gateway has it. Choose another model, or add the provider that serves it.";
  await openLink(admin, 'mindstone/nobody263');
  const turn = await send(admin, 'Anyone?', refusal);
  expect(turn).toMatchObject({
    model: 'mindstone/nobody263',
    kind: 'refused',
    code: 'model_not_found',
  });
  await expect(admin.getByText(DEFAULT_ANSWER)).toHaveCount(0);
  await expect(admin.getByText(/model_not_found/)).toHaveCount(0);
  await expect(errorBoxes(admin)).toHaveCount(0);
  expect(await labels(admin)).toEqual(['MindStone']);
});

test("T9: a User's deleted User agent's chat shows one plain sentence, never a default answer", async () => {
  await user.goto(`/c/${chats.userNotes}`);
  await expect(header(user)).toHaveText(`mindstone/${NOTES}`);
  const turn = await send(user, 'Still there?', unavailable(NOTES));
  expect(turn).toMatchObject({
    model: `mindstone/${NOTES}`,
    kind: 'refused',
    code: 'agent_unavailable',
  });
  await expect(user.getByText(DEFAULT_ANSWER)).toHaveCount(0);
  await expect(user.getByText(/there is no agent with that id/)).toHaveCount(0);
  await expect(errorBoxes(user)).toHaveCount(0);
  expect((await labels(user)).at(-1)).toBe('MindStone');
  expect(await storedModel(user, chats.userNotes)).toBe(`mindstone/${NOTES}`);
});

test("T10: a User's stale link to another user's User agent reads as one to a ua- id that never existed", async () => {
  await openLink(user, 'mindstone/ua-other000001');
  const other = await send(user, 'Hello?', unavailable('ua-other000001'));
  expect(other).toMatchObject({
    model: 'mindstone/ua-other000001',
    kind: 'refused',
    code: 'agent_unavailable',
  });
  await expect(errorBoxes(user)).toHaveCount(0);
  const otherPage = await shown(user, 'ua-other000001');
  expect(otherPage).not.toMatch(/Ledger/);

  await openLink(user, 'mindstone/ua-never000001');
  const never = await send(user, 'Hello?', unavailable('ua-never000001'));
  expect(never).toMatchObject({
    model: 'mindstone/ua-never000001',
    kind: 'refused',
    code: 'agent_unavailable',
  });
  expect(await shown(user, 'ua-never000001')).toBe(otherPage);
});
