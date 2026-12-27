#!/usr/bin/env node
/**
 * Mutation check for a caller's own agents in the Console (console #268): the names route's own-agent names and
 * purposes and its shared-cache rule (api/server/routes/mindstoneModelNames.js), the picker's "Your agents" group
 * and its never-an-id rule (EndpointItem.tsx, useEndpoints.ts with useMindStoneModelNames.ts, the header in utils.ts),
 * the names without bidi controls in the favorites and the mention list (FavoriteItem.tsx, useMindStoneModelNames.ts),
 * the conversation row's caption, which never names another agent (useMindStoneModelNames.ts, read by Convo.tsx and
 * ConvoLink.tsx), and one account after another in one tab: a User agent's model the caller's list doesn't hold is
 * never kept (buildDefaultConvo.ts), nothing the last account's chat left in the address reaches the next
 * account (redirect.ts, AuthContext.tsx), and a page load as another account starts without the last account's
 * saved chat setup and drafts, in its tab or a new one, once the clear has finished, and a tab saves per-user
 * data only while the saved data's owner is its own account, and a page load as another account than the tab's last
 * clears the tab's own sessionStorage work and nothing in localStorage, and a tab whose saves are refused makes no
 * deletion on its own (AuthContext.tsx, localStorage.ts, useNewChat.ts).
 *
 * Each mutant breaks one rule in the real code; a test named for that rule must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses: `typescript.transpileModule` for TypeScript, `node --check` for JavaScript;
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite that
 *   failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or SIGTERM, on a
 * thrown error, or on any other exit. The specs run from their own workspaces (client, api). The api workspace's
 * specs load packages/api's built dist/, so run `npm run build:api` on the unmutated tree first.
 *
 *   node scripts/mindstone-own-agents-mutation.mjs               # every mutant
 *   node scripts/mindstone-own-agents-mutation.mjs --only MN1,MC1  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const CLIENT = 'client';
const API = 'api';

const ROUTE = 'api/server/routes/mindstoneModelNames.js';
const NAMES_HOOK = 'client/src/hooks/Endpoint/useMindStoneModelNames.ts';
const FAVORITE = 'client/src/components/Nav/Favorites/FavoriteItem.tsx';
const ENDPOINTS_HOOK = 'client/src/hooks/Endpoint/useEndpoints.ts';
const ITEM = 'client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx';
const BUILD_CONVO = 'client/src/utils/buildDefaultConvo.ts';
const REDIRECT = 'client/src/utils/redirect.ts';
const AUTH = 'client/src/hooks/AuthContext.tsx';
const LOCAL_STORAGE = 'client/src/utils/localStorage.ts';
const PICKER_UTILS = 'client/src/components/Chat/Menus/Endpoints/utils.ts';

const NAMES_SPEC = 'server/routes/__tests__/mindstoneModelNamesOwnAgents.spec.js';
const PICKER_SPEC =
  'src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.ownAgents.spec.tsx';
const CAPTION_SPEC = 'src/components/Conversations/__tests__/Convo.agentName.spec.tsx';
const MENTION_SPEC = 'src/components/Chat/Menus/Endpoints/__tests__/mindstoneNames.test.ts';
const FAVORITE_SPEC = 'src/components/Nav/Favorites/tests/FavoriteItem.spec.tsx';
const CONVO_SPEC = 'src/utils/__tests__/buildDefaultConvo.removedAgent.spec.ts';
const SWITCH_SPEC = 'src/hooks/__tests__/AuthContext.accountSwitch.spec.tsx';
const JOTAI_UTILS = 'client/src/store/jotai-utils.ts';
const WRITES_SPEC = 'src/utils/__tests__/localStorageWrites.spec.ts';
const MCP_PIN_SPEC = 'src/store/__tests__/mcpPinned.storage.spec.ts';
const FAVORITES_SPEC = 'src/store/__tests__/favorites.storage.spec.ts';
const NEW_CHAT = 'client/src/hooks/Chat/useNewChat.ts';
const NEW_CHAT_SPEC = 'src/hooks/Chat/__tests__/useNewChat.spec.ts';
const NEW_CONVO = 'client/src/hooks/useNewConvo.ts';
const NEW_CONVO_SPEC = 'src/hooks/__tests__/useNewConvo.spec.ts';
const PRESENTATION = 'client/src/components/Chat/Presentation.tsx';
const PRESENTATION_SPEC = 'src/components/Chat/Presentation.test.tsx';
const PASTE_EDIT = 'client/src/hooks/Files/usePastedTextEdit.ts';
const PASTE_EDIT_SPEC = 'src/hooks/Files/__tests__/usePastedTextEdit.spec.tsx';

const NAMES = "a caller's own agents in the model menu's names (#268)";
const PICKER = "the caller's own agents in the picker (#268)";
const CAPTION = "each conversation row's visible agent caption (console #268)";
const names = (name) => [API, NAMES_SPEC, `${NAMES} ${name}`];
const picker = (name) => [CLIENT, PICKER_SPEC, `${PICKER} ${name}`];
const caption = (name) => [CLIENT, CAPTION_SPEC, `${CAPTION} ${name}`];
const NOT_HELD =
  "buildDefaultConvo: a User agent's model the caller's list doesn't hold (console #268)";
const SWITCH = 'one account after another in one tab (console #268)';
const convo = (name) => [CLIENT, CONVO_SPEC, `${NOT_HELD} ${name}`];
const account = (name) => [CLIENT, SWITCH_SPEC, `${SWITCH} ${name}`];

const N1 = names("N1 a User's own agents are named, beside the configured agents in their list");
const N2 = names(
  'N2 an Admin who owns User agents gets every configured agent and their own, by name and purpose',
);
const N3_RULE = names(
  'N3 purposes are held to the description rule, and one that fails is left out whole',
);
const N3_OWN = names("N3 purposes are taken only for the agents the caller's own list names");
const N4 = names(
  "N4 the shared names cache never holds a caller's own agent, one caller after another and together",
);
const N5 = names('N5 a ua- id in the admin status is never a shared name or description');
const N9 = names(
  "N9 no-store, the per-user limiter, and the purposes read is the caller's own, signed",
);
const P1 = picker(
  'P1 a User: the agents they may use first, unheaded, then "Your agents" with each name and purpose',
);
const P2_ORDER = picker(
  "P2 an Admin's own agent listed before a configured one by the gateway still follows the configured agents",
);
const P3 = picker(
  'P3 an own agent the names do not name is never a row, in the menu or its search, and is listed once named',
);
const P3_UNREAD = picker(
  'P3 while the names are not read yet, no own agent is a row; the configured agents show as before',
);
const P5 = picker('P5 a User who owns an agent gets the menu, not the one-agent shortcut');
const P5_ONLY = picker(
  `P5 a list that holds only the caller's own agent opens as the menu, with it under "Your agents"`,
);
const CV2 = caption("CV2 no caption for a model the names don't hold: never another agent's name");
const P5_WINDOW = picker(
  'P5 before the first names answer, an owner gets the menu, never the one-agent shortcut',
);
const P8 = (when) =>
  picker(
    `P8 the header with the caller's own agent selected and its name not known reads "Your agent", never its id, ${when}`,
  );
const KEEPS = convo(
  "keepsOwnModel: a ua- model not in the caller's own list is never kept; the chat takes the caller's own default",
);
const A1 = account(
  "A1 an explicit logout lands on a plain /login: nothing of the open chat's address goes with it",
);
const A2 = account(
  "A2 a sign-in as another account than the tab's last follows the address's path, never its chat settings",
);
const A4 = account(
  'A4 a sign-in in a tab with no account remembered follows the path and drops the chat settings',
);
const A1B = account('A1b a logout whose request fails still lands on a plain /login');
const A5 = account(
  'A5 a refreshed session that is another account follows the path and drops the chat settings',
);
const A10 = account("A10 a refreshed session's user reads with its id, as a signed-in one's does");
const A11 = account(
  'A11 an account id that is empty or missing is never the same account as another: the path is followed and the settings drop',
);
const A15 = account(
  'A15 saved data with no owner written is cleared once before the first signed-in render, and the owner is written',
);
const A18 = account(
  "A18 a key that holds nothing of one account's own, alone with no owner written, clears nothing, and the owner is written",
);
const A16 = account(
  "A16 a page load as another account than the saved data's owner, in a new tab, waits for a slow clear before it signs in",
);
const A19 = account(
  'A19 a tab signed in as one account saves none of its chat setup, drafts, toggles or pins once the saved data belongs to another account',
);
const A22 = account(
  "A22 a tab reloaded as the account that signed in elsewhere holds none of the last account's work from its session",
);
const A23 = account(
  "A23 a tab reloaded as the account that signed in elsewhere keeps that account's own draft and chat setup",
);
const A24 = account(
  "A24 a page load as the tab's last account still clears localStorage when its owner is another account (regression pin)",
);
const A17 = account(
  "A17 a clear that fails still leaves none of the last account's chat setup and drafts at the sign-in",
);
const A25 = account(
  'A25 a form sign-in whose answer arrives after another tab saved its account data meanwhile starts without it',
);
const A26 = account(
  "A26 a logout, then a form sign-in as another account in the same tab, drops the tab's own session work",
);
const A30 = account('A30 the owner written over none clears the saved data first');
const A31 = account(
  'A31 a sign-in in this tab as another account, whose own favorites read fails, saves only its own favorite',
);
const S3 = [
  CLIENT,
  WRITES_SPEC,
  'the client writes localStorage only through the guarded helper (console #268) S3 the owner of the saved data is written only by recordStorageOwner, after it reads the owner and clears',
];
const MP1 = [
  CLIENT,
  MCP_PIN_SPEC,
  "the MCP pin atom (console #268) MP1 a new tab's MCP pin atom first reads its default, not the pin state saved before the page load's clear",
];
const FV1 = [
  CLIENT,
  FAVORITES_SPEC,
  'the favorites atom (console #268) FV1 the favorites atom holds nothing of what its storage held when the app loaded, once a page load cleared it',
];
const TS1 = [
  CLIENT,
  NEW_CHAT_SPEC,
  "useNewChat TS1 a tab whose saves are refused deletes no paste on New Chat, though its account's other tab sent it",
];
const TS3 = [
  CLIENT,
  NEW_CONVO_SPEC,
  "useNewConvo reset cleanup in a tab whose saves are refused (console #268) TS3 the new conversation's discard sends no deletion request once this tab's save was refused",
];
const TS4 = [
  CLIENT,
  PRESENTATION_SPEC,
  "Presentation in a tab whose saves are refused (console #268) TS4 the temporary files recorded for deletion get no deletion request at load once this tab's save was refused",
];
const TS5 = [
  CLIENT,
  PASTE_EDIT_SPEC,
  "usePastedTextEdit TS5 a detached restored paste's server record gets no deletion request once this tab's save was refused",
];
const TS2 = [
  CLIENT,
  NEW_CHAT_SPEC,
  'useNewChat TS2 a tab whose saves are refused retries no retained or pending deletion',
];
const A32 = account(
  'A32 a logout, then a form sign-in as another account in the same tab: the MCP pin and server choices read his own',
);
const A33 = account(
  'A33 her logout, then her own sign-in by the form in the same tab and a reload, keep the mark of a paste she sent and its pending discard',
);
/** The two rows that keep the sent-paste marks on sign-out and on a fresh load as another account. */
const LEDGER_KEPT_ON_SIGN_OUT = [
  CLIENT,
  'src/data-provider/Auth/__tests__/logout.spec.tsx',
  'signing out keeps the sent-paste ledger, which only ever stops a cleanup from deleting a sent paste',
];
const LEDGER_KEPT_ON_FRESH_LOAD = [
  CLIENT,
  'src/hooks/__tests__/AuthContext.spec.tsx',
  'AuthContextProvider: the session answers for another account the fresh load keeps the sent-paste ledger, which only ever stops a deletion',
];
const A27 = account(
  'A27 a form sign-in writes its account as the owner of the saved data (regression pin)',
);
const A20 = account(
  'A20 a tab signed in as one account saves none of them once the saved data has no owner (signed out elsewhere)',
);
const MENTION_BIDI = [
  CLIENT,
  MENTION_SPEC,
  'a model in the "@" mention list reads a name holding bidi controls in order without them, and as its id when nothing else is left',
];
const FAVORITE_BIDI = [
  CLIENT,
  FAVORITE_SPEC,
  'a MindStone agent as a favourite (#56) shows a name holding bidi controls in order without them, in its text and its label',
];
const A7 = account('A7 only the chat settings go: the path, any other query key and the hash stay');
const A8 = account(
  'A8 a sign-in through another site in a tab with no account remembered follows the path and drops the settings',
);
const P9 = picker(
  'P9 a name holding bidi controls shows without them, in order, in the picker rows and the header',
);
const CV4 = caption(
  'CV4 a name holding bidi controls (U+202A to U+202E, U+2066 to U+2069) reads in order without them',
);

/** Each mutant: the rule it breaks, its exact edits, and the tests any of which must kill it. */
const MUTANTS = [
  {
    id: 'MN1',
    name: "names by id only: the caller's list gives no own names (the regression)",
    edits: [{ file: ROUTE, find: '    if (name) ownNames[id] = name;\n', replace: '' }],
    kills: [N1, N2],
  },
  {
    id: 'MN2',
    name: "the shared cache: an Admin's own names written into the kept names",
    edits: [
      {
        file: ROUTE,
        find: '      names: { ...all.names, ...ownNames },\n',
        replace: '      names: Object.assign(all.names, ownNames),\n',
      },
    ],
    kills: [N4],
  },
  {
    id: 'MN3',
    name: 'the shared cache: own names kept in one map for every request',
    edits: [
      {
        file: ROUTE,
        find: '  const ownNames = {};\n',
        replace: '  const ownNames = (readCallerModels.kept ??= {});\n',
      },
    ],
    kills: [N4],
  },
  {
    id: 'MN4',
    name: "an Admin's own list never read (their own agents unnamed)",
    edits: [
      {
        file: ROUTE,
        find: '  if (!canReadCallerModels()) return isAdmin ? all : NOTHING;\n',
        replace: '  if (isAdmin || !canReadCallerModels()) return isAdmin ? all : NOTHING;\n',
      },
    ],
    kills: [N2],
  },
  {
    id: 'MN5',
    name: 'the shared read: a ua- id in the status let through',
    edits: [
      {
        file: ROUTE,
        find: "    typeof id === 'string' && /^[A-Za-z0-9_.-]+$/.test(id) && !RESERVED_USER_AGENT_PREFIX.test(id)\n",
        replace: "    typeof id === 'string' && /^[A-Za-z0-9_.-]+$/.test(id)\n",
      },
    ],
    kills: [N5],
  },
  {
    id: 'MN6',
    name: 'purposes not held to the description rule',
    edits: [
      {
        file: ROUTE,
        find: '      const text = plainDescription(agent.purpose);\n',
        replace:
          "      const text = typeof agent.purpose === 'string' ? agent.purpose.trim() : undefined;\n",
      },
    ],
    kills: [N3_RULE],
  },
  {
    id: 'MN7',
    name: 'an unnamed own agent listed under its id',
    edits: [
      {
        file: ENDPOINTS_HOOK,
        find: '          ? withoutUnnamedOwnAgents(menuModels, mindStoneModelNames)\n',
        replace: '          ? menuModels\n',
      },
    ],
    kills: [P3, P3_UNREAD],
  },
  {
    id: 'MN8',
    name: 'the purposes read sent as an Admin for a User',
    edits: [
      {
        file: ROUTE,
        find: "      identity: { userId: String(userId), role: String(user?.role ?? '') },\n",
        replace: "      identity: { userId: String(userId), role: 'admin' },\n",
      },
    ],
    kills: [N9],
  },
  {
    id: 'MN9',
    name: "purposes taken for agents the caller's list doesn't name",
    edits: [
      {
        file: ROUTE,
        find: '      if (!Object.hasOwn(ownNames, model)) continue;\n',
        replace: '      if (!model) continue;\n',
      },
    ],
    kills: [N3_OWN],
  },
  {
    id: 'MP1',
    name: "a User's own agents not grouped under Your agents",
    edits: [
      {
        file: ITEM,
        find: '  const ownGroup = !agentPicker && ownModels.length > 0 && !isVirtualized;\n',
        replace: '  const ownGroup = false;\n',
      },
    ],
    kills: [P1],
  },
  {
    id: 'MP2',
    name: "an Admin's own agents in the gateway's order, not after the configured agents",
    edits: [
      {
        file: ITEM,
        find: '    models = yourAgents(modelRows([...otherModels, ...ownModels], precedingOptionCount));\n',
        replace: '    models = yourAgents(modelRows(renderedModels, precedingOptionCount));\n',
      },
    ],
    kills: [P2_ORDER],
  },
  {
    id: 'MP3',
    name: 'a User who owns an agent gets the one-agent shortcut',
    edits: [
      {
        file: ITEM,
        find: '    hasGroupedSpecs || isAdmin || ownsAgent ? undefined : mindStoneOnlyModel(endpoint);\n',
        replace: '    hasGroupedSpecs || isAdmin ? undefined : mindStoneOnlyModel(endpoint);\n',
      },
    ],
    kills: [P5, P5_ONLY],
  },
  {
    id: 'MC1',
    name: "a caption from another agent: a model the names don't hold read as the default agent",
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const name = names?.[model];\n  // The gateway falls back',
        replace:
          "  const name = names?.[model] ?? names?.['mindstone/default'];\n  // The gateway falls back",
      },
    ],
    kills: [CV2],
  },
  {
    id: 'MS1',
    name: "a User agent's model the caller's list doesn't hold kept for a new chat",
    edits: [
      {
        file: BUILD_CONVO,
        find: '    (!isUserAgentModel || availableModels.includes(named));\n',
        replace: '    true;\n',
      },
    ],
    kills: [KEEPS],
  },
  {
    id: 'MS2',
    name: "a sign-in as another account keeps the last one's chat settings (no clear on a user change)",
    edits: [
      {
        file: REDIRECT,
        find: "    return last === userId ? 'same' : 'other';\n",
        replace: "    return 'same';\n",
      },
    ],
    kills: [A2],
  },
  {
    id: 'MS3',
    name: "an explicit logout keeps the open chat's address for the next sign-in",
    edits: [
      {
        file: AUTH,
        find: "      /** Out to a plain sign-in page (console #268): nothing of the open chat's address goes with it. */\n      logoutRedirectRef.current ??= '/login';\n",
        replace: '',
      },
    ],
    kills: [A1],
  },
  {
    id: 'MS6',
    name: 'chat settings kept on a sign-in when the previous account is unknown',
    edits: [
      {
        file: AUTH,
        find: "        const dropsChatSettings = account === 'other' || (account === 'unknown' && signIn);\n",
        replace: "        const dropsChatSettings = account === 'other';\n",
      },
    ],
    kills: [A4],
  },
  {
    id: 'MS7',
    name: 'the prompt, q and submit keys kept when the chat settings are dropped',
    edits: [
      {
        file: REDIRECT,
        find: "  ...Object.keys(tQueryParamsSchema.shape),\n  'prompt',\n  'q',\n  'submit',\n",
        replace: '  ...Object.keys(tQueryParamsSchema.shape),\n',
      },
    ],
    kills: [A2, A4, A7, A8],
  },
  {
    id: 'MS8',
    name: "a logout whose request fails keeps the open chat's address for the next sign-in",
    edits: [
      {
        file: AUTH,
        find: "      doSetError((error as Error).message);\n      logoutRedirectRef.current ??= '/login';\n",
        replace:
          '      doSetError((error as Error).message);\n      logoutRedirectRef.current ??= buildLoginRedirectUrl();\n',
      },
    ],
    kills: [A1B],
  },
  {
    id: 'MS9',
    name: "the signed-in account read from the answer's `id` only",
    edits: [
      {
        file: REDIRECT,
        find: '  const id = user?.id ?? user?._id;\n',
        replace: '  const id = user?.id;\n',
      },
    ],
    kills: [A5],
  },
  {
    id: 'MS10',
    name: 'the signed-in user kept as the answer gave it',
    edits: [
      {
        file: AUTH,
        find: '        const user = withAccountId(userContext.user);\n',
        replace: '        const user = userContext.user;\n',
      },
    ],
    kills: [A10],
  },
  {
    id: 'C1',
    name: "an answer with no account id reads as the tab's last account",
    edits: [
      {
        file: REDIRECT,
        find: "  return id == null ? '' : String(id);\n",
        replace:
          "  return id == null || id === '' ? (sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY) ?? '') : String(id);\n",
      },
    ],
    kills: [A11],
  },
  {
    id: 'C1b',
    name: 'an empty account id is the same account',
    edits: [
      {
        file: REDIRECT,
        find: "  if (!userId) return 'unknown';\n",
        replace: "  if (!userId) return 'same';\n",
      },
    ],
    kills: [A11],
  },
  {
    id: 'C2',
    name: "the signed-in user kept as the answer gave it on a sign-in's path (the form, and another site's)",
    edits: [
      {
        file: AUTH,
        find: '        const user = withAccountId(userContext.user);\n',
        replace:
          '        const user = signIn ? userContext.user : withAccountId(userContext.user);\n',
      },
    ],
    kills: [A8],
  },
  {
    id: 'MS11',
    name: "a page load as another account than the tab's last skips the clear",
    edits: [
      {
        file: AUTH,
        find: "            try {\n              await clearStates();\n            } catch (clearError) {\n              console.error('Clearing the previous account state failed:', clearError);\n            } finally {\n              clearLocalStorage();\n            }\n            endSessionClientState();\n",
        replace: '',
      },
    ],
    kills: [A16, A17],
  },
  {
    id: 'MS12',
    name: "a page load ignores the saved data's owner",
    edits: [
      {
        file: AUTH,
        find: '          const clears = storageOwnerDiffers(user);\n',
        replace: '          const clears = false;\n',
      },
    ],
    kills: [A15, A16, A24],
  },
  {
    id: 'MS13',
    name: "a page load writes the saved data's owner before it compares",
    edits: [
      {
        file: AUTH,
        find: '          const clears = storageOwnerDiffers(user);\n',
        replace:
          '          recordStorageOwner(user);\n          const clears = storageOwnerDiffers(user);\n',
      },
    ],
    kills: [A15, A16],
  },
  {
    id: 'MS14',
    name: 'saved data with no owner written counts as the same account',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '    if (owner == null) return hasPerUserStorage();\n',
        replace: '    if (owner == null) return false;\n',
      },
    ],
    kills: [A15],
  },
  {
    id: 'MS16',
    name: "a key that holds nothing of one account's own counts as saved data",
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '    (key) => key !== LocalStorageKeys.STORAGE_OWNER && isPerUserStorageKey(key),\n',
        replace:
          '    (key) =>\n      key !== LocalStorageKeys.STORAGE_OWNER &&\n      (Object.values(LocalStorageKeys) as string[]).some((prefix) => key.startsWith(prefix)),\n',
      },
    ],
    kills: [A18],
  },
  {
    id: 'MS15',
    name: 'a page load signs in without waiting for the clear',
    edits: [
      {
        file: AUTH,
        find: '              await clearStates();\n',
        replace: '              void clearStates();\n',
      },
    ],
    kills: [A16],
  },
  {
    id: 'MS17',
    name: 'a per-user save made whoever owns the saved data (the write guard removed)',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '  if (isPerUserStorageKey(key) && !storageOwnedByThisTab()) {\n',
        replace: '  if (false) {\n',
      },
    ],
    kills: [A19, A20],
  },
  {
    id: 'MS18',
    name: 'a per-user save refused only for another owner, not for none',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '    return owner != null && owner === storageTabAccount;\n',
        replace: '    return owner == null || owner === storageTabAccount;\n',
      },
    ],
    kills: [A20],
  },
  {
    id: 'MS19',
    name: "a page load as another account than the tab's last clears localStorage too",
    edits: [
      {
        file: AUTH,
        find: '          const clears = storageOwnerDiffers(user);\n',
        replace:
          "          const clears = (sessionStorage.getItem('signed_in_account') ?? accountIdOf(user)) !== accountIdOf(user) || storageOwnerDiffers(user);\n",
      },
    ],
    kills: [A23],
  },
  {
    id: 'MS20',
    name: "a page load as another account than the tab's last skips the tab's account-change handler",
    edits: [
      {
        file: AUTH,
        find: '        const finalRedirect = changed ? tabAccountChanged(followed) : followed;\n',
        replace:
          '        const finalRedirect = changed && signIn ? tabAccountChanged(followed) : followed;\n',
      },
    ],
    kills: [A22],
  },
  {
    id: 'MS23',
    name: "a sign-in in this tab as another account than its last skips the tab's account-change handler",
    edits: [
      {
        file: AUTH,
        find: '        const finalRedirect = changed ? tabAccountChanged(followed) : followed;\n',
        replace:
          '        const finalRedirect = changed && !signIn ? tabAccountChanged(followed) : followed;\n',
      },
    ],
    kills: [A26],
  },
  {
    id: 'MS21',
    name: "a page load's failed clear leaves the saved data when the sign-in stops during it (the finally dropped)",
    edits: [
      {
        file: AUTH,
        find: '            } finally {\n              clearLocalStorage();\n            }\n',
        replace: '            }\n',
      },
    ],
    kills: [A17],
  },
  {
    id: 'MS22',
    name: 'the owner written over another account, or none, with no clear',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '    if (localStorage.getItem(LocalStorageKeys.STORAGE_OWNER) !== id) {\n      clearLocalStorage();\n    }\n',
        replace: '',
      },
    ],
    kills: [A25],
  },
  {
    id: 'MS25',
    name: "the tab's in-memory paste marks kept when its account changes",
    edits: [
      {
        file: AUTH,
        find: '  forgetTabFileState();\n',
        replace: '',
      },
    ],
    kills: [A22],
  },
  {
    id: 'MS26',
    name: 'a form sign-in writes no owner of the saved data',
    edits: [
      {
        file: AUTH,
        find: '       * request was out, so `recordStorageOwner` clears again unless the owner is already this account. */\n      recordStorageOwner(user);\n',
        replace:
          '       * request was out, so `recordStorageOwner` clears again unless the owner is already this account. */\n',
      },
    ],
    kills: [A27],
  },
  {
    id: 'MS28',
    name: 'the owner written over none with no clear (only another owner clears)',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '    if (localStorage.getItem(LocalStorageKeys.STORAGE_OWNER) !== id) {\n',
        replace:
          '    const written = localStorage.getItem(LocalStorageKeys.STORAGE_OWNER);\n    if (written != null && written !== id) {\n',
      },
    ],
    kills: [A30],
  },
  {
    id: 'MS29',
    name: "the tab's account-change handler leaves file-deletion retention shut",
    edits: [
      {
        file: AUTH,
        find: '  openFileDeletionRetention();\n  resetStorageAtoms();\n',
        replace: '  resetStorageAtoms();\n',
      },
    ],
    kills: [A22, A26],
  },
  {
    id: 'MS30',
    name: 'a second writer of the owner in the helper, by bracket assignment',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '  storageTabAccount = accountIdOf(user);\n',
        replace:
          '  storageTabAccount = accountIdOf(user);\n  localStorage[LocalStorageKeys.STORAGE_OWNER] = storageTabAccount;\n',
      },
    ],
    kills: [S3],
  },
  {
    id: 'MS31',
    name: "the storage atoms kept as they were when the tab's account changes",
    edits: [
      {
        file: AUTH,
        find: '  resetStorageAtoms();\n',
        replace: '',
      },
    ],
    kills: [A26, A31],
  },
  {
    id: 'MS32',
    name: 'a storage atom read when its module loads',
    edits: [
      {
        file: JOTAI_UTILS,
        find: '  const slotAtom = atom<Slot<T>>({ value: UNREAD });\n',
        replace:
          '  const slotAtom = atom<Slot<T>>({ value: storage.getItem(key, defaultValue) });\n',
      },
    ],
    kills: [MP1, FV1],
  },
  {
    id: 'MS33',
    name: "New Chat's cleanup deletes from a tab whose saves are refused",
    edits: [
      {
        file: NEW_CHAT,
        find: '      if (discardable.length > 0 && deferredDeletionsAllowed()) {\n',
        replace: '      if (discardable.length > 0) {\n',
      },
    ],
    kills: [TS1],
  },
  {
    id: 'MS34',
    name: "the new conversation's discard deletes from a tab whose saves are refused",
    edits: [
      {
        file: NEW_CONVO,
        find: '          if (deletableFiles.length > 0 && deferredDeletionsAllowed()) {\n',
        replace: '          if (deletableFiles.length > 0) {\n',
      },
    ],
    kills: [TS3],
  },
  {
    id: 'MS35',
    name: 'the temporary files are deleted at load from a tab whose saves are refused',
    edits: [
      {
        file: PRESENTATION,
        find: '    if (files.length === 0 || !deferredDeletionsAllowed()) {\n',
        replace: '    if (files.length === 0) {\n',
      },
    ],
    kills: [TS4],
  },
  {
    id: 'MS36',
    name: "a detached paste's server record is deleted from a tab whose saves are refused",
    edits: [
      {
        file: PASTE_EDIT,
        find: '      if (draftOwned && deferredDeletionsAllowed()) {\n',
        replace: '      if (draftOwned) {\n',
      },
    ],
    kills: [TS5],
  },
  {
    id: 'MS37',
    name: 'the retry of retained and pending deletions runs in a tab whose saves are refused',
    edits: [
      {
        file: NEW_CHAT,
        find: '    if (!deferredDeletionsAllowed()) {\n      return;\n    }\n    /** Another mounted instance',
        replace: '    /** Another mounted instance',
      },
    ],
    kills: [TS2],
  },
  {
    id: 'MS38',
    name: 'the sent-paste marks cleared with the session again',
    edits: [
      {
        file: LOCAL_STORAGE,
        find: '  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),\n',
        replace:
          "  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER) || key === 'librechat-submitted-paste-file-ids',\n",
      },
    ],
    kills: [A33, LEDGER_KEPT_ON_SIGN_OUT, LEDGER_KEPT_ON_FRESH_LOAD],
  },
  {
    id: 'MS39',
    name: 'the MCP pin left out of the storage atoms an account change resets',
    edits: [
      {
        file: JOTAI_UTILS,
        find: '  storageAtomSlots.add(slotAtom as unknown as PrimitiveAtom<Slot<unknown>>);\n',
        replace:
          "  if (key !== 'PIN_MCP_') storageAtomSlots.add(slotAtom as unknown as PrimitiveAtom<Slot<unknown>>);\n",
      },
    ],
    kills: [A32],
  },
  {
    id: 'MS40',
    name: 'the MCP server choices left out of the storage atoms an account change resets',
    edits: [
      {
        file: JOTAI_UTILS,
        find: '  storageAtomSlots.add(slotAtom as unknown as PrimitiveAtom<Slot<unknown>>);\n',
        replace:
          "  if (!key.startsWith('LAST_MCP_')) storageAtomSlots.add(slotAtom as unknown as PrimitiveAtom<Slot<unknown>>);\n",
      },
    ],
    kills: [A32],
  },
  {
    id: 'MB1',
    name: 'the picker shows a name with its bidi controls',
    edits: [
      {
        file: ENDPOINTS_HOOK,
        find: '          result.modelNames = pickerNames(mindStoneModelNames);\n',
        replace: '          result.modelNames = mindStoneModelNames;\n',
      },
    ],
    kills: [P9],
  },
  {
    id: 'MB2',
    name: 'a shown agent name keeps its bidi controls (the caption)',
    edits: [
      {
        file: NAMES_HOOK,
        find: "    .replace(HIDDEN_IN_NAME, '')\n",
        replace:
          "    .replace(HIDDEN_IN_NAME, (c) => (/[\\u202A-\\u202E\\u2066-\\u2069]/.test(c) ? c : ''))\n",
      },
    ],
    kills: [CV4],
  },
  {
    id: 'MB3',
    name: 'the mention list shows a name with its bidi controls',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const name = isMindStone ? withoutBidiControls(names?.[model]) : undefined;\n',
        replace: '  const name = isMindStone ? names?.[model] : undefined;\n',
      },
    ],
    kills: [MENTION_BIDI],
  },
  {
    id: 'MB4',
    name: 'the favorites list shows a name with its bidi controls',
    edits: [
      {
        file: FAVORITE,
        find: '      (isMindStoneModel ? withoutBidiControls(mindStoneNames?.[props.item.model]) : undefined) ??\n',
        replace: '      (isMindStoneModel ? mindStoneNames?.[props.item.model] : undefined) ??\n',
      },
    ],
    kills: [FAVORITE_BIDI],
  },
  {
    id: 'MS4',
    name: "'owns an agent' decided from the names answer again (the one-agent shortcut before it)",
    edits: [
      {
        file: ENDPOINTS_HOOK,
        find: '          result.ownsAgent = menuModels.some(isOwnAgentModel);\n',
        replace: '          result.ownsAgent = listed.some(isOwnAgentModel);\n',
      },
    ],
    kills: [P5_WINDOW],
  },
  {
    id: 'MS5',
    name: "the header shows the caller's own agent by its raw id until it is named",
    edits: [
      {
        file: PICKER_UTILS,
        find: "      return localize('com_mindstone_picker_your_agent');\n",
        replace: '      return selectedValues.model;\n',
      },
    ],
    kills: [
      P8('while the names answer is slow'),
      P8('when the names read fails'),
      P8('when the names come back empty (the server could not read the list)'),
    ],
    killsAll: true,
  },
];

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-own-agents-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-own-agents-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
}

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Throws when the file does not parse as what it is: JavaScript by `node --check`, TypeScript by the compiler. */
function checkParses(path) {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.js')) {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    return;
  }
  const result = ts.transpileModule(text, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/**
 * Runs the given spec files of one workspace in one jest run; returns, per file, whether its suite
 * ran and { name -> { status, assertion } }.
 */
function runSpecs(workspace, files, namesByFile) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', ...files, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    { cwd: join(ROOT, workspace), encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return new Map(files.map((file) => [file, { ran: false, results: {} }]));
  }
  const byFile = new Map();
  for (const file of files) {
    const suite = report.testResults.find((r) => r.name.endsWith(file));
    const ran =
      Boolean(suite) &&
      !/Test suite failed to run/.test(suite.message ?? '') &&
      (suite.assertionResults ?? []).length > 0;
    const results = {};
    for (const name of namesByFile.get(file) ?? []) {
      const found = suite?.assertionResults?.find((r) => r.fullName === name);
      results[name] = found
        ? {
            status: found.status,
            assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
          }
        : { status: 'missing', assertion: false };
    }
    byFile.set(file, { ran, results });
  }
  return byFile;
}

/** Runs every named test, grouped by workspace; returns [workspace, file, name, ran, result] rows. */
function runKills(kills) {
  const byWorkspace = new Map();
  for (const [workspace, file, name] of kills) {
    if (!byWorkspace.has(workspace)) byWorkspace.set(workspace, new Map());
    const files = byWorkspace.get(workspace);
    files.set(file, [...new Set([...(files.get(file) ?? []), name])]);
  }
  const rows = [];
  for (const [workspace, files] of byWorkspace) {
    const results = runSpecs(workspace, [...files.keys()], files);
    for (const [file, names] of files) {
      const { ran, results: byName } = results.get(file);
      for (const name of names) rows.push([workspace, file, name, ran, byName[name]]);
    }
  }
  return rows;
}

let problems = 0;
const table = [];

console.log('-- control run (unmutated)');
const controlKills = selected.flatMap((m) => m.kills);
for (const [, file, name, ran, result] of runKills(controlKills)) {
  if (!ran || result.status !== 'passed') {
    problems += 1;
    console.log(
      `FAIL control ${file}: "${name}" is ${ran ? result.status : 'not run'} on the unmutated code`,
    );
  }
}
await tick();
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const originals = new Map();
  let applied = true;
  for (const edit of mutant.edits) {
    const path = join(ROOT, edit.file);
    if (!originals.has(path)) originals.set(path, readFileSync(path, 'utf8'));
    const current = readFileSync(path, 'utf8');
    const count = current.split(edit.find).length - 1;
    if (count !== 1) {
      applied = false;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${edit.file}`,
      );
      break;
    }
    mutated.set(path, originals.get(path));
    writeFileSync(path, current.replace(edit.find, edit.replace));
  }
  if (!applied) {
    problems += 1;
    restoreAll();
    table.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  let verdict = 'SURVIVED';
  try {
    for (const path of originals.keys()) checkParses(path);
    const killedBy = [];
    for (const [, file, name, ran, result] of runKills(mutant.kills)) {
      if (!ran) {
        console.log(`   ${mutant.id}: ${file} did not run (crash, not a kill)`);
        continue;
      }
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    const killed = mutant.killsAll ? killedBy.length === mutant.kills.length : killedBy.length > 0;
    if (killed) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: survived${mutant.killsAll ? ` (killed by ${killedBy.length} of the ${mutant.kills.length} it must fail)` : ''}`,
      );
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restoreAll();
  }
  table.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of table) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${table.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
