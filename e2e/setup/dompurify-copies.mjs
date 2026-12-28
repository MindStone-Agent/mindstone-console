import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A DOMPurify build sets its version and then its `removed` list, in that order, whether it is the
 * package's own file, a copy minified into a bundle, or a copy held as text inside a string. The
 * quotes may be escaped when the copy sits in a string.
 */
const DOMPURIFY_COPY =
  /\.version\s*=\s*\\?["'`](\d+\.\d+\.\d+)\\?["'`]\s*[,;]\s*[\w$]+\.removed\s*=\s*\[\]/g;

/** The version of every DOMPurify copy in the text, one entry per copy. */
export function dompurifyCopies(text) {
  return [...text.matchAll(DOMPURIFY_COPY)].map((match) => match[1]);
}

/** The `package.json` Node's resolution finds for `name` from `fromDir`, read and parsed. */
export function installedPackage(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(file)) {
      return JSON.parse(readFileSync(file, 'utf8'));
    }
    if (path.dirname(dir) === dir) {
      throw new Error(`${name} is not installed above ${fromDir}`);
    }
  }
}

/** The installed `dompurify` version, which the app pins, as the client resolves it. */
export function pinnedDompurifyVersion(root) {
  return installedPackage('dompurify', path.join(root, 'client')).version;
}
