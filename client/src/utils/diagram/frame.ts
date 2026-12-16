import type { MermaidConfig } from 'mermaid';
import { DiagramNotDrawnError } from './notDrawn';

/**
 * Mermaid runs in sandboxed frames of their own, and only the SVG text comes back. Whatever a
 * diagram asks for while mermaid lays it out (an image shape, an actor icon, a CSS resource, an
 * `<img>` in a label) is refused by the frame's own policy, so it never reaches the network,
 * whether or not the text check in `./sources` recognised it. The Console then shows the SVG as an
 * `<img>` of a `blob:` URL, where an SVG loads nothing at all.
 *
 * - `sandbox="allow-scripts"` and nothing else: the frame has an opaque origin, so it can't reach
 *   the Console's page, cookies or storage.
 * - Its CSP allows its own script by nonce, inline styles, and `data:` and `blob:` images and fonts;
 *   nothing else, so no `connect-src`. Once mermaid is in, the bootstrap adds `script-src 'none'`,
 *   so no further script runs or loads, whatever its nonce.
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
 *   dropped.
 * - A frame serves one scope: the diagrams of one assistant message, or a single diagram when the
 *   caller names no scope. It is removed 5 seconds after its last answer, or at once for a single
 *   diagram, so a frame only ever holds the text of its own message's diagrams. (A frame per
 *   diagram would add about 175 ms of main-thread work to every diagram, for mermaid's script.)
 *   At most `MAX_FRAMES` are alive at once.
 * - A frame that doesn't report ready within 30 seconds is dropped, and its diagrams fail with
 *   `DiagramNotDrawnError('renderer-unavailable')`, which the chat shows with the source.
 * - Frames sit in a shadow root, so a walk of `window.frames` doesn't find them, and a frame that is
 *   done is given an empty document before it is removed (see `framesParent`, `removeFrame`).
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
      /* mermaid is in: from here on no script runs or loads, whatever its nonce. */
      const lock = document.createElement('meta');
      lock.httpEquiv = 'Content-Security-Policy';
      lock.content = "script-src 'none'";
      document.head.appendChild(lock);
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

/**
 * How long a frame has to report ready, and then to answer each diagram. Mermaid's script (about
 * 3 MB) is parsed and run in well under a second; 30 seconds leaves room for a slow device.
 */
const RENDER_TIMEOUT_MS = 30_000;
/** How long a scoped frame stays after its last answer, for the rest of its message's diagrams. */
const IDLE_MS = 5_000;
/**
 * The most frames alive at once. Each holds its own copy of mermaid (about 5 MB of heap), so a
 * long conversation opened at once waits for a frame rather than making one per message.
 */
const MAX_FRAMES = 4;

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
  /** Resolves once the frame reports mermaid loaded. */
  ready: Promise<void>;
  pending: Map<number, Pending>;
  nextRequestId: number;
  /** `load` events seen. The first is the `srcdoc` document; any later one is a navigation. */
  loads: number;
  port: MessagePort | null;
  /** The scope the frame serves, or `undefined` for a single diagram. */
  scope: string | undefined;
  /** Renders started on this frame and not yet finished. */
  active: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Removes the frame and settles whatever still waits on it, with this error. */
  dispose: (error?: Error) => void;
}

/** Live frames by scope. A frame is only ever looked up by its own scope. */
const framesByScope = new Map<string, DiagramFrame>();
/** Every live frame, scoped or not. */
const liveFrames = new Set<DiagramFrame>();
/** Renders waiting for a frame to be removed, so they can make one. */
const waitingForFrame: Array<() => void> = [];

const resetError = () => new Error('The diagram renderer was reset');

let frameRoot: ShadowRoot | null = null;

/**
 * Frames sit in a shadow root, which `window.frames` doesn't list. Ariakit's global listeners walk
 * `window.frames` when a tooltip mounts and keep each child frame's window until the tooltip
 * unmounts; a removed frame they had found would keep its document, and its copy of mermaid, in
 * memory.
 */
function framesParent(): ShadowRoot {
  if (frameRoot == null || !frameRoot.host.isConnected) {
    const host = document.createElement('div');
    host.dataset.diagramFrames = 'true';
    document.body.appendChild(host);
    frameRoot = host.attachShadow({ mode: 'open' });
  }
  return frameRoot;
}

/** What a frame shows once it is done: no script, nothing to hold on to. */
const BLANK_DOCUMENT = '<!doctype html><title></title>';
/** How long a done frame waits for its empty document before it is removed anyway. */
const REMOVE_AFTER_MS = 2_000;

/**
 * Removes a done frame, after replacing its document with an empty one. Anything that still holds
 * the frame's window (in an engine that lists shadow-root frames) then holds an empty page rather
 * than mermaid. By then the page has closed the frame's port and stopped listening to it.
 */
function removeFrame(iframe: HTMLIFrameElement) {
  let removed = false;
  const remove = () => {
    if (!removed) {
      removed = true;
      clearTimeout(timer);
      iframe.remove();
    }
  };
  const timer = setTimeout(remove, REMOVE_AFTER_MS);
  iframe.addEventListener('load', remove, { once: true });
  iframe.srcdoc = BLANK_DOCUMENT;
}

function createFrame(scope: string | undefined): DiagramFrame {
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
    scope,
    active: 0,
    idleTimer: undefined,
    dispose: () => undefined,
  };

  frame.ready = new Promise<void>((resolve, reject) => {
    let handshaken = false;
    let disposed = false;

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

    frame.dispose = (error = resetError()) => {
      if (disposed) {
        return;
      }
      disposed = true;
      clearTimeout(frame.idleTimer);
      window.removeEventListener('message', onWindowMessage);
      if (frame.port) {
        frame.port.onmessage = null;
        frame.port.close();
      }
      frame.port = null;
      for (const request of frame.pending.values()) {
        clearTimeout(request.timer);
        request.reject(error);
      }
      frame.pending.clear();
      removeFrame(iframe);
      if (scope !== undefined && framesByScope.get(scope) === frame) {
        framesByScope.delete(scope);
      }
      liveFrames.delete(frame);
      waitingForFrame.shift()?.();
      reject(error);
    };
  });
  frame.ready.catch(() => undefined);

  /* A frame that never says it is ready is dropped; the diagrams waiting on it show as their source
   * with the reason, at once and with no retry. */
  const readyTimer = setTimeout(
    () => frame.dispose(new DiagramNotDrawnError('renderer-unavailable')),
    RENDER_TIMEOUT_MS,
  );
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
  framesParent().appendChild(iframe);
  liveFrames.add(frame);
  return frame;
}

/**
 * The live frame for this scope, or a new one; a frame of its own when there is no scope. With
 * `MAX_FRAMES` alive, an idle one is removed to make room, or the render waits for one to go. The
 * frame returned counts this render as active.
 */
async function frameFor(scope: string | undefined): Promise<DiagramFrame> {
  for (;;) {
    const existing = scope === undefined ? undefined : framesByScope.get(scope);
    if (existing && existing.iframe.isConnected && existing.loads <= 1) {
      clearTimeout(existing.idleTimer);
      existing.active += 1;
      return existing;
    }
    existing?.dispose();
    if (liveFrames.size < MAX_FRAMES) {
      break;
    }
    const idle = [...liveFrames].find((frame) => frame.active === 0);
    if (idle) {
      idle.dispose();
    } else {
      await new Promise<void>((resolve) => waitingForFrame.push(resolve));
    }
  }
  const frame = createFrame(scope);
  if (scope !== undefined) {
    framesByScope.set(scope, frame);
  }
  frame.active += 1;
  return frame;
}

/**
 * After an answer: a single-diagram frame goes now; a scoped one once it has been idle a while, or
 * at once when another render is waiting for room.
 */
function release(frame: DiagramFrame) {
  if (frame.active > 0) {
    return;
  }
  if (frame.scope === undefined || waitingForFrame.length > 0) {
    frame.dispose();
    return;
  }
  clearTimeout(frame.idleTimer);
  frame.idleTimer = setTimeout(() => frame.dispose(), IDLE_MS);
}

export interface FrameRenderRequest {
  /** The id mermaid gives the SVG. */
  id: string;
  text: string;
  config: MermaidConfig;
  /**
   * Diagrams with the same scope (the assistant message they are in) share a frame; with none, the
   * diagram gets a frame of its own.
   */
  scope?: string;
}

/** Validates and renders a diagram inside its scope's frame; resolves with mermaid's SVG text. */
export async function renderDiagramInFrame({ id, text, config, scope }: FrameRenderRequest) {
  const frame = await frameFor(scope);
  try {
    await frame.ready;
    const port = frame.port;
    if (frame.loads > 1 || port == null) {
      throw resetError();
    }
    const requestId = frame.nextRequestId++;
    return await new Promise<string>((resolve, reject) => {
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
  } finally {
    frame.active -= 1;
    release(frame);
  }
}
