/**
 * Helpers for the journey spec: evidence (screenshots, log excerpts), shared
 * state between steps, sign-in, and reading a conversation's persisted
 * messages. Nothing here prints a secret.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page, TestInfo } from '@playwright/test';

export const EVIDENCE = process.env.UAT_EVIDENCE_DIR ?? path.resolve(__dirname, '..', 'evidence', 'manual');
export const SHOTS = path.join(EVIDENCE, 'screens');
export const LOGS = path.join(EVIDENCE, 'logs');
const STATE_FILE = path.join(EVIDENCE, 'journey-state.json');

export const PROVIDER = (process.env.UAT_PROVIDER ?? 'mock') as 'ollama' | 'ollama-cloud' | 'mock';
export const PROVIDER_MODEL = process.env.UAT_PROVIDER_MODEL ?? '';
/** The agent the chat uses: the gateway lists each persona as mindstone/<agentId>. */
export const CHAT_MODEL = process.env.UAT_CHAT_MODEL ?? 'mindstone/default';
/** The Console's endpoint label (mindstone/librechat.yaml). */
export const ENDPOINT_LABEL = process.env.UAT_ENDPOINT_LABEL ?? 'MindStone';

/** How many characters of an agent's name the Console shows on a reply (MindStone-Agent #417, AGENT_NAME_DISPLAY_MAX). */
export const AGENT_NAME_DISPLAY_MAX = 40;

/**
 * What a reply's sender label shows for an agent name from /api/mindstone-model-names: the name
 * whole when it fits the cap, else its first 39 characters and an ellipsis, with the whole name as
 * the label's tooltip. White space reads as single spaces, as Playwright compares text.
 */
export function shownAgentName(name: string): { text: string; title: string | null } {
  const full = name.replace(/\s+/g, ' ').trim();
  const chars = Array.from(full);
  if (chars.length <= AGENT_NAME_DISPLAY_MAX) return { text: full, title: null };
  return { text: `${chars.slice(0, AGENT_NAME_DISPLAY_MAX - 1).join('').trimEnd()}…`, title: full };
}

/**
 * Asserts the assistant row with this message id is headed by the agent's own name (MindStone-Agent #417).
 * The positive control comes first: the names route must know the agent, and the row must then
 * show exactly what it gave (cut to the cap, whole in the tooltip). Returns the name.
 */
export async function expectReplyLabel(page: Page, messageId: string, model: string = CHAT_MODEL): Promise<string> {
  const names = await consoleApi<{ names?: Record<string, string> }>(page, 'GET', '/api/mindstone-model-names');
  expect(names.status, 'GET /api/mindstone-model-names').toBe(200);
  const name = names.json.names?.[model];
  expect(name, `the names route knows ${model} (the positive control for the reply label)`).toBeTruthy();
  const shown = shownAgentName(name!);
  const label = page.locator(`[id="${messageId}"]`).getByTestId('message-sender-label');
  await expect(label, `the reply ${messageId} is headed by the agent's name from the names route`).toHaveText(shown.text, {
    timeout: 30_000,
  });
  if (shown.title) {
    const title = await label.evaluate((el) => el.closest('[title]')?.getAttribute('title') ?? null);
    expect(title, "the cut name's tooltip is the whole name").toBe(shown.title);
  }
  return name!;
}

/** State that later steps need, kept on disk: a failed step restarts the worker. */
export type JourneyState = {
  setupSteps?: string[];
  enteredSetupVia?: 'banner' | 'direct-url';
  finishReached?: boolean;
  finishHint?: string;
  chosenModel?: string;
  conversationUrl?: string;
  agentSpokeFirst?: boolean;
  firstReply?: string;
  /** Set when J2 finished guided setup; later steps that depend on it report "blocked by J2" otherwise. */
  j2Passed?: boolean;
  /** Which guided-setup flow the Console under test has (detected from its step list in J2). */
  flow?: FlowName;
  /** The memory step's Test result text, and the embedding model chosen there (#102 flow). */
  memoryCheck?: string;
  embedModel?: string;
  /** The first user turn of J4's conversation (sent by Start a chat itself in the #102 flow). */
  firstUserText?: string;
  /** The reply to J4's own hello (the last exchange J4 checked). */
  lastReply?: string;
  /** J4's conversation, and the stored ids of its first and last replies (for the scoped screen checks). */
  conversationId?: string;
  firstReplyId?: string;
  lastReplyId?: string;
  /** Whether setup's "Recall memories automatically" was on by default (J2 leaves it as it is; J9 judges it). */
  recallDefaultOn?: boolean;
  /** The codeword J6 asked the agent to remember in the conversation (J9 checks no memory store holds it yet). */
  j6Codeword?: string;
};

/**
 * The guided-setup flows the harness knows, by their "Setup steps" list. J2 detects which one the
 * Console under test has and drives it; the PENDING checks compare against that flow's exact state.
 * - `pre-102`: Access, provider, model, persona, finish (mindstone-console main before #102).
 * - `102`: adds Memory, Connectors and About you; Start a chat sends the first turn itself and the
 *   agent answers with identity formation (mindstone-console #23 with MindStone-Agent #111).
 */
export const FLOWS = {
  'pre-102': {
    setupSteps: ['Access', 'Model provider', 'Model', 'Persona', 'Finish'],
    statusSteps: ['connectors', 'memory', 'persona', 'provider'],
    label: 'pre-#102 setup (Access, Model provider, Model, Persona, Finish)',
  },
  '102': {
    setupSteps: ['Access', 'Model provider', 'Model', 'Persona', 'Memory', 'Connectors', 'About you', 'Finish'],
    statusSteps: ['connectors', 'identity', 'memory', 'persona', 'provider'],
    label: '#102 setup (adds Memory, Connectors, About you; the agent speaks first)',
  },
} as const;
export type FlowName = keyof typeof FLOWS;

/** The flow whose step list is exactly `steps`, if any. */
export function detectFlow(steps: string[]): FlowName | undefined {
  return (Object.keys(FLOWS) as FlowName[]).find(
    (name) => JSON.stringify(FLOWS[name].setupSteps) === JSON.stringify(steps),
  );
}

export function readState(): JourneyState {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as JourneyState;
  } catch {
    return {};
  }
}

export function writeState(patch: Partial<JourneyState>): JourneyState {
  const next = { ...readState(), ...patch };
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export function stepId(testInfo: TestInfo): string {
  return testInfo.title.match(/^(J\d+)/)?.[1]?.toLowerCase() ?? 'j';
}

/** Lists a file (under the evidence dir) as this step's evidence in the summary. */
function evidence(testInfo: TestInfo, file: string) {
  testInfo.annotations.push({ type: 'evidence', description: path.relative(EVIDENCE, file) });
}

/** A full-page screenshot into evidence/screens, attached to the step. */
export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<string> {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${stepId(testInfo)}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
  if (fs.existsSync(file)) {
    await testInfo.attach(name, { path: file, contentType: 'image/png' });
    evidence(testInfo, file);
  }
  return file;
}

/** A text file into evidence/logs, attached to the step. */
export async function attachText(testInfo: TestInfo, name: string, text: string): Promise<string> {
  fs.mkdirSync(LOGS, { recursive: true });
  const file = path.join(LOGS, `${stepId(testInfo)}-${name}`);
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
  await testInfo.attach(name, { path: file, contentType: 'text/plain' });
  evidence(testInfo, file);
  return file;
}

// The gateway's files in the harness's stack mode (UAT_INSTALL=stack): copied out of its container into a host
// mirror before they are read. Natively a no-op (lib/stack-files.js).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const stackFiles = require('./stack-files.js') as {
  refresh: (what: 'data' | 'sessions' | 'log') => boolean;
  hostPath: (file: string) => string;
  removeInGateway: (relative: string) => boolean;
  writeInGateway: (relative: string, content: string) => boolean;
  doctorInGateway: () => { ok: boolean; output: string } | undefined;
  stackMode: () => boolean;
};

/**
 * Stack mode: `mindstone doctor` in the gateway container after guided setup (MindStone-Agent #242: S2 runs it
 * before setup, while routing is still placeholder, so a check that only fails once setup has switched routing to
 * pi-session went unseen). Attaches the output; the step fails unless it ends with Result: ok. Natively a no-op.
 */
export async function doctorAfterSetup(testInfo: TestInfo): Promise<void> {
  const result = stackFiles.doctorInGateway();
  if (!result) return;
  await attachText(testInfo, 'msa-doctor-after-setup.log', result.output);
  const failed = result.output.split('\n').filter((line) => /\[fail\]/.test(line)).map((line) => line.trim());
  expect(result.output, `\`mindstone doctor\` in the gateway container after setup ends with Result: ok${failed.length ? ` (failed: ${failed.join('; ')})` : ''}`).toContain('Result: ok');
  note(testInfo, 'stack: mindstone doctor after setup: Result: ok');
}

/** The last lines of the gateway log, as a log excerpt for the step. */
export async function gatewayExcerpt(testInfo: TestInfo, lines = 80): Promise<void> {
  stackFiles.refresh('log');
  const log = process.env.UAT_GATEWAY_LOG;
  if (!log || !fs.existsSync(log)) return;
  const tail = fs.readFileSync(log, 'utf8').split('\n').slice(-lines).join('\n');
  await attachText(testInfo, 'gateway-tail.log', tail);
}

/** Waits up to `timeout` for the locator to show; true if it did. (`isVisible()` doesn't wait.) */
export async function appears(locator: Locator, timeout: number): Promise<boolean> {
  return locator
    .first()
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}

export function note(testInfo: TestInfo, text: string) {
  testInfo.annotations.push({ type: 'note', description: text });
}

/**
 * Types a secret into an input without it being recorded anywhere: Playwright
 * puts `fill()`'s value in the step title ("Fill \"…\""), which reports and
 * traces keep. This sets the value in the page (React's value setter, then
 * input and change events), under a step whose title carries no value.
 */
export async function fillSecret(locator: Locator, value: string): Promise<void> {
  await test.step('type a secret (value not recorded)', async () => {
    await locator.waitFor({ state: 'visible' });
    await locator.evaluate((element, secret) => {
      const input = element as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      input.focus();
      setter?.call(input, secret);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  });
}

export function readSecretFile(envName: string): string {
  const file = process.env[envName];
  if (!file) throw new Error(`${envName} is not set`);
  return fs.readFileSync(file, 'utf8').trim();
}

// Shared with lib/stall.selftest.mjs, so the self-test runs the same timeouts and labels.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const stall = require('./stall.js') as {
  now: () => number;
  apiTimeoutMs: () => number;
  callTimeoutMs: (deadline: number) => number;
  isStall: (error: unknown) => boolean;
  fetchBefore: (
    page: Page,
    request: { method: string; url: string; headers?: Record<string, string>; body?: string },
    deadline: number | undefined,
    cap: number,
  ) => Promise<{ status: number; text: string }>;
  pollBefore: <T>(timeoutMs: number, poll: (deadline: number, started: number) => Promise<T | undefined>) => Promise<{ value?: T; timedOut?: true; cut?: string }>;
  nodeFetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }) => Promise<{ status: number; text: string }>;
  gotoOrStall: (page: Page, url: string, options?: Parameters<Page['goto']>[1], defaultTimeoutMs?: number) => ReturnType<Page['goto']>;
  responseOrStall: (page: Page, request: { method: string; path: string; timeoutMs?: number }, action: () => Promise<unknown>) => Promise<{ status: number }>;
};
export const isStall = stall.isStall;

// The harness's own signer (MindStone-Agent #394), shared with run-journey.sh's probes and checked by
// lib/sign-identity.selftest.mjs against the contract's test vectors.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const identity = require('./sign-identity.js') as {
  signedRequestHeaders: (request: {
    keyFile: string | undefined;
    method: string;
    url: string;
    root: string;
    body?: string | null;
    headers: Record<string, string>;
  }) => Record<string, string>;
};

/**
 * `headers` with a request-scope identity signature for this exact request, made right before it is
 * sent, with the Console's key (UAT_IDENTITY_KEY_FILE); unchanged when the install has no key.
 */
function signedForGateway(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string,
): Record<string, string> {
  return identity.signedRequestHeaders({
    keyFile: process.env.UAT_IDENTITY_KEY_FILE,
    method,
    url,
    root: process.env.UAT_GATEWAY_URL ?? url,
    body: body ?? null,
    headers,
  });
}
/** Each harness request's timeout (UAT_API_TIMEOUT_MS, default 30 s): a request with no answer by then is a STALL. */
export const API_TIMEOUT_MS = stall.apiTimeoutMs();
/** Every STALL of the run, one `<step>\t<message>` line each, for SUMMARY's stalls line. */
const STALLS_FILE = path.join(EVIDENCE, 'stalls.tsv');

/**
 * Records a stall: a `stall` annotation on the running step (the summary
 * reporter makes that step FAIL, even if the stall was caught) and a line in
 * stalls.tsv (SUMMARY lists every stall of the run).
 */
export function recordStall(message: string): void {
  let step = 'J?';
  try {
    const info = test.info();
    step = info.title.match(/^(J\d+)/)?.[1] ?? step;
    info.annotations.push({ type: 'stall', description: message });
  } catch {
    // not inside a test: stalls.tsv still gets it
  }
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.appendFileSync(STALLS_FILE, `${step}\t${message.replace(/\s+/g, ' ').trim()}\n`);
}

/** Every setting a step changed and could not put back, one `<step>\t<what>` line each (run-journey.sh fails both verdicts on any). */
const RESTORE_FAILURES_FILE = path.join(EVIDENCE, 'restore-failures.tsv');

/**
 * Records that a step could not put back what it changed (J10's active persona, J12's settings). The step
 * fails too; this line also fails the gate and the DEMO SUBSET when the step itself isn't counted.
 */
export function recordRestoreFailure(step: string, what: string): void {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.appendFileSync(RESTORE_FAILURES_FILE, `${step}\t${what.replace(/\s+/g, ' ').trim()}\n`);
}

/**
 * Records a product finding in findings.md, the file run-journey.sh prints under "findings" in the summary and
 * SUMMARY.md, like its own README findings (`- **<id>** <text>`). Once per id.
 */
export function recordFinding(id: string, text: string): void {
  const file = path.join(EVIDENCE, 'findings.md');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (existing.includes(`**${id}**`)) return;
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.appendFileSync(file, `- **${id}** ${text.replace(/\s+/g, ' ').trim()}\n`);
}

/** Records a StallError (anything else passes through) and rethrows it. */
function stallRecorded(error: unknown): never {
  if (stall.isStall(error)) recordStall((error as Error).message);
  throw error;
}

/**
 * page.goto with Playwright's own timeout, but a timeout is named: "STALL:
 * navigation to <path> didn't load in Ns" (and recorded as a stall).
 */
export async function navigate(page: Page, url: string, options?: Parameters<Page['goto']>[1]): ReturnType<Page['goto']> {
  let navigationTimeout = 60_000;
  try {
    navigationTimeout = test.info().project.use.navigationTimeout || navigationTimeout;
  } catch {
    // not inside a test: the config's 60 s
  }
  return stall.gotoOrStall(page, url, options, navigationTimeout).catch(stallRecorded);
}

/**
 * A UI action whose request the Console's page sends itself (a Save, an
 * Ingest): the click, then the page's response to `method` `path`, within
 * `timeoutMs` (default API_TIMEOUT_MS). Returns its status (an error status is
 * an answer, for the step to judge). No response is "STALL: <method> <path> no
 * response in Ns (sent by the page)", recorded as a stall.
 */
export async function uiResponse(
  page: Page,
  request: { method: string; path: string; timeoutMs?: number },
  action: () => Promise<unknown>,
): Promise<{ status: number }> {
  return stall.responseOrStall(page, { timeoutMs: API_TIMEOUT_MS, ...request }, action).catch(stallRecorded);
}

/**
 * Signs in on /login unless the session is still good. With stayIfSignedIn, a
 * page already inside the app (not /login, not blank) is left where it is.
 * The session decides, not only the URL: after a failed step Playwright starts
 * a new worker, whose fresh page has no session but may not have been sent to
 * /login yet, so a page that stays on /c/new is asked for its access token.
 */
export async function ensureSignedIn(page: Page, options: { stayIfSignedIn?: boolean } = {}): Promise<void> {
  const url = page.url();
  if (options.stayIfSignedIn && /^https?:/.test(url) && !url.includes('/login')) return;
  await navigate(page, '/c/new');
  await page.waitForLoadState('domcontentloaded');
  const onLogin = await page
    .waitForURL(/\/login/, { timeout: 5_000 })
    .then(() => true)
    .catch(() => page.url().includes('/login'));
  if (!onLogin && (await hasSession(page))) return;
  await signIn(page);
}

/** Whether the page's refresh cookie still gets an access token (a signed-in session). */
export async function hasSession(page: Page): Promise<boolean> {
  return accessToken(page)
    .then(() => true)
    .catch((error: unknown) => {
      if (isStall(error)) throw error;
      return false;
    });
}

export async function signIn(page: Page): Promise<void> {
  if (!page.url().includes('/login')) await navigate(page, '/login');
  await page.getByLabel('Email').fill(process.env.UAT_ADMIN_EMAIL ?? '');
  await fillSecret(page.getByLabel('Password'), readSecretFile('UAT_ADMIN_PASSWORD_FILE'));
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 60_000 });
}

/**
 * One request from inside the page (the Console's own origin and cookies),
 * with a timeout: API_TIMEOUT_MS, or less so as not to pass `deadline` (a
 * polling loop's own limit). No answer within the full timeout throws
 * "STALL: <method> <path> no response in Ns", recorded as a stall; no answer
 * in a timeout the deadline cut short is the loop's limit (a DeadlineError,
 * not recorded).
 */
function pageRequest(
  page: Page,
  request: { method: string; url: string; headers: Record<string, string>; body?: string },
  deadline?: number,
): Promise<{ status: number; text: string }> {
  return stall.fetchBefore(page, request, deadline, API_TIMEOUT_MS).catch(stallRecorded);
}

/** The Console's own access token (from its refresh cookie), for reading what the UI shows. */
export async function accessToken(page: Page, options: { deadline?: number } = {}): Promise<string> {
  const { status, text } = await pageRequest(
    page,
    { method: 'POST', url: '/api/auth/refresh', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    options.deadline,
  );
  let token = '';
  try {
    token = (JSON.parse(text) as { token?: string }).token ?? '';
  } catch {
    // not JSON: no token
  }
  if (!token) {
    // What the server answered, so a failure says why (expired, refused, rate-limited, an error page): the status and
    // the body's first 200 characters, with anything token-shaped (a JWT, or a long opaque string) removed.
    const body = text
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>')
      .replace(/[A-Za-z0-9_\-]{32,}/g, '<redacted>')
      .replace(/\s+/g, ' ')
      .slice(0, 200);
    throw new Error(`no access token from /api/auth/refresh: not signed in? (HTTP ${status}: ${body || 'empty body'})`);
  }
  return token;
}

/**
 * A Console API call as the signed-in admin. Each request (the token refresh
 * and the call) times out as a STALL (see pageRequest); `deadline` keeps a
 * polling loop's calls inside its own limit.
 */
export async function consoleApi<T = unknown>(
  page: Page,
  method: string,
  url: string,
  body?: unknown,
  options: { deadline?: number; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: T }> {
  const token = await accessToken(page, options);
  const { status, text } = await pageRequest(
    page,
    {
      method,
      url,
      headers: { ...options.headers, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    options.deadline,
  );
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status, json: json as T };
}

export type StoredMessage = {
  messageId: string;
  createdAt?: string;
  parentMessageId?: string;
  isCreatedByUser?: boolean;
  unfinished?: boolean;
  error?: boolean;
  text?: string;
  content?: Array<{ type?: string; text?: string | { value?: string }; error?: string }>;
};

export function messageText(message: StoredMessage): string {
  const parts = (message.content ?? [])
    .filter((part) => part?.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : (part.text?.value ?? '')));
  const joined = parts.join('\n').trim();
  return joined || (message.text ?? '').trim();
}

/** An error the Console stored in place of an answer: the error flag, or an `error` content part. */
export function messageError(message: StoredMessage): string | undefined {
  const parts = (message.content ?? []).filter((part) => part?.type === 'error');
  if (parts.length) {
    return parts.map((part) => part.error ?? (typeof part.text === 'string' ? part.text : '') ?? 'error').join(' ').trim() || 'error part';
  }
  return message.error === true ? messageText(message) || 'error flag set' : undefined;
}

export function conversationId(url: string): string | undefined {
  const match = new URL(url).pathname.match(/^\/c\/([^/]+)\/?$/);
  return match && match[1] !== 'new' ? decodeURIComponent(match[1]) : undefined;
}

/** Makes sure the MindStone endpoint and agent are selected in the composer. */
export async function ensureMindStoneModel(page: Page, testInfo: TestInfo): Promise<void> {
  const trigger = page.getByRole('button', { name: 'Select a model', exact: true }).first();
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  const current = (await trigger.textContent())?.trim() ?? '';
  if (current && !/select a model/i.test(current)) {
    note(testInfo, `model menu shows "${current}"`);
    return;
  }
  await trigger.click();
  await page.getByRole('option', { name: new RegExp(ENDPOINT_LABEL, 'i') }).first().click();
  // The menu shows an agent's name instead of mindstone/<agentId> once the Console
  // knows it (console #53); look the name up and pick the option either way.
  const names = await consoleApi<{ names?: Record<string, string> }>(
    page,
    'GET',
    '/api/mindstone-model-names',
  ).catch(() => ({ status: 0, json: {} as { names?: Record<string, string> } }));
  const label = names.json?.names?.[CHAT_MODEL] ?? CHAT_MODEL;
  const model = page.getByRole('option', { name: label, exact: true });
  if (await appears(model, 3_000)) await model.click();
  await expect(trigger).not.toHaveText(/select a model/i);
  note(testInfo, `model menu set to ${ENDPOINT_LABEL} / ${CHAT_MODEL} (shown as "${label}")`);
}

/**
 * Types a message in the composer, sends it, and waits until the Console has
 * stored the assistant's reply to it (finished, not streaming). Returns the
 * reply as stored, which is what the user sees after a reload.
 */
export async function sendAndWaitForReply(
  page: Page,
  text: string,
  timeoutMs = 240_000,
): Promise<Reply> {
  const input = page.getByRole('textbox', { name: 'Message input' });
  await expect(input).toBeVisible({ timeout: 30_000 });
  // The user turns already in this conversation (console #198): an earlier turn with the same text is never this one.
  const before = conversationId(page.url());
  let priorUserIds: string[] = [];
  if (before) {
    const startedAt = new Date().toISOString();
    try {
      priorUserIds = await consoleApi<StoredMessage[]>(page, 'GET', `/api/messages/${encodeURIComponent(before)}`).then(({ status, json }) => {
        if (status !== 200 || !Array.isArray(json)) throw new Error(`GET /api/messages answered ${status}`);
        return json.filter((m) => m.isCreatedByUser).map((m) => m.messageId);
      });
    } catch (error) {
      // Recorded like a wait that stalled, before anything is sent: the evidence says why the step never sent.
      const record = replyWait.describeEnd({
        turn: text,
        conversationId: before,
        endedBy: 'stall',
        state: "before the send: the conversation's earlier turns could not be read",
        startedAt,
        endedAt: new Date().toISOString(),
        polls: 0,
        error,
      });
      recordReplyWait(record);
      throw new Error(`reply wait ended by stall, before sending ${JSON.stringify(text.slice(0, 120))}: ${String(record.errorMessage)} (${JSON.stringify(record)})`);
    }
  }
  await input.click();
  await input.fill(text);
  await input.press('Enter');
  return waitForReplyTo(page, text, timeoutMs, { priorUserIds });
}

export type Reply = {
  /** The stored reply's id, and how the screen check found it ('by-id' or 'assistant-turn'). */
  messageId: string;
  shownBy: string;
  userText: string;
  text: string;
  error: boolean;
  errorText?: string;
  contentTypes: string[];
  conversationId: string;
  /** The rule that ended the wait (console #198): always 'completed' for a returned reply. */
  endedBy: string;
};

// The reply wait (console #198), shared with lib/reply-wait.selftest.mjs so the self-test runs the same code.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const replyWait = require('./reply-wait.js') as {
  STATUS_HEADERS: Record<string, string>;
  statusPath: (conversationId: string) => string;
  createReplyWait: () => {
    step: (poll: ReplyPoll, nowMs: number) => ReplyVerdict;
    readonly last: ReplyVerdict | undefined;
  };
  pollOnce: <S, M>(read: { status: () => Promise<S>; messages: () => Promise<M> }) => Promise<{ status: S; messages: M }>;
  describeEnd: (input: Record<string, unknown>) => Record<string, unknown> & { endedBy: string };
};
type ReplyPoll = {
  messages?: Array<{ messageId: string; parentMessageId?: string; isCreatedByUser?: boolean; unfinished?: boolean; text: string; errorText?: string; createdAt?: string }>;
  messagesStatus?: number;
  userText?: string;
  priorUserIds?: string[];
  status?: { httpStatus: number; json?: unknown };
};
type ReplyVerdict = {
  done: boolean;
  endedBy?: string;
  user?: { messageId: string; text: string };
  reply?: { messageId: string; text: string; unfinished?: boolean; errorText?: string };
  replies: number;
  state: string;
  timeoutRule: string;
};

/**
 * One line per reply wait in logs/<step>-reply-waits.jsonl (console #198): which turn, the reply's id, the
 * status answer that ended the wait and when, and the rule. A chat step's failure can be traced from it alone.
 */
function recordReplyWait(entry: Record<string, unknown>): void {
  let step = 'j';
  try {
    step = test.info().title.match(/^(J\d+)/)?.[1]?.toLowerCase() ?? step;
  } catch {
    // not inside a test: the line still goes to j-reply-waits.jsonl
  }
  const dir = path.join(EVIDENCE, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${step}-reply-waits.jsonl`), `${JSON.stringify(entry)}\n`);
}

/**
 * Waits until the assistant's reply to a user turn is done, then requires both turns to be visible on screen.
 * `text` is the user turn; without it, the conversation's first user turn is used (the one Start a chat sends by
 * itself in the #102 flow). `priorUserIds`: the user turns stored before the send, never this one (an earlier turn
 * with the same text). Returns the reply as stored.
 *
 * Done is read from the Console's generation state as well as the stored rows (lib/reply-wait.js): each poll reads
 * GET /api/agents/chat/status first, then GET /api/messages. The wait ends by one rule: completed (returned);
 * ended-unfinished, stopped or error (thrown: the reply was stored unfinished with no turn running, on two polls
 * in a row); at the limit timeout-active, timeout-no-reply or timeout-status; or stall (a call threw). Every wait
 * is recorded in logs/<step>-reply-waits.jsonl, and a thrown wait's message carries the same evidence.
 */
export async function waitForReplyTo(
  page: Page,
  text: string | undefined,
  timeoutMs = 240_000,
  options: { priorUserIds?: string[] } = {},
): Promise<Reply> {
  await page.waitForURL((url) => conversationId(url.toString()) !== undefined, { timeout: 60_000 });
  const convo = conversationId(page.url())!;
  const turn = text === undefined ? 'the first turn' : `"${text}"`;
  const wait = replyWait.createReplyWait();
  const startedAt = new Date().toISOString();
  let polls = 0;
  let lastStatus: ReplyPoll['status'];
  let lastStatusAt = '';
  let lastStored: StoredMessage[] | undefined;
  const end = (endedBy: string, verdict: ReplyVerdict | undefined, error?: unknown) => {
    const record = replyWait.describeEnd({
      turn: text,
      conversationId: convo,
      verdict,
      endedBy,
      lastStatus,
      lastStatusAt,
      startedAt,
      endedAt: new Date().toISOString(),
      polls,
      error,
    });
    recordReplyWait(record);
    return record;
  };
  let result: { value?: ReplyVerdict; cut?: string };
  try {
    // Each call is bounded by the loop's own deadline, so a stalled request can't outlive the reply limit; one the
    // deadline cut short ends the loop as the reply limit, not as a stall (lib/stall.js pollBefore).
    result = await stall.pollBefore<ReplyVerdict>(timeoutMs, async (deadline) => {
      const read = await replyWait.pollOnce({
        status: () => consoleApi<unknown>(page, 'GET', replyWait.statusPath(convo), undefined, { deadline, headers: replyWait.STATUS_HEADERS }),
        messages: () => consoleApi<StoredMessage[]>(page, 'GET', `/api/messages/${encodeURIComponent(convo)}`, undefined, { deadline }),
      });
      polls += 1;
      lastStatus = { httpStatus: read.status.status, json: read.status.json };
      lastStatusAt = new Date().toISOString();
      const stored = read.messages.status === 200 && Array.isArray(read.messages.json) ? read.messages.json : undefined;
      lastStored = stored;
      const verdict = wait.step(
        {
          messagesStatus: read.messages.status,
          messages: stored?.map((m) => ({
            messageId: m.messageId,
            parentMessageId: m.parentMessageId,
            isCreatedByUser: m.isCreatedByUser,
            unfinished: m.unfinished,
            text: messageText(m),
            errorText: messageError(m),
            createdAt: m.createdAt,
          })),
          userText: text,
          priorUserIds: options.priorUserIds,
          status: lastStatus,
        },
        Date.now(),
      );
      return verdict.done ? verdict : undefined;
    });
  } catch (error) {
    // A STALL, a token failure, a closed page: the evidence is written all the same, and the error carries it.
    const record = end('stall', wait.last, error);
    // No `cause`: the raw error may carry what the record redacts, and the report prints a cause.
    throw new Error(`reply wait ended by stall, polling for the reply to ${turn}: ${String(record.errorMessage)} (${JSON.stringify(record)})`);
  }
  const verdict = result.value ?? wait.last;
  const endedBy = result.value?.endedBy ?? wait.last?.timeoutRule ?? 'timeout-no-reply';
  const record = end(endedBy, verdict);
  const why = `(${JSON.stringify(record)})`;
  if (!result.value) {
    const cut = result.cut ? `; the final poll got no answer before the limit: ${result.cut}` : '';
    throw new Error(`reply wait ended by ${endedBy}: no finished reply to ${turn} within ${Math.round(timeoutMs / 1000)}s (last poll: ${verdict?.state ?? 'none answered'}${cut}) ${why}`);
  }
  if (endedBy !== 'completed') {
    throw new Error(`reply wait ended by ${endedBy}: the reply to ${turn} was stored unfinished with no turn running, on two polls in a row ${why}`);
  }
  const user = verdict!.user!;
  const reply = verdict!.reply!;
  const errorText = reply.errorText;
  // Stored is not enough: the user must see it. Both turns must be on the screen.
  const shown =
    errorText === undefined && reply.text
      ? await expectOnScreen(page, reply.text, 'the stored reply', { role: 'assistant', messageId: reply.messageId })
      : '';
  await expectOnScreen(page, user.text, 'the user turn', { role: 'user' });
  return {
    messageId: reply.messageId,
    shownBy: shown,
    userText: user.text,
    text: reply.text,
    error: errorText !== undefined,
    errorText,
    contentTypes: (lastStored?.find((m) => m.messageId === reply.messageId)?.content ?? []).map((part) => part?.type ?? '?'),
    conversationId: convo,
    endedBy,
  };
}

/** Text as it reads on screen: markdown markers and list bullets gone, whitespace collapsed. */
export function screenText(text: string): string {
  return text
    .replace(/^[ \t]*```[a-z0-9_+-]*[ \t]*$/gim, ' ')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ' ')
    .replace(/[*_`#>|~]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The start of the message as the screen shows it: up to 60 characters, cut at a word boundary. */
function screenSnippet(text: string): string {
  const flat = screenText(text);
  if (flat.length <= 60) return flat;
  const cut = flat.slice(0, 60);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).trim();
}

type ScreenRole = 'assistant' | 'user';
// Shared with lib/screen-check.selftest.mjs, so the self-test runs the same in-page code.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { screenMatch, screenNeedles, screenDiagnose } = require('./screen-match.js') as {
  screenMatch: (arg: { needle?: string; needles?: string[]; role: ScreenRole; messageId?: string }) => string;
  screenNeedles: (text: string, flatten: (text: string) => string) => string[];
  screenDiagnose: (arg: { needle?: string; needles?: string[]; role: ScreenRole; messageId?: string }) => unknown;
};

/**
 * Asserts the message is visible in the rendered conversation: the text the
 * browser actually renders (innerText of visible message bodies), not the
 * database. Streaming could break while the server still stores the reply;
 * this is what would catch a demo that shows a spinner. A reply must be in
 * the assistant row with the stored reply's messageId (or, if the row kept a
 * client-side id, in an assistant turn); a user bubble never counts as the
 * reply, so a codeword the user typed can't satisfy J6. Returns how it matched.
 */
export async function expectOnScreen(
  page: Page,
  text: string,
  what: string,
  opts: { role?: ScreenRole; messageId?: string; timeout?: number } = {},
): Promise<string> {
  // The start of each line, all in the same row: a reply in several text parts (a Thoughts or tool
  // block between them) never shows its joined text in one piece.
  const needles = screenNeedles(text, screenText);
  const snippet = needles.length ? needles.join(' | ') : screenSnippet(text);
  const arg = { needle: screenSnippet(text), needles, role: opts.role ?? 'assistant', messageId: opts.messageId };
  let how = '';
  try {
    await expect
      .poll(
        async () => {
          how = await page.evaluate(screenMatch, arg);
          return how !== '';
        },
        { message: `${what} is visible in the message list (${arg.role} turn${arg.messageId ? ` ${arg.messageId}` : ''}): "${snippet}"`, timeout: opts.timeout ?? 30_000 },
      )
      .toBe(true);
  } catch (error) {
    // What the page showed when the check gave up, read now: a later finally can change the page before Playwright's
    // own snapshot (J12's opens another chat). Each needle is shown, hidden (in a body that isn't visible) or absent.
    const seen = await page.evaluate(screenDiagnose, arg).catch((diagError: Error) => ({ unavailable: diagError.message.split('\n')[0] }));
    if (error instanceof Error) error.message = `${error.message}\nOn the page when it gave up: ${JSON.stringify(seen)}`;
    throw error;
  }
  return how;
}

/** GET /admin/status through the Console's admin proxy: `onboarded` and the checklist keys. */
export async function adminStatus(page: Page): Promise<{ onboarded: unknown; stepKeys: string[]; steps: Record<string, unknown> }> {
  const { status, json } = await consoleApi<{ onboarded?: unknown; steps?: Record<string, unknown> }>(
    page,
    'GET',
    '/api/mindstone/admin/status',
  );
  expect(status, 'GET /api/mindstone/admin/status').toBe(200);
  const steps = json.steps ?? {};
  return { onboarded: json.onboarded, stepKeys: Object.keys(steps).sort(), steps };
}

function headerFromFile(envName: string): [string, string] {
  const line = readSecretFile(envName);
  const at = line.indexOf(':');
  return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
}

/**
 * GET a gateway admin route directly (a detection probe, not part of the
 * journey), with the service token and admin credential from the harness's
 * header files. Returns the status and the error text; never a header value.
 */
export async function probeGatewayAdmin(route: string): Promise<{ route: string; status: number; error: string }> {
  const base = process.env.UAT_GATEWAY_URL;
  if (!base) throw new Error('UAT_GATEWAY_URL is not set (run through run-journey.sh)');
  const headers = Object.fromEntries([
    headerFromFile('UAT_GATEWAY_AUTH_HEADER_FILE'),
    headerFromFile('UAT_GATEWAY_ADMIN_HEADER_FILE'),
    ['x-mindstone-user-id', 'uat-harness'],
    ['x-mindstone-user-role', 'admin'],
  ]);
  // Times out like consoleApi: no answer in API_TIMEOUT_MS is "STALL: GET <route> no response in Ns", recorded.
  const response = await stall
    .nodeFetch(`${base}${route}`, {
      headers: signedForGateway('GET', `${base}${route}`, headers),
      timeoutMs: API_TIMEOUT_MS,
    })
    .catch(stallRecorded);
  let body: { error?: string } = {};
  try {
    body = JSON.parse(response.text) as { error?: string };
  } catch {
    // not JSON: no error text
  }
  return { route, status: response.status, error: String(body?.error ?? '') };
}

/**
 * A gateway admin route's JSON, read from node as a given caller: J14 (the usage report, MindStone-Agent
 * #323) reads the gateway's own totals as the admin (`role: 'admin'`, every user's usage) and as a
 * non-admin (`role: 'user'` with their id, held to their own), to check the page against. Times out
 * like probeGatewayAdmin.
 */
export async function gatewayJson<T = unknown>(
  route: string,
  caller: { userId: string; role: 'admin' | 'user' },
): Promise<{ status: number; json: T }> {
  const base = process.env.UAT_GATEWAY_URL;
  if (!base) throw new Error('UAT_GATEWAY_URL is not set (run through run-journey.sh)');
  const headers = Object.fromEntries([
    headerFromFile('UAT_GATEWAY_AUTH_HEADER_FILE'),
    headerFromFile('UAT_GATEWAY_ADMIN_HEADER_FILE'),
    ['x-mindstone-user-id', caller.userId],
    ['x-mindstone-user-role', caller.role],
  ]);
  const response = await stall
    .nodeFetch(`${base}${route}`, {
      headers: signedForGateway('GET', `${base}${route}`, headers),
      timeoutMs: API_TIMEOUT_MS,
    })
    .catch(stallRecorded);
  let json: unknown;
  try {
    json = JSON.parse(response.text);
  } catch {
    json = response.text;
  }
  return { status: response.status, json: json as T };
}

/**
 * POST JSON to a gateway admin route from node as a given caller, the way gatewayJson reads one: the learned-memory row
 * step sets a weighting setting on the admin's own learned memory (POST /admin/memory/settings, MindStone-Agent #188)
 * directly, so the Console's proxy needs no route just for the journey. Times out like probeGatewayAdmin.
 */
export async function gatewayPostJson<T = unknown>(
  route: string,
  body: unknown,
  caller: { userId: string; role: 'admin' | 'user' },
): Promise<{ status: number; json: T }> {
  const base = process.env.UAT_GATEWAY_URL;
  if (!base) throw new Error('UAT_GATEWAY_URL is not set (run through run-journey.sh)');
  const headers = Object.fromEntries([
    headerFromFile('UAT_GATEWAY_AUTH_HEADER_FILE'),
    headerFromFile('UAT_GATEWAY_ADMIN_HEADER_FILE'),
    ['x-mindstone-user-id', caller.userId],
    ['x-mindstone-user-role', caller.role],
    ['content-type', 'application/json'],
  ]);
  const text = JSON.stringify(body);
  const response = await stall
    .nodeFetch(`${base}${route}`, {
      method: 'POST',
      headers: signedForGateway('POST', `${base}${route}`, headers, text),
      body: text,
      timeoutMs: API_TIMEOUT_MS,
    })
    .catch(stallRecorded);
  let json: unknown;
  try {
    json = JSON.parse(response.text);
  } catch {
    json = response.text;
  }
  return { status: response.status, json: json as T };
}

type TranscriptLine = {
  role?: string;
  text?: string;
  metadata?: {
    model?: string;
    provider?: string;
    providerDiagnostics?: { piSession?: { sessionFile?: string; modelFallbackMessage?: string } };
  };
};

export type AnsweredBy = {
  /** The gateway's own ids (for a Pi session, provider "pi-session" and model "mindstone/<agent>"). */
  gatewayProvider?: string;
  gatewayModel?: string;
  /** What the Pi session actually called: the last provider/model pair its session file records. */
  provider?: string;
  model?: string;
  modelFallbackMessage?: string;
  transcriptFile?: string;
  sessionFile?: string;
};

/** The last {provider, model|modelId} pair anywhere in a JSONL file. */
function lastModelPair(file: string): { provider?: string; model?: string } {
  let last: { provider?: string; model?: string } = {};
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 6) return;
    const record = value as Record<string, unknown>;
    const model = typeof record.model === 'string' ? record.model : typeof record.modelId === 'string' ? record.modelId : undefined;
    if (typeof record.provider === 'string' && model) last = { provider: record.provider, model };
    for (const child of Object.values(record)) visit(child, depth + 1);
  };
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      visit(JSON.parse(line), 0);
    } catch {
      // not JSON
    }
  }
  return last;
}

/**
 * Which model answered: the gateway transcript's assistant entry whose text
 * starts like the reply, and the Pi session file it points to, which records
 * the provider and model that were actually called.
 */
export function answeredBy(replyText: string): AnsweredBy | undefined {
  stackFiles.refresh('data');
  const dir = process.env.UAT_TRANSCRIPT_DIR;
  if (!dir || !fs.existsSync(dir)) return undefined;
  const head = replyText.trim().slice(0, 40);
  const files: string[] = [];
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.jsonl?$/.test(entry.name)) files.push(full);
    }
  };
  walk(dir);
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let entry: TranscriptLine;
      try {
        entry = JSON.parse(line) as TranscriptLine;
      } catch {
        continue;
      }
      if (entry.role !== 'assistant' || !head || !(entry.text ?? '').trim().startsWith(head)) continue;
      const pi = entry.metadata?.providerDiagnostics?.piSession;
      const result: AnsweredBy = {
        gatewayProvider: entry.metadata?.provider,
        gatewayModel: entry.metadata?.model,
        modelFallbackMessage: pi?.modelFallbackMessage,
        transcriptFile: path.relative(dir, file),
        sessionFile: pi?.sessionFile ? path.basename(pi.sessionFile) : undefined,
      };
      const sessionFile = pi?.sessionFile ? stackFiles.hostPath(pi.sessionFile) : undefined;
      if (sessionFile && fs.existsSync(sessionFile)) Object.assign(result, lastModelPair(sessionFile));
      return result;
    }
  }
  return undefined;
}

type SessionEntry = {
  sessionKey?: string;
  role?: string;
  text?: string;
  runId?: string;
  timestamp?: string;
  metadata?: {
    event?: string;
    mode?: string;
    personaContext?: { injected?: boolean; personaId?: string };
    /** A reply the gateway kept when the client went away mid-reply (console #164, J16). */
    stopped?: boolean;
  };
};

// Shared with lib/recall-evidence.selftest.mjs, so the self-test runs the same transcript parsing and judging J9 uses.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { sessionLines, recallEvidence, controlEvidence, isInvariantMarkdown } = require('./recall-evidence.js') as {
  sessionLines: (text: string, conversationId: string) => SessionEntry[];
  recallEvidence: (entries: SessionEntry[], token: string, chunks?: Record<string, { text: string; updatedAt?: string }>) => RecallEvidence;
  controlEvidence: (entries: SessionEntry[], token: string, toolCalls?: string[]) => ControlEvidence;
  isInvariantMarkdown: (text: string) => boolean;
};

/**
 * J27 (MindStone-Agent #407): a Console conversation's gateway transcript entries, whole (ids and metadata), for
 * lib/agent-saves-evidence.js to judge the agent_memory_save events and find the owner's messages.
 */
export function agentSaveTranscript(conversationId: string): Array<Record<string, unknown> & { id?: string; role?: string; text?: string; metadata?: Record<string, unknown> }> {
  return conversationEntries(conversationId) as Array<Record<string, unknown> & { id?: string; role?: string; text?: string; metadata?: Record<string, unknown> }>;
}

/** A Console conversation's gateway transcript entries (session key ending in its id), in order. */
function conversationEntries(conversationId: string): SessionEntry[] {
  stackFiles.refresh('data');
  const dir = process.env.UAT_TRANSCRIPT_DIR;
  if (!dir || !fs.existsSync(dir) || !conversationId) return [];
  const entries: SessionEntry[] = [];
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.jsonl?$/.test(entry.name)) entries.push(...sessionLines(fs.readFileSync(full, 'utf8'), conversationId));
    }
  };
  walk(dir);
  return entries;
}

export type FormationEvidence = {
  sessionKey?: string;
  entries: number;
  /** Index (in the session's transcript order) of the identity_formation_prompted event, and of the first assistant entry. */
  promptedAt: number;
  firstAssistantAt: number;
  promptedRunId?: string;
  firstAssistantRunId?: string;
  mode?: string;
  /** The session's entries as role/event/runId only: no text. */
  outline: string[];
};

/**
 * What the gateway recorded for a Console conversation: its transcript
 * entries (session key ending in the conversation id), in order. Identity
 * formation shows as a `role: "event"` entry with `metadata.event:
 * "identity_formation_prompted"`, written when the prompt was injected into
 * that turn (MindStone-Agent #111); a turn without it wasn't formation, however
 * the reply reads.
 */
export function formationEvidence(conversationId: string): FormationEvidence | undefined {
  const entries = conversationEntries(conversationId);
  if (!entries.length) return undefined;
  const prompted = entries.findIndex((e) => e.role === 'event' && e.metadata?.event === 'identity_formation_prompted');
  const firstAssistant = entries.findIndex((e) => e.role === 'assistant');
  return {
    sessionKey: entries[0].sessionKey,
    entries: entries.length,
    promptedAt: prompted,
    firstAssistantAt: firstAssistant,
    promptedRunId: prompted >= 0 ? entries[prompted].runId : undefined,
    firstAssistantRunId: firstAssistant >= 0 ? entries[firstAssistant].runId : undefined,
    mode: prompted >= 0 ? entries[prompted].metadata?.mode : undefined,
    outline: entries.map((e, i) => `${i} ${e.role}${e.metadata?.event ? ` ${e.metadata.event}` : ''}${e.runId ? ` run ${e.runId}` : ''}`),
  };
}

/**
 * The persona that answered a Console conversation's latest turn (#105): the
 * gateway records the persona it injected on each assistant entry, in
 * metadata.personaContext (MindStone-Agent #112). Read by conversation, not by
 * reply text, so an older reply can't stand in for it.
 */
export function personaForConversation(conversationId: string): { found: boolean; personaId?: string } {
  const assistants = conversationEntries(conversationId).filter((e) => e.role === 'assistant');
  const latest = assistants[assistants.length - 1];
  if (!latest) return { found: false };
  const persona = latest.metadata?.personaContext;
  return { found: true, personaId: persona?.injected ? persona.personaId : undefined };
}

/**
 * Which model answered a Console conversation's latest turn (J12): like answeredBy, but found by
 * conversation (the last assistant entry of its gateway transcript), not by the reply's opening words,
 * so an earlier reply that starts the same way can't stand in for it.
 */
export function answeredInConversation(conversationId: string): AnsweredBy | undefined {
  const assistants = conversationEntries(conversationId).filter((e) => e.role === 'assistant') as Array<SessionEntry & TranscriptLine>;
  const latest = assistants[assistants.length - 1];
  if (!latest) return undefined;
  const pi = latest.metadata?.providerDiagnostics?.piSession;
  const result: AnsweredBy = {
    gatewayProvider: latest.metadata?.provider,
    gatewayModel: latest.metadata?.model,
    modelFallbackMessage: pi?.modelFallbackMessage,
    sessionFile: pi?.sessionFile ? path.basename(pi.sessionFile) : undefined,
  };
  const sessionFile = pi?.sessionFile ? stackFiles.hostPath(pi.sessionFile) : undefined;
  if (sessionFile && fs.existsSync(sessionFile)) Object.assign(result, lastModelPair(sessionFile));
  return result;
}

export type RecallEvidence = {
  entries: number;
  sessionKey?: string;
  /** Index of the reply's assistant entry, its run, and the index of the recall event in that turn (-1: none). */
  assistantAt: number;
  runId?: string;
  recallAt: number;
  recallEvents: number;
  hitCount: number;
  hits: { id?: string; chunkId?: string; title?: string; score?: number; recallMode?: string }[];
  /** Recalled chunks whose text (in the recall index) holds the token. */
  hitChunksWithToken: number;
  replyMemoryRecall?: { hitCount?: number; promptTokens?: number };
  otherEntriesWithToken: number;
  outline: string[];
  /** What the check couldn't run (not failures, but never silent). */
  notes: string[];
  /** Why the transcript doesn't prove recall; empty when it does. */
  reasons: string[];
};

export type ControlEvidence = {
  entries: number;
  assistantAt: number;
  recallEvents: number;
  withToken: number;
  /** The memory tools the turn called (null: the Pi session record couldn't be read). */
  memoryToolCalls: string[] | null;
  /** The reply names the token and the turn called a memory tool (a call, not proof the token came from it). */
  answeredByMemoryTool: boolean;
  outline: string[];
  reasons: string[];
};

/** The gateway's data dir (<checkout>/.runtime/mindstone); J5 and J9 read its records. */
function dataDir(): string {
  stackFiles.refresh('data');
  const dir = process.env.UAT_DATA_DIR ?? '';
  if (!dir || !fs.existsSync(dir)) throw new Error("UAT_DATA_DIR is not set or doesn't exist: the gateway's data dir (run through run-journey.sh)");
  return dir;
}

/** The gateway's data dir, up to date (stack mode: its mirror, copied out of the container just now). */
export function gatewayDataDir(): string {
  stackFiles.refresh('data');
  return process.env.UAT_DATA_DIR ?? '';
}

/**
 * J26 (MindStone-Agent #415 review): what the gateway host sets for Teams, read and written in the native install's
 * own config.json, as an operator would. The admin API refuses these settings (the stub's token, signing-key and
 * service URLs; where the secret is read from), so J26 never sends them through the Console. `snapshot` is the raw
 * `channels.teams` section and the stored client secret's bytes, or undefined for each that wasn't there.
 */
export type TeamsHostSnapshot = { section: unknown; secret: string | undefined };

function nativeDataDir(): string {
  if (stackFiles.stackMode()) throw new Error("J26 writes the gateway host's config.json, which only the native install has");
  return dataDir();
}

export function teamsHostSnapshot(): TeamsHostSnapshot {
  return teamsSetup.teamsHostSnapshotAt(nativeDataDir());
}

/** Merges `settings` into the host's channels.teams (null removes a key); written through a temporary file. */
export function setTeamsHostSettings(settings: Record<string, unknown>): void {
  teamsSetup.setTeamsHostSettingsAt(nativeDataDir(), settings);
}

/** Puts channels.teams and the stored client secret back exactly as the snapshot had them; throws when it can't. */
export function restoreTeamsHost(snapshot: TeamsHostSnapshot): void {
  teamsSetup.restoreTeamsHostAt(nativeDataDir(), snapshot);
}

/**
 * Deletes an agent's USER.md from the gateway's data dir (J12's restore, when there was none before: no admin route
 * removes USER.md). `userPath` is the agent's config value, relative to the config; only a file named USER.md under
 * <dataDir>/agents/ is ever removed. Returns the removed file's path relative to the data dir, or undefined when
 * there was none.
 */
export function removeAgentUserFile(userPath: string): string | undefined {
  const root = dataDir();
  const file = path.resolve(root, userPath);
  const rel = path.relative(path.join(root, 'agents'), file);
  if (path.basename(file) !== 'USER.md' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`refusing to remove ${userPath}: not a USER.md under the data dir's agents/ folder`);
  }
  if (!fs.existsSync(file)) return undefined;
  // Stack mode: the file is in the gateway container (dataDir() is a copy of it), so it goes there.
  if (!stackFiles.removeInGateway(path.relative(root, file))) fs.rmSync(file);
  return path.relative(root, file);
}

/**
 * An agent's IDENTITY.md in the gateway's data dir (J13, MindStone-Agent #417): the config's
 * `agents.<id>.identityPath` (relative to the config, as the gateway resolves it), else agents/<id>/IDENTITY.md.
 * Must exist and be under the data dir. `file` is readable now (stack mode: the mirror); `rel` is for writeAgentFile.
 */
export function agentIdentityFile(agentId: string): { file: string; rel: string } {
  const root = dataDir();
  let configured: string | undefined;
  try {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')) as {
      agents?: Record<string, { identityPath?: unknown }>;
    };
    const value = config.agents?.[agentId]?.identityPath;
    if (typeof value === 'string' && value) configured = value;
  } catch {
    // no readable config: the default place
  }
  const file = configured ? path.resolve(root, configured) : path.join(root, 'agents', agentId, 'IDENTITY.md');
  const rel = path.relative(root, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`the identity file for ${agentId} is outside the data dir (${configured})`);
  if (!fs.existsSync(file)) throw new Error(`no IDENTITY.md for agent ${agentId} at ${rel} (setup writes one)`);
  return { file, rel };
}

/**
 * The markdown with its name set as the gateway reads it: the first line starting "# " is the name
 * (MindStone-Agent packages/mindstone-core/src/identity/load.ts, extractMarkdownTitle). That line is replaced, or
 * one is put first when there is none; everything else is kept as it was.
 */
export function withIdentityTitle(markdown: string, name: string): string {
  if (/[\r\n]/.test(name)) throw new Error('an agent name is one line');
  const lines = markdown.split('\n');
  const at = lines.findIndex((line) => line.trim().startsWith('# '));
  if (at < 0) return `# ${name}\n\n${markdown}`;
  lines[at] = `# ${name}${lines[at].endsWith('\r') ? '\r' : ''}`;
  return lines.join('\n');
}

/** Writes a file that exists under the gateway's data dir: in place natively, inside the gateway container in stack mode. */
export function writeAgentFile(rel: string, content: string): void {
  const root = dataDir();
  const file = path.resolve(root, rel);
  const inside = path.relative(root, file);
  if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error(`refusing to write ${rel}: outside the data dir`);
  if (!stackFiles.writeInGateway(inside, content)) fs.writeFileSync(file, content);
}

/**
 * Loads an already-pulled embedding model into the harness's Ollama (J12): one embed of a short text through
 * Ollama's own `/api/embed`, kept loaded for 10 minutes. A cold model's first load can outlast the gateway's 10 s
 * embed timeout, and the gateway's abort cancels the load, so the memory step's Test alone never gets it loaded.
 * Read-only use of a model already there; nothing is pulled. Returns how it went, never throws.
 */
export async function warmOllamaEmbedModel(model: string, timeoutMs = 120_000): Promise<{ ok: boolean; ms: number; error?: string }> {
  // UAT_OLLAMA_HOST_URL: Ollama as this host reaches it, where that isn't how the gateway does (stack mode:
  // the gateway's container reaches it as host.docker.internal).
  const base = (process.env.UAT_OLLAMA_HOST_URL || process.env.UAT_OLLAMA_BASE_URL || '').replace(/\/v1\/?$/, '');
  const started = Date.now();
  if (!base) return { ok: false, ms: 0, error: 'UAT_OLLAMA_BASE_URL is not set' };
  try {
    const response = await fetch(`${base}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: 'warm up', keep_alive: '10m' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await response.json().catch(() => ({}))) as { embeddings?: unknown[]; error?: string };
    const ok = response.ok && Array.isArray(body.embeddings) && body.embeddings.length > 0;
    return { ok, ms: Date.now() - started, ...(ok ? {} : { error: `HTTP ${response.status} ${body.error ?? ''}`.trim() }) };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The recall index the gateway's sqlite-vec recall reads (MindStone-Agent: <dataDir>/vectors/memory.sqlite). */
function recallIndexPath(): string {
  return path.join(dataDir(), 'vectors', 'memory.sqlite');
}

export function recallIndexExists(): boolean {
  return fs.existsSync(recallIndexPath());
}

// Out of process: Playwright's loader hook can't load node:sqlite in the test process (lib/recall-index.js).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { queryRecallIndex } = require('./recall-index.js') as {
  queryRecallIndex: (dbPath: string, mode: 'embedded' | 'chunks' | 'dims' | 'chunkdims' | 'vectors', args: string[]) => Record<string, unknown>[];
};

/** Recall-index chunks whose text holds `token` and that are embedded (embedding_json set): the fact is ready to recall. */
export function embeddedChunksWith(token: string): { chunkId: string; kind: string; path: string | null }[] {
  const file = recallIndexPath();
  if (!fs.existsSync(file)) return [];
  return queryRecallIndex(file, 'embedded', [token]).map((r) => ({
    chunkId: String(r.chunk_id),
    kind: String(r.kind),
    path: r.path === null || r.path === undefined ? null : String(r.path),
  }));
}

export type IndexDims = { present: boolean; byDims: Record<string, number>; pending: number; unreadable: number };

/**
 * The recall index's chunks counted by their vector's size (J12): `byDims`
 * maps a size to its embedded chunks, `pending` counts chunks not embedded
 * yet, `unreadable` vectors that aren't valid JSON. An absent index is
 * `present: false`; one that can't be read throws (the caller keeps it a FAIL).
 */
export function recallIndexDims(): IndexDims {
  const file = recallIndexPath();
  if (!fs.existsSync(file)) return { present: false, byDims: {}, pending: 0, unreadable: 0 };
  const out: IndexDims = { present: true, byDims: {}, pending: 0, unreadable: 0 };
  for (const row of queryRecallIndex(file, 'dims', [])) {
    const n = Number(row.n ?? 0);
    if (row.dims === null || row.dims === undefined) out.pending += n;
    else if (Number(row.dims) < 0) out.unreadable += n;
    else out.byDims[String(row.dims)] = n;
  }
  return out;
}

/** A recall-index chunk as J12 judges it: its vector's size (null: no vector or gone; -1: unreadable) and the model it records, if any. */
export type IndexVector = { chunkId: string; dims: number | null; model: string | null; recorded?: boolean; recallMode?: string };

const toVector = (r: Record<string, unknown>): IndexVector => ({
  chunkId: String(r.chunk_id),
  dims: r.dims === null || r.dims === undefined ? null : Number(r.dims),
  model: typeof r.model === 'string' && r.model ? r.model : null,
  recorded: Number(r.recorded) === 1,
});

/**
 * Recall-index chunks with their vector size and model record (J12): the given ids (in that order; one that isn't
 * in the index reads as { dims: null, model: null }), or, with no ids, every chunk. `present: false` when there is no index.
 */
export function recallIndexVectors(ids?: string[]): { present: boolean; chunks: IndexVector[] } {
  const file = recallIndexPath();
  if (!fs.existsSync(file)) return { present: false, chunks: (ids ?? []).map((chunkId) => ({ chunkId, dims: null, model: null })) };
  if (!ids) return { present: true, chunks: queryRecallIndex(file, 'vectors', []).map(toVector) };
  const found = new Map(ids.length ? queryRecallIndex(file, 'chunkdims', ids).map((r) => [String(r.chunk_id), toVector(r)]) : []);
  return { present: true, chunks: ids.map((chunkId) => found.get(chunkId) ?? { chunkId, dims: null, model: null }) };
}

/**
 * The chunks recall supplied to a Console conversation (every memory_recall_injected event's hits), each with its
 * vector's size and model record in the recall index now, and how recall found it (the event's `recallMode`:
 * "embedding" by vector, "lexical" by words; "embedding" when any of its hits was by vector) (J12).
 */
export function recallHitsForConversation(conversationId: string, snapshot?: IndexVector[]): IndexVector[] {
  const modes = new Map<string, string | undefined>();
  for (const entry of conversationEntries(conversationId)) {
    if (entry.role !== 'event' || entry.metadata?.event !== 'memory_recall_injected') continue;
    for (const hit of (entry.metadata as { hits?: { chunkId?: unknown; recallMode?: unknown }[] }).hits ?? []) {
      if (typeof hit?.chunkId !== 'string') continue;
      const mode = typeof hit.recallMode === 'string' ? hit.recallMode : undefined;
      const seen = modes.get(hit.chunkId);
      // A vector hit (or one with no mode recorded) outweighs a word hit on the same chunk.
      modes.set(hit.chunkId, modes.has(hit.chunkId) && seen !== 'lexical' ? seen : mode);
    }
  }
  const ids = [...modes.keys()];
  if (!ids.length) return [];
  // As the index was when recall scored them (the snapshot taken just before the chat; lib/settings-parity-evidence.js
  // hitsAsScored); a chunk the snapshot doesn't have is read as it is now.
  const known = new Set((snapshot ?? []).map((chunk) => chunk.chunkId));
  const missing = ids.filter((id) => !known.has(id));
  return settingsParity.hitsAsScored({ modes: [...modes], snapshot, now: missing.length ? recallIndexVectors(missing).chunks : [] });
}

/**
 * The recall index once it has settled (J12): read until two readings 3 s apart agree (the background indexing of
 * the last turn is done), at most `timeoutMs`. Taken just before a chat whose recall J12 judges.
 */
export async function settledIndexVectors(page: Page, timeoutMs = 60_000): Promise<{ present: boolean; chunks: IndexVector[]; settled: boolean; waitedMs: number }> {
  const started = Date.now();
  const sig = (r: { chunks: IndexVector[] }) => JSON.stringify(r.chunks.map((c) => [c.chunkId, c.dims, c.model]).sort());
  let last = recallIndexVectors();
  for (;;) {
    await page.waitForTimeout(3_000);
    const next = recallIndexVectors();
    if (sig(next) === sig(last)) return { ...next, settled: true, waitedMs: Date.now() - started };
    last = next;
    if (Date.now() - started >= timeoutMs) return { ...last, settled: false, waitedMs: Date.now() - started };
  }
}

/**
 * Waits (polling, not sleeping blindly) until the recall index has an
 * embedded chunk holding `token`: the product's capture and indexing are
 * done. Returns at once when it's already there, and empty on timeout. An
 * index that can't be read yet (being created) counts as not ready.
 */
export async function waitForEmbeddedChunk(
  page: Page,
  token: string,
  timeoutMs: number,
): Promise<{ chunks: { chunkId: string; kind: string; path: string | null }[]; waitedMs: number; lastError?: string }> {
  const started = Date.now();
  let lastError: string | undefined;
  for (;;) {
    let chunks: { chunkId: string; kind: string; path: string | null }[] = [];
    try {
      chunks = embeddedChunksWith(token);
      lastError = undefined;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (chunks.length || Date.now() - started >= timeoutMs) return { chunks, waitedMs: Date.now() - started, lastError };
    await page.waitForTimeout(2_000);
  }
}

/**
 * Whether the gateway's recall supplied `token` to a Console conversation's
 * latest turn (J9): its transcript's `memory_recall_injected` event for the
 * reply's own run, with hits, one of whose chunks (read from the recall
 * index by chunk_id) holds the token and was written no later than the
 * event (by updated_at, when the index has it); and the token in no other entry
 * (lib/recall-evidence.js). Read by conversation, so another chat's recall
 * can't stand in.
 */
export function recallForConversation(conversationId: string, token: string): RecallEvidence & { indexError?: string } {
  const entries = conversationEntries(conversationId);
  const chunkIds = entries
    .filter((e) => e.role === 'event' && e.metadata?.event === 'memory_recall_injected')
    .flatMap((e) => ((e.metadata as { hits?: { chunkId?: unknown }[] }).hits ?? []).map((h) => h?.chunkId))
    .filter((id): id is string => typeof id === 'string');
  let chunks: Record<string, { text: string; updatedAt?: string }> | undefined;
  let indexError: string | undefined;
  try {
    const file = recallIndexPath();
    if (chunkIds.length && !fs.existsSync(file)) throw new Error('no recall index (vectors/memory.sqlite)');
    chunks = chunkIds.length
      ? Object.fromEntries(
          queryRecallIndex(file, 'chunks', chunkIds).map((r) => [
            String(r.chunk_id),
            { text: String(r.text), ...(r.updated_at === undefined ? {} : { updatedAt: String(r.updated_at) }) },
          ]),
        )
      : {};
  } catch (error) {
    indexError = error instanceof Error ? error.message : String(error);
  }
  const evidence = recallEvidence(entries, token, chunks);
  return indexError ? { ...evidence, indexError } : evidence;
}

/**
 * The Pi session file a Console conversation's latest reply points to, read as JSONL (lines that aren't JSON are
 * skipped). `why` says what was missing when there is no reply, no session file, or it can't be read.
 */
function piSessionForConversation(conversationId: string): { sessionFile?: string; records: unknown[]; why?: string } {
  const assistants = conversationEntries(conversationId).filter((e) => e.role === 'assistant') as Array<SessionEntry & TranscriptLine>;
  if (!assistants.length) return { records: [], why: `the gateway transcript has no reply for conversation ${conversationId} (UAT_TRANSCRIPT_DIR)` };
  const pi = assistants[assistants.length - 1]?.metadata?.providerDiagnostics?.piSession;
  if (!pi?.sessionFile) return { records: [], why: "the conversation's latest reply names no Pi session file" };
  let sessionFile: string;
  try {
    sessionFile = stackFiles.hostPath(pi.sessionFile);
  } catch (error) {
    return { records: [], why: `the Pi session file ${path.basename(pi.sessionFile)} couldn't be copied out: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!fs.existsSync(sessionFile)) return { sessionFile, records: [], why: `the Pi session file ${path.basename(sessionFile)} isn't there` };
  const records: unknown[] = [];
  try {
    for (const line of fs.readFileSync(sessionFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        // not JSON
      }
    }
  } catch (error) {
    return { sessionFile, records: [], why: `the Pi session file couldn't be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { sessionFile, records };
}

/**
 * The tool names a Console conversation's turns called, from the Pi session
 * file its latest reply points to (`toolCall` blocks). Undefined when there
 * is no reply, no session file, or it can't be read.
 */
export function toolCallsForConversation(conversationId: string): string[] | undefined {
  const session = piSessionForConversation(conversationId);
  if (session.why) return undefined;
  const names: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 8) return;
    const record = value as Record<string, unknown>;
    if (record.type === 'toolCall' && typeof record.name === 'string') names.push(record.name);
    for (const child of Object.values(record)) visit(child, depth + 1);
  };
  for (const record of session.records) visit(record, 0);
  return names;
}

// A clean-up write the gateway may refuse for advanced settings (lib/advanced-restore.js), shared with
// lib/advanced-restore.selftest.mjs (#178): written under a grant that is undone after.
type RestoreWrite = { status: number; json?: unknown };
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const { restoreUnderGrant } = require('./advanced-restore.js') as {
  restoreUnderGrant: (io: {
    write: () => Promise<RestoreWrite>;
    advancedOn: () => Promise<boolean>;
    setAdvanced: (on: boolean) => Promise<{ status: number }>;
  }) => Promise<{ result: RestoreWrite; granted: boolean; advancedRestored: boolean; log: string[] }>;
};

// J15's restore plan (lib/shell-restore.js), shared with lib/shell-restore.selftest.mjs (#178).
export type J15RestoreAction =
  | { do: 'grant'; why: string }
  | { do: 'put'; mode: string }
  | { do: 'revoke'; why: string }
  | { do: 'report'; what: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const { j15RestorePlan } = require('./shell-restore.js') as {
  j15RestorePlan: (state: {
    previous: string;
    advancedBefore: boolean;
    advancedNow: boolean;
    modeNow: string | undefined;
  }) => J15RestoreAction[];
};

// J15's turn classification (lib/shell-evidence.js), shared with lib/shell-evidence.selftest.mjs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { classifyShellTurn } = require('./shell-evidence.js') as {
  classifyShellTurn: (arg: { records: unknown[]; marker: string; want: string; reply: string }) => ShellTurnVerdict;
};
export type ShellTurnVerdict = {
  kind: 'ok' | 'a' | 'b' | 'c' | 'unclassified';
  why: string;
  calls: { id?: string; arguments: unknown; result: { isError: boolean; output: string } | null }[];
  otherTools: string[];
};

/**
 * J15: what the gateway recorded for the turn that asked the agent to run a command (lib/shell-evidence.js), from
 * the conversation's Pi session file. The session file can land a moment after the reply, so it waits up to `waitMs`
 * (5 s for a reply that has the value) for the turn to appear; after that it is "unclassified", with what was missing. It never
 * throws: evidence that can't be read (a copy out of the stack that fails) is "unclassified" too, so it can't decide
 * J15's verdict, which is the reply's alone.
 */
export async function shellTurnEvidence(
  conversationId: string,
  marker: string,
  want: string,
  reply: string,
  waitMs = 20_000,
): Promise<ShellTurnVerdict & { conversationId: string; sessionFile?: string }> {
  const started = Date.now();
  // A reply with the value has passed already: its record is still read, but waited for 5 s at most.
  const limit = Boolean(want) && reply.includes(want) ? Math.min(waitMs, 5_000) : waitMs;
  for (;;) {
    let session: { sessionFile?: string; records: unknown[]; why?: string };
    try {
      session = piSessionForConversation(conversationId);
    } catch (error) {
      session = { records: [], why: `the gateway's record couldn't be read: ${error instanceof Error ? error.message : String(error)}` };
    }
    const verdict: ShellTurnVerdict = session.why
      ? { kind: 'unclassified', why: session.why, calls: [], otherTools: [] }
      : classifyShellTurn({ records: session.records, marker, want, reply });
    if (verdict.kind !== 'unclassified' || Date.now() - started >= limit) {
      return { ...verdict, conversationId, sessionFile: session.sessionFile ? path.basename(session.sessionFile) : undefined };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/**
 * J9's negative control: with automatic recall off, the conversation has no
 * recall event, no reply hitCount, and the token only in a reply whose turn
 * called a memory tool (lib/recall-evidence.js).
 */
export function controlForConversation(conversationId: string, token: string): ControlEvidence {
  const entries = conversationEntries(conversationId);
  // The tool calls matter only when a reply names the token; a clean control never needs the session record.
  const replyNamesToken = entries.some((e) => e.role === 'assistant' && (e.text ?? '').toLowerCase().includes(token.toLowerCase()));
  return controlEvidence(entries, token, replyNamesToken ? toolCallsForConversation(conversationId) : []);
}

/** Text files under `dir` (recursively), or `dir` itself if it's a file. */
function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  if (fs.statSync(dir).isFile()) return [dir];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : entry.isFile() ? [full] : [];
  });
}

/** Whether a file's bytes hold `text` (an ASCII token), ignoring case; binary files (the sqlite index) included. */
const fileHolds = (file: string, text: string) =>
  fs.statSync(file).size < 256 * 1024 * 1024 && fs.readFileSync(file).toString('latin1').toLowerCase().includes(text.toLowerCase());

/**
 * The files in the gateway's memory stores whose bytes hold `text`, as paths
 * relative to the data dir: <dataDir>/memory, <dataDir>/vectors (the sqlite
 * index included), <dataDir>/journals and <dataDir>/LOG.md. Left out:
 * memory/recall-usage.jsonl (a usage log, not a memory) and the transcripts
 * (they hold every message anyway).
 */
export function memoryStoreFilesWith(text: string): string[] {
  const root = dataDir();
  return ['memory', 'vectors', 'journals', 'LOG.md']
    .flatMap((store) => filesUnder(path.join(root, store)))
    .filter((file) => path.basename(file) !== 'recall-usage.jsonl' && fileHolds(file, text))
    .map((file) => path.relative(root, file))
    .sort();
}

/**
 * The files the gateway puts in every prompt, with no recall: each agent's
 * USER.md and IDENTITY.md (agents/<id>/, and any identityPath/userPath the
 * config names, relative to it), memory/MEMORY.md (the memory index), and
 * the invariant files (memory files with a top-level `invariant:`, which the
 * invariant tier injects on every turn). Returns what was checked and which
 * of them hold `text`, relative to the data dir.
 */
export function promptFilesWith(text: string): { checked: string[]; found: string[] } {
  const root = dataDir();
  const files = new Set<string>();
  for (const agent of fs.existsSync(path.join(root, 'agents')) ? fs.readdirSync(path.join(root, 'agents')) : []) {
    for (const name of ['USER.md', 'IDENTITY.md']) files.add(path.join(root, 'agents', agent, name));
  }
  try {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')) as unknown;
    const visit = (value: unknown, depth: number) => {
      if (!value || typeof value !== 'object' || depth > 6) return;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if ((k === 'identityPath' || k === 'userPath') && typeof v === 'string') files.add(path.resolve(root, v));
        else visit(v, depth + 1);
      }
    };
    visit((config as { agents?: unknown }).agents, 0);
  } catch {
    // no readable config: the agents/ files still count
  }
  files.add(path.join(root, 'memory', 'MEMORY.md'));
  for (const store of ['memory', 'journals', 'LOG.md']) {
    for (const file of filesUnder(path.join(root, store))) {
      if (file.endsWith('.md') && isInvariantMarkdown(fs.readFileSync(file, 'utf8'))) files.add(file);
    }
  }
  const existing = [...files].filter((file) => fs.existsSync(file) && fs.statSync(file).isFile());
  return {
    checked: existing.map((file) => path.relative(root, file)).sort(),
    found: existing.filter((file) => fileHolds(file, text)).map((file) => path.relative(root, file)).sort(),
  };
}

// J10 (the persona builder in the Console, MindStone-Agent #125). Shared with lib/persona-builder.selftest.mjs, so the
// self-test runs the same PENDING decision and the same judging of the gateway transcript.
export type PersonaComponents = {
  personaId?: string;
  skills?: string[] | 'all';
  skillsInPrompt?: string[];
  globalKnowledgebases?: string[] | 'all';
  privateKnowledgebases?: 'own' | 'none';
};
export type PersonaTurnEvidence = {
  entries: number;
  sessionKey?: string;
  assistantAt: number;
  runId?: string;
  personaId?: string;
  personaReason?: string;
  components?: PersonaComponents;
  recallAt: number;
  turnHits: { id?: string; chunkId?: string; source?: string }[];
  allHits: { id?: string; chunkId?: string; source?: string }[];
  withToken: number[];
  outline: string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const personaBuilder = require('./persona-builder-evidence.js') as {
  j10Decision: (arg: { listShown: boolean; createOffered: boolean; expectPersonaBuilder: boolean; gatewayRoutes?: boolean }) => {
    verdict: 'run' | 'pending' | 'fail';
    why: string;
  };
  personaTurnEvidence: (entries: SessionEntry[], token: string) => PersonaTurnEvidence;
  builtPersonaReasons: (ev: PersonaTurnEvidence, opts: { personaId: string; kbId: string }) => string[];
  isolationReasons: (ev: PersonaTurnEvidence, opts: { builtPersonaId: string; controlPersonaId: string; tokenMayLeak?: boolean }) => string[];
  skillsVerdict: (arg: { picked: string; installed: string[]; built?: PersonaComponents; control?: PersonaComponents }) => {
    provable: boolean;
    why: string;
    reasons: string[];
  };
  personaRestore: (arg: { before: string | null; now: string | null; known: string[] }) => {
    action: 'none' | 'activate' | 'clear';
    active: string | null;
    why: string;
  };
};
export const { j10Decision, builtPersonaReasons, isolationReasons, skillsVerdict, personaRestore } = personaBuilder;

/** A Console conversation's gateway transcript, read for its latest reply's persona, components and recall hits (J10). */
export function personaTurnForConversation(conversationId: string, token: string): PersonaTurnEvidence {
  return personaBuilder.personaTurnEvidence(conversationEntries(conversationId), token);
}

// J11 (enterprise endpoint, MindStone-Agent #126). Shared with lib/enterprise.selftest.mjs, so the self-test runs the
// same PENDING decision and the same judging of the stub's request log.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const enterprise = require('./enterprise-evidence.js') as {
  ENDPOINT_PATH: string;
  RESPONSES_PATH: string;
  API_VERSION: string;
  j11Decision: (arg: { kindOffered: boolean; formPresent: boolean; expectEnterprise: boolean; gatewayOffers?: boolean }) => {
    verdict: 'run' | 'pending' | 'fail';
    why: string;
  };
  readStubLog: (file: string) => { entries: StubEntry[]; unreadable: number; missing: boolean };
  stubProof: (
    entries: StubEntry[],
    opts: { sinceMs?: number; nonce?: string; requestN?: number; path?: string; apiVersion?: string },
  ) => { matched?: StubEntry; recent: string[]; reasons: string[] };
  stubLeaks: (entries: StubEntry[]) => string[];
  expectedStatusLinks: (arg: { links: string[]; today: string[]; expectEnterprise: boolean }) => { expected: string[]; note?: string };
};
export const { j11Decision, expectedStatusLinks } = enterprise;

/** J11's last check, on every path that doesn't FAIL: no request in the stub's whole log leaked a credential or the key. */
export function stubLeakReasons(log: string): string[] {
  return enterprise.stubLeaks(enterprise.readStubLog(log).entries);
}

/** One request the stub Azure endpoint recorded (lib/azure-stub.mjs): no key, no credential values, no body. */
export type StubEntry = {
  n: number;
  at: string;
  method: string;
  path: string;
  apiVersion: string | null;
  queryNames?: string[];
  auth: 'ok' | 'wrong' | 'missing';
  status: number;
  answered: string;
  tokenSent: boolean;
  keyOutsideApiKeyHeader: boolean;
  forbiddenCredentialSeen: string[];
  body: { bytes: number; model?: string; stream?: boolean; lastUserText?: string };
};

/**
 * The stub Azure OpenAI endpoint run-journey.sh started for J11: its origin, the Endpoint J11 types
 * (`<origin>/openai/v1`, like a real resource's), the deployment name, the per-run token its replies
 * carry, the fake key's file and the request log. Undefined when the harness didn't start one.
 */
export function enterpriseStub():
  | { url: string; endpoint: string; deployment: string; token: string; keyFile: string; log: string }
  | undefined {
  const url = process.env.UAT_ENT_STUB_URL ?? '';
  const token = process.env.UAT_ENT_TOKEN ?? '';
  const keyFile = process.env.UAT_ENT_KEY_FILE ?? '';
  const log = process.env.UAT_ENT_STUB_LOG ?? '';
  if (!url || !token || !keyFile || !log) return undefined;
  return {
    url,
    // The Endpoint typed in the UI: the stub as the gateway reaches it (stack mode: from its container,
    // UAT_ENT_STUB_GATEWAY_URL); natively the same origin the harness checks.
    endpoint: `${process.env.UAT_ENT_STUB_GATEWAY_URL || url}${enterprise.ENDPOINT_PATH}`,
    deployment: process.env.UAT_ENT_DEPLOYMENT ?? 'uat-gpt-4o',
    token,
    keyFile,
    log,
  };
}

/** Whether the stub answers its health route; a stub that doesn't answer is a STALL (recorded), like any harness request. */
export async function stubHealth(url: string): Promise<number> {
  const response = await stall.nodeFetch(`${url}/__stub/health`, { timeoutMs: API_TIMEOUT_MS }).catch(stallRecorded);
  return response.status;
}

/**
 * Waits (polling the request log, up to `timeoutMs`) until the stub's log proves the step's call
 * (lib/enterprise-evidence.js stubProof). The stub logs a request before it answers it, so the proof is
 * usually there at once. Returns the last judgement either way.
 */
export async function waitForStubProof(
  page: Page,
  log: string,
  opts: { sinceMs: number; nonce?: string; requestN?: number },
  timeoutMs = 15_000,
): Promise<ReturnType<typeof enterprise.stubProof> & { entries: StubEntry[] }> {
  const started = Date.now();
  for (;;) {
    const { entries } = enterprise.readStubLog(log);
    const proof = enterprise.stubProof(entries, opts);
    if (!proof.reasons.length || Date.now() - started >= timeoutMs) return { ...proof, entries };
    await page.waitForTimeout(1_000);
  }
}

// J12 (settings parity, MindStone-Agent #140). Shared with lib/settings-parity.selftest.mjs, so the self-test runs the
// same PENDING decision, parity table rule, model pick and match, and embedding-change judgement.
export type ParityRow = {
  step: string;
  kind: 'change' | 'in-place' | 'none';
  /** What Settings shows for it (the saved value, or the control's state). */
  shows?: string;
  href?: string;
  control?: boolean;
  /** Whether following the Change link opened just that step (and why not). */
  opened?: boolean;
  openedWhy?: string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const settingsParity = require('./settings-parity-evidence.js') as {
  SETUP_STEPS: string[];
  CHANGE_STEPS: Record<string, string>;
  IN_PLACE_STEPS: Record<string, string>;
  changeHref: (change: string) => string;
  j12Decision: (arg: { settingsShown: boolean; sectionPresent: boolean; expectParity: boolean; gatewayRoute?: boolean }) => {
    verdict: 'run' | 'pending' | 'fail';
    why: string;
  };
  parityReasons: (rows: ParityRow[]) => string[];
  isCloudModel: (id: string) => boolean;
  pickAlternateModel: (values: string[], current: string | undefined, preferred?: string) => string | undefined;
  modelMatchReasons: (arg: { chosen: string; saved?: string; shown?: string; answered?: AnsweredBy }) => string[];
  memoryChangeVerdict: (arg: {
    before: { spec?: string; dims?: number; chunks?: number };
    after: { spec?: string; dims?: number };
    warned?: string;
    reported?: number;
    index?: IndexDims;
    probe?: { error: boolean; errorText?: string; text: string; fact: IndexVector[]; hits: IndexVector[]; snapshotOther?: number };
    reembedded?: { otherLeft: number; waitedMs: number };
  }) => { verdict: 'pass' | 'fail' | 'pending'; why: string; reasons: string[]; unproven: string[]; notExercised: string[]; stale: number };
  restoredIndexReasons: (arg: { spec?: string; dims?: number; present: boolean; chunks: IndexVector[]; recalled?: IndexVector[] }) => string[];
  otherModelCount: (chunks: IndexVector[], model: { spec?: string; dims?: number }) => number;
  hitsAsScored: (arg: { modes: [string, string | undefined][]; snapshot?: IndexVector[]; now?: IndexVector[] }) => IndexVector[];
  restoreOutcome: (arg: {
    settings: { ok: boolean; lines: string[] };
    index?: { required: boolean; ran: boolean; reasons?: string[]; why?: string };
  }) => { ok: boolean; lines: string[]; failures: string[] };
  EMBEDDING_WARNING: RegExp;
  CROSS_MODEL_NOT_EXERCISED: string;
  COLD_MODEL_FINDING: { id: string; issue: string; text: (spec: string, first: string) => string };
};
export const {
  SETUP_STEPS,
  CHANGE_STEPS,
  IN_PLACE_STEPS,
  changeHref,
  j12Decision,
  parityReasons,
  pickAlternateModel,
  modelMatchReasons,
  memoryChangeVerdict,
  restoredIndexReasons,
  restoreOutcome,
  otherModelCount,
  EMBEDDING_WARNING,
  COLD_MODEL_FINDING,
} = settingsParity;

/** Text that means the Console showed an error, not an answer. */
export const ERROR_REPLY =
  /(routing_error|no model route|something went wrong|an error occurred|error occurred while|\b(401|403|404|500|501|502|503)\b.*(error|unauthorized|not implemented)|ECONNREFUSED|fetch failed)/i;

// ---- The user journeys' scaffolding (MindStone-Agent #388, epic #387; design section 15) ----
// J0 uses all of it; J16 onward build on it: a second (and third) USER account, "(API probe)" steps against the
// Console's or the gateway's routes as a given account, and the stack-install gate. Judged by lib/user-journey.js,
// shared with lib/user-journey.selftest.mjs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const userJourney = require('./user-journey.js') as {
  REFUSED_STATUSES: number[];
  NOT_FOUND: number;
  stackModeDecision: (arg: { journey: string; installMode?: string; flag?: string; flagOn?: boolean }) => {
    verdict: 'run' | 'pending' | 'fail';
    why: string;
  };
  probeReasons: (result: ProbeResult, expectation: ProbeExpectation) => string[];
  scaffoldExpectations: (arg: { email: string; broken?: boolean }) => {
    allowed: { path: string; expectation: ProbeExpectation };
    control: { path: string; expectation: ProbeExpectation };
    refused: { path: string; expectation: ProbeExpectation };
  };
  stoppedReplyReasons: (entries: SessionEntry[], reachedEnd: (text: string) => boolean) => string[];
  redactAuthBody: (text: string, max?: number) => string;
  j16RouteReasons: (arg: {
    provider: string;
    chosen?: string;
    route?: { mode?: string; defaultModel?: string };
  }) => string[];
};
export const { REFUSED_STATUSES, stackModeDecision, probeReasons, scaffoldExpectations, j16RouteReasons, redactAuthBody } =
  userJourney;

/**
 * J16 (console #164): whether the gateway's own record shows a conversation's reply was stopped (lib/user-journey.js
 * stoppedReplyReasons), with the conversation's entries as role and marker only, no text.
 */
export function stoppedReplyEvidence(
  conversationId: string,
  reachedEnd: (text: string) => boolean,
): { reasons: string[]; outline: string[] } {
  const entries = conversationEntries(conversationId);
  return {
    reasons: userJourney.stoppedReplyReasons(entries, reachedEnd),
    outline: entries.map(
      (e, i) =>
        `${i} ${e.role}${e.metadata?.stopped === true ? ' stopped' : ''}${e.runId ? ` run ${e.runId}` : ''}`,
    ),
  };
}

// J26's judging (MindStone-Agent #405 part 1, Microsoft Teams set up in the Console), shared with
// lib/teams-setup.selftest.mjs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const teamsSetup = require('./teams-setup-evidence.js') as {
  teamsDecision: (arg: { installMode?: string; flagOn: boolean; stubUrl: string }) => { verdict: 'run' | 'fail' | 'pending'; why: string };
  savedTeamsReasons: (arg: { json: unknown; appId: string; tenantId: string; owner: string; secret: string }) => string[];
  repliesReasons: (arg: { sent: unknown; allowedConversation: string; deniedConversation: string }) => string[];
  statusReasons: (arg: { row: unknown; inbound: number; denied: number; rejected: number }) => string[];
  panelReasons: (arg: { shown: Record<string, string>; row: unknown }) => string[];
  teamsHostSnapshotAt: (dataDir: string) => { section: unknown; secret: string | undefined };
  setTeamsHostSettingsAt: (dataDir: string, settings: Record<string, unknown>) => void;
  restoreTeamsHostAt: (dataDir: string, snapshot: { section: unknown; secret: string | undefined }) => void;
};
export const { teamsDecision, savedTeamsReasons, repliesReasons, statusReasons, panelReasons } = teamsSetup;

// J27's judging (MindStone-Agent #407), shared with lib/agent-saves.selftest.mjs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const agentSaves = require('./agent-saves-evidence.js') as {
  saveEvents: (entries: unknown[]) => Array<Record<string, unknown>>;
  itemForQuote: (items: unknown[] | undefined, quote: string) => Record<string, unknown> | undefined;
  savedQuotesReasons: (arg: { items: unknown[] | undefined; entries: unknown[]; quotes: string[] }) => string[];
  earlierSaveReasons: (arg: { items: unknown[] | undefined; entries: unknown[]; quote: string; earlierMessageId?: string; savedBeforeAsk: boolean }) => string[];
};
export const { saveEvents, itemForQuote, savedQuotesReasons, earlierSaveReasons } = agentSaves;

/**
 * What a probe expects: a status (or one of several), or a refusal (401 or 403; 404 too only with notFoundOk, for an
 * ownership check that hides the resource on purpose); body fields that must equal; strings the body must not hold.
 * Pair every refusal probe with a positive control on the same route, as an account that is allowed.
 */
export type ProbeExpectation = {
  status?: number | number[];
  refused?: boolean;
  notFoundOk?: boolean;
  body?: Record<string, unknown>;
  excludes?: string[];
};
export type ProbeResult = { method: string; path: string; status: number; json: unknown };

/**
 * A Console account made in the stack's Console container with LibreChat's own create-user (the Console has no page
 * for adding users): J14's non-admin and the user journeys' User 2 and User 3. The password reaches create-user on
 * stdin, never argv. Returns create-user's output.
 */
export function createConsoleUser(email: string, name: string, username: string, password: string): string {
  const dir = process.env.UAT_STACK_DIR;
  const project = process.env.UAT_STACK_PROJECT;
  if (!dir || !project) throw new Error('a second Console account needs the stack install (UAT_STACK_DIR, UAT_STACK_PROJECT)');
  // The stack's own compose files, named, as lib/stack-files.js does: never a default.
  const files = ['-f', path.join(dir, 'compose.yml')];
  if (fs.existsSync(path.join(dir, 'compose.override.yml'))) files.push('-f', path.join(dir, 'compose.override.yml'));
  return execFileSync(
    'docker',
    ['compose', '-p', project, '--project-directory', dir, ...files, 'exec', '-T', 'console', 'npm', 'run', '--silent', 'create-user', '--', email, name, username, '--email-verified=true'],
    { input: `${password}\n`, encoding: 'utf8', timeout: 120_000 },
  );
}

/** A USER account signed in in its own browser context. close() closes that context. */
export type UserAccount = {
  label: string;
  email: string;
  userId: string;
  role: string;
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
};

/**
 * A new USER account (User 2, User 3, ...), as J14 U5 makes its non-admin: created with createConsoleUser under a fresh
 * per-run email, signed in on /login in a fresh browser context (no session shared with the admin's page), and
 * checked to be a plain USER through GET /api/user. `label` names it in the evidence (`create-user-<label>.txt`).
 * The caller closes it (try/finally) when done.
 */
export async function newUserAccount(browser: Browser, testInfo: TestInfo, label: string): Promise<UserAccount> {
  const slug = label.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const email = `uat-${slug}-${stamp}@example.com`;
  const password = `Uat-${stamp}-${crypto.randomBytes(8).toString('hex')}!`;
  const made = createConsoleUser(email, `UAT ${label}`, `uat${slug}${stamp}`, password);
  await attachText(testInfo, `create-user-${slug}.txt`, made.split(password).join('<password>'));
  const context = await browser.newContext({ baseURL: process.env.UAT_CONSOLE_URL });
  try {
    const page = await context.newPage();
    await navigate(page, '/login');
    await page.getByLabel('Email').fill(email);
    await fillSecret(page.getByLabel('Password'), password);
    await page.getByTestId('login-button').click();
    await page.waitForURL(/\/c\//, { timeout: 60_000 });
    const me = await consoleApi<{ id?: string; _id?: string; role?: string; email?: string }>(page, 'GET', '/api/user');
    const userId = String(me.json?.id ?? me.json?._id ?? '');
    if (me.status !== 200 || !userId) throw new Error(`${label} signed in, but GET /api/user answered ${me.status} with no user id`);
    if (me.json?.role !== 'USER') throw new Error(`${label} should be a plain USER, but GET /api/user says role ${JSON.stringify(me.json?.role)}`);
    return { label, email, userId, role: me.json.role, context, page, close: () => context.close() };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

/** An "(API probe)": a Console route called from `page`'s signed-in account (its own cookie and token), not through the UI. */
export async function consoleProbe(page: Page, method: string, route: string, body?: unknown): Promise<ProbeResult> {
  const { status, json } = await consoleApi(page, method, route, body);
  return { method, path: route, status, json };
}

/**
 * An "(API probe)" straight to the gateway, as a given account (its Console user id and role, the identity the Console
 * forwards), with the harness's gateway credentials. GET, or POST with a body.
 */
export async function gatewayProbe(
  route: string,
  caller: { userId: string; role: 'admin' | 'user' },
  options: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<ProbeResult> {
  const method = options.method ?? 'GET';
  const { status, json } = method === 'POST' ? await gatewayPostJson(route, options.body ?? {}, caller) : await gatewayJson(route, caller);
  return { method, path: route, status, json };
}

/** Fails the step, naming every reason, unless the probe meets its expectation (lib/user-journey.js probeReasons). */
export function expectProbe(result: ProbeResult, expectation: ProbeExpectation, what: string): void {
  const reasons = probeReasons(result, expectation);
  if (reasons.length) throw new Error(`${what}: ${reasons.join('; ')}`);
}
