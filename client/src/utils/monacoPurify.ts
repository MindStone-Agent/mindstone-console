import DOMPurify from 'dompurify';

/**
 * The sanitizer the code editor uses, in place of the copy monaco-editor ships inside its own
 * files (see `monacoAppDompurify` in `client/vite.config.ts`). It is the app's pinned `dompurify`,
 * as an instance of its own: the editor adds hooks and then calls `removeAllHooks()`, which must
 * never reach a hook the app sets on another instance.
 */
const purify = DOMPurify(window);

export default purify;
