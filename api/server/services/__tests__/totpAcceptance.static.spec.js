/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check (console #317): an authenticator code is accepted only through the service's one
 * helper, which records the code's time step in the same write. It fails on a new direct check:
 *
 * 1. Outside `api/server/services/twoFactorService.js`, no shipped file in `api/` or
 *    `packages/api/src` names the raw pieces: `generateTOTP`, `matchTOTPStep`, `consumeTOTPStep`,
 *    or the retired `verifyTOTP` (as an identifier, a destructured name, a bracket key or a
 *    `require(...).x`).
 * 2. Inside the service, each raw piece is called only where the table below says, that many times,
 *    and is otherwise only declared, imported from the models or exported for tests. `verifyTOTP`
 *    is not declared again.
 * 3. No shipped file imports a one-time-password package.
 * 4. Every function in a shipped file that reads a stored secret (`+totpSecret` or
 *    `+pendingTotpSecret`) calls one of the service's accepting functions, or is listed below with
 *    its reason.
 *
 * Limit: a dependency handed on as a function (for example the service's `acceptTOTP` passed into
 * another module) and reused there for a second check is seen only as a call of that function.
 *
 * The checker is run against edited sources first, to show it fails on the forms below.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Files that are not shipped code: tests, mocks, builds, dependencies. */
const NOT_CODE =
  /(^|\/)(node_modules|dist|coverage|__tests__|__mocks__|__test-utils__|test|tests|specs?|e2e)(\/|$)|\.(spec|test)\.[jt]sx?$|\.d\.ts$/;
const SCANNED_ROOTS = ['api', 'packages/api/src'];
const SERVICE = 'api/server/services/twoFactorService.js';

/** The raw pieces, and where in the service each may be called (function: count, with the reason). */
const RAW = ['generateTOTP', 'matchTOTPStep', 'consumeTOTPStep', 'verifyTOTP'];
const CALLS = {
  generateTOTP: { matchTOTPStep: 1 },
  consumeTOTPStep: { acceptTOTP: 1 },
  matchTOTPStep: {
    acceptTOTP: 1,
    /** Setup's verify of a staged secret: it checks only; confirm records the step. */
    matchesStagedTOTP: 1,
    /** Confirm: records the step in the guarded write that makes the staged secret live. */
    promoteStagedTOTP: 1,
  },
  verifyTOTP: {},
};
/** Exported for tests, which mint codes and check steps. */
const EXPORTED_FOR_TESTS = ['generateTOTP', 'matchTOTPStep'];
const FROM_MODELS = ['consumeTOTPStep'];

/** The service's accepting functions: a code goes through one of them. */
const ACCEPTORS = ['acceptTOTP', 'verifyOTPOrBackupCode', 'matchesStagedTOTP', 'promoteStagedTOTP'];
/** Functions that read a stored secret without checking a code, each with its reason. */
const SECRET_READERS = {};

const OTP_PACKAGES = /^(otplib|@otplib\/.+|speakeasy|notp|otpauth|totp-generator|node-2fa|hotp)$/;

/** Blanks comments, keeping line breaks and string contents, so a comment never hides a name. */
function stripComments(text) {
  let out = '';
  for (let i = 0, quote = null; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += text[++i] ?? '';
        continue;
      }
      if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i++;
      }
      out += '\n';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      i++;
      out += '  ';
      continue;
    }
    out += c;
  }
  return out;
}

const parse = (file, text) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    /\.tsx?$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );

const isFunction = (node) =>
  node != null &&
  (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node));

/** The outermost named function a node is in (a declaration, a const, a property or a method), or null. */
function functionName(node) {
  let name = null;
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) {
      name = n.name.text;
    } else if (
      ts.isVariableDeclaration(n) &&
      isFunction(n.initializer) &&
      ts.isIdentifier(n.name)
    ) {
      name = n.name.text;
    } else if (ts.isPropertyAssignment(n) && isFunction(n.initializer)) {
      name = n.name.getText();
    } else if (ts.isMethodDeclaration(n)) {
      name = n.name.getText();
    }
  }
  return name;
}

const walk = (node, visit) => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};

const where = (sourceFile, node) =>
  `${sourceFile.fileName}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

/** Rule 2: the raw pieces inside the service. */
function checkService(text, problems) {
  const sourceFile = parse(SERVICE, text);
  const counts = Object.fromEntries(RAW.map((name) => [name, {}]));
  walk(sourceFile, (node) => {
    if (!ts.isIdentifier(node) || !RAW.includes(node.text)) {
      return;
    }
    const name = node.text;
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === node) {
      if (name === 'verifyTOTP') {
        problems.push(`verifyTOTP is declared again at ${where(sourceFile, node)}`);
      }
      return;
    }
    if (ts.isBindingElement(parent) && FROM_MODELS.includes(name)) {
      return;
    }
    if (
      ts.isShorthandPropertyAssignment(parent) &&
      EXPORTED_FOR_TESTS.includes(name) &&
      /module\.exports\s*=/.test(parent.parent.parent?.getText() ?? '')
    ) {
      return;
    }
    if (ts.isCallExpression(parent) && parent.expression === node) {
      const caller = functionName(node) ?? '(top level)';
      counts[name][caller] = (counts[name][caller] ?? 0) + 1;
      return;
    }
    problems.push(`${name} used other than by a call at ${where(sourceFile, node)}`);
  });
  for (const name of RAW) {
    const allowed = CALLS[name];
    for (const [caller, count] of Object.entries(counts[name])) {
      if (allowed[caller] !== count) {
        problems.push(
          `${name} called ${count} time(s) in ${caller} (allowed ${allowed[caller] ?? 0})`,
        );
      }
    }
    for (const [caller, count] of Object.entries(allowed)) {
      if (counts[name][caller] !== count) {
        problems.push(
          `stale entry: ${name} is called ${counts[name][caller] ?? 0} time(s) in ${caller}, listed ${count}`,
        );
      }
    }
  }
}

/** Rule 4: each function that reads a stored secret, and the calls it makes. */
function checkSecretReaders(file, text, problems) {
  const sourceFile = parse(file, text);
  const readers = new Map();
  const callsIn = new Map();
  walk(sourceFile, (node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      /\+(totpSecret|pendingTotpSecret)\b/.test(node.text)
    ) {
      const name = functionName(node) ?? '(top level)';
      if (!readers.has(name)) {
        readers.set(name, node);
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let called = null;
      if (ts.isIdentifier(callee)) {
        called = callee.text;
      } else if (ts.isPropertyAccessExpression(callee)) {
        called = callee.name.text;
      }
      if (called) {
        const name = functionName(node) ?? '(top level)';
        if (!callsIn.has(name)) {
          callsIn.set(name, new Set());
        }
        callsIn.get(name).add(called);
      }
    }
  });
  for (const [name, node] of readers) {
    const calls = callsIn.get(name) ?? new Set();
    if (ACCEPTORS.some((acceptor) => calls.has(acceptor))) {
      continue;
    }
    if (SECRET_READERS[`${file}#${name}`]) {
      continue;
    }
    problems.push(
      `reads a stored secret without an accepting call: ${name} at ${where(sourceFile, node)}`,
    );
  }
}

function checkTOTPAcceptance(sources) {
  const problems = [];
  const raw = new RegExp(`\\b(${RAW.join('|')})\\b`);
  for (const [file, text] of Object.entries(sources)) {
    const code = stripComments(text);
    if (file !== SERVICE) {
      code.split('\n').forEach((line, index) => {
        const match = line.match(raw);
        if (match) {
          problems.push(`names ${match[1]} outside the service: ${file}:${index + 1}`);
        }
      });
    }
    for (const match of code.matchAll(
      /(?:require\s*\(\s*|import\s*\(\s*|from\s+)(['"])([^'"]+)\1/g,
    )) {
      if (OTP_PACKAGES.test(match[2])) {
        problems.push(`imports a one-time-password package (${match[2]}): ${file}`);
      }
    }
    if (/\+(totpSecret|pendingTotpSecret)\b/.test(code)) {
      checkSecretReaders(file, text, problems);
    }
  }
  if (sources[SERVICE] == null) {
    problems.push(`the service is missing: ${SERVICE}`);
  } else {
    checkService(sources[SERVICE], problems);
  }
  return problems;
}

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

const realSources = () =>
  Object.fromEntries(SCANNED_ROOTS.flatMap((dir) => codeFiles(dir)).map((f) => [f, read(f)]));

describe('an authenticator code is accepted only through the service (static)', () => {
  const base = realSources();
  const CONTROLLER = 'api/server/controllers/TwoFactorController.js';
  const SIGN_IN = 'api/server/controllers/auth/TwoFactorAuthController.js';
  const USERS = 'api/server/controllers/UserController.js';

  it('holds across api/ and packages/api/src', () => {
    expect(checkTOTPAcceptance(base)).toEqual([]);
  });

  it('scans the whole tree, including the service and every route that checks a code', () => {
    const files = Object.keys(base);
    expect(files.length).toBeGreaterThan(500);
    expect(files).toEqual(expect.arrayContaining([SERVICE, CONTROLLER, SIGN_IN, USERS]));
  });

  describe('the checker fails', () => {
    const expectProblem = (sources, pattern) =>
      expect(checkTOTPAcceptance(sources)).toEqual(
        expect.arrayContaining([expect.stringMatching(pattern)]),
      );
    const edited = (file, edit) => {
      const broken = edit(base[file]);
      expect(broken).not.toBe(base[file]);
      return { ...base, [file]: broken };
    };

    it('on a new direct verify call in a controller', () => {
      expectProblem(
        edited(CONTROLLER, (t) =>
          t
            .replace('  acceptTOTP,\n} = require', '  acceptTOTP,\n  verifyTOTP,\n} = require')
            .replace(
              ': await acceptTOTP({ user, secret, token });\n    } else if (backupCode) {',
              ': await verifyTOTP(secret, token);\n    } else if (backupCode) {',
            ),
        ),
        /^names verifyTOTP outside the service: api\/server\/controllers\/TwoFactorController\.js/,
      );
    });

    it.each([
      [
        'a destructured name',
        "const { generateTOTP } = require('~/server/services/twoFactorService');",
      ],
      [
        'a require member',
        "const g = require('~/server/services/twoFactorService').matchTOTPStep;",
      ],
      ['a bracket key', "const g = require('~/server/services/twoFactorService')['generateTOTP'];"],
      ['a model method', "const { consumeTOTPStep } = require('~/models');"],
    ])('on a new file that reaches a raw piece through %s', (_form, line) => {
      expectProblem(
        {
          ...base,
          'api/server/services/OtherCheck.js': `${line}\nmodule.exports = async (s, t) => (await g(s)) === t;\n`,
        },
        /^names (generateTOTP|matchTOTPStep|consumeTOTPStep) outside the service: api\/server\/services\/OtherCheck\.js:1/,
      );
    });

    it('on a second step write outside the helper', () => {
      expectProblem(
        edited(SERVICE, (t) =>
          t.replace(
            '    const ok = await acceptTOTP({ user, secret, token });',
            '    const step = await matchTOTPStep(secret, token);\n    const ok = step !== null && (await consumeTOTPStep(String(user._id), user.totpSecret, step));',
          ),
        ),
        /^consumeTOTPStep called 1 time\(s\) in verifyOTPOrBackupCode \(allowed 0\)/,
      );
    });

    it('on a new check that matches a code without recording it', () => {
      const sources = edited(SERVICE, (t) =>
        t.replace(
          'const acceptTOTP = async',
          'const checkOnly = async (secret, token) => (await matchTOTPStep(secret, token)) !== null;\n\nconst acceptTOTP = async',
        ),
      );
      expectProblem(sources, /^matchTOTPStep called 1 time\(s\) in checkOnly \(allowed 0\)/);
    });

    it('on verifyTOTP declared in the service again', () => {
      expectProblem(
        edited(SERVICE, (t) =>
          t.replace(
            '/** The length of one authenticator time step. */',
            'const verifyTOTP = async (secret, token) => (await generateTOTP(secret)) === token;\n/** The length of one authenticator time step. */',
          ),
        ),
        /^verifyTOTP is declared again/,
      );
    });

    it('on a raw piece handed on as a value, or exported under another name', () => {
      expectProblem(
        edited(SERVICE, (t) =>
          t.replace('module.exports = {', 'module.exports = {\n  check: matchTOTPStep,'),
        ),
        /^matchTOTPStep used other than by a call/,
      );
    });

    it('on a code minted outside the step matcher', () => {
      expectProblem(
        edited(SERVICE, (t) =>
          t.replace(
            '  const step = await matchTOTPStep(secret, token);\n  if (step === null || !user?.totpSecret) {',
            '  if (token === (await generateTOTP(secret))) {\n    return true;\n  }\n  const step = await matchTOTPStep(secret, token);\n  if (step === null || !user?.totpSecret) {',
          ),
        ),
        /^generateTOTP called 1 time\(s\) in acceptTOTP \(allowed 0\)/,
      );
    });

    it.each([
      ["require('otplib')", "const { authenticator } = require('otplib');"],
      ["import from '@otplib/core'", "import { totp } from '@otplib/core';"],
      ["a dynamic import of 'speakeasy'", "const s = import('speakeasy');"],
    ])('on an import of a one-time-password package: %s', (_form, line) => {
      expectProblem(
        edited(USERS, (t) => `${line}\n${t}`),
        /^imports a one-time-password package .*: api\/server\/controllers\/UserController\.js/,
      );
    });

    it('on a new handler that reads the stored secret and compares codes itself', () => {
      expectProblem(
        edited(USERS, (t) =>
          t.replace(
            'const deleteUserController = async',
            "const quickCheckController = async (req, res) => {\n  const u = await db.getUserById(req.user.id, '+totpSecret');\n  const ok = await hmacCode(u.totpSecret) === req.body.token;\n  return res.status(ok ? 200 : 401).json({});\n};\n\nconst deleteUserController = async",
          ),
        ),
        /^reads a stored secret without an accepting call: quickCheckController at api\/server\/controllers\/UserController\.js/,
      );
    });

    it('on a route that reads the stored secret and drops its accepting call', () => {
      expectProblem(
        edited(SIGN_IN, (t) =>
          t.replace(
            'isVerified = await acceptTOTP({ user, secret, token });',
            'isVerified = token === (await mintCode(secret));',
          ),
        ),
        /^reads a stored secret without an accepting call: verify2FAWithTempToken/,
      );
    });
  });
});
