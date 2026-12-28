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
const AUTH = 'client/src/hooks/AuthContext.tsx';
const STORE_UTILS = 'client/src/store/utils.ts';
const SETTINGS = 'client/src/store/settings.ts';
const DOOR_SPEC = 'src/utils/__tests__/localStorageDoor.spec.ts';
const SWITCH_SPEC = 'src/hooks/__tests__/AuthContext.accountSwitch.spec.tsx';
/** The describe of the account-change rows in AuthContext.spec.tsx. */
const OTHER_ROWS = 'AuthContextProvider: the session answers for another account';
const OWNED = `${OTHER_ROWS} with the saved data owned by the account now signed in, the old page keeps it and its late write is refused`;
const UNOWNED_CLEARS = `${OTHER_ROWS} when the owner names another account, the stored state is cleared before the load`;
const LOCAL_STORAGE_SPEC = 'src/utils/__tests__/localStorage.test.ts';
const READS = 'reads the account as a text or number id, else an OpenID `sub` under its `iss`:';
const LATE =
  'a request sent before the change that answers 401 after it does not send the tab to sign-in:';
/** The listener's clear-then-load block in AuthContext.tsx, as written. */
const AUTH_CLEAR_BLOCK = [
  '        try {',
  '          /** Every value this awaits is local state today; anything async that joins it needs a',
  '           * time bound, or the tab stays latched with nothing sent until it is reloaded. */',
  '          await clearStates(undefined, { storage: false });',
  '        } catch (error) {',
  "          console.error('Clearing client state before the fresh load failed:', error);",
  '        } finally {',
  '          /** localStorage outlives the load and the in-memory state does not. When the saved data',
  "           * already belongs to the account now signed in, it is that account's, its other tabs' work",
  '           * among it, and stays; otherwise it is cleared here, before the load, even when the step',
  '           * above failed part way. The owner is read here, in the task that clears. */',
  '          try {',
  '            if (storageOwnedBy(account)) {',
  '              endSessionMemoryState();',
  '            } else {',
  '              clearLocalStorage();',
  '              endSessionClientState();',
  '            }',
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
    find: '      loadFreshForAccountChange(ownerIdOfRefresh(response?.user, token));\n      return null;\n    }\n  }',
    replace:
      "      loadFreshForAccountChange(ownerIdOfRefresh(response?.user, token));\n      return null;\n    }\n    loadFreshForAccountChange('');\n    return null;\n  }",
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
    // Read while the old page is held, before any `pagehide`.
    browser: { title: 'unowned:' },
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
      '          await clearStates(undefined, { storage: false });',
      '        } catch (error) {',
      "          console.error('Clearing client state before the fresh load failed:', error);",
      '          return;',
      '        }',
      '        if (storageOwnedBy(account)) {',
      '          endSessionMemoryState();',
      '        } else {',
      '          clearLocalStorage();',
      '          endSessionClientState();',
      '        }',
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
      '          await clearStates(undefined, { storage: false });',
      '        } catch (error) {',
      "          console.error('Clearing client state before the fresh load failed:', error);",
      '        } finally {',
      '          try {',
      '            if (storageOwnedBy(account)) {',
      '              endSessionMemoryState();',
      '            } else {',
      '              clearLocalStorage();',
      '              endSessionClientState();',
      '            }',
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
    browser: { title: 'user query 401:' },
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
    name: 'the clear as the page is left removed',
    file: AUTH,
    find: "    if (!storageOwnedBy(freshLoadAccount ?? '')) {\n      clearLocalStorage();\n    }",
    replace: '    void freshLoadAccount;',
    kills: [
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} when another tab of hers records her as the owner again during the load, the late write is gone as the page is left`,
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
    id: 'I1',
    name: "the first clear runs even when the saved data is the new account's",
    file: AUTH,
    find: '            if (storageOwnedBy(account)) {\n              endSessionMemoryState();',
    replace: '            if (false) {\n              endSessionMemoryState();',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: 'owned:' },
  },
  {
    id: 'I1b',
    name: 'the in-memory clear clears localStorage too',
    file: AUTH,
    find: '          await clearStates(undefined, { storage: false });',
    replace: '          await clearStates();',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: 'owned:' },
  },
  {
    id: 'I2',
    name: "the owner check inverted: cleared only when the saved data is the new account's",
    file: AUTH,
    find: '            if (storageOwnedBy(account)) {\n              endSessionMemoryState();',
    replace: '            if (!storageOwnedBy(account)) {\n              endSessionMemoryState();',
    kills: [
      ['client', AUTH_SPEC, OWNED],
      ['client', AUTH_SPEC, UNOWNED_CLEARS],
    ],
  },
  {
    id: 'I3',
    name: 'the owner read when the change arrives, not when the clear runs',
    edits: [
      {
        file: AUTH,
        find: "      const account = typeof detail?.account === 'string' ? detail.account : '';",
        replace:
          "      const account = typeof detail?.account === 'string' ? detail.account : '';\n      const ownedAtChange = storageOwnedBy(account);",
      },
      {
        file: AUTH,
        find: '            if (storageOwnedBy(account)) {\n              endSessionMemoryState();',
        replace: '            if (ownedAtChange) {\n              endSessionMemoryState();',
      },
    ],
    kills: [
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} the owner is read when the clear runs, not when the change arrives`,
      ],
    ],
  },
  {
    id: 'I4',
    name: "the clear as the page is left runs even when the saved data is the new account's",
    file: AUTH,
    find: "    if (!storageOwnedBy(freshLoadAccount ?? '')) {",
    replace: '    if (true) {',
    kills: [['client', AUTH_SPEC, OWNED]],
    browser: { title: 'owned:' },
  },
  {
    id: 'I6',
    name: 'the page left keeps a sign-in target saved after the load started',
    file: AUTH,
    find: 'const leaveForFreshLoad = (): void => {\n  forgetLoginTarget();',
    replace: 'const leaveForFreshLoad = (): void => {',
    kills: [
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} a sign-out during the pending load: the fresh load lands on the new chat page`,
      ],
    ],
    browser: { title: 'user query 401:' },
  },
  {
    id: 'I7',
    name: 'a storage atom written under a key on no list (an unlisted key through a helper)',
    file: SETTINGS,
    find: '  engineTTS: atomWithLocalStorage(LocalStorageKeys.ENGINE_TTS,',
    replace: "  engineTTS: atomWithLocalStorage('engineTTS-unlisted' as never,",
    kills: [
      [
        'client',
        DOOR_SPEC,
        'the write helper D3 every storage atom the client makes is under a listed key',
      ],
    ],
  },
  {
    id: 'I8',
    name: 'the write helper writes a key on no list',
    file: LOCAL_STORAGE,
    find: '  if (!isListedStorageKey(key)) {',
    replace: '  if (false) {',
    kills: [
      [
        'client',
        DOOR_SPEC,
        'the write helper D1 a key on no list is not written by any path, and each path logs it once as an unlisted key',
      ],
    ],
  },
  {
    id: 'I9',
    name: "a family left out of the write helper's check (the tab presence records)",
    file: LOCAL_STORAGE,
    find: '  ...LOCAL_STORAGE_KEY_FAMILIES,\n',
    replace:
      '  ...LOCAL_STORAGE_KEY_FAMILIES.filter((family) => family !== LocalStorageKeys.TAB_PRESENCE_),\n',
    kills: [
      [
        'client',
        DOOR_SPEC,
        'the write helper D2 a key in each family, and a kept library key, is written',
      ],
    ],
  },
  {
    id: 'I9b',
    name: "the kept library family left out of the write helper's check",
    file: LOCAL_STORAGE,
    find: '  ...Object.keys(KEPT_LOCAL_STORAGE_KEY_FAMILIES),\n',
    replace: '',
    kills: [
      [
        'client',
        DOOR_SPEC,
        'the write helper D2 a key in each family, and a kept library key, is written',
      ],
    ],
    browser: { title: 'side panel:' },
  },
  {
    id: 'I10',
    name: 'the write helper takes any key that starts with an enum value',
    file: LOCAL_STORAGE,
    find: '  LISTED_STORAGE_KEYS.has(key) ||',
    replace: '  [...LISTED_STORAGE_KEYS].some((listed) => key.startsWith(listed)) ||',
    kills: [
      [
        'client',
        DOOR_SPEC,
        'the write helper D1 a key on no list is not written by any path, and each path logs it once as an unlisted key',
      ],
    ],
  },
  {
    id: 'I11',
    name: 'the favorites kept through the clears',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) && key !== LocalStorageKeys.FAVORITES,\n);',
    kills: [['client', DOOR_SPEC, 'the key lists L1 the keys are per-user or kept as ruled']],
  },
  {
    id: 'I17',
    name: 'the setting that makes a saved prompt version the production one kept through the clears',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) && key !== LocalStorageKeys.ALWAYS_MAKE_PROD,\n);',
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A35 the prompt settings that act on a save or a choice go with a page load as another account, and stay with one as the same account',
      ],
      [
        'client',
        'src/data-provider/Auth/__tests__/logout.spec.tsx',
        'signing out clears the setting that makes a saved prompt version the production one',
      ],
    ],
  },
  {
    id: 'I18',
    name: 'the cached favorites saved after a sign-out cleared the saved data',
    file: 'client/src/hooks/useFavorites.ts',
    find: '    if (writesInFlight > 0 || !storageOwnedByThisTab()) {',
    replace: '    if (writesInFlight > 0) {',
    kills: [
      [
        'client',
        'src/hooks/__tests__/useFavorites.spec.tsx',
        'useFavorites: a sign-out makes no save of the cached favorites once the saved data is cleared, so nothing is refused',
      ],
    ],
    browser: { title: 'sign-out alone:' },
  },
  {
    id: 'I19',
    name: 'the custom keyboard shortcuts kept through the clears',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) && key !== LocalStorageKeys.CUSTOM_KEYBOARD_SHORTCUTS,\n);',
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A36 the custom keyboard shortcuts and the default for a message sent during a run go with a page load as another account, and stay with one as the same account',
      ],
      [
        'client',
        'src/data-provider/Auth/__tests__/logout.spec.tsx',
        'signing out clears the custom keyboard shortcuts',
      ],
    ],
  },
  {
    id: 'I20',
    name: 'the default for a message sent during a run kept through the clears',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) && key !== LocalStorageKeys.STEER_INTERRUPTS_BY_DEFAULT,\n);',
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A36 the custom keyboard shortcuts and the default for a message sent during a run go with a page load as another account, and stay with one as the same account',
      ],
      [
        'client',
        'src/data-provider/Auth/__tests__/logout.spec.tsx',
        'signing out clears the default for a message sent during a run',
      ],
    ],
  },
  {
    id: 'I21',
    name: "the owned branch skips the in-memory reset (this tab's retained deletions stay)",
    file: AUTH,
    find: '            if (storageOwnedBy(account)) {\n              endSessionMemoryState();',
    replace:
      '            if (storageOwnedBy(account)) {\n              void endSessionMemoryState;',
    kills: [['client', AUTH_SPEC, OWNED]],
  },
  {
    id: 'I22',
    name: 'the sent-paste marks cleared with the session again',
    file: LOCAL_STORAGE,
    find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n);',
    replace:
      "  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) || key === 'librechat-submitted-paste-file-ids',\n);",
    kills: [
      [
        'client',
        'src/data-provider/Auth/__tests__/logout.spec.tsx',
        'signing out keeps the sent-paste ledger, which only ever stops a cleanup from deleting a sent paste',
      ],
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} the fresh load keeps the sent-paste ledger, which only ever stops a deletion`,
      ],
    ],
  },
  {
    id: 'I12',
    name: 'the stored state cleared as any page is left, with no account change',
    file: AUTH,
    find: 'const AuthContextProvider = ({\n  authConfig,\n  children,',
    replace:
      "if (typeof window !== 'undefined') {\n  window.addEventListener('pagehide', () => clearLocalStorage());\n}\n\nconst AuthContextProvider = ({\n  authConfig,\n  children,",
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
    id: 'I14',
    name: 'one speech setting left out of the in-memory reset',
    file: STORE_UTILS,
    find: '  return storageAtoms.filter(({ key }) => isPerUserStorageKey(key)).map(({ atom }) => atom);',
    replace:
      "  return storageAtoms\n    .filter(({ key }) => isPerUserStorageKey(key) && key !== 'voice')\n    .map(({ atom }) => atom);",
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A34 a logout, then a form sign-in as another account in the same tab: the speech settings in memory are his defaults',
      ],
    ],
  },
  {
    id: 'I15',
    name: 'a reset writes the default into storage',
    file: STORE_UTILS,
    find: '          if (isReset) {\n            return;\n          }',
    replace: '          void isReset;',
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A34 a logout, then a form sign-in as another account in the same tab: the speech settings in memory are his defaults',
      ],
    ],
  },
  {
    id: 'I16',
    name: 'going back starts the load before the client state is cleared',
    file: AUTH,
    find: '        if (loadIssued) {',
    replace: '        if (true) {',
    kills: [
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} going back in history while the client state is still clearing does not start the load early`,
      ],
    ],
  },
  {
    id: 'I23',
    name: "the write helper lets a new-chat draft and the first pane's setup through when another account owns the saved data",
    file: LOCAL_STORAGE,
    find: '  if (isPerUserStorageKey(key) && !storageOwnedByThisTab()) {',
    replace:
      "  if (\n    isPerUserStorageKey(key) &&\n    !storageOwnedByThisTab() &&\n    key !== 'textDraft_new' &&\n    key !== 'lastConversationSetup_0'\n  ) {",
    kills: [
      [
        'client',
        SWITCH_SPEC,
        'one account after another in one tab (console #268) A19 a tab signed in as one account saves none of its chat setup, drafts, toggles or pins once the saved data belongs to another account',
      ],
    ],
    browser: { title: 'door:' },
  },
  {
    id: 'M21',
    name: 'the in-memory clear empties localStorage even when asked to leave it',
    file: 'client/src/hooks/Config/useClearStates.ts',
    find: '        if (options?.storage !== false) {',
    replace: '        if (options?.storage !== false || true) {',
    kills: [
      [
        'client',
        'src/hooks/Config/__tests__/useClearStates.spec.tsx',
        'useClearStates with `storage: false`, resets the in-memory state only',
      ],
    ],
    browser: { title: 'owned:' },
  },
  {
    id: 'M23',
    name: 'no owner recorded counts as the new account',
    file: LOCAL_STORAGE,
    find: '    return readStorageOwner() === account;',
    replace: '    const owner = readStorageOwner();\n    return owner == null || owner === account;',
    kills: [
      [
        'client',
        LOCAL_STORAGE_SPEC,
        'storageOwnedBy is false with no owner recorded, or an empty one',
      ],
      [
        'client',
        AUTH_SPEC,
        `${OTHER_ROWS} when the owner names no one, the stored state is cleared before the load`,
      ],
    ],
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
        `${OTHER} the change names the account by the refresh answer's user when it has one`,
      ],
      [
        DP,
        REQUEST_SPEC,
        `${OTHER} with no user in the answer, the change names the app account the new token is for: an \`id\``,
      ],
    ],
    browser: { title: 'owned:' },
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
  /** One edit, or several (`edits`), each of text found exactly once, applied in order. */
  const edits = mutant.edits ?? [{ file: mutant.file, find: mutant.find, replace: mutant.replace }];
  const originals = new Map();
  let applied = true;
  for (const edit of edits) {
    const path = join(ROOT, edit.file);
    if (!originals.has(path)) originals.set(path, readFileSync(path, 'utf8'));
    const current = readFileSync(path, 'utf8');
    const count = current.split(edit.find).length - 1;
    if (count !== 1) {
      problems += 1;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${edit.file}`,
      );
      applied = false;
      break;
    }
    writeFileSync(path, current.replace(edit.find, edit.replace));
  }
  if (!applied) {
    for (const [path, text] of originals) writeFileSync(path, text);
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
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
    for (const [path, text] of originals) writeFileSync(path, text);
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
