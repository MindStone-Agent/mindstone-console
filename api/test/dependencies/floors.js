/**
 * The lowest version of each listed package that any copy in package-lock.json may
 * have. Each is the version the dependency and runtime updates moved to; a lock
 * regenerated later must not bring an older copy back (for example monaco-editor's
 * own pinned dompurify, nested under node_modules/monaco-editor). KaTeX's floor is
 * the copy mermaid's own build ships: the diagram frame's script is built from the
 * install, so no copy may be older than that.
 */
const FLOORS = {
  axios: '1.22.0',
  dompurify: '3.5.1',
  'follow-redirects': '1.16.3',
  katex: '0.16.47',
  mammoth: '1.13.1',
  multer: '2.5.0',
  'sanitize-html': '2.18.2',
  undici: '7.30.5',
  ws: '8.23.1',
};

/** Compares two x.y.z versions numerically; a pre-release suffix counts as below its release. */
function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).split('-');
    return { parts: core.split('.').map((n) => Number.parseInt(n, 10)), pre: pre !== undefined };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (x.parts[i] || 0) - (y.parts[i] || 0);
    if (d !== 0) return d;
  }
  if (x.pre !== y.pre) return x.pre ? -1 : 1;
  return 0;
}

/** The package name a lock entry path installs, or null for a workspace or the root. */
function installedName(lockPath) {
  const at = lockPath.lastIndexOf('node_modules/');
  return at === -1 ? null : lockPath.slice(at + 'node_modules/'.length);
}

/**
 * Every copy of a listed package in a parsed lock file that is below its floor,
 * or has no version, as { path, name, version, floor }.
 */
function copiesBelowFloor(lock, floors = FLOORS) {
  const below = [];
  for (const [lockPath, entry] of Object.entries(lock.packages ?? {})) {
    const name = installedName(lockPath);
    if (name === null || !Object.hasOwn(floors, name) || entry.link) continue;
    const floor = floors[name];
    if (!entry.version || compareVersions(entry.version, floor) < 0) {
      below.push({ path: lockPath, name, version: entry.version ?? null, floor });
    }
  }
  return below;
}

/** How many copies of each listed package the lock file has. */
function copyCounts(lock, floors = FLOORS) {
  const counts = Object.fromEntries(Object.keys(floors).map((name) => [name, 0]));
  for (const [lockPath, entry] of Object.entries(lock.packages ?? {})) {
    const name = installedName(lockPath);
    if (name !== null && Object.hasOwn(counts, name) && !entry.link) counts[name] += 1;
  }
  return counts;
}

module.exports = { FLOORS, compareVersions, copiesBelowFloor, copyCounts };
