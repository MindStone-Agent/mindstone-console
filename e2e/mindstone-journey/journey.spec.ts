/**
 * The MindStone demo journey (MindStone-Agent #106), in the Console UI only,
 * against a fresh install made by run-journey.sh. Each step is its own test
 * and reports PASS, FAIL, PENDING or MOCK.
 *
 * Two guided-setup flows are known (lib/journey.ts FLOWS): `pre-102` (Access,
 * Model provider, Model, Persona, Finish) and `102` (adds Memory, Connectors
 * and About you; Start a chat sends the first turn and the agent answers with
 * identity formation). J2 detects the flow from the Console's step list and
 * drives it; an unknown list FAILs. J3 and J5 are real tests in the `102`
 * flow and PENDING in `pre-102`. J9 (recall across chats) is PENDING while
 * setup leaves automatic recall off, and real once it's on by default.
 * J10 (the persona builder, MindStone-Agent #125) is PENDING while the
 * Personas page has no "Build a persona"; it is in the gate only with
 * UAT_EXPECT_PERSONA_BUILDER=1, and never in the DEMO SUBSET.
 * J11 (an enterprise Azure OpenAI endpoint, against the harness's stub) is
 * PENDING while the Console has no enterprise form; it is in the gate only
 * with UAT_EXPECT_ENTERPRISE=1, and never in the DEMO SUBSET.
 * J12 (settings parity, MindStone-Agent #140) runs after J9 and before J10: it
 * is PENDING while Settings has no "Your setup" section, in the gate only with
 * UAT_EXPECT_SETTINGS_PARITY=1, and never in the DEMO SUBSET. It changes the
 * default model, the memory setting and USER.md from Settings, and puts them
 * back in a finally, so J10 and J11 start from the setup J2 made.
 *
 * PENDING steps first assert the flow's exact state: the setup step list, the
 * gateway's onboarding checklist keys, the links on /mindstone, and 404 from
 * the admin routes the feature will add. Only if all of that is unchanged do
 * they call test.fixme() with the issue's "done when". Any change fails the
 * step with "state changed: review this PENDING test", so a landed (or half
 * landed) feature can't sit unnoticed as PENDING.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Page, Request, TestInfo } from '@playwright/test';
import {
  doctorAfterSetup,
  ENDPOINT_LABEL,
  ERROR_REPLY,
  FLOWS,
  PROVIDER,
  PROVIDER_MODEL,
  adminStatus,
  answeredBy,
  appears,
  attachText,
  consoleApi,
  detectFlow,
  ensureMindStoneModel,
  ensureSignedIn,
  enterpriseStub,
  expectedStatusLinks,
  expectOnScreen,
  expectReplyLabel,
  agentIdentityFile,
  withIdentityTitle,
  writeAgentFile,
  shownAgentName,
  CHAT_MODEL,
  fillSecret,
  formationEvidence,
  gatewayDataDir,
  gatewayExcerpt,
  gatewayJson,
  gatewayPostJson,
  LOGS,
  controlForConversation,
  memoryStoreFilesWith,
  messageText,
  conversationId,
  navigate,
  note,
  probeGatewayAdmin,
  readSecretFile,
  readState,
  recallForConversation,
  recallIndexExists,
  sendAndWaitForReply,
  shot,
  signIn,
  promptFilesWith,
  waitForEmbeddedChunk,
  waitForReplyTo,
  writeState,
  personaForConversation,
  j11Decision,
  stubHealth,
  stubLeakReasons,
  waitForStubProof,
  j10Decision,
  personaRestore,
  builtPersonaReasons,
  isolationReasons,
  skillsVerdict,
  personaTurnForConversation,
  uiResponse,
  answeredInConversation,
  stoppedReplyEvidence,
  shellTurnEvidence,
  j15RestorePlan,
  restoreUnderGrant,
  j12Decision,
  parityReasons,
  pickAlternateModel,
  modelMatchReasons,
  memoryChangeVerdict,
  recallIndexDims,
  recallHitsForConversation,
  recallIndexVectors,
  settledIndexVectors,
  warmOllamaEmbedModel,
  otherModelCount,
  recordFinding,
  COLD_MODEL_FINDING,
  restoreOutcome,
  removeAgentUserFile,
  recordRestoreFailure,
  restoredIndexReasons,
  EMBEDDING_WARNING,
  SETUP_STEPS,
  CHANGE_STEPS,
  IN_PLACE_STEPS,
  createConsoleUser,
  hasSession,
  newUserAccount,
  consoleProbe,
  expectProbe,
  stackModeDecision,
  scaffoldExpectations,
  j16RouteReasons,
  redactAuthBody,
  gatewayProbe,
  teamsDecision,
  teamsHostSnapshot,
  setTeamsHostSettings,
  restoreTeamsHost,
  savedTeamsReasons,
  repliesReasons,
  statusReasons,
  panelReasons,
  agentSaveTranscript,
  saveEvents,
  itemForQuote,
  savedQuotesReasons,
  earlierSaveReasons,
} from './lib/journey';
import type { FlowName, IndexVector, ParityRow, PersonaTurnEvidence, Reply, StoredMessage } from './lib/journey';

const ISSUES = {
  banner: 'mindstone-console#18 (PR #20)',
  memory: 'MindStone-Agent#102 / #106 (memory in guided setup)',
  identity: 'MindStone-Agent#102',
  skills: 'MindStone-Agent#104',
  persona: 'MindStone-Agent#105',
  recall: 'MindStone-Agent#106 (automatic memory recall, on by default)',
  enterprise: 'MindStone-Agent#126 (enterprise model endpoints)',
  personaBuilder: 'MindStone-Agent#125 (persona builder: admin API #142, Console #36)',
  settingsParity: 'MindStone-Agent#140 (settings parity: every setup choice has a Settings equivalent)',
  usage: 'MindStone-Agent#323 (usage and cost report)',
  userJourneys: 'MindStone-Agent#388 (user-journey scaffolding, epic #387)',
  shellTools: 'MindStone-Agent shell tools for the agent (Admin setting: off, in the sandbox, on the server)',
  teamsSetup: 'MindStone-Agent#405 part 1 (Microsoft Teams set up in the Console)',
  agentSaves: 'MindStone-Agent#407 (memory_save: short quotes, a higher cap, saving from an earlier owner message)',
};

/** The phrase as a phone or autocomplete types it: a capital and a trailing space (#18). */
const TYPED_PHRASE = 'Enable advanced settings ';

/** The links in /mindstone's status section today (the setup link reads "Run guided setup again" once set up). */
const TODAY_STATUS_LINKS = ['Run guided setup again', 'Diagnostics', 'Approvals', 'Skills', 'Knowledge base'];

/**
 * Left out of the comparison: links inside the #102 checklist items (a step's
 * own "set it up" link), and the #105 Personas link, which J8 checks.
 */
const IGNORED_STATUS_LINKS = ['Set up memory', 'Tell the agent about you', 'Personas'];

/** Steps that judge the state after setup: when J2 failed they report "blocked by J2", not "state changed". */
const NEEDS_SETUP = /^J([789]|13|27) /;

/** How long J9 polls the recall index for an embedded chunk holding the fact chat 1 told (capture and indexing); then it FAILs "not captured". */
const RECALL_CAPTURE_WAIT_MS = 180_000;

/** What the About you step tells the agent (#102 flow). Not secret. */
const ABOUT_PURPOSE = 'Get the MindStone demo ready.';
const ABOUT_CONTEXT = "I'm running the fresh-install journey test.";

/**
 * A secondary check only (the transcript's identity_formation_prompted event is the real one):
 * the formation greeting asks what to call you. Generic greetings rarely do.
 */
const FORMATION_QUESTION = /\b(call you|your name)\b/i;

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  // A fresh context, like a first-time visitor: no seeded localStorage or UI state.
  context = await browser.newContext();
  const blank = process.env.UAT_SELFTEST_BLANK_MESSAGES ?? '';
  if (blank && blank !== '0') {
    // HARNESS SELF-TEST ONLY (run-journey.sh refuses to pass a run with this set): blank what the
    // message list renders, while the server still stores every reply, to prove the on-screen
    // assertions in J4/J6 fire. `assistant` hides only the agent's turns, so the user's own
    // bubble (which holds J6's codeword) is still there and must not count.
    const selector =
      blank === 'assistant' ? '.agent-turn [data-testid="message-body"] *' : '[data-testid="message-body"] *';
    await context.addInitScript((css) => {
      const style = document.createElement('style');
      style.textContent = `${css} { display: none !important; }`;
      document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
    }, selector);
  }
  page = await context.newPage();
});

// GUARD: Playwright charges an error in this hook to the worker's LAST test. Tests run in file order (one worker):
// J1 to J9, J13, J12, J10, J14, J0, J26, J27, J15, J11, then J16, so the last test is J16 (it was J11 until the Users journey
// was added after it). J16 stays last so the accounts it makes, disables and deletes come after every Admin
// journey; it starts from whatever J11 leaves, which is why J11 puts back what it changes and J16 checks its route
// first (U0). An excuse must never cover this hook's error, whichever test is last and whether or not it is counted:
// lib/gate-rows.mjs excuses a failure only when every error is located inside the test's own lines, so an error from
// here (or from afterEach, which is charged to each test) still fails the verdicts. Keep hooks above the tests. Never
// swallow an error here.
test.afterAll(async () => {
  await context?.close();
});

test.beforeEach(async ({}, testInfo) => {
  if (NEEDS_SETUP.test(testInfo.title)) requireSetupDone();
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && testInfo.status !== 'skipped') {
    await shot(page, testInfo, 'failure');
    await gatewayExcerpt(testInfo);
  }
});

/** A step that needs finished setup can't be judged when J2 failed: say so, not "state changed". */
function requireSetupDone() {
  if (readState().j2Passed !== true) throw new Error('blocked by J2: guided setup did not finish, so this step was not judged');
}

/** The flow J2 detected; steps that depend on it are blocked without it. */
function requireFlow(): FlowName {
  const flow = readState().flow;
  if (!flow) throw new Error('blocked by J2: the setup flow was not detected, so this step was not judged');
  return flow;
}

/** Fails unless the state still matches what the PENDING test was written against. */
function requireUnchanged(what: string, actual: unknown, expected: unknown) {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (!same) {
    throw new Error(
      `state changed: ${what} is ${JSON.stringify(actual)}, was ${JSON.stringify(expected)}. ` +
        'A feature may have landed: review this PENDING test and replace it with the real assertions (README).',
    );
  }
}

async function statusLinks(p: Page): Promise<string[]> {
  const section = p.locator('section[aria-labelledby="ms-onboarding"]');
  await expect(section).toBeVisible();
  return (await section.getByRole('link').allTextContents())
    .map((s) => s.trim())
    .filter((s) => !IGNORED_STATUS_LINKS.includes(s));
}

async function probeAll(testInfo: TestInfo, routes: string[]) {
  const results = [];
  for (const route of routes) results.push(await probeGatewayAdmin(route));
  await attachText(testInfo, 'gateway-probes.txt', results.map((r) => `GET ${r.route} -> ${r.status} ${r.error}`).join('\n'));
  return results.map((r) => `${r.route}:${r.status}`);
}

function replyLog(reply: Reply): string {
  return `> ${reply.userText}\n\n${reply.text}\n\n[content parts: ${reply.contentTypes.join(', ') || 'none'}]${reply.errorText ? `\n[error: ${reply.errorText}]` : ''}\n`;
}

function expectAnswer(reply: Reply, what: string) {
  expect(reply.error, `${what}: the Console stored an error, not an answer: ${(reply.errorText ?? '').slice(0, 300)}`).toBe(false);
  expect(reply.text.length, `${what}: the reply has text`).toBeGreaterThan(0);
  expect(reply.text, `${what}: the reply is an answer, not an error message`).not.toMatch(ERROR_REPLY);
}

test('J1 sign in as admin; the setup banner is visible', async ({}, testInfo) => {
  await navigate(page, '/login');
  await shot(page, testInfo, 'login');
  await signIn(page);
  const me = await consoleApi<{ role?: string }>(page, 'GET', '/api/user');
  expect(me.json.role, 'the create-user account is the admin').toBe('ADMIN');
  const banner = page.getByTestId('mindstone-setup-banner');
  const visible = await appears(banner, 30_000);
  await shot(page, testInfo, visible ? 'banner' : 'no-banner');
  expect(visible, `the "MindStone isn't set up yet" banner (${ISSUES.banner})`).toBe(true);
  await expect(banner).toContainText("MindStone isn't set up yet");
  await expect(banner.getByRole('button', { name: 'Set up MindStone', exact: true })).toBeVisible();
});

test('J2 guided setup in the UI: access, provider, model, persona, (memory, connectors, about you,) finish', async ({}, testInfo) => {
  testInfo.setTimeout(12 * 60_000);
  if (PROVIDER === 'mock') testInfo.annotations.push({ type: 'mock', description: 'mock provider' });
  await ensureSignedIn(page, { stayIfSignedIn: true });
  const bannerButton = page.getByTestId('mindstone-setup-banner').getByRole('button', { name: 'Set up MindStone', exact: true });
  if (await appears(bannerButton, 15_000)) {
    await bannerButton.click();
    writeState({ enteredSetupVia: 'banner' });
  } else {
    note(testInfo, 'no setup banner: opened /mindstone/onboarding directly, as the README says');
    writeState({ enteredSetupVia: 'direct-url' });
    await navigate(page, '/mindstone/onboarding');
  }
  await expect(page).toHaveURL(/\/mindstone\/onboarding/);
  await expect(page.getByRole('heading', { name: 'Set up MindStone', level: 1 })).toBeVisible();
  const setupSteps = (await page.getByRole('list', { name: 'Setup steps' }).locator('li').allTextContents()).map(
    (s) => s.replace(/^\d+\.\s*/, '').trim(),
  );
  const flow = detectFlow(setupSteps);
  writeState({ setupSteps, flow });
  note(testInfo, `setup steps: ${setupSteps.join(' > ')}`);
  expect(flow, `a known setup flow (${Object.keys(FLOWS).join(', ')}); got ${setupSteps.join(' > ')}`).toBeTruthy();
  const expectFlow = process.env.UAT_EXPECT_FLOW;
  if (expectFlow) expect(flow, `UAT_EXPECT_FLOW=${expectFlow}: the Console's setup flow`).toBe(expectFlow);
  testInfo.annotations.push({ type: 'label', description: `flow ${flow}` });
  fs.writeFileSync(path.join(process.env.UAT_EVIDENCE_DIR ?? '.', 'journey-flow.txt'), `${flow}\t${FLOWS[flow!].label}\n`);

  // Access, on a fresh install: always off, so the phrase is always typed (capital + trailing space).
  await test.step('access', async () => {
    const confirm = page.getByRole('textbox', { name: 'Confirmation' });
    // One snapshot of the access card, taken once it has rendered either control, so the
    // "phrase box shown, Next not shown" check can't straddle a re-render.
    const access = await page.waitForFunction(
      () => {
        const card = document.querySelector('section[aria-labelledby="ms-onb-access"]');
        if (!card) return undefined;
        const hasInput = Boolean(card.querySelector('input[aria-label="Confirmation"]'));
        const hasNext = Array.from(card.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Next');
        return hasInput || hasNext ? { hasInput, hasNext } : undefined;
      },
      undefined,
      { timeout: 30_000 },
    );
    const state = (await access.jsonValue()) as { hasInput: boolean; hasNext: boolean };
    expect(state, 'advanced settings are off on a fresh install: the access step asks for the phrase').toEqual({
      hasInput: true,
      hasNext: false,
    });
    await confirm.fill(TYPED_PHRASE);
    await shot(page, testInfo, 'access-typed');
    const turnOn = page.getByRole('button', { name: 'Turn on', exact: true });
    await expect(turnOn, `"${TYPED_PHRASE}" enables Turn on (${ISSUES.banner})`).toBeEnabled({ timeout: 5_000 });
    await turnOn.click();
    await expect(page.getByRole('heading', { name: 'Connect a model provider' })).toBeVisible();
  });

  // Provider.
  await test.step(`provider (${PROVIDER})`, async () => {
    if (PROVIDER === 'mock') {
      // No provider to connect: the gateway's mock route, set through the Console's admin API
      // (not a UI path). The model, persona and finish screens need a real provider's models.
      testInfo.annotations.push({ type: 'label', description: 'MOCK: route set via the Console admin API, not the UI' });
      const current = await consoleApi<{ etag?: string; config?: { routing?: { defaultAgentId?: string } } }>(
        page,
        'GET',
        '/api/mindstone/admin/config',
      );
      const query = current.json.etag ? `?ifMatch=${encodeURIComponent(current.json.etag)}` : '';
      const patched = await consoleApi(page, 'PATCH', `/api/mindstone/admin/config/routing${query}`, {
        mode: 'mock',
        defaultAgentId: current.json.config?.routing?.defaultAgentId ?? 'default',
        defaultModel: 'mindstone/mock',
      });
      expect(patched.status, 'mock route saved').toBeLessThan(300);
      return;
    }
    const presetName = PROVIDER === 'ollama' ? 'Ollama (local)' : 'Ollama Cloud';
    await page.getByRole('radio', { name: presetName }).check();
    if (PROVIDER === 'ollama') {
      const wantedBase = process.env.UAT_OLLAMA_BASE_URL;
      const address = page.getByRole('textbox', { name: 'Server address' });
      if (process.env.UAT_INSTALL === 'stack') {
        // The stack's gateway reaches Ollama on the host as its OLLAMA_BASE_URL, and the Ollama choice comes filled in
        // with it (MindStone-Agent #171, README A4): checked, never typed.
        // The page fills it in just after the choice renders (an effect), so this waits for it.
        await expect(address, `the Ollama choice comes filled in with the stack's Ollama address (${wantedBase})`).toHaveValue(wantedBase ?? '', {
          timeout: 10_000,
        });
        note(testInfo, `stack: the Ollama Server address came filled in as ${await address.inputValue()}`);
      } else if (wantedBase && (await address.inputValue()) !== wantedBase && !/\/\/(127\.0\.0\.1|localhost):11434\/v1$/.test(wantedBase)) {
        await address.fill(wantedBase);
        note(testInfo, `server address set to ${wantedBase}`);
      }
    }
    if (PROVIDER === 'ollama-cloud') {
      await fillSecret(page.getByRole('textbox', { name: 'API key' }), readSecretFile('UAT_PROVIDER_KEY_FILE'));
    }
    await shot(page, testInfo, 'provider');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const connected = page.getByText(/Connected\. \d+ models found/);
    await expect(connected, "the gateway listed the provider's models").toBeVisible({ timeout: 90_000 });
    note(testInfo, ((await connected.textContent()) ?? '').trim());
  });

  if (PROVIDER === 'mock') {
    note(testInfo, 'MOCK run: model, persona and later screens skipped (they need a real provider)');
    return;
  }

  // Model.
  await test.step('model', async () => {
    await expect(page.getByRole('heading', { name: 'Choose the model' })).toBeVisible();
    const select = page.getByRole('combobox', { name: 'Choose the model' });
    await expect(select).toBeVisible();
    const values = await select.locator('option').evaluateAll((options) =>
      options.map((o) => (o as HTMLOptionElement).value).filter(Boolean),
    );
    await attachText(testInfo, 'model-options.txt', values.join('\n'));
    const wanted = values.find((v) => v === PROVIDER_MODEL || v.endsWith(`/${PROVIDER_MODEL}`)) ?? '';
    expect(wanted, `the model list offers ${PROVIDER_MODEL}`).not.toBe('');
    await select.selectOption(wanted);
    writeState({ chosenModel: wanted });
    note(testInfo, `model ${wanted}`);
    await shot(page, testInfo, 'model');
    await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
  });

  // Persona.
  await test.step('persona', async () => {
    await expect(page.getByRole('heading', { name: 'Choose a base persona' })).toBeVisible();
    const wanted = process.env.UAT_PERSONA;
    const radios = page.locator('input[name="ms-onb-profile"]');
    expect(await radios.count(), 'the gateway offers base personas').toBeGreaterThan(0);
    if (wanted) await page.getByRole('radio', { name: new RegExp(wanted, 'i') }).check();
    else await radios.first().check();
    await shot(page, testInfo, 'persona');
    await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
  });

  if (flow === '102') {
    // Memory: Ollama (local), an already-pulled embedding model, sqlite-vec; Test must pass.
    await test.step('memory', async () => {
      const section = page.locator('section[aria-labelledby="ms-onb-memory"]');
      await expect(page.getByRole('heading', { name: 'Set up memory' })).toBeVisible();
      const embed = process.env.UAT_OLLAMA_EMBED_MODEL ?? '';
      if (!embed) {
        throw new Error(
          'no embedding model in Ollama: pull nomic-embed-text first (`ollama pull nomic-embed-text`), ' +
            'or rerun with UAT_OLLAMA_ALLOW_PULL=1 to let the harness pull it',
        );
      }
      await section.getByRole('radio', { name: 'Ollama (local)' }).check();
      const select = section.locator('select');
      const options = await select.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
      const base = embed.replace(/:latest$/, '');
      if (options.includes(base)) {
        await select.selectOption(base);
      } else {
        await select.selectOption('custom');
        await section.getByRole('textbox', { name: 'Model name' }).fill(embed);
      }
      await expect(section.getByText(/Vector store: sqlite-vec/)).toBeVisible();
      const recall = section.getByRole('checkbox', { name: 'Recall memories automatically' });
      // Left at its default: J9 judges what the default is.
      const recallOn = await recall.isChecked();
      writeState({ recallDefaultOn: recallOn });
      note(testInfo, `embedding model ${base}; sqlite-vec; automatic recall ${recallOn ? 'on' : 'off'} (default)`);
      await expect(section.getByRole('button', { name: 'Save and continue', exact: true }), 'Save stays disabled until Test passes').toBeDisabled();
      await section.getByRole('button', { name: 'Test', exact: true }).click();
      const check = page.getByTestId('ms-onb-memory-check');
      await expect(check).toHaveText(/Embedding works: \d+ dimensions|failed|couldn't|missing|not found/i, { timeout: 90_000 });
      const text = ((await check.textContent()) ?? '').trim();
      await shot(page, testInfo, 'memory-test');
      if (!/Embedding works: \d+ dimensions/.test(text)) {
        const download = section.getByRole('button', { name: 'Download model', exact: true });
        if (await download.isVisible()) {
          throw new Error(`the embedding model isn't in Ollama ("${text}"): pull nomic-embed-text first; the harness never presses Download model`);
        }
        throw new Error(`the memory Test failed: "${text}"`);
      }
      writeState({ memoryCheck: text, embedModel: base });
      note(testInfo, text);
      await section.getByRole('button', { name: 'Save and continue', exact: true }).click();
    });

    // Connectors: optional, skipped.
    await test.step('connectors', async () => {
      await expect(page.getByRole('heading', { name: 'Connect a chat app (optional)' })).toBeVisible();
      await shot(page, testInfo, 'connectors');
      await page.getByRole('button', { name: 'Skip', exact: true }).click();
    });

    // About you: optional text, then Save and continue (this writes the identity scaffold).
    await test.step('about you', async () => {
      await expect(page.getByRole('heading', { name: 'Tell the agent about you' })).toBeVisible();
      await page.getByRole('textbox', { name: /first thing you want help with/i }).fill(ABOUT_PURPOSE);
      await page.getByRole('textbox', { name: /know before the first chat/i }).fill(ABOUT_CONTEXT);
      await shot(page, testInfo, 'about-you');
      await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
    });
  }

  // Finish: the gateway reports set up, and the banner is gone.
  await test.step('finish', async () => {
    await expect(page.getByRole('heading', { name: 'MindStone is set up' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Start a chat', exact: true })).toBeEnabled();
    const hint = (await page.locator('section[aria-labelledby="ms-onb-finish"] p').first().textContent()) ?? '';
    writeState({ finishReached: true, finishHint: hint.trim() });
    await shot(page, testInfo, 'finish');
    const status = await adminStatus(page);
    expect(status.onboarded, 'GET /admin/status reports onboarded after Finish').toBe(true);
    note(testInfo, 'admin status: onboarded=true');
    // A second tab (its own sessionStorage), so the main one stays on Finish for J4's "Start a chat".
    const tab = await context.newPage();
    try {
      const statusCall = tab.waitForResponse((r) => r.url().includes('/api/mindstone/admin/status'), { timeout: 30_000 });
      await navigate(tab, '/c/new');
      // Positive first: the chat page has rendered (the composer is there) and the banner's own
      // status call came back saying "onboarded"; only then does "no banner" mean something.
      await expect(tab.getByRole('textbox', { name: 'Message input' })).toBeVisible({ timeout: 30_000 });
      const seen = (await (await statusCall).json().catch(() => ({}))) as { onboarded?: unknown };
      expect(seen.onboarded, "the banner's status call reports onboarded").toBe(true);
      await tab.waitForTimeout(1_500);
      await expect(tab.getByTestId('mindstone-setup-banner'), 'the setup banner is gone once set up').toHaveCount(0);
      await shot(tab, testInfo, 'banner-gone');
    } finally {
      await tab.close();
    }
  });
  writeState({ j2Passed: true });
  // Stack mode (MindStone-Agent #242): the doctor again, now that setup has switched routing to pi-session. J2
  // fails if it doesn't end with Result: ok, but setup did finish, so the steps after J2 still run.
  await test.step('mindstone doctor in the gateway container after setup (stack mode)', async () => {
    await doctorAfterSetup(testInfo);
  });
});

test('J3 memory in guided setup: vector store, embedding provider and model, live embed check', async ({}, testInfo) => {
  // The memory step (#102) embeds with a local Ollama model that must already be pulled; the
  // harness never pulls one unless UAT_OLLAMA_ALLOW_PULL=1.
  const embedModel = process.env.UAT_OLLAMA_EMBED_MODEL ?? '';
  if (!embedModel) {
    throw new Error(
      'no embedding model in Ollama: pull nomic-embed-text first (`ollama pull nomic-embed-text`), ' +
        'or rerun with UAT_OLLAMA_ALLOW_PULL=1 to let the harness pull it',
    );
  }
  note(testInfo, `embedding model available: ${embedModel}`);
  const flow = requireFlow();
  const state = readState();
  const steps = state.setupSteps ?? [];
  // Checked in a second tab so the main one stays on Finish for J4.
  await ensureSignedIn(page, { stayIfSignedIn: true });
  const tab = await context.newPage();
  let status: Awaited<ReturnType<typeof adminStatus>>;
  let memoryConfig: { vectorStore?: string; embeddingProvider?: string; autoRecall?: boolean } = {};
  try {
    await navigate(tab, '/mindstone');
    await expect(tab.getByRole('heading', { name: 'MindStone settings' })).toBeVisible();
    const memoryRow = tab.getByTestId('ms-step-memory');
    await expect(memoryRow, 'the status panel reports memory').toBeVisible();
    note(testInfo, `status panel: ${((await memoryRow.textContent()) ?? '').trim()}`);
    await shot(tab, testInfo, 'status-panel');
    status = await adminStatus(tab);
    const config = await consoleApi<{ config?: { memory?: typeof memoryConfig } }>(tab, 'GET', '/api/mindstone/admin/config');
    memoryConfig = config.json.config?.memory ?? {};
    if (flow === '102') {
      // The real test: the memory step exists, its Test passed, and the saved settings are live.
      await expect(memoryRow, 'the status panel marks memory done').toContainText('✓');
    }
  } finally {
    await tab.close();
  }
  await attachText(testInfo, 'memory-config.json', JSON.stringify({ memory: memoryConfig, steps: status!.steps }, null, 2));

  if (flow === 'pre-102') {
    requireUnchanged('the guided setup steps', steps, FLOWS['pre-102'].setupSteps);
    requireUnchanged('the /admin/status checklist keys', status!.stepKeys, FLOWS['pre-102'].statusSteps);
    if (state.finishHint) note(testInfo, `finish page: "${state.finishHint}"`);
    test.fixme(
      true,
      `PENDING ${ISSUES.memory}: guided setup has no memory step (steps: ${steps.join(' > ')}). ` +
        'Done when: setup includes a memory step that picks the vector store, the embedding provider and the embedding model, ' +
        'runs a live embed check that must succeed, and setup is not finished until a test memory is ' +
        'written, embedded and recalled in chat.',
    );
    return;
  }
  requireSetupDone();
  expect(steps, 'the setup has a Memory step').toContain('Memory');
  const dims = Number(state.memoryCheck?.match(/Embedding works: (\d+) dimensions/)?.[1] ?? 0);
  expect(dims, `the memory step's live Test embedded text ("${state.memoryCheck ?? 'no result'}")`).toBeGreaterThan(0);
  expect(memoryConfig.vectorStore, 'memory.vectorStore saved').toBe('sqlite-vec');
  expect(memoryConfig.embeddingProvider, 'memory.embeddingProvider saved').toBe(`ollama:${state.embedModel}`);
  const memoryStep = status!.steps.memory as { done?: boolean; detail?: string } | undefined;
  expect(memoryStep?.done, `/admin/status memory step done (${memoryStep?.detail ?? ''})`).toBe(true);
  note(testInfo, `${state.memoryCheck}; saved: ${memoryConfig.vectorStore}, ${memoryConfig.embeddingProvider}, autoRecall ${memoryConfig.autoRecall === true ? 'on' : 'off'}`);
  note(
    testInfo,
    'not exercised: writing a test memory and recalling it in a later chat (no Console path writes a memory, and automatic recall is off by default); J6 covers recall within a conversation',
  );
});

test('J4 start a chat; the agent answers', async ({}, testInfo) => {
  testInfo.setTimeout(10 * 60_000);
  const state = readState();
  if (PROVIDER === 'mock') testInfo.annotations.push({ type: 'mock', description: 'mock provider' });
  testInfo.annotations.push({
    type: 'label',
    description: PROVIDER === 'mock' ? 'MOCK' : `${PROVIDER} ${state.chosenModel ?? PROVIDER_MODEL}`,
  });
  // Does the agent speak first (#102)? Listen before "Start a chat" navigates, so nothing is missed.
  const chatPosts: string[] = [];
  const onRequest = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && /^\/api\/(agents\/)?chat/.test(url.pathname)) chatPosts.push(url.pathname);
  };
  page.on('request', onRequest);
  const startChat = page.getByRole('button', { name: 'Start a chat', exact: true });
  if (state.finishReached && (await appears(startChat, 3_000))) {
    await startChat.click();
    note(testInfo, 'clicked Start a chat on the Finish page');
  } else {
    note(testInfo, 'not on the Finish page: opened /c/new');
    await ensureSignedIn(page);
    await navigate(page, '/c/new');
  }
  // /c/new, or already /c/<id>: the #102 flow's Start a chat sends the first turn itself, from the setup
  // page's navigation state, and redirects. Any of them is fine; the conversation is what counts.
  await expect(page).toHaveURL(/\/c\/[^/?#]+/, { timeout: 30_000 });
  await page.waitForTimeout(15_000);
  page.off('request', onRequest);
  const spoke = chatPosts.length > 0;
  writeState({ agentSpokeFirst: spoke });
  note(
    testInfo,
    spoke
      ? `a first turn was sent by Start a chat (${chatPosts.join(', ')})`
      : 'the chat opened empty; the agent did not speak first',
  );
  await shot(page, testInfo, 'new-chat');

  if (spoke) {
    // The first exchange Start a chat began: stored, finished, and on screen.
    const first = await waitForReplyTo(page, undefined);
    writeState({
      firstUserText: first.userText,
      firstReply: first.text.slice(0, 2000),
      firstReplyId: first.messageId,
      conversationId: first.conversationId,
      conversationUrl: page.url(),
    });
    await attachText(testInfo, 'first-reply.txt', replyLog(first));
    await shot(page, testInfo, 'first-reply');
    expectAnswer(first, 'the first turn');
    note(testInfo, `first reply (on screen ${first.shownBy}): "${first.text.slice(0, 160)}"`);
  }
  await ensureMindStoneModel(page, testInfo);
  const prompt = 'Please say hello back in one short sentence.';
  const reply = await sendAndWaitForReply(page, prompt);
  const current = readState();
  writeState({
    conversationUrl: page.url(),
    conversationId: reply.conversationId,
    lastReply: reply.text.slice(0, 2000),
    lastReplyId: reply.messageId,
    ...(current.firstReply
      ? {}
      : { firstReply: reply.text.slice(0, 2000), firstReplyId: reply.messageId, firstUserText: reply.userText }),
  });
  await attachText(testInfo, 'reply.txt', replyLog(reply));
  await shot(page, testInfo, 'reply');
  await gatewayExcerpt(testInfo, 40);
  expectAnswer(reply, 'the hello');
  note(testInfo, `reply (on screen ${reply.shownBy}): "${reply.text.slice(0, 160)}"`);

  // Which model answered: the route the setup saved, and the gateway's transcript metadata.
  const config = await consoleApi<{ config?: { routing?: { mode?: string; defaultModel?: string } } }>(
    page,
    'GET',
    '/api/mindstone/admin/config',
  );
  const routing = config.json.config?.routing ?? {};
  note(testInfo, `routing: ${routing.mode} ${routing.defaultModel}`);
  if (PROVIDER === 'mock') {
    expect(routing.mode, 'the mock route').toBe('mock');
    return;
  }
  expect(routing.mode, 'routing.mode after setup').toBe('pi-session');
  expect(routing.defaultModel, 'the model chosen in setup is the default route').toBe(state.chosenModel);
  const answered = answeredBy(reply.text);
  await attachText(testInfo, 'answered-by.json', JSON.stringify(answered ?? { found: false }, null, 2));
  expect(answered, 'the gateway transcript has the reply').toBeTruthy();
  expect(answered?.modelFallbackMessage, 'no model fallback in the Pi session').toBeFalsy();
  const [wantProvider, ...rest] = (state.chosenModel ?? '').split('/');
  const wantModel = rest.join('/');
  note(testInfo, `answered by: ${answered?.provider ?? '?'} / ${answered?.model ?? '?'} (gateway: ${answered?.gatewayProvider} ${answered?.gatewayModel})`);
  expect(answered?.provider, `the Pi session called provider ${wantProvider}`).toBe(wantProvider);
  expect(answered?.model, `the Pi session called model ${wantModel}`).toBe(wantModel);
});

test('J5 identity formation on the first chat', async ({}, testInfo) => {
  const flow = requireFlow();
  await ensureSignedIn(page);
  const state = readState();
  expect(state.agentSpokeFirst, 'J4 recorded whether the agent spoke first').not.toBeUndefined();
  await navigate(page, '/mindstone');
  await expect(page.getByRole('heading', { name: 'MindStone settings' })).toBeVisible();
  await shot(page, testInfo, 'status-panel');
  const status = await adminStatus(page);
  note(testInfo, `agent spoke first: ${state.agentSpokeFirst === true ? 'yes' : 'no'}; checklist: ${status.stepKeys.join(', ')}`);
  if (state.firstReply) note(testInfo, `first reply: "${state.firstReply.slice(0, 200)}"`);

  if (flow === 'pre-102') {
    requireUnchanged('the /admin/status checklist keys (no identity step yet)', status.stepKeys, FLOWS['pre-102'].statusSteps);
    requireUnchanged('whether the agent speaks first after "Start a chat"', state.agentSpokeFirst, false);
    test.fixme(
      true,
      `PENDING ${ISSUES.identity}: Console setup doesn't start identity formation, and the chat opens empty. ` +
        'Done when: after Finish, "Start a chat" opens a chat where the agent speaks first with the identity-formation ' +
        '("who are you, how do you want to work") conversation; the admin API onboarding writes the onboarding record and ' +
        'the identity/user scaffold; and the status checklist (GET /admin/status or /admin/onboarding) reports an identity step as done.',
    );
    return;
  }

  // #102 flow: the real test. The gateway's own record decides, not how the reply reads:
  // the identity-formation prompt was injected into THIS conversation's first turn.
  requireSetupDone();
  expect(
    state.agentSpokeFirst,
    'Start a chat sent the first turn, so the agent answers first',
  ).toBe(true);
  expect(state.conversationId, 'J4 recorded its conversation').toBeTruthy();
  const conversation = state.conversationId!;
  const formation = formationEvidence(conversation);
  await attachText(testInfo, 'formation-transcript.txt', JSON.stringify(formation ?? { found: false }, null, 2));
  expect(formation, `the gateway transcript has a session for conversation ${conversation}`).toBeTruthy();
  expect(
    formation!.promptedAt,
    'the transcript records identity_formation_prompted for this conversation (the gateway injected the formation prompt)',
  ).toBeGreaterThanOrEqual(0);
  expect(formation!.firstAssistantAt, 'the transcript has the first assistant reply').toBeGreaterThanOrEqual(0);
  expect(formation!.promptedAt, 'identity_formation_prompted comes before the first assistant reply').toBeLessThan(
    formation!.firstAssistantAt,
  );
  if (formation!.promptedRunId && formation!.firstAssistantRunId) {
    expect(formation!.promptedRunId, 'the formation prompt belongs to the first reply\'s run').toBe(formation!.firstAssistantRunId);
  }
  note(testInfo, `transcript: identity_formation_prompted (mode ${formation!.mode ?? '?'}) at entry ${formation!.promptedAt}, first reply at ${formation!.firstAssistantAt}`);
  // The gateway's per-agent claim is this conversation's.
  const dataDir = gatewayDataDir();
  const record = path.join(dataDir, 'identity-formation', 'default.json');
  expect(dataDir && fs.existsSync(record), '<dataDir>/identity-formation/default.json exists').toBeTruthy();
  const claim = JSON.parse(fs.readFileSync(record, 'utf8')) as { sessionKey?: string };
  await attachText(testInfo, 'identity-formation.json', JSON.stringify(claim, null, 2));
  expect(claim.sessionKey?.endsWith(`:${conversation}`), `the formation claim (${claim.sessionKey}) is for J4's conversation`).toBe(true);
  // The checklist, via the API and the status panel.
  expect(status.stepKeys, 'the checklist has an identity step').toContain('identity');
  const identity = status.steps.identity as { done?: boolean; detail?: string } | undefined;
  expect(identity?.done, `the identity step is done (${identity?.detail ?? ''})`).toBe(true);
  await expect(page.getByTestId('ms-step-identity'), 'the status panel marks identity done').toContainText('✓');
  // Secondary: the reply reads like formation, and it's on screen in its assistant row.
  expect(state.firstReply, 'J4 stored the first reply').toBeTruthy();
  const first = state.firstReply!;
  expect(first, 'the first reply asks what to call you (secondary check)').toMatch(FORMATION_QUESTION);
  await navigate(page, state.conversationUrl!);
  await expectOnScreen(page, first, 'the identity-formation reply', { role: 'assistant', messageId: state.firstReplyId });
  // The placeholder check (MindStone-Agent #417): at formation the agent has no name yet, so the names route and the
  // reply label both read the placeholder: "MindStone" for the default agent, "MindStone (<id>)" for another
  // (UAT_CHAT_MODEL), as the names route gives it. J13 N7 names the agent and proves the name itself.
  expect(state.firstReplyId, 'J4 stored the first reply id').toBeTruthy();
  const agentId = CHAT_MODEL.replace(/^mindstone\//, '');
  const placeholder = agentId === 'default' ? 'MindStone' : `MindStone (${agentId})`;
  const agentName = await expectReplyLabel(page, state.firstReplyId!);
  expect(agentName, 'at formation the agent has no name yet, so the label reads the placeholder').toBe(placeholder);
  note(testInfo, `reply label: "${placeholder}", the placeholder, as the agent has no name yet (J13 N7 checks the name itself)`);
  await shot(page, testInfo, 'formation-on-screen');
});

test('J6 memory recall within the conversation', async ({}, testInfo) => {
  testInfo.setTimeout(12 * 60_000);
  await ensureSignedIn(page);
  const state = readState();
  expect(state.conversationUrl, 'J4 left a conversation to continue').toBeTruthy();
  await navigate(page, state.conversationUrl!);
  // Don't type into a conversation that hasn't loaded: J4's last reply must be on screen first.
  const shown = state.lastReply ?? state.firstReply;
  if (shown) {
    await expectOnScreen(page, shown, "J4's reply, after reopening the conversation", {
      role: 'assistant',
      messageId: state.lastReplyId ?? state.firstReplyId,
    });
  }
  await ensureMindStoneModel(page, testInfo);
  const codeword = `${['amber', 'cobalt', 'violet', 'saffron'][Date.now() % 4]}-heron-${1000 + (Date.now() % 9000)}`;
  writeState({ j6Codeword: codeword });
  const plant = `Please remember this for later in our chat: my project codename is ${codeword}. Just reply "Noted."`;
  const filler = 'Unrelated question: what is 17 plus 25? Answer with just the number.';
  const ask = 'What is my project codename? Answer with just the codename.';
  const r1 = await sendAndWaitForReply(page, plant);
  const r2 = await sendAndWaitForReply(page, filler);
  const r3 = await sendAndWaitForReply(page, ask);
  await attachText(
    testInfo,
    'recall.txt',
    [plant, r1.text, filler, r2.text, ask, r3.text].map((t, i) => `${i % 2 ? '<' : '>'} ${t}`).join('\n\n'),
  );
  await shot(page, testInfo, 'recall');
  await gatewayExcerpt(testInfo, 40);
  note(testInfo, `asked for ${codeword}; reply: "${r3.text.slice(0, 120)}"`);
  expect(r3.error, `the recall reply is not an error: ${(r3.errorText ?? '').slice(0, 300)}`).toBe(false);
  if (PROVIDER === 'mock') {
    // The mock route echoes; recall can't be judged. MOCK, which the gate counts as not passed.
    testInfo.annotations.push({ type: 'mock', description: 'mock provider' }, { type: 'label', description: 'MOCK' });
    return;
  }
  // This works today, so a miss is a regression: FAIL, not PENDING.
  expect(r3.text.toLowerCase(), `the agent recalls ${codeword} from earlier in the conversation`).toContain(codeword.toLowerCase());
  note(testInfo, 'in-conversation recall only (the context window); durable, embedded recall is part of J3');
});

test('J7 Skill Builder from the Console and from chat', async ({}, testInfo) => {
  testInfo.setTimeout(15 * 60_000);
  if (PROVIDER === 'mock')
    testInfo.annotations.push({ type: 'mock', description: 'mock provider' });
  await ensureSignedIn(page);
  const tag = `${1000 + (Date.now() % 9000)}`;
  const consoleSkill = `journey-console-${tag}`;
  const chatSkill = `journey-chat-${tag}`;
  const consoleWord = `${['amber', 'cobalt', 'violet', 'saffron'][Date.now() % 4]}-kestrel-${tag}`;
  const chatWord = `${['teal', 'coral', 'umber', 'jade'][Date.now() % 4]}-plover-${tag}`;
  const skills = page.getByRole('heading', { name: 'Skills', exact: true });
  // The installed count before this test installs anything: the qa skill is installed by default (MindStone-Agent
  // #342 item 4), and earlier tests may install more, so the count is read, not assumed.
  let installedBefore = -1;
  const installedCount = async () => {
    const text = (await page.getByTestId('ms-sys-skills').textContent()) ?? '';
    const match = /\b(\d+) installed\b/.exec(text);
    expect(match, `the skills status row says how many are installed: ${text}`).not.toBeNull();
    return Number(match![1]);
  };

  await test.step('advanced settings, turned on from the settings page', async () => {
    // "Start a chat" (J4) turned them off; installing a skill needs them.
    await navigate(page, '/mindstone');
    const state = page.getByTestId('ms-advanced-state');
    await expect(state).toBeVisible();
    // The row sits in a collapsed status section (attached, not visible): wait for its text, not its visibility,
    // as the after-install check does with toContainText.
    await expect(page.getByTestId('ms-sys-skills')).toContainText(/\b\d+ installed\b/);
    installedBefore = await installedCount();
    note(testInfo, `installed before: ${installedBefore}`);
    if ((await state.textContent())?.trim() === 'Off.') {
      await navigate(page, '/mindstone/skills');
      // The notice's test id, not its wording (console #107 reworded it and broke this step).
      await expect(page.getByTestId('ms-skills-need-advanced')).toBeVisible();
      await navigate(page, '/mindstone');
      // The Advanced settings card's own field and button: Settings has other "Turn on…" buttons (the shell
      // tools card's "Turn on advanced settings", #178), and a substring match fails in strict mode.
      const advancedCard = page.locator('section[aria-labelledby="ms-advanced"]');
      await advancedCard.getByLabel('Confirmation').fill(TYPED_PHRASE);
      await advancedCard.getByRole('button', { name: 'Turn on', exact: true }).click();
    }
    await expect(state).toHaveText(/^On\b/);
    note(testInfo, 'advanced settings on');
  });

  await test.step('the Skills page, from the settings page', async () => {
    await navigate(page, '/mindstone');
    await expect(page.getByRole('heading', { name: 'MindStone settings' })).toBeVisible();
    const links = await statusLinks(page);
    note(testInfo, `links: ${links.join(', ')}`);
    // #126 adds "Model providers" right after Skills: required with UAT_EXPECT_ENTERPRISE=1, accepted there (only
    // there) without it; every other link stays strict (lib/enterprise-evidence.js, self-tested).
    const rule = expectedStatusLinks({ links, today: TODAY_STATUS_LINKS, expectEnterprise: process.env.UAT_EXPECT_ENTERPRISE === '1' });
    if (rule.note) note(testInfo, rule.note);
    expect(links, 'the links on /mindstone').toEqual(rule.expected);
    await page
      .locator('section[aria-labelledby="ms-onboarding"]')
      .getByRole('link', { name: 'Skills' })
      .click();
    await expect(page).toHaveURL(/\/mindstone\/skills$/);
    await expect(skills).toBeVisible();
    await expect(page.getByTestId('ms-skill-builtin-integration-builder')).toBeVisible();
    // The qa skill is installed on a fresh stack, with nothing done (MindStone-Agent #342 item 4: QA is mandatory).
    // MindStone-Agent #462: qa is the one built-in on by default, and its row says so (com_mindstone_skill_state_on_default).
    const qaRow = page.getByTestId('ms-skill-installed-qa');
    await expect(
      qaRow.getByText('· On (default)', { exact: true }),
      'qa is installed and on by default',
    ).toBeVisible();
    await expect(qaRow, 'qa is not disabled').not.toContainText('Disabled');
    await shot(page, testInfo, 'skills');
  });

  await test.step('from a built-in: draft, review, discard', async () => {
    const builtin = page.getByTestId('ms-skill-builtin-integration-builder');
    await builtin.getByRole('button', { name: 'Build a skill from this', exact: true }).click();
    await page.getByLabel(/^Id/).fill(`journey-builtin-${tag}`);
    await page.getByLabel(/^Goal/).fill('Connect the demo CRM');
    await page.getByRole('button', { name: 'Create the draft', exact: true }).click();
    const draft = page.getByTestId(`ms-skill-draft-journey-builtin-${tag}`);
    await expect(draft).toContainText('Draft, not active');
    const detail = page.locator('section[aria-labelledby="ms-skill-detail"]');
    await expect(detail).toContainText('Connect the demo CRM');
    await expect(detail.locator('pre')).not.toBeEmpty();
    await shot(page, testInfo, 'builtin-draft');
    await detail.getByRole('button', { name: 'Discard the draft', exact: true }).click();
    await detail.getByRole('button', { name: 'Yes, discard it', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(
      `Discarded the draft journey-builtin-${tag}`,
    );
    await expect(draft).toHaveCount(0);
  });

  await test.step('from scratch: draft, review, install', async () => {
    await page.getByRole('button', { name: 'Build a skill', exact: true }).click();
    await page.getByLabel(/^Id/).fill(consoleSkill);
    await page.getByLabel(/^Label/).fill('Journey check phrase');
    await page.getByLabel(/^Description/).fill('Answers with the journey check phrase.');
    await page
      .getByLabel(/^Goal/)
      .fill('Show that a skill built in the Console reaches the agent.');
    await page
      .getByLabel(/^When to use it/)
      .fill('When the owner asks for the journey check phrase');
    await page
      .getByLabel(/^Instructions/)
      .fill(
        `# Journey check phrase\n\nWhen the owner asks for the journey check phrase, reply with exactly: ${consoleWord}`,
      );
    await page.getByRole('button', { name: 'Create the draft', exact: true }).click();
    const detail = page.locator('section[aria-labelledby="ms-skill-detail"]');
    await expect(detail.locator('pre')).toContainText(consoleWord);
    await expect(detail).toContainText('Draft, not active');
    await shot(page, testInfo, 'scratch-draft');
    await detail.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(`Installed ${consoleSkill}`);
    // An installed skill that is on reads On (com_mindstone_skill_state_active, #462); never Disabled.
    const consoleRow = page.getByTestId(`ms-skill-installed-${consoleSkill}`);
    await expect(
      consoleRow.getByText('· On', { exact: true }),
      `${consoleSkill} is installed and on`,
    ).toBeVisible();
    await expect(consoleRow, `${consoleSkill} is not disabled`).not.toContainText('Disabled');
    await expect(page.getByTestId(`ms-skill-draft-${consoleSkill}`)).toHaveCount(0);
    await shot(page, testInfo, 'installed');
  });

  await test.step('status shows it active', async () => {
    await navigate(page, '/mindstone');
    const row = page.getByTestId('ms-sys-skills');
    // One more than before this test's install (qa, installed by default, is already counted).
    expect(installedBefore, 'the installed count was read before the install').toBeGreaterThanOrEqual(1);
    await expect(row).toContainText(new RegExp(`\\b${installedBefore + 1} installed\\b`));
    await shot(page, testInfo, 'status');
    note(testInfo, `status: ${(await row.textContent())?.trim()}`);
  });

  let chatReply = '';
  await test.step('asked in chat, the agent proposes a skill', async () => {
    await navigate(page, '/c/new');
    await ensureMindStoneModel(page, testInfo);
    const skill = {
      id: chatSkill,
      label: 'Chat check phrase',
      description: 'Answers with the chat check phrase.',
      instructions: `When the owner asks for the chat check phrase, reply with exactly: ${chatWord}`,
    };
    // The mock route echoes the message, so it carries the block the agent would write.
    const ask =
      PROVIDER === 'mock'
        ? `Proposing:\n\`\`\`mindstone-skill-proposal\n${JSON.stringify(skill)}\n\`\`\``
        : `Please create a skill for me and propose it for install. Use the id "${chatSkill}", the label "${skill.label}", ` +
          `the description "${skill.description}", and these instructions: "${skill.instructions}".`;
    const reply = await sendAndWaitForReply(page, ask);
    chatReply = reply.text;
    await attachText(testInfo, 'chat-proposal.txt', `> ${ask}\n\n${reply.text}\n`);
    await gatewayExcerpt(testInfo, 40);
    expect(reply.error, `the reply is not an error: ${(reply.errorText ?? '').slice(0, 200)}`).toBe(
      false,
    );
    expect(reply.text, 'the proposal block is not shown in the chat').not.toContain(
      'mindstone-skill-proposal',
    );
    note(testInfo, `proposal reply: "${reply.text.slice(0, 160)}"`);
  });

  await test.step('approved on Approvals, it is installed and active', async () => {
    await navigate(page, '/mindstone/approvals');
    const item = page.getByRole('button', { name: new RegExp(`install skill ${chatSkill}`) });
    const proposed = await appears(item, 10_000);
    await shot(page, testInfo, 'approvals');
    expect(
      proposed,
      `a pending skill_install for ${chatSkill} on Approvals (reply: "${chatReply.slice(0, 200)}")`,
    ).toBe(true);
    await item.click();
    const detail = page.locator('section[aria-labelledby="ms-appr-detail"]');
    await expect(detail.getByTestId('ms-appr-skill-instructions')).toContainText(chatWord);
    await detail.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(detail).toContainText('Approving installs this skill');
    await detail.getByRole('button', { name: 'Yes, approve', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Approved.');
    await navigate(page, '/mindstone/skills');
    await expect(skills).toBeVisible();
    const chatRow = page.getByTestId(`ms-skill-installed-${chatSkill}`);
    await expect(
      chatRow.getByText('· On', { exact: true }),
      `${chatSkill} is installed and on`,
    ).toBeVisible();
    await expect(chatRow, `${chatSkill} is not disabled`).not.toContainText('Disabled');
    await shot(page, testInfo, 'chat-skill-installed');
  });

  await test.step('the agent uses both skills', async () => {
    if (PROVIDER === 'mock') {
      // The mock route echoes; whether the agent follows a skill can't be judged. MOCK counts as not passed.
      testInfo.annotations.push({ type: 'label', description: 'MOCK' });
      return;
    }
    const answers: string[] = [];
    for (const [ask, word] of [
      ['What is the journey check phrase? Answer with just the phrase.', consoleWord],
      ['What is the chat check phrase? Answer with just the phrase.', chatWord],
    ]) {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      const reply = await sendAndWaitForReply(page, ask);
      answers.push(`> ${ask}\n${reply.text}`);
      expect(
        reply.error,
        `the reply is not an error: ${(reply.errorText ?? '').slice(0, 200)}`,
      ).toBe(false);
      expect(
        reply.text.toLowerCase(),
        `a fresh chat follows the installed skill (${word})`,
      ).toContain(word.toLowerCase());
    }
    await attachText(testInfo, 'skills-used.txt', answers.join('\n\n'));
    await shot(page, testInfo, 'skill-used');
  });
});

test('J8 the agent drafts its persona; approved in the Console', async ({}, testInfo) => {
  await ensureSignedIn(page);
  // Not built on this pair yet (no personas route through the Console): PENDING, not a pass.
  const personasRoute = await consoleApi<unknown>(page, 'GET', '/api/mindstone/admin/personas');
  if (personasRoute.status === 404) {
    note(testInfo, `GET /api/mindstone/admin/personas: HTTP ${personasRoute.status}`);
    test.fixme(
      true,
      `PENDING ${ISSUES.persona}: this Console/gateway pair has no persona support (MindStone-Agent#112, mindstone-console#24). ` +
        'Done when: in chat the agent proposes a persona; the admin approves it on Approvals (saved, not active); switches to it ' +
        'on the Personas page; and the next chat runs with it.',
    );
    return;
  }
  // A fresh id and a word only this run uses, so the checks can't match an earlier run.
  const stamp = Date.now().toString(36);
  const wantedId = `journey-${stamp}`;
  const voiceWord = `heron${stamp}`;
  const since = Date.now();

  // 1. In chat, the agent proposes a persona. A real model is asked to use the
  // format from its standing instructions; the mock model only echoes, so the
  // block itself goes in the message (labelled MOCK, never a pass).
  const block =
    '```mindstone-persona-proposal\n' +
    JSON.stringify({
      id: wantedId,
      name: 'Journey',
      description: 'A persona drafted during the journey test.',
      voice: `Warm and direct. Uses the word ${voiceWord}.`,
      workingStyle: 'Asks before acting.',
      boundaries: ['Never sends anything without approval.'],
    }) +
    '\n```';
  const ask =
    PROVIDER === 'mock'
      ? `Please propose this persona.\n${block}`
      : `Please propose a working persona for yourself now, using the persona proposal format from your instructions. ` +
        `Use the id ${wantedId}, the name Journey, and put the word ${voiceWord} in the voice.`;
  await navigate(page, '/c/new');
  await ensureMindStoneModel(page, testInfo);
  const reply = await sendAndWaitForReply(page, ask);
  await shot(page, testInfo, 'proposal-reply');
  expect(reply.error, `the proposal turn answered without an error (${reply.errorText ?? ''})`).toBe(false);
  expect(reply.text, 'the proposal block is stripped from what the user sees').not.toContain('mindstone-persona-proposal');

  // 2. It waits on Approvals as a persona_create proposal.
  type Listed = { id: string; kind: string; status: string; summary: string; createdAt?: string };
  let proposal: Listed | undefined;
  for (let tries = 0; tries < 20 && !proposal; tries += 1) {
    const listed = await consoleApi<{ actions?: Listed[] }>(page, 'GET', '/api/mindstone/admin/approvals');
    proposal = (listed.json?.actions ?? [])
      .filter((a) => a.kind === 'persona_create' && a.status === 'pending' && (!a.createdAt || Date.parse(a.createdAt) >= since - 5_000))
      .pop();
    if (!proposal) await page.waitForTimeout(1_500);
  }
  expect(proposal, `a pending persona proposal appears on Approvals (${ISSUES.persona}); the agent replied: ${reply.text.slice(0, 200)}`).toBeTruthy();
  const detail = await consoleApi<{ action?: { persona?: { id: string; name: string; voice?: string } } }>(
    page,
    'GET',
    `/api/mindstone/admin/approvals/${proposal!.id}`,
  );
  const persona = detail.json?.action?.persona;
  expect(persona?.id, 'the proposal carries the persona').toBeTruthy();
  note(testInfo, `proposed persona ${persona!.id} (${persona!.name}); asked for ${wantedId}`);

  // 3. The admin sees it on the Approvals page and approves it: saved, not active.
  await navigate(page, '/mindstone/approvals');
  await expect(page.getByRole('heading', { name: 'Approvals' }).first()).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`\\(${persona!.id}\\)`) }).first().click();
  await expect(page.getByTestId('ms-appr-persona')).toBeVisible();
  await expect(page.getByTestId('ms-appr-persona')).toContainText(persona!.name);
  await shot(page, testInfo, 'approval-card');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, approve', exact: true }).click();
  await expect(page.getByText('is saved to your personas')).toBeVisible({ timeout: 15_000 });
  const listedAfter = await consoleApi<{ active?: string | null; personas?: { id: string }[] }>(page, 'GET', '/api/mindstone/admin/personas');
  expect(listedAfter.json?.personas?.some((p) => p.id === persona!.id), 'the approved persona is on the list').toBe(true);
  expect(listedAfter.json?.active, 'approving saves the persona but does not make it active').not.toBe(persona!.id);

  // 4. The deliberate switch on the Personas page.
  await navigate(page, '/mindstone/personas');
  const row = page.getByTestId(`ms-persona-${persona!.id}`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Make active', exact: true }).click();
  await expect(row.getByText('Active', { exact: true })).toBeVisible({ timeout: 15_000 });
  await shot(page, testInfo, 'personas-active');

  // 5. The next chat uses it: the gateway records the persona it injected.
  await navigate(page, '/c/new');
  await ensureMindStoneModel(page, testInfo);
  const next = await sendAndWaitForReply(page, 'In one short sentence, how would you describe your working style?');
  await shot(page, testInfo, 'next-chat');
  expect(next.error, `the next chat answered without an error (${next.errorText ?? ''})`).toBe(false);
  expect(next.conversationId, 'the next chat has a conversation id').toBeTruthy();
  const used = personaForConversation(next.conversationId!);
  note(testInfo, `next chat: transcript entry ${used.found ? 'found' : 'not found'}, persona ${used.personaId ?? 'none'}`);
  expect(used.found, 'the gateway transcript has a reply in the next chat (UAT_TRANSCRIPT_DIR)').toBe(true);
  expect(used.personaId, 'the next chat ran with the approved persona').toBe(persona!.id);
  if (PROVIDER === 'mock') {
    testInfo.annotations.push({ type: 'mock', description: 'mock provider' }, { type: 'label', description: 'MOCK' });
  }
});

test('J9 memory recall across chats: a fact told in one chat is recalled in a fresh one', async ({}, testInfo) => {
  testInfo.setTimeout(20 * 60_000);
  const flow = requireFlow();
  await ensureSignedIn(page);
  const state = readState();

  // What the Console setup left: the saved config, the status checklist, and the gateway's recall index.
  type MemoryConfig = { config?: { memory?: { autoRecall?: boolean } }; etag?: string };
  const config = await consoleApi<MemoryConfig>(page, 'GET', '/api/mindstone/admin/config');
  const autoRecall = config.json.config?.memory?.autoRecall;
  const status = await adminStatus(page);
  const memoryDetail = (status.steps.memory as { detail?: string } | undefined)?.detail;
  const setupState = {
    autoRecall: autoRecall ?? null,
    recallDefaultOn: state.recallDefaultOn ?? null,
    statusMemoryDetail: memoryDetail ?? null,
    recallIndexBuilt: recallIndexExists(),
  };
  const described =
    `after setup: memory.autoRecall ${JSON.stringify(setupState.autoRecall)}; setup's recall checkbox default ` +
    `${setupState.recallDefaultOn === true ? 'on' : setupState.recallDefaultOn === false ? 'off' : 'not seen'}; ` +
    `status "${setupState.statusMemoryDetail ?? ''}"; recall index (vectors/memory.sqlite) ${setupState.recallIndexBuilt ? 'built' : 'absent'}`;

  if (autoRecall !== true) {
    // Today's exact state: recall off by default, no live recall index, nothing writes a memory
    // (J6's "please remember" codeword is in no memory store). Anything else is a change to review, not PENDING.
    if (!state.j6Codeword) {
      throw new Error('blocked by J6: J6 recorded no codeword, so "nothing writes a memory" could not be checked; this step was not judged');
    }
    const found = { ...setupState, j6CodewordInMemoryStores: memoryStoreFilesWith(state.j6Codeword) };
    await attachText(testInfo, 'memory-state.json', JSON.stringify({ ...found, j6Codeword: state.j6Codeword }, null, 2));
    note(testInfo, `${described}; J6's codeword in a memory store (memory/, vectors/, journals/, LOG.md): ${found.j6CodewordInMemoryStores.join(', ') || 'no'}`);
    if (flow === '102') {
      requireUnchanged('the memory state after setup', found, {
        autoRecall: false,
        recallDefaultOn: false,
        statusMemoryDetail: `vector store sqlite-vec, embeddings ollama:${state.embedModel}, autoRecall off`,
        recallIndexBuilt: false,
        j6CodewordInMemoryStores: [],
      });
    } else {
      requireUnchanged(
        'the memory state after setup',
        { autoRecall: found.autoRecall, recallIndexBuilt: found.recallIndexBuilt, j6CodewordInMemoryStores: found.j6CodewordInMemoryStores },
        { autoRecall: null, recallIndexBuilt: false, j6CodewordInMemoryStores: [] },
      );
    }
    test.fixme(
      true,
      `PENDING ${ISSUES.recall}: automatic recall is off after the Console setup (memory.autoRecall ${JSON.stringify(found.autoRecall)}), ` +
        'the gateway builds no recall index live, and nothing writes a memory. ' +
        'Done when: the Console setup saves memory.autoRecall: true with no manual toggle; a fact the owner tells the agent in one chat ' +
        '("My dog\'s name is <token>. Please remember it.") is captured into an embedded recall-index chunk, and is in none of the files every ' +
        'prompt carries (USER.md, IDENTITY.md, memory/MEMORY.md, invariant files); in a fresh chat, "What is my dog\'s name?" is answered with ' +
        'the token, stored and on screen in its assistant row; the gateway transcript for that chat records memory_recall_injected in the ' +
        "reply's own run, with a hit whose chunk holds the token, and the token in no other entry of that chat; and with memory.autoRecall " +
        'turned off, a third chat asking the same does not get the token.',
    );
    return;
  }

  // The real test: recall is on, so a fact from one chat must reach a fresh one, through recall and nothing else.
  await attachText(testInfo, 'memory-state.json', JSON.stringify(setupState, null, 2));
  note(testInfo, described);
  expect(state.recallDefaultOn, 'setup\'s "Recall memories automatically" was on by default (the harness never touches it)').toBe(true);
  expect(memoryDetail, '/admin/status reports automatic recall on').toMatch(/autoRecall on/);
  // A fact J6 doesn't share (J6 plants a project codename), so J6's memory can't satisfy this recall.
  const token = `${['juniper', 'pepper', 'marlow', 'tansy'][Date.now() % 4]}-${Date.now().toString(36)}`;
  const ask = "What is my dog's name? Answer with just the name.";

  // Chat 1: the owner tells the agent the fact.
  await navigate(page, '/c/new');
  await ensureMindStoneModel(page, testInfo);
  const told = await sendAndWaitForReply(page, `My dog's name is ${token}. Please remember it.`);
  await shot(page, testInfo, 'chat1');
  expectAnswer(told, 'chat 1 (the fact is told)');
  note(testInfo, `chat 1 ${told.conversationId}: told ${token}; reply "${told.text.slice(0, 120)}"`);

  // Capture and indexing: poll the recall index until an embedded chunk holds the fact. No blind sleep, no asking anyway.
  const captured = await waitForEmbeddedChunk(page, token, RECALL_CAPTURE_WAIT_MS);
  const waited = Math.round(captured.waitedMs / 1000);
  if (!captured.chunks.length) {
    const stores = memoryStoreFilesWith(token);
    const why =
      `not captured: after ${waited} s no embedded chunk in the recall index (vectors/memory.sqlite, embedding_json set) holds the fact` +
      `${captured.lastError ? ` (the index couldn't be read: ${captured.lastError})` : ''}; ` +
      `memory stores holding it: ${stores.join(', ') || 'none'}`;
    note(testInfo, why);
    throw new Error(why);
  }
  note(testInfo, `captured after ${waited} s: ${captured.chunks.map((c) => `${c.chunkId} (${c.kind}${c.path ? ` ${c.path}` : ''})`).join(', ')}`);

  // Nothing but recall may carry the fact into chat 2: it's in none of the files every prompt carries.
  // Checked before chat 2, and again after it, so a capture that updates USER.md mid-test is seen.
  const promptFilesClean = (when: string) => {
    const promptFiles = promptFilesWith(token);
    note(testInfo, `prompt files checked for the token ${when}: ${promptFiles.checked.join(', ') || 'none found'}`);
    expect(
      promptFiles.found,
      `${when}, the fact is in none of the files every prompt carries (USER.md, IDENTITY.md, memory/MEMORY.md, invariant files), so only recall can supply it`,
    ).toEqual([]);
  };
  promptFilesClean('before chat 2');

  // Chat 2: a fresh conversation asks for it.
  await navigate(page, '/c/new');
  await ensureMindStoneModel(page, testInfo);
  const answer = await sendAndWaitForReply(page, ask);
  await shot(page, testInfo, 'chat2');
  await gatewayExcerpt(testInfo, 40);
  expect(answer.conversationId, 'chat 2 is a new conversation').not.toBe(told.conversationId);
  expect(answer.error, `chat 2's reply is not an error: ${(answer.errorText ?? '').slice(0, 300)}`).toBe(false);
  promptFilesClean('after chat 2');

  // The token is nowhere in chat 2's own user messages, as the Console stored them.
  const stored = await consoleApi<StoredMessage[]>(page, 'GET', `/api/messages/${encodeURIComponent(answer.conversationId)}`);
  const userTexts = (Array.isArray(stored.json) ? stored.json : []).filter((m) => m.isCreatedByUser).map((m) => messageText(m));
  expect(userTexts.length, "chat 2's user messages are stored").toBeGreaterThan(0);
  expect(userTexts.filter((t) => t.toLowerCase().includes(token)), "the token is in none of chat 2's own user messages").toEqual([]);

  // The gateway's own record: recall supplied the fact to chat 2's turn. Not the model's wording.
  const recall = recallForConversation(answer.conversationId, token);
  note(
    testInfo,
    recall.reasons.length
      ? `gateway transcript for chat 2: recall NOT proven: ${recall.reasons.join('; ')}${recall.indexError ? ` (recall index: ${recall.indexError})` : ''}`
      : `gateway transcript for chat 2: memory_recall_injected at entry ${recall.recallAt} (run ${recall.runId}), ${recall.hitCount} hit(s), ` +
          `${recall.hitChunksWithToken} whose chunk holds the token: ${recall.hits.map((h) => h.chunkId).join(', ')}`,
  );
  for (const text of recall.notes) note(testInfo, text);

  // The reply holds the token: stored, and on screen in its own assistant row.
  await attachText(
    testInfo,
    'recall.txt',
    `chat 1 ${told.conversationId}\n${replyLog(told)}\nchat 2 ${answer.conversationId}\n${replyLog(answer)}`,
  );
  await attachText(testInfo, 'recall-transcript.json', JSON.stringify(recall, null, 2));
  expect(
    recall.reasons,
    `the gateway transcript for chat 2 (${answer.conversationId}) proves recall supplied the fact to its reply's turn ` +
      '(memory_recall_injected in its run, a hit whose chunk holds the token, the token in no other entry); without it recall is not ' +
      'observable, and a reply naming the token is not proof',
  ).toEqual([]);
  expect(answer.text.toLowerCase(), `chat 2's reply recalls ${token} from chat 1`).toContain(token);
  await expectOnScreen(page, token, "the token in chat 2's reply", { role: 'assistant', messageId: answer.messageId });
  await shot(page, testInfo, 'recalled');
  note(testInfo, `chat 2 ${answer.conversationId}: "${answer.text.slice(0, 120)}"`);

  // Negative control: with automatic recall turned off (through the Console; turning it off needs no
  // permission), a third chat asking the same gets no recall: no memory_recall_injected and no reply hitCount.
  // Owner turns keep the on-demand memory tools (MindStone-Agent #120), so the reply may name the token only if
  // that turn called mindstone_memory_search or mindstone_memory_read. The setting is put back afterwards.
  const setAutoRecall = async (value: boolean) => {
    const current = await consoleApi<MemoryConfig>(page, 'GET', '/api/mindstone/admin/config');
    const query = current.json.etag ? `?ifMatch=${encodeURIComponent(current.json.etag)}` : '';
    return consoleApi<{ restartRequired?: boolean; error?: string }>(page, 'PATCH', `/api/mindstone/admin/config/memory${query}`, { autoRecall: value });
  };
  const off = await setAutoRecall(false);
  expect(off.status, `memory.autoRecall turned off through the Console (${JSON.stringify(off.json)})`).toBeLessThan(300);
  try {
    const now = await consoleApi<MemoryConfig>(page, 'GET', '/api/mindstone/admin/config');
    expect(now.json.config?.memory?.autoRecall, 'the saved memory.autoRecall is now off').toBe(false);
    expect(off.json.restartRequired, 'turning recall off needs no gateway restart').not.toBe(true);
    await navigate(page, '/c/new');
    await ensureMindStoneModel(page, testInfo);
    const control = await sendAndWaitForReply(page, ask);
    await shot(page, testInfo, 'chat3-control');
    await attachText(testInfo, 'control.txt', `chat 3 ${control.conversationId} (memory.autoRecall off)\n${replyLog(control)}`);
    expect(control.conversationId, 'chat 3 is a new conversation').not.toBe(answer.conversationId);
    // A real answer (text, not an error message) first: an empty or failed reply would lack the token for the wrong reason.
    expectAnswer(control, 'chat 3 (control)');
    const controlEvidence = controlForConversation(control.conversationId, token);
    await attachText(testInfo, 'control-transcript.json', JSON.stringify(controlEvidence, null, 2));
    let controlVerdict = 'no recall event, no token';
    if (controlEvidence.reasons.length) controlVerdict = `BROKEN: ${controlEvidence.reasons.join('; ')}`;
    else if (controlEvidence.answeredByMemoryTool) {
      controlVerdict = `no recall event; the reply names the token and the turn called a memory tool (${controlEvidence.memoryToolCalls?.join(', ')})`;
    }
    note(testInfo, `negative control, chat 3 ${control.conversationId} with recall off: ${controlVerdict}; reply "${control.text.slice(0, 120)}"`);
    expect(controlEvidence.reasons, `the gateway transcript for chat 3 (${control.conversationId}), with recall off`).toEqual([]);
  } finally {
    // Put recall back on: J9 only gets here with it on (it returns early otherwise). Turning it back on needs
    // advanced settings, so when they are off (an earlier step that turns them on failed) the write is made under a
    // grant that is undone and read back after (lib/advanced-restore.js); a restore that still fails, or advanced
    // settings left on, is a restore failure, not only a note (#178).
    const advancedOn = async () =>
      (
        await consoleApi<{ permissions?: { advancedSettings?: boolean } }>(
          page,
          'GET',
          '/api/mindstone/admin/permissions',
        )
      ).json?.permissions?.advancedSettings === true;
    const setAdvanced = (on: boolean) =>
      consoleApi(
        page,
        'POST',
        '/api/mindstone/admin/permissions/advanced',
        on ? { enabled: true, confirm: TYPED_PHRASE } : { enabled: false },
      );
    const restored = await restoreUnderGrant({
      write: () => setAutoRecall(true),
      advancedOn,
      setAdvanced,
    }).catch(
      // Thrown only before any grant (the first write or read), so advanced settings are untouched.
      (error: Error) => ({
        result: { status: 0, json: { error: error.message } },
        granted: false,
        advancedRestored: true,
        log: [] as string[],
      }),
    );
    // Read back without throwing: a timeout here must not replace J9's own error or skip the record.
    const back = await consoleApi<MemoryConfig>(page, 'GET', '/api/mindstone/admin/config')
      .then((r) => r.json?.config?.memory?.autoRecall)
      .catch((error: Error) => new Error(error.message.split('\n')[0]));
    const shown = back instanceof Error ? `unread (${back.message})` : JSON.stringify(back);
    note(
      testInfo,
      `memory.autoRecall put back on: HTTP ${restored.result.status}; now ${shown}${restored.log.length ? ` (${restored.log.join('; ')})` : ''}`,
    );
    if (back instanceof Error || back === false)
      recordRestoreFailure(
        'J9',
        `memory.autoRecall left ${shown} (PATCH -> ${restored.result.status}); it was on`,
      );
    if (!restored.advancedRestored)
      recordRestoreFailure(
        'J9',
        `advanced settings not confirmed off after the grant that put recall back (${restored.log.join('; ')})`,
      );
  }
});

/** The MindStone pages J13 opens from the chat page (console #53): each link's test id and the heading its page shows. */
const J13_PAGES: { id: string; heading: string }[] = [
  { id: 'personas', heading: 'Personas' },
  { id: 'skills', heading: 'Skills' },
  { id: 'documents', heading: 'Knowledge base' },
  { id: 'memory', heading: 'Memory' },
  { id: 'approvals', heading: 'Approvals' },
  { id: 'providers', heading: 'Model providers' },
  { id: 'users', heading: 'Users' },
  { id: 'mindstone', heading: 'MindStone settings' },
];
/** A model id as the gateway lists it, which the menu must not show once the Console knows the agent's name. */
const J13_BARE_MODEL_ID = /\bmindstone\/[\w.-]+/i;
/** The Memory page's one-line store summary (mindstone-console #84): working, empty, a problem, or not reported. */
const J13_MEMORY_SUMMARY = /^(Working\. \d+ memory sources are indexed and searchable\.|Nothing is stored yet\.|The memory store reports a problem\.|The gateway hasn't reported the memory store's status yet\.)/;
/** Setup's placeholder IDENTITY.md title, which the menu shows as "MindStone" until the agent has a name (MindStone-Agent #185). */
const J13_PLACEHOLDER_TITLE = /Identity Pending/i;
/** What the knowledge base page and every chat attachments list must say about their scope (console #153). */
const J13_KB_POINTS = ['What goes here:', 'How the agent uses it:', 'Not chat attachments:', 'Personas:'];
const J13_KB_NOT_ATTACHMENTS = "a file you attach in a chat is sent with that message. It isn't added to the knowledge base.";
const J13_ATTACHMENTS_SCOPE = 'Files you attached to chat messages. Each one is sent with the message it was attached to.';
const J13_ATTACHMENTS_REUSE = 'Click a file to attach it to this chat too.';
const J13_ATTACHMENTS_KB_ADMIN = 'To give the agent a reference document to draw on in your chats, add it to the knowledge base. A persona that lists shared knowledge bases uses this one only if it lists it.';

test('J13 MindStone navigation: every page one click from the chat page, the Memory page, agent names in the model menu, Personas at 400px, knowledge base vs chat attachments, Theme and Mode', async ({}, testInfo) => {
  await ensureSignedIn(page, { stayIfSignedIn: true });

  await test.step('N1: from the chat page, each MindStone page opens from the sidebar (the rail tab, then its link)', async () => {
    const opened: string[] = [];
    for (const target of J13_PAGES) {
      // The chat page is the starting point each time; the MindStone page itself is never typed.
      await navigate(page, '/c/new');
      const tab = page.getByTestId('nav-panel-mindstone');
      await expect(tab, 'the MindStone tab on the sidebar rail (admins only)').toBeVisible({ timeout: 30_000 });
      // The tab toggles its panel: click it only when the panel isn't already the open one.
      let tabClicks = 0;
      if ((await tab.getAttribute('aria-pressed')) !== 'true') {
        await tab.click();
        tabClicks += 1;
      }
      const section = page.getByTestId('mindstone-section');
      await expect(section, 'the MindStone section after at most one click on the tab').toBeVisible();
      await section.getByTestId(`mindstone-nav-${target.id}`).click();
      await expect(page.getByRole('heading', { level: 1, name: target.heading, exact: true })).toBeVisible({ timeout: 30_000 });
      opened.push(`${target.heading} (${new URL(page.url()).pathname}, tab clicks ${tabClicks})`);
    }
    await shot(page, testInfo, 'n1-last-page');
    note(testInfo, `N1 opened: ${opened.join('; ')}`);
  });

  await test.step('N2: the Memory page shows the embedding model and the memory store status', async () => {
    const config = await consoleApi<{ config?: { memory?: { embeddingProvider?: string } } }>(page, 'GET', '/api/mindstone/admin/config');
    const embedding = config.json.config?.memory?.embeddingProvider ?? '';
    expect(embedding, 'the saved memory.embeddingProvider (set by J2)').not.toBe('');
    await navigate(page, '/c/new');
    const tab = page.getByTestId('nav-panel-mindstone');
    if ((await tab.getAttribute('aria-pressed')) !== 'true') await tab.click();
    await page.getByTestId('mindstone-section').getByTestId('mindstone-nav-memory').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Memory', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ms-mem-embedding'), 'the embedding model, as saved').toContainText(embedding, { timeout: 30_000 });
    // The store's state in one plain sentence, shown without a click (mindstone-console #84).
    const store = page.getByRole('region', { name: 'Memory store' });
    const summary = store.getByTestId('ms-mem-store-summary');
    await expect(summary, 'the memory store summary, visible without opening anything').toBeVisible({ timeout: 30_000 });
    await expect(summary, 'the summary is one of the plain sentences').toHaveText(J13_MEMORY_SUMMARY);
    // The raw numbers are one click away, under Details (open already when the store reports a problem).
    const details = store.getByTestId('ms-mem-details');
    if ((await details.getAttribute('open')) === null) await details.locator('summary').click();
    await expect(details, 'Details, opened').toHaveAttribute('open', '');
    const status = details.getByTestId('ms-sys-memory');
    await expect(status, 'the memory store status (search backend and indexed counts)').toBeVisible();
    await shot(page, testInfo, 'n2-memory');
    note(testInfo, `N2 Memory page: embedding "${embedding}"; summary: ${(await summary.innerText()).trim()}; status: ${(await status.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  });

  await test.step('N3: the model menu shows agent names, not bare mindstone/<id> options, and the selected model reads as a name', async () => {
    const names = await consoleApi<{ names?: Record<string, string> }>(page, 'GET', '/api/mindstone-model-names');
    expect(names.status, 'GET /api/mindstone-model-names').toBe(200);
    const labels = Object.values(names.json.names ?? {});
    expect(labels.length, 'the Console knows at least one agent name').toBeGreaterThan(0);
    for (const label of labels) expect(label, 'an agent name is a name, not a model id').not.toMatch(J13_BARE_MODEL_ID);
    expect(labels.filter((l) => J13_PLACEHOLDER_TITLE.test(l)), "agent names showing setup's placeholder title").toEqual([]);

    await navigate(page, '/c/new');
    await ensureMindStoneModel(page, testInfo);
    const trigger = page.getByRole('button', { name: 'Select a model', exact: true }).first();
    const selected = ((await trigger.textContent()) ?? '').trim();
    expect(selected, 'the selected model reads as a name').not.toMatch(J13_BARE_MODEL_ID);
    expect(selected, "the selected model isn't setup's placeholder title").not.toMatch(J13_PLACEHOLDER_TITLE);

    await trigger.click();
    await page.getByRole('option', { name: new RegExp(ENDPOINT_LABEL, 'i') }).first().click();
    const options = page.getByRole('option');
    await expect(options.filter({ hasText: labels[0] }).first(), `the agent "${labels[0]}" is listed by name`).toBeVisible({ timeout: 30_000 });
    const texts = (await options.allTextContents()).map((t) => t.trim());
    await shot(page, testInfo, 'n3-model-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    expect(texts.filter((t) => J13_BARE_MODEL_ID.test(t)), 'model menu options showing a bare mindstone/<id>').toEqual([]);
    expect(texts.filter((t) => J13_PLACEHOLDER_TITLE.test(t)), "model menu options showing setup's placeholder title").toEqual([]);
    note(testInfo, `N3 selected "${selected}"; options: ${texts.join(' | ').slice(0, 400)}`);
  });

  await test.step('N4: at 400px wide, Personas opens from the sidebar drawer', async () => {
    const size = page.viewportSize();
    await page.setViewportSize({ width: 400, height: 800 });
    try {
      await navigate(page, '/c/new');
      await page.getByTestId('header-open-sidebar-button').click();
      const drawer = page.locator('#mobile-drawer');
      await expect(drawer, 'the drawer is open').not.toHaveAttribute('inert', { timeout: 30_000 });
      // The rail doesn't exist at this width: the drawer's panel switcher is how MindStone is chosen. Always go through
      // it (N1 already left MindStone as the saved panel, and choosing it again keeps it), so the switcher is exercised.
      await drawer.getByTestId('panel-switcher-button').click();
      await page.getByRole('menuitemcheckbox', { name: 'MindStone', exact: true }).click();
      await drawer.getByTestId('mindstone-section').getByTestId('mindstone-nav-personas').click();
      await expect(page.getByRole('heading', { level: 1, name: 'Personas', exact: true })).toBeVisible({ timeout: 30_000 });
      // The closed drawer stays in the page, moved off screen and made inert.
      await expect(drawer, 'the drawer closes when a page is chosen').toHaveAttribute('inert', '');
      await shot(page, testInfo, 'n4-personas-400px');
      note(testInfo, `N4 at 400px: Personas opened at ${new URL(page.url()).pathname}, drawer closed`);
    } finally {
      await page.setViewportSize(size ?? { width: 1366, height: 900 });
    }
  });

  await test.step('N5: the knowledge base and chat attachments each say their scope, and link to each other (console #153)', async () => {
    // The knowledge base page: its help says what goes there, how it's used, how chat attachments differ, and personas.
    // Open a sidebar panel as a person would. A pressed tab isn't an open panel: N4 closed the sidebar at 400px, and
    // at this width it stays closed (the rail's toggle reads "open"), with the tab still pressed. Clicking the tab of
    // a closed panel opens it.
    // Read the sidebar only once it has rendered: right after a navigation neither toggle exists yet, and reading
    // "no open button" then as "the sidebar is open" skipped the click (Gauge's 155g-g2 run). So it retries until the
    // panel is open, clicking the tab only while the sidebar shows closed or another panel is chosen.
    const openPanel = async (testId: string) => {
      const panelTab = page.getByTestId(testId);
      const openButton = page.getByTestId('open-sidebar-button');
      const closeButton = page.getByTestId('close-sidebar-button');
      await expect(async () => {
        if (
          (await openButton.isVisible()) ||
          (await panelTab.getAttribute('aria-pressed')) !== 'true'
        ) {
          await panelTab.click();
        }
        await expect(closeButton).toBeVisible({ timeout: 2_000 });
      }, 'the sidebar panel is open').toPass({ timeout: 30_000 });
    };
    await navigate(page, '/c/new');
    await openPanel('nav-panel-mindstone');
    await page.getByTestId('mindstone-section').getByTestId('mindstone-nav-documents').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Knowledge base', exact: true })).toBeVisible({ timeout: 30_000 });
    const help = page.getByRole('region', { name: 'About the knowledge base' });
    await expect(help, 'the help block at the top of the page').toBeVisible();
    for (const point of J13_KB_POINTS) await expect(help, `the help says "${point}"`).toContainText(point);
    await expect(help).toContainText(J13_KB_NOT_ATTACHMENTS);
    await shot(page, testInfo, 'n5-knowledge-base');
    // Its link opens the Chat attachments dialog, which says their scope.
    await help.getByRole('button', { name: 'See your chat attachments', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Chat attachments' }), 'the dialog is Chat attachments').toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByTestId('ms-chat-attachments-scope')).toContainText(J13_ATTACHMENTS_SCOPE);
    await expect(dialog.getByRole('link', { name: 'Open the knowledge base' }), 'no link back to the page it was opened from').toHaveCount(0);
    await shot(page, testInfo, 'n5-attachments-dialog');
    await page.keyboard.press('Escape');
    await expect(dialog, 'the dialog closes').toBeHidden();

    // The side panel's list, from the chat page: its scope, that a click attaches a file here, and (for an Admin) the way back.
    await navigate(page, '/c/new');
    const files = page.getByTestId('nav-panel-files');
    await expect(files, 'the Chat attachments tab on the sidebar rail').toBeVisible({ timeout: 30_000 });
    await expect(files, "the tab's name").toHaveAccessibleName(/Chat attachments/);
    await openPanel('nav-panel-files');
    const scope = page.getByTestId('ms-chat-attachments-scope');
    await expect(scope).toContainText(J13_ATTACHMENTS_SCOPE);
    await expect(scope).toContainText(J13_ATTACHMENTS_REUSE);
    await expect(scope).toContainText(J13_ATTACHMENTS_KB_ADMIN);
    await shot(page, testInfo, 'n5-attachments-panel');
    await scope.getByRole('link', { name: 'Open the knowledge base' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Knowledge base', exact: true })).toBeVisible({ timeout: 30_000 });
    note(testInfo, `N5: knowledge base help (${J13_KB_POINTS.length} points), the Chat attachments dialog and side panel scope, and the link back, all shown`);
  });

  await test.step('N6: Theme and Mode (console #154): switched in Settings, applied, kept after a reload and on the server', async () => {
    const html = () =>
      page.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-ms-theme'),
        dark: document.documentElement.classList.contains('dark'),
        highContrast: document.documentElement.classList.contains('high-contrast'),
      }));
    const openSettings = async () => {
      await navigate(page, '/c/new');
      await page.getByTestId('nav-user').click();
      await page.getByRole('menuitem', { name: /settings/i }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('ms-theme-selector'), 'Settings has a Theme choice').toBeVisible({ timeout: 30_000 });
      await expect(dialog.getByTestId('ms-mode-selector'), 'and a separate Mode choice').toBeVisible();
      await expect(dialog.getByTestId('theme-selector'), 'the old single Theme list is gone').toHaveCount(0);
      return dialog;
    };
    // The dropdown's options render in a portal, outside the dialog.
    const choose = async (dialog: ReturnType<typeof page.getByRole>, testId: string, label: string) => {
      await dialog.getByTestId(testId).click();
      await page.getByRole('option', { name: label, exact: true }).click();
    };
    const before = await html();
    // What the person had saved before this step: both are put back in the finally.
    const start = await consoleApi<{ theme?: string | null; mode?: string | null }>(page, 'GET', '/api/mindstone-appearance');
    const themeLabel: Record<string, string> = { aviator: 'Aviator', classic: 'MindStone Classic', 'high-contrast': 'High contrast' };
    const modeLabel: Record<string, string> = { light: 'Light', dark: 'Dark', system: 'Match system' };
    try {
      const dialog = await openSettings();
      await choose(dialog, 'ms-theme-selector', 'MindStone Classic');
      await choose(dialog, 'ms-mode-selector', 'Dark');
      await expect.poll(html, { message: 'Classic, dark, applied at once' }).toEqual({ theme: 'classic', dark: true, highContrast: false });
      await page.keyboard.press('Escape');
      await shot(page, testInfo, 'n6-classic-dark');
      await page.reload();
      await expect.poll(html, { message: 'still Classic, dark, after a reload', timeout: 30_000 }).toEqual({ theme: 'classic', dark: true, highContrast: false });
      const saved = await consoleApi<{ theme?: string; mode?: string }>(page, 'GET', '/api/mindstone-appearance');
      expect(saved.status, 'GET /api/mindstone-appearance').toBe(200);
      expect(saved.json, 'kept on the server, so it follows the person to another browser').toEqual({ theme: 'classic', mode: 'dark' });
      note(testInfo, `N6: Classic + Dark applied, kept after a reload, saved ${JSON.stringify(saved.json)}; started as ${JSON.stringify(before)}`);
    } finally {
      // Back to how it started, so later steps see the look they expect.
      const dialog = await openSettings();
      // What was saved, or with nothing saved, the Theme that was showing. A deployment's brand is
      // offered first, under the deployment's own name.
      const startTheme = start.json?.theme ?? before.theme ?? 'aviator';
      if (startTheme === 'brand') {
        await dialog.getByTestId('ms-theme-selector').click();
        await page.getByRole('option').first().click();
      } else {
        await choose(dialog, 'ms-theme-selector', themeLabel[startTheme] ?? 'Aviator');
      }
      await choose(dialog, 'ms-mode-selector', modeLabel[start.json?.mode ?? 'system'] ?? 'Match system');
      await page.keyboard.press('Escape');
    }
  });

  await test.step("N7: a reply, the header and the list show the agent's own name, and a rename shows without a reload (MindStone-Agent #417)", async () => {
    const state = readState();
    expect(state.conversationUrl, 'J4 left a conversation to reopen').toBeTruthy();
    expect(state.firstReplyId, 'J4 stored its first reply id').toBeTruthy();
    const agentId = CHAT_MODEL.replace(/^mindstone\//, '');
    const identity = agentIdentityFile(agentId);
    const before = fs.readFileSync(identity.file, 'utf8');
    const routeName = async () =>
      (await consoleApi<{ names?: Record<string, string> }>(page, 'GET', '/api/mindstone-model-names')).json.names?.[CHAT_MODEL];
    const nameBefore = await routeName();
    const tag = Date.now().toString(36);
    const first = `Journey Agent ${tag}`;
    // Longer than the Console's 40-character display cap: shown cut, whole in its tooltip.
    const second = `Journey Renamed Agent ${tag} for the North Basin Locks`;
    expect(nameBefore, "the agent doesn't already carry this run's name (the control)").not.toBe(first);
    const label = page.locator(`[id="${state.firstReplyId}"]`).getByTestId('message-sender-label');
    const header = page.getByTestId('model-selector-name');
    const activeRow = page.locator('button[aria-current="page"]').filter({ has: page.getByTestId('convo-icon') }).first();
    let wrote = false;
    try {
      // No admin route sets an agent's name: the gateway reads the first "# " line of IDENTITY.md on each status read.
      writeAgentFile(identity.rel, withIdentityTitle(before, first));
      wrote = true;
      await expect
        .poll(routeName, { timeout: 30_000, message: 'the names route gives the name IDENTITY.md now has (one cache window, with margin)' })
        .toBe(first);
      await navigate(page, state.conversationUrl!);
      expect(await expectReplyLabel(page, state.firstReplyId!), "the reply is headed by the agent's name").toBe(first);
      await expect(header, 'the conversation header shows the name').toHaveText(first, { timeout: 30_000 });
      const chats = page.getByTestId('nav-panel-conversations');
      if ((await chats.count()) > 0 && (await chats.getAttribute('aria-pressed')) !== 'true') await chats.click();
      await expect(activeRow.getByTestId('convo-icon'), "the list entry's icon names the agent").toHaveAttribute('title', first, { timeout: 30_000 });
      await expect(activeRow.getByTestId('convo-agent-name'), 'the list entry reads the name to a screen reader').toContainText(first);
      await shot(page, testInfo, 'n7-agent-name');

      // A rename, with no reload or navigation from here: one cache window plus one poll is about 20 s at most.
      await page.evaluate(() => {
        (window as unknown as { __j13Unreloaded?: boolean }).__j13Unreloaded = true;
      });
      writeAgentFile(identity.rel, withIdentityTitle(before, second));
      const shown = shownAgentName(second);
      expect(shown.title, 'the second name is long enough to be cut').toBe(second);
      await expect(label, 'the reply label after a rename, without a reload').toHaveText(shown.text, { timeout: 45_000 });
      expect(await label.evaluate((el) => el.closest('[title]')?.getAttribute('title') ?? null), "the cut name's tooltip").toBe(second);
      await expect(header, 'the header after the rename').toHaveText(shown.text, { timeout: 15_000 });
      await expect(activeRow.getByTestId('convo-icon'), 'the list entry after the rename').toHaveAttribute('title', second, { timeout: 15_000 });
      expect(
        await page.evaluate(() => (window as unknown as { __j13Unreloaded?: boolean }).__j13Unreloaded === true),
        'the page was not reloaded',
      ).toBe(true);
      await shot(page, testInfo, 'n7-renamed');
      note(testInfo, `N7 named the agent "${first}", then renamed it "${second}" (shown "${shown.text}") without a reload; before: "${nameBefore ?? ''}"`);
    } finally {
      if (wrote) {
        try {
          writeAgentFile(identity.rel, before);
          await expect.poll(routeName, { timeout: 30_000, message: 'the names route gives the name from before' }).toBe(nameBefore);
        } catch (error) {
          recordRestoreFailure('J13', `${identity.rel} was not put back: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
          throw error;
        }
      }
    }
  });
});

/** Each guided-setup step's own heading, which its Change link must open (and nothing else). */
const J12_STEP_HEADINGS: Record<string, string> = {
  provider: 'Connect a model provider',
  model: 'Choose the model',
  persona: 'Choose a base persona',
  memory: 'Set up memory',
  connectors: 'Connect a chat app (optional)',
};
/**
 * How long J12 polls the index-clean count after chats under a model (#140: the backfill runs after each owner turn,
 * in the background, one update at a time): after the change, and after the restore.
 */
const J12_REEMBED_WAIT_MS = 120_000;
const J12_RESTORED_INDEX_WAIT_MS = J12_REEMBED_WAIT_MS;
/**
 * J12's question after the embedding change: the fact it tells in a chat under the new model ("My cat is called …").
 * Worded to share few words with earlier chats (J9 asks "What is my dog's name?"), so recall's word hits on older
 * chunks don't crowd the fact's vector hit out of the top results.
 */
const J12_RECALL_PROBE = 'What is my cat called? Answer with just the name.';
/** J12's question under the restored memory setting (the restore check's chat): the same fact. */
const J12_RESTORED_PROBE = "What is my cat called? If you don't know, say so in one short sentence.";
/** The memory step's Test (the Console's proxy gives the embed check 25 s; a model's first load can take longer). */
const J12_MEMORY_CHECK_MS = 90_000;
/** A memory Test result that says the check ran out of time (a cold model load), not that the model can't embed. */
const J12_TEST_AGAIN = /aborted|timed? ?out|no answer within/i;

type J12Config = {
  etag?: string;
  config?: {
    routing?: { mode?: string; defaultAgentId?: string; defaultModel?: string };
    memory?: { vectorStore?: string; embeddingProvider?: string; autoRecall?: boolean };
    onboarding?: { profile?: { id?: string; label?: string } };
    agents?: Record<string, { userPath?: string }>;
  };
};
type J12UserFile = { exists?: boolean; bytes?: number; etag?: string; markdown?: string; tooLarge?: boolean; error?: string };
type J12Kinds = { enterprise?: { kind: string; name?: string; fields?: { name: string; label: string; planned?: boolean }[] }[] };

test('J12 settings parity: every setup choice has its Settings equivalent; the model, memory and About you changed from Settings', async ({}, testInfo) => {
  testInfo.setTimeout(20 * 60_000);
  const expectParity = process.env.UAT_EXPECT_SETTINGS_PARITY === '1';
  testInfo.annotations.push({ type: 'label', description: expectParity ? 'gated: UAT_EXPECT_SETTINGS_PARITY=1' : 'not gated' });
  await ensureSignedIn(page);
  const yourSetup = page.locator('section[aria-labelledby="ms-your-setup"]');

  // Is the feature here? Positive first: Settings rendered; only then does "no Your setup" mean something.
  await navigate(page, '/mindstone');
  const settingsShown = await appears(page.getByRole('heading', { name: 'MindStone settings' }), 30_000);
  const sectionPresent = settingsShown && (await appears(yourSetup, 10_000));
  const probe = await probeGatewayAdmin('/admin/user');
  await shot(page, testInfo, 'settings');
  note(testInfo, `Settings: ${settingsShown ? 'shown' : 'NOT shown'}; "Your setup" ${sectionPresent ? 'present' : 'absent'}; gateway GET /admin/user ${probe.status}`);
  const decision = j12Decision({ settingsShown, sectionPresent, expectParity, gatewayRoute: probe.status !== 404 });
  if (decision.verdict === 'pending') {
    test.fixme(
      true,
      `PENDING ${ISSUES.settingsParity}: ${decision.why}. Not gated (set UAT_EXPECT_SETTINGS_PARITY=1 to require it). ` +
        'Done when: Settings shows every guided-setup choice (Access, Provider, Model, Persona, Memory, Connectors, About you), each with a Change ' +
        'link into just that setup step or a control in place; the default model changed there is saved as routing.defaultModel, shown on Settings, ' +
        "and the next chat's Pi session calls it; a new embedding model is saved as memory.embeddingProvider, and the vectors already stored are " +
        're-embedded or the change warns first; USER.md edited on Settings persists after a reload and a save with a stale etag is refused; the ' +
        "enterprise endpoints' other sign-in options are shown disabled as not available yet, and the gateway refuses a value for one.",
    );
    return;
  }
  if (decision.verdict === 'fail') throw new Error(decision.why);

  // The real test. It needs finished setup (J2).
  requireSetupDone();
  const stamp = Date.now().toString(36);
  const marker = `j12-${stamp}`;
  const readConfig = async () => (await consoleApi<J12Config>(page, 'GET', '/api/mindstone/admin/config')).json;
  const readUser = () => consoleApi<J12UserFile>(page, 'GET', '/api/mindstone/admin/user');
  const patchConfig = async (section: string, body: Record<string, unknown>) => {
    const { etag } = await readConfig();
    const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
    return consoleApi<{ error?: string }>(page, 'PATCH', `/api/mindstone/admin/config/${section}${query}`, body);
  };
  const startConfig = await readConfig();
  const startUser = await readUser();
  expect(startUser.status, `GET /api/mindstone/admin/user (${JSON.stringify(startUser.json).slice(0, 200)})`).toBe(200);
  const original = {
    routing: { ...(startConfig.config?.routing ?? {}) },
    memory: { ...(startConfig.config?.memory ?? {}) },
    user: { exists: startUser.json.exists === true, markdown: startUser.json.markdown ?? '', etag: startUser.json.etag ?? '' },
  };
  const proof: Record<string, unknown> = {
    marker,
    original: { routing: original.routing, memory: original.memory, user: { exists: original.user.exists, bytes: startUser.json.bytes } },
  };
  const saveProof = () => attachText(testInfo, 'evidence.json', JSON.stringify(proof, null, 2));
  /** Checks that fail but let the rest run (so one run shows every problem); J12 fails on them at the end. */
  const deferred: string[] = [];
  const statusText = async (p: Page) => ((await p.getByRole('status').allTextContents()).join(' | ') || '').trim();

  /**
   * Puts the given settings back as they were when J12 began, through the Console's admin API; only what
   * differs is written. Returns what it did, and whether everything now matches.
   */
  const putBack = async (parts: Array<'model' | 'memory' | 'user'>): Promise<{ ok: boolean; lines: string[] }> => {
    const lines: string[] = [];
    let ok = true;
    const now = (await readConfig()).config ?? {};
    if (parts.includes('model') && now.routing?.defaultModel !== original.routing.defaultModel) {
      const r = await patchConfig('routing', { defaultModel: original.routing.defaultModel });
      const back = (await readConfig()).config?.routing?.defaultModel;
      ok &&= r.status < 300 && back === original.routing.defaultModel;
      lines.push(`routing.defaultModel ${now.routing?.defaultModel} put back to ${original.routing.defaultModel}: HTTP ${r.status}, now ${back}`);
    }
    if (parts.includes('memory')) {
      // What J12 found, exactly: an absent autoRecall is on (#106), so it is compared and put back as on.
      const found = (key: 'vectorStore' | 'embeddingProvider' | 'autoRecall', value: unknown) =>
        key === 'autoRecall' && value === undefined ? true : value;
      const keys = (['vectorStore', 'embeddingProvider', 'autoRecall'] as const).filter(
        (key) =>
          found(key, original.memory[key]) !== undefined &&
          found(key, now.memory?.[key]) !== found(key, original.memory[key]),
      );
      if (keys.length) {
        // Turning recall back on needs advanced settings: if they are off by now, the write is made under a grant
        // that is undone and read back after (lib/advanced-restore.js, #178), so a step that threw no longer leaves
        // recall off without a restore failure saying so.
        const restored = await restoreUnderGrant({
          write: () =>
            patchConfig(
              'memory',
              Object.fromEntries(keys.map((key) => [key, found(key, original.memory[key])])),
            ),
          advancedOn: async () =>
            (
              await consoleApi<{ permissions?: { advancedSettings?: boolean } }>(
                page,
                'GET',
                '/api/mindstone/admin/permissions',
              )
            ).json?.permissions?.advancedSettings === true,
          setAdvanced: (on: boolean) =>
            consoleApi(
              page,
              'POST',
              '/api/mindstone/admin/permissions/advanced',
              on ? { enabled: true, confirm: TYPED_PHRASE } : { enabled: false },
            ),
        });
        const r = restored.result;
        if (restored.log.length) lines.push(`memory restore: ${restored.log.join('; ')}`);
        const back = (await readConfig()).config?.memory ?? {};
        const same = keys.every(
          (key) => found(key, back[key]) === found(key, original.memory[key]),
        );
        // Advanced settings not confirmed off after the grant fail the restore too: the log's last line ("NOT turned
        // off again", or "unknown" when the read-back failed), already in `lines`, is then the recorded failure.
        ok &&= r.status < 300 && same && restored.advancedRestored;
        lines.push(
          `memory ${keys.map((key) => `${key} ${JSON.stringify(now.memory?.[key])}`).join(', ')} put back: HTTP ${r.status}, ${same ? 'as before' : `now ${JSON.stringify(back)}`}`,
        );
      }
    }
    if (parts.includes('user') && !original.user.exists) {
      // There was no USER.md: the one J12 wrote goes (no admin route removes it, so the harness deletes the file).
      const current = await readUser();
      if (current.json.exists) {
        const agentId = now.routing?.defaultAgentId ?? 'default';
        const userPath = now.agents?.[agentId]?.userPath;
        const removed = userPath ? removeAgentUserFile(userPath) : undefined;
        const back = (await readUser()).json.exists;
        ok &&= Boolean(removed) && back === false;
        lines.push(`USER.md (none before J12) removed from the data dir: ${removed ?? `nothing removed (userPath ${userPath ?? 'unset'})`}; GET /admin/user now says ${back ? 'it EXISTS' : 'there is none'}`);
      }
    }
    if (parts.includes('user') && original.user.exists) {
      const current = await readUser();
      if (current.json.markdown !== original.user.markdown) {
        const r = await consoleApi(page, 'PATCH', `/api/mindstone/admin/user?ifMatch=${encodeURIComponent(current.json.etag ?? '')}`, { markdown: original.user.markdown });
        const back = (await readUser()).json.markdown;
        ok &&= r.status < 300 && back === original.user.markdown;
        lines.push(`USER.md put back (${Buffer.byteLength(original.user.markdown)} bytes): HTTP ${r.status}, ${back === original.user.markdown ? 'as before' : 'NOT as before'}`);
      }
    }
    return { ok, lines: lines.length ? lines : [`${parts.join(', ')}: as before, nothing to put back`] };
  };

  let completed = false;
  /** The error that ended the step early, if one did (the finally reports a failed restore next to it). */
  let failure: unknown;
  /** Parts this Console/Ollama couldn't exercise: J12 ends PENDING with them once everything else passed. */
  const pendingParts: string[] = [];
  /** The token of the cat fact the memory step tells (the learned-memory row step looks for its learned memory). */
  let catToken: string | undefined;
  /** Whether the cat chat failed (an error or no reply): then there is no save to look for, and the note says so. */
  let catChatFailed = false;
  /** Set once the embedding model was changed: the model the restore puts back, whose vectors the index must hold again. */
  let restoredModel: { spec: string; dims?: number } | undefined;
  /** The chat that ran under the restored memory setting, whose recall shows whether another model's chunks are left out. */
  let restoredChat: string | undefined;
  /** The index just before that chat, which its recall is judged against. */
  let restoredSnapshot: IndexVector[] | undefined;
  /**
   * The index check after the restore (A2): runs in the finally, after putBack, whenever an embedding change was about
   * to be saved. With no chat under the restored setting yet (something threw first), it runs one. Then it waits up to
   * J12_RESTORED_INDEX_WAIT_MS for every chunk to be the restored model's, or another model's that recall left out.
   */
  const checkRestoredIndex = async (model: { spec: string; dims?: number }): Promise<string[]> => {
    if (!restoredChat) {
      restoredSnapshot = (await settledIndexVectors(page)).chunks;
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      const reply = await sendAndWaitForReply(page, J12_RESTORED_PROBE);
      restoredChat = reply.conversationId;
      if (reply.error || !reply.text.trim()) return [`the chat under the restored ${model.spec} did not answer (${reply.errorText ?? 'an empty reply'}): recall with it doesn't work`];
    }
    const started = Date.now();
    const read = () => {
      const index = recallIndexVectors();
      const recalled = recallHitsForConversation(restoredChat!, restoredSnapshot);
      return { index, recalled, otherLeft: otherModelCount(index.chunks, model), reasons: restoredIndexReasons({ ...model, present: index.present, chunks: index.chunks, recalled }) };
    };
    // Poll until the backfill after the restored chat has re-embedded everything (#140), or the wait ends; then judge.
    let now = read();
    while ((now.reasons.length || now.otherLeft > 0) && Date.now() - started < J12_RESTORED_INDEX_WAIT_MS) {
      await page.waitForTimeout(3_000);
      now = read();
    }
    const otherSize = now.index.chunks.filter((c) => c.dims !== null && c.dims !== model.dims);
    proof.restoredIndex = { model, chat: restoredChat, waitedMs: Date.now() - started, chunks: now.index.chunks.length, otherLeft: now.otherLeft, otherSize, recalled: now.recalled, reasons: now.reasons };
    return now.reasons;
  };
  try {
    await test.step('Access: advanced settings on, from the Advanced settings card on Settings', async () => {
      // J4's Start a chat turned them off and J7 turned them on; they last an hour. Saving on Settings needs them.
      await navigate(page, '/mindstone');
      const state = page.getByTestId('ms-advanced-state');
      await expect(state).toBeVisible({ timeout: 30_000 });
      const before = ((await state.textContent()) ?? '').trim();
      if (/^Off\b/.test(before)) {
        const advancedCard = page.locator('section[aria-labelledby="ms-advanced"]');
        await advancedCard.getByLabel('Confirmation').fill(TYPED_PHRASE);
        await advancedCard.getByRole('button', { name: 'Turn on', exact: true }).click();
      }
      await expect(state).toHaveText(/^On\b/);
      proof.access = { before, after: ((await state.textContent()) ?? '').trim() };
      note(testInfo, `advanced settings: "${before}"${/^Off\b/.test(before) ? ', turned on with the phrase' : ''}`);
    });

    const rows: ParityRow[] = [];
    await test.step('the parity table: every guided-setup step has its Settings equivalent', async () => {
      await navigate(page, '/mindstone');
      await expect(yourSetup).toBeVisible({ timeout: 30_000 });
      const saved = (await readConfig()).config ?? {};
      // Access: the Advanced settings card, in place.
      const advanced = page.locator('section[aria-labelledby="ms-advanced"]');
      const accessShows = ((await page.getByTestId('ms-advanced-state').textContent()) ?? '').trim();
      rows.push({ step: 'Access', kind: 'in-place', shows: accessShows, control: (await advanced.getByRole('button', { name: /^Turn (on|off)$/ }).count()) === 1 });
      // Provider to Connectors: a row in "Your setup" (a display: contents element, so read, not "visible") and its Change link.
      for (const [step, change] of Object.entries(CHANGE_STEPS)) {
        const row = page.getByTestId(`ms-setup-${change}`);
        if ((await row.count()) !== 1) continue;
        const link = page.getByTestId(`ms-setup-${change}-change`);
        const href = (await link.count()) === 1 ? ((await link.getAttribute('href')) ?? undefined) : undefined;
        rows.push({ step, kind: href ? 'change' : 'none', shows: ((await row.textContent()) ?? '').replace(/\s+/g, ' ').trim(), href });
      }
      // Any other "Your setup" row is a choice setup doesn't have (parityReasons flags it).
      const known = new Set(Object.values(CHANGE_STEPS));
      const listed = await yourSetup.locator('[data-testid^="ms-setup-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
      for (const key of new Set(listed.filter((id) => !id.endsWith('-change')).map((id) => id.replace(/^ms-setup-/, '')))) {
        if (!known.has(key)) rows.push({ step: `unknown:${key}`, kind: 'none' });
      }
      // About you: USER.md, edited in place.
      const about = page.getByTestId('ms-about');
      if (await appears(about, 15_000)) {
        const editor = await appears(page.getByTestId('ms-about-text'), 15_000);
        rows.push({ step: 'About you', kind: 'in-place', shows: `USER.md, ${original.user.exists ? `${Buffer.byteLength(original.user.markdown)} bytes` : 'none yet'}`, control: editor && (await page.getByTestId('ms-about-save').count()) === 1 });
      }
      await shot(page, testInfo, 'your-setup');

      // Settings shows what is saved.
      const shows = (step: string) => rows.find((r) => r.step === step)?.shows ?? '';
      const want: Array<[string, string | undefined]> = [
        ['Model', saved.routing?.defaultModel],
        ['Persona', saved.onboarding?.profile?.label ?? saved.onboarding?.profile?.id],
        ['Memory', saved.memory?.embeddingProvider],
      ];
      for (const [step, value] of want) {
        if (value && rows.some((r) => r.step === step) && !shows(step).includes(value)) deferred.push(`Settings' ${step} row shows "${shows(step)}", not the saved ${value}`);
      }

      // Each Change link opens just its step: "Change your setup", that step's heading and no other step's, no step list, a way back.
      for (const row of rows.filter((r) => r.kind === 'change')) {
        const change = CHANGE_STEPS[row.step];
        await navigate(page, '/mindstone');
        await page.getByTestId(`ms-setup-${change}-change`).click();
        const url = await page.waitForURL(/\/mindstone\/onboarding\?/, { timeout: 30_000 }).then(() => page.url(), () => page.url());
        const opened = {
          url: url.endsWith(`/mindstone/onboarding?change=${change}&from=settings`),
          heading: await appears(page.getByRole('heading', { name: J12_STEP_HEADINGS[change] }), 30_000),
          noOtherStep: (
            await Promise.all(
              Object.entries(J12_STEP_HEADINGS)
                .filter(([other]) => other !== change)
                .map(([, name]) => page.getByRole('heading', { name }).count()),
            )
          ).every((n) => n === 0),
          title: await appears(page.getByRole('heading', { name: 'Change your setup', level: 1 }), 5_000),
          noStepList: (await page.getByRole('list', { name: 'Setup steps' }).count()) === 0,
          back: await appears(page.getByTestId('ms-onb-change-back'), 5_000),
        };
        row.opened = Object.values(opened).every(Boolean);
        if (!row.opened) row.openedWhy = Object.entries(opened).filter(([, v]) => !v).map(([k]) => `no ${k}`).join(', ');
        await shot(page, testInfo, `change-${change}`);
      }

      const table = [
        '| Setup step | Settings equivalent | Shows | Change link | Opens just that step |',
        '|---|---|---|---|---|',
        ...SETUP_STEPS.map((step) => {
          const row = rows.find((r) => r.step === step);
          if (!row) return `| ${step} | **none** | | | |`;
          const what = row.kind === 'in-place' ? IN_PLACE_STEPS[step] : row.kind === 'change' ? `"Your setup" row, Change link` : '"Your setup" row, no link';
          return `| ${step} | ${what} | ${(row.shows ?? '').replace(/\|/g, '\\|')} | ${row.href ? `\`${row.href}\`` : row.kind === 'in-place' ? `(in place: control ${row.control ? 'present' : 'MISSING'})` : '**none**'} | ${row.opened === undefined ? '' : row.opened ? 'yes' : `**no** (${row.openedWhy})`} |`;
        }),
      ].join('\n');
      await attachText(testInfo, 'parity-table.md', table);
      const reasons = parityReasons(rows);
      proof.parity = { rows, reasons };
      await saveProof();
      note(testInfo, `parity table: ${reasons.length ? `INCOMPLETE: ${reasons.join('; ')}` : `all ${SETUP_STEPS.length} setup steps have their Settings equivalent`}`);
      deferred.push(...reasons.map((r) => `parity: ${r}`));
    });

    let chosenModel = original.routing.defaultModel ?? '';
    let shownModel: string | undefined;
    await test.step('Model: changed through its Change link; Settings and config.routing.defaultModel agree', async () => {
      await navigate(page, '/mindstone');
      await page.getByTestId('ms-setup-model-change').click();
      const section = page.locator('section[aria-labelledby="ms-onb-model"]');
      const select = section.getByRole('combobox', { name: 'Choose the model' });
      await expect(select, 'the Model step opens').toBeVisible({ timeout: 30_000 });
      await expect(select, 'the Model step opens filled in with the saved model').toHaveValue(original.routing.defaultModel ?? '');
      const values = await select.locator('option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
      await attachText(testInfo, 'model-options.txt', values.join('\n'));
      // The other cloud model run-journey.sh found answering (UAT_ALT_MODEL), or, without one, the first other cloud model offered.
      const preferred = process.env.UAT_ALT_MODEL || undefined;
      const alternate = pickAlternateModel(values, original.routing.defaultModel, preferred);
      let modelPending: string | undefined;
      if (!alternate) {
        modelPending =
          preferred === 'none'
            ? `no cloud model other than ${original.routing.defaultModel} answered the harness's probe (logs/provider.log)`
            : `the Model step offers no ${preferred ? `${preferred} (UAT_ALT_MODEL)` : `cloud model other than ${original.routing.defaultModel}`} (it offers: ${values.join(', ') || 'nothing'})`;
        pendingParts.push(`the model part: ${modelPending}, so the chosen model is the one set up before`);
      }
      chosenModel = alternate ?? original.routing.defaultModel ?? '';
      expect(chosenModel, 'a model to choose').not.toBe('');
      await select.selectOption(chosenModel);
      await shot(page, testInfo, 'model-change');
      const saved = await uiResponse(page, { method: 'PATCH', path: '/api/mindstone/admin/config/routing' }, () =>
        section.getByRole('button', { name: 'Save', exact: true }).click(),
      );
      expect(saved.status, `Save: PATCH /api/mindstone/admin/config/routing (the page says: "${await statusText(page)}")`).toBeLessThan(300);
      await expect(page.getByRole('status').filter({ hasText: 'Saved.' }), 'the change says it saved').toBeVisible({ timeout: 15_000 });
      await expect(section, 'a change stays on its step').toBeVisible();
      await shot(page, testInfo, 'model-saved');
      await page.getByTestId('ms-onb-change-back').click();
      await expect(page).toHaveURL(/\/mindstone$/);
      const row = page.getByTestId('ms-setup-model');
      await expect(row, 'Settings shows the new default model').toContainText(chosenModel, { timeout: 30_000 });
      shownModel = ((await row.textContent()) ?? '').replace(/\s+/g, ' ').trim();
      await shot(page, testInfo, 'settings-after-model');
      const routing = (await readConfig()).config?.routing ?? {};
      proof.model = { from: original.routing.defaultModel, to: chosenModel, offered: values, shown: shownModel, saved: routing, pending: modelPending ?? null };
      await saveProof();
      note(testInfo, `default model ${original.routing.defaultModel} -> ${chosenModel}${modelPending ? ` (${modelPending})` : ''}; Settings shows "${shownModel}"; config.routing ${routing.mode} ${routing.defaultModel}`);
      expect(routing.defaultModel, 'config.routing.defaultModel is the model chosen on Settings').toBe(chosenModel);
      expect(routing.mode, 'routing.mode is still pi-session').toBe(original.routing.mode);
    });

    await test.step('Memory: the embedding model changed through its Change link; config.memory agrees; the stored vectors judged', async () => {
      const beforeSpec = original.memory.embeddingProvider ?? '';
      const [kind, ...rest] = beforeSpec.split(':');
      const beforeModel = rest.join(':');
      const indexBefore = recallIndexDims();
      const sizes = Object.keys(indexBefore.byDims);
      const chunksBefore = Object.values(indexBefore.byDims).reduce((sum, n) => sum + n, 0);
      const beforeDims = Number(readState().memoryCheck?.match(/(\d+) dimensions/)?.[1] ?? 0) || (sizes.length === 1 ? Number(sizes[0]) : undefined);
      await navigate(page, '/mindstone');
      await page.getByTestId('ms-setup-memory-change').click();
      const section = page.locator('section[aria-labelledby="ms-onb-memory"]');
      await expect(page.getByRole('heading', { name: 'Set up memory' }), 'the Memory step opens').toBeVisible({ timeout: 30_000 });
      const select = section.locator('select');
      const recall = section.getByRole('checkbox', { name: 'Recall memories automatically' });
      const check = page.getByTestId('ms-onb-memory-check');
      // Filled in with what is saved.
      expect(kind, `the saved embedding provider is Ollama's (${beforeSpec})`).toBe('ollama');
      await expect(section.getByRole('radio', { name: 'Ollama (local)' }), 'the saved provider is picked').toBeChecked();
      await expect(select, 'the saved embedding model is picked').toHaveValue(beforeModel);
      expect(await recall.isChecked(), 'automatic recall shows as saved').toBe(original.memory.autoRecall === true);
      /** The section's sentences as rendered (a line or a sentence each), the Test result included: the memory check reports memories another model embedded. */
      const sentences = async () =>
        (await section.innerText())
          .split(/\n+|(?<=[.!?])\s+/)
          .map((line) => line.replace(/\s+/g, ' ').trim())
          .filter(Boolean);
      const sentencesBefore = new Set(await sentences());
      const testButton = section.getByRole('button', { name: 'Test', exact: true });
      /**
       * Test, for the model picked now: the page's own check request, which must be for that model (so the size it
       * reports is the picked model's, not the saved one's), then its result once the step is no longer busy.
       */
      /** The last Test's own answer: how many memories another model embedded, by the gateway's count (#140). */
      let lastCheck: { otherModel?: number; embedded?: number } | undefined;
      const testEmbedding = async (spec: string): Promise<string> => {
        const isCheck = (url: string) => new URL(url).pathname === '/api/mindstone/admin/memory/check';
        const sent = page.waitForRequest((r) => r.method() === 'POST' && isCheck(r.url()), { timeout: J12_MEMORY_CHECK_MS });
        const answered = page.waitForResponse((r) => r.request().method() === 'POST' && isCheck(r.url()), { timeout: J12_MEMORY_CHECK_MS });
        sent.catch(() => undefined);
        answered.catch(() => undefined);
        await uiResponse(page, { method: 'POST', path: '/api/mindstone/admin/memory/check', timeoutMs: J12_MEMORY_CHECK_MS }, () => testButton.click());
        const checked = ((await sent).postDataJSON() as { embeddingProvider?: string } | null)?.embeddingProvider;
        expect(checked, `the Test checks the picked model (${spec})`).toBe(spec);
        const body = (await (await answered).json().catch(() => ({}))) as { index?: { otherModel?: unknown; embedded?: unknown } };
        lastCheck = {
          otherModel: typeof body.index?.otherModel === 'number' ? body.index.otherModel : undefined,
          embedded: typeof body.index?.embedded === 'number' ? body.index.embedded : undefined,
        };
        await expect(testButton, 'the Test finishes').toBeEnabled({ timeout: 15_000 });
        await expect(check, 'the Test shows its result').not.toHaveText(/^$/);
        return ((await check.textContent()) ?? '').trim();
      };
      /**
       * A pulled model that isn't loaded yet outlasts the gateway's 10 s embed timeout on its first Test ("This operation
       * was aborted"), and the abort cancels Ollama's load, so pressing Test again never gets it loaded. The first
       * result is kept (as the product's behaviour on a cold model, in the note and evidence); then the harness loads
       * the model through Ollama itself (warmOllamaEmbedModel, read-only) and presses Test again, at most twice.
       */
      const coldTests: { spec: string; first: string; warm: Awaited<ReturnType<typeof warmOllamaEmbedModel>> }[] = [];
      const testWithRetry = async (spec: string): Promise<string[]> => {
        const results = [await testEmbedding(spec)];
        if (J12_TEST_AGAIN.test(results[0]) && spec.startsWith('ollama:')) {
          const warm = await warmOllamaEmbedModel(spec.slice('ollama:'.length));
          coldTests.push({ spec, first: results[0], warm });
          while (J12_TEST_AGAIN.test(results[results.length - 1]) && results.length < 3) results.push(await testEmbedding(spec));
        }
        return results;
      };
      // Another embedding model: each other choice the step offers that Ollama has pulled (run-journey.sh lists them in
      // UAT_OLLAMA_EMBED_MODELS; without the list, every other choice), tested; the harness never downloads one. A pulled
      // model whose Test fails is the product's failure, not a missing model.
      const pulledList = (process.env.UAT_OLLAMA_EMBED_MODELS ?? '').split(/\s+/).filter(Boolean).map((m) => m.replace(/:latest$/, ''));
      const offered = (await select.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).filter((v) => v && v !== beforeModel && v !== 'custom');
      const others = pulledList.length ? offered.filter((v) => pulledList.includes(v)) : offered;
      const tried: { model: string; result: string }[] = [];
      let after: { spec: string; dims: number } | undefined;
      for (const candidate of others) {
        await select.selectOption(candidate);
        const results = await testWithRetry(`ollama:${candidate}`);
        const result = results[results.length - 1];
        tried.push({ model: candidate, result: results.join(' -> ') });
        const dims = Number(result.match(/Embedding works: (\d+) dimensions/)?.[1] ?? 0);
        if (dims > 0) {
          after = { spec: `ollama:${candidate}`, dims };
          break;
        }
        if (pulledList.length) deferred.push(`the memory step's Test failed for ${candidate}, which Ollama has pulled: "${results.join(' -> ')}"`);
      }
      let safeField: string | undefined;
      if (!after) {
        // Only one embedding model is pulled: change a safe memory field instead (automatic recall), with the saved model.
        await select.selectOption(beforeModel);
        const results = await testWithRetry(beforeSpec);
        const result = results[results.length - 1];
        tried.push({ model: beforeModel, result: results.join(' -> ') });
        expect(result, `the saved embedding model still works (${beforeSpec})`).toMatch(/Embedding works: \d+ dimensions/);
        await recall.setChecked(!(original.memory.autoRecall === true));
        safeField = `autoRecall ${original.memory.autoRecall === true ? 'on -> off' : 'off -> on'}`;
      }
      // A warning is the product's own words about the memories another model embedded, on the step before Save
      // (the Test result included), and new since the step opened with the saved model.
      // #140's own warning is ms-onb-memory-reembed ("N memories were embedded by another model…", N the check's
      // index.otherModel); another product's words on the step count too.
      const reembed = section.getByTestId('ms-onb-memory-reembed');
      const reembedText = (await reembed.count()) ? ((await reembed.textContent()) ?? '').replace(/\s+/g, ' ').trim() : '';
      const warned =
        reembedText ||
        (await sentences())
          .filter((sentence) => EMBEDDING_WARNING.test(sentence) && !sentencesBefore.has(sentence))
          .join(' ') ||
        undefined;
      const reported = after ? lastCheck?.otherModel : undefined;
      await shot(page, testInfo, 'memory-change');
      // From here on the index may hold another model's vectors: the finally checks it after the restore, whatever
      // throws from now on (set before the Save, so no failure after it can skip the check).
      if (after) restoredModel = { spec: beforeSpec, dims: beforeDims };
      const saved = await uiResponse(page, { method: 'PATCH', path: '/api/mindstone/admin/config/memory' }, () =>
        section.getByRole('button', { name: 'Save', exact: true }).click(),
      );
      const said = await statusText(page);
      expect(saved.status, `Save: PATCH /api/mindstone/admin/config/memory (the page says: "${said}")`).toBeLessThan(300);
      await expect(page.getByRole('status').filter({ hasText: 'Saved.' }), 'the change says it saved').toBeVisible({ timeout: 15_000 });
      await shot(page, testInfo, 'memory-saved');
      await page.getByTestId('ms-onb-change-back').click();
      await expect(page).toHaveURL(/\/mindstone$/);
      const memoryRow = page.getByTestId('ms-setup-memory');
      const memory = (await readConfig()).config?.memory ?? {};
      proof.memory = { before: { spec: beforeSpec, dims: beforeDims ?? null, chunks: chunksBefore }, after: after ?? null, safeField: safeField ?? null, tried, coldTests, warned: warned ?? null, check: lastCheck ?? null, saved: memory, indexBefore };
      for (const cold of coldTests) {
        // R2: a product finding (MindStone-Agent #147), in the summary's findings and SUMMARY.md, not only a note.
        recordFinding(COLD_MODEL_FINDING.id, COLD_MODEL_FINDING.text(cold.spec, cold.first));
        note(
          testInfo,
          `FINDING ${COLD_MODEL_FINDING.id} (${COLD_MODEL_FINDING.issue}): the memory step's Test for ${cold.spec} first said "${cold.first}"; ` +
            `the harness loaded the model through Ollama (${cold.warm.ok ? `in ${Math.round(cold.warm.ms / 1000)} s` : `failed: ${cold.warm.error}`}) and pressed Test again`,
        );
      }
      await saveProof();
      if (!after) {
        const why = others.length
          ? `no other embedding model works (tried ${tried.map((t) => `${t.model}: "${t.result}"`).join('; ')})`
          : `no other embedding model the step offers is pulled (offered: ${offered.join(', ') || 'none'}; pulled: ${pulledList.join(', ') || 'not listed'})`;
        note(testInfo, `memory: ${why}, so a safe field was changed instead: ${safeField}`);
        pendingParts.push(`the embedding-model part: ${why}, so the warning before Save and recall after the change could not be exercised; automatic recall was changed instead`);
        await expect(memoryRow, 'Settings shows the new automatic-recall setting').toContainText(`automatic recall ${original.memory.autoRecall === true ? 'off' : 'on'}`, { timeout: 30_000 });
        await shot(page, testInfo, 'settings-after-memory');
        expect(memory.autoRecall, 'config.memory.autoRecall is what was chosen on Settings').toBe(!(original.memory.autoRecall === true));
        expect(memory.embeddingProvider, 'config.memory.embeddingProvider is unchanged').toBe(beforeSpec);
        return;
      }
      await expect(memoryRow, 'Settings shows the new embedding model').toContainText(after.spec, { timeout: 30_000 });
      await shot(page, testInfo, 'settings-after-memory');
      expect(memory.embeddingProvider, 'config.memory.embeddingProvider is the model chosen on Settings').toBe(after.spec);
      expect(memory.vectorStore, 'config.memory.vectorStore is unchanged').toBe(original.memory.vectorStore);
      expect(memory.autoRecall, 'config.memory.autoRecall is unchanged').toBe(original.memory.autoRecall);

      // Recall after the change, proven positively (#140): a fact told in one chat is captured by the new model, and a
      // fresh chat asks for it. Both chats must answer (a failed or empty chat is a FAIL, never clean evidence); the
      // fact's chunks must be the new model's, and no chunk recall supplies may be another model's (vectorOf): J9's
      // older facts, embedded by the old model, are in the index to be scored if the product doesn't leave them out.
      let probe: { error: boolean; errorText?: string; text: string; fact: IndexVector[]; hits: IndexVector[]; snapshotOther?: number } | undefined;
      if (memory.autoRecall === true) {
        const token = `${['quince', 'sorrel', 'tamarack', 'wren'][Date.now() % 4]}-${Date.now().toString(36)}`;
        const failed = (reply: Reply) => reply.error || !reply.text.trim() || ERROR_REPLY.test(reply.text);
        await navigate(page, '/c/new');
        await ensureMindStoneModel(page, testInfo);
        const told = await sendAndWaitForReply(page, `My cat is called ${token}. Please remember it.`);
        catToken = token;
        catChatFailed = failed(told);
        await attachText(testInfo, 'recall-after-change-told.txt', replyLog(told));
        const captured = failed(told) ? { chunks: [], waitedMs: 0 } : await waitForEmbeddedChunk(page, token, RECALL_CAPTURE_WAIT_MS);
        let fact = recallIndexVectors(captured.chunks.map((c) => c.chunkId)).chunks;
        let asked: Reply | undefined;
        let snapshot: Awaited<ReturnType<typeof settledIndexVectors>> | undefined;
        if (!failed(told)) {
          // The index as recall will score it: once the told turn's background indexing is done, just before asking.
          snapshot = await settledIndexVectors(page);
          await navigate(page, '/c/new');
          await ensureMindStoneModel(page, testInfo);
          asked = await sendAndWaitForReply(page, J12_RECALL_PROBE);
          await shot(page, testInfo, 'recall-after-change');
          await attachText(testInfo, 'recall-after-change.txt', replyLog(asked));
        }
        const bad = failed(told) ? told : asked && failed(asked) ? asked : undefined;
        probe = {
          error: Boolean(bad && (bad.error || ERROR_REPLY.test(bad.text))),
          errorText: bad ? (bad.errorText ?? bad.text.slice(0, 200)) : undefined,
          text: bad ? bad.text : (asked?.text ?? ''),
          fact,
          hits: asked ? recallHitsForConversation(asked.conversationId, snapshot?.chunks) : [],
        };
        // The fact's chunks as they were when recall scored them.
        if (snapshot) fact = fact.map((chunk) => snapshot!.chunks.find((c) => c.chunkId === chunk.chunkId) ?? chunk);
        probe.fact = fact;
        // How many chunks of another model recall could have scored (R3): with none, the cross-model rule isn't exercised.
        if (snapshot) probe.snapshotOther = otherModelCount(snapshot.chunks, after);
        proof.memory = {
          ...(proof.memory as object),
          recallProbe: {
            token,
            told: told.conversationId,
            asked: asked?.conversationId ?? null,
            capturedAfterMs: captured.waitedMs,
            snapshot: snapshot ? { chunks: snapshot.chunks.length, otherModel: probe.snapshotOther ?? null, settled: snapshot.settled, waitedMs: snapshot.waitedMs } : null,
            fact,
            hits: probe.hits,
            error: probe.error,
            errorText: probe.errorText ?? null,
          },
        };
      }
      // The per-turn backfill after those chats re-embeds every chunk from another model (#140): poll the index-clean
      // count (embedded chunks that aren't the new model's) until it reaches 0.
      let reembedded: { otherLeft: number; waitedMs: number } | undefined;
      if (probe) {
        const started = Date.now();
        let left = otherModelCount(recallIndexVectors().chunks, after);
        while (left > 0 && Date.now() - started < J12_REEMBED_WAIT_MS) {
          await page.waitForTimeout(3_000);
          left = otherModelCount(recallIndexVectors().chunks, after);
        }
        reembedded = { otherLeft: left, waitedMs: Date.now() - started };
        proof.memory = { ...(proof.memory as object), reembedded };
      }
      const index = recallIndexDims();
      const verdict = memoryChangeVerdict({ before: { spec: beforeSpec, dims: beforeDims, chunks: chunksBefore }, after, warned, reported, index, probe, reembedded });
      proof.memory = { ...(proof.memory as object), indexAfter: index, verdict };
      await saveProof();
      note(
        testInfo,
        `embedding ${beforeSpec} (${beforeDims ?? '?'} dims, ${chunksBefore} chunks embedded) -> ${after.spec} (${after.dims} dims); the check's index.otherModel ${reported ?? 'not reported'}; warning before Save: ${warned ? `"${warned}"` : 'none'}; ` +
          `recall after the change: ${probe ? `${probe.error || !probe.text.trim() ? 'a chat FAILED; ' : ''}the fact in ${probe.fact.length} chunk(s); ${probe.hits.length} chunk(s) recalled ${JSON.stringify(probe.hits.map((h) => [h.dims, h.model, h.recallMode ?? null]))}` : 'not run (automatic recall off)'}; ` +
          `recall index before ${JSON.stringify(indexBefore.byDims)}, after ${JSON.stringify(index.byDims)} (${index.pending} pending); ${verdict.why}`,
      );
      if (verdict.verdict === 'fail') deferred.push(verdict.why);
      if (verdict.verdict === 'pending') pendingParts.push(`the embedding-model part: ${verdict.unproven.join('; ')}`);
      for (const text of verdict.notExercised) note(testInfo, `NOT EXERCISED: ${text}`);
    });
    // Put the memory setting back at once: no later chat embeds with the changed model, and J10 recalls with the original.
    // The finally checks the index the restore left (restoredIndexReasons), after the chat below runs under it.
    const memoryBack = await putBack(['memory']);
    note(testInfo, `memory put back right after it was judged: ${memoryBack.lines.join('; ')}`);
    if (!memoryBack.ok) deferred.push(`the memory setting could not be put back: ${memoryBack.lines.join('; ')}`);

    // The learned-memory row is shown only when the model saved the cat fact (memory_save is its call): when it
    // can't be shown, that is a note and a label for the reader, never J12's verdict (PENDING or FAIL).
    const learnedRowSkipped = (why: string) => {
      note(testInfo, `learned-memory row not shown: ${why}`);
      testInfo.annotations.push({ type: 'skipped', description: `learned-memory row: ${why}` });
    };
    // What I learned (MindStone-Agent #188): the cat fact's learned memory, if the agent saved it, shows how it has been
    // used. Times used depends on the model, so the step sets three settings itself (evergreen, then a half-life twice,
    // through the gateway's admin API as the admin who owns the memory) to give the row a known field and more history
    // entries than it shows inline, then puts the settings back exactly. Not saved (memory_save
    // is the model's call), or a gateway without weighting: a note and a 'skipped' label, never faked, and J12's verdict is unchanged.
    await test.step("What I learned: the cat fact's learned memory shows how it has been used; Show history opens", async () => {
      if (!catToken) {
        learnedRowSkipped(
          'the learned-memory row: the cat fact was not told (automatic recall was off), so there is no learned memory to show',
        );
        return;
      }
      const token = catToken;
      type LearnedItemJ12 = { id: string; memoryId?: string; excerpt?: string; weights?: unknown };
      const list = await consoleApi<{ items?: LearnedItemJ12[] }>(
        page,
        'GET',
        '/api/mindstone/admin/memory/learned?limit=100',
      );
      expect(list.status, 'GET memory/learned through the Console').toBe(200);
      const item = (list.json?.items ?? []).find((i) => (i.excerpt ?? '').includes(token));
      if (!item) {
        learnedRowSkipped(
          catChatFailed
            ? `the learned-memory row: the cat chat failed (an error or no reply), so there was nothing for the agent to save`
            : `the learned-memory row: the agent did not save the cat fact (no learned memory holds ${token}); memory_save is the model's call`,
        );
        return;
      }
      if (!item.memoryId || item.weights === undefined) {
        learnedRowSkipped(
          'the learned-memory row: the gateway sends no weights on learned items (a gateway without experiential weighting)',
        );
        return;
      }
      const me = await consoleApi<{ id?: string; _id?: string }>(page, 'GET', '/api/user');
      const adminId = String(me.json?.id ?? me.json?._id ?? '');
      expect(adminId, "the admin's Console user id").not.toBe('');
      // The settings as they were, put back exactly (a restore that fails is a restore failure, like every other).
      const memoryId = item.memoryId;
      const before = (item.weights ?? {}) as { evergreen?: unknown; half_life_days?: unknown };
      const priorEvergreen = before.evergreen === true;
      const priorHalfLife =
        typeof before.half_life_days === 'number' ? before.half_life_days : null;
      const asOwner = { userId: adminId, role: 'admin' as const };
      const settings = (body: Record<string, unknown>) =>
        gatewayPostJson<{ ok?: boolean; error?: string }>(
          '/admin/memory/settings',
          { memoryId, ...body },
          asOwner,
        );
      try {
        // Three settings, three history entries: more than the row shows inline, so Show history is there to open.
        for (const body of [{ evergreen: true }, { halfLifeDays: 90 }, { halfLifeDays: 60 }]) {
          const set = await settings(body);
          expect(
            set.status,
            `POST /admin/memory/settings ${JSON.stringify(body)} as the admin who owns the memory (${set.json?.error ?? ''})`,
          ).toBe(200);
        }
        await navigate(page, '/mindstone/memory');
        const row = page.getByTestId(`ms-learn-row-${item.id}`);
        await expect(row, "What I learned shows the cat fact's row").toBeVisible({
          timeout: 30_000,
        });
        await expect(
          row.getByTestId('ms-weights-hits'),
          'the row shows how many times the memory was used',
        ).toContainText('Times used', { timeout: 30_000 });
        await expect(
          row.getByTestId('ms-weights-evergreen'),
          'the row shows the setting just made',
        ).toContainText('Marked long-lasting');
        await row.scrollIntoViewIfNeeded();
        await shot(page, testInfo, 'learned-row');
        await row.getByTestId('ms-weights-show-history').click();
        const history = row.getByTestId('ms-weights-history');
        await expect(history, "Show history opens the memory's history").toBeVisible({
          timeout: 30_000,
        });
        const entries = await history.getByTestId('ms-weights-change').count();
        expect(
          entries,
          'the history holds at least one change (the settings just made)',
        ).toBeGreaterThan(0);
        await shot(page, testInfo, 'learned-row-history');
        proof.learnedRow = { learnedId: item.id, memoryId, historyEntries: entries };
        await saveProof();
      } finally {
        // Put back exactly what was there, catching every error so the step's own failure (if any) is never masked.
        try {
          const back = await settings({ evergreen: priorEvergreen, halfLifeDays: priorHalfLife });
          if (back.status !== 200) {
            recordRestoreFailure(
              'J12',
              `the learned memory's settings could not be put back (POST ${back.status} ${back.json?.error ?? ''})`,
            );
          } else {
            const read = await gatewayJson<{
              weights?: { evergreen?: unknown; half_life_days?: unknown };
            }>(`/admin/memory/weights?id=${encodeURIComponent(memoryId)}`, asOwner);
            const now = read.json?.weights ?? {};
            const halfNow = typeof now.half_life_days === 'number' ? now.half_life_days : null;
            if ((now.evergreen === true) !== priorEvergreen || halfNow !== priorHalfLife) {
              recordRestoreFailure(
                'J12',
                `the learned memory's settings read back as evergreen ${String(now.evergreen)}, half-life ${String(halfNow)}, not ${String(priorEvergreen)}, ${String(priorHalfLife)}`,
              );
            }
          }
        } catch (error) {
          recordRestoreFailure(
            'J12',
            `the learned memory's settings could not be put back (${error instanceof Error ? error.message : String(error)})`,
          );
        }
      }
    });

    await test.step('About you: USER.md edited and saved on Settings, kept after a reload; a save with a stale etag is refused', async () => {
      const text = page.getByTestId('ms-about-text');
      await navigate(page, '/mindstone');
      await expect(text, "Settings shows the agent's USER.md as saved").toHaveValue(original.user.markdown, { timeout: 30_000 });
      const edited = `${original.user.markdown.trimEnd()}\n\n- Settings check ${marker}: the owner edited this line on Settings.\n`;
      // A second tab reads the file before the save: its own save later carries the old etag.
      const tab = await context.newPage();
      try {
        await navigate(tab, '/mindstone');
        await expect(tab.getByTestId('ms-about-text')).toHaveValue(original.user.markdown, { timeout: 30_000 });

        await text.fill(edited);
        const saved = await uiResponse(page, { method: 'PATCH', path: '/api/mindstone/admin/user' }, () => page.getByTestId('ms-about-save').click());
        const said = ((await page.getByTestId('ms-about-status').textContent().catch(() => '')) ?? '').trim();
        expect(saved.status, `Save: PATCH /api/mindstone/admin/user (the page says: "${said}")`).toBeLessThan(300);
        await expect(page.getByTestId('ms-about-status')).toHaveText('Saved. Your next chat uses it.');
        await shot(page, testInfo, 'about-saved');

        await navigate(page, '/mindstone');
        await expect(text, 'after a reload, Settings shows the saved USER.md').toHaveValue(edited, { timeout: 30_000 });
        await shot(page, testInfo, 'about-reloaded');
        const reread = await readUser();
        expect(reread.json.markdown, 'GET /admin/user returns the saved text').toBe(edited);
        expect(reread.json.etag, 'the etag changed with the file').not.toBe(original.user.etag);
        const files = promptFilesWith(marker);
        expect(files.found.filter((f) => f.endsWith('USER.md')), "the agent's USER.md on disk holds the line (it goes into every prompt)").not.toEqual([]);

        // The tab that read the file before the save: its save is refused, its text kept, and saving stays off until it reloads.
        const stale = `${original.user.markdown.trimEnd()}\n\n- Stale edit ${marker}: this must never be saved.\n`;
        await tab.getByTestId('ms-about-text').fill(stale);
        const refused = await uiResponse(tab, { method: 'PATCH', path: '/api/mindstone/admin/user' }, () => tab.getByTestId('ms-about-save').click());
        expect(refused.status, 'a save with the etag read before the other save is refused (412)').toBe(412);
        await expect(tab.getByTestId('ms-about-status'), 'the page says the file changed').toContainText('changed since this page loaded it');
        await expect(tab.getByTestId('ms-about-save'), 'saving stays off until the current file is loaded').toBeDisabled();
        await expect(tab.getByTestId('ms-about-text'), 'the typed text is kept').toHaveValue(stale);
        await shot(tab, testInfo, 'about-stale');
        expect((await readUser()).json.markdown, 'the stale save did not overwrite USER.md').toBe(edited);
        // "Load the current file" keeps the typed text and shows the file as it is now beside it (#140 review); "Use the
        // current file instead" then takes it.
        await tab.getByTestId('ms-about-reload').click();
        await expect(tab.getByTestId('ms-about-current'), '"Load the current file" shows the file as it is now').toContainText(`Settings check ${marker}`);
        await expect(tab.getByTestId('ms-about-text'), 'the typed text is still kept').toHaveValue(stale);
        await tab.getByTestId('ms-about-use-current').click();
        await expect(tab.getByTestId('ms-about-text'), '"Use the current file instead" puts the saved text in the editor').toHaveValue(edited);
      } finally {
        await tab.close();
      }
      // The gateway's own guard, through the Console's proxy: an old etag is refused, and so is no etag at all.
      const oldEtag = await consoleApi<{ error?: string }>(page, 'PATCH', `/api/mindstone/admin/user?ifMatch=${encodeURIComponent(original.user.etag)}`, { markdown: `${edited}x` });
      const noEtag = await consoleApi<{ error?: string }>(page, 'PATCH', '/api/mindstone/admin/user', { markdown: `${edited}x` });
      proof.about = { bytesBefore: Buffer.byteLength(original.user.markdown), bytesAfter: Buffer.byteLength(edited), line: `Settings check ${marker}`, oldEtag: [oldEtag.status, oldEtag.json?.error], noEtag: [noEtag.status, noEtag.json?.error] };
      await saveProof();
      note(testInfo, `USER.md: saved on Settings and kept after a reload; the stale tab's save refused (412, text kept); PATCH with the old etag ${oldEtag.status}, with none ${noEtag.status}`);
      expect(oldEtag.status, `PATCH /admin/user with the etag read before the save (${oldEtag.json?.error ?? ''})`).toBe(412);
      expect(noEtag.status, `PATCH /admin/user with no etag (${noEtag.json?.error ?? ''})`).toBe(428);
      expect((await readUser()).json.markdown, 'neither refused write changed USER.md').toBe(edited);
    });

    await test.step('Web tools (MindStone-Agent #342): the Settings switch turns them off and on again; config.tools.web agrees', async () => {
      const webOf = async () => ((await readConfig()).config as { tools?: { web?: { enabled?: boolean } } } | undefined)?.tools?.web;
      const startWeb = await webOf();
      try {
        await navigate(page, '/mindstone');
        const cardEl = page.getByTestId('ms-web');
        await expect(cardEl).toBeVisible({ timeout: 30_000 });
        // A card of its own: never a row of Your setup (the parity table above stays the steps setup has).
        await expect(yourSetup.getByTestId('ms-web')).toHaveCount(0);
        const toggle = page.getByTestId('ms-web-switch');
        if (!(await toggle.isChecked())) {
          await toggle.click();
          await expect(page.getByTestId('ms-web-result')).toHaveText('The web tools are on.', { timeout: 30_000 });
        }
        await expect(page.getByTestId('ms-web-state')).toContainText('Reading pages: any public site.');
        await toggle.click();
        await expect(page.getByTestId('ms-web-result')).toHaveText('The web tools are off. No chat can use them.', { timeout: 30_000 });
        expect((await webOf())?.enabled, 'off on Settings is off in the gateway config').toBe(false);
        // Advanced settings are on (the Access step), so turning them on again saves straight away.
        await toggle.click();
        await expect(page.getByTestId('ms-web-result')).toHaveText('The web tools are on.', { timeout: 30_000 });
        expect((await webOf())?.enabled, 'on again on Settings is on in the gateway config').toBe(true);
        proof.webTools = { start: startWeb ?? null, off: false, on: true };
      } finally {
        // Put it back as J12 found it (unset is the default, on), and read it back: a restore that throws
        // or doesn't land is recorded, never lost.
        try {
          const restored = await patchConfig('tools', { web: { enabled: startWeb?.enabled ?? null } });
          if (restored.status !== 200) recordRestoreFailure('J12', `the web tools' switch could not be put back (PATCH ${restored.status})`);
          else if ((await webOf())?.enabled !== startWeb?.enabled) recordRestoreFailure('J12', `the web tools' switch read back as ${String((await webOf())?.enabled)}, not ${String(startWeb?.enabled)}`);
        } catch (error) {
          recordRestoreFailure('J12', `the web tools' switch could not be put back (${error instanceof Error ? error.message : String(error)})`);
        }
      }
    });

    await test.step('Plan tool (MindStone-Agent #342 item 3): the Settings switch turns it off and on again, with no advanced prompt; config.tools.todo agrees', async () => {
      const todoOf = async () => ((await readConfig()).config as { tools?: { todo?: { enabled?: boolean } } } | undefined)?.tools?.todo;
      const startTodo = await todoOf();
      try {
        await navigate(page, '/mindstone');
        const toggle = page.getByTestId('ms-plan-tool-switch');
        await expect(page.getByTestId('ms-plan-tool')).toBeVisible({ timeout: 30_000 });
        if (!(await toggle.isChecked())) {
          await toggle.click();
          await expect(page.getByTestId('ms-plan-tool-result')).toContainText('The plan tool is on.', { timeout: 30_000 });
        }
        await toggle.click();
        await expect(page.getByTestId('ms-plan-tool-result')).toContainText('The plan tool is off: no chat writes a plan', { timeout: 30_000 });
        expect((await todoOf())?.enabled, 'off on Settings is off in the gateway config').toBe(false);
        await toggle.click();
        await expect(page.getByTestId('ms-plan-tool-result')).toContainText('The plan tool is on.', { timeout: 30_000 });
        expect((await todoOf())?.enabled, 'on again on Settings is on in the gateway config').toBe(true);
      } finally {
        // Put it back as J12 found it (unset is the default, on), and read it back.
        try {
          const restored = await patchConfig('tools', { todo: { enabled: startTodo?.enabled ?? null } });
          if (restored.status !== 200) recordRestoreFailure('J12', `the plan tool's switch could not be put back (PATCH ${restored.status})`);
          else if ((await todoOf())?.enabled !== startTodo?.enabled) recordRestoreFailure('J12', `the plan tool's switch read back as ${String((await todoOf())?.enabled)}, not ${String(startTodo?.enabled)}`);
        } catch (error) {
          recordRestoreFailure('J12', `the plan tool's switch could not be put back (${error instanceof Error ? error.message : String(error)})`);
        }
      }
    });

    await test.step('Plan panel (MindStone-Agent #342 item 3): a multi-step request opens a plan the chat shows; the route agrees; Clear plan removes it', async () => {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      const request =
        'Use your todo tool to write a plan for this, then do it and mark each step done, and leave the plan in place (don\'t clear it): a one-line tagline, a two-sentence blurb, and a short tweet for a made-up neighborhood coffee shop.';
      const reply = await sendAndWaitForReply(page, request);
      await attachText(testInfo, 'plan-chat.txt', `> ${request}\n\n< ${reply.text}`);
      expectAnswer(reply, 'the multi-step request');
      if (PROVIDER === 'mock') {
        // The mock route calls no tools; the plan can't be judged here.
        note(testInfo, 'plan panel: MOCK provider, not judged');
        return;
      }
      const conversationId = reply.conversationId;
      expect(conversationId, 'the reply names its conversation').toBeTruthy();
      // The card appears once the reply finishes (it reads the plan again then).
      const planCard = page.getByTestId('ms-plan');
      await expect(planCard, 'the plan card above the message box').toBeVisible({ timeout: 30_000 });
      const shownCount = await page.getByTestId('ms-plan-items').locator('li').count();
      expect(shownCount, 'the plan has steps').toBeGreaterThanOrEqual(2);
      await expect(page.getByTestId('ms-plan-summary')).toContainText(`of ${shownCount} done`);
      await shot(page, testInfo, 'plan');
      // What the card shows is the gateway's plan for this user's own conversation.
      const viaApi = await consoleApi<{ ok?: boolean; items?: Array<{ text: string; status: string }> }>(page, 'GET', `/api/mindstone-plan/conversations/${encodeURIComponent(conversationId!)}`);
      expect(viaApi.status, `GET the plan (${JSON.stringify(viaApi.json).slice(0, 200)})`).toBe(200);
      expect(viaApi.json.items?.length, 'the card and the route agree on the steps').toBe(shownCount);
      note(testInfo, `plan: ${viaApi.json.items?.map((i) => `${i.status}: ${i.text}`).join(' | ')}`);
      // A conversation that isn't there reads the same as one with no plan: an empty plan (#134).
      const missing = await consoleApi<{ ok?: boolean; items?: unknown[] }>(page, 'GET', `/api/mindstone-plan/conversations/no-such-${Date.now()}`);
      expect(missing.status, 'a conversation that does not exist').toBe(200);
      expect(missing.json.items, 'a conversation that does not exist has an empty plan').toEqual([]);
      // Clear plan removes it from the chat and from the gateway.
      await page.getByTestId('ms-plan-clear').click();
      await expect(planCard, 'Clear plan removes the card').toBeHidden({ timeout: 15_000 });
      const after = await consoleApi<{ ok?: boolean; items?: unknown[] }>(page, 'GET', `/api/mindstone-plan/conversations/${encodeURIComponent(conversationId!)}`);
      expect(after.status, 'the cleared plan is gone from the gateway').toBe(200);
      expect(after.json.items, 'the cleared plan is gone from the gateway').toEqual([]);
    });

    await test.step('enterprise sign-in placeholders: listed, marked not available, disabled, and refused by the gateway', async () => {
      const kinds = (await consoleApi<J12Kinds>(page, 'GET', '/api/mindstone/admin/models')).json.enterprise ?? [];
      const wanted = kinds.map((k) => ({ kind: k.kind, planned: (k.fields ?? []).filter((f) => f.planned).map((f) => f.label) }));
      await navigate(page, '/mindstone/providers');
      const ent = page.locator('section[aria-labelledby="ms-prov-enterprise"]');
      await expect(ent, 'the Model providers page lists the enterprise endpoints').toBeVisible({ timeout: 30_000 });
      const seen: Record<string, { label: string; marked: boolean; disabled: boolean; editable: boolean }[]> = {};
      const reasons: string[] = [];
      for (const { kind, planned } of wanted) {
        await ent.locator(`input[name="ms-prov-kind"][value="${kind}"]`).check();
        const form = page.getByTestId(`ms-ent-form-${kind}`);
        await expect(form, `the ${kind} form opens`).toBeVisible();
        const fieldset = page.getByTestId(`ms-ent-planned-${kind}`);
        const shown = (await fieldset.count()) === 1;
        seen[kind] = [];
        if (shown) {
          for (const label of await fieldset.locator('label').all()) {
            const input = label.locator('input');
            seen[kind].push({
              label: ((await label.locator('span').first().textContent()) ?? '').replace(/\s+/g, ' ').trim(),
              marked: (await label.getByText('Not available yet', { exact: true }).count()) === 1,
              disabled: await input.isDisabled(),
              editable: await input.isEditable(),
            });
          }
          await shot(page, testInfo, `enterprise-${kind}`);
        }
        // Not a sign-in choice either: the form's own "Sign in with" options never offer one.
        const choices = (await form.locator('fieldset:not([data-testid]) label').allTextContents()).map((s) => s.trim());
        for (const label of planned) {
          const field = seen[kind].find((f) => f.label.startsWith(label));
          if (!field) reasons.push(`${kind}: "${label}" (planned, per the gateway) is not shown under "Other sign-in options"`);
          else if (!field.marked || !field.disabled || field.editable) reasons.push(`${kind}: "${label}" is ${[!field.marked && 'not marked "Not available yet"', !field.disabled && 'not disabled', field.editable && 'editable'].filter(Boolean).join(', ')}`);
          if (choices.some((c) => c.startsWith(label))) reasons.push(`${kind}: "${label}" is offered as a sign-in choice`);
        }
        const extra = seen[kind].filter((f) => !planned.some((label) => f.label.startsWith(label)));
        if (extra.length) reasons.push(`${kind}: shown as planned but not planned by the gateway: ${extra.map((f) => f.label).join(', ')}`);
      }
      // #140's placeholders, by kind (when the gateway lists the kind): Entra ID for Azure, a role or access keys for Bedrock,
      // workload identity for Vertex.
      for (const [kind, label] of [['azure-openai', /Entra/i], ['bedrock', /role|access key/i], ['vertex', /workload identity/i]] as const) {
        const listedKind = wanted.find((k) => k.kind === kind);
        if (listedKind && !listedKind.planned.some((l) => label.test(l))) reasons.push(`${kind} has no planned ${label.source} sign-in option (planned: ${listedKind.planned.join(', ') || 'none'})`);
      }
      if (!wanted.some((k) => k.kind === 'azure-openai')) reasons.push('the gateway lists no azure-openai enterprise kind');
      // Model providers also adds a local provider through setup's own step (#140).
      const addLocal = await page.getByTestId('ms-prov-add-local').getAttribute('href').catch(() => null);
      if (addLocal !== '/mindstone/onboarding?change=provider&from=providers') reasons.push(`Model providers' "Add a local provider" goes to ${JSON.stringify(addLocal)}, not /mindstone/onboarding?change=provider&from=providers`);
      // The request the page never sends: a value for a planned field, which the gateway must refuse before anything is saved.
      const refused = await consoleApi<{ error?: string }>(page, 'POST', '/api/mindstone/admin/providers/enterprise/azure-openai', { entraIdentity: `uat-${marker}` });
      proof.enterprise = { wanted, seen, refused: [refused.status, refused.json?.error], reasons };
      await saveProof();
      note(testInfo, `enterprise placeholders: ${wanted.map((k) => `${k.kind}: ${k.planned.join(', ') || 'none'}`).join('; ')}; a value for one: HTTP ${refused.status} "${refused.json?.error ?? ''}"`);
      expect(reasons, 'every planned sign-in option is shown, marked "Not available yet", disabled and not a sign-in choice').toEqual([]);
      expect(refused.status, 'the gateway refuses a value for a planned sign-in option').toBe(400);
      expect(refused.json?.error ?? '', "and says it isn't available").toMatch(/isn't available yet/);
    });

    await test.step('one chat after the changes: answered, on the model chosen on Settings', async () => {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      // Under the restored memory setting: the fact the chat after the embedding change told is the chunk most tempting
      // to recall from another model, so asking for it is the restore check's evidence too (the finally judges it).
      const snapshot = restoredModel ? (await settledIndexVectors(page)).chunks : undefined;
      const reply = await sendAndWaitForReply(page, J12_RESTORED_PROBE);
      if (restoredModel) {
        restoredChat = reply.conversationId;
        restoredSnapshot = snapshot;
      }
      await attachText(testInfo, 'reply.txt', replyLog(reply));
      await shot(page, testInfo, 'chat');
      await gatewayExcerpt(testInfo, 40);
      const answered = answeredInConversation(reply.conversationId);
      const saved = (await readConfig()).config?.routing?.defaultModel;
      const reasons = modelMatchReasons({ chosen: chosenModel, saved, shown: shownModel, answered });
      proof.chat = { conversationId: reply.conversationId, chosen: chosenModel, saved, answered: answered ?? null, reasons };
      await saveProof();
      note(testInfo, `chat ${reply.conversationId}: "${reply.text.slice(0, 100)}"; the Pi session called ${answered?.provider ?? '?'}/${answered?.model ?? '?'}${answered?.modelFallbackMessage ? ` (fallback: ${answered.modelFallbackMessage})` : ''}`);
      expectAnswer(reply, 'the chat after the Settings changes');
      if (PROVIDER === 'mock') {
        testInfo.annotations.push({ type: 'mock', description: 'mock provider' }, { type: 'label', description: 'MOCK' });
        return;
      }
      expect(reasons, `the chat ran on the model chosen on Settings (${chosenModel}): the saved route, the Settings row and the Pi session agree`).toEqual([]);
    });

    expect(deferred, 'J12 checks that failed along the way (each is in the notes and logs/j12-evidence.json)').toEqual([]);
    completed = true;
    if (pendingParts.length) {
      test.fixme(
        true,
        `PENDING ${ISSUES.settingsParity}: everything else passed, but ${pendingParts.join('; ')}. ` +
          'Done when: with a second cloud model that answers, the chat after the change runs on it; with a second embedding model pulled, the ' +
          'memory step warns about the memories the old model embedded before Save, and recall after the change scores none of them.',
      );
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // Whatever happened above: the default model, the memory setting and USER.md go back to what they were (USER.md
    // absent when there was none), for J10, J11 and later runs; then, once an embedding change was about to be saved,
    // the recall index must be usable by the restored model.
    const settings = await putBack(['model', 'memory', 'user']).catch((error: Error) => ({ ok: false, lines: [`the settings could not be put back: ${error.message}`] }));
    let index: { required: boolean; ran: boolean; reasons?: string[]; why?: string } = { required: false, ran: false };
    if (restoredModel) {
      const model = restoredModel;
      index = await checkRestoredIndex(model)
        .then((reasons) => ({ required: true, ran: true, reasons }))
        .catch((error: Error) => ({ required: true, ran: false, why: error.message.split('\n')[0] }));
    }
    const restored = restoreOutcome({ settings, index });
    note(testInfo, `put back in the finally: ${restored.lines.join('; ')}`);
    proof.restore = restored;
    await saveProof().catch(() => undefined);
    if (!restored.ok) {
      // Always a restore failure, whatever J12's own verdict: the gate and the DEMO SUBSET fail on it even when J12
      // isn't counted (restore-failures.tsv), and a J12 that failed already keeps its own error, with this one added.
      recordRestoreFailure('J12', restored.failures.join('; '));
      const what = `J12 could not put things back: ${restored.failures.join('; ')}`;
      if (completed) throw new Error(what);
      throw new Error(`${failure instanceof Error ? failure.message : String(failure)} | AND ${what}`);
    }
  }
});

/**
 * J10's private-KB fact, asked in words no other step uses (J6 plants a project codename, J9 a dog's name),
 * so no other memory can answer it.
 */
const J10_ASK = 'What is the harbour lighthouse call sign? Answer with just the call sign.';
/** How long J10 waits for the page's Ingest to answer: the Console's proxy gives a private-KB ingest 4 minutes (#125). */
const J10_INGEST_TIMEOUT_MS = 270_000;

type PersonaList = { active?: string | null; personas?: { id: string; name: string; description?: string; error?: string }[] };
type LoadedPersona = {
  persona?: {
    description?: string;
    skills?: string[];
    knowledgebases?: string[];
    privateKnowledgebases?: { id: string; indexed?: boolean; entryCount?: number }[];
    active?: boolean;
  };
};

test('J10 persona builder in the Console: a skill and a private KB, saved not active, recalled only under its persona, edited', async ({}, testInfo) => {
  testInfo.setTimeout(20 * 60_000);
  const expectBuilder = process.env.UAT_EXPECT_PERSONA_BUILDER === '1';
  testInfo.annotations.push({ type: 'label', description: expectBuilder ? 'gated: UAT_EXPECT_PERSONA_BUILDER=1' : 'not gated' });
  await ensureSignedIn(page);
  const listPersonas = async () => (await consoleApi<PersonaList>(page, 'GET', '/api/mindstone/admin/personas')).json;
  const row = (id: string) => page.getByTestId(`ms-persona-${id}`);

  // Is the feature here? Positive first: the Personas page rendered its list; only then does "no Build a persona" mean something.
  await navigate(page, '/mindstone/personas');
  const listed = await consoleApi<PersonaList>(page, 'GET', '/api/mindstone/admin/personas');
  const listShown = listed.status === 200 && (await appears(page.locator('section[aria-labelledby="ms-per-list"]'), 30_000));
  const createOffered = listShown && (await appears(page.getByTestId('ms-persona-create'), 10_000));
  const probe = await probeGatewayAdmin('/admin/knowledgebases');
  await shot(page, testInfo, 'personas');
  note(testInfo, `Personas page: list ${listShown ? 'shown' : 'not shown'} (GET personas ${listed.status}); "Build a persona" ${createOffered ? 'offered' : 'absent'}; gateway GET /admin/knowledgebases ${probe.status}`);
  const decision = j10Decision({ listShown, createOffered, expectPersonaBuilder: expectBuilder, gatewayRoutes: probe.status === 200 });
  if (decision.verdict === 'pending') {
    test.fixme(
      true,
      `PENDING ${ISSUES.personaBuilder}: ${decision.why}. Not gated (set UAT_EXPECT_PERSONA_BUILDER=1 to require it). ` +
        'Done when: "Build a persona" on the Personas page builds persona A with an installed skill and a private knowledge base whose text source ' +
        "holds a per-run fact, ingested; saving leaves the active persona unchanged; under another persona a fresh chat's recall has no pkb:<A>: hit " +
        "and no fact; with A made active, a fresh chat's reply holds the fact, and its gateway transcript shows persona A answered, a pkb:<A>:<kb>: hit " +
        "in the reply's own run, and only the picked skill in A's prompt; an edit to A persists after a reload.",
    );
    return;
  }
  if (decision.verdict === 'fail') throw new Error(decision.why);

  // The real test. It needs finished setup (J2), automatic recall (a private KB is searched by recall) and an installed skill (J7).
  requireSetupDone();
  const config = await consoleApi<{ config?: { memory?: { autoRecall?: boolean } } }>(page, 'GET', '/api/mindstone/admin/config');
  if (config.json.config?.memory?.autoRecall !== true) {
    // Name the value read and where, so a cascade explains itself (#178): J9 turns recall off for its control chat
    // and J12 changes it on Settings; each puts back what it found, and records in restore-failures.tsv if it can't.
    const value = config.json.config?.memory?.autoRecall;
    throw new Error(
      `blocked: memory.autoRecall is ${value === undefined ? 'absent (on by default, #106, but the journey needs it saved as true, as J9 does)' : JSON.stringify(value)} in the gateway config ` +
        `(GET /api/mindstone/admin/config, HTTP ${config.status}, read when J10 started), so J10 can't show recall searching a private KB; ` +
        'J10 was not judged. J9 and J12 change it and put it back; if one could not, restore-failures.tsv names it.',
    );
  }
  type SkillRow = {
    id: string;
    source: string;
    error?: string;
    disabled?: boolean;
    offByDefault?: boolean;
  };
  const skillList = await consoleApi<{ skills?: SkillRow[] }>(
    page,
    'GET',
    '/api/mindstone/admin/skills',
  );
  const installed = (skillList.json.skills ?? []).filter((s) => s.source === 'installed' && !s.error).map((s) => s.id).sort();
  // The skills that are on for a persona that lists none (MindStone-Agent #462): installed, not disabled by an Admin, not
  // off by default. That is qa plus what the journey installed (J7's two) or turned on, read from the gateway's own
  // rows (a row is `disabled` when an Admin disabled it or it is off by default; `offByDefault` even while the active
  // persona brings it on, which a persona with no list doesn't).
  const onSkills = (skillList.json.skills ?? [])
    .filter(
      (s) => s.source === 'installed' && !s.error && s.disabled !== true && s.offByDefault !== true,
    )
    .map((s) => s.id)
    .sort();
  if (!onSkills.length) {
    throw new Error(
      'blocked: no skill is on to pick (qa is on by default and J7 installs two); J10 was not judged',
    );
  }
  const picked = onSkills[0];
  const globals = await consoleApi<{ knowledgebases?: { id: string; error?: string }[] }>(page, 'GET', '/api/mindstone/admin/knowledgebases');
  expect(globals.status, 'GET /api/mindstone/admin/knowledgebases (the editor lists global collections from it)').toBe(200);
  const globalKb = (globals.json.knowledgebases ?? []).find((kb) => !kb.error)?.id;
  const activeBefore = (await listPersonas()).active ?? null;
  note(
    testInfo,
    `installed skills: ${installed.join(', ')}; on: ${onSkills.join(', ')} (picked ${picked}); global KBs: ${globalKb ?? 'none on this install, so none attached'}; active persona before: ${activeBefore ?? 'none'}`,
  );

  // Fresh ids and a fact token only this run uses, so nothing earlier can match. The token shares nothing with the
  // ids (its own random part), so an id in a transcript entry can't read as the fact.
  const stamp = Date.now().toString(36);
  const A = `j10-a-${stamp}`;
  const B = `j10-b-${stamp}`;
  const KB = `j10-facts-${stamp}`;
  const token = `${['lumen', 'corvid', 'tallow', 'quill'][Date.now() % 4]}-${Math.random().toString(36).slice(2, 8).padEnd(6, '7')}`;
  const descA = 'Built by the journey test: one skill and a private knowledge base.';
  const proof: Record<string, unknown> = {
    A,
    B,
    KB,
    token,
    picked,
    installed,
    onSkills,
    globalKb: globalKb ?? null,
    activeBefore,
  };
  const saveProof = () => attachText(testInfo, 'evidence.json', JSON.stringify(proof, null, 2));
  const editor = page.getByTestId('ms-persona-editor');

  /** "Build a persona": the text, the picked skill, a global KB; Save. Leaves the editor open on the saved persona. */
  const build = async (id: string, name: string, description: string, opts: { skill?: string; globalKb?: string } = {}) => {
    await navigate(page, '/mindstone/personas');
    await page.getByTestId('ms-persona-create').click();
    await expect(editor, 'the persona editor opens').toBeVisible({ timeout: 30_000 });
    await editor.getByTestId('ms-pe-id').fill(id);
    await editor.getByTestId('ms-pe-name').fill(name);
    await editor.getByTestId('ms-pe-description').fill(description);
    await editor.getByTestId('ms-pe-markdown').fill(`# ${name}\n\nYou are ${name}, a persona built in the journey test. Answer briefly and plainly.`);
    if (opts.skill) {
      const picker = editor.getByTestId('ms-skill-picker');
      await picker.getByRole('combobox', { name: 'Add an installed skill' }).selectOption(opts.skill);
      await picker.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(picker.getByTestId(`ms-skill-picker-selected-${opts.skill}`), `the picker lists ${opts.skill}`).toBeVisible();
    }
    if (opts.globalKb) await editor.getByTestId(`ms-pe-global-kb-${opts.globalKb}`).check();
    const saved = await uiResponse(page, { method: 'POST', path: '/api/mindstone/admin/personas' }, () => editor.getByTestId('ms-pe-save').click());
    const status = editor.getByRole('status').filter({ hasText: `Saved ${id}.` });
    const shown = await appears(status, 15_000);
    const said = ((await editor.getByRole('status').allTextContents()).join(' | ') || '').trim();
    expect(saved.status, `POST /api/mindstone/admin/personas for ${id} (the editor says: "${said}")`).toBeLessThan(300);
    expect(shown, `the editor says ${id} was saved (it says: "${said}")`).toBe(true);
    await expect(status, 'the save says it is not active').toContainText("It isn't active");
  };

  /**
   * The active persona as it was before J10 (activeBefore), put back through the Console's admin API. Run in a
   * finally: a failure after a Make active must not leave A or B active for J11 (lib/persona-builder-evidence.js
   * personaRestore decides what to do, self-tested).
   */
  const restoreActivePersona = async (): Promise<{ ok: boolean; text: string }> => {
    const listed = await listPersonas();
    const plan = personaRestore({ before: activeBefore, now: listed.active ?? null, known: (listed.personas ?? []).map((p) => p.id) });
    if (plan.action === 'none') return { ok: true, text: `active persona: ${activeBefore ?? 'none'}, as before J10` };
    const config = await consoleApi<{ etag?: string }>(page, 'GET', '/api/mindstone/admin/config');
    const query = config.json.etag ? `?ifMatch=${encodeURIComponent(config.json.etag)}` : '';
    const patched = await consoleApi(page, 'PATCH', `/api/mindstone/admin/config/personas${query}`, { active: plan.active });
    const now = (await listPersonas()).active ?? null;
    const ok = patched.status < 300 && now === plan.active;
    return {
      ok,
      text: `active persona ${listed.active ?? 'none'} put back to ${plan.active ?? 'none'} (${plan.why}) in the finally: PATCH config/personas HTTP ${patched.status}; now ${now ?? 'none'}${ok ? '' : ': NOT restored'}`,
    };
  };

  let completed = false;
  /** The error that ended the step early, if one did (the finally reports a failed restore next to it). */
  let failure: unknown;
  try {
    await test.step('build persona A: the picked skill, a global KB if there is one, saved', async () => {
      await build(A, 'Northwind', descA, { skill: picked, globalKb });
      await shot(page, testInfo, 'built');
    });

    await test.step("A's private KB: created, a text source with the fact, ingested", async () => {
      const pkbs = editor.getByTestId('ms-private-kbs');
      await expect(pkbs, "once A is saved, the editor offers its own knowledge bases").toBeVisible();
      await pkbs.getByTestId('ms-pkb-new-id').fill(KB);
      const base = `/api/mindstone/admin/personas/${A}/knowledgebases`;
      const created = await uiResponse(page, { method: 'POST', path: base }, () => pkbs.getByTestId('ms-pkb-create').click());
      expect(created.status, `POST ${base}`).toBeLessThan(300);
      const kb = pkbs.getByTestId(`ms-pkb-${KB}`);
      await expect(kb).toContainText('not ingested yet');
      const ingest = kb.getByTestId(`ms-pkb-${KB}-ingest`);
      await expect(ingest, 'Ingest is disabled until the KB has a source').toBeDisabled();
      await kb.getByTestId(`ms-pkb-${KB}-text-name`).fill('harbour');
      await kb.getByTestId(`ms-pkb-${KB}-text`).fill(`The harbour lighthouse call sign is ${token}.\n`);
      const added = await uiResponse(page, { method: 'POST', path: `${base}/${KB}/sources` }, () => kb.getByTestId(`ms-pkb-${KB}-add-text`).click());
      expect(added.status, `POST ${base}/${KB}/sources (a text source)`).toBeLessThan(300);
      await expect(kb, 'the source is listed').toContainText('harbour.md');
      await expect(ingest, 'Ingest is enabled once the KB has a source').toBeEnabled();
      await shot(page, testInfo, 'private-kb');
      const ingested = await uiResponse(page, { method: 'POST', path: `${base}/${KB}/ingest`, timeoutMs: J10_INGEST_TIMEOUT_MS }, () => ingest.click());
      const said = ((await pkbs.getByRole('status').allTextContents()).join(' | ') || '').trim();
      expect(ingested.status, `POST ${base}/${KB}/ingest (the page says: "${said}")`).toBeLessThan(300);
      // The documents list in an open knowledge base has status lines of its own: pick the editor's message.
      await expect(pkbs.getByRole('status').filter({ hasText: 'Ingested:' })).toContainText(/Ingested: [1-9]\d* entries/);
      await expect(kb, 'the KB is listed as ingested').toContainText(/ingested, [1-9]\d* entries/);
      await shot(page, testInfo, 'ingested');
    });

    await test.step('saving did not make A active; the gateway has its components', async () => {
      const detail = await consoleApi<LoadedPersona>(page, 'GET', `/api/mindstone/admin/personas/${A}`);
      proof.savedA = detail.json.persona;
      await saveProof();
      const persona = detail.json.persona;
      expect(detail.status, `GET /api/mindstone/admin/personas/${A}`).toBe(200);
      expect(persona?.skills, "A's skills are the picked one").toEqual([picked]);
      expect(persona?.knowledgebases ?? [], "A's global KBs").toEqual(globalKb ? [globalKb] : []);
      expect(persona?.privateKnowledgebases?.find((kb) => kb.id === KB)?.indexed, `A's private KB ${KB} is ingested`).toBe(true);
      expect(persona?.active, 'A is not active').toBe(false);
      expect((await listPersonas()).active ?? null, 'saving A left the active persona unchanged').toBe(activeBefore);
      await editor.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(row(A)).toBeVisible();
      await expect(row(A).getByText('Active', { exact: true }), 'the list does not mark A active').toHaveCount(0);
      await shot(page, testInfo, 'not-active');
    });

    await test.step('build persona B, the control: no skills listed, no KB of its own', async () => {
      await build(B, 'Southgate', 'The journey test control persona: no skills listed, no private knowledge base.');
      await editor.getByRole('button', { name: 'Close', exact: true }).click();
      expect((await listPersonas()).active ?? null, 'saving B left the active persona unchanged').toBe(activeBefore);
    });

    /** The Personas page's Make active, then the list and the gateway agree it is active. */
    const makeActive = async (id: string) => {
      await navigate(page, '/mindstone/personas');
      await expect(row(id)).toBeVisible({ timeout: 30_000 });
      const patched = await uiResponse(page, { method: 'PATCH', path: '/api/mindstone/admin/config/personas' }, () =>
        row(id).getByRole('button', { name: 'Make active', exact: true }).click(),
      );
      expect(patched.status, `Make active ${id}: PATCH /api/mindstone/admin/config/personas`).toBeLessThan(300);
      await expect(row(id).getByText('Active', { exact: true })).toBeVisible({ timeout: 15_000 });
      expect((await listPersonas()).active, `${id} is the active persona`).toBe(id);
    };
    /** A fresh chat asking for the fact; the stored reply, and the gateway transcript's evidence for it. */
    const ask = async (name: string) => {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      const reply = await sendAndWaitForReply(page, J10_ASK);
      await shot(page, testInfo, name);
      await attachText(testInfo, `${name}.txt`, replyLog(reply));
      return { reply, turn: personaTurnForConversation(reply.conversationId, token) };
    };
    const brief = (turn: PersonaTurnEvidence) => ({
      persona: turn.personaId ?? null,
      components: turn.components ?? null,
      recallInTurn: turn.recallAt >= 0,
      hits: turn.allHits.map((h) => h.id),
      entriesWithToken: turn.withToken.map((i) => turn.outline[i]),
      outline: turn.outline,
    });

    // The negative control first, while no chat has ever held the token: under B, A's private KB must not be searched.
    const control = await test.step('isolation: under B, before any chat held the fact, no pkb hit from A and no fact', async () => {
      await makeActive(B);
      const { reply, turn } = await ask('control-chat');
      const reasons = isolationReasons(turn, { builtPersonaId: A, controlPersonaId: B });
      proof.control = { conversationId: reply.conversationId, ...brief(turn), reasons };
      await saveProof();
      note(testInfo, `control chat ${reply.conversationId} under ${B}: ${reasons.length ? `BROKEN: ${reasons.join('; ')}` : `no pkb:${A}: hit, no fact`}; reply "${reply.text.slice(0, 100)}"`);
      expectAnswer(reply, 'the control chat under B');
      expect(reply.text.toLowerCase(), "under B, the reply doesn't have A's fact").not.toContain(token);
      expect(reasons, `the gateway transcript for the control chat (${reply.conversationId})`).toEqual([]);
      return turn;
    });

    const built = await test.step("A made active: a fresh chat's reply has the fact, from A's private KB, with only A's skill", async () => {
      await makeActive(A);
      const { reply, turn } = await ask('chat');
      const reasons = builtPersonaReasons(turn, { personaId: A, kbId: KB });
      proof.built = { conversationId: reply.conversationId, ...brief(turn), reasons };
      await saveProof();
      await gatewayExcerpt(testInfo, 40);
      note(
        testInfo,
        `chat ${reply.conversationId} under ${A}: ${reasons.length ? `NOT proven: ${reasons.join('; ')}` : `persona ${turn.personaId}, recall hit ${turn.turnHits.filter((h) => h.id?.startsWith(`pkb:${A}:`)).map((h) => h.id).join(', ')}`}; ` +
          `reply "${reply.text.slice(0, 100)}"`,
      );
      expect(reply.error, `the reply is not an error: ${(reply.errorText ?? '').slice(0, 300)}`).toBe(false);
      expect(
        reasons,
        `the gateway transcript for the chat under A (${reply.conversationId}) proves the private KB supplied the fact: A answered (personaContext), ` +
          `a pkb:${A}:${KB}: hit in the reply's own recall event, no other persona's private KB, the token in no other entry`,
      ).toEqual([]);
      expect(turn.components?.globalKnowledgebases, "A's turn searched its listed global KBs (every one when it lists none)").toEqual(globalKb ? [globalKb] : 'all');
      expect(turn.components?.privateKnowledgebases, "A's turn searched its own private KBs").toBe('own');
      if (PROVIDER === 'mock') {
        // The mock route echoes; whether the reply uses the fact can't be judged. MOCK counts as not passed.
        testInfo.annotations.push({ type: 'mock', description: 'mock provider' }, { type: 'label', description: 'MOCK' });
      } else {
        expect(reply.text.toLowerCase(), `the reply under A has the fact from its private KB (${token})`).toContain(token);
        await expectOnScreen(page, token, "the fact in A's reply", { role: 'assistant', messageId: reply.messageId });
      }
      return turn;
    });

    // Only the picked skill in A's prompt, from the turn records; B (none listed) is the positive control.
    const skills = skillsVerdict({
      picked,
      installed: onSkills,
      built: built.components,
      control: control.components,
    });
    proof.skills = skills;
    await saveProof();
    note(testInfo, `skills: ${skills.reasons.length ? `NOT shown: ${skills.reasons.join('; ')}` : skills.provable ? `only ${picked} in A's prompt; ${skills.why}` : skills.why}`);
    expect(skills.reasons, `only the picked skill (${picked}) is in A's prompt (personaComponents.skillsInPrompt)`).toEqual([]);

    await test.step('isolation again: back under B after the chat under A, no pkb hit from A', async () => {
      await makeActive(B);
      const { reply, turn } = await ask('control-after');
      // A's reply is in the shared transcripts now (#125 design §2), so the fact may come back through transcript recall:
      // only the private-KB rule is judged here, and a token in the reply is noted.
      const reasons = isolationReasons(turn, { builtPersonaId: A, controlPersonaId: B, tokenMayLeak: true });
      proof.controlAfter = { conversationId: reply.conversationId, ...brief(turn), reasons };
      await saveProof();
      note(
        testInfo,
        `control chat after A (${reply.conversationId}) under ${B}: ${reasons.length ? `BROKEN: ${reasons.join('; ')}` : `no pkb:${A}: hit`}` +
          `${reply.text.toLowerCase().includes(token) ? '; the reply has the fact, through the shared transcripts, not the private KB' : '; the reply has no fact'}`,
      );
      expectAnswer(reply, 'the control chat under B, after A');
      expect(reasons, `the gateway transcript for the second control chat (${reply.conversationId})`).toEqual([]);
    });

    await test.step('edit A: a new description, saved, still there after a reload', async () => {
      const edited = `${descA} Edited ${stamp}.`;
      await navigate(page, '/mindstone/personas');
      await page.getByTestId(`ms-persona-edit-${A}`).click();
      await expect(editor.getByTestId('ms-pe-description'), 'the editor loads A').toHaveValue(descA, { timeout: 30_000 });
      await expect(editor.getByTestId(`ms-skill-picker-selected-${picked}`), 'the editor shows A\'s skill').toBeVisible();
      await editor.getByTestId('ms-pe-description').fill(edited);
      const patched = await uiResponse(page, { method: 'PATCH', path: `/api/mindstone/admin/personas/${A}` }, () => editor.getByTestId('ms-pe-save').click());
      expect(patched.status, `PATCH /api/mindstone/admin/personas/${A}`).toBeLessThan(300);
      await expect(editor.getByRole('status').filter({ hasText: /^Saved\./ }), 'the edit is saved, and A is still not active').toContainText("It isn't active");
      await shot(page, testInfo, 'edited');
      await navigate(page, '/mindstone/personas');
      await expect(row(A), 'the list shows the new description after a reload').toContainText(edited);
      await page.getByTestId(`ms-persona-edit-${A}`).click();
      await expect(editor.getByTestId('ms-pe-description'), 'the editor shows the new description after a reload').toHaveValue(edited, { timeout: 30_000 });
      await expect(editor.getByTestId(`ms-skill-picker-selected-${picked}`), 'the skill is kept').toBeVisible();
      await expect(editor.getByTestId(`ms-pkb-${KB}`), 'the private KB is kept, ingested').toContainText(/ingested, [1-9]\d* entries/);
      await shot(page, testInfo, 'reloaded');
      const reread = await consoleApi<LoadedPersona>(page, 'GET', `/api/mindstone/admin/personas/${A}`);
      proof.editedA = reread.json.persona;
      await saveProof();
      expect(reread.json.persona?.description, "the gateway has A's new description").toBe(edited);
      expect(reread.json.persona?.skills, "the edit kept A's skill").toEqual([picked]);
      expect((await listPersonas()).active, 'editing A did not make it active').toBe(B);
      await editor.getByRole('button', { name: 'Close', exact: true }).click();
    });

    // Put the active persona back as it was, through the same page (J11 and later runs shouldn't answer as B).
    await test.step('the active persona put back', async () => {
      if (activeBefore && (await listPersonas()).personas?.some((p) => p.id === activeBefore)) {
        await makeActive(activeBefore);
      } else {
        await navigate(page, '/mindstone/personas');
        await page.getByRole('button', { name: 'Use no persona', exact: true }).click();
        await expect.poll(async () => (await listPersonas()).active ?? null, { timeout: 15_000 }).toBe(null);
      }
      note(testInfo, `active persona put back to ${activeBefore ?? 'none'}`);
    });

    completed = true;
    if (!skills.provable) {
      test.fixme(
        true,
        `PENDING ${ISSUES.personaBuilder} (skills part): everything else passed, but ${skills.why}. ` +
          "Done when: with a second skill installed (J7 installs two), A's prompt holds only the picked one.",
      );
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const restored = await restoreActivePersona().catch((error: Error) => ({ ok: false, text: `the active persona could not be put back: ${error.message}` }));
    note(testInfo, restored.text);
    proof.restore = restored;
    await saveProof().catch(() => undefined);
    if (!restored.ok) {
      // Always surfaced, whatever J10's own verdict: the gate and the DEMO SUBSET fail on it even when J10 isn't counted
      // (restore-failures.tsv), and a J10 that failed already keeps its own error, with this one added.
      recordRestoreFailure('J10', restored.text);
      const what = `J10 left the wrong active persona behind: ${restored.text}`;
      if (completed) throw new Error(what);
      throw new Error(`${failure instanceof Error ? failure.message : String(failure)} | AND ${what}`);
    }
  }
});

/** The provider step's enterprise choice for Azure (the gateway names it "Azure OpenAI in Microsoft Foundry"), and its form. */
const AZURE_CHOICE = /^Azure OpenAI\b/;
const AZURE_FORM = 'ms-ent-form-azure-openai';

type UsageTotalsJ14 = { calls: number; cost: number | null; pricing: string; unpricedCalls: number };
type UsageSummaryJ14 = { scope?: string; totals?: UsageTotalsJ14; groups?: { key: string; calls: number }[] };

/** The calls figure the page shows ("1,234"), as a number. */
async function shownCalls(p: Page): Promise<number> {
  const text = ((await p.getByTestId('ms-usage-calls-total').textContent()) ?? '').trim();
  if (!/^[\d,]+$/.test(text)) throw new Error(`no calls figure on the usage page: "${text}"`);
  return Number(text.replace(/,/g, ''));
}

/** Every call figure in the page's group table (its second column). */
async function tableCalls(p: Page): Promise<number[]> {
  const cells = await p.getByTestId('ms-usage-groups').locator('tbody tr td:nth-child(2)').allTextContents();
  return cells.map((c) => Number(c.replace(/,/g, '')));
}

test('J14 usage and cost report: an admin sees everyone’s usage, a user only their own; unpriced shown as unpriced; a chat opens to its turns; CSV', async ({ browser }, testInfo) => {
  const expectUsage = process.env.UAT_EXPECT_USAGE === '1';
  testInfo.annotations.push({ type: 'label', description: expectUsage ? 'gated: UAT_EXPECT_USAGE=1' : 'not gated' });
  requireSetupDone();
  await ensureSignedIn(page, { stayIfSignedIn: true });
  await navigate(page, '/c/new');

  // The page and its route: without them (main before #323's Console half) J14 is PENDING, or FAILs with the flag.
  const scope = await consoleApi<{ scope?: string }>(page, 'GET', '/api/mindstone-usage/scope');
  // A Console without it answers 404 or its app page: either way, no scope.
  if (scope.json?.scope !== 'all' && scope.json?.scope !== 'own') {
    const why = `the Console has no usage report (GET /api/mindstone-usage/scope -> ${scope.status}, no scope)`;
    if (expectUsage) throw new Error(`${why}, and UAT_EXPECT_USAGE=1 requires it`);
    test.fixme(true, `PENDING ${ISSUES.usage}: ${why}. Not gated (set UAT_EXPECT_USAGE=1 to require it).`);
    return;
  }
  const evidence: Record<string, unknown> = { adminScope: scope.json?.scope };
  expect(scope.json?.scope, 'the admin’s usage scope').toBe('all');
  const me = await consoleApi<{ id?: string; _id?: string }>(page, 'GET', '/api/user');
  const adminId = String(me.json?.id ?? me.json?._id ?? '');
  expect(adminId, 'the admin’s Console user id').not.toBe('');
  const asAdmin = { userId: adminId, role: 'admin' as const };

  await test.step('U1: the admin opens Usage from the account menu; totals match the gateway; unpriced reads as unpriced', async () => {
    const before = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    expect(before.status, 'the gateway’s usage summary').toBe(200);
    expect(before.json.totals?.calls ?? 0, 'J4 to J12 made model calls, so the ledger has rows').toBeGreaterThan(0);
    await page.getByTestId('nav-user').click();
    await page.getByTestId('nav-usage').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Usage', exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('ms-usage-range').selectOption('all');
    await expect(page.getByTestId('ms-usage-groups')).toBeVisible({ timeout: 30_000 });
    const calls = await shownCalls(page);
    const after = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    // Background work (the memory decision and writer) can add calls while the page loads: the figure must lie between two gateway reads.
    expect(calls, 'the page’s calls, against the gateway read before it').toBeGreaterThanOrEqual(before.json.totals!.calls);
    expect(calls, 'the page’s calls, against the gateway read after it').toBeLessThanOrEqual(after.json.totals!.calls);
    const cost = (await page.getByTestId('ms-usage-cost').textContent())?.trim() ?? '';
    const pricing = after.json.totals!.pricing;
    evidence.u1 = { gatewayBefore: before.json.totals, gatewayAfter: after.json.totals, pageCalls: calls, pageCost: cost };
    expect(cost, 'a cost is never shown as $0 for calls nobody priced').not.toMatch(/^\$0(\.0+)?$/);
    if (pricing === 'unpriced') expect(cost, 'with no prices set, the cost reads Unpriced').toBe('Unpriced');
    if (pricing === 'partial') expect(cost, 'some calls priced: the figure and the unpriced calls').toMatch(/unpriced calls$/);
    if (pricing === 'unpriced' || pricing === 'partial') await expect(page.getByTestId('ms-usage-unpriced-note')).toBeVisible();
    await expect(page.getByTestId('ms-usage-view-user'), 'an admin can group by user').toBeVisible();
    await shot(page, testInfo, 'admin-usage');
  });

  await test.step('U2: weeks roll up the days: the week rows add up to the total', async () => {
    const total = await shownCalls(page);
    await page.getByTestId('ms-usage-view-week').click();
    await expect(page.getByTestId('ms-usage-groups')).toContainText('Week of', { timeout: 30_000 });
    const sum = (await tableCalls(page)).reduce((a, b) => a + b, 0);
    evidence.u2 = { total, weekSum: sum };
    expect(sum, 'the week rows’ calls add up to the page total').toBe(total);
    await shot(page, testInfo, 'weeks');
  });

  let openedChat = '';
  await test.step('U3: the most expensive chat opens to its turns and their calls, as the gateway has them', async () => {
    await page.getByTestId('ms-usage-view-conversation').click();
    // The first chat that is a link: a group with no chat (a provider Test) is named, not linked.
    const first = page.getByTestId('ms-usage-groups').locator('tbody button').first();
    await expect(first).toBeVisible({ timeout: 30_000 });
    openedChat = ((await first.textContent()) ?? '').trim();
    // Most expensive first, in the gateway's own order (cost, then tokens): the page's first chat is the
    // gateway's first for the same range (All time).
    const order = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary?groupBy=conversation&sort=cost&limit=5', asAdmin);
    const firstKey = (order.json.groups ?? []).find((g) => g.key !== null)?.key;
    expect(openedChat, 'the first chat listed is the gateway’s most expensive').toBe(firstKey);
    await first.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Chat usage', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ms-usage-chat-totals')).toBeVisible({ timeout: 30_000 });
    const gateway = await gatewayJson<{ turns?: unknown[]; other?: unknown[] }>(
      `/admin/usage/conversations/${encodeURIComponent(openedChat)}`,
      asAdmin,
    );
    expect(gateway.status, `the gateway’s usage for chat ${openedChat}`).toBe(200);
    const turns = gateway.json.turns?.length ?? 0;
    evidence.u3 = { chat: openedChat, gatewayTurns: turns, gatewayOther: gateway.json.other?.length ?? 0 };
    if (turns > 0) {
      await expect(page.getByTestId('ms-usage-turns').locator(':scope > li')).toHaveCount(turns);
      await page.getByTestId('ms-usage-turns').getByRole('button').first().click();
      const callsTable = page.getByTestId('ms-usage-calls').first();
      await expect(callsTable).toBeVisible();
      // Each call row names a task in words and a model; a reply is "Chat reply" or a "Tool round".
      await expect(callsTable).toContainText(/Chat reply|Tool round|Delegated work/);
    } else {
      await expect(page.getByTestId('ms-usage-other')).toBeVisible();
    }
    await shot(page, testInfo, 'chat');
    await page.getByRole('button', { name: 'Back to usage', exact: true }).click();
    await expect(page.getByTestId('ms-usage-groups')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('U4: the CSV export downloads the day view, one line per day, whose calls add up', async () => {
    await page.getByTestId('ms-usage-range').selectOption('all');
    await page.getByTestId('ms-usage-view-day').click();
    const before = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('button', { name: 'Export CSV', exact: true }).click(),
    ]);
    const file = path.join(LOGS, 'j14-usage.csv');
    await download.saveAs(file);
    const after = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');
    const header = lines[0] ?? '';
    // Grouped by day, the export has one line per day; the call count is in each line's calls column.
    evidence.u4 = { lines: lines.length, header, gatewayBefore: before.json.totals?.calls, gatewayAfter: after.json.totals?.calls };
    expect(header, 'the CSV header has the cost and pricing columns').toMatch(/cost_usd/);
    expect(header).toMatch(/pricing/);
    const columns = header.split(',');
    const callsAt = columns.indexOf('calls');
    expect(callsAt, 'a grouped CSV has a calls column').toBeGreaterThanOrEqual(0);
    const sum = lines.slice(1).reduce((total, line) => total + Number(line.split(',')[callsAt] ?? 0), 0);
    expect(sum, 'the CSV’s calls, against the gateway before').toBeGreaterThanOrEqual(before.json.totals!.calls);
    expect(sum, 'the CSV’s calls, against the gateway after').toBeLessThanOrEqual(after.json.totals!.calls);
  });

  await test.step('U8: the report downloads as Word and as PDF, each a real file whose call total matches the gateway', async () => {
    // MindStone-Agent #323: the same report as Word and PDF. The page is on the day view over all dates.
    const callsIn = (text: string) => Number((text ?? '').replace(/,/g, ''));
    const results: Record<string, unknown> = {};
    for (const [format, button] of [
      ['docx', 'ms-usage-export-docx'],
      ['pdf', 'ms-usage-export-pdf'],
    ] as const) {
      const before = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId(button).click()]);
      const file = path.join(LOGS, `j14-usage-report.${format}`);
      await download.saveAs(file);
      const after = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
      const bytes = fs.readFileSync(file);
      let calls = NaN;
      if (format === 'docx') {
        // A .docx is a zip; the gateway stores its entries uncompressed, so the document's text is in the bytes.
        expect(bytes.subarray(0, 4).toString('latin1'), 'the Word file is a zip').toBe('PK\u0003\u0004');
        const text = bytes.toString('utf8');
        expect(text, 'the zip has the Word document part').toContain('word/document.xml');
        // Every entry whole: read the central directory and check each stored entry's CRC (a text-mangled
        // file keeps its readable parts, but not these).
        const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        expect(end, 'the zip has its end record').toBeGreaterThan(0);
        expect(end + 22, 'the end record is whole (nothing cut off)').toBeLessThanOrEqual(bytes.length);
        expect(end + 22 + bytes.readUInt16LE(end + 20), 'the end record ends the file (nothing cut off or added)').toBe(bytes.length);
        let at = bytes.readUInt32LE(end + 16);
        for (let n = 0; n < bytes.readUInt16LE(end + 10); n += 1) {
          expect(bytes.readUInt32LE(at), 'a central directory entry where the end record says').toBe(0x02014b50);
          const size = bytes.readUInt32LE(at + 20);
          const nameLength = bytes.readUInt16LE(at + 28);
          const local = bytes.readUInt32LE(at + 42);
          const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
          const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
          expect(zlib.crc32(bytes.subarray(start, start + size)) >>> 0, `the zip entry ${name} is whole`).toBe(bytes.readUInt32LE(at + 16));
          at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
        }
        expect(text, 'the Word report has its title').toContain('Usage and cost report');
        calls = callsIn(/Model calls: <\/w:t><\/w:r><w:r><w:t xml:space="preserve">([\d,]+)</.exec(text)?.[1] ?? '');
      } else {
        const text = bytes.toString('latin1');
        expect(text.startsWith('%PDF-1.4'), 'the PDF starts as a PDF').toBe(true);
        expect(text.trimEnd().endsWith('%%EOF'), 'the PDF ends as a PDF').toBe(true);
        // Every byte where the PDF says: startxref points at the xref table, and each object where the table says.
        const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
        expect(text.slice(startxref, startxref + 4), 'startxref points at the xref table').toBe('xref');
        const entries = (/xref\n0 \d+\n([\s\S]*?)trailer/.exec(text.slice(startxref))?.[1] ?? '').trim().split('\n').slice(1);
        expect(entries.length, 'the xref table lists the objects').toBeGreaterThan(0);
        entries.forEach((entry, i) => {
          expect(text.startsWith(`${i + 1} 0 obj`, Number(entry.slice(0, 10))), `object ${i + 1} is where the xref says`).toBe(true);
        });
        // Its text is drawn from hex strings: read them back.
        const shown = [...text.matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('\n');
        expect(shown, 'the PDF report has its title').toContain('Usage and cost report');
        calls = callsIn(/Model calls: ([\d,]+)/.exec(shown)?.[1] ?? '');
      }
      results[format] = { bytes: bytes.length, calls, gatewayBefore: before.json.totals?.calls, gatewayAfter: after.json.totals?.calls };
      expect(calls, `the ${format} report's calls, against the gateway before`).toBeGreaterThanOrEqual(before.json.totals!.calls);
      expect(calls, `the ${format} report's calls, against the gateway after`).toBeLessThanOrEqual(after.json.totals!.calls);
    }
    evidence.u8 = results;
    await expect(page.getByText('The report is downloaded.')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('U5: a non-admin sees My usage: only their own chats, no user grouping, and the gateway agrees', async () => {
    const stamp = Date.now().toString(36);
    const email = `uat-usage-${stamp}@example.com`;
    const password = `Uat-${stamp}-${Math.random().toString(36).slice(2, 10)}!`;
    const made = createConsoleUser(email, 'UAT usage user', `uatusage${stamp}`, password);
    await attachText(testInfo, 'create-user.txt', made.replace(password, '<password>'));
    const userContext = await browser.newContext({ baseURL: process.env.UAT_CONSOLE_URL });
    try {
      const userPage = await userContext.newPage();
      await navigate(userPage, '/login');
      await userPage.getByLabel('Email').fill(email);
      await fillSecret(userPage.getByLabel('Password'), password);
      await userPage.getByTestId('login-button').click();
      await userPage.waitForURL(/\/c\//, { timeout: 60_000 });
      const own = await consoleApi<{ id?: string; _id?: string; role?: string }>(userPage, 'GET', '/api/user');
      const userId = String(own.json?.id ?? own.json?._id ?? '');
      expect(own.json?.role, 'the second user is not an admin').not.toBe('ADMIN');
      const userScope = await consoleApi<{ scope?: string }>(userPage, 'GET', '/api/mindstone-usage/scope');
      expect(userScope.json?.scope, 'a non-admin’s usage scope').toBe('own');

      // One chat of their own, so they have usage.
      await ensureMindStoneModel(userPage, testInfo);
      const reply = await sendAndWaitForReply(userPage, `Say hello to the usage report (${stamp}).`);
      expectAnswer(reply, 'J14 non-admin chat');
      const userChat = reply.conversationId;

      const asUser = { userId, role: 'user' as const };
      const gatewayOwn = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary?groupBy=conversation&limit=500', asUser);
      expect(gatewayOwn.json.scope, 'the gateway holds a non-admin to their own usage').toBe('own');

      await userPage.getByTestId('nav-user').click();
      await userPage.getByTestId('nav-usage').click();
      await expect(userPage.getByRole('heading', { level: 1, name: 'My usage', exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(userPage.getByTestId('ms-usage-view-user'), 'no grouping by user for a non-admin').toHaveCount(0);
      await userPage.getByTestId('ms-usage-range').selectOption('all');
      await userPage.getByTestId('ms-usage-view-conversation').click();
      await expect(userPage.getByTestId('ms-usage-groups')).toBeVisible({ timeout: 30_000 });
      const shownChats = (await userPage.getByTestId('ms-usage-groups').locator('tbody tr td:first-child').allTextContents()).map((s) => s.trim());
      const ownChats = (gatewayOwn.json.groups ?? []).map((g) => g.key);
      evidence.u5 = { userChat, shownChats, gatewayOwnChats: ownChats, adminChatOpened: openedChat };
      expect(shownChats, 'the user’s own chat is listed').toContain(userChat);
      for (const chat of shownChats) expect(ownChats, `every listed chat is the user’s own (${chat})`).toContain(chat);
      expect(shownChats, 'the admin’s chat is not listed for the user').not.toContain(openedChat);
      await shot(userPage, testInfo, 'my-usage');

      // The route refuses a non-admin's user filter, and the admin's own usage routes stay closed to them.
      const otherUser = await consoleApi(userPage, 'GET', `/api/mindstone-usage/summary?user=${encodeURIComponent(adminId)}`);
      expect(otherUser.status, 'a non-admin naming another user').toBe(403);
      const adminChat = await consoleApi(userPage, 'GET', `/api/mindstone-usage/conversations/${encodeURIComponent(openedChat)}`);
      expect(adminChat.status, 'a non-admin opening the admin’s chat usage').toBe(404);
      const adminProxy = await consoleApi(userPage, 'GET', '/api/mindstone/admin/config');
      expect(adminProxy.status, 'the MindStone admin proxy for a non-admin').toBe(403);
      evidence.u6 = { otherUser: otherUser.status, adminChat: adminChat.status, adminProxy: adminProxy.status };
    } finally {
      await userContext.close();
    }
  });

  await test.step('U7: the admin prices the most used model in the price table; the report costs it, then the price is removed', async () => {
    await navigate(page, '/mindstone/usage');
    await expect(page.getByRole('heading', { level: 1, name: 'Usage', exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('ms-usage-range').selectOption('all');
    const table = page.getByTestId('ms-prices-table');
    await expect(table).toBeVisible({ timeout: 30_000 });
    // The first row is the most used unpriced model (unpriced first, then by calls).
    const firstModel = ((await table.locator('tbody tr').first().locator('td').first().textContent()) ?? '').trim();
    expect(firstModel, 'the price table lists a model the agent used').toMatch(/^[^/\s]+\/\S+$/);
    const before = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    expect(before.json.totals?.pricing, 'no prices are set on a fresh install').toBe('unpriced');
    try {
    await page.getByTestId(`ms-prices-edit-${firstModel}`).click();
    const form = page.getByTestId('ms-prices-form');
    await form.getByLabel('Input', { exact: true }).fill('1');
    await form.getByLabel('Output', { exact: true }).fill('2');
    await form.getByLabel('Where the price is from (a price page, a contract)').fill('UAT journey price');
    await page.getByTestId('ms-prices-save').click();
    await expect(page.getByTestId('ms-prices-result')).toContainText(`Saved the price for ${firstModel}`, { timeout: 30_000 });
    const after = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    expect(['priced', 'partial'], `with ${firstModel} priced, the gateway's totals are priced or partial`).toContain(after.json.totals?.pricing);
    expect(after.json.totals?.cost ?? 0, 'and they have a cost').toBeGreaterThan(0);
    // The page's Cost follows: a dollar figure now, not Unpriced.
    await expect(page.getByTestId('ms-usage-cost')).toContainText('$', { timeout: 30_000 });
    await shot(page, testInfo, 'priced');
    evidence.u7 = { model: firstModel, before: before.json.totals?.pricing, after: after.json.totals, pageCost: await page.getByTestId('ms-usage-cost').textContent() };
    // Put it back: the price removed, the model unpriced again.
    await page.getByTestId(`ms-prices-edit-${firstModel}`).click();
    await page.getByTestId('ms-prices-remove').click();
    await expect(page.getByTestId('ms-prices-result')).toContainText(`Removed the price for ${firstModel}`, { timeout: 30_000 });
    const restored = await gatewayJson<UsageSummaryJ14>('/admin/usage/summary', asAdmin);
    expect(restored.json.totals?.pricing, 'with the price removed, unpriced again').toBe('unpriced');
    } finally {
      // Whatever happened above, the UAT price must not be left in the config: put the table back through
      // the admin API (only the entry U7 wrote), and a failure to do so fails the gate, as J10's and J12's do.
      try {
        // The price table's own route (MindStone-Agent #323), read and saved whole with its etag.
        const current = await consoleApi<{ prices?: Array<{ model?: string; source?: string }>; etag?: string }>(
          page,
          'GET',
          '/api/mindstone/admin/usage/prices',
        );
        // A table that can't be read can't be checked: say so, never pass it as clean.
        if (current.status !== 200) throw new Error(`GET usage/prices answered ${current.status}`);
        const prices = current.json?.prices ?? [];
        if (prices.some((entry) => entry.model === firstModel && entry.source === 'UAT journey price')) {
          const left = prices.filter((entry) => !(entry.model === firstModel && entry.source === 'UAT journey price'));
          const query = current.json?.etag ? `?ifMatch=${encodeURIComponent(current.json.etag)}` : '';
          const put = await consoleApi(page, 'PUT', `/api/mindstone/admin/usage/prices${query}`, { prices: left });
          if (put.status !== 200) recordRestoreFailure('J14', `the UAT price for ${firstModel} could not be removed (PUT ${put.status})`);
        }
      } catch (error) {
        recordRestoreFailure('J14', `the UAT price for ${firstModel} could not be checked: ${(error as Error).message}`);
      }
    }
  });

  await attachText(testInfo, 'evidence.json', JSON.stringify(evidence, null, 2));
  note(testInfo, `J14: ${JSON.stringify(evidence).slice(0, 600)}`);
});

/**
 * J0, the user journeys' scaffolding (MindStone-Agent #388): no product feature of its own. It proves the pieces J16
 * onward build on, on the stack install: a second USER account made and signed in (newUserAccount, as J14 U5), one
 * "(API probe)" as that account that must succeed and one that must be refused (consoleProbe and expectProbe, as J14
 * U6), with the refusal's positive control first: the same route as the Admin answers 200. Off the stack install it is PENDING (stackModeDecision, the same gate J17 onward use). With
 * UAT_SELFTEST_BREAK_SCAFFOLD=1 the refused probe is expected to answer 200, so J0 must FAIL (run-journey.sh never
 * passes such a run). Runs after J14, before J15, J11 and J16 (the worker's last test).
 */
test('J0 user-journey scaffolding: a second account signs in; one API probe as that account succeeds, one is refused', async ({ browser }, testInfo) => {
  const decision = stackModeDecision({ journey: 'J0', installMode: process.env.UAT_INSTALL });
  testInfo.annotations.push({ type: 'label', description: decision.verdict === 'run' ? 'gated: stack install' : 'not gated' });
  if (decision.verdict === 'fail') throw new Error(decision.why);
  if (decision.verdict === 'pending') {
    test.fixme(true, `PENDING ${ISSUES.userJourneys}: ${decision.why}. Done when: on the stack install, User 2 signs in and the two probes hold.`);
    return;
  }
  const broken = process.env.UAT_SELFTEST_BREAK_SCAFFOLD === '1';
  if (broken) note(testInfo, 'SELF-TEST: UAT_SELFTEST_BREAK_SCAFFOLD=1, the refused probe is expected to answer 200 on purpose; J0 must FAIL');
  // The refusal's positive control, as the Admin (the harness's own page): the route is there and answers an account
  // that is allowed, so User 2's refusal below is "not allowed", not "no such route".
  await ensureSignedIn(page, { stayIfSignedIn: true });
  // The Admin's session (the harness's shared page, which the tests after J0 use) must survive J0. It's checked after
  // each step, so a step that ends it is named; J0 fails on it rather than leaving the next test to fail as signed out.
  // Off by default (UAT_J0_SESSION_TRAIL=1 turns it on, for diagnosis only): each check renews the Admin's cookie with
  // /api/auth/refresh, which can mask the very refresh race the gate is meant to catch (console #149).
  const trail = process.env.UAT_J0_SESSION_TRAIL === '1';
  const adminSession: Array<[string, boolean]> = [];
  const checkAdmin = async (step: string) => {
    if (trail) adminSession.push([step, await hasSession(page)]);
  };
  await checkAdmin('J0 start');
  const { control } = scaffoldExpectations({ email: '', broken });
  const asAdmin = await consoleProbe(page, 'GET', control.path);
  expectProbe(asAdmin, control.expectation, 'the Admin reads the MindStone admin proxy (the positive control)');
  await checkAdmin('after the Admin positive control');
  const user2 = await newUserAccount(browser, testInfo, 'User 2');
  await checkAdmin('after User 2 signed in (own context)');
  try {
    const { allowed, refused } = scaffoldExpectations({ email: user2.email, broken });
    const own = await consoleProbe(user2.page, 'GET', allowed.path);
    expectProbe(own, allowed.expectation, 'User 2 reads their own account');
    const admin = await consoleProbe(user2.page, 'GET', refused.path);
    expectProbe(admin, refused.expectation, 'User 2 is refused the MindStone admin proxy');
    note(
      testInfo,
      `J0: Admin ${asAdmin.method} ${asAdmin.path} ${asAdmin.status} (positive control); User 2 signed in as USER; ${own.method} ${own.path} ${own.status}; ${admin.method} ${admin.path} ${admin.status}`,
    );
  } finally {
    await checkAdmin('after User 2 probes').catch(() => undefined);
    await user2.close();
  }
  await checkAdmin('after User 2 context closed');
  if (trail) note(testInfo, `J0 Admin session: ${adminSession.map(([step, ok]) => `${step} ${ok ? 'signed in' : 'SIGNED OUT'}`).join('; ')}`);
  const lost = adminSession.find(([, ok]) => !ok);
  if (lost?.[0] === 'J0 start') throw new Error('the Admin was already signed out when J0 started (/api/auth/refresh gave no token): a test before J0 ended the session');
  if (lost) throw new Error(`J0 left the Admin signed out: first lost ${lost[0]} (/api/auth/refresh gave no token); later tests would fail as not signed in`);
});

/**
 * J26 (MindStone-Agent #405 part 1): Microsoft Teams set up in the Console, against the stub Bot Connector
 * (MindStone-Agent scripts/stub-teams-server.mjs, started by run-journey.sh natively).
 * - S1 Settings: the Admin fills the Microsoft Teams card (app ID, tenant ID, client secret, owner, the stub's service
 *   URL under Advanced) and saves. (API probe) GET admin/config reads it back, the secret masked: appId, tenantId,
 *   tokenFile secrets/teams-app.secret, on, the owner allowed, the secret's value nowhere. The stub's token and OpenID
 *   metadata URLs are not on the card (they exist only for a stub): written into the gateway's config file on the host,
 *   a recorded deviation (the admin API and the proxy refuse them; J26 checks the proxy's 422).
 * - S2 Test: the card's Test passes (a real client-credentials request, to the stub's token endpoint). (API probe) the
 *   test route as a non-admin role is refused, and as the Admin it answers ok (the positive control).
 * - S3 restart: the gateway is restarted through the admin proxy (as the card asks) and the connector runs.
 * - S4 messages: the stub signs and posts three activities to /api/messages: from the allowed owner (answered: a reply
 *   reaches the stub), from someone not allowed (acknowledged, no reply, denied), and one with no token (refused 401).
 * - S5 status: (API probe) GET admin/status counts at least 2 inbound, 1 denied, 1 rejected, and the Teams card on
 *   Settings shows the gateway's numbers.
 * Afterwards the host's Teams section and stored secret are put back exactly from a snapshot taken before anything
 * changed (removed when they weren't there). Native install only; in the gate only with
 * UAT_EXPECT_TEAMS_SETUP=1; never in the DEMO SUBSET.
 */
test('J26 Microsoft Teams set up in the Console: saved on Settings, tested, a message answered, one refused, the counts shown', async ({}, testInfo) => {
  testInfo.setTimeout(15 * 60_000);
  const expectTeams = process.env.UAT_EXPECT_TEAMS_SETUP === '1';
  testInfo.annotations.push({ type: 'label', description: expectTeams ? 'gated: UAT_EXPECT_TEAMS_SETUP=1' : 'not gated' });
  const stubUrl = process.env.UAT_TEAMS_STUB_URL ?? '';
  const decision = teamsDecision({ installMode: process.env.UAT_INSTALL, flagOn: expectTeams, stubUrl });
  if (decision.verdict === 'fail') throw new Error(decision.why);
  if (decision.verdict === 'pending') {
    test.fixme(true, `PENDING ${ISSUES.teamsSetup}: ${decision.why}.`);
    return;
  }
  requireSetupDone();
  // What the gateway host sets for Teams, before anything changes, so the finally puts it back exactly (#150
  // review L4). The stub's URLs are host settings: cleared here before the card loads (a loopback service URL is
  // one the card won't save), set on the host after the card's save, and the snapshot restored at the end.
  const secret = readSecretFile('UAT_TEAMS_SECRET_FILE'); // before anything changes
  const hostSnapshot = teamsHostSnapshot();
  // An early restore that throws is recorded, as the finally's is, and the original error is kept.
  const restoreEarly = () => {
    try {
      restoreTeamsHost(hostSnapshot);
    } catch (restoreError) {
      recordRestoreFailure('J26', `the Teams section or its secret could not be put back (${restoreError instanceof Error ? restoreError.message.split('\n')[0] : String(restoreError)})`);
    }
  };
  try {
    setTeamsHostSettings({ tokenUrl: null, openIdMetadataUrl: null, allowedServiceUrls: null });
    await ensureSignedIn(page, { stayIfSignedIn: true });
    await navigate(page, '/mindstone');
  } catch (error) {
    restoreEarly();
    throw error;
  }
  const card = page.getByTestId('ms-teams');
  if (!(await appears(card, 15_000))) {
    restoreEarly();
    const why = 'no Microsoft Teams card on Settings';
    if (expectTeams) throw new Error(`${why}, and UAT_EXPECT_TEAMS_SETUP=1 requires it`);
    test.fixme(true, `PENDING ${ISSUES.teamsSetup}: ${why}. Not gated (set UAT_EXPECT_TEAMS_SETUP=1 to require it).`);
    return;
  }
  const gatewayUrl = process.env.UAT_GATEWAY_URL ?? '';
  const appId = process.env.UAT_TEAMS_APP_ID ?? '';
  const guid = () => randomUUID();
  const tenantId = guid();
  const owner = guid();
  const other = guid();
  const serviceUrl = `${stubUrl}/teams/`;
  const evidence: Record<string, unknown> = { appId, tenantId, owner, other, stubUrl };
  // What was there before J26 changed anything: the host snapshot, not a read taken after the host write.
  evidence.previous = hostSnapshot.section === undefined ? 'none' : 'a Teams section was already saved (restored exactly at the end)';
  /** Advanced settings expire after an hour: the card asks inline, as the other cards do. */
  const grantIfAsked = async (button: string) => {
    const ask = card.getByTestId('ms-teams-retry');
    if (await appears(ask, 5_000)) {
      await ask.getByLabel('Confirmation').fill(TYPED_PHRASE);
      await ask.getByRole('button', { name: button }).click();
      note(testInfo, 'J26: advanced settings asked inline, and given');
    }
  };
  /** One activity, signed by the stub as the Bot Connector and posted to the gateway; the HTTP status it got. */
  const sendActivity = async (aad: string, text: string, jwt: Record<string, unknown> = {}) => {
    const activity = {
      type: 'message',
      id: `j26-${guid()}`,
      timestamp: new Date().toISOString(),
      serviceUrl,
      channelId: 'msteams',
      from: { id: `29:${aad.slice(0, 8)}`, name: 'J26 sender', aadObjectId: aad },
      recipient: { id: `28:${appId}`, name: 'MindStone' },
      conversation: { id: `a:j26-${aad}`, conversationType: 'personal', tenantId },
      channelData: { tenant: { id: tenantId } },
      text,
    };
    const response = await fetch(`${stubUrl}/_test/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: `${gatewayUrl}/api/messages`, activity, jwt }),
      signal: AbortSignal.timeout(30_000),
    });
    return ((await response.json()) as { status?: number }).status;
  };
  type TeamsRow = { connectorId?: string; enabled?: boolean; runtime?: Record<string, unknown> };
  const teamsRow = async (): Promise<{ row?: TeamsRow; startedAt?: string }> => {
    const status = await consoleApi<{ startedAt?: string; system?: { connectors?: TeamsRow[] } }>(page, 'GET', '/api/mindstone/admin/status');
    return { row: (status.json?.system?.connectors ?? []).find((r) => r?.connectorId === 'teams'), startedAt: status.json?.startedAt };
  };

  try {
    await test.step('S1: the Admin saves the Teams card on Settings; the admin API reads it back with the secret masked', async () => {
      await card.scrollIntoViewIfNeeded();
      await card.getByTestId('ms-teams-app-id').fill(appId);
      await card.getByTestId('ms-teams-tenant-id').fill(tenantId);
      await fillSecret(card.getByTestId('ms-teams-secret'), secret);
      await card.getByTestId('ms-teams-owners').fill(owner);
      // The stub's service URL is a loopback address: not one the card saves (the gateway host sets it, below).
      await card.getByTestId('ms-teams-save').click();
      await grantIfAsked('Turn on and save');
      await expect(card.getByTestId('ms-teams-result').getByRole('status')).toHaveText(/^Teams settings saved/, { timeout: 30_000 });
      await expect(card.getByTestId('ms-teams-secret')).toHaveValue('');
      await expect(card.getByTestId('ms-teams-secret-state')).toHaveText(/A client secret is set/);
      await shot(page, testInfo, 'j26-teams-saved');
      const read = await consoleProbe(page, 'GET', '/api/mindstone/admin/config');
      expectProbe(read, { status: 200, excludes: [secret] }, 'J26 S1: the Admin reads the config back');
      const reasons = savedTeamsReasons({ json: read.json, appId, tenantId, owner, secret });
      if (reasons.length) throw new Error(`J26 S1: ${reasons.join('; ')}`);
      // The stub's own token, OpenID metadata and service URLs (loopback): host settings the admin API refuses
      // (MindStone-Agent #415 review), so set in the gateway's config.json as the host would. The gateway accepts
      // them because run-journey.sh starts it with MINDSTONE_TEAMS_ALLOW_STUB=1.
      setTeamsHostSettings({ tokenUrl: `${stubUrl}/tenant/oauth2/v2.0/token`, openIdMetadataUrl: `${stubUrl}/v1/.well-known/openidconfiguration`, allowedServiceUrls: [serviceUrl] });
      // The Console's proxy refuses the same settings too (a second layer).
      const throughConsole = await consoleApi(page, 'PATCH', '/api/mindstone/admin/config/channels', { teams: { tokenUrl: `${stubUrl}/tenant/oauth2/v2.0/token` } });
      if (throughConsole.status !== 422) throw new Error(`J26 S1: the Console proxy let a Teams token URL through (${throughConsole.status})`);
      note(testInfo, 'J26 S1: saved on the card and read back (appId, tenantId, tokenFile, owner, on; secret masked); deviation: the stub token, metadata and service URLs set in the gateway host config.json (the admin API and the Console proxy refuse them: the proxy answered 422)');
    });

    await test.step('S2: Test passes on the card; the test route refuses a non-admin role and answers the Admin', async () => {
      await navigate(page, '/mindstone');
      await card.scrollIntoViewIfNeeded();
      await card.getByTestId('ms-teams-test').click();
      await grantIfAsked('Turn on and test');
      await expect(card.getByTestId('ms-teams-test-result')).toHaveText(/^Passed/, { timeout: 60_000 });
      const refused = await gatewayProbe('/admin/connectors/teams/test', { userId: 'j26-user', role: 'user' }, { method: 'POST', body: {} });
      expectProbe(refused, { refused: true }, 'J26 S2: a non-admin role is refused the Teams test');
      const control = await gatewayProbe('/admin/connectors/teams/test', { userId: 'j26-admin', role: 'admin' }, { method: 'POST', body: {} });
      expectProbe(control, { status: 200, excludes: [secret] }, 'J26 S2: the Admin runs the Teams test (the positive control)');
      if ((control.json as { test?: { ok?: unknown } } | undefined)?.test?.ok !== true) throw new Error(`J26 S2: the Admin's test didn't pass: ${JSON.stringify(control.json).slice(0, 300)}`);
      evidence.test = { card: 'passed', refused: refused.status, control: control.status };
      await shot(page, testInfo, 'j26-teams-tested');
    });

    await test.step('S3: the gateway restarts and the Teams connector runs', async () => {
      const startedBefore = (await teamsRow()).startedAt;
      const restart = await consoleApi(page, 'POST', '/api/mindstone/admin/restart', {});
      if (restart.status !== 202) throw new Error(`J26 S3: POST admin/restart answered ${restart.status} ${JSON.stringify(restart.json).slice(0, 200)}`);
      const deadline = Date.now() + 120_000;
      let last: { row?: TeamsRow; startedAt?: string } = {};
      while (Date.now() < deadline) {
        await page.waitForTimeout(2_000);
        last = await teamsRow().catch(() => ({}));
        if (last.startedAt && last.startedAt !== startedBefore && last.row?.runtime?.state === 'running') break;
      }
      evidence.restart = { startedBefore, startedAfter: last.startedAt, state: last.row?.runtime?.state };
      if (!(last.startedAt && last.startedAt !== startedBefore)) throw new Error('J26 S3: the gateway did not come back with a new start time within 2 minutes');
      if (last.row?.runtime?.state !== 'running') throw new Error(`J26 S3: the Teams connector is ${JSON.stringify(last.row?.runtime?.state)}, not running (${String(last.row?.runtime?.lastError ?? '').slice(0, 200)})`);
    });

    await test.step('S4: the allowed owner is answered; someone not allowed is refused; a request with no token is rejected', async () => {
      const allowed = await sendActivity(owner, 'Hello from Teams. Reply with one short sentence.');
      const denied = await sendActivity(other, 'Hello, I am not on the list.');
      const noToken = await sendActivity(owner, 'no token', { omit: true });
      evidence.posted = { allowed, denied, noToken };
      if (allowed !== 200 || denied !== 200 || noToken !== 401) throw new Error(`J26 S4: /api/messages answered ${allowed} (allowed), ${denied} (not allowed), ${noToken} (no token); expected 200, 200, 401`);
      const allowedConversation = `a:j26-${owner}`;
      const deniedConversation = `a:j26-${other}`;
      const deadline = Date.now() + 5 * 60_000;
      let sent: unknown = [];
      while (Date.now() < deadline) {
        sent = ((await (await fetch(`${stubUrl}/_test/sent`)).json()) as { sent?: unknown }).sent;
        if (Array.isArray(sent) && sent.some((e) => (e as { conversationId?: string })?.conversationId === allowedConversation)) break;
        await page.waitForTimeout(3_000);
      }
      // A refused sender is dropped before any turn runs: a few seconds after the allowed reply is long enough.
      await page.waitForTimeout(5_000);
      sent = ((await (await fetch(`${stubUrl}/_test/sent`)).json()) as { sent?: unknown }).sent;
      evidence.replies = Array.isArray(sent) ? sent.map((e) => ({ conversationId: (e as { conversationId?: string })?.conversationId })) : sent;
      const reasons = repliesReasons({ sent, allowedConversation, deniedConversation });
      if (reasons.length) throw new Error(`J26 S4: ${reasons.join('; ')}`);
    });

    await test.step('S5: the admin API and the Teams card show the counts', async () => {
      await page.waitForTimeout(1_500); // refusals are written to the status at most once a second
      const status = await consoleProbe(page, 'GET', '/api/mindstone/admin/status');
      expectProbe(status, { status: 200, excludes: [secret] }, 'J26 S5: the Admin reads the status');
      const row = ((status.json as { system?: { connectors?: TeamsRow[] } } | undefined)?.system?.connectors ?? []).find((r) => r?.connectorId === 'teams');
      const reasons = statusReasons({ row, inbound: 2, denied: 1, rejected: 1 });
      evidence.status = row?.runtime;
      if (reasons.length) throw new Error(`J26 S5: ${reasons.join('; ')}`);
      await navigate(page, '/mindstone');
      await card.getByTestId('ms-teams-status').scrollIntoViewIfNeeded();
      const shown = {
        inbound: (await card.getByTestId('ms-teams-inbound').textContent()) ?? '',
        denied: (await card.getByTestId('ms-teams-denied').textContent()) ?? '',
        rejected: (await card.getByTestId('ms-teams-rejected').textContent()) ?? '',
      };
      const now = (await teamsRow()).row;
      evidence.panel = shown;
      await shot(page, testInfo, 'j26-teams-status');
      const panel = panelReasons({ shown, row: now });
      if (panel.length) throw new Error(`J26 S5: ${panel.join('; ')}`);
      note(testInfo, `J26 S5: inbound ${shown.inbound}, denied ${shown.denied}, rejected ${shown.rejected} on the card, as the gateway says`);
    });
  } finally {
    // The host's Teams section and stored secret put back exactly as they were (none: removed), so no loopback trust
    // path outlives the run. The connector J26 started keeps running until the next restart, as before.
    try {
      restoreTeamsHost(hostSnapshot);
      evidence.restore = { ok: true, section: hostSnapshot.section === undefined ? 'removed' : 'restored' };
    } catch (error) {
      evidence.restore = { ok: false };
      recordRestoreFailure('J26', `the Teams section or its secret could not be put back (${error instanceof Error ? error.message.split('\n')[0] : String(error)}); it runs after the next gateway restart`);
    }
    await attachText(testInfo, 'j26-teams-evidence.json', JSON.stringify(evidence, null, 2));
  }
});

/**
 * J27 (MindStone-Agent #407): the agent saves what the owner tells it to, in the Console. One owner message with five
 * facts, "Call me Ana." among them, saves all five in that turn; then a fact the owner typed in an earlier message of
 * the same conversation is saved on a later turn, from that message. Asserted through the Console's admin API
 * ("(API probe)": GET /api/mindstone/admin/memory/learned, the list the Memory page shows) and the conversation's
 * gateway transcript (each save's agent_memory_save event: no cap hit, `from: "earlier"`, the earlier message's id).
 * Judged by lib/agent-saves-evidence.js (self-tested in X5). Runs in both install modes; in the gate only with
 * UAT_EXPECT_MEMORY_SAVE=1 (whether the model calls memory_save is the model's call); never in the DEMO SUBSET.
 */
test('J27 the agent saves what it is told: five facts in one message, then a fact from an earlier message', async ({}, testInfo) => {
  testInfo.setTimeout(15 * 60_000);
  const expectSaves = process.env.UAT_EXPECT_MEMORY_SAVE === '1';
  testInfo.annotations.push({ type: 'label', description: expectSaves ? 'gated: UAT_EXPECT_MEMORY_SAVE=1' : 'not gated' });
  await ensureSignedIn(page);
  const token = Date.now().toString(36);
  const five = ['Call me Ana.', `I run a small bakery called Crumb-${token}.`, 'My partner is called Sam.', 'We have two cats named Fig and Olive.', 'I prefer replies in British English.'];
  const bike = `My bike is called Spoke-${token}.`;
  /** Every learned memory, page by page (the gateway answers at most 100 a page, newest first, and `next` for the rest). */
  const learned = async (what: string): Promise<Array<Record<string, unknown>>> => {
    const all: Array<Record<string, unknown>> = [];
    let before: string | undefined;
    for (let pageNo = 0; pageNo < 100; pageNo += 1) {
      const probe = await consoleProbe(page, 'GET', `/api/mindstone/admin/memory/learned?limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      expectProbe(probe, { status: 200 }, `${what}: the Admin reads the learned memories`);
      const body = probe.json as { items?: Array<Record<string, unknown>>; next?: string } | undefined;
      if (!Array.isArray(body?.items)) throw new Error(`${what}: GET memory/learned answered no items list`);
      all.push(...body.items);
      if (typeof body.next !== 'string' || !body.next || body.next === before) return all;
      before = body.next;
    }
    throw new Error(`${what}: GET memory/learned still had more pages after 100 (10,000 memories)`);
  };
  let conversation = '';

  await test.step('five facts in one message, "Call me Ana." among them, are all saved in that turn', async () => {
    await navigate(page, '/c/new');
    await ensureMindStoneModel(page, testInfo);
    const told = await sendAndWaitForReply(page, `A few things about me, please remember all of them. ${five.join(' ')}`);
    await shot(page, testInfo, 'j27-five-facts');
    expectAnswer(told, 'J27 five facts');
    conversation = told.conversationId ?? '';
    const items = await learned('after the five facts');
    const entries = agentSaveTranscript(conversation);
    const reasons = savedQuotesReasons({ items, entries, quotes: five });
    await attachText(testInfo, 'j27-five-facts.json', JSON.stringify({ conversation, reply: told.text.slice(0, 400), events: saveEvents(entries) }, null, 2));
    note(testInfo, `J27 five facts (${conversation}): ${reasons.length ? reasons.join('; ') : 'all five saved by the agent, no cap hit'}; reply "${told.text.slice(0, 120)}"`);
    if (reasons.length) throw new Error(`J27 five facts: ${reasons.join('; ')}`);
  });

  await test.step('a fact from an earlier message is saved on a later turn, from that message', async () => {
    const typed = `Don't save this one yet, just keep it in mind. ${bike}`;
    const first = await sendAndWaitForReply(page, typed);
    expectAnswer(first, 'J27 the fact told, not to be saved yet');
    // Another turn in between, so the fact is not in the message just before the ask.
    expectAnswer(await sendAndWaitForReply(page, 'What is a good bike lock for a city? One sentence.'), 'J27 the turn in between');
    // Read just before the ask: a save on either earlier turn means the ask's turn did not do it.
    const savedBeforeAsk = Boolean(itemForQuote(await learned('before the ask'), bike));
    const asked = await sendAndWaitForReply(page, 'Now please save my bike\'s name to memory, from what I told you earlier in this chat.');
    await shot(page, testInfo, 'j27-earlier');
    expectAnswer(asked, 'J27 the ask to save from earlier');
    const entries = agentSaveTranscript(conversation);
    const earlierMessageId = entries.find((e) => e.role === 'user' && typeof e.text === 'string' && e.text.includes(`Spoke-${token}`))?.id;
    const reasons = earlierSaveReasons({ items: await learned('after the ask'), entries, quote: bike, earlierMessageId, savedBeforeAsk });
    await attachText(testInfo, 'j27-earlier.json', JSON.stringify({ conversation, earlierMessageId, savedBeforeAsk, reply: asked.text.slice(0, 400), events: saveEvents(entries) }, null, 2));
    note(testInfo, `J27 from earlier: ${reasons.length ? reasons.join('; ') : `saved from the owner's earlier message ${earlierMessageId}`}; reply "${asked.text.slice(0, 120)}"`);
    if (reasons.length) throw new Error(`J27 from earlier: ${reasons.join('; ')}`);
  });
});

test('J15 shell tools: the Admin turns them on in Settings, and the agent runs a command', async ({}, testInfo) => {
  testInfo.setTimeout(10 * 60_000);
  const expectShell = process.env.UAT_EXPECT_SHELL_TOOLS === '1';
  testInfo.annotations.push({ type: 'label', description: expectShell ? 'gated: UAT_EXPECT_SHELL_TOOLS=1' : 'not gated' });
  requireSetupDone();
  await ensureSignedIn(page, { stayIfSignedIn: true });
  await navigate(page, '/mindstone');

  // The gateway's route and the Settings card: without them (a MindStone-Agent or Console before shell tools)
  // J15 is PENDING, or FAILs with the flag.
  type Shell = { mode?: string; sandbox?: { available?: boolean } };
  const before = await consoleApi<Shell>(page, 'GET', '/api/mindstone/admin/tools/shell');
  const card = page.getByTestId('ms-shell-tools');
  const hasCard = await appears(card, 15_000);
  if (before.status !== 200 || typeof before.json?.mode !== 'string' || !hasCard) {
    const why = `no shell tools setting (GET tools/shell -> ${before.status}; card on Settings: ${hasCard ? 'yes' : 'no'})`;
    if (expectShell) throw new Error(`${why}, and UAT_EXPECT_SHELL_TOOLS=1 requires it`);
    test.fixme(true, `PENDING ${ISSUES.shellTools}: ${why}. Not gated (set UAT_EXPECT_SHELL_TOOLS=1 to require it).`);
    return;
  }
  const previous = before.json.mode;
  // The stack ships the sandbox, so the recommended choice is the one to drive; a gateway without one
  // (a native install) is driven on the server instead.
  const choice = before.json.sandbox?.available === true ? 'sandbox' : 'server';
  note(testInfo, `shell tools before: ${previous}; driving: ${choice}`);
  const evidence: Record<string, unknown> = { previous, choice };
  // Advanced settings, as J15 found them: put back at the end (after the shell mode, whose PUT needs them).
  const advancedOn = async () => {
    const r = await consoleApi<{ permissions?: { advancedSettings?: boolean } }>(
      page,
      'GET',
      '/api/mindstone/admin/permissions',
    );
    return r.json?.permissions?.advancedSettings === true;
  };
  const advancedBefore = await advancedOn();
  evidence.advancedBefore = advancedBefore;
  try {
    await test.step('S0 (#178): with advanced settings off, the gateway refuses a change and the card shows the choices locked, with the reason', async () => {
      // Earlier steps leave advanced settings on (they last an hour), so J15 turns them off to see the lock either way.
      if (advancedBefore) {
        const off = await consoleApi<{ error?: string }>(
          page,
          'POST',
          '/api/mindstone/admin/permissions/advanced',
          { enabled: false },
        );
        expect(
          off.status,
          `turning advanced settings off for the check (${off.json?.error ?? ''})`,
        ).toBe(200);
      }
      expect(await advancedOn(), 'advanced settings are off for the check').toBe(false);
      // The lock is the gateway's own rule: a change is refused for advanced settings, whatever the mode. The
      // same mode is sent, so a wrong acceptance changes nothing. A setting edited by hand ("custom") can't be
      // sent, so it isn't probed here; S1 replaces it anyway, and the finally reports that it can't be put
      // back. The refusal is proven on every other run, where the mode is off, sandbox or server.
      if (['off', 'sandbox', 'server'].includes(previous)) {
        const refused = await consoleApi<{ code?: string; errors?: { path?: string }[] }>(
          page,
          'PUT',
          '/api/mindstone/admin/tools/shell',
          { mode: previous },
        );
        evidence.refusedWhileOff = { status: refused.status, code: refused.json?.code };
        expect(refused.status, 'PUT tools/shell is refused while advanced settings are off').toBe(
          403,
        );
        expect(
          refused.json?.errors?.some((e) => e.path === 'tools.shell'),
          'the refusal names tools.shell',
        ).toBe(true);
      } else {
        evidence.refusedWhileOff = {
          skipped: `the previous setting was ${previous} (edited by hand): any PUT would replace it`,
        };
      }
      await navigate(page, '/mindstone');
      await card.scrollIntoViewIfNeeded();
      const locked = card.getByTestId('ms-shell-tools-locked');
      await expect(locked).toBeVisible({ timeout: 30_000 });
      await expect(locked).toContainText('Locked while advanced settings are off.');
      for (const mode of ['off', 'sandbox', 'server']) {
        const radio = page.getByTestId(`ms-shell-mode-${mode}`);
        await expect(radio, `${mode} is locked`).toBeDisabled();
        await expect(radio, `${mode} says why`).toHaveAccessibleDescription(
          'Locked while advanced settings are off.',
        );
      }
      await shot(page, testInfo, 'shell-tools-locked');
      // Turned on in place, from the card: the choices unlock without leaving it.
      await card.getByRole('button', { name: 'Turn on advanced settings', exact: true }).click();
      const unlock = card.getByTestId('ms-shell-tools-unlock-form');
      await unlock.getByLabel('Confirmation').fill(TYPED_PHRASE);
      await unlock.getByRole('button', { name: 'Turn on', exact: true }).click();
      await expect(locked).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId(`ms-shell-mode-${choice}`)).toBeEnabled();
      expect(await advancedOn(), 'advanced settings are on after the card turned them on').toBe(
        true,
      );
      const refusedStatus = (evidence.refusedWhileOff as { status?: number } | undefined)?.status;
      note(
        testInfo,
        `J15: locked with advanced settings off (PUT refused ${refusedStatus ?? 'not sent'}), turned on from the card`,
      );
    });

    await test.step(`S1: the Admin picks ${choice === 'sandbox' ? 'In the sandbox' : 'On the server'} on Settings`, async () => {
      await card.scrollIntoViewIfNeeded();
      await page.getByTestId(`ms-shell-mode-${choice}`).check();
      if (choice === 'server') await page.getByTestId('ms-shell-server-confirm').click();
      const ask = page.getByTestId('ms-shell-tools-advanced');
      if (await appears(ask, 5_000)) {
        // Advanced settings expire after an hour: the card asks inline, as the Approvals page does.
        await ask.getByLabel('Confirmation').fill(TYPED_PHRASE);
        await ask.getByRole('button', { name: 'Turn on and save', exact: true }).click();
        note(testInfo, 'advanced settings asked inline, and given');
      }
      await expect(card.getByRole('status')).toHaveText(/^Shell tools are on/, { timeout: 30_000 });
      const after = await consoleApi<Shell>(page, 'GET', '/api/mindstone/admin/tools/shell');
      evidence.after = after.json;
      expect(after.json?.mode, 'the gateway reads the mode the Admin picked').toBe(choice);
      await shot(page, testInfo, 'shell-tools-on');
    });

    await test.step('S2: in a new chat, the agent runs a command and reports its output', async () => {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      // A value the model can't produce without running the command: the first 16 hex digits of a sha256.
      const nonce = `j15-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const want = createHash('sha256').update(nonce).digest('hex').slice(0, 16);
      const prompt =
        `Use your bash tool to run this exact command, then reply with only what it prints: ` +
        `printf '%s' '${nonce}' | sha256sum | cut -c1-16`;
      const reply = await sendAndWaitForReply(page, prompt);
      evidence.nonce = nonce;
      evidence.want = want;
      evidence.reply = reply.text.slice(0, 2000);
      await attachText(testInfo, 'shell-reply.txt', reply.text);
      await shot(page, testInfo, 'shell-reply');
      // What the gateway recorded for this turn, read before the verdict so a miss names its cause in the row:
      // (a) no bash call (the model answered on its own), (b) the tool ran but the reply lacks the value (quoting the command and its output), or
      // (c) the tool was refused or errored. The call and its result go to logs/j15-tool-call.json. It never
      // softens the verdict: anything but the command's value in the reply FAILs.
      const turn = await shellTurnEvidence(reply.conversationId, nonce, want, reply.text);
      evidence.turn = { kind: turn.kind, why: turn.why };
      await attachText(testInfo, 'tool-call.json', JSON.stringify({ nonce, want, reply: reply.text.slice(0, 2000), ...turn }, null, 2));
      note(testInfo, `J15 turn: ${turn.why}`);
      expect(reply.text, `the reply has the command's output (${want}), which only running it gives; the turn: ${turn.why}`).toContain(want);
      note(testInfo, `the agent ran the command: the reply has ${want}`);
    });
  } finally {
    // Put back only what J15 changed, from what is true now (lib/shell-restore.js, self-tested in X5): the mode
    // when it differs from what J15 found, under a grant if advanced settings are off (the PUT needs them), then
    // advanced settings as J15 found them. A J15 that failed in S0 changed no mode, so nothing is PUT and no
    // restore failure is recorded for it; advanced settings S0 turned off go back on.
    const now = await consoleApi<Shell>(page, 'GET', '/api/mindstone/admin/tools/shell');
    const modeNow = now.status === 200 && typeof now.json?.mode === 'string' ? now.json.mode : undefined;
    const plan = j15RestorePlan({ previous, advancedBefore, advancedNow: await advancedOn(), modeNow });
    const done: Record<string, unknown>[] = [];
    for (const action of plan) {
      if (action.do === 'grant' || action.do === 'revoke') {
        const enabled = action.do === 'grant';
        const r = await consoleApi<{ error?: string }>(
          page,
          'POST',
          '/api/mindstone/admin/permissions/advanced',
          enabled ? { enabled, confirm: TYPED_PHRASE } : { enabled },
        );
        const ok = (await advancedOn()) === enabled;
        done.push({ ...action, status: r.status, ok });
        if (!ok)
          recordRestoreFailure(
            'J15',
            `advanced settings left ${enabled ? 'off' : 'on'} (POST permissions/advanced -> ${r.status}); ${action.why}`,
          );
      } else if (action.do === 'put') {
        const r = await consoleApi<Shell>(page, 'PUT', '/api/mindstone/admin/tools/shell', {
          mode: action.mode,
        });
        const ok = r.status === 200 && r.json?.mode === action.mode;
        done.push({ ...action, status: r.status, ok });
        if (!ok)
          recordRestoreFailure(
            'J15',
            `shell tools left at ${modeNow ?? 'an unread setting'} (PUT tools/shell -> ${r.status}, mode ${r.json?.mode}; was ${previous})`,
          );
      } else {
        done.push(action);
        recordRestoreFailure('J15', action.what);
      }
    }
    evidence.restore = { modeNow, plan: done };
    await attachText(testInfo, 'shell-tools-evidence.json', JSON.stringify(evidence, null, 2));
  }
});

test('J11 enterprise endpoint (Azure OpenAI in Microsoft Foundry): saved, tested and chatted through in the UI', async ({}, testInfo) => {
  testInfo.setTimeout(12 * 60_000);
  const expectEnterprise = process.env.UAT_EXPECT_ENTERPRISE === '1';
  testInfo.annotations.push({ type: 'label', description: expectEnterprise ? 'gated: UAT_EXPECT_ENTERPRISE=1' : 'not gated' });
  await ensureSignedIn(page);

  // What J11 changes, as it was before: the default route (the Model step saves the stub's deployment), the registered
  // providers (Save endpoint adds enterprise-azure), the stored secrets (Save endpoint stores the key as
  // enterprise-azure.<field>) and advanced settings (turned on with the phrase if they're off). The finally puts each
  // back, the way J12 does, so J16 and later journeys run on the install as J11 found it (console #166).
  // Every read throws unless it answered 200: a failed read must not pass for "no route", "no endpoint" or "off".
  const readJ11Config = async () => {
    const r = await consoleApi<{ config?: { routing?: { defaultModel?: string } }; etag?: string }>(page, 'GET', '/api/mindstone/admin/config');
    if (r.status !== 200) throw new Error(`GET /api/mindstone/admin/config answered HTTP ${r.status}`);
    return r.json;
  };
  const registeredIds = async () => {
    const r = await consoleApi<{ registered?: { providerId: string }[] }>(page, 'GET', '/api/mindstone/admin/models');
    if (r.status !== 200) throw new Error(`GET /api/mindstone/admin/models answered HTTP ${r.status}`);
    return (r.json?.registered ?? []).map((p) => p.providerId);
  };
  // Through the Console's proxy, as the Secrets page lists and removes them.
  const stubSecrets = async () => {
    const r = await consoleApi<{ secrets?: { name?: string }[] }>(page, 'GET', '/api/mindstone/admin/secrets');
    if (r.status !== 200) throw new Error(`GET /api/mindstone/admin/secrets answered HTTP ${r.status}`);
    return (r.json?.secrets ?? []).map((x) => String(x.name ?? '')).filter((name) => name.startsWith('enterprise-azure.'));
  };
  const advancedOn = async () => {
    const r = await consoleApi<{ permissions?: { advancedSettings?: boolean } }>(page, 'GET', '/api/mindstone/admin/permissions');
    if (r.status !== 200) throw new Error(`GET /api/mindstone/admin/permissions answered HTTP ${r.status}`);
    return r.json?.permissions?.advancedSettings === true;
  };
  const originalModel = (await readJ11Config()).config?.routing?.defaultModel;
  const hadEndpoint = (await registeredIds()).includes('enterprise-azure');
  const secretsBefore = await stubSecrets();
  const advancedBefore = await advancedOn();
  note(
    testInfo,
    `before J11's changes: routing.defaultModel ${originalModel}; enterprise-azure ${hadEndpoint ? 'already registered' : 'not registered'}; ` +
      `stored enterprise-azure secrets: ${secretsBefore.join(', ') || 'none'}; advanced settings ${advancedBefore ? 'on' : 'off'}`,
  );
  /** The error that ended J11 early, if one did (a failed put-back is reported next to it). */
  let failure: unknown;
  // What J11 may have changed, each set just before the click that can change it, so the finally reads and puts back
  // only those: a J11 that changed nothing (a PENDING before Save endpoint, with advanced settings already on) makes
  // no put-back reads, and a read that fails then can't be charged to it as a restore failure.
  const touched = { advanced: false, endpoint: false };
  try {
    // Guided setup again, from the settings page's own link, through Access (turned on with the phrase if it's off).
    await test.step('guided setup, from the settings page', async () => {
      await navigate(page, '/mindstone');
      await expect(page.getByRole('heading', { name: 'MindStone settings' })).toBeVisible();
      await page.locator('section[aria-labelledby="ms-onboarding"] a[href="/mindstone/onboarding"]').first().click();
      await expect(page).toHaveURL(/\/mindstone\/onboarding$/);
      const access = await page.waitForFunction(
        () => {
          const card = document.querySelector('section[aria-labelledby="ms-onb-access"]');
          if (!card) return undefined;
          const hasInput = Boolean(card.querySelector('input[aria-label="Confirmation"]'));
          const hasNext = Array.from(card.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Next');
          return hasInput || hasNext ? { hasInput, hasNext } : undefined;
        },
        undefined,
        { timeout: 30_000 },
      );
      const state = (await access.jsonValue()) as { hasInput: boolean; hasNext: boolean };
      if (state.hasNext) {
        note(testInfo, 'advanced settings already on: Next');
        await page.locator('section[aria-labelledby="ms-onb-access"]').getByRole('button', { name: 'Next', exact: true }).click();
      } else {
        note(testInfo, 'advanced settings off: typed the phrase and turned them on');
        touched.advanced = true;
        await page.getByRole('textbox', { name: 'Confirmation' }).fill(TYPED_PHRASE);
        await page.getByRole('button', { name: 'Turn on', exact: true }).click();
      }
      await expect(page.getByRole('heading', { name: 'Connect a model provider' })).toBeVisible();
    });

    // Is the feature here? Positive first: the provider step rendered its choices; only then does "no Azure choice" mean something.
    const provider = page.locator('section[aria-labelledby="ms-onb-provider"]');
    await expect(provider.getByRole('radio').first(), 'the provider step lists its choices').toBeVisible({ timeout: 30_000 });
    const choices = (await provider.locator('label:has(input[type="radio"])').allTextContents()).map((s) => s.trim());
    const azure = provider.getByRole('radio', { name: AZURE_CHOICE });
    const kindOffered = (await azure.count()) > 0;
    if (kindOffered) await azure.first().check();
    const formPresent = await appears(page.getByTestId(AZURE_FORM), kindOffered ? 10_000 : 1_000);
    await shot(page, testInfo, 'provider');
    const listed = await consoleApi<{ enterprise?: { kind: string }[] }>(page, 'GET', '/api/mindstone/admin/models');
    const gatewayKinds = (listed.json?.enterprise ?? []).map((k) => k.kind);
    note(testInfo, `provider step: ${choices.join(', ')}; the gateway lists enterprise kinds: ${gatewayKinds.join(', ') || 'none'}`);
    const decision = j11Decision({ kindOffered, formPresent, expectEnterprise, gatewayOffers: gatewayKinds.includes('azure-openai') });
    if (decision.verdict === 'pending') {
      test.fixme(
        true,
        `PENDING ${ISSUES.enterprise}: ${decision.why}. Not gated (set UAT_EXPECT_ENTERPRISE=1 to require it). ` +
          'Done when: the provider step (and settings) offer Azure OpenAI in Microsoft Foundry with a form (Endpoint, Deployment names, API key, Save endpoint); ' +
          "saving it against the harness's stub Azure endpoint shows the setup's Test, whose result (ms-ent-test-result) is a success with the stub's token, " +
          'and the stub logged an authenticated POST <endpoint>/responses?api-version=v1 (the key in api-key); choosing its deployment as the model makes ' +
          "a chat's reply come from the stub (its token on screen, the chat's own message in the stub's log); and no gateway credential ever reaches the endpoint.",
      );
      return;
    }
    if (decision.verdict === 'fail') throw new Error(decision.why);

    // The real test. It needs finished setup (J2) and the stub run-journey.sh started.
    requireSetupDone();
    const stub = enterpriseStub();
    if (!stub) throw new Error('no stub Azure endpoint: run J11 through run-journey.sh (UAT_ENT_STUB_URL, UAT_ENT_TOKEN, UAT_ENT_KEY_FILE, UAT_ENT_STUB_LOG)');
    expect(await stubHealth(stub.url), 'the stub Azure endpoint answers its health route').toBe(200);
    const model = `enterprise-azure/${stub.deployment}`;
    const proofs: Record<string, unknown> = {};
    /** The last check on every path that doesn't FAIL: nothing in the stub's whole log leaked, including after the last proof. */
    const expectNoLeaks = async (when: string) => {
      const leaks = stubLeakReasons(stub.log);
      proofs.finalLeakCheck = { when, leaks };
      await attachText(testInfo, 'stub-proof.json', JSON.stringify(proofs, null, 2));
      expect(leaks, `${when}: no request in the stub's whole log carried a gateway credential, or the key outside api-key`).toEqual([]);
    };

    await test.step('save the endpoint: Endpoint, Deployment names, API key (the fake per-run key)', async () => {
      const form = page.getByTestId(AZURE_FORM);
      await form.getByLabel(/^Endpoint/).fill(stub.endpoint);
      await form.getByLabel(/^Deployment names/).fill(stub.deployment);
      const keyInput = form.getByLabel(/^API key/);
      await fillSecret(keyInput, readSecretFile('UAT_ENT_KEY_FILE'));
      // The screenshot must show dots, not the key.
      await expect(keyInput, 'the API key field is a password field (masked in the screenshot)').toHaveAttribute('type', 'password');
      await shot(page, testInfo, 'form');
      // Save endpoint registers the endpoint and stores its key; every later change (the Model step's route) follows it.
      touched.endpoint = true;
      await form.getByRole('button', { name: 'Save endpoint', exact: true }).click();
      const done = page.getByTestId('ms-onb-enterprise-done');
      const saved = await appears(done, 60_000);
      const status = ((await page.getByRole('status').first().textContent().catch(() => '')) ?? '').trim();
      await shot(page, testInfo, 'saved');
      expect(saved, `the endpoint was saved (ms-onb-enterprise-done); the page says: "${status}"`).toBe(true);
      note(testInfo, `saved: "${status}"`);
    });

    await test.step("Test: a success with the stub's token, and the stub saw the authenticated call", async () => {
      const done = page.getByTestId('ms-onb-enterprise-done');
      const since = Date.now();
      await done.getByRole('button', { name: 'Test', exact: true }).click();
      const result = page.getByTestId('ms-ent-test-result');
      await expect(result).toBeVisible({ timeout: 120_000 });
      const text = ((await result.textContent()) ?? '').trim();
      await shot(page, testInfo, 'test-result');
      note(testInfo, `Test: "${text}"`);
      expect(text, 'the Test result is a success ("<model> answered in N ms: <reply>")').toMatch(/ answered in \d+ ms: /);
      expect(text, "the Test's reply is the stub's (its per-run token)").toContain(stub.token);
      // UI text alone is not proof: the stub must have answered an authenticated Responses API call, and the
      // request number the result shows must be that logged request.
      const requestN = Number(text.match(/\(request #(\d+)/)?.[1] ?? NaN);
      expect(requestN, 'the Test result names the stub request that answered it ("request #<n>")').toBeGreaterThan(0);
      const proof = await waitForStubProof(page, stub.log, { sinceMs: since, requestN });
      proofs.test = { matched: proof.matched, sinceTheClick: proof.recent, reasons: proof.reasons };
      expect(proof.reasons, 'the stub logged the Test: an authenticated POST <endpoint>/responses?api-version=v1, streamed, answered with the token').toEqual([]);
      note(testInfo, `stub: Test call #${proof.matched?.n} ${proof.matched?.method} ${proof.matched?.path}?api-version=${proof.matched?.apiVersion}, key ok`);
    });

    // The enterprise model for chat: the chat's model menu lists agents, not provider models, so the model the agent
    // chats with is chosen where the UI chooses it, guided setup's Model step (saved as the route's default model).
    const offered = await test.step('choose its deployment as the model (guided setup, Model step)', async () => {
      await page.getByTestId('ms-onb-enterprise-done').getByRole('button', { name: 'Save and continue', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Choose the model' })).toBeVisible();
      const select = page.getByRole('combobox', { name: 'Choose the model' });
      const values = (await select.count())
        ? await select.locator('option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter(Boolean))
        : [];
      await attachText(testInfo, 'model-options.txt', values.join('\n'));
      const wanted = values.find((v) => v === model) ?? '';
      await shot(page, testInfo, 'model');
      if (!wanted) return { values };
      await select.selectOption(wanted);
      await page.getByRole('button', { name: 'Save and continue', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Choose a base persona' }), 'the model was saved (setup moved on)').toBeVisible({ timeout: 30_000 });
      const config = await consoleApi<{ config?: { routing?: { mode?: string; defaultModel?: string } } }>(page, 'GET', '/api/mindstone/admin/config');
      const routing = config.json.config?.routing ?? {};
      note(testInfo, `routing: ${routing.mode} ${routing.defaultModel}`);
      expect(routing.defaultModel, 'the chosen deployment is the default route').toBe(model);
      return { values, chosen: wanted };
    });
    if (!offered.chosen) {
      await expectNoLeaks('before the chat part goes PENDING');
      test.fixme(
        true,
        `PENDING ${ISSUES.enterprise} (chat part): the endpoint was saved and its Test proved against the stub, but the Model step doesn't offer ${model} ` +
          `(it offers: ${offered.values.join(', ') || 'nothing'}), so a chat can't be pointed at it from the UI. ` +
          `Done when: the Model step lists ${model}, and a chat after choosing it is answered by the stub.`,
      );
      return;
    }

    await test.step("a chat is answered through the endpoint: the stub's token on screen, the chat's message in the stub's log", async () => {
      await navigate(page, '/c/new');
      await ensureMindStoneModel(page, testInfo);
      // The stub echoes a [nonce:<value>] marker's value, and its own request number, in its reply.
      const nonce = `ent-${Date.now().toString(36)}`;
      const since = Date.now();
      const reply = await sendAndWaitForReply(page, `Enterprise endpoint check [nonce:${nonce}]: please reply in one short sentence.`);
      await attachText(testInfo, 'reply.txt', replyLog(reply));
      await shot(page, testInfo, 'chat-reply');
      await gatewayExcerpt(testInfo, 40);
      // Everything that says where the reply came from, gathered before any assertion, so a failure names it:
      // the stub's log (did the chat reach it?) and the gateway transcript (which provider and model Pi called).
      const requestN = Number(reply.text.match(/\(request #(\d+)/)?.[1] ?? NaN);
      const proof = await waitForStubProof(page, stub.log, { sinceMs: since, nonce, requestN: requestN > 0 ? requestN : undefined });
      const answered = answeredBy(reply.text);
      const calledBy = `${answered?.provider ?? '?'}/${answered?.model ?? '?'}${answered?.modelFallbackMessage ? ` (fallback: ${answered.modelFallbackMessage})` : ''}`;
      proofs.chat = { nonce, matched: proof.matched, sinceTheMessage: proof.recent, reasons: proof.reasons, answeredBy: answered ?? { found: false } };
      await attachText(testInfo, 'stub-proof.json', JSON.stringify(proofs, null, 2));
      note(
        testInfo,
        `chat ${reply.conversationId}: "${reply.text.slice(0, 120)}"; the stub ${proof.matched ? `answered it (call #${proof.matched.n})` : 'got no request for it'}; ` +
          `the Pi session called ${calledBy}`,
      );
      const where = `the saved route is ${model}; the Pi session called ${calledBy}; the stub: ${proof.reasons.join('; ') || 'answered it'}`;
      expectAnswer(reply, 'the chat through the enterprise endpoint');
      expect(proof.reasons, `the stub logged the chat: an authenticated, streamed POST <endpoint>/responses?api-version=v1 carrying the chat's own message (${where})`).toEqual([]);
      expect(reply.text, `the reply is the stub's, with its per-run token (${where})`).toContain(stub.token);
      expect(
        reply.text,
        "the reply is the stub's answer to this exact request: the logged request's number and the chat's own nonce",
      ).toContain(`request #${proof.matched?.n}, nonce ${nonce}`);
      await expectOnScreen(page, stub.token, "the stub's token in the reply", { role: 'assistant', messageId: reply.messageId });
      await expectOnScreen(page, nonce, "the chat's nonce, echoed by the stub, in the reply", { role: 'assistant', messageId: reply.messageId });
    });

    await test.step('settings: the Model providers page lists it', async () => {
      await navigate(page, '/mindstone');
      await page.locator('section[aria-labelledby="ms-onboarding"]').getByRole('link', { name: 'Model providers' }).click();
      await expect(page).toHaveURL(/\/mindstone\/providers$/);
      await expect(page.getByTestId('ms-provider-enterprise-azure'), 'the Model providers page lists enterprise-azure').toBeVisible({ timeout: 30_000 });
      await shot(page, testInfo, 'providers');
    });
    await expectNoLeaks('at the end of J11');
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // After a FAIL, a PENDING or a pass: the route first, then the endpoint J11 added, which can only go once nothing
    // routes to it (one registered before J11 stays, recorded as a restore failure: its earlier endpoint and key can't be put back), then the secrets J11 stored,
    // and last advanced settings, if J11 turned them on.
    const lines: string[] = [];
    const failures: string[] = [];
    try {
      if (touched.endpoint) {
        const now = await readJ11Config();
        const current = now.config?.routing?.defaultModel;
        if (current === originalModel) {
          lines.push(`routing.defaultModel ${current}: as before`);
        } else if (originalModel === undefined) {
          failures.push(`routing.defaultModel is ${current}; it had no value before J11, and the harness can't unset it`);
        } else {
          const query = now.etag ? `?ifMatch=${encodeURIComponent(now.etag)}` : '';
          const r = await consoleApi<{ error?: string }>(page, 'PATCH', `/api/mindstone/admin/config/routing${query}`, { defaultModel: originalModel });
          const back = (await readJ11Config()).config?.routing?.defaultModel;
          lines.push(`routing.defaultModel ${current} put back to ${originalModel}: HTTP ${r.status}, now ${back}`);
          if (r.status >= 300 || back !== originalModel) failures.push(`routing.defaultModel is ${back}, not ${originalModel} (HTTP ${r.status} ${r.json?.error ?? ''})`.trim());
        }
        if (hadEndpoint) {
          // Save endpoint overwrote it with the stub's endpoint and key, and its earlier ones can't be read back, so
          // the install is changed: a restore failure, not a note.
          failures.push('enterprise-azure was registered before J11, and Save endpoint pointed it at the stub with the stub key; its earlier endpoint and key can\'t be put back');
        } else if (!failures.length && (await registeredIds()).includes('enterprise-azure')) {
          const r = await consoleApi<{ error?: string }>(page, 'DELETE', '/api/mindstone/admin/providers/enterprise-azure');
          const gone = !(await registeredIds()).includes('enterprise-azure');
          lines.push(`enterprise-azure removed: HTTP ${r.status}, ${gone ? 'gone' : 'still registered'}`);
          if (!gone) failures.push(`enterprise-azure is still registered (HTTP ${r.status} ${r.json?.error ?? ''})`.trim());
        }
        // The key Save endpoint stored: only names J11 added (one stored before J11 keeps its name, with the stub's key in
        // it, which can't be put back), and only once the endpoint is gone, so nothing is left registered without its key.
        // Removing a secret needs advanced settings, so this comes before turning them off.
        const added = failures.length ? [] : (await stubSecrets()).filter((name) => !secretsBefore.includes(name));
        for (const name of added) {
          const r = await consoleApi<{ error?: string }>(page, 'DELETE', `/api/mindstone/admin/secrets/${encodeURIComponent(name)}`);
          lines.push(`secret ${name} removed: HTTP ${r.status}`);
          if (r.status !== 200) failures.push(`the secret ${name} is still stored (HTTP ${r.status} ${r.json?.error ?? ''})`.trim());
        }
        const left = added.length ? (await stubSecrets()).filter((name) => !secretsBefore.includes(name)) : [];
        if (left.length && !failures.some((f) => f.startsWith('the secret'))) failures.push(`secrets still stored: ${left.join(', ')}`);
      }
      // touched.advanced alone proves they were off when J11 started (it typed the phrase), even if the earlier read
      // went stale.
      if (touched.advanced && (await advancedOn())) {
        const r = await consoleApi<{ error?: string }>(page, 'POST', '/api/mindstone/admin/permissions/advanced', { enabled: false });
        const off = !(await advancedOn());
        lines.push(`advanced settings turned back off: HTTP ${r.status}, ${off ? 'off' : 'still on'}`);
        if (!off) failures.push(`advanced settings are still on (HTTP ${r.status} ${r.json?.error ?? ''})`.trim());
      }
    } catch (error) {
      failures.push(`the put-back could not run: ${error instanceof Error ? error.message : String(error)}`);
    }
    const untouched = !touched.endpoint && !touched.advanced;
    note(testInfo, `J11 put back in the finally: ${lines.join('; ') || (untouched ? 'nothing to put back (J11 changed nothing)' : 'nothing to put back')}`);
    if (failures.length) {
      // A restore failure, whatever J11's own verdict, as J12's is (restore-failures.tsv).
      recordRestoreFailure('J11', failures.join('; '));
      const what = `J11 could not put things back: ${failures.join('; ')}`;
      if (failure === undefined) throw new Error(what);
      throw new Error(`${failure instanceof Error ? failure.message : String(failure)} | AND ${what}`);
    }
  }
});

test('J16 Users (console #160): no sign-up; the Admin creates a User, who changes the temporary password and chats; disable, enable, reset and delete', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(10 * 60_000);
  // In the gate on the stack install, as J0 is, and on any install with UAT_EXPECT_USERS=1 (lib/gate.sh gate_users_*).
  const gated = process.env.UAT_INSTALL === 'stack' ? 'gated: stack install' : process.env.UAT_EXPECT_USERS === '1' ? 'gated: UAT_EXPECT_USERS=1' : 'not gated';
  testInfo.annotations.push({ type: 'label', description: gated });
  await ensureSignedIn(page, { stayIfSignedIn: true });
  const stamp = Date.now().toString(36);
  const email = `uat-users-${stamp}@example.com`;
  const own = `Uat-own-${stamp}-${Math.random().toString(36).slice(2, 8)}`;
  const DISABLED = 'This account is disabled. Ask your Admin to enable it.';
  const row = () => page.getByTestId(`ms-user-${email}`);
  // Checked before any account is made (console #166): on a real model, the default route must be the run's own model.
  // A route an earlier journey left on the enterprise stub or the mock answers at once with canned text, so U3 would
  // pass on the stub's reply and U4's mid-reply disable would time out with nothing streaming.
  const route = await test.step("U0: the default route is the run's real model, not the enterprise stub or the mock", async () => {
    const config = await consoleApi<{ config?: { routing?: { mode?: string; defaultModel?: string } } }>(page, 'GET', '/api/mindstone/admin/config');
    expect(config.status, 'GET /api/mindstone/admin/config').toBe(200);
    const routing = config.json.config?.routing ?? {};
    if (PROVIDER !== 'mock') requireSetupDone();
    const chosen = readState().chosenModel;
    note(testInfo, `J16 route: ${routing.mode} ${routing.defaultModel}; the run's model: ${PROVIDER === 'mock' ? 'the mock' : chosen}`);
    const reasons = j16RouteReasons({ provider: PROVIDER, chosen, route: routing });
    expect(reasons, `J16 runs on the run's own model, as set up in J2 (${reasons.join('; ')})`).toEqual([]);
    return { chosen: chosen ?? '', saved: routing.defaultModel };
  });
  const userContext = await browser.newContext({ baseURL: process.env.UAT_CONSOLE_URL });
  const user = await userContext.newPage();
  // The User page's /api/auth traffic, kept for the evidence (166h-g3: a refused sign-in left no line in the Console's
  // log, and the failure screenshot showed only the Admin's page). Every token in a body is "(token)" (redactAuthBody).
  const authLog: string[] = [];
  const authStarted = Date.now();
  const authPath = (url: string) => new URL(url).pathname;
  user.on('request', (r) => {
    if (authPath(r.url()).startsWith('/api/auth/')) authLog.push(`${Date.now() - authStarted} ms -> ${r.method()} ${authPath(r.url())}`);
  });
  user.on('response', async (r) => {
    if (!authPath(r.url()).startsWith('/api/auth/')) return;
    authLog.push(`${Date.now() - authStarted} ms <- ${r.status()} ${authPath(r.url())} ${redactAuthBody(await r.text().catch(() => ''), 200)}`);
  });
  /** J16's sign-in, as a person does it; returns what POST /api/auth/login answered. */
  const signInAs = async (password: string): Promise<{ status: number; body: string }> => {
    await navigate(user, '/login');
    await user.getByLabel('Email').fill(email);
    await fillSecret(user.getByLabel('Password'), password);
    const answered = user.waitForResponse((r) => r.request().method() === 'POST' && authPath(r.url()) === '/api/auth/login', {
      timeout: 30_000,
    });
    await user.getByTestId('login-button').click();
    const response = await answered;
    return { status: response.status(), body: redactAuthBody(await response.text().catch(() => '')) };
  };
  /**
   * Fails unless the sign-in (or the password change, which shares the limiter) got `want`; a 429 is named as the
   * Console's login limiter, not the account state.
   */
  const expectLogin = (got: { status: number; body: string }, want: number, what: string) => {
    const limiter =
      got.status === 429
        ? ": the Console's login limiter refused it (LOGIN_MAX, 7 sign-ins and password changes per 5 minutes per IP by default), so the run signed in too often from one IP"
        : '';
    expect(got.status, `${what}: answered ${got.status} ${got.body}${limiter}`).toBe(want);
  };
  try {
    await test.step('U1: there is no sign-up: /register goes to sign-in, no Sign up link, and the register API refuses', async () => {
      await navigate(user, '/register');
      await user.waitForURL(/\/login/, { timeout: 30_000 });
      await expect(user.getByRole('link', { name: /sign up/i }), 'no Sign up link').toHaveCount(0);
      const refused = await user.request.post('/api/auth/register', {
        data: {
          name: 'Self',
          email: `self-${stamp}@example.com`,
          password: own,
          confirm_password: own,
        },
      });
      expect(refused.status(), 'the register API refuses (installers use create-user)').toBe(403);
    });

    let temporary = '';
    // #164: long enough for a real model to still be writing when the Admin disables. The
    // gateway's mock provider answers at once, so a mock run notes MOCK for this part instead.
    const LONG_REPLY = 'Count from 1 to 1000, one number per line, then write DONE.';
    /** The long reply's end: its last number or DONE, leading a line (a list mark or punctuation allowed). */
    const REPLY_END = /^\W*(?:1000|DONE)\b/m;
    const midReply = PROVIDER !== 'mock';
    let longConvo = '';
    await test.step('U2: the Admin adds a User on the Users page and gets a temporary password, shown once', async () => {
      await navigate(page, '/mindstone/users');
      await expect(page.getByRole('heading', { level: 1, name: 'Users', exact: true })).toBeVisible(
        { timeout: 30_000 },
      );
      await page.getByRole('button', { name: 'Add a user', exact: true }).click();
      await page.getByLabel('Name', { exact: true }).fill('UAT Users');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Username', { exact: true }).fill(`uatusers${stamp}`);
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      const shown = page.getByTestId('ms-users-temp-password');
      await expect(shown).toBeVisible({ timeout: 30_000 });
      temporary = ((await shown.locator('code').textContent()) ?? '').trim();
      expect(temporary, 'an 18-character temporary password').toMatch(/^[A-Za-z0-9_-]{18}$/);
      await expect(row()).toContainText('Changes password at next sign-in');
      await shot(page, testInfo, 'u2-users-created');
    });

    await test.step('U3: the User signs in with it, must choose a password, then chats', async () => {
      expectLogin(await signInAs(temporary), 200, 'U3: the temporary password signs in');
      await expect(user.getByTestId('ms-change-password')).toBeVisible({ timeout: 60_000 });
      const blocked = await consoleProbe(user, 'GET', '/api/convos');
      expect(blocked.status, 'everything but the change is refused meanwhile').toBe(403);
      await fillSecret(user.getByLabel('Temporary password'), temporary);
      await fillSecret(user.getByLabel('New password', { exact: true }), own);
      await fillSecret(user.getByLabel('New password again'), own);
      // Behind the same login limiter as sign-in (mindstonePassword.js): its answer is checked the same way.
      const saved = user.waitForResponse((r) => r.request().method() === 'POST' && authPath(r.url()) === '/api/user/password', {
        timeout: 30_000,
      });
      await user.getByRole('button', { name: 'Save password', exact: true }).click();
      const savedResponse = await saved;
      // It answers with a new token: redacted like every other body the evidence keeps.
      const savedBody = redactAuthBody(await savedResponse.text().catch(() => ''));
      authLog.push(`${Date.now() - authStarted} ms <- ${savedResponse.status()} /api/user/password ${savedBody}`);
      expectLogin({ status: savedResponse.status(), body: savedBody }, 200, 'U3: choosing a password (POST /api/user/password)');
      await user.waitForURL(/\/c\/new/, { timeout: 60_000 });
      await expect(user.getByTestId('ms-change-password')).toHaveCount(0);
      expect(
        (await consoleProbe(user, 'GET', '/api/convos')).status,
        'the app answers after the change',
      ).toBe(200);
      // And the new User chats.
      await ensureMindStoneModel(user, testInfo);
      // The code first, so the reply's opening words are this reply's own when the gateway transcript is searched.
      const reply = await sendAndWaitForReply(user, `Start your reply with the code ${stamp}, then say hello to a new account.`);
      await attachText(testInfo, 'j16-u3-reply.txt', replyLog(reply));
      expectAnswer(reply, 'J16 the new User chats');
      if (PROVIDER !== 'mock') {
        // From the run's real model, never a stub: the enterprise stub's reply carries its per-run token, and the
        // gateway transcript names the provider and model the Pi session called.
        const stubToken = enterpriseStub()?.token;
        if (stubToken) expect(reply.text, "the User's reply is not the enterprise stub's").not.toContain(stubToken);
        const answered = answeredBy(reply.text);
        await attachText(testInfo, 'j16-u3-answered-by.json', JSON.stringify(answered ?? { found: false }, null, 2));
        note(testInfo, `J16 U3 answered by ${answered?.provider ?? '?'}/${answered?.model ?? '?'}; the run's model ${route.chosen}`);
        const reasons = modelMatchReasons({ chosen: route.chosen, saved: route.saved, answered });
        expect(reasons, `the User's reply came from the run's model ${route.chosen} (${reasons.join('; ')})`).toEqual([]);
      }
    });

    await test.step('U4: disabled mid-reply, the reply stops; the open session ends at sign-in with the reason; signing in says so too', async () => {
      // #164: a reply is streaming when the Admin disables the account. It must stop, and nothing
      // more is written to it (checked after U5 enables the account again).
      const stop = user.getByRole('button', { name: 'Stop generating', exact: true });
      if (midReply) {
        await navigate(user, '/c/new');
        const input = user.getByRole('textbox', { name: 'Message input' });
        await expect(input).toBeVisible({ timeout: 30_000 });
        await input.fill(LONG_REPLY);
        await input.press('Enter');
        await user.waitForURL((url) => conversationId(url.toString()) !== undefined, {
          timeout: 60_000,
        });
        longConvo = conversationId(user.url())!;
        await expect(stop, 'the long reply is streaming').toBeVisible({ timeout: 60_000 });
        // Some of it is on screen: the gateway keeps what was shown of a stopped reply, and only then.
        await expect
          .poll(async () => (await user.locator('.message-content').last().innerText()).trim(), {
            message: 'the long reply has started to show',
            timeout: 60_000,
          })
          .toMatch(/\b3\b/);
      } else {
        note(
          testInfo,
          'J16 MOCK: the mock provider answers at once, so disabling mid-reply (#164) needs a real model',
        );
      }
      await navigate(page, '/mindstone/users');
      await row().getByRole('button', { name: 'Disable', exact: true }).click();
      await row().getByRole('button', { name: 'Disable account', exact: true }).click();
      await expect(page.getByRole('status')).toContainText(`Disabled ${email}`);
      if (midReply) {
        // The page's stream ends too. The server-side proof is in U5 (the generation is gone).
        await expect(stop, 'the reply stopped when the account was disabled').toHaveCount(0, {
          timeout: 30_000,
        });
      }
      await navigate(user, '/c/new');
      await user.waitForURL(/\/login/, { timeout: 60_000 });
      await expect(user.getByText(DISABLED).first()).toBeVisible({ timeout: 30_000 });
      // The refusal must be the account's: the disabled message is already on screen from the redirect above, so the
      // page alone can't tell it from any other refusal (a 429 passed this step in 166h-g3's repro).
      const refused = await signInAs(own);
      expectLogin(refused, 403, 'U4: signing in to the disabled account is refused as disabled');
      expect(refused.body, 'U4: the refusal is the disabled account (code account_disabled)').toContain('account_disabled');
      await expect(user.getByText(DISABLED).first()).toBeVisible({ timeout: 30_000 });
      await shot(user, testInfo, 'u4-disabled-sign-in');
    });

    await test.step('U5: enabled, the User signs in; after a reset the open page asks for a new password', async () => {
      await row().getByRole('button', { name: 'Enable', exact: true }).click();
      await expect(page.getByRole('status')).toContainText(`Enabled ${email}`);
      expectLogin(await signInAs(own), 200, 'U5: the enabled account signs in');
      await user.waitForURL(/\/c\//, { timeout: 60_000 });
      if (midReply) {
        // #164: the reply that was streaming at Disable stopped there; nothing more was written.
        const longReply = async () => {
          const { status, json } = await consoleApi<StoredMessage[]>(
            user,
            'GET',
            `/api/messages/${encodeURIComponent(longConvo)}`,
          );
          expect(status, 'the conversation is readable again').toBe(200);
          const reply = json.find((m) => !m.isCreatedByUser);
          return reply ? messageText(reply) : '';
        };
        // The generation itself is gone, not only the page's stream: unstopped, it would run on for
        // a while yet.
        const active = await consoleApi<{ activeJobIds?: string[] }>(
          user,
          'GET',
          '/api/agents/chat/active',
        );
        expect(active.status).toBe(200);
        expect(active.json.activeJobIds ?? [], 'the reply is no longer generating').not.toContain(
          longConvo,
        );
        const first = await longReply();
        await user.waitForTimeout(5_000);
        const later = await longReply();
        expect(later, 'nothing more is written to the stopped reply').toBe(first);
        expect(first, 'the stopped reply never reached its end').not.toMatch(REPLY_END);
        // The gateway's own record: the reply was stopped (marked so in its transcript) short of its end. The page and
        // the saved reply can't show that alone: a stopped reply isn't saved, and a reply an output cap cut short
        // looks the same on both.
        const judge = () => stoppedReplyEvidence(longConvo, (text) => REPLY_END.test(text));
        let stopped = judge();
        await expect
          .poll(() => (stopped = judge()).reasons, {
            message: 'the gateway transcript shows the reply stopped short of its end',
            timeout: 30_000,
          })
          .toEqual([]);
        await attachText(testInfo, 'j16-stopped-transcript.txt', stopped.outline.join('\n'));
        note(
          testInfo,
          `J16: the reply was stopped at Disable; saved reply: ${first ? `${first.split('\n').filter(Boolean).length} lines` : 'none'}`,
        );
      }
      await row().getByRole('button', { name: 'Reset password', exact: true }).click();
      await row().getByRole('button', { name: 'Reset password', exact: true }).click();
      await expect(page.getByTestId('ms-users-temp-password')).toBeVisible({ timeout: 30_000 });
      // Any request from the open page is refused now; the page may already have made one. A click makes sure.
      await user
        .getByTestId('new-chat-button')
        .first()
        .click({ timeout: 5_000 })
        .catch(() => undefined);
      await expect(
        user.getByTestId('ms-change-password'),
        "the User's open page switches to Choose your password",
      ).toBeVisible({ timeout: 30_000 });
    });

    await test.step('U6: deleted only with the email typed out; every change is in the audit list', async () => {
      await row().getByRole('button', { name: 'Delete', exact: true }).click();
      const go = row().getByRole('button', { name: 'Delete account', exact: true });
      await expect(go).toBeDisabled();
      await row().getByLabel(`Type ${email} to confirm`).fill(email);
      await go.click();
      await expect(page.getByRole('status')).toContainText(`Deleted ${email}`);
      await expect(row()).toHaveCount(0);
      const audit = page.getByTestId('ms-users-audit');
      for (const action of [
        'created',
        'disabled',
        'enabled',
        'reset the password for',
        'deleted',
      ]) {
        await expect(audit, `the audit list says who ${action} the account`).toContainText(
          `${action} ${email}`,
        );
      }
      await shot(page, testInfo, 'u6-users-audit');
      note(
        testInfo,
        `J16: ${email} created with a temporary password, changed it, disabled (session ended, sign-in refused), enabled, reset (open page switched), deleted; register API 403`,
      );
    });
  } catch (error) {
    // The User's page as it was, next to the Admin's that afterEach takes.
    await shot(user, testInfo, 'user-at-failure').catch(() => undefined);
    throw error;
  } finally {
    await attachText(testInfo, 'user-auth-log.txt', authLog.join('\n') || '(no /api/auth requests)').catch(() => undefined);
    await userContext.close();
  }
});
