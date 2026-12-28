#!/usr/bin/env node
/**
 * Mutation check for an open tab whose session's account changes. Each mutant changes one place in
 * the real code; a named test must then fail on an assertion. A mutant counts as killed only when
 * all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - one of its named tests fails with an assertion (jest's matcher result, or a Playwright `expect`),
 *   in a suite that ran; a suite that failed to run, a test that died on an error, or a test that
 *   ran out of time, is NOT a kill (so a mutant that doesn't compile can't pass as killed);
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant.
 *
 *   node scripts/mindstone-account-refresh-mutation.mjs                  # every mutant, jest rows
 *   node scripts/mindstone-account-refresh-mutation.mjs --only M2a,M3    # mutants with these ids
 *   node scripts/mindstone-account-refresh-mutation.mjs --browser        # each mutant's browser row
 * `--browser` needs E2E_MSA_DIR (a built MindStone-Agent checkout) and rebuilds the client for each
 * mutant (`npm run frontend`), then once more from the restored files. A filter that matches no
 * mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DP = 'packages/data-provider';
const REQUEST = `${DP}/src/request.ts`;
const REQUEST_SPEC = 'specs/request-interceptor.spec.ts';
const RSSE_SPEC = 'src/hooks/SSE/__tests__/useResumableSSE.spec.ts';
const SSE_SPEC = 'src/hooks/SSE/__tests__/useSSE.spec.ts';
const AUTH_SPEC = 'src/hooks/__tests__/AuthContext.spec.tsx';
const OTHER = 'a refresh that answers for another account';
const LOCAL_STORAGE = 'client/src/utils/localStorage.ts';
const LOCAL_STORAGE_SPEC = 'src/utils/__tests__/localStorage.test.ts';
const READS = 'reads the account as a text or number id, else an OpenID `sub` under its `iss`:';
const LATE =
  'a request sent before the change that answers 401 after it does not send the tab to sign-in:';
const AUTH = 'client/src/hooks/AuthContext.tsx';
const OWNED =
  "AuthContextProvider: the session answers for another account per-user keys recorded as the new account's own stay, before the load and as the page is left";
const TWO_TABS_OWNED = "two tabs: with the per-user keys recorded as the new account's own";
/** The listener's clear-then-load block in AuthContext.tsx, as written. */
const AUTH_CLEAR_BLOCK = [
  '        try {',
  '          /** Every value this awaits is local state today; anything async that joins it needs a',
  '           * time bound, or the tab stays latched with nothing sent until it is reloaded. The',
  '           * in-memory state only: localStorage is left to the clear below. */',
  '          await clearStates(undefined, true);',
  '        } catch (error) {',
  "          console.error('Clearing client state before the fresh load failed:', error);",
  '        } finally {',
  '          /** localStorage outlives the load and the in-memory state does not, so its per-user keys',
  '           * are cleared here, before the load, even when the step above failed part way, unless',
  "           * they are recorded as the account now signed in's own. */",
  '          try {',
  '            const keepStored = storageOwnedBy(account);',
  '            if (!keepStored) {',
  '              clearLocalStorage();',
  '            }',
  '            endSessionClientState(keepStored);',
  '          } catch (error) {',
  '            /** Storage that throws on access is off for the fresh load too, so it has nothing to',
  '             * read; the tab still loads. */',
  "            console.error('Clearing stored client state before the fresh load failed:', error);",
  '          } finally {',
  '            forgetLoginTarget();',
  '            window.location.assign(href);',
  '            loadIssued = true;',
  '          }',
  '        }',
].join('\n');

/** A refresh that takes whatever token comes back, the way every path did before the compare. */
const RAW = (retry) =>
  `refreshToken(${retry}).then((r) => { const t = r?.token ?? ''; if (t) dispatchTokenUpdatedEvent(t); return t || null; })`;

/**
 * Each mutant: one exact replacement; `kills` are jest rows [workspace, file, full name]; `browser`
 * is the row of e2e/specs/mindstone-real/account-refresh.spec.ts that kills it under --browser.
 */
const MUTANTS = [
  {
    id: 'M1',
    name: 'retry with the new token anyway',
    file: REQUEST,
    find: "    if (account === '' || account !== accountIdOfToken(token)) {",
    replace: "    if (false && (account === '' || account !== accountIdOfToken(token))) {",
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} axios 401: the request is not sent again, the tab loads a new chat once, and the token is not taken`,
      ],
    ],
    browser: { title: 'P1:' },
  },
  {
    id: 'M2a',
    name: 'the axios 401 path skips the compare',
    file: REQUEST,
    find: '          const token = await startAuthRecovery(\n            // Handle edge case where we get a blank screen if the initial 401 error is from a refresh token request\n            isRefreshRequest,\n          );',
    replace: `          const token = await ${RAW('isRefreshRequest')};`,
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} axios 401: the request is not sent again, the tab loads a new chat once, and the token is not taken`,
      ],
    ],
    browser: { title: 'reverse read:' },
  },
  {
    id: 'M2b',
    name: 'the fetch 401 path skips the compare',
    file: REQUEST,
    find: '    refreshedToken = await startAuthRecovery(false);',
    replace: `    refreshedToken = await ${RAW('false')};`,
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} fetch 401: the request is not sent again and the tab loads a new chat`,
      ],
    ],
    browser: { title: 'P1:' },
  },
  {
    id: 'M2c',
    name: 'the early refresh skips the compare',
    file: REQUEST,
    find: '  return startAuthRecovery(false).catch(() => null);',
    replace: `  return ${RAW('false')}.catch(() => null);`,
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} early refresh: the request that waited on it is never sent, by axios or by fetch`,
      ],
    ],
    browser: { title: 'P2:', env: { SESSION_EXPIRY: '45000' } },
  },
  {
    id: 'M2d',
    name: 'the resumable stream 401 path skips the compare',
    file: 'client/src/hooks/SSE/useResumableSSE.ts',
    find: '            const newToken = await request.refreshTokenForTab();\n            if (!isCurrentSubscription() || request.isFreshLoadPending()) {',
    replace:
      "            const newToken = (await request.refreshToken())?.token ?? '';\n            if (newToken) request.dispatchTokenUpdatedEvent(newToken);\n            if (!isCurrentSubscription()) {",
    kills: [
      [
        'client',
        RSSE_SPEC,
        'useResumableSSE a 401 whose refresh answers for another account does not open the stream again',
      ],
    ],
  },
  {
    id: 'M2e',
    name: 'the stream 401 path skips the compare',
    file: 'client/src/hooks/SSE/useSSE.ts',
    find: '          const token = await request.refreshTokenForTab();\n          if (request.isFreshLoadPending()) {\n            return;\n          }',
    replace:
      "          const token = (await request.refreshToken())?.token ?? '';\n          if (token) request.dispatchTokenUpdatedEvent(token);",
    kills: [
      [
        'client',
        SSE_SPEC,
        'useSSE a 401 on the stream a refresh that answers for another account does not send the stream again',
      ],
    ],
  },
  {
    id: 'M3',
    name: 'a reload on a same-user refresh',
    file: REQUEST,
    find: '      loadFreshForAccountChange(appAccountIdOfToken(token));\n      return null;\n    }\n  }',
    replace:
      '      loadFreshForAccountChange(appAccountIdOfToken(token));\n      return null;\n    }\n    loadFreshForAccountChange(appAccountIdOfToken(token));\n    return null;\n  }',
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} the same account on every path: sent again with the new token, and no fresh load`,
      ],
    ],
    browser: { title: 'control:' },
  },
  {
    id: 'M4',
    name: 'navigate without clearing',
    file: 'client/src/hooks/AuthContext.tsx',
    find: AUTH_CLEAR_BLOCK,
    replace: '        forgetLoginTarget();\n        window.location.assign(href);',
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account clears the client state as a sign-out does, waits for it, then loads the new chat page',
      ],
    ],
    // No browser row: the clear as the page is left (M16) also removes the keys in the browser.
  },
  {
    id: 'M5',
    name: 'the sign-in redirect ignores a pending fresh load',
    file: REQUEST,
    find: '  if (isAuthRedirectInProgress() || isFreshLoadPending()) {',
    replace: '  if (isAuthRedirectInProgress()) {',
    kills: [
      [DP, REQUEST_SPEC, `${OTHER} ${LATE} axios`],
      [DP, REQUEST_SPEC, `${OTHER} ${LATE} fetch`],
    ],
    browser: { title: 'late 401:' },
  },
  {
    id: 'M6',
    name: 'an OpenID subject compared without its issuer',
    file: REQUEST,
    find: "  if (typeof sub === 'string' && sub !== '' && typeof iss === 'string' && iss !== '') {\n    return JSON.stringify(['oidc', iss, sub]);",
    replace:
      "  if (typeof sub === 'string' && sub !== '') {\n    return JSON.stringify(['oidc', sub]);",
    kills: [
      [DP, REQUEST_SPEC, `${OTHER} ${READS} the same \`sub\` under another \`iss\``],
      [DP, REQUEST_SPEC, `${OTHER} ${READS} a \`sub\` with no \`iss\` on both`],
    ],
  },
  {
    id: 'M7',
    name: 'a missing id counts as the same account',
    file: REQUEST,
    find: "    if (account === '' || account !== accountIdOfToken(token)) {",
    replace: "    if (account !== '' && account !== accountIdOfToken(token)) {",
    kills: [
      [DP, REQUEST_SPEC, `${OTHER} ${READS} a \`sub\` with no \`iss\` on both`],
      [DP, REQUEST_SPEC, `${OTHER} ${READS} boolean ids`],
    ],
  },
  {
    id: 'M8',
    name: 'one key left out of the clear',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) && key !== LocalStorageKeys.LAST_AGENT_MODEL,\n);',
    kills: [
      [
        'client',
        LOCAL_STORAGE_SPEC,
        'clearLocalStorage clears every key kept for one account, read from LocalStorageKeys, and keeps the rest',
      ],
    ],
    browser: { title: 'storage:' },
  },
  {
    id: 'M9a',
    name: 'the resumable stream hook ignores a pending fresh load',
    file: 'client/src/hooks/SSE/useResumableSSE.ts',
    find: '            if (!isCurrentSubscription() || request.isFreshLoadPending()) {',
    replace: '            if (!isCurrentSubscription()) {',
    kills: [
      [
        'client',
        RSSE_SPEC,
        'useResumableSSE while the tab loads fresh, a 401 on the stream neither reconnects nor ends the run',
      ],
    ],
  },
  {
    id: 'M9b',
    name: 'the stream hook ignores a pending fresh load',
    file: 'client/src/hooks/SSE/useSSE.ts',
    find: '          if (request.isFreshLoadPending()) {\n            return;\n          }\n          if (!token) {',
    replace: '          if (!token) {',
    kills: [
      [
        'client',
        SSE_SPEC,
        'useSSE a 401 on the stream while the tab loads fresh, a 401 on the stream shows no error',
      ],
    ],
  },
  {
    id: 'M10',
    name: 'a clear error aborts the load',
    file: 'client/src/hooks/AuthContext.tsx',
    find: AUTH_CLEAR_BLOCK,
    replace: [
      '        try {',
      '          await clearStates();',
      '        } catch (error) {',
      "          console.error('Clearing client state before the fresh load failed:', error);",
      '          return;',
      '        }',
      '        clearLocalStorage();',
      '        endSessionClientState();',
      '        forgetLoginTarget();',
      '        window.location.assign(href);',
    ].join('\n'),
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account when clearing the client state fails, storage is still cleared before the new chat page loads',
      ],
    ],
  },
  {
    id: 'M11',
    name: 'a storage throw skips the load',
    file: 'client/src/hooks/AuthContext.tsx',
    find: AUTH_CLEAR_BLOCK,
    replace: [
      '        try {',
      '          await clearStates();',
      '        } catch (error) {',
      "          console.error('Clearing client state before the fresh load failed:', error);",
      '        } finally {',
      '          try {',
      '            clearLocalStorage();',
      '            endSessionClientState();',
      '            forgetLoginTarget();',
      '            window.location.assign(href);',
      '          } catch (error) {',
      "            console.error('Clearing stored client state before the fresh load failed:', error);",
      '          }',
      '        }',
    ].join('\n'),
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account when localStorage throws on access, the tab still loads the new chat page and nothing is sent',
      ],
    ],
  },
  {
    id: 'M12',
    name: 'the listener keeps the saved sign-in target',
    file: 'client/src/hooks/AuthContext.tsx',
    find: '  try {\n    sessionStorage.removeItem(SESSION_KEY);\n  } catch {',
    replace: '  try {\n    void SESSION_KEY;\n  } catch {',
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account a 401 on the user query during the pending load: the fresh load lands on the new chat page',
      ],
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account a sign-out during the pending load: the fresh load lands on the new chat page',
      ],
    ],
    browser: { title: 'sign-out:' },
  },
  {
    id: 'M13',
    name: 'a key moved into the enum left out of the clear',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) =>\n    !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) &&\n    key !== LocalStorageKeys.CODE_WORKSPACE_PREFERENCES,\n);',
    kills: [
      [
        'client',
        LOCAL_STORAGE_SPEC,
        'clearLocalStorage clears every key kept for one account, read from LocalStorageKeys, and keeps the rest',
      ],
    ],
  },
  {
    id: 'M16',
    name: 'what the page writes after the clear outlives the fresh load',
    file: 'client/src/hooks/AuthContext.tsx',
    find: '  forgetLoginTarget();\n  try {\n    if (!storageOwnedBy(account)) {\n      clearLocalStorage();',
    replace:
      '  forgetLoginTarget();\n  try {\n    if (!storageOwnedBy(account)) {\n      void clearLocalStorage;',
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account the fresh load starts without the sent-paste ledger',
      ],
      [
        'client',
        AUTH_SPEC,
        "AuthContextProvider: the session answers for another account the fresh load starts without a tab's live record",
      ],
    ],
  },
  // M14 (a literal localStorage key written again) is gone with the row that killed it.
  {
    id: 'M15',
    name: 'no fresh load again after going back in history',
    file: 'client/src/hooks/AuthContext.tsx',
    find: "      window.addEventListener('popstate', loadAgain);\n      window.addEventListener('pageshow', loadAgain);",
    replace: '      void loadAgain;',
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account going back in history after the load started starts it again',
      ],
    ],
    browser: { title: 'pending load: a history back' },
  },
  {
    id: 'M17',
    name: 'the clear as the page is left runs with no account change',
    file: AUTH,
    find: 'const AuthContextProvider = ({\n  authConfig,\n  children,',
    replace:
      "if (typeof window !== 'undefined') {\n  window.addEventListener('pagehide', () => leaveForFreshLoad(''));\n}\n\nconst AuthContextProvider = ({\n  authConfig,\n  children,",
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: a page left with no account change keeps the per-account state',
      ],
    ],
    browser: { title: 'reload:' },
  },
  {
    id: 'M18',
    name: 'the clear before the load ignores the owner record',
    file: AUTH,
    find: '            const keepStored = storageOwnedBy(account);',
    replace: '            const keepStored = false;',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: TWO_TABS_OWNED },
  },
  {
    id: 'M19',
    name: 'the clear as the page is left ignores the owner record',
    file: AUTH,
    find: '    if (!storageOwnedBy(account)) {\n      clearLocalStorage();\n    }\n  } catch {',
    replace: '    if (true) {\n      clearLocalStorage();\n    }\n  } catch {',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: TWO_TABS_OWNED },
  },
  {
    id: 'M20',
    name: 'going back starts the load before the clear has finished',
    file: AUTH,
    find: '        if (loadIssued) {\n          window.location.assign(href);',
    replace: '        if (true) {\n          window.location.assign(href);',
    kills: [
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account going back in history while the client state is still clearing does not start the load early',
      ],
    ],
  },
  {
    id: 'M21',
    name: 'the in-memory clear empties localStorage even when asked to keep it',
    file: 'client/src/hooks/Config/useClearStates.ts',
    find: '        if (keepLocalStorage !== true) {\n          clearLocalStorage(skipFirst);',
    replace:
      '        if (keepLocalStorage !== true || true) {\n          clearLocalStorage(skipFirst);',
    kills: [
      [
        'client',
        'src/hooks/Config/__tests__/useClearStates.spec.tsx',
        'useClearStates asked to keep localStorage, resets the in-memory state only',
      ],
    ],
    browser: { title: TWO_TABS_OWNED },
  },
  {
    id: 'M22',
    name: 'the listener has the in-memory clear empty localStorage',
    file: AUTH,
    find: '          await clearStates(undefined, true);',
    replace: '          await clearStates();',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: TWO_TABS_OWNED },
  },
  {
    id: 'M23',
    name: 'no owner recorded counts as the new account',
    file: LOCAL_STORAGE,
    find: "    return owner != null && owner !== '' && owner === account;",
    replace: '    return owner == null || owner === account;',
    kills: [
      [
        'client',
        LOCAL_STORAGE_SPEC,
        'storageOwnedBy is false with no owner recorded, or an empty one',
      ],
      [
        'client',
        AUTH_SPEC,
        'AuthContextProvider: the session answers for another account with no owner recorded, the per-user keys are cleared before the load and as the page is left; shared keys stay',
      ],
    ],
    browser: { title: 'two tabs: with no owner recorded' },
  },
  {
    id: 'M24',
    name: 'the change names no account',
    file: REQUEST,
    find: '    detail: { href, account },',
    replace: "    detail: { href, account: '' },",
    kills: [
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} the change names the app account the new token is for: an \`id\``,
      ],
    ],
    browser: { title: TWO_TABS_OWNED },
  },
];

const args = process.argv.slice(2);
const browserMode = args.includes('--browser');
const onlyAt = args.indexOf('--only');
const only = onlyAt === -1 ? null : (args[onlyAt + 1] ?? '').split(',').filter(Boolean);
let selected = only
  ? MUTANTS.filter((m) => only.some((o) => m.id === o || m.name.includes(o)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}
if (browserMode) {
  selected = selected.filter((m) => m.browser);
  if (!process.env.E2E_MSA_DIR) {
    console.log('FAIL --browser needs E2E_MSA_DIR (a built MindStone-Agent checkout)');
    process.exit(1);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-account-refresh-mutation-'));

/** Runs one jest file in its workspace; returns { name -> { status, assertion } } and whether the suite ran. */
function runJest(workspace, file, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  // Only the named tests run: a mutant that breaks one test's shared state can't fail them by a crash elsewhere.
  const pattern = names.map((n) => `^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).join('|');
  spawnSync(
    'npx',
    ['jest', file, '--json', `--outputFile=${out}`, '--silent', '--testNamePattern', pattern],
    {
      cwd: join(ROOT, workspace),
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

const buildFrontend = () =>
  spawnSync('npm', ['run', 'frontend'], { cwd: ROOT, encoding: 'utf8' }).status === 0;

/** Runs one browser row; returns { status, assertion } ('missing' when the row didn't run). */
function runBrowser({ title, env = {} }) {
  const out = join(scratch, `pw-${Date.now()}.json`);
  spawnSync(
    'npx',
    [
      'playwright',
      'test',
      '--config=e2e/playwright.config.mindstone-real.ts',
      'account-refresh',
      '--grep',
      title,
      '--reporter=json',
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, E2E_MSA_SKIP_BUILD: '1', PLAYWRIGHT_JSON_OUTPUT_NAME: out, ...env },
    },
  );
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { status: 'missing', assertion: false };
  }
  const specs = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) specs.push(spec);
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  const results = specs
    .filter((s) => s.title.startsWith(title))
    .flatMap((s) => s.tests.flatMap((t) => t.results));
  const ran = results.filter((r) => r.status !== 'skipped');
  if (ran.length !== 1) return { status: 'missing', assertion: false };
  const [result] = ran;
  const messages = (result.errors ?? []).map((e) => e.message ?? '').join('\n');
  return {
    status: result.status,
    assertion: result.status === 'failed' && /expect\(/.test(messages),
  };
}

function groupKills(kills) {
  const groups = new Map();
  for (const [workspace, file, name] of kills) {
    const key = `${workspace}\u0000${file}`;
    if (!groups.has(key)) groups.set(key, { workspace, file, names: [] });
    groups.get(key).names.push(name);
  }
  return [...groups.values()];
}

let problems = 0;
const rows = [];

console.log(`-- control run (unmutated${browserMode ? ', browser rows' : ''})`);
if (browserMode) {
  if (!buildFrontend()) {
    console.log('FAIL the unmutated client does not build');
    process.exit(1);
  }
  for (const browser of new Map(selected.map((m) => [m.browser.title, m.browser])).values()) {
    const result = runBrowser(browser);
    if (result.status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: browser row "${browser.title}" is ${result.status} on the unmutated code`,
      );
    }
  }
} else {
  for (const group of groupKills(selected.flatMap((m) => m.kills))) {
    const { ran, results } = runJest(group.workspace, group.file, group.names);
    for (const name of group.names) {
      if (!ran || results[name].status !== 'passed') {
        problems += 1;
        console.log(
          `FAIL control: ${group.file} "${name}" is ${ran ? results[name].status : 'not run'} on the unmutated code`,
        );
      }
    }
  }
}
if (problems) process.exit(1);
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    const killedBy = [];
    if (browserMode) {
      if (!buildFrontend()) throw new Error('the client does not build with the mutant');
      const result = runBrowser(mutant.browser);
      if (result.assertion) killedBy.push(`browser row "${mutant.browser.title}"`);
      else
        console.log(`   ${mutant.id}: browser row "${mutant.browser.title}" is ${result.status}`);
    } else {
      for (const group of groupKills(mutant.kills)) {
        const { ran, results } = runJest(group.workspace, group.file, group.names);
        if (!ran) {
          console.log(`   ${mutant.id}: ${group.file} did not run (crash, not a kill)`);
          continue;
        }
        for (const name of group.names) {
          const result = results[name];
          if (result.status === 'failed' && result.assertion)
            killedBy.push(`${group.file} "${name}"`);
          else if (result.status === 'failed')
            console.log(
              `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
            );
        }
      }
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
  }
  rows.push([mutant.id, mutant.name, verdict]);
}

if (browserMode && !buildFrontend()) {
  problems += 1;
  console.log('FAIL the client does not build after restoring the files');
}
rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
