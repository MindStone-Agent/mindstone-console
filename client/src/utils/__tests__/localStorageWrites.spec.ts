/**
 * Every localStorage write in the client goes through `saveLocalStorageItem` (console #268), which saves a per-user
 * key only while this tab owns the browser's per-user data. Most keys are built at run time (a conversation id, a
 * hook's key argument), so the code is held to one rule that needs no key: outside `utils/localStorage.ts`, the
 * client only reads localStorage directly, and jotai's storage atoms are made only in `store/jotai-utils.ts`, whose
 * storages write through the helper.
 *
 *   S1 no file under client/src, tests aside, writes localStorage or hands it to a library except through the helper
 *   S1 the check finds each way of writing localStorage directly, and passes the reads
 *   S3 the owner of the saved data is written only by `recordStorageOwner`, after it reads the owner and clears when
 *      the owner is another account or none; the helper refuses the owner key; only `readStorageOwner` reads it
 *   S3 the check finds a second writer of the owner, a write before the clear, and the owner named elsewhere, or
 *      read outside `readStorageOwner`
 */
import ts from 'typescript';
import { join, relative, sep } from 'path';
import { readFileSync, readdirSync, statSync } from 'fs';
import { LocalStorageKeys } from 'librechat-data-provider';
import {
  recordStorageOwner,
  saveLocalStorageItem,
  setStorageTabAccount,
} from '~/utils/localStorage';

const SRC = join(__dirname, '..', '..');
/** The helper itself, the one place that writes localStorage directly. */
const HELPER = 'utils/localStorage.ts';
/** Where jotai's storage atoms are made, on storages that write through the helper. */
const JOTAI_UTILS = 'store/jotai-utils.ts';
/** What a direct use of localStorage may do: read it, remove from it, or test for it. */
const READ_MEMBERS = new Set(['getItem', 'removeItem', 'key', 'length', 'clear']);
/** Jotai's storage makers: the default storage writes localStorage itself. */
const STORAGE_MAKERS = new Set(['atomWithStorage', 'createJSONStorage']);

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

/** Whether `node`, a reference to localStorage, is used only to read it. */
function isRead(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword) {
    return parent.right === node;
  }
  if (ts.isCallExpression(parent) && parent.arguments.includes(node as ts.Expression)) {
    // `Object.keys(localStorage)`, `Object.entries(localStorage)`: it is only listed.
    const callee = parent.expression;
    return (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === 'Object' &&
      ['keys', 'entries', 'values'].includes(callee.name.text)
    );
  }
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    if (!READ_MEMBERS.has(parent.name.text)) return false;
    const use = parent.parent;
    // `localStorage.getItem = ...` replaces a member: that is a write.
    return !(
      ts.isBinaryExpression(use) &&
      use.left === parent &&
      use.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      use.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  }
  return false;
}

/** Each direct localStorage write, or jotai storage made outside `store/jotai-utils.ts`, in `text`, as `file:line`. */
function directWrites(file: string, text: string): string[] {
  /** Each file parsed as its own kind: a `.ts` file read as TSX would misread `<T>value`. */
  const kind =
    { ts: ts.ScriptKind.TS, js: ts.ScriptKind.JS, jsx: ts.ScriptKind.JSX }[
      file.split('.').pop() ?? ''
    ] ?? ts.ScriptKind.TSX;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const at = (node: ts.Node, what: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${file}:${line + 1} ${what}`);
  };
  const visit = (node: ts.Node) => {
    const isReference =
      (ts.isIdentifier(node) &&
        node.text === 'localStorage' &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
        !ts.isImportSpecifier(node.parent) &&
        !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) ||
      (ts.isPropertyAccessExpression(node) && node.name.text === 'localStorage') ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === 'localStorage');
    if (isReference && !isRead(node)) {
      at(node, node.parent.getText(source).slice(0, 80));
    }
    // `Storage.prototype` (or `window.Storage.prototype`): a write path for every storage at once.
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'prototype') {
      const owner = node.expression;
      const isStorage =
        (ts.isIdentifier(owner) && owner.text === 'Storage') ||
        (ts.isPropertyAccessExpression(owner) && owner.name.text === 'Storage');
      if (isStorage) at(node, 'Storage.prototype');
    }
    if (ts.isIdentifier(node) && STORAGE_MAKERS.has(node.text) && file !== JOTAI_UTILS) {
      at(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const OWNER = LocalStorageKeys.STORAGE_OWNER;
/** The owner's only writer. */
const OWNER_WRITER = 'recordStorageOwner';
/** The owner's only reader. */
const OWNER_READER = 'readStorageOwner';

/** The name of the function declaration `node` sits in, if any. */
const enclosingFunctionName = (node: ts.Node): string | undefined => {
  let fn: ts.Node | undefined = node.parent;
  while (fn != null && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
  return (fn as ts.FunctionDeclaration | undefined)?.name?.text;
};

/** Whether `node` names the owner key: `LocalStorageKeys.STORAGE_OWNER` or its text. */
const namesOwner = (node: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(node) && node.name.text === 'STORAGE_OWNER') ||
  (ts.isStringLiteralLike(node) && node.text === OWNER);

/**
 * Each way `text` writes the owner key other than `recordStorageOwner`'s one write after its read and its clear, as
 * `file:line`. Outside the helper, any naming of the owner key counts.
 */
function ownerWrites(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const at = (node: ts.Node, what: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${file}:${line + 1} ${what}`);
  };
  const visit = (node: ts.Node) => {
    if (file !== HELPER && namesOwner(node)) at(node, 'names the owner key');
    if (file === HELPER && namesOwner(node)) {
      // In the helper the owner key is only read, compared, or written by the checked `setItem` below.
      const use = node.parent;
      const isCallArgument = (method: string) =>
        ts.isCallExpression(use) &&
        use.arguments[0] === node &&
        ts.isPropertyAccessExpression(use.expression) &&
        use.expression.name.text === method;
      const isCompared =
        ts.isBinaryExpression(use) &&
        [
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken,
        ].includes(use.operatorToken.kind);
      if (!isCallArgument('getItem') && !isCallArgument('setItem') && !isCompared) {
        at(node, 'names the owner key other than to read, compare or write it');
      }
      if (isCallArgument('getItem') && enclosingFunctionName(node) !== OWNER_READER) {
        at(node, 'reads the owner outside readStorageOwner');
      }
    }
    if (
      file === HELPER &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'setItem' &&
      node.arguments.length > 0 &&
      namesOwner(node.arguments[0])
    ) {
      let fn: ts.Node | undefined = node.parent;
      while (fn != null && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
      const writer = fn as ts.FunctionDeclaration | undefined;
      if (writer?.name?.text !== OWNER_WRITER || writer.body == null) {
        at(node, 'writes the owner outside recordStorageOwner');
      } else {
        // Before the write: an `if` that reads the owner and clears.
        const ifs: ts.IfStatement[] = [];
        const collect = (child: ts.Node) => {
          if (ts.isIfStatement(child)) ifs.push(child);
          ts.forEachChild(child, collect);
        };
        collect(writer.body);
        const checked = ifs.some(
          (statement) =>
            statement.end <= node.pos &&
            /\breadStorageOwner\(\)/.test(statement.expression.getText(source)) &&
            /\bclearLocalStorage\(\)/.test(statement.thenStatement.getText(source)),
        );
        if (!checked) at(node, 'writes the owner without reading it and clearing first');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('the client writes localStorage only through the guarded helper (console #268)', () => {
  it('S1 no file under client/src, tests aside, writes localStorage or hands it to a library except through the helper', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(500);
    const writes = files.flatMap((path) => {
      const file = relative(SRC, path).split(sep).join('/');
      return file === HELPER ? [] : directWrites(file, readFileSync(path, 'utf8'));
    });
    // The check's scope is client/src; the theme package (packages/client) is not checked.
    const scope =
      "client/src, tests aside; not caught: localStorage reached through a computed name, such as self['local' + 'Storage']";
    expect({ scope, writes }).toEqual({ scope, writes: [] });
  });

  it('S1 the check finds each way of writing localStorage directly, and passes the reads', () => {
    const writes = [
      "localStorage.setItem('lastSelectedModel', '{}');",
      "window.localStorage.setItem('textDraft_new', 'x');",
      "localStorage['textDraft_new'] = 'x';",
      'localStorage.textDraft_new = 1;',
      'const store = localStorage;',
      'useDefaultLayout({ id: "layout", storage: localStorage });',
      'createJSONStorage(() => localStorage);',
      "atomWithStorage('PIN_MCP_', true);",
      'localStorage.getItem = () => null;',
      'Object.assign(localStorage, { a: 1 });',
      "window['localStorage'].setItem('textDraft_new', 'x');",
      "const store = globalThis['localStorage'];",
      "globalThis.localStorage.setItem('textDraft_new', 'x');",
      "self.localStorage.setItem('textDraft_new', 'x');",
      'Storage.prototype.setItem = () => undefined;',
      "Storage.prototype.setItem.call(window.localStorage, 'textDraft_new', 'x');",
      'window.Storage.prototype.setItem = () => undefined;',
    ];
    for (const line of writes) {
      expect([line, directWrites('components/Example.tsx', line).length > 0]).toEqual([line, true]);
    }
    const reads = [
      "localStorage.getItem('lastSelectedModel');",
      "window.localStorage.removeItem('textDraft_new');",
      'Object.keys(localStorage).forEach((key) => key);',
      'for (let i = 0; i < localStorage.length; i++) localStorage.key(i);',
      "if (typeof localStorage === 'undefined') {}",
      "if ('x' in localStorage) {}",
      '// localStorage.setItem in a comment',
      "const text = 'localStorage.setItem in a string';",
      "import { saveLocalStorageItem } from '~/utils/localStorage';",
      "window['localStorage'].getItem('textDraft_new');",
    ];
    for (const line of reads) {
      expect([line, directWrites('components/Example.tsx', line)]).toEqual([line, []]);
    }
  });

  it('S3 the owner of the saved data is written only by recordStorageOwner, after it reads the owner and clears', () => {
    const found = sourceFiles(SRC).flatMap((path) => {
      const file = relative(SRC, path).split(sep).join('/');
      return ownerWrites(file, readFileSync(path, 'utf8'));
    });
    expect({ scope: 'client/src, tests aside', found }).toEqual({
      scope: 'client/src, tests aside',
      found: [],
    });
    // The helper refuses the owner key, even in a tab that owns the saved data.
    setStorageTabAccount({ id: 'user-one' });
    recordStorageOwner({ id: 'user-one' });
    expect(saveLocalStorageItem(OWNER, 'user-two')).toBe(false);
    expect(localStorage.getItem(OWNER)).toBe('user-one');
    setStorageTabAccount(undefined);
    localStorage.clear();
  });

  it('S3 the check finds a second writer of the owner, a write before the clear, and the owner named elsewhere', () => {
    const writer = (body: string) => `export function ${OWNER_WRITER}(user) {\n${body}\n}`;
    const read = 'localStorage.getItem(LocalStorageKeys.STORAGE_OWNER)';
    const reader = `function ${OWNER_READER}() {\n  return ${read};\n}`;
    const checked = `if (${OWNER_READER}() !== id) {\n  clearLocalStorage();\n}`;
    const write = 'localStorage.setItem(LocalStorageKeys.STORAGE_OWNER, id);';
    expect(ownerWrites(HELPER, `${reader}\n${writer(`${checked}\n${write}`)}`)).toEqual([]);
    const failing: [string, string][] = [
      [HELPER, writer(write)],
      [HELPER, writer(`${write}\n${checked}`)],
      [HELPER, `${writer(`${checked}\n${write}`)}\nexport function other() {\n${write}\n}`],
      [HELPER, writer(`if (${OWNER_READER}() !== id) {}\n${write}`)],
      [HELPER, writer(`if (${read} !== id) {\n  clearLocalStorage();\n}\n${write}`)],
      [HELPER, `${reader}\nexport function other() {\n  return ${read} === 'x';\n}`],
      ['hooks/Example.ts', 'saveLocalStorageItem(LocalStorageKeys.STORAGE_OWNER, id);'],
      ['hooks/Example.ts', `localStorage.removeItem('${OWNER}');`],
      [
        HELPER,
        `${writer(`${checked}\n${write}`)}\nlocalStorage[LocalStorageKeys.STORAGE_OWNER] = 'x';`,
      ],
      [HELPER, `${writer(`${checked}\n${write}`)}\nconst key = LocalStorageKeys.STORAGE_OWNER;`],
    ];
    for (const [file, text] of failing) {
      expect([text, ownerWrites(file, text).length > 0]).toEqual([text, true]);
    }
  });
});
