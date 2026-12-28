/**
 * Every sessionStorage key the client uses is on one of the two lists in `utils/tabSessionStorage.ts` (console #268):
 * the per-user keys a page load as another account than the tab's last clears, and the keys that stay. Each key is
 * found through the code: a literal, a `const`, a parameter through the calls that pass it, a function that builds
 * it, or a named import. A key that can't be found that way fails too, so a new key has to be listed.
 *
 *   S2 every sessionStorage key under client/src, tests aside, is on one of the two lists
 *   S2 the check finds an unlisted key, a key it can't follow, a write through an alias and any other use
 */
import ts from 'typescript';
import { dirname, join, relative, sep } from 'path';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import {
  PER_USER_SESSION_STORAGE_KEYS,
  SESSION_STORAGE_KEYS_NOT_PER_USER,
} from '~/utils/tabSessionStorage';

const SRC = join(__dirname, '..', '..');
/** The lists and their clear, which read every key. */
const LIST_MODULE = 'utils/tabSessionStorage.ts';
/** Per-user keys are cleared by prefix, so a key that starts with one is that key's; a kept key is kept only as
 * itself, so a new key that merely starts with one has to be listed. */
const PER_USER = Object.keys(PER_USER_SESSION_STORAGE_KEYS);
const KEPT = Object.keys(SESSION_STORAGE_KEYS_NOT_PER_USER);
/** What the check does not follow, stated with its result. */
const SCOPE =
  'client/src, tests aside; client/index.html is not scanned; not followed: a reassigned let, a shadowed const, a key passed to a helper in another file, an alias of an alias';
const KEY_METHODS = new Set(['getItem', 'setItem', 'removeItem']);

type Sources = Map<string, ts.SourceFile>;
/** A key as the code builds it: its text, and whether more follows (a prefix). */
type Key = { text: string; prefix: boolean };

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === '__tests__' || name === '__mocks__' ? [] : sourceFiles(path);
    }
    const isSource = /\.(ts|tsx|js|jsx)$/.test(name) && !/\.d\.ts$/.test(name);
    const isTest = /\.(spec|test)\.(ts|tsx|js|jsx)$/.test(name);
    return isSource && !isTest ? [path] : [];
  });
}

/** Each file parsed as its own kind: a `.ts` file read as TSX would misread `<T>value`. */
const KINDS: Record<string, ts.ScriptKind> = {
  ts: ts.ScriptKind.TS,
  tsx: ts.ScriptKind.TSX,
  js: ts.ScriptKind.JS,
  jsx: ts.ScriptKind.JSX,
};
const parse = (file: string, text: string) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    KINDS[file.split('.').pop() ?? ''] ?? ts.ScriptKind.TSX,
  );

/** The module file an import of `spec` from `file` names, as a key of `sources`. */
function moduleFile(sources: Sources, file: string, spec: string): string | undefined {
  let base: string;
  if (spec.startsWith('~/')) base = spec.slice(2);
  else if (spec.startsWith('.')) base = join(dirname(file), spec).split(sep).join('/');
  else return undefined;
  const tries = ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'].map((end) => base + end);
  return tries.find((candidate) => sources.has(candidate));
}

/** Every node in `source` that `test` accepts. */
function nodesIn<T extends ts.Node>(source: ts.Node, test: (node: ts.Node) => node is T): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node) => {
    if (test(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The keys `name`, a top-level name of `file` or one it imports, stands for; undefined when it can't be followed. */
function keysOfName(
  sources: Sources,
  file: string,
  name: string,
  seen: Set<string>,
): Key[] | undefined {
  const mark = `${file}#${name}`;
  if (seen.has(mark)) return undefined;
  seen.add(mark);
  const source = sources.get(file);
  if (source == null) return undefined;
  const declaration = nodesIn(source, ts.isVariableDeclaration).find(
    (node) => ts.isIdentifier(node.name) && node.name.text === name && node.initializer != null,
  );
  if (declaration?.initializer != null) {
    return keysOf(sources, file, declaration.initializer, seen);
  }
  const imported = nodesIn(source, ts.isImportSpecifier).find((node) => node.name.text === name);
  if (imported != null) {
    const spec = (imported.parent.parent.parent as ts.ImportDeclaration).moduleSpecifier;
    const target = ts.isStringLiteral(spec) ? moduleFile(sources, file, spec.text) : undefined;
    if (target == null) return undefined;
    const exportedName = (imported.propertyName ?? imported.name).text;
    const direct = keysOfName(sources, target, exportedName, seen);
    if (direct != null) return direct;
    // A barrel: the name comes from one of its `export * from` modules.
    for (const reexport of nodesIn(sources.get(target)!, ts.isExportDeclaration)) {
      const from = reexport.moduleSpecifier;
      if (reexport.exportClause != null || from == null || !ts.isStringLiteral(from)) continue;
      const next = moduleFile(sources, target, from.text);
      const keys = next != null ? keysOfName(sources, next, exportedName, seen) : undefined;
      if (keys != null) return keys;
    }
  }
  return undefined;
}

/** The function that declares `parameter`, as the name its calls use. */
function functionName(parameter: ts.ParameterDeclaration): string | undefined {
  const fn = parameter.parent;
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text;
  if (
    (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
    ts.isVariableDeclaration(fn.parent)
  ) {
    return ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : undefined;
  }
  return undefined;
}

/** The keys `expression` in `file` can be; undefined when one of them can't be followed. */
function keysOf(
  sources: Sources,
  file: string,
  expression: ts.Expression,
  seen = new Set<string>(),
): Key[] | undefined {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return [{ text: expression.text, prefix: false }];
  }
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)) {
    return keysOf(sources, file, expression.expression, seen);
  }
  if (ts.isTemplateExpression(expression)) {
    if (expression.head.text !== '') return [{ text: expression.head.text, prefix: true }];
    const first = keysOf(sources, file, expression.templateSpans[0].expression, seen);
    return first?.map((key) => ({ text: key.text, prefix: true }));
  }
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
    // A function of this file that builds the key: what it returns.
    const source = sources.get(file)!;
    const name = expression.expression.text;
    const maker = nodesIn(source, ts.isVariableDeclaration).find(
      (node) =>
        ts.isIdentifier(node.name) &&
        node.name.text === name &&
        node.initializer != null &&
        ts.isArrowFunction(node.initializer) &&
        !ts.isBlock(node.initializer.body),
    );
    const body = maker?.initializer as ts.ArrowFunction | undefined;
    return body != null ? keysOf(sources, file, body.body as ts.Expression, seen) : undefined;
  }
  if (!ts.isIdentifier(expression)) return undefined;
  // A parameter: every key the calls in this file pass for it.
  const source = sources.get(file)!;
  const parameter = nodesIn(source, ts.isParameter).find(
    (node) =>
      ts.isIdentifier(node.name) &&
      node.name.text === expression.text &&
      node.pos <= expression.pos &&
      expression.end <= node.parent.end,
  );
  if (parameter != null) {
    const name = functionName(parameter);
    const index = (parameter.parent as ts.SignatureDeclaration).parameters.indexOf(parameter);
    const calls = nodesIn(source, ts.isCallExpression).filter(
      (call) => ts.isIdentifier(call.expression) && call.expression.text === name,
    );
    if (name == null || calls.length === 0) return undefined;
    const keys: Key[] = [];
    for (const call of calls) {
      const argument = call.arguments[index];
      const found = argument != null ? keysOf(sources, file, argument, seen) : undefined;
      if (found == null) return undefined;
      keys.push(...found);
    }
    return keys;
  }
  // A local `const`, or a name of the file or one it imports.
  const local = nodesIn(source, ts.isVariableDeclaration).find(
    (node) =>
      ts.isIdentifier(node.name) && node.name.text === expression.text && node.initializer != null,
  );
  if (local?.initializer != null) return keysOf(sources, file, local.initializer, seen);
  return keysOfName(sources, file, expression.text, seen);
}

/** Whether `node` is only tested for being there: `!storage`, `if (storage)`, `storage == null`. */
function isTest(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent))
    return parent.getChildAt(0) !== node;
  if (!ts.isBinaryExpression(parent)) return false;
  return [
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ].includes(parent.operatorToken.kind);
}

const isListed = (key: Key): boolean =>
  PER_USER.some((listed) => key.text.startsWith(listed)) ||
  KEPT.some((listed) => !key.prefix && key.text === listed);

/** Whether `node` is a reference to sessionStorage itself (not a property named so, nor a declaration). */
function isSessionStorage(node: ts.Node, aliases: Set<string>): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'sessionStorage';
  if (!ts.isIdentifier(node)) return false;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isBinaryExpression(parent) && parent.left === node) return false;
  if (ts.isImportSpecifier(parent) || ts.isParameter(parent)) return false;
  return node.text === 'sessionStorage' || aliases.has(node.text);
}

/** Each sessionStorage key in `sources` that isn't listed or can't be followed, and each other use, as `file:line`. */
function unlistedKeys(sources: Sources): string[] {
  const found: string[] = [];
  for (const [file, source] of sources) {
    if (file === LIST_MODULE) continue;
    const at = (node: ts.Node, what: string) => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(`${file}:${line + 1} ${what}`);
    };
    // A name given sessionStorage itself: its calls are sessionStorage's.
    const aliases = new Set<string>();
    const isStorage = (node: ts.Node) =>
      (ts.isPropertyAccessExpression(node) && node.name.text === 'sessionStorage') ||
      (ts.isIdentifier(node) && node.text === 'sessionStorage');
    for (const node of nodesIn(source, (_n): _n is ts.Node => true)) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        isStorage(node.initializer)
      ) {
        aliases.add(node.name.text);
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        isStorage(node.right)
      ) {
        aliases.add(node.left.text);
      }
    }
    for (const node of nodesIn(source, (n): n is ts.Node => isSessionStorage(n, aliases))) {
      const parent = node.parent;
      const isAliasing =
        (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
        (ts.isBinaryExpression(parent) && parent.right === node);
      if (isAliasing || ts.isTypeOfExpression(parent)) continue;
      const call = parent.parent;
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === node &&
        KEY_METHODS.has(parent.name.text) &&
        ts.isCallExpression(call) &&
        call.expression === parent &&
        call.arguments.length > 0
      ) {
        const keys = keysOf(sources, file, call.arguments[0]);
        if (keys == null)
          at(call, `a key that can't be followed: ${call.arguments[0].getText(source)}`);
        else
          keys.filter((key) => !isListed(key)).forEach((key) => at(call, `unlisted: ${key.text}`));
        continue;
      }
      if (isTest(node)) continue;
      at(node, `another use: ${parent.getText(source).slice(0, 60)}`);
    }
  }
  return found;
}

describe('every sessionStorage key is on the per-user list or the kept list (console #268)', () => {
  it('S2 every sessionStorage key under client/src, tests aside, is on one of the two lists', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(500);
    const sources: Sources = new Map(
      files.map((path) => {
        const file = relative(SRC, path).split(sep).join('/');
        return [file, parse(file, readFileSync(path, 'utf8'))];
      }),
    );
    expect(existsSync(join(SRC, LIST_MODULE))).toBe(true);
    expect({ scope: SCOPE, found: unlistedKeys(sources) }).toEqual({ scope: SCOPE, found: [] });
  });

  it("S2 the check finds an unlisted key, a key it can't follow, a write through an alias and any other use", () => {
    const check = (text: string, extra: Record<string, string> = {}) =>
      unlistedKeys(
        new Map(
          Object.entries({ 'components/Example.tsx': text, ...extra }).map(([file, body]) => [
            file,
            parse(file, body),
          ]),
        ),
      );
    const failing = [
      "sessionStorage.setItem('her-key', '1');",
      "window.sessionStorage.getItem('her-key');",
      "const KEY = 'her-key'; sessionStorage.removeItem(KEY);",
      "const read = (key: string) => sessionStorage.getItem(key); read('her-key');",
      'const read = (key: string) => sessionStorage.getItem(key);',
      'sessionStorage.setItem(makeKey(), "1");',
      "const PREFIX = 'her-prefix:'; sessionStorage.setItem(`${PREFIX}${id}`, '1');",
      "let s; s = window.sessionStorage; s.setItem('her-key', '1');",
      'const store = sessionStorage; doSomething(sessionStorage);',
      'Object.assign(sessionStorage, { a: 1 });',
      "sessionStorage.setItem('mindstone:setup-done-x', '1');",
      "sessionStorage.setItem('signed_in_account:x', '1');",
      "const PREFIX = 'lc-rum-queue'; sessionStorage.setItem(`${PREFIX}${id}`, '1');",
    ];
    for (const text of failing) {
      expect([text, check(text).length > 0]).toEqual([text, true]);
    }
    expect(
      check("import { HER_KEY } from './keys'; sessionStorage.getItem(HER_KEY);", {
        'components/keys.ts': "export const HER_KEY = 'her-key';",
      }).length,
    ).toBe(1);
    const passing = [
      "sessionStorage.setItem('post_login_redirect_to', '/c/new');",
      "const KEY = 'librechat-tab-session'; sessionStorage.getItem(KEY);",
      "const flag = (key: string) => sessionStorage.getItem(key); flag('mindstone:setup-done');",
      "const PREFIX = 'librechat.subagent-control:'; const k = (id: string) => `${PREFIX}${id}`; sessionStorage.removeItem(k('a'));",
      "if (typeof sessionStorage === 'undefined') {}",
      "// sessionStorage.setItem('her-key', '1') in a comment",
    ];
    for (const text of passing) {
      expect([text, check(text)]).toEqual([text, []]);
    }
    expect(
      check("import { KEY } from './keys'; sessionStorage.getItem(KEY);", {
        'components/keys.ts': "export const KEY = 'signed_in_account';",
      }),
    ).toEqual([]);
  });
});
