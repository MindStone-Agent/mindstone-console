/**
 * Marking a memory from the chat (console #432), in a real browser against the real gateway: the gateway recalls a
 * memory file into a turn (its lexical recall, no embedding model), the "Memories in this chat" panel lists it, and a
 * mark moves the memory's count in the gateway's own record (the file's front matter, read through the harness).
 *
 *   MK1  the Admin on the default agent: the panel lists the recalled memory by title; This helped counts it (times
 *        used 1, in the page and in the file), a second This helped says it's already counted (still 1), and This
 *        prevented a mistake counts that (prevented 1); after a reload the panel lists it again
 *   MK2  User one on her own agent: the same panel; This helped counts it (times used 1, in the page and in her
 *        agent's file), and a second click says it's already counted (still 1)
 *   MK3  across people: User two can't list or mark through User one's conversation, on her agent or his own (the
 *        Console's 404), nor through his own conversation on her agent (the gateway's agent_unavailable), and her
 *        conversation's page shows him no panel; User one can't use the Admin pages' route, and the Admin can't use
 *        User one's agent, with her conversation or his own; her file's counts don't move
 *   MK4  no panel: a chat that recalls nothing shows none, User one on the default agent asks nothing, and a shared
 *        link of the Admin's chat shows no panel and asks nothing
 * Screenshots of each state are kept in the run's output folder.
 */
import crypto from 'crypto';
import { expect, test } from '@playwright/test';
import type { Page, Response, TestInfo } from '@playwright/test';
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
  session,
} from './real';

needsRealGateway();
test.describe.configure({ mode: 'serial' });

const TOKEN = crypto.randomBytes(4).toString('hex');
const BELL = { name: `mk1-heron-${TOKEN}.md`, title: `Heron bell tower ${TOKEN}` };
const QUARRY = { name: `mk2-ibis-${TOKEN}.md`, title: `Ibis quarry ledge ${TOKEN}` };
const COUNTED_HITS = (n: number) => `Counted. Times used: ${n}`;
const COUNTED_PREVENTED = (n: number) => `Counted. Prevented a mistake: ${n}`;
const CAPPED = 'Already counted today for this chat.';

let admin: Page;
let one: Page;
let two: Page;
const agents: Record<'one' | 'two', string> = { one: '', two: '' };
/** The conversations MK1 and MK2 made, and the memory MK2 marked. */
const made: { adminChat?: string; oneChat?: string; oneMemory?: string } = {};

/** A memory file as the gateway keeps one: its title in the front matter, its words in the body. */
const memoryText = (title: string) =>
  `---\nname: ${title}\n---\n\n${title} is where the notes are kept.\n`;

test.beforeAll(async ({ browser, request }) => {
  await registerPeople(request);
  // Recall on before User one's agent is made: a new agent gets Ranked Recall when the install has it.
  await control('POST', '/__control/memory', { on: true });
  admin = await login(browser, 'admin');
  one = await login(browser, 'one');
  two = await login(browser, 'two');
  expect((await session(admin)).role).toBe('ADMIN');
  expect((await session(one)).role).toBe('USER');
  agents.one = (await createAgent(one, 'Marks', 'Keeps field notes.')).id;
  agents.two = (await createAgent(two, 'Ledger', 'Keeps the ledger.')).id;
  await control('POST', '/__control/memory-file', {
    name: BELL.name,
    text: memoryText(BELL.title),
  });
  await control('POST', '/__control/memory-file', {
    agentId: agents.one,
    name: QUARRY.name,
    text: memoryText(QUARRY.title),
  });
  await namesHold(one, 'mindstone/default', `mindstone/${agents.one}`);
  await namesHold(two, `mindstone/${agents.two}`);
});

test.afterAll(async () => {
  await control('POST', '/__control/memory', { on: false });
  for (const page of [admin, one, two]) {
    await page?.context().close();
  }
});

/** Every response to a `/memories` read the page gets, from now on. */
function watchMemories(page: Page) {
  const seen: Response[] = [];
  page.on('response', (response) => {
    if (/\/memories(\?|$)/.test(new URL(response.url()).pathname)) seen.push(response);
  });
  return seen;
}

/** Picks a row in MindStone's menu by its name, sends one message and waits for the stub's reply; the chat's id. */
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
  return page.url().split('/c/')[1];
}

/** The panel's row for a memory, once the panel is shown and opened. */
async function openRow(page: Page, title: string) {
  const panel = page.getByTestId('ms-marks');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  const toggle = page.getByTestId('ms-marks-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const row = page.getByTestId('ms-marks-row').filter({ hasText: title });
  await expect(row).toBeVisible();
  return row;
}

async function shot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: false });
  await info.attach(name, { path, contentType: 'image/png' });
}

/** The marked memory's counts in the gateway's own record. */
const fields = (name: string, agentId?: string) =>
  control('POST', '/__control/memory-fields', {
    name,
    ...(agentId ? { agentId } : {}),
  }) as Promise<{
    hits: number | null;
    prevented: number | null;
  }>;

test('MK1: the Admin marks a recalled memory on the default agent, and its count moves', async () => {
  const info = test.info();
  expect(await fields(BELL.name)).toEqual({ hits: null, prevented: null });
  made.adminChat = await chatWith(admin, 'Juniper', `What do you know about the ${BELL.title}?`);
  const row = await openRow(admin, BELL.title);
  await expect(row.getByTestId('ms-marks-title')).toHaveText(BELL.title);
  await expect(row.getByTestId('ms-marks-meta')).toContainText('Recalled automatically');
  await expect(admin.getByTestId('ms-marks-cap')).toContainText('once as "This helped"');
  await shot(admin, info, 'mk1-listed');

  await row.getByRole('button', { name: 'This helped' }).click();
  await expect(row.getByTestId('ms-marks-counted')).toHaveText(COUNTED_HITS(1));
  expect(await fields(BELL.name)).toEqual({ hits: 1, prevented: null });
  await shot(admin, info, 'mk1-counted');

  await row.getByRole('button', { name: 'This helped' }).click();
  await expect(row.getByTestId('ms-marks-capped')).toHaveText(CAPPED);
  await expect(row.getByTestId('ms-marks-counted')).toHaveText(COUNTED_HITS(1));
  expect(await fields(BELL.name)).toEqual({ hits: 1, prevented: null });
  await shot(admin, info, 'mk1-already-counted');

  await row.getByRole('button', { name: 'This prevented a mistake' }).click();
  await expect(row.getByTestId('ms-marks-counted')).toHaveText(COUNTED_PREVENTED(1));
  expect(await fields(BELL.name)).toEqual({ hits: 1, prevented: 1 });

  await admin.reload();
  const again = await openRow(admin, BELL.title);
  await expect(again.getByTestId('ms-marks-meta')).toContainText('Recalled automatically');
  await shot(admin, info, 'mk1-reload');
});

test('MK2: User one marks a recalled memory on her own agent, and its count moves in the page and in her agent’s record', async () => {
  const info = test.info();
  expect(await fields(QUARRY.name, agents.one)).toEqual({ hits: null, prevented: null });
  made.oneChat = await chatWith(one, 'Marks', `Where is the ${QUARRY.title}?`);
  const row = await openRow(one, QUARRY.title);
  await shot(one, info, 'mk2-listed');
  await row.getByRole('button', { name: 'This helped' }).click();
  await expect(row.getByTestId('ms-marks-counted')).toHaveText(COUNTED_HITS(1));
  expect(await fields(QUARRY.name, agents.one)).toEqual({ hits: 1, prevented: null });
  await shot(one, info, 'mk2-counted');
  await row.getByRole('button', { name: 'This helped' }).click();
  await expect(row.getByTestId('ms-marks-capped')).toHaveText(CAPPED);
  await expect(row.getByTestId('ms-marks-counted')).toHaveText(COUNTED_HITS(1));
  expect(await fields(QUARRY.name, agents.one)).toEqual({ hits: 1, prevented: null });
  await shot(one, info, 'mk2-already-counted');
  // The memory's id, for MK3: from her own list, through her own route.
  const listed = await api(
    one,
    'GET',
    `/api/mindstone/agents/${agents.one}/conversations/${made.oneChat}/memories`,
  );
  expect(listed.status).toBe(200);
  const memories = (
    listed.json as unknown as { memories: Array<{ memoryId: string; title?: string }> }
  ).memories;
  made.oneMemory = memories.find((memory) => memory.title === QUARRY.title)?.memoryId;
  expect(made.oneMemory).toBeTruthy();
});

test("MK3: no one reaches another person's conversation, list or mark", async () => {
  const info = test.info();
  const her = made.oneChat as string;
  const mark = { memoryId: made.oneMemory, conversationId: her, outcome: 'helped' };
  // User two on User one's agent, naming her conversation: the Console's own 404 (the conversation isn't his), and
  // nothing reaches the gateway.
  const onHers = await api(
    two,
    'GET',
    `/api/mindstone/agents/${agents.one}/conversations/${her}/memories`,
  );
  expect([onHers.status, onHers.json.code]).toEqual([404, 'conversation_not_found']);
  const markOnHers = await api(
    two,
    'POST',
    `/api/mindstone/agents/${agents.one}/memory/feedback`,
    mark,
  );
  expect([markOnHers.status, markOnHers.json.code]).toEqual([404, 'conversation_not_found']);
  // User two on User one's agent, naming his own conversation: the Console lets it through, and the gateway answers
  // with its own not-found for an agent he can't use.
  const his = await chatWith(two, 'Ledger', `Hello ledger ${TOKEN}`);
  const onHersWithHis = await api(
    two,
    'GET',
    `/api/mindstone/agents/${agents.one}/conversations/${his}/memories`,
  );
  expect([onHersWithHis.status, onHersWithHis.json.code]).toEqual([404, 'agent_unavailable']);
  const markOnHersWithHis = await api(
    two,
    'POST',
    `/api/mindstone/agents/${agents.one}/memory/feedback`,
    { ...mark, conversationId: his },
  );
  expect([markOnHersWithHis.status, markOnHersWithHis.json.code]).toEqual([
    404,
    'agent_unavailable',
  ]);
  // User two on his own agent, naming her conversation: the Console's own 404.
  const onHis = await api(
    two,
    'GET',
    `/api/mindstone/agents/${agents.two}/conversations/${her}/memories`,
  );
  expect([onHis.status, onHis.json.code]).toEqual([404, 'conversation_not_found']);
  const markOnHis = await api(
    two,
    'POST',
    `/api/mindstone/agents/${agents.two}/memory/feedback`,
    mark,
  );
  expect([markOnHis.status, markOnHis.json.code]).toEqual([404, 'conversation_not_found']);
  // Her conversation's page, opened by him: no panel, and no list read answers him.
  const reads = watchMemories(two);
  await two.goto(`/c/${her}`);
  await two.waitForTimeout(6_000);
  await expect(two.getByTestId('ms-marks')).toHaveCount(0);
  expect(reads.filter((response) => response.status() < 300).map((r) => r.url())).toEqual([]);
  await shot(two, info, 'mk3-her-conversation-as-two');
  // User one on the Admin pages' route: the Admin role check's 403.
  const oneAsAdmin = await api(one, 'GET', `/api/mindstone/admin/conversations/${her}/memories`);
  expect(oneAsAdmin.status).toBe(403);
  // The Admin on User one's agent, naming her conversation: the Console's own 404.
  const adminOnHers = await api(
    admin,
    'GET',
    `/api/mindstone/agents/${agents.one}/conversations/${her}/memories`,
  );
  expect([adminOnHers.status, adminOnHers.json.code]).toEqual([404, 'conversation_not_found']);
  // The Admin on User one's agent, naming the Admin's own conversation: the gateway's own not-found.
  const adminOnHersOwn = await api(
    admin,
    'GET',
    `/api/mindstone/agents/${agents.one}/conversations/${made.adminChat}/memories`,
  );
  expect([adminOnHersOwn.status, adminOnHersOwn.json.code]).toEqual([404, 'agent_unavailable']);
  // Her record didn't move.
  expect(await fields(QUARRY.name, agents.one)).toEqual({ hits: 1, prevented: null });
});

test('MK4: no panel when nothing came up, for a User on the default agent, or on a shared link', async () => {
  const info = test.info();
  // A chat that recalls nothing: the list is read and is empty, and no panel shows.
  const adminReads = watchMemories(admin);
  await chatWith(
    admin,
    'Juniper',
    `Quokka saxophone weather ${crypto.randomBytes(3).toString('hex')}?`,
  );
  await expect
    .poll(() => adminReads.filter((r) => r.status() === 200).length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  for (const response of adminReads.filter((r) => r.status() === 200)) {
    expect(((await response.json()) as { memories: unknown[] }).memories).toEqual([]);
  }
  await expect(admin.getByTestId('ms-marks')).toHaveCount(0);
  await shot(admin, info, 'mk4-nothing-recalled');

  // User one on the default agent: no panel, and nothing is asked.
  const oneReads = watchMemories(one);
  const requested: string[] = [];
  one.on('request', (r) => {
    if (/\/memories(\?|$)/.test(new URL(r.url()).pathname)) requested.push(r.url());
  });
  await chatWith(one, 'Juniper', `Tell me about the ${BELL.title}.`);
  await one.waitForTimeout(5_000);
  await expect(one.getByTestId('ms-marks')).toHaveCount(0);
  expect(requested).toEqual([]);
  expect(oneReads).toEqual([]);
  await shot(one, info, 'mk4-user-default-agent');

  // The Admin's MK1 chat, shared: its page shows the chat, no panel, and asks nothing.
  const shared = await api(admin, 'POST', `/api/share/${made.adminChat}`, {});
  expect(shared.status).toBe(200);
  const shareId = (shared.json as unknown as { shareId: string }).shareId;
  expect(shareId).toBeTruthy();
  const viewer = await admin.context().newPage();
  const shareRequests: string[] = [];
  viewer.on('request', (r) => {
    if (/\/memories(\?|$)|memory\/feedback/.test(new URL(r.url()).pathname)) {
      shareRequests.push(r.url());
    }
  });
  await viewer.goto(`/share/${shareId}`);
  await expect(viewer.getByText(STUB_REPLY, { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await viewer.waitForTimeout(3_000);
  await expect(viewer.getByTestId('ms-marks')).toHaveCount(0);
  expect(shareRequests).toEqual([]);
  await shot(viewer, info, 'mk4-shared-link');
  await viewer.close();
});
