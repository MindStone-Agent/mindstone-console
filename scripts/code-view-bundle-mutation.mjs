#!/usr/bin/env node
/**
 * Mutation check for the Code view's bundled editor and the diagram frame's script:
 * - the editor loads from the Console's own build, never through the CDN loader;
 * - its workers come from the build;
 * - the editor and the diagram frame use the app's pinned DOMPurify, and no other copy ships;
 * - neither the editor nor the frame script is in the first page load;
 * - the editor's files, its stylesheets included, sit in its own folder and are left out of the
 *   offline cache;
 * - the editor sets its TypeScript defaults on the namespace the ESM build has;
 * - the default Content Security Policy allows no `data:` workers.
 *
 * Each mutant makes exact replacements in the real code (one each, most often one in all), and
 * every check named for it must then fail on an assertion:
 * - a jest row, by a matcher (an error thrown in a test is not a kill);
 * - a `node --test` row, by an assertion (`ERR_ASSERTION`; any other error is not a kill);
 * - a browser row (`e2e/playwright.config.code-view.ts`, Chromium), by a failed `expect` (a test
 *   that timed out as a whole is not a kill), after the client builds with the mutant in it;
 * - a build guard, by the client build failing with that guard's own message (any other failure
 *   is not a kill).
 * A control run comes first: the client builds, and every named jest and browser row is found and
 * passes on the unmutated code; no mutant starts otherwise. A mutant whose text is not found exactly
 * once fails the run. Every file is restored after its mutant, and also when the run stops early.
 * The browser rows need the e2e environment (`E2E_BASE_URL` and the fixture ports) and a built
 * `packages/*`; the CSP mutant rebuilds `packages/api` with it in, and again once it is restored.
 *
 *   node scripts/code-view-bundle-mutation.mjs               # every mutant
 *   node scripts/code-view-bundle-mutation.mjs --only C3     # mutants with these ids
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'client');

const EDITOR = 'client/src/components/Artifacts/ArtifactCodeEditor.tsx';
const BUNDLED = 'client/src/components/Artifacts/BundledMonacoEditor.tsx';
const VITE = 'client/vite.config.ts';
const FRAME = 'client/src/utils/diagram/frame.ts';
const CSP = 'packages/api/src/security/csp.ts';

const PREVIEW_REQUESTS = 'src/components/Artifacts/__tests__/ArtifactPreviewRequests.test.tsx';
const EDITOR_SPEC = 'src/components/Artifacts/ArtifactCodeEditor.test.tsx';

const OPENS =
  'the Code view, with every other host unreachable opens the editor from the install and requests nothing anywhere else';
const TS_WORKER =
  'the Code view, with every other host unreachable runs the TypeScript worker from the install and shows its hover';
const LOADED =
  "the app's pinned DOMPurify is the only sanitizer the editor and the diagram frame load";
const BUILT = "the app's pinned DOMPurify is the only sanitizer anywhere in the built client";
const CSP_ROW =
  'the enforced default policy allows no data: workers, and the Code view opens under it';
const NAMESPACE =
  'ArtifactCodeEditor turns validation off through the top-level TypeScript defaults';
const STREAMED =
  'requests an artifact preview makes (a) makes no request to the bundler or the artifact hosts when a new artifact streams in after the panel was opened once';

const STYLESHEETS =
  "the editor's files load from its own folder, and are left out of the offline cache";
const CLIENT_BUILD_TEST = 'e2e/client-build.test.mjs';
const STYLESHEET_CHECK =
  "the code editor's stylesheet check names each stylesheet an editor chunk imports from outside its folder";
const STYLESHEET_RULE = 'client/scripts/code-editor-stylesheets.mjs';

const BOOT_GUARD = 'is in the first page load';
const PRECACHE_GUARD = "The editor's files are left out of the offline cache, but these were";
const STYLESHEET_GUARD = "The code editor's stylesheets must live under";
const ROUTING =
  '(name) => name.startsWith(CODE_EDITOR_ENTRY_NAME) || name === CODE_EDITOR_API_CSS,';
const ROUTING_REVERTED = '(name) => name.startsWith(CODE_EDITOR_ENTRY_NAME),';

/** Each mutant: its exact replacements (one, or `edits`), and the checks that must all fail with it. */
const MUTANTS = [
  {
    id: 'C1',
    name: 'the Code view loads the editor through the CDN loader again',
    file: EDITOR,
    find: "const MonacoEditor = lazy(() => import('./BundledMonacoEditor'));",
    replace: "const MonacoEditor = lazy(() => import('@monaco-editor/react'));",
    jest: [{ spec: PREVIEW_REQUESTS, names: [STREAMED] }],
    browser: [OPENS],
  },
  {
    id: 'C2',
    name: 'the bundled editor is never handed to the loader',
    file: BUNDLED,
    find: 'loader.config({ monaco });',
    replace: 'void loader;',
    browser: [OPENS],
  },
  {
    id: 'C3',
    name: "the editor's workers are not set up",
    file: BUNDLED,
    find: 'self.MonacoEnvironment = {',
    replace: 'const unusedEnvironment = {',
    browser: [OPENS, TS_WORKER],
  },
  {
    id: 'C4',
    name: 'monaco keeps its own DOMPurify copy',
    file: VITE,
    find: `        return replacement;`,
    replace: `        return null;`,
    browser: [LOADED, BUILT],
  },
  {
    id: 'C5',
    name: "the diagram frame runs mermaid's prebuilt file again",
    file: FRAME,
    find: "import('virtual:mermaid-frame-source')",
    replace: "import('mermaid/dist/mermaid.min.js?raw')",
    browser: [LOADED, BUILT],
  },
  {
    id: 'C6',
    name: 'the code editor gets its own chunk group again',
    file: VITE,
    find: `                  if (CODE_EDITOR_MODULE.test(normalizedId)) {
                    return null;
                  }`,
    replace: `                  if (CODE_EDITOR_MODULE.test(normalizedId)) {
                    return 'code-editor';
                  }`,
    build: BOOT_GUARD,
  },
  {
    id: 'C7',
    name: "the editor's files are no longer left out of the offline cache",
    file: VITE,
    find: '          `${CODE_EDITOR_DIR}/**`,\n',
    replace: '',
    build: PRECACHE_GUARD,
  },
  {
    id: 'C8',
    name: 'the editor reads the TypeScript defaults from languages.typescript again',
    file: EDITOR,
    find: 'const { typescriptDefaults, javascriptDefaults, JsxEmit } = monaco.typescript;',
    replace:
      'const { typescriptDefaults, javascriptDefaults, JsxEmit } = (\n      monaco.languages as unknown as { typescript: typeof monaco.typescript }\n    ).typescript;',
    jest: [{ spec: EDITOR_SPEC, names: [NAMESPACE] }],
    browser: [OPENS],
  },
  {
    id: 'C9',
    name: 'the default policy allows data: workers again',
    file: CSP,
    find: "parseEnvSwitch('CSP_ALLOW_DATA_WORKERS', env.CSP_ALLOW_DATA_WORKERS, false)",
    replace: "parseEnvSwitch('CSP_ALLOW_DATA_WORKERS', env.CSP_ALLOW_DATA_WORKERS, true)",
    browser: [CSP_ROW],
    rebuildApi: true,
  },
  {
    id: 'C10',
    name: "monaco's core stylesheet is built outside the editor's folder again",
    file: VITE,
    find: ROUTING,
    replace: ROUTING_REVERTED,
    build: STYLESHEET_GUARD,
  },
  {
    id: 'C11',
    name: "the stylesheet check reads something other than each chunk's stylesheets",
    file: STYLESHEET_RULE,
    find: 'chunk.viteMetadata?.importedCss',
    replace: 'chunk.viteMetadata?.importedAssets',
    nodeTest: [{ file: CLIENT_BUILD_TEST, names: [STYLESHEET_CHECK] }],
  },
  {
    id: 'C12',
    name: "monaco's core stylesheet is built outside the editor's folder, with the build check off",
    edits: [
      { file: VITE, find: ROUTING, replace: ROUTING_REVERTED },
      { file: VITE, find: 'if (strayCss.length > 0) {', replace: 'if (strayCss.length < 0) {' },
    ],
    browser: [STYLESHEETS],
  },
];

/** A mutant's replacements, in order. */
const editsOf = (mutant) =>
  mutant.edits ?? [{ file: mutant.file, find: mutant.find, replace: mutant.replace }];

const only = (() => {
  const at = process.argv.indexOf('--only');
  return at === -1 ? null : process.argv.slice(at + 1).filter((arg) => !arg.startsWith('--'));
})();
const selected = only ? MUTANTS.filter((m) => only.includes(m.id)) : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'code-view-mutation-'));
const mutated = new Map();
function restoreAll() {
  for (const [path, original] of mutated) {
    writeFileSync(path, original);
  }
  mutated.clear();
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    restoreAll();
    process.exit(130);
  });
}
process.on('exit', restoreAll);

const run = (command, args, cwd, env = {}) =>
  spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });

function buildClient() {
  const result = run('npx', ['vite', 'build'], CLIENT, { NODE_ENV: 'production' });
  return { ok: result.status === 0, output: `${result.stdout}\n${result.stderr}` };
}

function buildApi() {
  const result = run('npm', ['run', 'build:api'], ROOT);
  if (result.status !== 0) {
    throw new Error(`packages/api did not build: ${result.stderr.slice(-400)}`);
  }
}

/** Runs one jest spec; each named test's status, and whether its failure was an assertion. */
function runJest(spec, names) {
  const out = join(scratch, 'jest.json');
  rmSync(out, { force: true });
  run('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--coverage=false'], CLIENT);
  const results = Object.fromEntries(names.map((name) => [name, { status: 'missing' }]));
  if (!existsSync(out)) {
    return { ran: false, results };
  }
  const report = JSON.parse(readFileSync(out, 'utf8'));
  const suite = report.testResults?.[0];
  for (const test of suite?.assertionResults ?? []) {
    if (test.fullName in results) {
      const assertion = (test.failureDetails ?? []).some((detail) => detail?.matcherResult);
      results[test.fullName] = { status: test.status, assertion };
    }
  }
  return { ran: suite?.status !== undefined && !suite?.testExecError, results };
}

/** Runs one `node --test` file; each named test's status, and whether it failed on an assertion. */
function runNodeTest(file, names) {
  const out = join(scratch, 'node-test.xml');
  rmSync(out, { force: true });
  run(
    process.execPath,
    ['--test', '--test-reporter=junit', `--test-reporter-destination=${out}`, file],
    ROOT,
  );
  const results = Object.fromEntries(names.map((name) => [name, { status: 'missing' }]));
  if (!existsSync(out)) {
    return { ran: false, results };
  }
  const xml = readFileSync(out, 'utf8');
  const unescape = (text) =>
    text
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;|&#x27;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  for (const match of xml.matchAll(
    /<testcase\b[^>]*\bname="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g,
  )) {
    const name = unescape(match[1]);
    if (name in results) {
      const body = match[3] ?? '';
      const failed = /<failure\b/.test(body);
      results[name] = {
        status: failed ? 'failed' : 'passed',
        assertion: failed && /ERR_ASSERTION/.test(body),
      };
    }
  }
  return { ran: true, results };
}

/** Runs the named browser rows in Chromium; each one's status, and whether an `expect` failed. */
function runBrowser(names) {
  const out = join(scratch, 'playwright.json');
  rmSync(out, { force: true });
  const grep = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  run(
    'npx',
    [
      'playwright',
      'test',
      '--config=e2e/playwright.config.code-view.ts',
      '--project=chromium',
      '--reporter=json',
      '--retries=0',
      `--grep=${grep}`,
    ],
    ROOT,
    { PLAYWRIGHT_JSON_OUTPUT_NAME: out, CI: '' },
  );
  const results = Object.fromEntries(names.map((name) => [name, { status: 'missing' }]));
  if (!existsSync(out)) {
    return results;
  }
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const title = [...titles, spec.title].filter(Boolean).join(' ');
      for (const test of spec.tests ?? []) {
        const last = test.results?.at(-1);
        if (title in results && last) {
          const assertion = (last.errors ?? []).some((error) =>
            /expect\(/.test(error.message ?? ''),
          );
          results[title] = { status: last.status, assertion };
        }
      }
    }
    for (const child of suite.suites ?? []) {
      visit(child, [...titles, child.title]);
    }
  };
  /* The top-level suites are files; below them, each suite is a `describe`. */
  for (const suite of JSON.parse(readFileSync(out, 'utf8')).suites ?? []) {
    visit(suite, []);
  }
  return results;
}

/* Control: the client builds and every named row is found and passes on the unmutated code. */
const control = buildClient();
if (!control.ok) {
  console.log(`FAIL control: the client does not build\n${control.output.slice(-2000)}`);
  process.exit(1);
}
let controlFailed = false;
const jestRows = new Map();
for (const mutant of selected) {
  for (const { spec, names } of mutant.jest ?? []) {
    jestRows.set(spec, new Set([...(jestRows.get(spec) ?? []), ...names]));
  }
}
for (const [spec, names] of jestRows) {
  const { ran, results } = runJest(spec, [...names]);
  for (const [name, result] of Object.entries(results)) {
    if (!ran || result.status !== 'passed') {
      controlFailed = true;
      console.log(
        `FAIL control: "${name}" is ${ran ? result.status : 'not run'} on the unmutated code`,
      );
    }
  }
}
for (const mutant of selected) {
  for (const { file, names } of mutant.nodeTest ?? []) {
    const { ran, results } = runNodeTest(file, names);
    for (const [name, result] of Object.entries(results)) {
      if (!ran || result.status !== 'passed') {
        controlFailed = true;
        console.log(
          `FAIL control: "${name}" is ${ran ? result.status : 'not run'} on the unmutated code`,
        );
      }
    }
  }
}
const browserRows = [...new Set(selected.flatMap((mutant) => mutant.browser ?? []))];
if (browserRows.length > 0) {
  for (const [name, result] of Object.entries(runBrowser(browserRows))) {
    if (result.status !== 'passed') {
      controlFailed = true;
      console.log(`FAIL control: "${name}" is ${result.status} on the unmutated code`);
    }
  }
}
if (controlFailed) {
  process.exit(1);
}
console.log('ok control: the client builds, and every named row was found and passes unmutated');

let problems = 0;
const rows = [];
const tick = () => new Promise((resolve) => setImmediate(resolve));
for (const mutant of selected) {
  /* Every replacement must find its text exactly once, in the text the earlier ones left. */
  const texts = new Map();
  let stale = null;
  for (const { file, find, replace } of editsOf(mutant)) {
    const path = join(ROOT, file);
    const current = texts.get(path) ?? readFileSync(path, 'utf8');
    const count = current.split(find).length - 1;
    if (count !== 1) {
      stale = `its text is found ${count} times in ${file}`;
      break;
    }
    texts.set(path, current.replace(find, replace));
  }
  if (stale) {
    problems += 1;
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${stale}`);
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  for (const [path, text] of texts) {
    mutated.set(path, readFileSync(path, 'utf8'));
    writeFileSync(path, text);
  }
  let verdict = 'SURVIVED';
  const misses = [];
  try {
    for (const { file, names } of mutant.nodeTest ?? []) {
      const { ran, results } = runNodeTest(file, names);
      for (const name of names) {
        const result = results[name];
        if (!ran || result.status !== 'failed' || !result.assertion) {
          misses.push(
            `node test "${name}" ${ran ? result.status : 'not run'}${result.assertion === false ? ' (no assertion)' : ''}`,
          );
        }
      }
    }
    if (mutant.rebuildApi) {
      buildApi();
    }
    for (const { spec, names } of mutant.jest ?? []) {
      const { ran, results } = runJest(spec, names);
      for (const name of names) {
        const result = results[name];
        if (!ran || result.status !== 'failed' || !result.assertion) {
          misses.push(
            `jest "${name}" ${ran ? result.status : 'not run'}${result.assertion === false ? ' (no assertion)' : ''}`,
          );
        }
      }
    }
    if (mutant.browser || mutant.build) {
      const build = buildClient();
      if (mutant.build) {
        if (build.ok || !build.output.includes(mutant.build)) {
          misses.push(`the build ${build.ok ? 'passed' : 'failed for another reason'}`);
        }
      } else if (!build.ok) {
        throw new Error('the client does not build with this mutant');
      }
      if (mutant.browser) {
        const results = runBrowser(mutant.browser);
        for (const name of mutant.browser) {
          const result = results[name];
          if (result.status !== 'failed' || !result.assertion) {
            misses.push(
              `browser "${name}" ${result.status}${result.assertion === false ? ' (no expect failed)' : ''}`,
            );
          }
        }
      }
    }
    if (misses.length === 0) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: every named check failed`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: ${misses.join('; ')}`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restoreAll();
    if (mutant.rebuildApi) {
      buildApi();
    }
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

/* The client is built again from the restored code, so the tree is left as it was found. */
if (!buildClient().ok) {
  problems += 1;
  console.log('FAIL the client does not build after the files were restored');
}
rmSync(scratch, { recursive: true, force: true });
console.log('\n| id | mutant | result |\n|---|---|---|');
for (const [id, name, verdict] of rows) {
  console.log(`| ${id} | ${name} | ${verdict} |`);
}
const killed = rows.filter((row) => row[2] === 'KILLED').length;
console.log(`\n${killed} of ${rows.length} mutants killed`);
process.exit(problems ? 1 : 0);
