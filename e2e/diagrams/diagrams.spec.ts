import { test, expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { REMOTE_DIAGRAMS } from '../../client/test/browser/cases';

/**
 * Mermaid diagrams in replies, rendered by the real components in Chromium. Every request that
 * leaves the harness origin, from the page or any frame in it, is recorded and answered 404, so a
 * test can show that none was made.
 */

type Outside = { url: string; type: string };

async function recordOutside(context: BrowserContext, origin: string): Promise<Outside[]> {
  const outside: Outside[] = [];
  await context.route(/^(https?|wss?):\/\//, (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) {
      return route.continue();
    }
    outside.push({ url, type: route.request().resourceType() });
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '' });
  });
  return outside;
}

const SETTLED = [
  '[data-testid="mermaid-remote-sources"]',
  'img[src^="blob:"]',
  '.text-text-destructive',
].join(', ');

/** Opens the harness with these cases and waits until each one shows a diagram, a notice or an error. */
async function openCases(page: Page, cases: string[], { check = true } = {}) {
  const query = `case=${cases.join(',')}${check ? '' : '&check=off'}`;
  await page.goto(`/test/browser/diagrams.html?${query}`);
  await page.waitForSelector('body[data-harness-ready="true"]', { timeout: 120_000 });
  for (const name of cases) {
    await page.locator(`section[data-case="${name}"]`).locator(SETTLED).first().waitFor({
      timeout: 60_000,
    });
  }
  /* Anything a render would request, it requests while laying out; give stragglers time to show. */
  await page.waitForTimeout(1500);
}

function originOf(baseURL: string | undefined): string {
  return new URL(baseURL ?? 'http://localhost').origin;
}

const READ_AND_REFUSED = Object.keys(REMOTE_DIAGRAMS);

test.describe('a diagram that loads from another host', () => {
  for (const name of READ_AND_REFUSED) {
    test(`${name}: is not drawn, says so, and makes no request outside the install`, async ({
      page,
      context,
      baseURL,
    }) => {
      const outside = await recordOutside(context, originOf(baseURL));
      await openCases(page, [name]);

      expect(outside).toEqual([]);
      await expect(
        page.locator(`section[data-case="${name}"] [data-testid="mermaid-remote-sources"]`),
      ).toBeVisible();
    });
  }
});

test.describe('the frame alone, with the text check off', () => {
  for (const name of READ_AND_REFUSED) {
    test(`${name}: makes no request outside the install`, async ({ page, context, baseURL }) => {
      const outside = await recordOutside(context, originOf(baseURL));
      await openCases(page, [name], { check: false });

      expect(outside).toEqual([]);
      await expect(
        page.locator(`section[data-case="${name}"] [data-testid="mermaid-remote-sources"]`),
      ).toHaveCount(0);
    });
  }

  test('keeps the SVG mermaid drew out of the page itself', async ({ page, context, baseURL }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['actorIconSemicolon', 'cssQuotedUrl', 'labelImage'], { check: false });

    expect(outside).toEqual([]);
    expect(await page.locator('svg[aria-roledescription]').count()).toBe(0);
    expect(await page.locator('svg image, svg style').count()).toBe(0);
  });
});

test('a label with an <img> is drawn without it, and makes no request outside the install', async ({
  page,
  context,
  baseURL,
}) => {
  const outside = await recordOutside(context, originOf(baseURL));
  await openCases(page, ['labelImage']);

  expect(outside).toEqual([]);
  await expect(page.locator('section[data-case="labelImage"] img[src^="blob:"]')).toBeVisible();
});

test.describe('the diagram frame', () => {
  test('draws a plain diagram and shows it as an image', async ({ page, context, baseURL }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['plain']);

    expect(outside).toEqual([]);
    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible();
  });

  test('is sandboxed to scripts only and cannot reach the page', async ({ page }) => {
    await openCases(page, ['plain']);

    const frame = page.locator('iframe[data-diagram-frame]');
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    const inner = page.frames().find((candidate) => candidate.url() === 'about:srcdoc');
    expect(inner).toBeDefined();
    const reach = await inner!.evaluate(() => {
      try {
        return String(window.parent.document.title);
      } catch {
        return 'blocked';
      }
    });
    expect(reach).toBe('blocked');
  });
});

test.describe('the notice', () => {
  for (const [label, width] of [
    ['phone', 390],
    ['desktop', 1280],
  ] as const) {
    test(`wraps and stays fully visible at ${width} px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await openCases(page, ['imageShape', 'longHostList']);

      const notices = page.locator('[data-testid="mermaid-remote-sources"]');
      await expect(notices).toHaveCount(2);
      for (const notice of await notices.all()) {
        const fits = await notice.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let ancestor = element.parentElement;
          while (ancestor && getComputedStyle(ancestor).overflow === 'visible') {
            ancestor = ancestor.parentElement;
          }
          const clip = ancestor?.getBoundingClientRect();
          return {
            noOverflow: element.scrollWidth <= element.clientWidth,
            insideClip: clip == null || (box.left >= clip.left - 1 && box.right <= clip.right + 1),
            whiteSpace: getComputedStyle(element).whiteSpace,
          };
        });
        expect(fits).toEqual({ noOverflow: true, insideClip: true, whiteSpace: 'normal' });
      }
      await page.screenshot({ path: testInfo.outputPath(`notice-${label}.png`), fullPage: true });
    });
  }
});

/** The Console's default enforcing policy (`packages/api/src/security/csp.ts`), with one nonce. */
const NONCE = 'ZGlhZ3JhbS1oYXJuZXNz';
const CONSOLE_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  `script-src 'nonce-${NONCE}' 'strict-dynamic' 'wasm-unsafe-eval' 'self'`,
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  "media-src 'self' data: blob:",
  "frame-src 'self' https: blob: data: about:",
  "worker-src 'self' blob: data:",
  "manifest-src 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'self'",
].join('; ');

test.describe('under the Console enforcing its CSP', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/test/browser/diagrams.html*', async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(/<script\b/g, `<script nonce="${NONCE}"`);
      await route.fulfill({
        response,
        body: html,
        headers: { ...response.headers(), 'content-security-policy': CONSOLE_POLICY },
      });
    });
  });

  test('draws a plain diagram', async ({ page, context, baseURL }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['plain']);

    expect(outside).toEqual([]);
    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible();
  });

  test('the frame alone still makes no request outside the install', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['actorIconSemicolon', 'imageNextLine'], { check: false });

    expect(outside).toEqual([]);
  });
});
