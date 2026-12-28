/**
 * The script the sandboxed diagram frame runs (`client/src/utils/diagram/frame.ts`), built from
 * mermaid's ESM entry with the Console's own installed dependencies. Mermaid's prebuilt
 * `dist/mermaid.min.js` carries its own sanitizer copy; this build resolves `dompurify`, KaTeX and
 * the rest from the install, so the frame runs the versions the Console pins.
 *
 * The frame allows one nonced inline script and then locks `script-src 'none'`, so the result is a
 * single classic script with no `import()` left in it, and it sets `globalThis.mermaid` the way
 * mermaid's own browser build does. Every Vite build and dev server produces it; it is never
 * committed.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(clientRoot, 'package.json'));

export const MERMAID_FRAME_SOURCE_ID = 'virtual:mermaid-frame-source';
const RESOLVED_ID = `\0${MERMAID_FRAME_SOURCE_ID}`;
const GLOBAL_NAME = '__mermaidFrame';

/** mermaid's ESM entry, as the install resolves it from the client. */
export function mermaidEntry() {
  return path.join(path.dirname(require.resolve('mermaid/package.json')), 'dist/mermaid.core.mjs');
}

/**
 * Builds the frame script. Resolves to its text and the absolute path of every module in it, so a
 * check can name each package and version the frame carries.
 */
export async function buildMermaidFrameSource({ minify = true } = {}) {
  const { rolldown } = await import('rolldown');
  const bundle = await rolldown({
    input: mermaidEntry(),
    platform: 'browser',
    logLevel: 'warn',
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify('production') } },
  });
  try {
    const { output } = await bundle.generate({
      format: 'iife',
      name: GLOBAL_NAME,
      exports: 'named',
      codeSplitting: false,
      minify,
      footer: `globalThis.mermaid = ${GLOBAL_NAME}.default;`,
    });
    const chunks = output.filter((item) => item.type === 'chunk');
    if (chunks.length !== 1) {
      throw new Error(`The diagram frame script must be one file; the build made ${chunks.length}`);
    }
    const [chunk] = chunks;
    if (/\bimport\s*\(/.test(chunk.code)) {
      throw new Error('The diagram frame script still loads code with import()');
    }
    return { code: chunk.code, modules: chunk.moduleIds.filter((id) => !id.startsWith('\0')) };
  } finally {
    await bundle.close();
  }
}

/** Serves `virtual:mermaid-frame-source`: the frame script's text as the module's default export. */
export function mermaidFrameSource() {
  let built;
  return {
    name: 'mermaid-frame-source',
    resolveId(id) {
      return id === MERMAID_FRAME_SOURCE_ID ? RESOLVED_ID : null;
    },
    async load(id) {
      if (id !== RESOLVED_ID) {
        return null;
      }
      built ??= buildMermaidFrameSource();
      const { code, modules } = await built;
      for (const file of modules) {
        this.addWatchFile(file);
      }
      return `export default ${JSON.stringify(code)};`;
    },
  };
}
