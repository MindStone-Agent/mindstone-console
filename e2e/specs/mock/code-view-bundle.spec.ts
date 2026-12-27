import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { dompurifyCopies, pinnedDompurifyVersion } from '../../setup/dompurify-copies.mjs';
import { messagesView, sendMessage } from './helpers';
import { openCodeView } from './code-view.helpers';

/**
 * The Code view's editor comes from the Console's own build, with its workers, and uses the app's
 * pinned DOMPurify; the diagram frame's script does too. Every request to a host other than the
 * install is refused and recorded, so a test can show none was made and that the editor still
 * opens. Runs in the mock suite and, in Chromium and Firefox under the enforced default policy,
 * in `e2e/playwright.config.code-view.ts`.
 */

const ROOT = path.resolve(__dirname, '../../..');
const DIST = path.join(ROOT, 'client/dist');
const PINNED_DOMPURIFY = pinnedDompurifyVersion(ROOT);
const CODE_EDITOR_PATH = '/assets/code-editor/';

/* The editor's first load, its workers and a diagram take longer than the suite's default. */
test.describe.configure({ timeout: 120_000 });

type Outside = { url: string; type: string };

async function refuseOutside(context: BrowserContext, origin: string): Promise<Outside[]> {
  const outside: Outside[] = [];
  await context.route(/^(https?|wss?):\/\//, (route) => {
    const url = route.request().url();
    if (url.startsWith(`${origin}/`) || url === origin) {
      return route.continue();
    }
    outside.push({ url, type: route.request().resourceType() });
    return route.abort('internetdisconnected');
  });
  return outside;
}

const originOf = (baseURL: string | undefined) => new URL(baseURL ?? 'http://localhost').origin;

/** Every worker the page starts, by script URL. */
function recordWorkers(page: Page): string[] {
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  return workers;
}

/** The text of every script the page loads, by URL. */
function recordScripts(page: Page): Map<string, string> {
  const scripts = new Map<string, string>();
  page.on('response', async (response) => {
    const type = response.request().resourceType();
    if (type !== 'script' && !/\.m?js(\?|$)/.test(new URL(response.url()).pathname)) {
      return;
    }
    try {
      scripts.set(response.url(), await response.text());
    } catch {
      /* A response with no body (a redirect, a refusal) carries no script. */
    }
  });
  return scripts;
}

test.describe('the Code view, with every other host unreachable', () => {
  test('opens the editor from the install and requests nothing anywhere else', async ({
    page,
    context,
    baseURL,
  }) => {
    const origin = originOf(baseURL);
    const outside = await refuseOutside(context, origin);
    const workers = recordWorkers(page);
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || /web worker/i.test(message.text())) {
        errors.push(message.text());
      }
    });

    const { editor } = await openCodeView(page, 'E2E_HTML_ARTIFACT_REPLY', 'E2E HTML Artifact');

    await expect(editor.locator('.view-lines')).toContainText('HTML sandbox fixture');
    await expect.poll(() => workers.length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(workers.every((url) => url.startsWith(`${origin}${CODE_EDITOR_PATH}`))).toBe(true);
    expect(errors.filter((text) => /worker|monaco|cdn/i.test(text))).toEqual([]);
    expect(outside).toEqual([]);
  });

  test('runs the TypeScript worker from the install and shows its hover', async ({
    page,
    context,
    baseURL,
  }) => {
    const origin = originOf(baseURL);
    const outside = await refuseOutside(context, origin);
    const workers = recordWorkers(page);

    const { editor } = await openCodeView(page, 'E2E_REACT_ARTIFACT_REPLY', 'E2E React Artifact');
    await expect(editor.locator('.view-lines')).toContainText('totals.length');

    await expect
      .poll(() => workers.filter((url) => /\/ts\.worker\.[\w-]+\.js$/.test(url)).length, {
        timeout: 30000,
      })
      .toBe(1);

    /* A hover is markdown the editor renders through its sanitizer. */
    const token = editor.locator('.view-line span', { hasText: /^totals$/ }).first();
    const hover = page.locator('.monaco-hover .hover-contents').first();
    await expect(async () => {
      await token.hover();
      await expect(hover).toContainText('const totals: number[]', { timeout: 2000 });
    }).toPass({ timeout: 30000 });

    expect(workers.every((url) => url.startsWith(`${origin}${CODE_EDITOR_PATH}`))).toBe(true);
    expect(outside).toEqual([]);
  });
});

test.describe("the editor's files", () => {
  test('load from its own folder, and are left out of the offline cache', async ({
    page,
    context,
    baseURL,
  }) => {
    const origin = originOf(baseURL);
    const outside = await refuseOutside(context, origin);
    const stylesheets = new Map<string, string>();
    page.on('response', async (response) => {
      if (response.request().resourceType() !== 'stylesheet') {
        return;
      }
      try {
        stylesheets.set(new URL(response.url()).pathname, await response.text());
      } catch {
        /* A response with no body carries no stylesheet. */
      }
    });

    const { editor } = await openCodeView(page, 'E2E_HTML_ARTIFACT_REPLY', 'E2E HTML Artifact');
    await expect(editor.locator('.view-lines')).toContainText('HTML sandbox fixture');

    /* The editor's stylesheets are the ones that style it. */
    const editorStylesheets = [...stylesheets.entries()]
      .filter(([, text]) => /\.monaco-editor\b/.test(text))
      .map(([pathname]) => pathname);
    expect(editorStylesheets.length).toBeGreaterThan(1);
    expect(editorStylesheets.filter((pathname) => !pathname.startsWith(CODE_EDITOR_PATH))).toEqual(
      [],
    );

    const serviceWorker = fs.readFileSync(path.join(DIST, 'sw.js'), 'utf8');
    const precached = [...serviceWorker.matchAll(/url:"([^"]+)"/g)].map((match) => `/${match[1]}`);
    expect(precached.length).toBeGreaterThan(10);
    expect(precached.filter((url) => url.startsWith(CODE_EDITOR_PATH))).toEqual([]);
    expect(precached.filter((url) => editorStylesheets.includes(url))).toEqual([]);
    expect(outside).toEqual([]);
  });
});

test.describe("the app's pinned DOMPurify", () => {
  test('is the only sanitizer the editor and the diagram frame load', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await refuseOutside(context, originOf(baseURL));
    const scripts = recordScripts(page);
    /* The exact text the page hands the diagram frame to run. */
    await page.addInitScript(() => {
      const sources: string[] = [];
      (window as unknown as { frameSources: string[] }).frameSources = sources;
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (
        this: MessagePort,
        message: unknown,
        ...rest: unknown[]
      ) {
        const data = message as { type?: string; source?: unknown } | null;
        if (data?.type === 'load' && typeof data.source === 'string') {
          sources.push(data.source);
        }
        return (post as (...args: unknown[]) => void).call(this, message, ...rest);
      } as typeof MessagePort.prototype.postMessage;
    });

    const { editor } = await openCodeView(page, 'E2E_REACT_ARTIFACT_REPLY', 'E2E React Artifact');
    await expect(editor.locator('.view-lines')).toContainText('totals.length');

    const response = await sendMessage(page, 'E2E_MERMAID_ARTIFACT_REPLY');
    expect(response.ok()).toBeTruthy();
    await expect(messagesView(page).getByRole('img', { name: 'Mermaid diagram' })).toBeVisible({
      timeout: 30000,
    });

    const frameSources = await page.evaluate(
      () => (window as unknown as { frameSources: string[] }).frameSources,
    );
    expect(frameSources.length).toBeGreaterThan(0);
    for (const source of frameSources) {
      const copies = dompurifyCopies(source);
      expect(copies.length).toBeGreaterThan(0);
      expect([...new Set(copies)]).toEqual([PINNED_DOMPURIFY]);
    }

    const editorScripts = [...scripts.keys()].filter((url) => url.includes(CODE_EDITOR_PATH));
    expect(editorScripts.length).toBeGreaterThan(0);
    const loaded = [...scripts.entries()].flatMap(([url, text]) =>
      dompurifyCopies(text).map((version) => `${new URL(url).pathname} ${version}`),
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.filter((entry) => !entry.endsWith(` ${PINNED_DOMPURIFY}`))).toEqual([]);
    expect(outside).toEqual([]);
  });

  test('is the only sanitizer anywhere in the built client', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.m?js$/.test(entry.name)) {
          files.push(full);
        }
      }
    };
    walk(path.join(DIST, 'assets'));

    const found = files.flatMap((file) =>
      dompurifyCopies(fs.readFileSync(file, 'utf8')).map(
        (version) => `${path.relative(DIST, file)} ${version}`,
      ),
    );
    const frameScript = files.filter((file) =>
      /globalThis\.mermaid\s*=/.test(fs.readFileSync(file, 'utf8')),
    );

    expect(frameScript.length).toBeGreaterThan(0);
    expect(found.length).toBeGreaterThan(1);
    expect(found.filter((entry) => !entry.endsWith(` ${PINNED_DOMPURIFY}`))).toEqual([]);
  });
});
