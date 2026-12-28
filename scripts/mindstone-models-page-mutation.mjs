#!/usr/bin/env node
/**
 * Mutation check for the Models page (MindStone-Agent #534): the available models and how each provider's
 * models are listed, the default model for new agents and the model new agents start on, each agent's own
 * model, the Providers and Agents links, and the raw `agents` section behind advanced settings in Settings.
 *
 * Each mutant breaks one rule, and the tests named for it must then fail. A mutant counts as killed only when
 * all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - every test named for it fails on an assertion: a matcher result in the test's failure, or a Testing
 *   Library query that finds no element (`TestingLibraryElementError`), in a suite that ran. A crash, such as
 *   a TypeError, is no kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early (SIGINT, SIGTERM, SIGHUP, a
 * thrown error, any exit).
 *
 *   node scripts/mindstone-models-page-mutation.mjs              # every mutant
 *   node scripts/mindstone-models-page-mutation.mjs --only M1,M28  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const WORKSPACE = 'client';
const VIEW = 'client/src/components/MindStone/ModelsView.tsx';
const SETTINGS = 'client/src/components/MindStone/modelSettings.ts';
const AGENTS_PAGE = 'client/src/components/MindStone/agentsPage.ts';
const SETTINGS_VIEW = 'client/src/components/MindStone/SettingsView.tsx';

const PAGE_SPEC = 'src/components/MindStone/__tests__/ModelsView.spec.tsx';
const UNIT_SPEC = 'src/components/MindStone/__tests__/modelSettings.available.spec.ts';
const SECTION_SPEC = 'src/components/MindStone/__tests__/SettingsView.agentsSection.spec.tsx';

const D297 = 'Models page (MindStone-Agent #297)';
const D534 = 'Models page: available models and the default for new agents (MindStone-Agent #534)';
const DPROV = "Models page: providers and each provider's models (MindStone-Agent #534)";
const DSECTION = 'MindStone settings: the raw agents section is behind advanced settings';

/** A test, by its describe block and title, as jest's fullName joins them. */
const test = (file, describe, title) => [file, `${describe} ${title}`];
const page = (describe, title) => test(PAGE_SPEC, describe, title);
const unit = (describe, title) => test(UNIT_SPEC, describe, title);
const section = (title) => test(SECTION_SPEC, DSECTION, title);

const ROW = {
  defaultFromList: page(
    D534,
    'lists only available models for the default, and flags a stored default outside the list',
  ),
  emptyRefused: page(D534, 'refuses an empty list before sending it, since the gateway would'),
  everyRemoves: page(D534, 'goes back to every model by removing the list'),
  orderNoChange: page(D534, 'treats the same models in another order as no change'),
  followersNamed: page(
    D534,
    'names the agents that use the default model, by the names the model menu shows',
  ),
  defaultFromSaved: page(
    D534,
    'offers the default from the saved list, not from unsaved changes to it',
  ),
  listSaveResets: page(
    D534,
    'a list save puts an unsaved default the new list leaves out back to the saved default',
  ),
  listSaveResetsFromSaved: page(
    D534,
    'a list save resets an unsaved default from the list the gateway saved, not from the checklist',
  ),
  saveGuard: page(
    D534,
    'keeps an unsaved default the saved list leaves out from being saved, when the list changed elsewhere',
  ),
  eachAgent: page(
    D534,
    "shows each agent's own model, or that it uses the default, and flags one outside the list",
  ),
  unsetDefault: page(D534, 'says no default is set when agents have nothing to follow'),
  unreadableNote: page(D534, 'says why Save is offered for a saved list the gateway cannot read'),
  duplicatesNote: page(D534, 'says why Save is offered for a saved list that names a model twice'),
  overLimit: page(D534, 'refuses a list over the gateway limit before sending it'),
  aliasRouting: page(D534, 'counts an alias of the routing default agent as following the default'),
  aliasConfigured: page(
    D534,
    'counts an alias of another configured agent as following the default',
  ),
  noAgentsLink: page(
    D534,
    'shows no link to the Agents page while the MindStone section has no such page',
  ),
  defaultNeedsKey: page(
    D534,
    'offers the default only from listed models whose provider has a key',
  ),
  noPerAgentSelects: page(
    D297,
    'has no per-agent model selects: each agent has its own model, shown read only',
  ),
  providersLink: page(DPROV, 'always links to the Providers page, with models to use'),
  everyGroups: page(
    DPROV,
    'with every model, lists what agents can choose, one closed group per provider by name',
  ),
  checklistGroups: page(
    DPROV,
    'groups the checklist the same way, by provider name, with a listed model no provider offers under its own part',
  ),
  startOutsideList: page(
    DPROV,
    'names the model new agents start on when the stored default is outside the list',
  ),
  startUnsetOrNoKey: page(
    DPROV,
    'names the model new agents start on when no default is set, or its provider has no key, and says nothing when they start on it',
  ),
  unitUnreadable: unit(
    'readAvailableModels',
    "reads a value the gateway can't read as a list as every model, as the gateway does",
  ),
  unitProblem: unit(
    'the Available models patch',
    'flags an empty list and one over the limit, which the gateway refuses',
  ),
  unitRemoves: unit(
    'the Available models patch',
    'removes the list (null) to allow every model, an unreadable stored value included',
  ),
  unitNoChange: unit('the Available models patch', 'sends nothing when nothing changed'),
  unitNote: unit(
    'the Available models patch',
    'says why a stored list is saved again: unreadable, or a model named twice',
  ),
  unitFollows: unit(
    'followsDefaultModel',
    'follows the default with no model of its own, or only an agent alias',
  ),
  unitAgentsLink: unit(
    'agentsPageLink',
    'links only once the MindStone section lists the Agents page',
  ),
  sectionHidden: section(
    'leaves the agents section out without advanced settings, and says where it went',
  ),
  sectionCloses: section(
    'offers the agents section with advanced settings on, and closes it when they go off',
  ),
};

const MUTANTS = [
  {
    id: 'M1',
    name: 'the default lists every usable model, ignoring the saved list',
    edits: [
      {
        file: VIEW,
        find: '  const allowed = usable.filter((id) => modelAllowed(allowedList, id));\n',
        replace: '  const allowed = usable;\n',
      },
    ],
    kills: [ROW.defaultFromList],
  },
  {
    id: 'M2',
    name: "a stored default outside the list isn't flagged",
    edits: [
      {
        file: VIEW,
        find: "  const defaultOutsideList = storedDefault !== '' && !modelAllowed(allowedList, storedDefault);\n",
        replace: '  const defaultOutsideList = false;\n',
      },
    ],
    kills: [ROW.startOutsideList],
  },
  {
    id: 'M3',
    name: "an empty list isn't refused",
    edits: [{ file: SETTINGS, find: "  if (count === 0) return 'empty';\n", replace: '' }],
    kills: [ROW.emptyRefused, ROW.unitProblem],
  },
  {
    id: 'M4',
    name: '"every model" writes [] instead of removing the list',
    edits: [
      {
        file: SETTINGS,
        find: '  if (choice.every) return stored === undefined ? undefined : { availableModels: null };\n',
        replace:
          '  if (choice.every) return stored === undefined ? undefined : { availableModels: [] };\n',
      },
    ],
    kills: [ROW.everyRemoves, ROW.unitRemoves],
  },
  {
    id: 'M5',
    name: 'the same models in another order count as a change',
    edits: [
      {
        file: SETTINGS,
        find: '  const same = list !== null && list.length === ids.length && ids.every((id) => list.includes(id));\n',
        replace: '  const same = list !== null && JSON.stringify(list) === JSON.stringify(ids);\n',
      },
    ],
    kills: [ROW.orderNoChange, ROW.unitNoChange],
  },
  {
    id: 'M6',
    name: 'an agent alias reads as a model of its own',
    edits: [
      {
        file: SETTINGS,
        find: '  return !own || isAgentModelAlias(own, config);\n',
        replace: '  return !own;\n',
      },
    ],
    kills: [ROW.followersNamed, ROW.unitFollows],
  },
  {
    id: 'M7',
    name: 'every agent is named as following the default',
    edits: [
      {
        file: VIEW,
        find: '  const followers = agentModels.filter((agent) => agent.own === null).map((agent) => agent.name);\n',
        replace: '  const followers = agentModels.map((agent) => agent.name);\n',
      },
    ],
    kills: [ROW.followersNamed],
  },
  {
    id: 'M8',
    name: 'the followers are named by id, not by the names the model menu shows',
    edits: [
      {
        file: VIEW,
        find: '        name: visibleText(menuAgentName(id, names.get(id))),\n',
        replace: '        name: visibleText(id),\n',
      },
    ],
    kills: [ROW.followersNamed],
  },
  {
    id: 'M9',
    name: "a stored list the gateway can't read reads as a list",
    edits: [
      {
        file: SETTINGS,
        find: '  return ids.length === value.length ? ids : null;\n',
        replace: '  return ids;\n',
      },
    ],
    kills: [ROW.unitUnreadable],
  },
  {
    id: 'M10',
    name: 'the Agents link shows with no Agents page in the MindStone section',
    edits: [
      {
        file: AGENTS_PAGE,
        find: '  return pages.some((page) => page.to === AGENTS_PAGE) ? AGENTS_PAGE : undefined;\n',
        replace: '  return pages.length >= 0 ? AGENTS_PAGE : undefined;\n',
      },
    ],
    kills: [ROW.noAgentsLink, ROW.unitAgentsLink],
  },
  {
    id: 'M11',
    name: 'the raw agents section is listed without advanced settings',
    edits: [
      {
        file: SETTINGS_VIEW,
        find: '    () => SECTIONS.filter((name) => advancedOn || !ADVANCED_SECTIONS.has(name)),\n',
        replace: '    () => SECTIONS.filter((name) => advancedOn || name !== undefined),\n',
      },
    ],
    kills: [ROW.sectionHidden],
  },
  {
    id: 'M12',
    name: 'the agents section stays open after advanced settings go off',
    edits: [
      {
        file: SETTINGS_VIEW,
        find: "    if (!sections.includes(section)) setSection('routing');\n",
        replace: '',
      },
    ],
    kills: [ROW.sectionCloses],
  },
  {
    id: 'M13',
    name: 'a per-agent model select comes back',
    edits: [
      {
        file: VIEW,
        find: '                  <li key={agent.id} data-testid={`ms-models-agent-line-${agent.id}`}>\n',
        replace:
          '                  <li key={agent.id} data-testid={`ms-models-agent-line-${agent.id}`}>\n' +
          '                    <select data-testid={`ms-models-agent-${agent.id}`} aria-label={agent.name} />\n',
      },
    ],
    kills: [ROW.noPerAgentSelects],
  },
  {
    id: 'M14',
    name: 'the default follows the unsaved checklist, not the saved list',
    edits: [
      {
        file: VIEW,
        find: '  const allowedList = useMemo(() => readAvailableModels(config), [config]);\n',
        replace:
          '  const allowedList = useMemo(\n' +
          '    () => (available.every ? null : available.ids),\n' +
          '    [available],\n' +
          '  );\n',
      },
    ],
    kills: [ROW.defaultFromSaved],
  },
  {
    id: 'M15',
    name: "the default's Save drops its saved-list guard",
    edits: [
      {
        file: VIEW,
        find: '                    !allowed.includes(defaultModel)\n',
        replace: '                    false\n',
      },
    ],
    kills: [ROW.saveGuard],
  },
  {
    id: 'M16',
    name: 'a list save leaves an unsaved default the new list leaves out in place',
    edits: [
      {
        file: VIEW,
        find:
          "      if (key === 'available') {\n" +
          '        // An unsaved default the new list leaves out goes back to the stored one.\n' +
          '        const saved = readAvailableModels(current.config ?? {});\n' +
          '        setDefaultModel((chosen) =>\n' +
          "          modelAllowed(saved, chosen) ? chosen : (current.config?.routing?.defaultModel ?? ''),\n" +
          '        );\n' +
          '      }\n',
        replace: '',
      },
    ],
    kills: [ROW.listSaveResets],
  },
  {
    id: 'M17',
    name: 'no agent outside the list is flagged',
    edits: [
      {
        file: VIEW,
        find: '        outsideList: own !== null && !modelAllowed(allowedList, own),\n',
        replace: '        outsideList: false,\n',
      },
    ],
    kills: [ROW.eachAgent],
  },
  {
    id: 'M18',
    name: 'every agent with a model of its own is flagged',
    edits: [
      {
        file: VIEW,
        find: '        outsideList: own !== null && !modelAllowed(allowedList, own),\n',
        replace: '        outsideList: own !== null,\n',
      },
    ],
    kills: [ROW.eachAgent],
  },
  {
    id: 'M19',
    name: 'every agent reads as using the default model',
    edits: [
      {
        file: VIEW,
        find:
          '      const own = followsDefaultModel(config, id)\n' +
          '        ? null\n' +
          '        : (config?.agents?.[id]?.defaultModel ?? null);\n',
        replace: '      const own = followsDefaultModel(config, id) ? null : null;\n',
      },
    ],
    kills: [ROW.eachAgent],
  },
  {
    id: 'M20',
    name: 'an unset default still says agents use it',
    edits: [
      {
        file: VIEW,
        find:
          "                      storedDefault === ''\n" +
          "                        ? 'com_mindstone_models_default_unset_followers'\n" +
          "                        : 'com_mindstone_models_default_followers',\n",
        replace: "                      'com_mindstone_models_default_followers',\n",
      },
    ],
    kills: [ROW.unsetDefault],
  },
  {
    id: 'M21',
    name: "a saved list the gateway can't read gives no reason for Save",
    edits: [
      {
        file: SETTINGS,
        find: "  if (list === null) return 'unreadable';\n",
        replace: '  if (list === null) return undefined;\n',
      },
    ],
    kills: [ROW.unreadableNote, ROW.unitNote],
  },
  {
    id: 'M22',
    name: 'a saved list naming a model twice gives no reason for Save',
    edits: [
      {
        file: SETTINGS,
        find: "  return new Set(list).size !== list.length ? 'duplicates' : undefined;\n",
        replace: '  return new Set(list).size !== list.length ? undefined : undefined;\n',
      },
    ],
    kills: [ROW.duplicatesNote, ROW.unitNote],
  },
  {
    id: 'M23',
    name: "a list over the gateway's 500 isn't refused",
    edits: [
      {
        file: SETTINGS,
        find: "  return count > AVAILABLE_MODELS_MAX ? 'too_many' : undefined;\n",
        replace: '  return count > AVAILABLE_MODELS_MAX ? undefined : undefined;\n',
      },
    ],
    kills: [ROW.overLimit, ROW.unitProblem],
  },
  {
    id: 'M24',
    name: "an alias of the routing default agent isn't an alias",
    edits: [
      { file: SETTINGS, find: '    agentId === config?.routing?.defaultAgentId ||\n', replace: '' },
    ],
    kills: [ROW.aliasRouting],
  },
  {
    id: 'M25',
    name: "an alias of another configured agent isn't an alias",
    edits: [
      {
        file: SETTINGS,
        find:
          '    agentId === config?.routing?.defaultAgentId ||\n' +
          '    Object.prototype.hasOwnProperty.call(config?.agents ?? {}, agentId)\n',
        replace: '    agentId === config?.routing?.defaultAgentId\n',
      },
    ],
    kills: [ROW.aliasConfigured],
  },
  {
    id: 'M26',
    name: 'the default offers a listed model whose provider has no key',
    edits: [
      {
        file: VIEW,
        find: '  const allowed = usable.filter((id) => modelAllowed(allowedList, id));\n',
        replace: '  const allowed = allowedList ?? usable;\n',
      },
    ],
    kills: [ROW.defaultNeedsKey],
  },
  {
    id: 'M27',
    name: 'the Providers link shows only while no model can be used',
    edits: [
      {
        file: VIEW,
        find:
          '              <p className="mb-2 text-sm">\n' +
          '                <Link\n' +
          '                  to="/mindstone/providers"\n' +
          '                  data-testid="ms-models-providers-link"\n',
        replace:
          '              {usable.length === 0 && <p className="mb-2 text-sm">\n' +
          '                <Link\n' +
          '                  to="/mindstone/providers"\n' +
          '                  data-testid="ms-models-providers-link"\n',
      },
      {
        file: VIEW,
        find:
          "                  {localize('com_mindstone_models_providers_link')}\n" +
          '                </Link>\n' +
          '              </p>\n',
        replace:
          "                  {localize('com_mindstone_models_providers_link')}\n" +
          '                </Link>\n' +
          '              </p>}\n',
      },
    ],
    kills: [ROW.providersLink],
  },
  {
    id: 'M28a',
    name: 'with every model, the models agents can choose are not listed',
    edits: [
      {
        file: VIEW,
        find: '              {available.every && everyGroups.length > 0 && (\n',
        replace: '              {available.every && everyGroups.length < 0 && (\n',
      },
    ],
    kills: [ROW.everyGroups],
  },
  {
    id: 'M28b',
    name: 'with every model, the provider grouping is dropped: one group holds every model',
    edits: [
      {
        file: VIEW,
        find: '  const everyGroups = useMemo(() => modelsByProvider(usableListed), [usableListed]);\n',
        replace:
          '  const everyGroups = useMemo(\n' +
          "    (): [string, typeof usableListed][] => [[usableListed[0]?.provider ?? '', usableListed]],\n" +
          '    [usableListed],\n' +
          '  );\n',
      },
    ],
    kills: [ROW.everyGroups],
  },
  {
    id: 'M28c',
    name: 'in the checklist, the provider grouping is dropped: one group holds every model',
    edits: [
      {
        file: VIEW,
        find: '    () => modelsByProvider(availableOptions.map((id) => withProvider(id, list))),\n',
        replace:
          "    (): [string, { id: string; provider: string }[]][] => [['all', availableOptions.map((id) => withProvider(id, list))]],\n",
      },
    ],
    kills: [ROW.checklistGroups],
  },
  {
    id: 'M28d',
    name: "the groups show the provider's id, not the name the listing gives it",
    edits: [
      {
        file: SETTINGS,
        find: "  return typeof name === 'string' && name.trim() !== '' ? name : providerId;\n",
        replace: "  return typeof name === 'string' && name.trim() === '' ? name : providerId;\n",
      },
    ],
    kills: [ROW.everyGroups, ROW.checklistGroups],
  },
  {
    id: 'M28e',
    name: "in the checklist, a listed model no provider offers isn't grouped under its provider part",
    edits: [
      {
        file: SETTINGS,
        find: "  return { id, provider: listed?.provider ?? id.slice(0, Math.max(0, id.indexOf('/'))) };\n",
        replace: "  return { id, provider: listed?.provider ?? '' };\n",
      },
    ],
    kills: [ROW.checklistGroups],
  },
  {
    id: 'M29',
    name: 'a list save resets the unsaved default from the checklist, not from the list the gateway saved',
    edits: [
      {
        file: VIEW,
        find: '        const saved = readAvailableModels(current.config ?? {});\n',
        replace: '        const saved = available.every ? null : available.ids;\n',
      },
    ],
    kills: [ROW.listSaveResetsFromSaved],
  },
  {
    id: 'M30',
    name: 'the model new agents start on is picked from every usable model, ignoring the list',
    edits: [
      {
        file: VIEW,
        find: '  const startModel = newAgentModel(allowed, storedDefault);\n',
        replace: '  const startModel = newAgentModel(usable, storedDefault);\n',
      },
    ],
    kills: [ROW.startOutsideList],
  },
  {
    id: 'M31',
    name: 'new agents are said to start on a stored default whose provider has no key',
    edits: [
      {
        file: SETTINGS,
        find: "  if (storedDefault !== '' && allowed.includes(storedDefault)) return storedDefault;\n",
        replace: "  if (storedDefault !== '') return storedDefault;\n",
      },
    ],
    kills: [ROW.startUnsetOrNoKey],
  },
  {
    id: 'M32',
    name: 'the start line shows even when new agents start on the stored default',
    edits: [
      {
        file: VIEW,
        find: '              {startModel !== null && startModel !== storedDefault && (\n',
        replace: '              {startModel !== null && (\n',
      },
    ],
    kills: [ROW.startUnsetOrNoKey],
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
      `FAIL usage: node scripts/mindstone-models-page-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-models-page-mutation-'));
/** Each mutated file not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreFiles() {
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
function stop(signal) {
  restoreFiles();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit({ SIGINT: 130, SIGHUP: 129 }[signal] ?? 143);
}
process.on('exit', restoreFiles);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal));

function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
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
  if (errors.length) throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
}

/**
 * A failure that is the test's own check: a matcher result, or a Testing Library query that found no
 * element (getBy throws TestingLibraryElementError; findBy, when it times out, an Error with the same text).
 */
const QUERY_FAILED =
  /^(?:TestingLibraryElementError|Error): Unable to find (?:an |an accessible )?element/;
function failedOnAssertion(found) {
  if ((found.failureDetails ?? []).some((d) => d && d.matcherResult)) return 'matcher';
  if ((found.failureMessages ?? []).some((m) => QUERY_FAILED.test(m))) return 'query';
  return undefined;
}

/** Runs the named tests; returns [file, name, ran, { status, assertion, error }] rows. */
function runKills(kills) {
  const files = new Map();
  for (const [file, name] of kills) {
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(name);
  }
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    [
      'jest',
      ...files.keys(),
      '--ci',
      '--coverage=false',
      '--json',
      `--outputFile=${out}`,
      '--silent',
    ],
    { cwd: join(ROOT, WORKSPACE), encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  if (['SIGINT', 'SIGTERM', 'SIGHUP'].includes(run.signal)) stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    report = { testResults: [] };
  }
  const rows = [];
  for (const [file, names] of files) {
    const suite = report.testResults.find((r) => r.name.endsWith(file));
    const ran =
      Boolean(suite) &&
      !/Test suite failed to run/.test(suite.message ?? '') &&
      (suite.assertionResults ?? []).length > 0;
    for (const name of names) {
      const found = suite?.assertionResults?.find((r) => r.fullName === name);
      const error = found?.failureMessages?.[0]?.split('\n')[0];
      rows.push([
        file,
        name,
        ran,
        found
          ? { status: found.status, assertion: failedOnAssertion(found), error }
          : { status: 'missing', assertion: undefined },
      ]);
    }
  }
  return rows;
}

// Control: every named test passes on the unmutated code.
const allKills = [];
const seen = new Set();
for (const mutant of selected) {
  for (const kill of mutant.kills) {
    const key = kill.join('\u0000');
    if (!seen.has(key)) {
      seen.add(key);
      allKills.push(kill);
    }
  }
}
console.log(`control: ${allKills.length} named tests on the unmutated code`);
let controlFailed = false;
for (const [file, name, ran, result] of runKills(allKills)) {
  if (!ran || result?.status !== 'passed') {
    controlFailed = true;
    console.log(
      `FAIL control ${file} "${name}": ${ran ? result?.status : 'suite did not run'}${result?.error ? `: ${result.error}` : ''}`,
    );
  }
}
if (controlFailed) {
  console.log('FAIL the control run failed: no mutant was tried');
  process.exit(1);
}
console.log('control: all named tests pass');

const survivors = [];
let killed = 0;
for (const mutant of selected) {
  for (const edit of mutant.edits) {
    const path = join(ROOT, edit.file);
    const text = readFileSync(path, 'utf8');
    const count = text.split(edit.find).length - 1;
    if (count !== 1) {
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${edit.file} (stale mutant)`,
      );
      restoreFiles();
      process.exit(1);
    }
    if (!mutated.has(path)) mutated.set(path, text);
    writeFileSync(path, text.replace(edit.find, edit.replace));
  }
  try {
    for (const path of mutated.keys()) checkParses(path);
  } catch (error) {
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: a mutated file does not parse (${error.message})`,
    );
    restoreFiles();
    process.exit(1);
  }
  const rows = runKills(mutant.kills);
  restoreFiles();
  const kills = rows.filter(
    ([, , ran, result]) => ran && result?.status === 'failed' && result.assertion,
  );
  if (kills.length === rows.length) {
    killed += 1;
    console.log(`KILLED ${mutant.id} ${mutant.name} (${kills.length}/${rows.length})`);
  } else {
    survivors.push(mutant);
    console.log(`SURVIVED ${mutant.id} ${mutant.name}`);
  }
  for (const [file, name, ran, result] of rows) {
    console.log(
      `  ${file} "${name}": ${ran ? `${result?.status}${result?.assertion ? ` (${result.assertion})` : ''}${result?.error ? `: ${result.error}` : ''}` : 'suite did not run'}`,
    );
  }
}
rmSync(scratch, { recursive: true, force: true });
console.log(
  `\n${killed}/${selected.length} killed${survivors.length ? `; survivors: ${survivors.map((m) => `${m.id} ${m.name}`).join(', ')}` : ''}`,
);
process.exit(survivors.length ? 1 : 0);
