#!/usr/bin/env node
/**
 * Mutation check for console #297's rules:
 * - a permission change acts only on principals that already exist (a 24-hex id that exists, a role
 *   that exists, a directory principal resolved through the directory with the integration on, to an
 *   account or group the Console stores); it never creates an account or a group, never finds one by
 *   the caller's e-mail and never rebinds one from the caller's fields; any unknown principal refuses
 *   the whole change with one answer;
 * - a refused chat request saves the caller's message only into a stored conversation the caller
 *   owns, and an access refusal saves nothing; the answers' bytes are unchanged;
 * - an id that decides access (a password reset's account, a file request's agent) is one string.
 * Each mutant breaks one part in the real code; a row named for it must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts file);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first).
 * The api workspace's specs load @librechat/api and @librechat/data-schemas from their builds, so the
 * harness rebuilds the package a mutant is in (with the mutant in) when an api spec must kill it, and
 * again once the file is restored. Every file is restored after its mutant, and also when the run
 * stops early: on SIGINT (Ctrl-C) or SIGTERM, on a thrown error, or on any other exit.
 *
 *   node scripts/mindstone-principal-denied-mutation.mjs              # every mutant
 *   node scripts/mindstone-principal-denied-mutation.mjs --only P1    # mutants with these ids (or names containing them)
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

const PRINCIPALS = 'packages/api/src/acl/principals.ts';
const PROVISIONING = 'packages/data-schemas/src/methods/provisioning.ts';
const CONTROLLER = 'api/server/controllers/PermissionsController.js';
const DIALOG_ERRORS = 'client/src/components/Sharing/shareChanges.ts';
const DENIAL = 'packages/api/src/middleware/denial.ts';
const DENY = 'api/server/middleware/denyRequest.js';
const CONVO_ACCESS = 'api/server/middleware/validate/convoAccess.js';
const AUTH_SERVICE = 'api/server/services/AuthService.js';
const UPLOAD_ROUTING = 'packages/api/src/files/upload/routing.ts';
const FILES = 'api/server/routes/files/files.js';

const apiSpec = (spec) => ({ cwd: join(ROOT, 'api'), spec });
const PERMISSIONS_SPEC = apiSpec('server/routes/accessPermissions.directory.test.js');
const OWNER_SPEC = apiSpec('server/routes/agents/__tests__/chatDenialOwner.spec.js');
const LIMIT_SPEC = apiSpec('server/routes/agents/__tests__/chatDenialLimit.spec.js');
const RESET_SPEC = apiSpec('server/routes/auth.resetPassword.ids.test.js');
const FILES_SPEC = apiSpec('server/routes/files/files.agentIdQuery.test.js');
const STORAGE_SPEC = {
  cwd: join(ROOT, 'packages/data-schemas'),
  spec: 'src/methods/provisioning.spec.ts',
  args: ['--ci', '--coverage=false'],
};
const DIALOG_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/components/Sharing/__tests__/GenericGrantAccessDialog.spec.tsx',
  args: ['--ci', '--coverage=false'],
};

const SHARING = 'Shared-link directory principal provisioning';
const CONSOLE = `${SHARING} Console rules: a permission change acts only on principals that already exist`;
const onEach = (row) => [`${CONSOLE} on a sharedLink ${row}`, `${CONSOLE} on a agent ${row}`];
const refusal = (kind) => `a ${kind} refusal`;
const LIMIT = 'a message-limit refusal';
const ACCESS = 'an access refusal saves nothing';
const RESET = 'POST /api/auth/resetPassword names exactly one account';
const FILE_ROWS = 'file routes take an agent id only as one string';

/** Whether a file is in a package whose build the api workspace's specs load, and its build script. */
function buildFor(path) {
  const rel = relative(ROOT, path);
  if (rel.startsWith('packages/api/')) return 'build:api';
  if (rel.startsWith('packages/data-schemas/')) return 'build:data-schemas';
  return null;
}

/** Builds a package the api workspace loads (it reads @librechat/api and data-schemas from their dist). */
function build(script) {
  const result = spawnSync('npm', ['run', script], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`npm run ${script} failed: ${(result.stderr || result.stdout).slice(-400)}`);
  }
}
function buildApi() {
  build('build:data-schemas');
  build('build:api');
}

/** Each mutant: one exact replacement, the spec that must kill it, and the rows (full names) any of which must. */
const MUTANTS = [
  // Rule 1: a permission change acts only on principals that already exist.
  {
    id: 'P1',
    name: 'a directory user without an account is provisioned again',
    file: PRINCIPALS,
    find: `      if (!stored) throw new InvalidPrincipalError('Directory user has no account');
      return { id: stored.id };`,
    replace: `      return stored
        ? { id: stored.id }
        : {
            change: {
              kind: 'user',
              data: {
                name: resolved.name,
                email: resolved.email,
                idOnTheSource: resolved.idOnTheSource,
                provider: 'openid',
                emailVerified: false,
              },
            },
          };`,
    run: PERMISSIONS_SPEC,
    kills: [
      `${CONSOLE} 1 a directory person without a Console account is refused with the unknown-principal answer, and creates nothing`,
    ],
  },
  {
    id: 'P2',
    name: 'the principal storage creates a principal again',
    file: PROVISIONING,
    find: `          throw new Error('A permission change never creates a principal');`,
    replace: `          const id = new mongoose.Types.ObjectId();
          await model.create([{ _id: id, ...change.data }], { session });
          ids.push(id.toString());`,
    run: STORAGE_SPEC,
    kills: [
      'principal storage with transactions: false never creates a principal: a change without an id rolls back the batch and writes nothing',
      'principal storage with transactions: true never creates a principal: a change without an id rolls back the batch and writes nothing',
    ],
  },
  {
    id: 'P3',
    name: "a directory user is looked up by the caller's e-mail",
    file: PRINCIPALS,
    find: `        (await methods.findPermissionUser({ email: resolved.email }));`,
    replace: `        (await methods.findPermissionUser({ email: principal.email ?? resolved.email }));`,
    run: PERMISSIONS_SPEC,
    kills: [
      `${CONSOLE} 1b′ with the directory on, the grant goes to the account the directory names, never the forged e-mail`,
    ],
  },
  {
    id: 'P4',
    name: 'the directory integration gate is removed',
    file: CONTROLLER,
    find: `      useEntraId && accessToken`,
    replace: `      accessToken`,
    run: PERMISSIONS_SPEC,
    kills: [
      `${SHARING} does not create accounts or disclose users when integration is unavailable: disabled`,
      ...onEach(
        '1a a directory principal with the directory off creates nothing, and answers exactly as an unknown local id',
      ),
    ],
  },
  {
    id: 'P5',
    name: "a directory principal the directory doesn't confirm falls back to the caller's fields",
    file: PRINCIPALS,
    find: `      resolved = await resolveDirectoryPrincipal(principal, authContext, createClient);`,
    replace: `      resolved =
        (await resolveDirectoryPrincipal(principal, authContext, createClient)) ??
        (principal as TPrincipal);`,
    run: PERMISSIONS_SPEC,
    kills: [
      ...onEach('1b a forged e-mail of an existing user binds nothing and reveals nothing'),
      `${CONSOLE} 8 with the directory off, a directory principal naming a linked account by its source id is refused`,
    ],
  },
  {
    id: 'P6',
    name: 'the 24-hex principal id check is removed (operators and arrays reach the query)',
    file: PRINCIPALS,
    find: `  if (typeof id !== 'string' || !/^[a-f\\d]{24}$/i.test(id)) {
    throw new InvalidPrincipalError('Invalid local principal ID');
  }
  return id;`,
    replace: `  return id as string;`,
    run: PERMISSIONS_SPEC,
    kills: onEach(
      '1e an operator, array or malformed id reaches no query and answers as an unknown id',
    ),
  },
  {
    id: 'P7',
    name: "a stored group's e-mail is rewritten from the caller's field",
    file: PRINCIPALS,
    find: `      ...(resolved.email && { email: resolved.email }),`,
    replace: `      ...(resolved.email && { email: principal.email ?? resolved.email }),`,
    run: PERMISSIONS_SPEC,
    kills: [
      `${SHARING} binds a stored local group to the directory id from the directory record, with the integration on`,
    ],
  },
  {
    id: 'P8',
    name: 'over-fix: an existing local principal is refused',
    file: PRINCIPALS,
    find: `      if (!stored)
        throw new InvalidPrincipalError(`,
    replace: `      if (stored || !stored)
        throw new InvalidPrincipalError(`,
    run: PERMISSIONS_SPEC,
    kills: onEach('1g an existing local user still gets the grant'),
  },
  {
    id: 'P9',
    name: 'an unknown role is accepted',
    file: PRINCIPALS,
    find: `      if (!(await methods.findPermissionRole({ name }))) {`,
    replace: `      if (false) {`,
    run: PERMISSIONS_SPEC,
    kills: [`${CONSOLE} 3 an unknown role is refused; a role that exists still works`],
  },
  {
    id: 'P10',
    name: 'an unknown principal is skipped instead of refusing the change',
    file: PRINCIPALS,
    find: `    if (missing) {
      throw new PrincipalNotFoundError(missing.principal.type);
    }`,
    replace: `    if (missing) {
      void missing;
    }`,
    run: PERMISSIONS_SPEC,
    kills: [
      `${CONSOLE} the whole change is refused when any principal is unknown: nothing is granted`,
      ...onEach(
        '1a a directory principal with the directory off creates nothing, and answers exactly as an unknown local id',
      ),
    ],
  },
  {
    id: 'P11',
    name: 'a directory group the Console does not store is let through',
    file: PRINCIPALS,
    find: `    if (!stored) throw new InvalidPrincipalError('Directory group is not stored');`,
    replace: `    if (!stored) return { id: null };`,
    run: PERMISSIONS_SPEC,
    kills: [`${SHARING} creates no group from sharing, even one the directory confirms`],
  },
  {
    id: 'P12',
    name: "the share dialog doesn't recognize a refused user",
    file: DIALOG_ERRORS,
    find: `  return data?.code === 'PRINCIPAL_NOT_FOUND' && data?.principalType === 'user';`,
    replace: `  return data?.code === 'PRINCIPAL_NOT_FOUND' && data?.principalType === 'group';`,
    run: DIALOG_SPEC,
    kills: [
      'GenericGrantAccessDialog - a refused save says exactly that the person has no Console account when a user is refused as missing',
    ],
  },
  // Rule 2: a refused chat request saves only into the caller's own conversation.
  {
    id: 'D1',
    name: 'the ownership check of a refused request is removed',
    file: DENIAL,
    find: `  if (conversation?.conversationId !== conversationId || conversation.user !== user) {`,
    replace: `  if (conversation?.conversationId !== conversationId) {`,
    run: OWNER_SPEC,
    kills: [
      `${refusal('ban')} 2a ban: naming someone else's conversation saves nothing there`,
      `${refusal('moderation')} 2a moderation: naming someone else's conversation saves nothing there`,
    ],
  },
  {
    id: 'D2',
    name: 'the ownership check of a refused request is removed (message limit)',
    file: DENIAL,
    find: `  if (conversation?.conversationId !== conversationId || conversation.user !== user) {`,
    replace: `  if (conversation?.conversationId !== conversationId) {`,
    run: LIMIT_SPEC,
    kills: [
      `${LIMIT} 2a limit: naming someone else's conversation saves nothing there`,
      `${LIMIT} 2g limit on the steer route: naming someone else's conversation saves nothing there`,
    ],
  },
  {
    id: 'D3',
    name: "a conversation that is not stored counts as the caller's own",
    file: DENIAL,
    find: `  const conversation =
    req.resolvedConversation === undefined
      ? await find(conversationId, 'conversationId user isTemporary expiredAt')
      : req.resolvedConversation;`,
    replace: `  const conversation =
    (req.resolvedConversation === undefined
      ? await find(conversationId, 'conversationId user isTemporary expiredAt')
      : req.resolvedConversation) ?? ({ conversationId, user } as Conversation);`,
    run: OWNER_SPEC,
    kills: [
      `${refusal('ban')} 2b ban: naming a conversation that isn't stored saves nothing`,
      `${refusal('moderation')} 2b moderation: naming a conversation that isn't stored saves nothing`,
    ],
  },
  {
    id: 'D4',
    name: 'over-fix: a refused request never saves',
    file: DENY,
    find: `  const shouldSaveMessage = conversation != null;`,
    replace: `  const shouldSaveMessage = conversation != null && false;`,
    run: OWNER_SPEC,
    kills: [
      `${refusal('ban')} 2c ban: in the caller's own conversation the answer and both saved rows are as before`,
      `${refusal('moderation')} 2c moderation: in the caller's own conversation the answer and both saved rows are as before`,
    ],
  },
  {
    id: 'D5',
    name: "the saved message takes the request's retention instead of the stored conversation's",
    file: DENY,
    find: `        isTemporary: conversation.isTemporary ?? req.body.isTemporary,`,
    replace: `        isTemporary: req.body.isTemporary,`,
    run: OWNER_SPEC,
    kills: [
      `${refusal('ban')} 2c ban: both rows carry the stored conversation's retention, not the request's`,
      `${refusal('moderation')} 2c moderation: both rows carry the stored conversation's retention, not the request's`,
    ],
  },
  {
    id: 'D6',
    name: "an access refusal may save into the caller's own conversation",
    file: CONVO_ACCESS,
    find: `  return await denyRequest(req, res, errorMessage, false);`,
    replace: `  return await denyRequest(req, res, errorMessage);`,
    run: OWNER_SPEC,
    kills: [
      `${ACCESS} 2f chat start's refusal saves nothing even when the stored conversation is the caller's own`,
    ],
  },
  {
    id: 'D7',
    name: "a refusal's answer depends on whether it saved",
    file: DENY,
    find: `    shouldSaveMessage,
    user: req.user.id,`,
    replace: `    shouldSaveMessage,
    ...(shouldSaveMessage ? {} : { saved: false }),
    user: req.user.id,`,
    run: OWNER_SPEC,
    kills: [
      `${ACCESS} 2d the conversation-access refusal for someone else's conversation is byte-identical to main's`,
      `${ACCESS} 2e chat start's refusal at someone else's live generation is byte-identical to main's`,
      `${refusal('ban')} 2a ban: the answer for someone else's conversation is byte-identical to main's`,
    ],
  },
  // An id that decides access is one string.
  {
    id: 'I1',
    name: "the password reset's user id check is removed",
    file: AUTH_SERVICE,
    find: `    typeof userId !== 'string' ||
    !OBJECT_ID_STRING.test(userId) ||
`,
    replace: ``,
    run: RESET_SPEC,
    kills: [
      `${RESET} refuses an array of the caller and another account, and changes no password`,
      `${RESET} refuses an array of another account and the caller, and changes no password`,
      `${RESET} refuses a number, and changes no password`,
      `${RESET} refuses a malformed id, and changes no password`,
    ],
  },
  {
    id: 'I2',
    name: "the upload's agent id check is removed",
    file: UPLOAD_ROUTING,
    find: `  if (typeof agentId !== 'string') {
    return Promise.resolve(null);
  }`,
    replace: `  if (false) {
    return Promise.resolve(null);
  }`,
    run: FILES_SPEC,
    kills: [
      `${FILE_ROWS} a multipart upload naming a $regex that matches the agent answers exactly as a missing agent`,
      `${FILE_ROWS} an images upload naming a $regex agent_id answers exactly as a missing agent`,
    ],
  },
  {
    id: 'I3',
    name: "the file removal's agent id check is removed",
    file: FILES,
    find: `typeof req.body.agent_id === 'string' ? await db.getAgent({ id: req.body.agent_id }) : null;`,
    replace: `await db.getAgent({ id: req.body.agent_id });`,
    run: FILES_SPEC,
    kills: [
      `${FILE_ROWS} a JSON delete naming the agent id as an array answers as a missing agent and removes nothing`,
    ],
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
      `FAIL usage: node scripts/mindstone-principal-denied-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-principal-denied-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= buildFor(path) != null;
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildApi();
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

/** Throws when a .ts or .tsx file does not parse as TypeScript. */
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

/** Runs one spec ({ cwd, spec, args }); returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec, args = [] }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, ...args, '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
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

console.log('-- build @librechat/data-schemas and @librechat/api from the unmutated source');
buildApi();
console.log('-- control run (unmutated)');
for (const run of [...new Set(selected.map((m) => m.run))]) {
  const controlNames = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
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
    if (path.endsWith('.js')) execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    if (/\.tsx?$/.test(path)) checkParses(path);
    // The api workspace reads @librechat/api and data-schemas from their builds: rebuild with the mutant in.
    if (buildFor(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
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
    if (buildFor(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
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
