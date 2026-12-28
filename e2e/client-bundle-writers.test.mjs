/**
 * Two localStorage writers in the UI package go around the client's write helper (console #268): the old theme
 * context and the package's language detector setup. Neither is imported today, so neither ships. This reads the
 * build output and fails if either appears in it, so an import that brings one back can't go unnoticed.
 *
 *   npm run frontend && npm run test:client-bundle-writers
 *
 *   W1 the UI package's build holds neither source file
 *   W2 the client's build holds neither the language detector nor its localStorage cache key
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const PACKAGE_MAP = path.join(root, 'packages/client/dist/index.mjs.map');
const CLIENT_ASSETS = path.join(root, 'client/dist/assets');
/** The two source files, as the UI package's source map names them. */
const UNSHIPPED_SOURCES = [/hooks\/ThemeContext\.old\.tsx$/, /src\/locales\/i18n\.ts$/];
/** What only the language detector carries: its default cache key and its localStorage option. */
const DETECTOR_MARKERS = ['i18nextLng', 'lookupLocalStorage'];

function scripts(dir) {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return scripts(file);
    return /\.m?js$/.test(name) ? [file] : [];
  });
}

/** Each source in `sources` that matches one of `patterns`. */
export function unshippedSources(sources, patterns = UNSHIPPED_SOURCES) {
  return sources.filter((source) => patterns.some((pattern) => pattern.test(source)));
}

/** Each marker in `text`. */
export function detectorMarkers(text, markers = DETECTOR_MARKERS) {
  return markers.filter((marker) => text.includes(marker));
}

test('W1 the UI package build holds neither the old theme context nor its language detector setup', () => {
  assert.ok(existsSync(PACKAGE_MAP), `no ${PACKAGE_MAP}: build the packages first`);
  const { sources } = JSON.parse(readFileSync(PACKAGE_MAP, 'utf8'));
  assert.ok(sources.length > 50, 'the source map lists the package sources');
  assert.deepEqual(unshippedSources(sources), []);
});

test('W2 the client build holds no language detector and no cache key of one', () => {
  assert.ok(existsSync(CLIENT_ASSETS), `no ${CLIENT_ASSETS}: build the client first`);
  const files = scripts(CLIENT_ASSETS);
  assert.ok(files.length > 10, 'the client build has its scripts');
  const found = files.flatMap((file) =>
    detectorMarkers(readFileSync(file, 'utf8')).map(
      (marker) => `${path.basename(file)}: ${marker}`,
    ),
  );
  assert.deepEqual(found, []);
});

test('W1 and W2 find each form they look for', () => {
  assert.deepEqual(
    unshippedSources([
      '../src/hooks/ThemeContext.old.tsx',
      '../src/locales/i18n.ts',
      '../src/a.ts',
    ]),
    ['../src/hooks/ThemeContext.old.tsx', '../src/locales/i18n.ts'],
  );
  assert.deepEqual(detectorMarkers('x.lookupLocalStorage="i18nextLng"'), DETECTOR_MARKERS);
  assert.deepEqual(detectorMarkers('localStorage.setItem("lang", v)'), []);
});
