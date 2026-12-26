/**
 * Shared by the real-gateway specs (e2e/playwright.config.mindstone-real.ts, console #268): the people, signing in,
 * the Console's own API as a signed-in user, the harness controls and the model picker. Specs that need the
 * gateway's own answers (a 202, a 502, a 504, a long DELETE) use `control` to produce them, and read them through
 * the page.
 */
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';

export const CONTROL = process.env.E2E_REAL_CONTROL_URL ?? '';
export const STUB_REPLY = process.env.E2E_REAL_STUB_REPLY ?? 'Stub model reply.';
export const PASSWORD = 'e2e-mindstone-real-pass';
/** The first account registered is the install's Admin. */
export const PEOPLE = {
  admin: { name: 'Ada', email: 'ada-real@example.test' },
  one: { name: 'Uma', email: 'uma-real@example.test' },
  two: { name: 'Theo', email: 'theo-real@example.test' },
} as const;
export type Who = keyof typeof PEOPLE;

/** Skips a spec run under any other config: these rows need the real gateway and its controls. */
export function needsRealGateway() {
  test.skip(!CONTROL, 'run with e2e/playwright.config.mindstone-real.ts');
}

/** Registers the three people, the Admin first. A person already registered in this run is left as is. */
export async function registerPeople(request: APIRequestContext) {
  for (const person of [PEOPLE.admin, PEOPLE.one, PEOPLE.two]) {
    const registered = await request.post('/api/auth/register', {
      data: {
        name: person.name,
        username: person.name.toLowerCase(),
        email: person.email,
        password: PASSWORD,
        confirm_password: PASSWORD,
      },
    });
    // A second spec file in the same run finds them registered.
    expect([200, 400, 409, 422]).toContain(registered.status());
  }
}

export async function login(browser: Browser, who: Who): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.fill('#email', PEOPLE[who].email);
  await page.fill('#password', PASSWORD);
  await page.click('[data-testid="login-button"]');
  await page.waitForURL(/\/c\//, { timeout: 60_000 });
  return page;
}

/** The signed-in user and a token for the Console's own API, from the page's session. */
export async function session(page: Page): Promise<{ token: string; id: string; role: string }> {
  const response = await page.request.post('/api/auth/refresh');
  expect(response.status()).toBe(200);
  const { token, user } = await response.json();
  return { token, id: String(user.id ?? user._id), role: user.role };
}

/** A JSON answer as the specs read it: the fields they name. */
export type Answer = {
  ok?: boolean;
  error?: string;
  code?: string;
  finished?: boolean;
  agent?: { id: string; name: string; purpose: string; etag: string };
  agents?: Array<{ id: string; name: string }>;
  removing?: Array<{ id: string; name: string; status: string }>;
  names?: Record<string, string>;
  descriptions?: Record<string, string>;
};

/** One request to the Console's API as the page's user: { status, json, ms }. */
export async function api(
  page: Page,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  data?: unknown,
): Promise<{ status: number; json: Answer; ms: number }> {
  const { token } = await session(page);
  const started = Date.now();
  const response = await page.request.fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    ...(data === undefined ? {} : { data }),
    timeout: 60_000,
  });
  const ms = Date.now() - started;
  let json: Answer = {};
  try {
    json = (await response.json()) as Answer;
  } catch {
    json = {};
  }
  return { status: response.status(), json, ms };
}

/** Creates one of the page user's own agents through the Console's user agents router. */
export async function createAgent(page: Page, name: string, purpose: string) {
  const created = await api(page, 'POST', '/api/mindstone/agents', {
    name,
    purpose,
    model: 'stub/chat',
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return created.json.agent as NonNullable<Answer['agent']>;
}

/** Sends one harness control and returns its answer. */
export async function control(method: 'GET' | 'POST', path: string, body?: unknown) {
  const response = await fetch(`${CONTROL}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status, path).toBe(200);
  return response.json();
}

/** The names answer the page's user gets. */
export async function namesFor(page: Page) {
  const answer = await api(page, 'GET', '/api/mindstone-model-names');
  expect(answer.status).toBe(200);
  return {
    names: answer.json.names ?? {},
    descriptions: answer.json.descriptions ?? {},
  };
}

/**
 * Waits until the page's names answer holds each of `models`: the menu lists an own agent once it is named. A
 * names read that failed is remembered for 30 s by the Console (a stopped gateway, in the harness rows), so this
 * waits longer than that.
 */
export async function namesHold(page: Page, ...models: string[]) {
  await expect
    .poll(
      async () => {
        const { names } = await namesFor(page);
        return models.every((model) => Boolean(names[model]));
      },
      { timeout: 45_000, intervals: [1_000] },
    )
    .toBe(true);
}

/** Opens the header picker and MindStone's own menu: its listbox. */
export async function openMindStoneMenu(page: Page) {
  await page.getByTestId('model-selector-button').click();
  const row = page.locator('#endpoint-MindStone-menu');
  await expect(row).toBeVisible();
  await row.click();
  const menu = page
    .getByRole('listbox')
    .filter({ has: page.getByRole('option') })
    .last();
  await expect(menu).toBeVisible();
  return menu;
}

/** Each option's lines (the name, then the description when there is one), in order. */
export async function optionLines(scope: ReturnType<Page['locator']>) {
  const options = scope.getByRole('option');
  const out: string[][] = [];
  for (let i = 0; i < (await options.count()); i += 1) {
    const text = await options.nth(i).innerText();
    out.push(
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    );
  }
  return out;
}
