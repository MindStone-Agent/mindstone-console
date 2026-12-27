/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check (console #316): sessions and tokens are minted behind doors that read the account's
 * ban. It checks structure, in `api/` and `packages/api/src` outside tests:
 *
 * 1. **Imports.** Only the files listed in `api/test/mintingDoorAllowlist.js`, each with its reason,
 *    may import or use `jsonwebtoken`, the `Session` model, or a minting function. A minting
 *    function is one of the helpers listed there, or any named function (in those roots or in
 *    `packages/data-schemas/src`) that signs a token or writes a session itself, found from the
 *    source. An import counts under its original name, so an alias or a rename doesn't escape it;
 *    so do a destructuring of that name and a member read on a module (`models.generateToken`).
 * 2. **Door-only helpers.** A helper whose allowlist reason names its callers (`calledOnlyFrom`)
 *    fails on a call from any other function.
 * 3. **Doors.** Each door reads the ban before its first mint, and the two OpenID services are
 *    handed the ban read.
 *
 * It fails on a new import of a signing or session primitive, or of a function that makes one,
 * outside the listed files, and on a new caller of a door-only helper. It doesn't follow dynamic
 * model access (such as `mongoose.models`), a function passed by value, or a re-export with
 * `export *` (a named re-export is an import). "A function that makes
 * one" is a listed helper or a function that signs or writes a session in its own body; a new
 * function that only calls one of them is followed only once it is added to the list. A new mint
 * inside a file already listed for that import is not a new import; the doors, their rows and
 * their mutants cover those files.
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
const CHECK_ROOTS = ['api', 'packages/api/src'];
const DERIVE_ROOTS = [...CHECK_ROOTS, 'packages/data-schemas/src'];

/** The doors: calling one is going through the door, so their callers are not minters. */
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

/** The signing library and the session model, by the names a file reaches them with. */
const JWT_MODULE = 'jsonwebtoken';
const SESSION_MODEL = 'Session';

function codeFiles(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (NOT_CODE.test(rel)) {
      continue;
    }
    if (entry.isDirectory()) {
      codeFiles(rel, out);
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

const isFunctionNode = (node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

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

const isRequireCall = (node) =>
  node &&
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === 'require' &&
  node.arguments.length === 1 &&
  ts.isStringLiteralLike(node.arguments[0]);

/** `require(x)`, `await import(x)` or `require(x).y`: the module a value comes from, if any. */
function moduleOf(node) {
  let current = node;
  while (current && (ts.isAwaitExpression(current) || ts.isParenthesizedExpression(current))) {
    current = current.expression;
  }
  if (isRequireCall(current)) {
    return current.arguments[0].text;
  }
  if (
    current &&
    ts.isCallExpression(current) &&
    current.expression.kind === ts.SyntaxKind.ImportKeyword &&
    ts.isStringLiteralLike(current.arguments[0])
  ) {
    return current.arguments[0].text;
  }
  return null;
}

const propertyNameText = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null;

/**
 * One file read: the names it uses (by original name), its aliases, the calls in it with their
 * enclosing named function, and whether each call is a primitive.
 */
function parseFile(file, text) {
  const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  /** local name -> original name, for destructured and renamed imports */
  const aliases = new Map();
  /** local names bound to the signing library */
  const jwtNames = new Set();
  /** local names bound to a whole module (`const db = require(x)`, `import * as m`, a default import) */
  const moduleNames = new Set();
  /** names the file reaches: the signing library, the session model, and every other name */
  const uses = new Map();
  const recordUse = (name, node) => {
    if (!uses.has(name)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      uses.set(name, text.split('\n')[line].trim());
    }
  };

  const bindPattern = (pattern, moduleName, node) => {
    for (const element of pattern.elements) {
      if (!ts.isBindingElement(element)) {
        continue;
      }
      let original = null;
      if (element.propertyName) {
        original = propertyNameText(element.propertyName);
      } else if (ts.isIdentifier(element.name)) {
        original = element.name.text;
      }
      if (!original) {
        continue;
      }
      recordUse(original, node);
      if (ts.isIdentifier(element.name)) {
        aliases.set(element.name.text, original);
        if (moduleName === JWT_MODULE && original === 'default') {
          jwtNames.add(element.name.text);
        }
      }
    }
  };

  const prepass = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      if (from === JWT_MODULE) {
        recordUse(JWT_MODULE, node);
      }
      const clause = node.importClause;
      if (clause?.name) {
        moduleNames.add(clause.name.text);
        if (from === JWT_MODULE) {
          jwtNames.add(clause.name.text);
        }
      }
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        moduleNames.add(bindings.name.text);
        if (from === JWT_MODULE) {
          jwtNames.add(bindings.name.text);
        }
      }
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const original = (element.propertyName ?? element.name).text;
          recordUse(original, node);
          aliases.set(element.name.text, original);
        }
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      if (node.moduleSpecifier.text === JWT_MODULE) {
        recordUse(JWT_MODULE, node);
      }
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) {
          recordUse((element.propertyName ?? element.name).text, node);
        }
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const from = moduleOf(node.initializer);
      if (from != null && ts.isIdentifier(node.name)) {
        moduleNames.add(node.name.text);
      }
      if (from === JWT_MODULE) {
        recordUse(JWT_MODULE, node);
        if (ts.isIdentifier(node.name)) {
          jwtNames.add(node.name.text);
        }
      }
      if (ts.isObjectBindingPattern(node.name)) {
        bindPattern(node.name, from, node);
      }
    }
    if (isRequireCall(node) && node.arguments[0].text === JWT_MODULE) {
      recordUse(JWT_MODULE, node);
    }
    ts.forEachChild(node, prepass);
  };
  prepass(source);

  /** Whether an expression is a module, or reached from one (`db`, `require(x)`, `mongoose.models`). */
  const fromModule = (expression) => {
    let current = expression;
    while (
      current &&
      (ts.isPropertyAccessExpression(current) ||
        ts.isElementAccessExpression(current) ||
        ts.isNonNullExpression(current) ||
        ts.isParenthesizedExpression(current))
    ) {
      current = current.expression;
    }
    return (
      (current && ts.isIdentifier(current) && moduleNames.has(current.text)) ||
      moduleOf(current) != null
    );
  };
  /** A member of a module, read by name: `models.generateToken`, `require(x)['Session']`. */
  const memberUses = (node) => {
    if (ts.isPropertyAccessExpression(node) && fromModule(node.expression)) {
      recordUse(node.name.text, node);
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      fromModule(node.expression)
    ) {
      recordUse(node.argumentExpression.text, node);
    }
    ts.forEachChild(node, memberUses);
  };
  memberUses(source);

  const resolve = (name) => aliases.get(name) ?? name;
  /** The name a call reaches, through aliases and `.call`/`.apply`/`.bind`. */
  const calleeOf = (expression) => {
    let callee = expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      ['call', 'apply', 'bind'].includes(callee.name.text) &&
      (ts.isPropertyAccessExpression(callee.expression) || ts.isIdentifier(callee.expression))
    ) {
      callee = callee.expression;
    }
    if (ts.isIdentifier(callee)) {
      return { name: resolve(callee.text), receiver: null, bare: true };
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = ts.isIdentifier(callee.expression) ? callee.expression.text : null;
      return {
        name: callee.name.text,
        receiver,
        bare: false,
        moduleMember: fromModule(callee.expression),
      };
    }
    if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
      return {
        name: callee.argumentExpression.text,
        receiver: null,
        bare: false,
        moduleMember: fromModule(callee.expression),
      };
    }
    return { name: null };
  };

  const isSessionReceiver = (expression) =>
    (ts.isIdentifier(expression) && resolve(expression.text) === SESSION_MODEL) ||
    (ts.isPropertyAccessExpression(expression) && expression.name.text === SESSION_MODEL);

  const hasUpsertTrue = (args) =>
    args.some(
      (arg) =>
        ts.isObjectLiteralExpression(arg) &&
        arg.properties.some(
          (prop) =>
            ts.isPropertyAssignment(prop) &&
            propertyNameText(prop.name) === 'upsert' &&
            prop.initializer.kind === ts.SyntaxKind.TrueKeyword,
        ),
    );

  const isPrimitive = (node) => {
    if (ts.isNewExpression(node)) {
      return isSessionReceiver(node.expression);
    }
    const callee = calleeOf(node.expression);
    if (callee.name === 'signPayload') {
      return true;
    }
    if (callee.name === 'sign') {
      if (callee.bare) {
        return true;
      }
      return callee.receiver != null && jwtNames.has(callee.receiver);
    }
    if (
      ts.isPropertyAccessExpression(node.expression) &&
      isSessionReceiver(node.expression.expression)
    ) {
      const method = node.expression.name.text;
      return ['create', 'insertMany'].includes(method) || hasUpsertTrue(node.arguments);
    }
    return false;
  };

  /** `sign` called bare counts only when it came from the signing library. */
  const bareSignFromJwt = (node) => {
    const callee = calleeOf(node.expression);
    if (callee.name !== 'sign' || !callee.bare || !ts.isIdentifier(node.expression)) {
      return true;
    }
    const local = node.expression.text;
    return aliases.get(local) === 'sign' && uses.has(JWT_MODULE);
  };

  const calls = [];
  const visit = (node, owners) => {
    let next = owners;
    if (isFunctionNode(node)) {
      next = [...owners, functionName(node)];
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const owner = [...next].reverse().find(Boolean) ?? null;
      const ownerChain = next.filter(Boolean).join('>') || null;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const callee = ts.isNewExpression(node) ? { name: null } : calleeOf(node.expression);
      calls.push({
        file,
        name: callee.name,
        /** a bare call, or a call on a module's member: what the minter closure follows */
        follows: callee.bare === true || callee.moduleMember === true,
        primitive: isPrimitive(node) && (ts.isNewExpression(node) || bareSignFromJwt(node)),
        owner,
        ownerChain,
        pos: node.getStart(source),
        line: text.split('\n')[line].trim(),
      });
    }
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(source, []);
  return { uses, calls };
}

const parsed = new Map();
function parseCached(file, text) {
  const key = `${file}\0${text}`;
  if (!parsed.has(key)) {
    parsed.set(key, parseFile(file, text));
  }
  return parsed.get(key);
}

const inRoots = (file, roots) => roots.some((root) => file.startsWith(`${root}/`));

/** Checks the sources; returns the problems (none on a clean tree) and what it derived. */
function check(sources, allowlist = ALLOWLIST) {
  const problems = [];
  const perFile = {};
  for (const file of Object.keys(sources)) {
    if (inRoots(file, DERIVE_ROOTS) && !NOT_CODE.test(file) && /\.(js|ts|mjs|cjs)$/.test(file)) {
      perFile[file] = parseCached(file, sources[file]);
    }
  }

  /** Minting functions: the listed helpers, and every named function that signs or writes a session itself. */
  const minters = new Set(allowlist.helpers);
  for (const { calls } of Object.values(perFile)) {
    for (const call of calls) {
      if (call.primitive && call.owner && !DOOR_NAMES.has(call.owner)) {
        minters.add(call.owner);
      }
    }
  }
  for (const door of DOOR_NAMES) {
    minters.delete(door);
  }

  /** 1. Imports and uses, by file. */
  const watched = (name) => name === JWT_MODULE || name === SESSION_MODEL || minters.has(name);
  const found = {};
  for (const [file, { uses }] of Object.entries(perFile)) {
    if (!inRoots(file, CHECK_ROOTS)) {
      continue;
    }
    for (const [name, line] of uses) {
      if (watched(name)) {
        found[file] ??= {};
        found[file][name] = line;
      }
    }
  }
  const listed = new Map(allowlist.imports.map((group) => [group.file, group]));
  for (const [file, names] of Object.entries(found)) {
    for (const [name, line] of Object.entries(names)) {
      if (!listed.get(file)?.names.includes(name)) {
        problems.push(`${file}: uses ${name} and isn't listed for it: ${line}`);
      }
    }
  }
  for (const group of allowlist.imports) {
    if (!group.reason) {
      problems.push(`${group.file}: allowlist entry has no reason`);
    }
    for (const name of group.names) {
      if (found[group.file]?.[name] == null) {
        problems.push(`${group.file}: allowlist lists ${name}, which the file no longer uses`);
      }
    }
  }

  /** 2. Door-only helpers. */
  for (const [helper, { callers, reason }] of Object.entries(allowlist.calledOnlyFrom)) {
    if (!reason) {
      problems.push(`calledOnlyFrom ${helper} has no reason`);
    }
    const seen = new Set();
    for (const [file, { calls }] of Object.entries(perFile)) {
      if (!inRoots(file, CHECK_ROOTS)) {
        continue;
      }
      for (const call of calls) {
        if (call.name !== helper) {
          continue;
        }
        /** A caller is named by its function, or by the end of its chain of enclosing functions (`a>b`). */
        const chain = call.ownerChain ?? '';
        const match = callers.find((caller) => {
          const [callerFile, fn] = caller.split('#');
          return callerFile === file && (chain === fn || chain.endsWith(`>${fn}`));
        });
        if (match) {
          seen.add(match);
        } else {
          problems.push(
            `${file}: calls ${helper} from ${call.ownerChain ?? '(no function)'}, which only ${callers.join(', ')} may call: ${call.line}`,
          );
        }
      }
    }
    for (const caller of callers) {
      if (!seen.has(caller)) {
        problems.push(`calledOnlyFrom ${helper} lists ${caller}, which no longer calls it`);
      }
    }
  }

  /** 3. Doors and their wiring. */
  for (const door of DOORS) {
    const calls = (perFile[door.file]?.calls ?? []).filter((call) => call.owner === door.name);
    const checkAt = calls.find((call) => call.name === door.check)?.pos;
    if (calls.length === 0) {
      problems.push(`door ${door.name} is gone from ${door.file}`);
      continue;
    }
    if (checkAt == null) {
      problems.push(`door ${door.name} (${door.file}) no longer reads the ban (${door.check})`);
      continue;
    }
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
  return { problems, minters, found };
}

describe('sessions and tokens are minted behind ban-checked doors (console #316)', () => {
  const sources = realSources();
  const withFile = (file, text) => ({ ...sources, [file]: text });
  const edited = (file, transform) => ({ ...sources, [file]: transform(sources[file]) });
  const expectProblem = (result, pattern) =>
    expect(result.problems.some((problem) => pattern.test(problem))).toBe(true);

  it('derives the minting functions from the source', () => {
    const { minters } = check(sources);
    for (const name of [
      'generateToken',
      'signPayload',
      'createSession',
      'generateRefreshToken',
      'rotateRefreshToken',
      'upsertSession',
      'refreshLocalSession',
      'setOpenIDAuthTokens',
      'storeOpenIdSession',
      'storeOpenIDSession',
      'setOpenIDMarkerCookies',
      'generate2FATempToken',
      'generateShortLivedToken',
      'generateAgentTriggerToken',
    ]) {
      expect([...minters]).toContain(name);
    }
  });

  it('finds no unlisted use, no unlisted caller of a door-only helper, and every door reading the ban first', () => {
    expect(check(sources).problems).toEqual([]);
  });

  describe('fails on', () => {
    it('an aliased import of generateToken in a new file', () => {
      const result = check(
        withFile(
          'api/server/routes/aliasMint.js',
          "const { generateToken: mint } = require('~/models');\nmodule.exports = (u) => mint(u);",
        ),
      );
      expectProblem(result, /aliasMint\.js: uses generateToken and isn't listed for it/);
    });

    it('a member access of generateToken on the models module', () => {
      const result = check(
        withFile(
          'api/server/routes/memberMint.js',
          "const models = require('~/models');\nmodule.exports = (u) => models.generateToken.call(null, u);",
        ),
      );
      expectProblem(result, /memberMint\.js: uses generateToken and isn't listed for it/);
    });

    it('Session.create in a new file', () => {
      const result = check(
        withFile(
          'api/server/services/sessionWrite.js',
          "const { Session } = require('~/db/models');\nmodule.exports = (user) => Session.create({ user });",
        ),
      );
      expectProblem(result, /sessionWrite\.js: uses Session and isn't listed for it/);
    });

    it("const JWT = require('jsonwebtoken'); JWT.sign(...)", () => {
      const result = check(
        withFile(
          'api/server/routes/jwtUpper.js',
          "const JWT = require('jsonwebtoken');\nmodule.exports = (id) => JWT.sign({ id }, 'secret');",
        ),
      );
      expectProblem(result, /jwtUpper\.js: uses jsonwebtoken and isn't listed for it/);
    });

    it('a renamed destructured sign', () => {
      const result = check(
        withFile(
          'api/server/routes/renamedSign.js',
          "const { sign: s } = require('jsonwebtoken');\nmodule.exports = (id) => s({ id }, 'secret');",
        ),
      );
      expectProblem(result, /renamedSign\.js: uses jsonwebtoken and isn't listed for it/);
    });

    it('a renamed signPayload from @librechat/api', () => {
      const result = check(
        withFile(
          'api/server/routes/renamedPayload.js',
          "const { signPayload: sp } = require('@librechat/api');\nmodule.exports = (p) => sp({ payload: p });",
        ),
      );
      expectProblem(result, /renamedPayload\.js: uses signPayload and isn't listed for it/);
    });

    it('a new file importing jsonwebtoken', () => {
      const result = check(
        withFile(
          'packages/api/src/auth/newSigner.ts',
          "import jwt from 'jsonwebtoken';\nexport const x = jwt;",
        ),
      );
      expectProblem(result, /newSigner\.ts: uses jsonwebtoken and isn't listed for it/);
    });

    it('a member read on a require call', () => {
      const result = check(
        withFile(
          'api/server/routes/requireMember.js',
          "module.exports = (u) => require('~/models').generateToken(u);",
        ),
      );
      expectProblem(result, /requireMember\.js: uses generateToken and isn't listed for it/);
    });

    it('a dynamic import of a minting function', () => {
      const result = check(
        withFile(
          'packages/api/src/auth/lateMint.ts',
          "export async function late(u: never) {\n  const { generateToken } = await import('~/models');\n  return generateToken(u);\n}",
        ),
      );
      expectProblem(result, /lateMint\.ts: uses generateToken and isn't listed for it/);
    });

    it('a named re-export of a minting function', () => {
      const result = check(
        withFile(
          'packages/api/src/auth/reexport.ts',
          "export { generateToken as mint } from '~/models';",
        ),
      );
      expectProblem(result, /reexport\.ts: uses generateToken and isn't listed for it/);
    });

    it('a new function in a listed file that signs a token itself, imported by a new file', () => {
      const result = check({
        ...edited('api/server/services/AuthService.js', (text) =>
          text.replace(
            'const refreshLocalSession = async',
            "const signFor = (id) => jwt.sign({ id }, 'secret');\nconst refreshLocalSession = async",
          ),
        ),
        'api/server/routes/usesSigner.js':
          "const { signFor } = require('~/server/services/AuthService');\nmodule.exports = signFor;",
      });
      expect([...result.minters]).toContain('signFor');
      expectProblem(result, /usesSigner\.js: uses signFor and isn't listed for it/);
    });

    it('a new function that writes a session itself, imported by another file', () => {
      const result = check({
        ...withFile(
          'packages/api/src/auth/sessionWriter.ts',
          "import { Session } from '~/models';\nexport const writeSession = (user: string) => Session.create({ user });",
        ),
        'api/server/routes/usesWriter.js':
          "const { writeSession } = require('@librechat/api');\nmodule.exports = writeSession;",
      });
      expect([...result.minters]).toContain('writeSession');
      expectProblem(result, /usesWriter\.js: uses writeSession and isn't listed for it/);
      expectProblem(result, /sessionWriter\.ts: uses Session and isn't listed for it/);
    });

    it('a second caller of refreshLocalSession, in a file already listed for it', () => {
      const result = check(
        edited('api/server/controllers/AuthController.js', (text) =>
          text.replace(
            'const refreshController = async',
            'const shortcut = (args) => refreshLocalSession(args);\nconst refreshController = async',
          ),
        ),
      );
      expectProblem(
        result,
        /AuthController\.js: calls refreshLocalSession from shortcut, which only .* may call/,
      );
    });

    it('a new caller of setOpenIDAuthTokens', () => {
      const result = check(
        edited('packages/api/src/auth/openid/recovery.ts', (text) =>
          text.replace(
            '  async function sendOpenIDAuthResponse({',
            '  function publishDirect(t: never, r: never, s: never) {\n    return setOpenIDAuthTokens(t, r, s, { userId: "x" });\n  }\n\n  async function sendOpenIDAuthResponse({',
          ),
        ),
      );
      expectProblem(
        result,
        /recovery\.ts: calls setOpenIDAuthTokens from .*publishDirect, which only .* may call/,
      );
    });

    it('setAuthTokens without its ban read', () => {
      const result = check(
        edited('api/server/services/AuthService.js', (text) =>
          text.replace(
            'Promise.all([getUserById(userId), accountIsBanned(userId)])',
            'Promise.all([getUserById(userId), Promise.resolve(false)])',
          ),
        ),
      );
      expectProblem(result, /door setAuthTokens .* no longer reads the ban/);
    });

    it('the publication door minting before it reads the ban', () => {
      const result = check(
        edited('packages/api/src/auth/openid/recovery.ts', (text) =>
          text.replace(
            '    const userId = user._id.toString();\n    /** Console #316',
            "    const userId = user._id.toString();\n    storeOpenIDSession(userId, 'early');\n    /** Console #316",
          ),
        ),
      );
      expectProblem(result, /door sendOpenIDAuthResponse .* mints before it reads the ban/);
    });

    it('an OpenID service built without the ban read', () => {
      const result = check(
        edited('api/server/services/OpenIDRefreshRecovery.js', (text) =>
          text.replace('isAccountBanned: accountIsBanned', ''),
        ),
      );
      expectProblem(result, /OpenIDRefreshRecovery\.js no longer hands its door the ban read/);
    });

    it('a stale allowlist entry', () => {
      const result = check(sources, {
        ...ALLOWLIST,
        imports: [
          ...ALLOWLIST.imports,
          { file: 'api/server/routes/auth.js', names: ['jsonwebtoken'], reason: 'x' },
        ],
      });
      expectProblem(
        result,
        /routes\/auth\.js: allowlist lists jsonwebtoken, which the file no longer uses/,
      );
    });
  });

  describe('does not follow (its stated limits)', () => {
    it('dynamic model access through mongoose.models', () => {
      const result = check(
        withFile(
          'api/server/routes/dynamicModel.js',
          "const mongoose = require('mongoose');\nmodule.exports = (user) => mongoose.models['Sess' + 'ion'].create({ user });",
        ),
      );
      expect(result.problems.filter((problem) => problem.includes('dynamicModel.js'))).toEqual([]);
    });

    it('a new function that only calls a minting function, until it is added to the list', () => {
      const result = check({
        ...edited('api/server/services/AuthService.js', (text) =>
          text.replace(
            'const refreshLocalSession = async',
            'const makeSessionFor = async (userId) => createSession(userId);\nconst refreshLocalSession = async',
          ),
        ),
        'api/server/routes/usesWrapper.js':
          "const { makeSessionFor } = require('~/server/services/AuthService');\nmodule.exports = makeSessionFor;",
      });
      expect([...result.minters]).not.toContain('makeSessionFor');
      expect(result.problems.filter((problem) => problem.includes('usesWrapper.js'))).toEqual([]);
      const listed = check(
        {
          ...edited('api/server/services/AuthService.js', (text) =>
            text.replace(
              'const refreshLocalSession = async',
              'const makeSessionFor = async (userId) => createSession(userId);\nconst refreshLocalSession = async',
            ),
          ),
          'api/server/routes/usesWrapper.js':
            "const { makeSessionFor } = require('~/server/services/AuthService');\nmodule.exports = makeSessionFor;",
        },
        { ...ALLOWLIST, helpers: [...ALLOWLIST.helpers, 'makeSessionFor'] },
      );
      expectProblem(listed, /usesWrapper\.js: uses makeSessionFor and isn't listed for it/);
    });

    it('a minting function passed by value from a listed file', () => {
      const result = check(
        withFile(
          'api/server/routes/byValue.js',
          'module.exports = (deps, user) => deps.mint(user);',
        ),
      );
      expect(result.problems.filter((problem) => problem.includes('byValue.js'))).toEqual([]);
    });
  });
});
