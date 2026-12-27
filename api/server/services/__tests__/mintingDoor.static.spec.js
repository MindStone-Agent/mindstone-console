/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check (console #316): every session and every token is minted behind a door that reads the
 * account's ban. It fails on a new caller that mints without one.
 *
 * 1. Its vocabulary is derived from the source. A **primitive** creates a session or signs a token:
 *    `jwt.sign` (or `sign` taken from `jsonwebtoken`), `signPayload`, `new Session(...)`, and a
 *    `Session` write with `upsert: true`. Every named function in `api/`, `packages/api/src` and
 *    `packages/data-schemas/src` (outside tests) whose body calls a primitive is a **minter**, and
 *    its name joins the vocabulary.
 * 2. Every call of a minter in `api/` and `packages/api/src` must be inside a **door** after the
 *    door's ban read, or be listed in `api/test/mintingDoorAllowlist.js` with the same count and its
 *    reason. A call of a door is the door, and is fine anywhere. A primitive called outside any named
 *    function is a mint with no name, and must be listed too.
 * 3. Each door reads the ban before its first mint, and the services that build the OpenID doors
 *    are handed the ban read.
 *
 * The doors: `setAuthTokens` (every local session), `sendOpenIDAuthResponse` (every OpenID session
 * publication) and `performIdpRefreshGrant` (every in-request provider refresh).
 *
 * Limit: a minter passed in as a function (a dependency) and called under another name is not a
 * call this check sees; the services' dependency names are pinned in (3) instead.
 *
 * The checker is run against edited sources first, to show it fails on the forms below.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const ALLOWLIST = require('../../../test/mintingDoorAllowlist');

const ROOT = path.join(__dirname, '../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const NOT_CODE =
  /(^|\/)(node_modules|dist|coverage|__tests__|__mocks__|__test-utils__|test|tests|specs?|e2e)(\/|$)|\.(spec|test)\.[jt]sx?$|\.d\.ts$/;
const CALL_ROOTS = ['api', 'packages/api/src'];
const DERIVE_ROOTS = [...CALL_ROOTS, 'packages/data-schemas/src'];

const DOORS = [
  { file: 'api/server/services/AuthService.js', name: 'setAuthTokens', check: 'accountIsBanned' },
  {
    file: 'packages/api/src/auth/openid/recovery.ts',
    name: 'sendOpenIDAuthResponse',
    check: 'isAccountBanned',
  },
  {
    file: 'packages/api/src/auth/openid/session.ts',
    name: 'performIdpRefreshGrant',
    check: 'isAccountBanned',
  },
];
const DOOR_NAMES = new Set(DOORS.map((door) => door.name));

/** The services that build the OpenID doors must be handed the ban read. */
const WIRING = [
  {
    file: 'api/server/services/OpenIDRefreshRecovery.js',
    text: 'isAccountBanned: accountIsBanned',
  },
  { file: 'api/server/services/OpenIDSessionRefresh.js', text: 'isAccountBanned: accountIsBanned' },
];

function codeFiles(dir, sources, out = []) {
  if (sources) {
    return Object.keys(sources).filter(
      (file) =>
        file.startsWith(`${dir}/`) && /\.(js|ts|mjs|cjs)$/.test(file) && !NOT_CODE.test(file),
    );
  }
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (NOT_CODE.test(rel)) {
      continue;
    }
    if (entry.isDirectory()) {
      codeFiles(rel, undefined, out);
    } else if (/\.(js|ts|mjs|cjs)$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

const realSources = () => {
  const sources = {};
  for (const root of DERIVE_ROOTS) {
    for (const file of codeFiles(root)) {
      sources[file] = read(file);
    }
  }
  return sources;
};

/** The name a function node is known by: its own, or the variable, property or member it is set to. */
function functionName(node) {
  if (node.name && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (
    parent &&
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(parent.left)
  ) {
    return parent.left.name.text;
  }
  return null;
}

const isFunctionNode = (node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

function calleeName(expression) {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  if (
    ts.isElementAccessExpression(expression) &&
    ts.isStringLiteral(expression.argumentExpression)
  ) {
    return expression.argumentExpression.text;
  }
  return null;
}

const receiverText = (expression) =>
  ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
    ? expression.expression.text
    : null;

const hasUpsertTrue = (args) =>
  args.some(
    (arg) =>
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some(
        (prop) =>
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === 'upsert' &&
          prop.initializer.kind === ts.SyntaxKind.TrueKeyword,
      ),
  );

/** Whether a call or `new` creates a session or signs a token by itself. */
function isPrimitive(node, signsByName) {
  if (ts.isNewExpression(node)) {
    return ts.isIdentifier(node.expression) && node.expression.text === 'Session';
  }
  const name = calleeName(node.expression);
  if (name === 'signPayload') {
    return true;
  }
  if (name === 'sign') {
    if (ts.isIdentifier(node.expression)) {
      return signsByName;
    }
    const receiver = receiverText(node.expression);
    return receiver === 'jwt' || receiver === 'jsonwebtoken';
  }
  return receiverText(node.expression) === 'Session' && hasUpsertTrue(node.arguments);
}

/** Parsed files, by name and text, so the edited-source rows parse only what they change. */
const parsed = new Map();

/** Every call and `new` in a file, with its enclosing named function (the innermost one). */
function callsOf(file, text) {
  const key = `${file}\0${text}`;
  if (!parsed.has(key)) {
    parsed.set(key, parseCalls(file, text));
  }
  return parsed.get(key);
}

function parseCalls(file, text) {
  const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const signsByName =
    /\{[^}]*\bsign\b[^}]*\}\s*=\s*require\(\s*['"]jsonwebtoken['"]\s*\)|import\s*\{[^}]*\bsign\b[^}]*\}\s*from\s*['"]jsonwebtoken['"]/.test(
      text,
    );
  const calls = [];
  const visit = (node, owners) => {
    let next = owners;
    if (isFunctionNode(node)) {
      next = [...owners, { name: functionName(node), node }];
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const owner = [...next].reverse().find((entry) => entry.name);
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      calls.push({
        file,
        name: ts.isNewExpression(node) ? null : calleeName(node.expression),
        primitive: isPrimitive(node, signsByName),
        owner: owner?.name ?? null,
        ownerNode: owner?.node ?? null,
        pos: node.getStart(source),
        line: text.split('\n')[line].trim(),
      });
    }
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(source, []);
  return calls;
}

/** Checks the sources; returns the problems (none on a clean tree) and what it derived. */
function check(sources) {
  const problems = [];
  const perFile = {};
  for (const file of Object.keys(sources)) {
    if (DERIVE_ROOTS.some((root) => file.startsWith(`${root}/`)) && !NOT_CODE.test(file)) {
      perFile[file] = callsOf(file, sources[file]);
    }
  }

  const minters = new Set();
  for (const calls of Object.values(perFile)) {
    for (const call of calls) {
      if (call.primitive && call.owner && !DOOR_NAMES.has(call.owner)) {
        minters.add(call.owner);
      }
    }
  }

  /** Doors: present, and reading the ban before their first mint. */
  const doorChecks = {};
  for (const door of DOORS) {
    const calls = (perFile[door.file] ?? []).filter((call) => call.owner === door.name);
    const checkAt = calls.find((call) => call.name === door.check)?.pos;
    if (calls.length === 0) {
      problems.push(`door ${door.name} is gone from ${door.file}`);
      continue;
    }
    if (checkAt == null) {
      problems.push(`door ${door.name} (${door.file}) no longer reads the ban (${door.check})`);
      continue;
    }
    doorChecks[`${door.file}#${door.name}`] = checkAt;
    const early = calls.find(
      (call) => call.pos < checkAt && (call.primitive || minters.has(call.name)),
    );
    if (early) {
      problems.push(
        `door ${door.name} (${door.file}) mints before it reads the ban: ${early.line}`,
      );
    }
  }

  for (const wire of WIRING) {
    if (!(sources[wire.file] ?? '').includes(wire.text)) {
      problems.push(`${wire.file} no longer hands its door the ban read (${wire.text})`);
    }
  }

  /** Every mint outside a door, counted per file and line. */
  const found = {};
  for (const [file, calls] of Object.entries(perFile)) {
    if (!CALL_ROOTS.some((root) => file.startsWith(`${root}/`))) {
      continue;
    }
    for (const call of calls) {
      const isMint = (call.primitive && !call.owner) || (call.name && minters.has(call.name));
      if (!isMint || DOOR_NAMES.has(call.name)) {
        continue;
      }
      if (call.primitive && call.owner && !minters.has(call.name)) {
        continue;
      }
      const door = DOORS.find((d) => d.file === file && d.name === call.owner);
      if (door && call.pos > doorChecks[`${file}#${door.name}`]) {
        continue;
      }
      found[file] ??= {};
      found[file][call.line] = (found[file][call.line] ?? 0) + 1;
    }
  }

  const listed = Object.fromEntries(ALLOWLIST.map((group) => [group.file, group]));
  for (const [file, lines] of Object.entries(found)) {
    for (const [line, count] of Object.entries(lines)) {
      const allowed = listed[file]?.mints?.[line];
      if (allowed == null) {
        problems.push(`${file}: mints without a ban-checked door: ${line}`);
      } else if (allowed !== count) {
        problems.push(`${file}: ${line} appears ${count} times, the allowlist says ${allowed}`);
      }
    }
  }
  for (const group of ALLOWLIST) {
    if (!group.reason) {
      problems.push(`${group.file}: allowlist group has no reason`);
    }
    for (const line of Object.keys(group.mints)) {
      if (found[group.file]?.[line] == null) {
        problems.push(`${group.file}: allowlist entry no longer matches the code: ${line}`);
      }
    }
  }
  return { problems, minters, found };
}

describe('every session and token is minted behind a ban-checked door (console #316)', () => {
  const sources = realSources();
  const edited = (file, transform) => ({ ...sources, [file]: transform(sources[file]) });
  const expectProblem = (result, pattern) =>
    expect(result.problems.some((problem) => pattern.test(problem))).toBe(true);

  it('derives the minters from the source', () => {
    const { minters } = check(sources);
    for (const name of [
      'generateToken',
      'createSession',
      'generateRefreshToken',
      'rotateRefreshToken',
      'upsertSession',
      'generateShortLivedToken',
      'generateAgentTriggerToken',
      'generate2FATempToken',
      'setOpenIDMarkerCookies',
    ]) {
      expect([...minters]).toContain(name);
    }
  });

  it('finds no mint outside a door that is not listed with its reason', () => {
    expect(check(sources).problems).toEqual([]);
  });

  describe('fails on', () => {
    it('a new route that signs a token for the caller', () => {
      const file = 'api/server/routes/newMint.js';
      const result = check({
        ...sources,
        [file]: [
          "const { generateToken } = require('~/models');",
          "router.post('/token', async (req, res) => res.send(await generateToken(req.user)));",
        ].join('\n'),
      });
      expectProblem(result, /newMint\.js: mints without a ban-checked door: router\.post/);
    });

    it('a new caller that makes a session directly', () => {
      const file = 'api/server/services/AuthService.js';
      const result = check(
        edited(file, (text) =>
          text.replace(
            'const refreshLocalSession = async',
            'const makeSessionFor = async (userId) => createSession(userId);\nconst refreshLocalSession = async',
          ),
        ),
      );
      expectProblem(
        result,
        /AuthService\.js: mints without a ban-checked door: const makeSessionFor/,
      );
    });

    it('a new jwt.sign in a route file, with no function around it', () => {
      const result = check({
        ...sources,
        'api/server/routes/topLevel.js': "const t = jwt.sign({ id: 'x' }, 'secret');",
      });
      expectProblem(result, /topLevel\.js: mints without a ban-checked door/);
    });

    it('a new minter, and a caller of it', () => {
      const result = check({
        ...sources,
        'api/server/services/newMinter.js': [
          "const jwt = require('jsonwebtoken');",
          "function mintFor(id) { return jwt.sign({ id }, 'secret'); }",
          'module.exports = { mintFor };',
        ].join('\n'),
        'api/server/routes/usesMinter.js':
          'router.get("/m", (req, res) => res.send(mintFor(req.user.id)));',
      });
      expect([...result.minters]).toContain('mintFor');
      expectProblem(result, /usesMinter\.js: mints without a ban-checked door/);
    });

    it('setAuthTokens without its ban read', () => {
      const file = 'api/server/services/AuthService.js';
      const result = check(
        edited(file, (text) =>
          text.replace(
            'Promise.all([getUserById(userId), accountIsBanned(userId)])',
            'Promise.all([getUserById(userId), Promise.resolve(false)])',
          ),
        ),
      );
      expectProblem(result, /door setAuthTokens .* no longer reads the ban/);
    });

    it('the publication door reading the ban after it mints', () => {
      const file = 'packages/api/src/auth/openid/recovery.ts';
      const result = check(
        edited(file, (text) =>
          text.replace(
            '    const userId = user._id.toString();\n    /** Console #316',
            "    const userId = user._id.toString();\n    jwt.sign({ id: userId }, 'early');\n    /** Console #316",
          ),
        ),
      );
      expectProblem(result, /door sendOpenIDAuthResponse .* mints before it reads the ban/);
    });

    it('the in-request refresh door without its ban read', () => {
      const file = 'packages/api/src/auth/openid/session.ts';
      const result = check(
        edited(file, (text) => text.replace('(await isAccountBanned(String(banUserId)))', 'false')),
      );
      expectProblem(result, /door performIdpRefreshGrant .* no longer reads the ban/);
    });

    it('an OpenID service built without the ban read', () => {
      const file = 'api/server/services/OpenIDRefreshRecovery.js';
      const result = check(
        edited(file, (text) => text.replace('isAccountBanned: accountIsBanned', '')),
      );
      expectProblem(result, /OpenIDRefreshRecovery\.js no longer hands its door the ban read/);
    });

    it('an allowlisted line appearing once more', () => {
      const file = 'api/server/controllers/auth/oauth.js';
      const result = check(
        edited(file, (text) =>
          text.replace(
            '        const token = await generateToken(req.user, sessionExpiry);',
            '        const token = await generateToken(req.user, sessionExpiry);\n        const token = await generateToken(req.user, sessionExpiry);',
          ),
        ),
      );
      expectProblem(result, /oauth\.js: .* appears 2 times, the allowlist says 1/);
    });
  });
});
