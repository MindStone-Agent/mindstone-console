/**
 * A caller's own agents in the Console, in a real browser against the real gateway (console #268). Each person's
 * agents are made through the Console's user agents router as that person; the gateway decides who owns which.
 *
 *   B2   User one, three agents: the picker's "Your agents" lists each by name with its purpose as its
 *        description, after the agents that aren't theirs, and no raw id anywhere; User two's agent never shows
 *   B3   the Admin, who owns a User agent: it follows the configured agents in "Your agents", by name and purpose;
 *        no one else's names answer or picker holds it, and the Admin's holds no one else's
 *   B7   User one chats with an own agent: the conversation row shows "With <name>" as a visible caption inside the
 *        row, and the reply is labeled with the agent's name
 *   B12  User two's agent named and described with markup: the picker and the caption show it as text, and no
 *        script runs
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  STUB_REPLY,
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
  expect(await optionLines(group)).toEqual([
    ['Research', 'Finds and cites sources.'],
    ['Drafts', 'Writes first drafts.'],
    ['Review'],
  ]);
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
  expect(rows[2]).toEqual(['Triage', 'Sorts the queue.']);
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
  expect(await optionLines(group)).toEqual([[MARKUP_NAME, MARKUP_PURPOSE]]);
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
