/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check (console #317): in the four files named below, the two setup-only functions are
 * called only by the setup step each belongs to. `matchesStagedTOTP` checks a staged secret's code
 * without recording it, and is called only by setup's verify (`verify2FA`); `promoteStagedTOTP`
 * makes a staged secret live, and is called only by setup's confirm (`confirm2FA`), once each.
 *
 * It reads the service and the three controllers that check a code, named below. In the service
 * each function may only be declared and exported. In a controller it may only be imported by name
 * and called by its one named caller.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '../../../..');
const SERVICE = 'api/server/services/twoFactorService.js';
const CONTROLLER = 'api/server/controllers/TwoFactorController.js';
const SIGN_IN = 'api/server/controllers/auth/TwoFactorAuthController.js';
const USERS = 'api/server/controllers/UserController.js';
const FILES = [SERVICE, CONTROLLER, SIGN_IN, USERS];

/** Each setup-only function and its one caller. */
const SETUP_ONLY = {
  matchesStagedTOTP: { file: CONTROLLER, caller: 'verify2FA' },
  promoteStagedTOTP: { file: CONTROLLER, caller: 'confirm2FA' },
};

const isFunction = (node) =>
  node != null &&
  (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node));

/** The outermost named function a node is in, or null. */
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
    }
  }
  return name;
}

const walk = (node, visit) => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};

function checkSetupOnly(sources) {
  const problems = [];
  const calls = Object.fromEntries(Object.keys(SETUP_ONLY).map((name) => [name, 0]));
  for (const file of FILES) {
    const text = sources[file];
    if (text == null) {
      problems.push(`missing file: ${file}`);
      continue;
    }
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    walk(sourceFile, (node) => {
      if (!ts.isIdentifier(node) || !Object.hasOwn(SETUP_ONLY, node.text)) {
        return;
      }
      const name = node.text;
      const parent = node.parent;
      const at = `${file}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (file === SERVICE) {
        const declared = ts.isVariableDeclaration(parent) && parent.name === node;
        const exported =
          ts.isShorthandPropertyAssignment(parent) &&
          /^module\.exports\s*=/.test(parent.parent.parent?.getText() ?? '');
        if (!declared && !exported) {
          problems.push(`${name} used in the service at ${at}`);
        }
        return;
      }
      const { file: allowedFile, caller } = SETUP_ONLY[name];
      const imported = ts.isBindingElement(parent) && !parent.propertyName && parent.name === node;
      if (imported && file === allowedFile) {
        return;
      }
      const called = ts.isCallExpression(parent) && parent.expression === node;
      if (called && file === allowedFile && functionName(node) === caller) {
        calls[name] += 1;
        return;
      }
      problems.push(`${name} used outside ${caller} at ${at}`);
    });
  }
  for (const [name, count] of Object.entries(calls)) {
    if (count !== 1) {
      problems.push(`${name} is called ${count} time(s) by ${SETUP_ONLY[name].caller}, not once`);
    }
  }
  return problems;
}

const realSources = () =>
  Object.fromEntries(FILES.map((file) => [file, fs.readFileSync(path.join(ROOT, file), 'utf8')]));

describe('the setup-only two-factor functions are called only by their setup step (static)', () => {
  const base = realSources();
  const expectProblem = (sources, pattern) =>
    expect(checkSetupOnly(sources)).toEqual(
      expect.arrayContaining([expect.stringMatching(pattern)]),
    );
  const edited = (file, edit) => {
    const broken = edit(base[file]);
    expect(broken).not.toBe(base[file]);
    return { ...base, [file]: broken };
  };

  it('holds on the tree', () => {
    expect(checkSetupOnly(base)).toEqual([]);
  });

  it('fails on a new caller of matchesStagedTOTP: sign-in matching a code without recording it', () => {
    expectProblem(
      edited(SIGN_IN, (t) =>
        t
          .replace('  acceptTOTP,\n  getTOTPSecret,', '  matchesStagedTOTP,\n  getTOTPSecret,')
          .replace(
            'isVerified = await acceptTOTP({ user, secret, token });',
            'isVerified = await matchesStagedTOTP(secret, token);',
          ),
      ),
      /^matchesStagedTOTP used outside verify2FA at api\/server\/controllers\/auth\/TwoFactorAuthController\.js/,
    );
  });

  it('fails on a new caller of promoteStagedTOTP: disable making a staged secret live', () => {
    expectProblem(
      edited(CONTROLLER, (t) =>
        t.replace(
          "    if (user.twoFactorEnabled) {\n      const result = await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token",
          "    await promoteStagedTOTP({ user, secret: null, token, update: {} });\n    if (user.twoFactorEnabled) {\n      const result = await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token",
        ),
      ),
      /^promoteStagedTOTP used outside confirm2FA at api\/server\/controllers\/TwoFactorController\.js/,
    );
  });
});
