#!/usr/bin/env node
/**
 * Mutation check for the behavior that came with the dependency and runtime updates:
 * - upload limits set in MB become whole bytes before multer sees them, and are enforced;
 * - a limit in bytes is shown in MB as it was configured (0.3, not 0.2999992370605469);
 * - a conversation-import limit set in bytes is floored to whole bytes too, and one below a
 *   whole byte stops startup;
 * - DOMPurify 3.5 can return no fragment: the config HTML text sanitizer then gives '' and
 *   the mermaid sanitizer throws its own error;
 * - the package-lock.json minimum-version check finds a copy below its floor, nested ones too.
 *
 * Each mutant breaks one part in the real code; a test named for it must then fail on an
 * assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts file);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran;
 *   a suite that failed to run, or a test that died on an error, is NOT a kill;
 * - every named test passed on the unmutated code, in a control run that found each of them.
 *   The control run comes first, and no mutant starts unless it found and passed every named test.
 * The api workspace's specs load librechat-data-provider from packages/data-provider/dist, so a
 * data-provider mutant is built in before its spec runs, and the build is redone once the file is
 * restored. Every file is restored after its mutant, and also when the run stops early (SIGINT,
 * SIGTERM, a thrown error, any other exit).
 *
 *   node scripts/dependency-updates-mutation.mjs               # every mutant
 *   node scripts/dependency-updates-mutation.mjs --only U1     # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const FILE_CONFIG = 'packages/data-provider/src/file-config.ts';
const IMPORT_LIMIT = 'packages/api/src/utils/import.ts';
const CONFIG_HTML = 'client/src/utils/configHtml.ts';
const MERMAID = 'client/src/utils/mermaid.ts';
const FLOORS = 'api/test/dependencies/floors.js';

const MULTER_SPEC = { cwd: join(ROOT, 'api'), spec: 'server/routes/files/multer.spec.js' };
const FLOORS_SPEC = { cwd: join(ROOT, 'api'), spec: 'test/dependencies/floors.spec.js' };
const IMPORT_SPEC = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/utils/import.spec.ts',
  args: ['--coverage=false'],
};
const CONFIG_HTML_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/utils/__tests__/configHtml.test.ts',
  args: ['--coverage=false'],
};
const VALIDATE_FILES_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/utils/__tests__/validateFiles.spec.ts',
  args: ['--coverage=false'],
};
const FILE_HANDLING_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/hooks/Files/__tests__/useFileHandling.test.ts',
  args: ['--coverage=false'],
};
const MERMAID_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/utils/__tests__/mermaid.test.ts',
  args: ['--coverage=false'],
};

const multerRow = (row) => `Multer Configuration a fractional MB upload size limit ${row}`;
const floorsRow = (row) => `package-lock.json minimum versions ${row}`;

/** Each mutant: one exact replacement, the spec that must kill it, and the tests (full names) any of which must. */
const MUTANTS = [
  {
    id: 'U1',
    name: 'an MB limit is no longer floored to whole bytes',
    file: FILE_CONFIG,
    find: 'export const mbToBytes = (mb: number): number => Math.floor(mb * megabyte);',
    replace: 'export const mbToBytes = (mb: number): number => mb * megabyte;',
    run: MULTER_SPEC,
    kills: [
      multerRow('0.3 MB becomes a 314572-byte limit in the merged config'),
      multerRow('accepts an upload of exactly 314572 bytes'),
      multerRow('refuses an upload of 314573 bytes as too large'),
    ],
  },
  {
    id: 'U2',
    name: 'an MB limit is taken up to the next byte instead of floored',
    file: FILE_CONFIG,
    find: 'export const mbToBytes = (mb: number): number => Math.floor(mb * megabyte);',
    replace: 'export const mbToBytes = (mb: number): number => Math.ceil(mb * megabyte);',
    run: MULTER_SPEC,
    kills: [
      multerRow('0.3 MB becomes a 314572-byte limit in the merged config'),
      multerRow('refuses an upload of 314573 bytes as too large'),
    ],
  },
  {
    id: 'U3',
    name: 'a fractional conversation-import limit in bytes is no longer floored',
    file: IMPORT_LIMIT,
    find: '  const bytes = Math.floor(parsed);',
    replace: '  const bytes = parsed;',
    run: IMPORT_SPEC,
    kills: [
      'resolveImportMaxFileSize floors a fractional number of bytes, the only kind of limit multer accepts',
    ],
  },
  {
    id: 'U4',
    name: 'a limit in bytes is shown in MB as the raw quotient, not the setting',
    file: FILE_CONFIG,
    find: 'export const bytesToMb = (bytes: number): number => Number((bytes / megabyte).toFixed(5));',
    replace: 'export const bytesToMb = (bytes: number): number => bytes / megabyte;',
    run: VALIDATE_FILES_SPEC,
    kills: [
      'validateFiles names a fractional MB file size limit as configured, not as its whole bytes',
      'validateFiles names a fractional MB total size limit as configured, not as its whole bytes',
    ],
  },
  {
    id: 'U5',
    name: 'the skipped-file message shows the MB limit as the raw quotient, not the setting',
    file: FILE_CONFIG,
    find: 'export const bytesToMb = (bytes: number): number => Number((bytes / megabyte).toFixed(5));',
    replace: 'export const bytesToMb = (bytes: number): number => bytes / megabyte;',
    run: FILE_HANDLING_SPEC,
    kills: [
      'useFileHandling endpointOverride names a fractional MB size limit as configured when it skips a file',
    ],
  },
  {
    id: 'U6',
    name: 'a conversation-import limit below one byte no longer stops startup',
    file: IMPORT_LIMIT,
    find: '  if (bytes < 1) {',
    replace: '  if (false) {',
    run: IMPORT_SPEC,
    kills: ['resolveImportMaxFileSize refuses to start when the value is less than one whole byte'],
  },
  {
    id: 'N1',
    name: 'the config HTML text sanitizer reads a missing fragment',
    file: CONFIG_HTML,
    find: "    if (!fragment) {\n      return '';\n    }\n",
    replace: '',
    run: CONFIG_HTML_SPEC,
    kills: ['configHtml returns empty text when the sanitizer cannot parse the HTML'],
  },
  {
    id: 'N2',
    name: 'the mermaid sanitizer serializes a missing fragment',
    file: MERMAID,
    find: "  if (!fragment) {\n    throw new Error('Mermaid SVG could not be sanitized');\n  }\n",
    replace: '',
    run: MERMAID_SPEC,
    kills: [
      'mermaid config sanitizeMermaidSvg throws instead of returning empty markup when the SVG cannot be parsed',
    ],
  },
  {
    id: 'L1',
    name: 'the lock check reads only top-level node_modules copies',
    file: FLOORS,
    find: "  const at = lockPath.lastIndexOf('node_modules/');",
    replace:
      "  const at = lockPath.startsWith('node_modules/') && lockPath.indexOf('/node_modules/') === -1 ? 0 : -1;",
    run: FLOORS_SPEC,
    kills: [
      floorsRow("finds monaco-editor's nested dompurify 3.4.8 when a lock has it"),
      floorsRow('finds a root copy below its floor, and one with no version'),
    ],
  },
  {
    id: 'L2',
    name: 'the lock check skips a copy with no version',
    file: FLOORS,
    find: '    if (!entry.version || compareVersions(entry.version, floor) < 0) {',
    replace: '    if (entry.version && compareVersions(entry.version, floor) < 0) {',
    run: FLOORS_SPEC,
    kills: [floorsRow('finds a root copy below its floor, and one with no version')],
  },
  {
    id: 'L3',
    name: 'the lock check compares versions as text',
    file: FLOORS,
    find: '    const d = (x.parts[i] || 0) - (y.parts[i] || 0);',
    replace: '    const d = String(x.parts[i] || 0).localeCompare(String(y.parts[i] || 0));',
    run: FLOORS_SPEC,
    kills: [floorsRow('orders versions numerically, with a pre-release below its release')],
  },
  {
    id: 'L4',
    name: 'the lock check stops at the first copy below its floor',
    file: FLOORS,
    find: '      below.push({ path: lockPath, name, version: entry.version ?? null, floor });',
    replace:
      '      below.push({ path: lockPath, name, version: entry.version ?? null, floor });\n      return below;',
    run: FLOORS_SPEC,
    kills: [floorsRow('finds a root copy below its floor, and one with no version')],
  },
];

/** Whether a file is in packages/data-provider, whose build the api workspace's specs load. */
const inDataProvider = (path) => relative(ROOT, path).startsWith('packages/data-provider/');

function buildDataProvider() {
  const build = spawnSync('npm', ['run', 'build:data-provider'], { cwd: ROOT, encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error(
      `npm run build:data-provider failed: ${(build.stderr || build.stdout).slice(-400)}`,
    );
  }
}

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
      `FAIL usage: node scripts/dependency-updates-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'dependency-updates-mutation-'));
const mutated = new Map();

function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= inDataProvider(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildDataProvider();
}

function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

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

/** Runs one spec; returns { ran, total, results: name -> { status, assertion } }. */
function runSpec({ cwd, spec, args: extra = [] }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, ...extra, '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, total: 0, results: {} };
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
  return { ran, total: report.numTotalTests ?? 0, results };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

let problems = 0;
const rows = [];

console.log('-- build librechat-data-provider from the unmutated source');
buildDataProvider();
console.log(
  '-- control run (unmutated): every named test must be found and pass before any mutant',
);
for (const run of [...new Set(selected.map((m) => m.run))]) {
  const names = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, names);
  await tick();
  if (!control.ran || control.total === 0) {
    problems += 1;
    console.log(`FAIL control: ${run.spec} did not run (${control.total} tests)`);
    continue;
  }
  console.log(`   ${run.spec}: ${control.total} tests ran`);
  for (const name of names) {
    if (control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.results[name].status} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  console.log(`FAIL control run: ${problems} problem(s); no mutant was started`);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test was found and passes on the unmutated code');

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
    if (path.endsWith('.js')) execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    if (/\.tsx?$/.test(path)) checkParses(path);
    if (inDataProvider(path)) buildDataProvider();
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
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
    if (inDataProvider(path)) buildDataProvider();
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| id | mutant | result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
const killed = rows.filter((r) => r[2] === 'KILLED').length;
console.log(`\n${killed} of ${rows.length} mutants killed`);
process.exit(problems ? 1 : 0);
