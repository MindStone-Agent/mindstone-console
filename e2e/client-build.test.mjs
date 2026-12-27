import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { buildMermaidFrameSource } from '../client/scripts/mermaid-frame-source.mjs';
import { strayCodeEditorStylesheets } from '../client/scripts/code-editor-stylesheets.mjs';
import {
  dompurifyCopies,
  installedPackage,
  pinnedDompurifyVersion,
} from './setup/dompurify-copies.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

// A small production-build fixture exercises the actual bootstrap and worker recovery code
// without requiring a database or identity provider. It does not simulate an active model run.
test(
  'an old tab retains its bundle identity and draft across a worker update',
  { timeout: 30000 },
  async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), 'librechat-builds-'));
    const appHtml = await readFile(path.join(root, 'client/index.html'), 'utf8');
    const guards = [...appHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((match) => match[0])
      .join('\n');
    const heal = await readFile(path.join(root, 'client/sw/heal.js'), 'utf8');
    let serving = 'A';
    let browser;
    const server = createServer(async (req, res) => {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      try {
        const relative = pathname.startsWith('/assets/') ? pathname.slice(1) : 'index.html';
        const filename = pathname === '/sw.js' ? 'sw.js' : relative;
        if (filename.includes('..')) {
          res.writeHead(400).end();
          return;
        }
        const content = await readFile(path.join(temporary, serving, 'dist', filename));
        res.setHeader('Content-Type', filename.endsWith('.js') ? 'text/javascript' : 'text/html');
        res.setHeader('Cache-Control', 'no-store');
        res.end(content);
      } catch {
        res.writeHead(404).end();
      }
    });
    try {
      for (const version of ['A', 'B']) {
        const fixture = path.join(temporary, version);
        await mkdir(fixture);
        await writeFile(
          path.join(fixture, 'index.html'),
          `<html><head>${guards}<script data-lc-client-entry type="module" src="/entry.js"></script></head><body><input aria-label="Draft"></body></html>`,
        );
        await writeFile(
          path.join(fixture, 'entry.js'),
          `import { installRumBootstrap } from ${JSON.stringify(path.join(root, 'client/src/lib/rum/bootstrap.js'))};
         window.__lcRumPush('before-bootstrap');
         installRumBootstrap(window);
         window.fixtureVersion = ${JSON.stringify(version)};
         navigator.serviceWorker.register('/sw.js');`,
        );
        await build({
          root: fixture,
          configFile: false,
          logLevel: 'silent',
          build: {
            rollupOptions: { output: { entryFileNames: 'assets/[name].[hash].js' } },
          },
        });
        await writeFile(
          path.join(fixture, 'dist/sw.js'),
          `${heal}\n// ${version}\nself.skipWaiting();`,
        );
      }
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL });
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      const url = `http://127.0.0.1:${server.address().port}`;
      await page.goto(`${url}/c/example`);
      await page.waitForFunction(() => window.fixtureVersion === 'A');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await page.getByLabel('Draft').fill('Keep my unsent text');
      const firstId = await page.evaluate(() => window.__lcRumQueue[0].attributes.clientBuildId);
      assert.match(firstId, /^index\..+\.js$/);
      assert.equal(
        await page.evaluate(
          () =>
            window.__lcRumQueue.find((event) => event.type === 'before-bootstrap').attributes
              .clientBuildId,
        ),
        firstId,
      );

      await page.evaluate(() => {
        window.__lcRumQueue.length = 0;
      });
      serving = 'B';
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        await registration.update();
      });
      await page.waitForFunction(() =>
        window.__lcRumQueue.some((event) => event.type === 'sw-ping'),
      );
      // Outlive the worker's unresponsive-client deadline to catch an unwanted navigation.
      await page.waitForTimeout(2000);
      assert.equal(await page.getByLabel('Draft').inputValue(), 'Keep my unsent text');
      assert.equal(await page.evaluate(() => window.fixtureVersion), 'A');
      await page.evaluate(() => window.__lcRumPush('after-update'));
      assert.equal(
        await page.evaluate(() => window.__lcRumQueue.at(-1).attributes.clientBuildId),
        firstId,
      );

      await page.goto(`${url}/login?redirect_to=%2Fc%2Fexample`);
      await page.waitForFunction(() => window.fixtureVersion === 'B');
      const nextId = await page.evaluate(
        () =>
          window.__lcRumQueue.findLast((event) => event.type === 'inline-start').attributes
            .clientBuildId,
      );
      assert.equal(
        await page.evaluate(
          () =>
            window.__lcRumQueue.find((event) => event.type === 'after-update').attributes
              .clientBuildId,
        ),
        firstId,
      );
      assert.notEqual(nextId, firstId);
      assert.match(nextId, /^index\..+\.js$/);
    } finally {
      await browser?.close();
      await new Promise((resolve) => server.close(resolve));
      await rm(temporary, { recursive: true, force: true });
    }
  },
);

/** `major.minor.patch` as numbers; a prerelease suffix is ignored. */
const versionParts = (version) => version.split('-')[0].split('.').map(Number);
const compareVersions = (left, right) => {
  const [a, b] = [versionParts(left), versionParts(right)];
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }
  return 0;
};

/** The package a module path belongs to, and the directory holding its `package.json`. */
function packageOf(file) {
  const parts = file.replace(/\\/g, '/').split('/node_modules/');
  if (parts.length < 2) {
    return null;
  }
  const rest = parts.at(-1).split('/');
  const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
  return { name, dir: `${parts.slice(0, -1).join('/node_modules/')}/node_modules/${name}` };
}

/**
 * The versions mermaid's own browser build carries, read from its source map: mermaid is built
 * from a pnpm workspace, so each bundled file's path names its package and version.
 */
async function mermaidShippedVersions() {
  const mermaidDir = path.join(root, 'node_modules', 'mermaid');
  const map = JSON.parse(await readFile(path.join(mermaidDir, 'dist/mermaid.min.js.map'), 'utf8'));
  const shipped = new Map();
  for (const source of map.sources) {
    const match = source.match(/\.pnpm\/(@[^+/]+\+[^@/]+|[^@/]+)@(\d[^_/]*)/);
    if (match) {
      const name = match[1].replace('+', '/');
      shipped.set(name, new Set([...(shipped.get(name) ?? []), match[2]]));
    }
  }
  return shipped;
}

test(
  "the diagram frame's script carries only the app's pinned DOMPurify, and nothing older than mermaid's own build",
  { timeout: 120000 },
  async () => {
    const { code, modules } = await buildMermaidFrameSource();
    const pinned = pinnedDompurifyVersion(root);

    const copies = dompurifyCopies(code);
    assert.ok(copies.length > 0, 'the frame script carries a sanitizer');
    assert.deepEqual([...new Set(copies)], [pinned]);
    assert.doesNotMatch(code, /\bimport\s*\(/);
    assert.match(code, /globalThis\.mermaid\s*=/);

    const shipped = await mermaidShippedVersions();
    const mermaidPackage = installedPackage('mermaid', path.join(root, 'client'));
    const bundled = new Map();
    for (const file of modules) {
      const owner = packageOf(file);
      if (owner && owner.name !== 'mermaid') {
        const { version } = JSON.parse(
          await readFile(path.join(owner.dir, 'package.json'), 'utf8'),
        );
        bundled.set(`${owner.name}@${version}`, { name: owner.name, version });
      }
    }
    assert.ok(bundled.size > 20, 'the frame script is built from mermaid and its dependencies');

    const older = [];
    for (const { name, version } of bundled.values()) {
      if (name === 'dompurify') {
        continue;
      }
      const versions = [...(shipped.get(name) ?? [])];
      if (versions.length === 0) {
        /* mermaid's build names no version for it (a workspace package of mermaid's own);
         * the install then satisfies the range mermaid declares, if it declares one. */
        const range = mermaidPackage.dependencies?.[name];
        if (range && /^\^\d/.test(range) && compareVersions(version, range.slice(1)) < 0) {
          older.push(`${name}@${version} < ${range}`);
        }
        continue;
      }
      const sameMajor = versions.filter((v) => versionParts(v)[0] === versionParts(version)[0]);
      const floor = (sameMajor.length > 0 ? sameMajor : versions).sort(compareVersions).at(-1);
      if (compareVersions(version, floor) < 0) {
        older.push(`${name}@${version} < ${floor}`);
      }
    }
    assert.deepEqual(older, []);
  },
);

test("the code editor's stylesheet check names each stylesheet an editor chunk imports from outside its folder", () => {
  const editorDir = 'assets/code-editor';
  const chunk = (fileName, css) => ({ fileName, viteMetadata: { importedCss: new Set(css) } });
  const chunks = [
    chunk('assets/code-editor/editor.api.a1.js', ['assets/editor.b2.css']),
    chunk('assets/code-editor/BundledMonacoEditor.c3.js', [
      'assets/code-editor/BundledMonacoEditor.d4.css',
      'assets/editor.b2.css',
    ]),
    /* A chunk outside the editor's folder may import any stylesheet. */
    chunk('assets/index.e5.js', ['assets/index.f6.css']),
    { fileName: 'assets/code-editor/workers.g7.js' },
  ];

  assert.deepEqual(strayCodeEditorStylesheets(chunks, editorDir), ['assets/editor.b2.css']);
  assert.deepEqual(
    strayCodeEditorStylesheets(
      [chunk('assets/code-editor/editor.api.a1.js', ['assets/code-editor/editor.b2.css'])],
      editorDir,
    ),
    [],
  );
});
