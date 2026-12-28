/**
 * A chat link sets no run instructions on any endpoint (console #381), under the mock config
 * (e2e/playwright.config.mock.ts): the real client, the real Console server, and a fake OpenAI Assistants
 * API (e2e/setup/fake-assistants-server.js) that records every request it gets at `/__e2e/requests`.
 *
 *   R1  a new-chat link to an assistant carrying `instructions` and `promptPrefix`: the box is filled, the
 *       person sends, and neither the chat request nor the run the Assistants API is asked to start carries
 *       the link's text
 *   R2  an existing Assistants conversation's address with `instructions`: that turn and the next typed turn
 *       carry none, also when the turn's request itself carries them
 *   R3  a chat request posted to the server with `instructions`, with no client: the run and the conversation
 *       sent back carry none
 *   R4  other links open as before: (a) a custom endpoint and model, and the reply comes; (b) an assistant link
 *       with no instructions, whose run keeps the assistant's own
 *
 * The mock config runs Assistants v2. The v1 controller is covered by
 * api/server/controllers/assistants/chat.linkInstructions.spec.js.
 */
import { expect, test } from '@playwright/test';
import type { Page, Request, Route } from '@playwright/test';
import { getAccessToken, messagesView, requestJson } from './helpers';

const ASSISTANTS_API = `http://127.0.0.1:${process.env.E2E_ASSISTANTS_PORT || '8890'}`;
const ASSISTANT_CHAT = /\/api\/assistants\/v2\/chat$/;
const AGENTS_CHAT = /\/api\/agents\/chat(\/|$)/;
const RUN_CREATE = /^\/v1\/threads\/[^/]+\/runs$/;
const ASSISTANT_OWN = 'ASSISTANT-OWN-INSTRUCTIONS';
const LINK_INSTRUCTIONS = 'LINK-INSTRUCTIONS';
const LINK_PREFIX = 'LINK-PREFIX';
const run = Date.now().toString(36);

type ProviderRequest = { method: string; path: string; body: Record<string, unknown> };
type Sent = { url: string; body: Record<string, unknown> };

const box = (page: Page) => page.getByTestId('text-input');

/**
 * Opens a new chat and waits until the chat page has settled: the new chat's address and its message box are
 * shown, so the page's sign-in and first load are over before anything runs in it (`page.evaluate` fails if
 * the page navigates under it). The waits are not assertions, so a page that doesn't settle fails the test
 * as an error, not as a broken rule.
 */
async function openNewChat(page: Page) {
  await page.goto('/c/new', { timeout: 10_000 });
  await page.waitForURL(/\/c\/new(?:[?#]|$)/, { timeout: 30_000 });
  await box(page).waitFor({ state: 'visible', timeout: 30_000 });
}

/** Every request the fake Assistants API has had, oldest first. */
async function providerRequests(page: Page): Promise<ProviderRequest[]> {
  const answer = await page.request.get(`${ASSISTANTS_API}/__e2e/requests`);
  if (!answer.ok()) {
    throw new Error(`the fake Assistants API answered ${answer.status()}`);
  }
  return ((await answer.json()) as { requests: ProviderRequest[] }).requests;
}

/** The run-create bodies the fake Assistants API had after the first `from` requests. */
async function runsSince(page: Page, from: number) {
  return (await providerRequests(page))
    .slice(from)
    .filter(({ method, path }) => method === 'POST' && RUN_CREATE.test(path))
    .map(({ body }) => body);
}

/** An assistant of the page's user, with its own instructions. */
async function createAssistant(page: Page, label: string): Promise<string> {
  const token = await getAccessToken(page);
  const created = await requestJson<{ id: string }>(page, {
    path: '/api/assistants/v2',
    token,
    method: 'POST',
    body: {
      endpoint: 'assistants',
      model: 'gpt-4o-mini',
      name: `E2E link instructions ${label} ${run}`,
      instructions: ASSISTANT_OWN,
      tools: [],
    },
  });
  if (!created?.id) {
    throw new Error(`no assistant created: ${JSON.stringify(created)}`);
  }
  return created.id;
}

async function deleteAssistant(page: Page, id: string) {
  const token = await getAccessToken(page);
  await requestJson(page, {
    path: `/api/assistants/v2/${encodeURIComponent(id)}?endpoint=assistants&model=gpt-4o-mini`,
    token,
    method: 'DELETE',
    body: { endpoint: 'assistants' },
  });
}

/** Every chat request the page sends from now on (`pattern`), with its body as the client built it. */
function watchSends(page: Page, pattern: RegExp) {
  const list: Sent[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === 'POST' && pattern.test(new URL(request.url()).pathname)) {
      list.push({ url: request.url(), body: (request.postDataJSON() ?? {}) as Sent['body'] });
    }
  };
  page.on('request', onRequest);
  return { list, stop: () => page.off('request', onRequest) };
}

/**
 * Presses Send with the box holding `text`; waits for the assistant's reply to `label`. Returns the
 * conversation's id, from the chat answer's events.
 */
async function sendAndWaitForAssistant(page: Page, text: string, label: string) {
  await expect(box(page)).toHaveValue(text);
  const [answer] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        ASSISTANT_CHAT.test(new URL(response.url()).pathname),
      { timeout: 30_000 },
    ),
    page.getByTestId('send-button').click(),
  ]);
  const events = await answer.text();
  await expect(messagesView(page).getByText(`E2E assistant reply ${label}`)).toBeVisible({
    timeout: 30_000,
  });
  const conversationId = events.match(/"conversationId":"([^"]+)"/)?.[1];
  if (!conversationId) {
    throw new Error(`no conversation id in the chat answer: ${events.slice(0, 300)}`);
  }
  return conversationId;
}

const prompt = (label: string) => `E2E_REPLY:${label}`;
const assistantLink = (id: string, params: Record<string, string>) =>
  `/c/new?${new URLSearchParams({ endpoint: 'assistants', assistant_id: id, ...params })}`;

/** The chat request bodies, checked for any of the link's instruction text. */
function expectNoLinkText(what: string, value: unknown) {
  const text = JSON.stringify(value ?? null);
  expect.soft(text, `${what}: the link's instructions`).not.toContain(LINK_INSTRUCTIONS);
  expect.soft(text, `${what}: the link's promptPrefix`).not.toContain(LINK_PREFIX);
}

test.describe('a chat link sets no run instructions', () => {
  test('R1: a new-chat link to an assistant with instructions and promptPrefix: the chat request and the run carry neither', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openNewChat(page);
    const id = await createAssistant(page, 'R1');
    const label = `r1-${run}`;
    const from = (await providerRequests(page)).length;
    const sends = watchSends(page, ASSISTANT_CHAT);
    try {
      await page.goto(
        assistantLink(id, {
          instructions: LINK_INSTRUCTIONS,
          promptPrefix: LINK_PREFIX,
          prompt: prompt(label),
        }),
      );
      await sendAndWaitForAssistant(page, prompt(label), label);

      expect(sends.list, 'one Assistants chat request').toHaveLength(1);
      const [sent] = sends.list;
      expect(sent.body.assistant_id).toBe(id);
      expect.soft(sent.body.instructions ?? null, 'the chat request: instructions').toBeNull();
      expectNoLinkText('the chat request', sent.body);

      const runs = await runsSince(page, from);
      expect(runs, 'one run started').toHaveLength(1);
      expect(runs[0].assistant_id).toBe(id);
      expect.soft(runs[0].instructions ?? null, 'the run: instructions').toBeNull();
      expectNoLinkText('the run', runs[0]);
    } finally {
      sends.stop();
      await deleteAssistant(page, id);
    }
  });

  test("R2: an existing Assistants conversation's address with instructions: that turn and the next carry none", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openNewChat(page);
    const id = await createAssistant(page, 'R2');
    const first = `r2-first-${run}`;
    const second = `r2-second-${run}`;
    const third = `r2-third-${run}`;
    const sends = watchSends(page, ASSISTANT_CHAT);
    try {
      await page.goto(assistantLink(id, { prompt: prompt(first) }));
      const conversationId = await sendAndWaitForAssistant(page, prompt(first), first);

      // The second turn's request is sent on carrying instructions, as a request from elsewhere could:
      // the conversation the server sends back must still hold none for the third turn.
      const withInstructions = async (route: Route) => {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
        await route.continue({
          postData: JSON.stringify({ ...body, instructions: LINK_INSTRUCTIONS }),
        });
      };
      await page.route(ASSISTANT_CHAT, withInstructions);
      const fromSecond = (await providerRequests(page)).length;
      await page.goto(
        `/c/${conversationId}?${new URLSearchParams({
          instructions: LINK_INSTRUCTIONS,
          prompt: prompt(second),
        })}`,
      );
      await expect.soft(box(page), 'the box, filled by the link').toHaveValue(prompt(second));
      await box(page).fill(prompt(second));
      await sendAndWaitForAssistant(page, prompt(second), second);
      await page.unroute(ASSISTANT_CHAT, withInstructions);

      expect(sends.list, 'two Assistants chat requests').toHaveLength(2);
      expect
        .soft(sends.list[1].body.conversationId, 'the second turn: the same conversation')
        .toBe(conversationId);
      expect
        .soft(sends.list[1].body.instructions ?? null, 'the second turn, as the client built it')
        .toBeNull();
      expectNoLinkText('the second turn, as the client built it', sends.list[1].body);
      const secondRuns = await runsSince(page, fromSecond);
      expect(secondRuns, 'one run for the second turn').toHaveLength(1);
      expect.soft(secondRuns[0].instructions ?? null, 'the second run: instructions').toBeNull();
      expectNoLinkText('the second run', secondRuns[0]);

      const fromThird = (await providerRequests(page)).length;
      await box(page).fill(prompt(third));
      await sendAndWaitForAssistant(page, prompt(third), third);
      expect(sends.list, 'three Assistants chat requests').toHaveLength(3);
      expect
        .soft(sends.list[2].body.conversationId, 'the third turn: the same conversation')
        .toBe(sends.list[1].body.conversationId);
      expect.soft(sends.list[2].body.instructions ?? null, 'the third turn').toBeNull();
      expectNoLinkText('the third turn', sends.list[2].body);
      const thirdRuns = await runsSince(page, fromThird);
      expect(thirdRuns, 'one run for the third turn').toHaveLength(1);
      expect.soft(thirdRuns[0].instructions ?? null, 'the third run: instructions').toBeNull();
      expectNoLinkText('the third run', thirdRuns[0]);
    } finally {
      sends.stop();
      await deleteAssistant(page, id);
    }
  });

  test('R3: a chat request posted to the server with instructions, with no client: the run and the conversation sent back carry none', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openNewChat(page);
    const id = await createAssistant(page, 'R3');
    const label = `r3-${run}`;
    const token = await getAccessToken(page);
    const from = (await providerRequests(page)).length;
    try {
      const messageId = crypto.randomUUID();
      const answer = await page.request.post('/api/assistants/v2/chat', {
        headers: { Authorization: `Bearer ${token}` },
        data: {
          text: prompt(label),
          sender: 'User',
          clientTimestamp: new Date().toISOString(),
          isCreatedByUser: true,
          parentMessageId: '00000000-0000-0000-0000-000000000000',
          conversationId: null,
          messageId,
          endpoint: 'assistants',
          endpointType: 'assistants',
          model: 'gpt-4o-mini',
          assistant_id: id,
          instructions: LINK_INSTRUCTIONS,
          files: [],
        },
      });
      expect(answer.status()).toBe(200);
      const events = await answer.text();
      expect(events).toContain(`E2E assistant reply ${label}`);

      const runs = await runsSince(page, from);
      expect(runs, 'one run started').toHaveLength(1);
      expect(runs[0].assistant_id).toBe(id);
      expect.soft(runs[0].instructions ?? null, 'the run: instructions').toBeNull();
      expectNoLinkText('the run', runs[0]);

      const final = events
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => {
          try {
            return JSON.parse(line.slice('data: '.length)) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .find((event) => event?.final === true);
      expect(final, 'the final event').toBeTruthy();
      expect((final?.conversation as Record<string, unknown>)?.assistant_id).toBe(id);
      expectNoLinkText('the conversation sent back', final?.conversation);
    } finally {
      await deleteAssistant(page, id);
    }
  });

  test('R4a: a link to a custom endpoint and model opens it with the box filled, and Send gets the reply', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const label = `r4a-${run}`;
    const sends = watchSends(page, AGENTS_CHAT);
    try {
      await page.goto(
        `/c/new?${new URLSearchParams({
          endpoint: 'Mock Provider C',
          model: 'mock-model-c',
          prompt: prompt(label),
        })}`,
        { timeout: 10_000 },
      );
      await expect(box(page)).toHaveValue(prompt(label));
      await page.getByTestId('send-button').click();
      await expect(messagesView(page).getByText(`E2E reply ${label}`)).toBeVisible({
        timeout: 30_000,
      });
      expect(sends.list.length).toBeGreaterThanOrEqual(1);
      expect(sends.list[0].body).toEqual(
        expect.objectContaining({ endpoint: 'Mock Provider C', model: 'mock-model-c' }),
      );
    } finally {
      sends.stop();
    }
  });

  test("R4b: a link to an assistant with no instructions opens it, and its run keeps the assistant's own", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openNewChat(page);
    const id = await createAssistant(page, 'R4b');
    const label = `r4b-${run}`;
    const from = (await providerRequests(page)).length;
    const sends = watchSends(page, ASSISTANT_CHAT);
    try {
      await page.goto(assistantLink(id, { prompt: prompt(label) }));
      await sendAndWaitForAssistant(page, prompt(label), label);
      expect(sends.list).toHaveLength(1);
      expect(sends.list[0].body).toEqual(
        expect.objectContaining({ endpoint: 'assistants', assistant_id: id }),
      );
      const runs = await runsSince(page, from);
      expect(runs).toHaveLength(1);
      expect(runs[0].assistant_id).toBe(id);
      expect(runs[0].instructions ?? null).toBeNull();
      const stored = (await providerRequests(page)).filter(
        ({ method, path, body }) =>
          method === 'POST' &&
          path === '/v1/assistants' &&
          body.name === `E2E link instructions R4b ${run}`,
      );
      expect(stored).toHaveLength(1);
      expect(stored[0].body.instructions).toBe(ASSISTANT_OWN);
    } finally {
      sends.stop();
      await deleteAssistant(page, id);
    }
  });
});
