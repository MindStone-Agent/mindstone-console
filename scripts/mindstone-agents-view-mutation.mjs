#!/usr/bin/env node
/**
 * Mutation check for the Agents page (console #203): the read-only list of agents in
 * client/src/components/MindStone/AgentsView.tsx and its admin route. Each mutant breaks one rule in
 * the real code; the test named for that rule must then fail on an assertion. A mutant counts as
 * killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`typescript.transpileModule` reports no syntax error);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The client's dependencies are already installed
 * (node_modules is shared and read-only); jest runs from client/.
 *
 *   node scripts/mindstone-agents-view-mutation.mjs               # every mutant
 *   node scripts/mindstone-agents-view-mutation.mjs --only A2,A4  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'client');
const VIEW = 'client/src/components/MindStone/AgentsView.tsx';
const ROUTES = 'client/src/routes/index.tsx';
const VIEW_SPEC = 'src/components/MindStone/__tests__/AgentsView.spec.tsx';
const ROUTE_SPEC = 'src/routes/__tests__/agentsRoute.spec.tsx';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** Each mutant: one exact replacement, the spec it runs, and the tests (full names) any of which must kill it. */
const MUTANTS = [
  {
    id: 'A2',
    name: 'the default badge shown on every agent',
    file: VIEW,
    find:
      'export function defaultBadgeText(agent: AgentView, localize: Localize): string | null {\n' +
      '  if (agent.isDefault && agent.answersConnectors) {\n' +
      "    return localize('com_mindstone_agents_default_badge');\n" +
      '  }\n' +
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_only');\n" +
      "  if (agent.answersConnectors) return localize('com_mindstone_agents_answers_connectors');\n" +
      '  return null;\n' +
      '}',
    replace:
      'export function defaultBadgeText(_agent: AgentView, localize: Localize): string | null {\n' +
      "  return localize('com_mindstone_agents_default_badge');\n" +
      '}',
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) shows the default badge on the default agent only'],
  },
  {
    id: 'A3',
    name: 'the amber chip for a removed model never shown',
    file: VIEW,
    find: '                    {agent.model.allowed === false && (',
    replace: '                    {false && (',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows an amber chip when the model was removed from the available list',
    ],
  },
  {
    id: 'A4',
    name: 'the admin gate removed from the Agents route',
    file: ROUTES,
    find:
      "              path: 'mindstone/agents',\n" +
      '              element: (\n' +
      '                <MindStoneAdminRoute>\n' +
      '                  <MindStoneAgentsView />\n' +
      '                </MindStoneAdminRoute>\n' +
      '              ),\n',
    replace:
      "              path: 'mindstone/agents',\n              element: <MindStoneAgentsView />,\n",
    spec: ROUTE_SPEC,
    kills: [
      'agents route (console #203) shows a non-Admin the not-allowed page, not the Agents page',
    ],
  },
  {
    id: 'A5',
    name: 'an Edit button wired to a request before the editor exists',
    file: VIEW,
    find:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                    </div>\n',
    replace:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                      <button\n' +
      '                        type="button"\n' +
      '                        onClick={() =>\n' +
      '                          void request.patch(`${BASE}/agents/${agent.id}`, { name: agent.name })\n' +
      '                        }\n' +
      '                      >\n' +
      '                        Edit\n' +
      '                      </button>\n' +
      '                    </div>\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'A16',
    name: 'a disabled Remove button shown before the editor exists',
    file: VIEW,
    find:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                    </div>\n',
    replace:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                      <button type="button" disabled>\n' +
      '                        Remove\n' +
      '                      </button>\n' +
      '                    </div>\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'A17',
    name: 'the provider shown again when the model id already names it',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = false;\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A18',
    name: 'the provider prefix matched without its slash',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = id === provider || id.startsWith(provider);\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A21',
    name: 'the provider shown again when the gateway set it to the model id',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = id.startsWith(`${provider}/`);\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A19',
    name: 'the model chip allowed to wrap',
    file: VIEW,
    find: 'className={`${chip} min-w-0 max-w-full truncate`}',
    replace: 'className={chip}',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps the model chip on one line, cut with an ellipsis, with the full text as its tooltip',
    ],
  },
  {
    id: 'A20',
    name: 'the model chip tooltip removed',
    file: VIEW,
    find: '                        title={modelText}\n',
    replace: '',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps the model chip on one line, cut with an ellipsis, with the full text as its tooltip',
    ],
  },
  {
    id: 'A6',
    name: 'an agent whose id cannot be opened has Chat left enabled',
    file: VIEW,
    find: '                        disabled={!chatEnabled}\n',
    replace: '                        disabled={false}\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) disables Chat and shows a read-only note for an agent whose id cannot be opened',
    ],
  },
  {
    id: 'A7',
    name: 'the one-agent callout shown on every list',
    file: VIEW,
    find: '            {agents.length === 1 && (',
    replace: '            {true && (',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows a callout on a one-agent install and not with two agents',
    ],
  },
  {
    id: 'A8',
    name: 'Chat opens on the bare id, not the agent model',
    file: VIEW,
    find: "  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}` });",
    replace: "  const params = new URLSearchParams({ endpoint: 'MindStone', model: id });",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) Chat opens a new chat on the agent model'],
  },
  {
    id: 'A10',
    name: 'the badge ignores answersConnectors (only isDefault counts)',
    file: VIEW,
    find:
      '  if (agent.isDefault && agent.answersConnectors) {\n' +
      "    return localize('com_mindstone_agents_default_badge');\n" +
      '  }\n' +
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_only');\n" +
      "  if (agent.answersConnectors) return localize('com_mindstone_agents_answers_connectors');\n" +
      '  return null;',
    replace:
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_badge');\n" +
      '  return null;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows just Default when the default agent does not answer connectors',
      'MindStone > Agents (console #203) shows Answers connectors when a different agent answers connectors',
    ],
  },
  {
    id: 'A11',
    name: 'the amber warning styling removed from the removed-model chip',
    file: VIEW,
    find: 'className="rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"',
    replace:
      'className="rounded border border-border-medium px-2 py-0.5 text-xs text-text-primary"',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows an amber chip when the model was removed from the available list',
    ],
  },
  {
    id: 'A12',
    name: 'Chat disabled only when the gateway also marks the agent not addressable',
    file: VIEW,
    find: '                        disabled={!chatEnabled}\n',
    replace: '                        disabled={!agent.addressable && !chatEnabled}\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) disables Chat for an id that cannot be opened even when the gateway marks it addressable',
    ],
  },
  {
    id: 'A13',
    name: 'the dot dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_-]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id starts with a dot',
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'A14',
    name: 'the dash dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'A15',
    name: 'upper case letters dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[a-z0-9_.-]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'R1',
    name: 'Everyone reads as Everyone (always)',
    file: VIEW,
    find: "  everyone: 'com_mindstone_agents_access_everyone',\n",
    replace: "  everyone: 'com_mindstone_agents_access_always',\n",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) says Everyone for an agent everyone can use'],
  },
  {
    id: 'R2',
    name: 'a one-way pair listed as a partner the agent talks with',
    file: VIEW,
    find: "      .filter((pair) => pair.state === 'on')\n",
    replace: "      .filter((pair) => pair.state === 'on' || pair.state === 'one-way')\n",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) lists the on pairs it talks with, separated by commas, and not its one-way pair',
    ],
  },
  {
    id: 'R3',
    name: "the talk-with names joined by a space instead of ', '",
    file: VIEW,
    find: "        text: localize('com_mindstone_agents_talk_with', { 0: names.join(', ') }),\n",
    replace: "        text: localize('com_mindstone_agents_talk_with', { 0: names.join(' ') }),\n",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) lists the on pairs it talks with, separated by commas, and not its one-way pair',
    ],
  },
  {
    id: 'R4',
    name: 'the model chip provider and size fallbacks removed',
    file: VIEW,
    find:
      '  const head = modelHead(id, provider);\n' +
      "  return typeof pages === 'number'\n" +
      "    ? localize('com_mindstone_agents_model_chip', { 0: head, 1: String(pages) })\n" +
      '    : head;',
    replace:
      "  const head = `${visibleText(provider ?? '')} · ${visibleText(id)}`;\n" +
      "  return localize('com_mindstone_agents_model_chip', { 0: head, 1: String(pages) });",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows the model chip without a provider',
      'MindStone > Agents (console #203) shows the model chip without a size',
      'MindStone > Agents (console #203) shows the model chip with neither a provider nor a size as the model alone',
    ],
  },
  {
    id: 'R5',
    name: 'the No model set fallback removed for a null model id',
    file: VIEW,
    find: "  if (!id) return localize('com_mindstone_agents_model_unset');\n",
    replace: "  if (!id) return '';\n",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) says No model set when the model id is null'],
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
      `FAIL usage: node scripts/mindstone-agents-view-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agents-view-mutation-'));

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

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Throws when the file does not parse as TypeScript/TSX. */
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
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** Runs one client spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd: CLIENT,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
  // A Ctrl-C reaches jest too (the whole process group): stop here rather than read its death as a result.
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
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

let problems = 0;
const rows = [];

console.log('-- control run (unmutated)');
/** spec -> every test named by the selected mutants that use it. */
const controlBySpec = new Map();
for (const mutant of selected) {
  const names = controlBySpec.get(mutant.spec) ?? [];
  controlBySpec.set(mutant.spec, [...new Set([...names, ...mutant.kills])]);
}
for (const [spec, names] of controlBySpec) {
  const control = runSpec(spec, names);
  await tick();
  for (const name of names) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control ${spec}: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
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
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    checkParses(path);
    const { ran, results } = runSpec(mutant.spec, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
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
    mutated.delete(path);
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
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
