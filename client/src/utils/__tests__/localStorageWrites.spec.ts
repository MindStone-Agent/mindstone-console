/**
 * Every localStorage write in the client goes through `saveLocalStorageItem` (console #268), which saves a per-user
 * key only while this tab owns the browser's per-user data. Most keys are built at run time (a conversation id, a
 * hook's key argument), so the code is held to one rule that needs no key: outside `utils/localStorage.ts`, the
 * client only reads localStorage directly, and jotai's storage atoms are made only in `store/jotai-utils.ts`, whose
 * storages write through the helper.
 *
 *   S1 no file under client/src, tests aside, writes localStorage or hands it to a library except through the helper
 *   S1 the check finds each way of writing localStorage directly, and passes the reads
 */
import ts from 'typescript';
import { join, relative, sep } from 'path';
import { readFileSync, readdirSync, statSync } from 'fs';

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
      (ts.isPropertyAccessExpression(node) && node.name.text === 'localStorage');
    if (isReference && !isRead(node)) {
      at(node, node.parent.getText(source).slice(0, 80));
    }
    if (ts.isIdentifier(node) && STORAGE_MAKERS.has(node.text) && file !== JOTAI_UTILS) {
      at(node, node.text);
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
    expect({ scope: 'client/src, tests aside', writes }).toEqual({
      scope: 'client/src, tests aside',
      writes: [],
    });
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
    ];
    for (const line of reads) {
      expect([line, directWrites('components/Example.tsx', line)]).toEqual([line, []]);
    }
  });
});
