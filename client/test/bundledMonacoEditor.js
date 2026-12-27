/**
 * Stands in for `BundledMonacoEditor` in jest: the editor component, rendering nothing. Like the
 * real module, it never asks `@monaco-editor/react`'s loader for a copy from anywhere else.
 */
module.exports = { __esModule: true, default: () => null };
