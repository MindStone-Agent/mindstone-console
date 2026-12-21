#!/usr/bin/env node
/**
 * Mutation check for the header agent picker for Admins and who answered (console #250): the picker's
 * "Your agents" heading and New agent row (EndpointItem.tsx), the New agent dialog and its host
 * (NewAgentDialog.tsx, ModelSelector.tsx, ModelSelectorContext.tsx), the model list the menu shows
 * (useMindStoneModelNames.ts), the names route's `answeredBy` (api/server/routes/mindstoneModelNames.js),
 * the label rule and the four places that label a reply, and the MindStone endpoint's real
 * configuration (mindstone/librechat.yaml) for what a chat, a title and a summary send.
 *
 * Each mutant breaks one rule in the real code or configuration; a test named for that rule must
 * then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is
 *   stale);
 * - every file it changes parses: `typescript.transpileModule` for TypeScript, `node --check` for
 *   JavaScript, `JSON.parse` for JSON, the YAML loader for YAML;
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first). The control run
 *   also runs the captured-body spec's positive control, which must pass: it shows the capture sees
 *   a model override when one is sent.
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The specs run from their own workspaces (client,
 * api, packages/api); no packages are rebuilt (no mutant touches packages/api's source).
 *
 *   node scripts/mindstone-agent-picker-mutation.mjs               # every mutant
 *   node scripts/mindstone-agent-picker-mutation.mjs --only P3,D2  # mutants with these ids (or names containing them)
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
const yaml = require('js-yaml');

const CLIENT = 'client';
const API = 'api';
const PKG = 'packages/api';

const ENDPOINTS = 'client/src/components/Chat/Menus/Endpoints';
const ITEM = `${ENDPOINTS}/components/EndpointItem.tsx`;
const SELECTOR = `${ENDPOINTS}/ModelSelector.tsx`;
const SELECTOR_CONTEXT = `${ENDPOINTS}/ModelSelectorContext.tsx`;
const DIALOG = 'client/src/components/MindStone/agents/NewAgentDialog.tsx';
const NAMES_HOOK = 'client/src/hooks/Endpoint/useMindStoneModelNames.ts';
const MESSAGE_ACTIONS = 'client/src/hooks/Messages/useMessageActions.tsx';
const CONVO = 'client/src/components/Conversations/Convo.tsx';
const SEARCH_MESSAGE = 'client/src/components/Chat/Messages/SearchMessage.tsx';
const CONVO_ICON = 'client/src/components/Conversations/ConversationEndpointIcon.tsx';
const ROUTE = 'api/server/routes/mindstoneModelNames.js';
const YAML = 'mindstone/librechat.yaml';

const PICKER_SPEC =
  'src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.agentPicker.spec.tsx';
const ITEM_SPEC = 'src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx';
const DIALOG_SPEC = 'src/components/MindStone/agents/__tests__/NewAgentDialog.spec.tsx';
const HOOK_SPEC = 'src/hooks/Endpoint/__tests__/useMindStoneAgentName.spec.tsx';
const MESSAGE_SPEC = 'src/components/Chat/Messages/ui/__tests__/MessageRender.agentName.spec.tsx';
const CONVO_SPEC = 'src/components/Conversations/__tests__/Convo.agentName.spec.tsx';
const SEARCH_SPEC = 'src/components/Chat/Messages/__tests__/SearchMessage.agentName.spec.tsx';
const ICON_SPEC =
  'src/components/Conversations/__tests__/ConversationEndpointIcon.agentName.spec.tsx';
const ROUTE_SPEC = 'server/routes/__tests__/mindstoneModelNames.spec.js';
const WIRE_SPEC = 'src/agents/__tests__/mindstoneNoModelOverride.spec.ts';

const ADMINS = 'the header agent picker for Admins';
const USERS = 'the header picker for Users';
const picker = (name) => [CLIENT, PICKER_SPEC, `${ADMINS} ${name}`];
const userPicker = (name) => [CLIENT, PICKER_SPEC, `${USERS} ${name}`];
const dialog = (name) => [CLIENT, DIALOG_SPEC, `NewAgentDialog ${name}`];
const HOOK_DESCRIBE =
  'who answered (#250): a model the User cannot address reads as the agent that answered it';
const hook = (name) => [CLIENT, HOOK_SPEC, `${HOOK_DESCRIBE} ${name}`];
const NAMES_204 = 'MindStone model names (#53) who gets which names (#204)';
const route = (name) => [API, ROUTE_SPEC, `${NAMES_204} who answered (#250) ${name}`];
const wire = (name) => [PKG, WIRE_SPEC, `no model override on the wire (#250) ${name}`];

const SITE_KILLS = [
  [
    CLIENT,
    MESSAGE_SPEC,
    "the reply sender label for a MindStone agent a reply from an agent outside the User's list is headed with default's name",
  ],
  [
    CLIENT,
    CONVO_SPEC,
    "a MindStone conversation's row names its agent for screen readers a conversation with an agent outside the User's list is described with default's name",
  ],
  [
    CLIENT,
    SEARCH_SPEC,
    "a MindStone reply in search results a reply from an agent outside the User's list is headed with default's name",
  ],
  [
    CLIENT,
    ICON_SPEC,
    "the conversation list icon for a MindStone conversation names default in the tooltip for an agent outside the User's list",
  ],
];

/** Tests that must pass on the unmutated code though no mutant names them: the positive control. */
const CONTROLS = [wire('the capture sees an override when one is sent')];

const NEW_ROW = '      {agentPicker && <MindStoneNewAgentRow />}\n';
const CHAT_PRESET =
  '      newConversation({ preset: { endpoint: MINDSTONE_ENDPOINT, model: `mindstone/${agent.id}` } });\n';

/**
 * Each mutant: its edits (one exact replacement each), and the tests (workspace, spec, full name)
 * any of which must kill it.
 */
const MUTANTS = [
  {
    id: 'P1',
    name: 'Your agents heading dropped for Admins',
    edits: [{ file: ITEM, find: '      {agentPicker ? (\n', replace: '      {false ? (\n' }],
    kills: [
      picker(
        'Admin, two agents: the menu is headed Your agents and lists each agent by name with its description',
      ),
    ],
  },
  {
    id: 'P2',
    name: 'New agent row not rendered for Admins',
    edits: [{ file: ITEM, find: NEW_ROW, replace: '' }],
    kills: [picker('Admin: New agent is the last row')],
  },
  {
    id: 'P3',
    name: 'New agent row placed before the agent rows',
    edits: [
      { file: ITEM, find: NEW_ROW, replace: '' },
      {
        file: ITEM,
        find: '      {agentPicker ? (\n',
        replace: `${NEW_ROW}      {agentPicker ? (\n`,
      },
    ],
    kills: [
      picker('Admin: New agent is the last row'),
      picker('Admin: New agent stays last while searching, and the search never hides it'),
    ],
  },
  {
    id: 'P4',
    name: 'New agent row filtered by the search text',
    edits: [
      {
        file: ITEM,
        find: NEW_ROW,
        replace: '      {agentPicker && !searchValue && <MindStoneNewAgentRow />}\n',
      },
    ],
    kills: [picker('Admin: New agent stays last while searching, and the search never hides it')],
  },
  {
    id: 'P5',
    name: 'one-agent single row kept for Admins',
    edits: [
      {
        file: ITEM,
        find: '  const onlyModel = hasGroupedSpecs || isAdmin ? undefined : mindStoneOnlyModel(endpoint);\n',
        replace:
          '  const onlyModel = hasGroupedSpecs ? undefined : mindStoneOnlyModel(endpoint);\n',
      },
    ],
    kills: [
      picker('Admin, only the default agent: the row opens the menu with that agent and New agent'),
    ],
  },
  {
    id: 'P6',
    name: 'New agent row shown to every role',
    edits: [
      {
        file: ITEM,
        find: '  const isAdmin = user?.role === SystemRoles.ADMIN;\n',
        replace: '  const isAdmin = true;\n',
      },
    ],
    kills: [
      userPicker('User, one agent: one row that selects it, no menu, no New agent'),
      userPicker('User, two agents: the menu as today, no heading, no New agent'),
    ],
  },
  {
    id: 'P7',
    name: 'one-agent rule dropped for everyone',
    edits: [
      {
        file: ITEM,
        find: '  const onlyModel = hasGroupedSpecs || isAdmin ? undefined : mindStoneOnlyModel(endpoint);\n',
        replace: '  const onlyModel: string | undefined = undefined;\n',
      },
    ],
    kills: [
      userPicker('User, one agent: one row that selects it, no menu, no New agent'),
      [
        CLIENT,
        ITEM_SPEC,
        'EndpointItem an endpoint with one model gives MindStone with one agent a row that selects the agent, with no menu inside',
      ],
    ],
  },
  {
    id: 'P8',
    name: 'the menu lists every model the gateway sends',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  return agents.length > 0 ? agents : models;\n',
        replace: '  return models;\n',
      },
    ],
    kills: [picker('Admin: a provider model the gateway lists is not a row')],
  },
  {
    id: 'P9',
    name: 'New agent row waits for the names',
    edits: [
      {
        file: ITEM,
        find: NEW_ROW,
        replace: '      {agentPicker && endpoint.modelNames && <MindStoneNewAgentRow />}\n',
      },
    ],
    kills: [
      picker('Admin, names not read yet: rows show ids, New agent is there and opens the dialog'),
    ],
  },
  {
    id: 'D1',
    name: 'dialog form in the user scope',
    edits: [
      {
        file: DIALOG,
        find: '<AgentForm scope="admin" mode="create"',
        replace: '<AgentForm scope="user" mode="create"',
      },
    ],
    kills: [
      dialog(
        'the dialog holds AgentForm in the Admin scope, create mode: it reads /api/mindstone/admin/agents/options',
      ),
    ],
  },
  {
    id: 'D2',
    name: 'dialog rendered inside the menu content',
    edits: [
      {
        file: SELECTOR,
        find: '      {newAgentOpen && <NewAgentDialog onClose={closeNewAgent} onCreated={handleNewAgentCreated} />}\n',
        replace: '',
      },
      {
        file: ITEM,
        find: "import { useAuthContext, useFavorites, useLocalize } from '~/hooks';\n",
        replace:
          "import { useAuthContext, useFavorites, useLocalize } from '~/hooks';\n" +
          "import NewAgentDialog from '~/components/MindStone/agents/NewAgentDialog';\n",
      },
      {
        file: ITEM,
        find: '  const { openNewAgent } = useModelSelectorContext();\n  return (\n    <MenuItem\n',
        replace:
          '  const { openNewAgent, newAgentOpen, closeNewAgent, handleNewAgentCreated } =\n' +
          '    useModelSelectorContext();\n' +
          '  return (\n' +
          '    <>\n' +
          '    {newAgentOpen && (\n' +
          '      <NewAgentDialog onClose={closeNewAgent} onCreated={handleNewAgentCreated} />\n' +
          '    )}\n' +
          '    <MenuItem\n',
      },
      {
        file: ITEM,
        find: '    </MenuItem>\n  );\n};\n\n/**\n * Lazily-rendered',
        replace: '    </MenuItem>\n    </>\n  );\n};\n\n/**\n * Lazily-rendered',
      },
    ],
    kills: [picker('choosing New agent closes the menu and leaves the dialog open')],
  },
  {
    id: 'D3',
    name: 'save selects the new agent in the open conversation',
    edits: [
      {
        file: SELECTOR_CONTEXT,
        find: CHAT_PRESET,
        replace:
          '      handleSelectModel(\n' +
          '        mappedEndpoints.find((item) => item.value === MINDSTONE_ENDPOINT) as Endpoint,\n' +
          '        `mindstone/${agent.id}`,\n' +
          '      );\n',
      },
    ],
    kills: [
      picker(
        'Save: one POST to /api/mindstone/admin/agents, then the dialog closes and a new chat opens on mindstone/<id>',
      ),
    ],
  },
  {
    id: 'D4',
    name: 'dialog closes on any answer, refusals included',
    edits: [
      {
        file: DIALOG,
        find: 'data-testid="ms-new-agent-dialog-body">',
        replace: 'data-testid="ms-new-agent-dialog-body" onSubmit={onClose}>',
      },
    ],
    kills: [
      dialog('a 409 name_taken shows under Name and the dialog stays open'),
      picker('a 409 name_taken shows under Name and the dialog stays open'),
    ],
  },
  {
    id: 'D5',
    name: 'Cancel not wired: the dialog stays open',
    edits: [{ file: DIALOG, find: 'onCancel={onClose}', replace: 'onCancel={() => undefined}' }],
    kills: [dialog('Cancel and Escape send no request and close the dialog')],
  },
  {
    id: 'D6',
    name: "New agent row disabled when creating isn't allowed",
    edits: [
      {
        file: ITEM,
        find: '      onClick={openNewAgent}\n',
        replace: '      onClick={openNewAgent}\n      disabled\n',
      },
    ],
    kills: [
      picker(
        "with canCreate false, New agent still opens the dialog, which shows the gateway's reason",
      ),
    ],
  },
  {
    id: 'A1',
    name: "answeredBy left out of a User's answer",
    edits: [
      {
        file: ROUTE,
        find: '  return { names: only(all.names, ids), descriptions: only(all.descriptions, ids), answeredBy };\n',
        replace:
          '  return { names: only(all.names, ids), descriptions: only(all.descriptions, ids) };\n',
      },
    ],
    kills: [
      route(
        "a User's answer says an agent outside their list is answered by default, and lists only their own agents",
      ),
    ],
  },
  {
    id: 'A2',
    name: 'Admins given answeredBy',
    edits: [
      {
        file: ROUTE,
        find: '  if (isMindStoneAdmin(user)) return all;\n',
        replace:
          '  if (isMindStoneAdmin(user)) return { ...all, answeredBy: answeredByFor(Object.keys(all.names)) };\n',
      },
    ],
    kills: [route("an Admin's answer has no answeredBy")],
  },
  {
    id: 'A3',
    name: "answeredBy lists the agents the User can't use",
    edits: [
      {
        file: ROUTE,
        find: '  const answeredBy = answeredByFor(ids);\n',
        replace: '  const answeredBy = answeredByFor(Object.keys(all.names));\n',
      },
    ],
    kills: [
      [
        API,
        ROUTE_SPEC,
        `${NAMES_204} doesn't give a User an Admins-only agent's name or description, and asks the gateway with the User's own id and role`,
      ],
      route(
        "a User's answer says an agent outside their list is answered by default, and lists only their own agents",
      ),
    ],
  },
  {
    id: 'A4',
    name: 'answeredBy kept in the shared cache',
    edits: [
      {
        file: ROUTE,
        find: '  const answeredBy = answeredByFor(ids);\n',
        replace: '  const answeredBy = (all.answeredBy ??= answeredByFor(ids));\n',
      },
    ],
    kills: [
      route(
        "each User's rule is their own, worked out on each request and never kept for the next caller",
      ),
      [
        API,
        ROUTE_SPEC,
        `${NAMES_204} never gives one user's list to another, in either order, one after another or together`,
      ],
    ],
  },
  {
    id: 'A5',
    name: 'answeredBy sent with an empty list when the read fails',
    edits: [
      {
        file: ROUTE,
        find: '    return NOTHING;\n  }\n  const answeredBy = answeredByFor(ids);\n',
        replace:
          '    return { ...NOTHING, answeredBy: answeredByFor([]) };\n  }\n  const answeredBy = answeredByFor(ids);\n',
      },
    ],
    kills: [route("no answeredBy when the User's list can't be read")],
  },
  {
    id: 'H1',
    name: 'answeredBy ignored by the hook',
    edits: [
      {
        file: NAMES_HOOK,
        find: '    () => mindStoneAgentName(endpoint, model, names, answeredBy),\n',
        replace: '    () => mindStoneAgentName(endpoint, model, names),\n',
      },
    ],
    kills: [hook("an agent outside the User's list reads default's name"), ...SITE_KILLS],
  },
  {
    id: 'H2',
    name: "answeredBy applied before the agent's own name",
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const answering = names?.[model] === undefined ? answeringModel(model, answeredBy) : model;\n',
        replace: '  const answering = answeringModel(model, answeredBy);\n',
      },
    ],
    kills: [hook('an agent in the names keeps its own name')],
  },
  {
    id: 'H3',
    name: 'ua- ids relabelled',
    edits: [
      {
        file: NAMES_HOOK,
        find: "  if (rule === null || !model.startsWith('mindstone/') || model.startsWith('mindstone/ua-')) {\n",
        replace: "  if (rule === null || !model.startsWith('mindstone/')) {\n",
      },
    ],
    kills: [hook('a ua- id is never relabelled')],
  },
  {
    id: 'H4',
    name: 'relabelled when there is no answeredBy',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const rule = answeredBy ?? null;\n',
        replace: "  const rule = answeredBy ?? { otherwise: 'mindstone/default', listed: [] };\n",
      },
    ],
    kills: [hook('no answeredBy (Admin, failed read): a model in neither list keeps the sender')],
  },
  {
    id: 'H5',
    name: "the model id shown when default's name is unknown",
    edits: [
      {
        file: NAMES_HOOK,
        find: '  return agentDisplayName(name);\n',
        replace: '  return agentDisplayName(name ?? model);\n',
      },
    ],
    kills: [hook("default's name unknown: the sender, never the model id")],
  },
  {
    id: 'S1',
    name: 'reply header ignores the agent name',
    edits: [
      {
        file: MESSAGE_ACTIONS,
        find: '      return agentName?.text ?? message?.sender;\n',
        replace: '      return message?.sender;\n',
      },
    ],
    kills: [SITE_KILLS[0]],
  },
  {
    id: 'S2',
    name: 'row ignores the agent name',
    edits: [
      {
        file: CONVO,
        find: '          agentName={agentName?.full}\n',
        replace: '          agentName={undefined}\n',
      },
    ],
    kills: [SITE_KILLS[1]],
  },
  {
    id: 'S3',
    name: 'search result ignores the agent name',
    edits: [
      {
        file: SEARCH_MESSAGE,
        find: "    return agentName?.text ?? message?.sender ?? '';\n",
        replace: "    return message?.sender ?? '';\n",
      },
    ],
    kills: [SITE_KILLS[2]],
  },
  {
    id: 'S4',
    name: 'icon tooltip ignores the agent name',
    edits: [
      {
        file: CONVO_ICON,
        find: '      label={agentName?.full}\n',
        replace: '      label={undefined}\n',
      },
    ],
    kills: [SITE_KILLS[3]],
  },
  {
    id: 'C1',
    name: "a model override added to the MindStone endpoint's request params",
    edits: [
      {
        file: YAML,
        find: '      addParams:\n        maxRetries: 0\n',
        replace:
          '      addParams:\n        maxRetries: 0\n        metadata:\n          model: provider/model-x\n',
      },
    ],
    kills: [
      wire('a chat turn names mindstone/researcher and sends no model override'),
      wire('a title request names mindstone/title and sends no model override'),
      wire('a summary request names mindstone/summary and sends no model override'),
    ],
    /** C1 must fail all three request kinds, not just one. */
    killsAll: true,
  },
  {
    id: 'C2',
    name: 'titles sent to another model',
    edits: [
      {
        file: YAML,
        find: "      titleModel: 'mindstone/title'\n",
        replace: "      titleModel: 'provider/model-x'\n",
      },
    ],
    kills: [wire('a title request names mindstone/title and sends no model override')],
  },
  {
    id: 'C3',
    name: 'summaries sent to another model',
    edits: [
      {
        file: YAML,
        find: "  model: 'mindstone/summary'\n",
        replace: "  model: 'provider/model-x'\n",
      },
    ],
    kills: [wire('a summary request names mindstone/summary and sends no model override')],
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
      `FAIL usage: node scripts/mindstone-agent-picker-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agent-picker-mutation-'));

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

/** Throws when the file does not parse as what it is. */
function checkParses(path) {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.json')) {
    JSON.parse(text);
    return;
  }
  if (path.endsWith('.yaml')) {
    yaml.load(text);
    return;
  }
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
const controlKills = [...selected.flatMap((m) => m.kills), ...CONTROLS];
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
console.log(
  'ok control: every named test passes on the unmutated code, and the positive control sees an override',
);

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
