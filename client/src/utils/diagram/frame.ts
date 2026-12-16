import type { MermaidConfig } from 'mermaid';

/**
 * Mermaid runs in a sandboxed frame of its own, and only the SVG text comes back. Whatever a
 * diagram asks for while mermaid lays it out (an image shape, an actor icon, a CSS resource, an
 * `<img>` in a label) is refused by the frame's own policy, so it never reaches the network,
 * whether or not the text check in `./sources` recognised it. The Console then shows the SVG as an
 * `<img>` of a `blob:` URL, where an SVG loads nothing at all.
 *
 * - `sandbox="allow-scripts"` and nothing else: the frame has an opaque origin, so it can't reach
 *   the Console's page, cookies or storage.
 * - Its CSP allows its own script by nonce, inline styles, and `data:` and `blob:` images and fonts;
 *   nothing else, so no other host and no `connect-src`.
 * - mermaid arrives by `postMessage` and runs as a nonced inline script. A script from the
 *   Console's origin would be a cross-origin request from the frame, which the Console's
 *   `Cross-Origin-Resource-Policy: same-origin` refuses.
 * - A `srcdoc` frame inherits the page's CSP as well, so when the Console sends one, the frame's
 *   scripts carry the page's nonce and both policies hold.
 * - The frame's own document makes a `MessageChannel` as it starts, keeps one end, and sends the
 *   other to the page with its first message. The page takes a port once, from the frame's window,
 *   and sends mermaid, diagrams and requests only over it. The end that answers stays in the
 *   document that made it: a document the frame navigates to, before or after that first message,
 *   doesn't hold it, and the page takes no second port. A frame that loads a second document is
 *   dropped, and the next diagram gets a new frame.
 */

export const FRAME_SANDBOX = 'allow-scripts';

export const frameContentSecurityPolicy = (nonce: string): string =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
  ].join('; ');

/**
 * Runs in the frame, as its document is parsed. It makes the channel, sends the page one end with
 * `booted`, and takes mermaid's source and every render request over the end it keeps.
 */
const BOOTSTRAP = `(() => {
  const nonce = document.currentScript.nonce;
  const channel = new MessageChannel();
  const port = channel.port1;
  let queue = Promise.resolve();
  const clearDiagram = (id) => {
    for (const prefix of ['', 'd', 'i']) {
      document.getElementById(prefix + id)?.remove();
    }
  };
  const render = (data) => async () => {
    try {
      await window.mermaid.parse(data.text);
      window.mermaid.initialize(data.config);
      const result = await window.mermaid.render(data.id, data.text);
      port.postMessage({ type: 'result', requestId: data.requestId, svg: result.svg });
    } catch (error) {
      port.postMessage({
        type: 'result',
        requestId: data.requestId,
        error: String((error && error.message) || error || 'Invalid mermaid syntax'),
      });
    } finally {
      clearDiagram(data.id);
    }
  };
  port.onmessage = (event) => {
    const data = event.data;
    if (data && data.type === 'load') {
      if (!window.mermaid && typeof data.source === 'string') {
        const script = document.createElement('script');
        script.nonce = nonce;
        script.textContent = data.source;
        document.head.appendChild(script);
      }
      port.postMessage({ type: window.mermaid ? 'ready' : 'failed' });
    } else if (data && data.type === 'render') {
      queue = queue.then(render(data));
    }
  };
  parent.postMessage({ type: 'booted' }, '*', [channel.port2]);
})();`;

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export function frameDocument(nonce: string): string {
  const policy = escapeAttribute(frameContentSecurityPolicy(nonce));
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    `</head><body><script nonce="${escapeAttribute(nonce)}">${BOOTSTRAP}</script></body></html>`,
  ].join('');
}

/** The page's CSP nonce, when the Console sends a policy; the frame inherits that policy. */
function pageNonce(): string | undefined {
  const script = document.querySelector<HTMLScriptElement>('script[nonce]');
  return script?.nonce || undefined;
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

const RENDER_TIMEOUT_MS = 30_000;

type Pending = {
  resolve: (svg: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PortMessage =
  | { type: 'ready' }
  | { type: 'failed' }
  | { type: 'result'; requestId: number; svg?: unknown; error?: unknown };

interface DiagramFrame {
  iframe: HTMLIFrameElement;
  ready: Promise<void>;
  pending: Map<number, Pending>;
  nextRequestId: number;
  /** `load` events seen. The first is the `srcdoc` document; any later one is a navigation. */
  loads: number;
  port: MessagePort | null;
  dispose: () => void;
}

let current: DiagramFrame | null = null;

const resetError = () => new Error('The diagram renderer was reset');

function createFrame(): DiagramFrame {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', FRAME_SANDBOX);
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.setAttribute('title', 'diagram renderer');
  iframe.dataset.diagramFrame = 'true';
  iframe.style.cssText =
    'position:fixed;left:-20000px;top:0;width:1200px;height:800px;opacity:0;pointer-events:none;border:0';

  const frame: DiagramFrame = {
    iframe,
    ready: Promise.resolve(),
    pending: new Map<number, Pending>(),
    nextRequestId: 1,
    loads: 0,
    port: null,
    dispose: () => undefined,
  };

  frame.ready = new Promise<void>((resolve, reject) => {
    let handshaken = false;

    const onPortMessage = (event: MessageEvent<PortMessage>) => {
      const message = event.data;
      if (frame.loads > 1 || message == null) {
        return;
      }
      if (message.type === 'ready') {
        resolve();
      } else if (message.type === 'failed') {
        reject(new Error('Failed to load mermaid library'));
      } else if (message.type === 'result') {
        const request = frame.pending.get(message.requestId);
        const settled = typeof message.svg === 'string' || typeof message.error === 'string';
        if (!request || !settled) {
          return;
        }
        frame.pending.delete(message.requestId);
        clearTimeout(request.timer);
        if (typeof message.error === 'string') {
          request.reject(new Error(message.error));
        } else {
          request.resolve(message.svg as string);
        }
      }
    };

    /* The page takes one port: the first `booted`'s, from the frame's own window, before a second
     * load. The frame's document makes it as it is parsed, before anything can navigate it. */
    const onWindowMessage = (event: MessageEvent<{ type?: string } | null>) => {
      const port = event.ports[0];
      if (
        event.source !== iframe.contentWindow ||
        handshaken ||
        frame.loads > 1 ||
        event.data?.type !== 'booted' ||
        port == null
      ) {
        return;
      }
      handshaken = true;
      frame.port = port;
      port.onmessage = onPortMessage;
      import('mermaid/dist/mermaid.min.js?raw')
        .then(({ default: source }) => {
          if (frame.port === port) {
            port.postMessage({ type: 'load', source });
          }
        })
        .catch(reject);
    };
    window.addEventListener('message', onWindowMessage);

    frame.dispose = () => {
      window.removeEventListener('message', onWindowMessage);
      frame.port?.close();
      frame.port = null;
      for (const request of frame.pending.values()) {
        clearTimeout(request.timer);
        request.reject(resetError());
      }
      frame.pending.clear();
      iframe.remove();
      if (current === frame) {
        current = null;
      }
      reject(resetError());
    };
  });
  frame.ready.catch(() => undefined);

  /* A frame that never says it is ready is dropped, so the next diagram gets a new one. */
  const readyTimer = setTimeout(() => frame.dispose(), RENDER_TIMEOUT_MS);
  frame.ready.then(
    () => clearTimeout(readyTimer),
    () => clearTimeout(readyTimer),
  );

  /* A second load means the frame left its own document: drop it, and with it the port. */
  iframe.addEventListener('load', () => {
    frame.loads += 1;
    if (frame.loads > 1) {
      frame.dispose();
    }
  });

  iframe.srcdoc = frameDocument(pageNonce() ?? randomNonce());
  document.body.appendChild(iframe);
  return frame;
}

function diagramFrame(): DiagramFrame {
  if (current == null || !current.iframe.isConnected || current.loads > 1) {
    current?.dispose();
    current = createFrame();
  }
  return current;
}

export interface FrameRenderRequest {
  /** The id mermaid gives the SVG. */
  id: string;
  text: string;
  config: MermaidConfig;
}

/** Validates and renders a diagram inside the frame; resolves with mermaid's SVG text. */
export async function renderDiagramInFrame({ id, text, config }: FrameRenderRequest) {
  const frame = diagramFrame();
  await frame.ready;
  const port = frame.port;
  if (frame.loads > 1 || port == null) {
    throw resetError();
  }
  const requestId = frame.nextRequestId++;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      frame.pending.delete(requestId);
      reject(new Error('The diagram took too long to render'));
    }, RENDER_TIMEOUT_MS);
    frame.pending.set(requestId, { resolve, reject, timer });
    port.postMessage({
      type: 'render',
      requestId,
      id,
      text,
      config: JSON.parse(JSON.stringify(config)),
    });
  });
}
