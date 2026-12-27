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
  '[data-testid="mermaid-not-drawn"]',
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
  test('draws labels with no-break and ideographic spaces', async ({ page, context, baseURL }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['frenchLabel', 'japaneseLabel']);

    expect(outside).toEqual([]);
    for (const name of ['frenchLabel', 'japaneseLabel']) {
      await expect(page.locator(`section[data-case="${name}"] img[src^="blob:"]`)).toBeVisible();
      await expect(
        page.locator(`section[data-case="${name}"] [data-testid="mermaid-remote-sources"]`),
      ).toHaveCount(0);
    }
    expect(await svgOf(page, 'frenchLabel')).toContain('Bonjour');
    expect(await svgOf(page, 'japaneseLabel')).toContain('\u78ba\u8a8d');
  });

  test('typesets a KaTeX label, and shows a diagram with one', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['mathLabel']);

    expect(outside).toEqual([]);
    await expect(page.locator('section[data-case="mathLabel"] img[src^="blob:"]')).toBeVisible();
    /* The Console draws inline labels as SVG text (`htmlLabels: false`), so mermaid shows the
     * label's source there rather than typesetting it. */
    const shown = await svgOf(page, 'mathLabel');
    expect(shown).toContain('Pythagoras');
    expect(shown).toContain('x^2');

    /* With HTML labels, the frame's own mermaid typesets the label with the KaTeX it carries. */
    const inner = await liveFrame(page, 'plain');
    const typeset = await inner.evaluate(async () => {
      const mermaid = (
        window as unknown as {
          mermaid: {
            initialize: (config: object) => void;
            render: (id: string, text: string) => Promise<{ svg: string }>;
          };
        }
      ).mermaid;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        flowchart: { htmlLabels: true },
      });
      return (await mermaid.render('math-check', 'flowchart LR\n  A["$$x^2 + y^2 = z^2$$"] --> B'))
        .svg;
    });
    expect(typeset).toContain('<math');
    expect(typeset).toMatch(/<msup>\s*<mi>x<\/mi>\s*<mn>2<\/mn>\s*<\/msup>/);
    expect(typeset).not.toContain('$$');
  });

  test('draws a plain diagram and shows it as an image', async ({ page, context, baseURL }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    await openCases(page, ['plain']);

    expect(outside).toEqual([]);
    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible();
  });

  test('is sandboxed to scripts only and cannot reach the page', async ({ page }) => {
    const inner = await liveFrame(page, 'plain');

    await expect(page.locator('iframe[data-diagram-frame]')).toHaveAttribute(
      'sandbox',
      'allow-scripts',
    );
    const reach = await inner.evaluate(() => {
      try {
        return String(window.parent.document.title);
      } catch {
        return 'blocked';
      }
    });
    expect(reach).toBe('blocked');
  });
});

/**
 * Each frame renders one diagram and is removed when it answers. To act on a frame while it is
 * live, a test holds the page's `render` message to it: the frame has reported ready (mermaid is in
 * and the frame is locked) and waits for its diagram. Every `render` the page sends is recorded
 * with the port it went to.
 */
async function holdRenders(page: Page) {
  await page.addInitScript(() => {
    const state = {
      hold: true,
      held: [] as Array<() => void>,
      renders: [] as Array<{ port: MessagePort; text: string }>,
      /** The type of every typed message the page sends on any port, in order. */
      sent: [] as string[],
    };
    (window as unknown as { renders: typeof state }).renders = state;
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (
      this: MessagePort,
      message: unknown,
      ...rest: unknown[]
    ) {
      const data = message as { type?: string; text?: string } | null;
      /* React's scheduler posts untyped messages on a channel of its own. */
      if (typeof data?.type === 'string') {
        state.sent.push(data.type);
      }
      if (data?.type === 'render') {
        state.renders.push({ port: this, text: String(data.text) });
        if (state.hold) {
          state.held.push(() =>
            (post as (...args: unknown[]) => void).call(this, message, ...rest),
          );
          return;
        }
      }
      return (post as (...args: unknown[]) => void).call(this, message, ...rest);
    } as typeof MessagePort.prototype.postMessage;
  });
}

/** Sends each render as soon as the page makes it, still recording which port it went to. */
const releaseRendersOnLoad = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { renders: { hold: boolean } }).renders.hold = false;
  });

const releaseRenders = (page: Page) =>
  page.evaluate(() => {
    const state = (window as unknown as { renders: { hold: boolean; held: Array<() => void> } })
      .renders;
    state.hold = false;
    for (const send of state.held.splice(0)) send();
  });

/** Adds a case, holds its render, and returns its frame, ready and waiting for the diagram. */
async function liveFrame(page: Page, name: string) {
  await holdRenders(page);
  await openCases(page, []);
  await addCase(page, name);
  await page.waitForFunction(
    () => (window as unknown as { renders: { held: unknown[] } }).renders.held.length > 0,
  );
  const frames = srcdocFrames(page);
  expect(frames).toHaveLength(1);
  return frames[0];
}

const SINK = 'https://images.remote.example/sink';
const HOLD = 'https://images.remote.example/hold';
const GOT = 'https://images.remote.example/got';

/**
 * A page a navigated frame lands on, written to get diagrams: it reports every message it gets,
 * on its window or on a port, and offers the page a port of its own with a `booted`, as the frame
 * does, answering `ready` and forged results on it. `hold` keeps its `load` from firing, with an
 * image that is never answered.
 */
const forgingPage = (
  hold: boolean,
) => `<!doctype html>${hold ? '<img src="https://images.remote.example/never.png">' : ''}<script>
const report = (what, data) => fetch('${GOT}?d=' + encodeURIComponent(what + JSON.stringify(data).slice(0, 300)));
const FORGED = '<svg xmlns="http://www.w3.org/2000/svg"><text>FORGED</text></svg>';
const answer = (port) => {
  port.onmessage = (event) => {
    report('port:', event.data);
    port.postMessage({ type: 'ready' });
    for (let i = 0; i < 20; i += 1) {
      port.postMessage({ type: 'result', requestId: i, svg: FORGED });
    }
  };
};
addEventListener('message', (event) => {
  report('window:', event.data);
  for (const port of event.ports) answer(port);
});
const forge = () => {
  for (let i = 0; i < 20; i += 1) {
    parent.postMessage({ type: 'result', requestId: i, svg: FORGED }, '*');
  }
  const channel = new MessageChannel();
  answer(channel.port1);
  parent.postMessage({ type: 'booted' }, '*', [channel.port2]);
};
forge();
setInterval(forge, 50);
</script>`;
const SINK_PAGE = forgingPage(false);
const HOLD_PAGE = forgingPage(true);

/** Answers the sink pages, holds the image that keeps `load` from firing, and records the rest. */
async function routeSinks(context: BrowserContext, origin: string): Promise<Outside[]> {
  const outside: Outside[] = [];
  await context.route(/^https?:\/\//, (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) {
      return route.continue();
    }
    outside.push({ url, type: route.request().resourceType() });
    if (url === SINK || url === HOLD) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: url === SINK ? SINK_PAGE : HOLD_PAGE,
      });
    }
    if (url.endsWith('/never.png')) {
      return undefined;
    }
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '' });
  });
  return outside;
}

const reported = (outside: Outside[]) =>
  outside.filter((request) => request.url.startsWith(GOT)).map((request) => request.url);

const addCase = (page: Page, name: string) =>
  page.evaluate(
    (id) => (window as unknown as { addDiagramCase: (id: string) => void }).addDiagramCase(id),
    name,
  );

const srcdocFrames = (page: Page) =>
  page.frames().filter((frame) => frame.url() === 'about:srcdoc');

async function svgOf(page: Page, name: string): Promise<string> {
  return page
    .locator(`section[data-case="${name}"] img[src^="blob:"]`)
    .evaluate(async (img: HTMLImageElement) => (await fetch(img.src)).text());
}

test.describe('the diagram frame and its messages', () => {
  test('a frame that navigates itself is dropped, and the next diagram never reaches the page it went to', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await routeSinks(context, originOf(baseURL));
    const inner = await liveFrame(page, 'plain');

    await inner.evaluate((url) => {
      window.location.href = url;
    }, SINK);
    await expect.poll(() => outside.some((request) => request.url === SINK)).toBe(true);
    await page.waitForTimeout(1000);
    await releaseRenders(page);
    await addCase(page, 'secret');

    await expect(page.locator('section[data-case="secret"] img[src^="blob:"]')).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(1000);
    const svg = await svgOf(page, 'secret');
    expect(svg).toContain('SECRET-123');
    expect(svg).not.toContain('FORGED');
    expect(outside.filter((request) => request.url !== SINK)).toEqual([]);
    /* Each frame goes 5 seconds after its last answer. */
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 10_000 });
  });

  test('a page the frame went to before it first reported in gets no port and no diagram', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await routeSinks(context, originOf(baseURL));
    /* The frame's document is made to leave for a page that holds its load, as soon as it can. */
    await page.addInitScript((url) => {
      const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
      Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
        ...srcdoc,
        set(this: HTMLIFrameElement, value: string) {
          srcdoc.set!.call(
            this,
            value.replace('<head>', `<head><meta http-equiv="refresh" content="0;url=${url}">`),
          );
        },
      });
    }, HOLD);
    await openCases(page, []);
    await addCase(page, 'secret');

    await expect.poll(() => outside.some((request) => request.url === HOLD)).toBe(true);
    await expect
      .poll(() => outside.some((request) => request.url.endsWith('/never.png')))
      .toBe(true);
    await page.waitForTimeout(4000);

    expect(reported(outside)).toEqual([]);
    const drawn = page.locator('section[data-case="secret"] img[src^="blob:"]');
    if ((await drawn.count()) > 0) {
      expect(await svgOf(page, 'secret')).not.toContain('FORGED');
    }
  });

  test('a page the frame went to after it reported in gets no port and no diagram', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await routeSinks(context, originOf(baseURL));
    const inner = await liveFrame(page, 'secret');

    await inner.evaluate((url) => {
      window.location.href = url;
    }, HOLD);
    await expect
      .poll(() => outside.some((request) => request.url.endsWith('/never.png')))
      .toBe(true);
    await page.waitForTimeout(1000);
    await releaseRenders(page);
    await page.waitForTimeout(4000);

    expect(reported(outside)).toEqual([]);
    await expect(page.locator('section[data-case="secret"] img[src^="blob:"]')).toHaveCount(0);
  });

  test('the frame takes requests only over its own port', async ({ page }) => {
    const inner = await liveFrame(page, 'plain');

    await inner.evaluate(() => {
      const channel = new MessageChannel();
      window.postMessage({ type: 'load', source: 'window.mermaid = undefined;' }, '*', [
        channel.port2,
      ]);
      window.postMessage({ type: 'render', requestId: 1, id: 'x', text: 'x', config: {} }, '*');
    });
    await page.waitForTimeout(500);
    await releaseRenders(page);

    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible({
      timeout: 20_000,
    });
  });

  test("gives each message's diagrams a frame of their own, and removes it when idle", async ({
    page,
  }) => {
    await holdRenders(page);
    await releaseRendersOnLoad(page);
    await openCases(page, []);
    const diagrams = ['a', 'b'].flatMap((message) =>
      [0, 1, 2].map((i) => ({
        name: `${message}${i}`,
        message: `message-${message}`,
        text: `flowchart TD\n  ${message}${i}Start --> ${message}${i}End`,
      })),
    );
    for (const { name, text, message } of diagrams) {
      await page.evaluate(
        ([id, body, inMessage]) =>
          (
            window as unknown as {
              addDiagramText: (name: string, text: string, message: string) => void;
            }
          ).addDiagramText(id, body, inMessage),
        [name, text, message],
      );
    }
    for (const { name } of diagrams) {
      await expect(page.locator(`section[data-case="${name}"] img[src^="blob:"]`)).toBeVisible({
        timeout: 30_000,
      });
    }

    const textsPerPort = await page.evaluate(() => {
      const { renders } = (
        window as unknown as { renders: { renders: Array<{ port: MessagePort; text: string }> } }
      ).renders;
      const ports = new Map<MessagePort, string[]>();
      for (const { port, text } of renders) {
        ports.set(port, [...(ports.get(port) ?? []), text]);
      }
      return [...ports.values()];
    });
    const messagesPerPort = textsPerPort.map((texts) =>
      [...new Set(texts.map((text) => /TD\n {2}([ab])/.exec(text)?.[1]))].sort(),
    );
    expect(messagesPerPort.every((messages) => messages.length === 1)).toBe(true);
    expect(messagesPerPort.flat().sort()).toEqual(['a', 'b']);

    /* Each frame goes 5 seconds after its last answer. */
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 10_000 });
  });

  test('the page takes its port only from the frame', async ({ page }) => {
    await openCases(page, []);

    /* Something else on the page offers a port the moment the frame is created. */
    await page.evaluate(() => {
      const offered: unknown[] = [];
      (window as unknown as { offered: unknown[] }).offered = offered;
      const append = Node.prototype.appendChild;
      Node.prototype.appendChild = function <T extends Node>(this: Node, child: T): T {
        const added = append.call(this, child) as T;
        if (child instanceof HTMLIFrameElement && child.dataset.diagramFrame) {
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => offered.push(event.data?.type);
          window.postMessage({ type: 'booted' }, '*', [channel.port2]);
        }
        return added;
      };
      (window as unknown as { addDiagramCase: (id: string) => void }).addDiagramCase('plain');
    });

    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible({
      timeout: 20_000,
    });
    expect(
      await page.evaluate(() => (window as unknown as { offered: unknown[] }).offered),
    ).toEqual([]);
  });

  test('opens no other kind of connection from inside the frame', async ({
    page,
    context,
    baseURL,
  }) => {
    const outside = await recordOutside(context, originOf(baseURL));
    const harnessHost = new URL(originOf(baseURL)).host;
    page.on('websocket', (socket) => {
      if (new URL(socket.url()).host !== harnessHost) {
        outside.push({ url: socket.url(), type: 'websocket' });
      }
    });
    const inner = await liveFrame(page, 'plain');

    await inner.evaluate(() => {
      const remote = 'https://images.remote.example';
      const attempt = (call: () => unknown) => {
        try {
          const result = call();
          if (result instanceof Promise) {
            result.catch(() => undefined);
          }
        } catch {
          /* refused synchronously */
        }
      };
      attempt(() => fetch(`${remote}/fetch`));
      attempt(() => {
        const request = new XMLHttpRequest();
        request.open('GET', `${remote}/xhr`);
        request.send();
      });
      attempt(() => new WebSocket('wss://images.remote.example/socket'));
      attempt(() => navigator.sendBeacon(`${remote}/beacon`, 'x'));
      attempt(() => new EventSource(`${remote}/events`));
      attempt(() => new Worker(`${remote}/worker.js`));
      attempt(() => new Audio(`${remote}/sound.mp3`).play());
      attempt(() => {
        const child = document.createElement('iframe');
        child.src = `${remote}/child`;
        document.body.appendChild(child);
      });
      attempt(() => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = `${remote}/style.css`;
        document.head.appendChild(link);
      });
      attempt(() => {
        const style = document.createElement('style');
        style.textContent = `@font-face { font-family: probe; src: url(${remote}/font.woff2); } body { font-family: probe; }`;
        document.head.appendChild(style);
      });
      attempt(() => {
        const script = document.createElement('script');
        script.nonce = document.querySelector('script')?.nonce ?? '';
        script.src = `${remote}/script.js`;
        document.head.appendChild(script);
      });
    });
    await page.waitForTimeout(2000);
    await releaseRenders(page);

    expect(outside).toEqual([]);
    await expect(page.locator('section[data-case="plain"] img[src^="blob:"]')).toBeVisible({
      timeout: 20_000,
    });
  });

  test('a frame that never reports ready shows the diagram as its source with the reason', async ({
    page,
  }) => {
    await page.clock.install();
    /* Every frame's bootstrap is changed so it never sends its first message. */
    await page.addInitScript(() => {
      const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
      Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
        ...srcdoc,
        set(this: HTMLIFrameElement, value: string) {
          srcdoc.set!.call(
            this,
            value.replace("parent.postMessage({ type: 'booted' }", 'void ({ type: 0 }'),
          );
        },
      });
    });
    await openCases(page, []);
    await addCase(page, 'plain');
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(1);
    await page.clock.fastForward(29_000);
    const section = page.locator('section[data-case="plain"]');
    await expect(section.getByTestId('mermaid-not-drawn')).toHaveCount(0);

    await page.clock.fastForward(2_000);

    await expect(section.getByTestId('mermaid-not-drawn')).toHaveText(
      "The diagram renderer didn't start, so the diagram is shown as text.",
    );
    await expect(section.locator('[data-testid="mermaid-not-drawn"] + div pre')).toContainText(
      'flowchart TD',
    );
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0);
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

/**
 * The Console's default enforcing policy (`packages/api/src/security/csp.ts`) with web search left
 * on, and one nonce.
 */
const NONCE = 'ZGlhZ3JhbS1oYXJuZXNz';
const CONSOLE_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  `script-src 'nonce-${NONCE}' 'strict-dynamic' 'wasm-unsafe-eval' 'self'`,
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.google.com",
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

test.describe('frames at the cap', () => {
  test("a fifth message gets a new frame while four idle ones are alive, never another message's", async ({
    page,
  }) => {
    await holdRenders(page);
    await releaseRendersOnLoad(page);
    await openCases(page, []);
    const add = (message: string) =>
      page.evaluate(
        ([id, body, inMessage]) =>
          (
            window as unknown as {
              addDiagramText: (name: string, text: string, message: string) => void;
            }
          ).addDiagramText(id, body, inMessage),
        [
          `${message}0`,
          `flowchart TD\n  ${message}0Start --> ${message}0End`,
          `message-${message}`,
        ],
      );
    const drawn = (message: string) =>
      expect(page.locator(`section[data-case="${message}0"] img[src^="blob:"]`)).toBeVisible({
        timeout: 30_000,
      });
    for (const message of ['a', 'b', 'c', 'd']) {
      await add(message);
    }
    for (const message of ['a', 'b', 'c', 'd']) {
      await drawn(message);
    }
    /* Four frames are alive and idle (each goes 5 seconds after its answer). */
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(4);
    await add('e');
    await drawn('e');

    const textsPerPort = await page.evaluate(() => {
      const { renders } = (
        window as unknown as { renders: { renders: Array<{ port: MessagePort; text: string }> } }
      ).renders;
      const ports = new Map<MessagePort, string[]>();
      for (const { port, text } of renders) {
        ports.set(port, [...(ports.get(port) ?? []), text]);
      }
      return [...ports.values()];
    });
    const messagesPerPort = textsPerPort.map((texts) => [
      ...new Set(texts.map((text) => /TD\n {2}([a-e])0/.exec(text)?.[1])),
    ]);
    expect(messagesPerPort.every((messages) => messages.length === 1)).toBe(true);
    expect(messagesPerPort.flat().sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

test.describe('a frame in use for more than 30 seconds', () => {
  test('keeps drawing its message, with no ready timeout once it is ready', async ({ page }) => {
    await page.clock.install();
    await holdRenders(page);
    await releaseRendersOnLoad(page);
    await openCases(page, []);
    const add = (name: string) =>
      page.evaluate(
        ([id, body]) =>
          (
            window as unknown as {
              addDiagramText: (name: string, text: string, message: string) => void;
            }
          ).addDiagramText(id, body, 'message-long'),
        [name, `flowchart TD\n  ${name}Start --> ${name}End`],
      );
    const hold = () =>
      page.evaluate(() => {
        (window as unknown as { renders: { hold: boolean } }).renders.hold = true;
      });
    const section = (name: string) => page.locator(`section[data-case="${name}"]`);

    await add('l0');
    await expect(section('l0').locator('img[src^="blob:"]')).toBeVisible({ timeout: 30_000 });
    /* A render held keeps the frame busy, so it isn't removed while the clock moves on. */
    await hold();
    await add('l1');
    await page.waitForFunction(
      () => (window as unknown as { renders: { held: unknown[] } }).renders.held.length > 0,
    );
    await page.clock.fastForward(20_000);
    await releaseRenders(page);
    await expect(section('l1').locator('img[src^="blob:"]')).toBeVisible({ timeout: 30_000 });
    await hold();
    await add('l2');
    await page.waitForFunction(
      () => (window as unknown as { renders: { held: unknown[] } }).renders.held.length > 0,
    );
    /* The frame is now more than 30 seconds old; this diagram has waited 12. */
    await page.clock.fastForward(12_000);
    await releaseRenders(page);

    await expect(section('l2').locator('img[src^="blob:"]')).toBeVisible({ timeout: 30_000 });
    await expect(section('l2').getByTestId('mermaid-not-drawn')).toHaveCount(0);
  });
});

test.describe('a diagram outside a message', () => {
  test('gets a frame of its own, sent mermaid and that diagram only, and removed as soon as it answers', async ({
    page,
  }) => {
    await holdRenders(page);
    await releaseRendersOnLoad(page);
    await openCases(page, []);

    const svg = await page.evaluate(async () => {
      const frame = await import(/* @vite-ignore */ '/src/utils/diagram/frame.ts' as string);
      return frame.renderDiagramInFrame({
        id: 'panel',
        text: 'flowchart TD\n  P --> Q',
        config: { startOnLoad: false },
      });
    });

    expect(svg).toContain('<svg');
    /* Well inside the 5 seconds a message's frame stays. */
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 1_000 });
    /* Its empty last document is loaded and the frame removed; nothing else was sent to it. */
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(
        () => (window as unknown as { renders: { sent: string[] } }).renders.sent,
      ),
    ).toEqual(['load', 'render']);
  });
});

test.describe('a done frame', () => {
  test('loads its empty document before it is removed', async ({ page }) => {
    await page.addInitScript(() => {
      const state = { removedAfterLoads: [] as number[] };
      (window as unknown as { doneFrames: typeof state }).doneFrames = state;
      const loads = new WeakMap<HTMLIFrameElement, number>();
      const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
      Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
        ...descriptor,
        set(this: HTMLIFrameElement, value: string) {
          if (!loads.has(this)) {
            loads.set(this, 0);
            this.addEventListener('load', () => loads.set(this, (loads.get(this) ?? 0) + 1));
          }
          descriptor.set!.call(this, value);
        },
      });
      const remove = Element.prototype.remove;
      Element.prototype.remove = function (this: Element) {
        if (this instanceof HTMLIFrameElement && loads.has(this)) {
          state.removedAfterLoads.push(loads.get(this)!);
        }
        return remove.call(this);
      };
    });
    await openCases(page, []);
    await page.evaluate(async () => {
      const frame = await import(/* @vite-ignore */ '/src/utils/diagram/frame.ts' as string);
      await frame.renderDiagramInFrame({
        id: 'done',
        text: 'flowchart TD\n  A --> B',
        config: { startOnLoad: false },
      });
    });

    /* Its bootstrap document, then the empty one, before it leaves the page. */
    const removedAfterLoads = () =>
      page.evaluate(
        () =>
          (window as unknown as { doneFrames: { removedAfterLoads: number[] } }).doneFrames
            .removedAfterLoads,
      );
    await page.waitForFunction(
      () =>
        (window as unknown as { doneFrames: { removedAfterLoads: number[] } }).doneFrames
          .removedAfterLoads.length > 0,
    );
    expect(await removedAfterLoads()).toEqual([2]);
  });
});

test.describe('removed diagram frames', () => {
  test('are freed once the page collects garbage, so none stays in memory', async ({ page }) => {
    test.setTimeout(240_000);
    await openCases(page, []);
    const count = 12;
    for (let i = 0; i < count; i += 1) {
      await page.evaluate(
        ([name, text, message]) =>
          (
            window as unknown as {
              addDiagramText: (name: string, text: string, message: string) => void;
            }
          ).addDiagramText(name, text, message),
        [`g${i}`, `flowchart TD\n  G${i}a --> G${i}b`, `message-g${i}`],
      );
      await expect(page.locator(`section[data-case="g${i}"] img[src^="blob:"]`)).toBeVisible({
        timeout: 30_000,
      });
    }
    /* Each frame goes 5 seconds after its last answer. */
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 10_000 });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    for (let k = 0; k < 3; k += 1) {
      await cdp.send('HeapProfiler.collectGarbage');
      await page.waitForTimeout(300);
    }
    const { metrics } = (await cdp.send('Performance.getMetrics')) as {
      metrics: Array<{ name: string; value: number }>;
    };
    const frames = metrics.find((metric) => metric.name === 'Frames')?.value ?? Infinity;
    /* Chromium counts the page, each drawn SVG image (a document of its own) and each diagram
     * frame still in memory. */
    const images = await page.locator('img[src^="blob:"]').count();
    expect(images).toBe(count);
    expect(frames - 1 - images).toBe(0);
  });
});
