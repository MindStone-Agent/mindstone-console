/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check (console #316) of the three named minting doors: each reads the account's ban
 * before the calls named for it below, and the two OpenID services are handed the ban read. It
 * checks these functions only; it searches for nothing else.
 *
 * - `setAuthTokens` (`api/server/services/AuthService.js`) reads the ban before it makes a session
 *   or signs a token.
 * - `sendOpenIDAuthResponse` (`packages/api/src/auth/openid/recovery.ts`) reads the ban before it
 *   publishes or stores an OpenID session.
 * - `performIdpRefreshGrant` (`packages/api/src/auth/openid/session.ts`) reads the ban before the
 *   provider grant, and again after it, before anything is written.
 *
 * The checker is run against edited sources first, to show it fails on the forms below.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Each door: its file, its function, its ban read, and the calls that must each come after a read. */
const DOORS = [
  {
    file: 'api/server/services/AuthService.js',
    name: 'setAuthTokens',
    check: 'accountIsBanned',
    reads: 1,
    after: [['createSession', 'generateRefreshToken', 'generateToken']],
  },
  {
    file: 'packages/api/src/auth/openid/recovery.ts',
    name: 'sendOpenIDAuthResponse',
    check: 'isAccountBanned',
    reads: 1,
    after: [['setOpenIDAuthTokens', 'storeOpenIDSession', 'storeRefreshTokenBridge']],
  },
  {
    file: 'packages/api/src/auth/openid/session.ts',
    name: 'performIdpRefreshGrant',
    check: 'isAccountBanned',
    reads: 2,
    /** The first read precedes the grant; the second follows it and precedes every write. */
    after: [
      ['refreshTokenGrant'],
      ['syncRefreshTokenCookie', 'storeOpenIdSession', 'upsertSession'],
    ],
  },
];

/** The services that build the OpenID doors must be handed the ban read. */
const WIRING = [
  {
    file: 'api/server/services/OpenIDRefreshRecovery.js',
    text: 'isAccountBanned: accountIsBanned',
  },
  { file: 'api/server/services/OpenIDSessionRefresh.js', text: 'isAccountBanned: accountIsBanned' },
];

const isFunctionNode = (node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

function functionName(node) {
  if (node.name && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  return null;
}

const calleeName = (expression) => {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  return null;
};

/** The calls inside the named function, in source order, by callee name. */
function callsIn(file, text, name) {
  const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  let door = null;
  const find = (node) => {
    if (!door && isFunctionNode(node) && functionName(node) === name) {
      door = node;
      return;
    }
    ts.forEachChild(node, find);
  };
  find(source);
  if (!door) {
    return null;
  }
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      calls.push({ name: calleeName(node.expression), pos: node.getStart(source) });
    }
    ts.forEachChild(node, visit);
  };
  visit(door);
  return calls.sort((a, b) => a.pos - b.pos);
}

function check(sources) {
  const problems = [];
  for (const door of DOORS) {
    const calls = callsIn(door.file, sources[door.file] ?? '', door.name);
    if (!calls) {
      problems.push(`door ${door.name} is gone from ${door.file}`);
      continue;
    }
    const reads = calls.filter((call) => call.name === door.check).map((call) => call.pos);
    if (reads.length < door.reads) {
      problems.push(`door ${door.name} reads the ban ${reads.length} time(s), not ${door.reads}`);
      continue;
    }
    door.after.forEach((names, index) => {
      const readAt = reads[index];
      const nextReadAt = reads[index + 1] ?? Infinity;
      for (const call of calls) {
        if (names.includes(call.name) && call.pos < readAt) {
          problems.push(`door ${door.name} calls ${call.name} before its ban read`);
        }
        if (index < door.after.length - 1 && names.includes(call.name) && call.pos > nextReadAt) {
          problems.push(`door ${door.name} calls ${call.name} after its next ban read`);
        }
      }
    });
  }
  for (const wire of WIRING) {
    if (!(sources[wire.file] ?? '').includes(wire.text)) {
      problems.push(`${wire.file} no longer hands its door the ban read (${wire.text})`);
    }
  }
  return problems;
}

describe('the three minting doors read the ban first (console #316)', () => {
  const sources = Object.fromEntries(
    [...DOORS.map((door) => door.file), ...WIRING.map((wire) => wire.file)].map((file) => [
      file,
      read(file),
    ]),
  );
  const edited = (file, transform) => ({ ...sources, [file]: transform(sources[file]) });
  const expectProblem = (problems, pattern) =>
    expect(problems.some((problem) => pattern.test(problem))).toBe(true);

  it('each door reads the ban before it mints, and both OpenID services are handed the read', () => {
    expect(check(sources)).toEqual([]);
  });

  describe('fails on', () => {
    it('setAuthTokens without its ban read', () => {
      const problems = check(
        edited('api/server/services/AuthService.js', (text) =>
          text.replace(
            'Promise.all([getUserById(userId), accountIsBanned(userId)])',
            'Promise.all([getUserById(userId), Promise.resolve(false)])',
          ),
        ),
      );
      expectProblem(problems, /door setAuthTokens reads the ban 0 time/);
    });

    it('the publication door publishing before it reads the ban', () => {
      const problems = check(
        edited('packages/api/src/auth/openid/recovery.ts', (text) =>
          text.replace(
            '    const userId = user._id.toString();\n    /** Console #316',
            "    const userId = user._id.toString();\n    storeOpenIDSession(userId, 'early');\n    /** Console #316",
          ),
        ),
      );
      expectProblem(
        problems,
        /door sendOpenIDAuthResponse calls storeOpenIDSession before its ban read/,
      );
    });

    it('the in-request refresh door asking the provider before its first read', () => {
      const problems = check(
        edited('packages/api/src/auth/openid/session.ts', (text) =>
          text.replace(
            '    /**\n     * Console #316: the ban door. Read before the grant',
            '    await openIdClient.refreshTokenGrant(getOpenIdConfig(), refreshToken, {});\n    /**\n     * Console #316: the ban door. Read before the grant',
          ),
        ),
      );
      expectProblem(
        problems,
        /door performIdpRefreshGrant calls refreshTokenGrant before its ban read/,
      );
    });

    it('the in-request refresh door with only one read', () => {
      const problems = check(
        edited('packages/api/src/auth/openid/session.ts', (text) =>
          text.replace(
            'nothing is returned.\n     */\n    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {',
            'nothing is returned.\n     */\n    if (false) {',
          ),
        ),
      );
      expectProblem(problems, /door performIdpRefreshGrant reads the ban 1 time\(s\), not 2/);
    });

    it('an OpenID service built without the ban read', () => {
      const problems = check(
        edited('api/server/services/OpenIDRefreshRecovery.js', (text) =>
          text.replace('isAccountBanned: accountIsBanned', ''),
        ),
      );
      expectProblem(problems, /OpenIDRefreshRecovery\.js no longer hands its door the ban read/);
    });
  });
});
