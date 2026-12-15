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

/** Runs in the frame: loads mermaid from the source it is sent, then renders one diagram at a time. */
const BOOTSTRAP = `(() => {
  const nonce = document.currentScript.nonce;
  const send = (message) => parent.postMessage(message, '*');
  let queue = Promise.resolve();
  const clearDiagram = (id) => {
    for (const prefix of ['', 'd', 'i']) {
      document.getElementById(prefix + id)?.remove();
    }
  };
  addEventListener('message', (event) => {
    if (event.source !== parent || !event.data) {
      return;
    }
    const data = event.data;
    if (data.type === 'load' && typeof data.source === 'string' && !window.mermaid) {
      const script = document.createElement('script');
      script.nonce = nonce;
      script.textContent = data.source;
      document.head.appendChild(script);
      send({ type: window.mermaid ? 'ready' : 'failed' });
      return;
    }
    if (data.type !== 'render') {
      return;
    }
    queue = queue.then(async () => {
      try {
        await window.mermaid.parse(data.text);
        window.mermaid.initialize(data.config);
        const result = await window.mermaid.render(data.id, data.text);
        send({ type: 'result', requestId: data.requestId, svg: result.svg });
      } catch (error) {
        send({
          type: 'result',
          requestId: data.requestId,
          error: String((error && error.message) || error || 'Invalid mermaid syntax'),
        });
      } finally {
        clearDiagram(data.id);
      }
    });
  });
  send({ type: 'booted' });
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

type FrameMessage =
  | { type: 'booted' }
  | { type: 'ready' }
  | { type: 'failed' }
  | { type: 'result'; requestId: number; svg?: string; error?: string };

interface DiagramFrame {
  iframe: HTMLIFrameElement;
  ready: Promise<void>;
  pending: Map<number, Pending>;
  nextRequestId: number;
}

let current: DiagramFrame | null = null;

function createFrame(): DiagramFrame {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', FRAME_SANDBOX);
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.setAttribute('title', 'diagram renderer');
  iframe.dataset.diagramFrame = 'true';
  iframe.style.cssText =
    'position:fixed;left:-20000px;top:0;width:1200px;height:800px;opacity:0;pointer-events:none;border:0';

  const pending = new Map<number, Pending>();
  const ready = new Promise<void>((resolve, reject) => {
    const onMessage = (event: MessageEvent<FrameMessage>) => {
      if (event.source !== iframe.contentWindow || event.data == null) {
        return;
      }
      const message = event.data;
      if (message.type === 'booted') {
        import('mermaid/dist/mermaid.min.js?raw')
          .then(({ default: source }) =>
            iframe.contentWindow?.postMessage({ type: 'load', source }, '*'),
          )
          .catch(reject);
      } else if (message.type === 'ready') {
        resolve();
      } else if (message.type === 'failed') {
        reject(new Error('Failed to load mermaid library'));
      } else if (message.type === 'result') {
        const request = pending.get(message.requestId);
        if (!request) {
          return;
        }
        pending.delete(message.requestId);
        clearTimeout(request.timer);
        if (message.error != null) {
          request.reject(new Error(message.error));
        } else {
          request.resolve(message.svg ?? '');
        }
      }
    };
    window.addEventListener('message', onMessage);
  });

  iframe.srcdoc = frameDocument(pageNonce() ?? randomNonce());
  document.body.appendChild(iframe);
  return { iframe, ready, pending, nextRequestId: 1 };
}

function diagramFrame(): DiagramFrame {
  if (current == null || !current.iframe.isConnected) {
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
  const requestId = frame.nextRequestId++;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      frame.pending.delete(requestId);
      reject(new Error('The diagram took too long to render'));
    }, RENDER_TIMEOUT_MS);
    frame.pending.set(requestId, { resolve, reject, timer });
    frame.iframe.contentWindow?.postMessage(
      { type: 'render', requestId, id, text, config: JSON.parse(JSON.stringify(config)) },
      '*',
    );
  });
}
