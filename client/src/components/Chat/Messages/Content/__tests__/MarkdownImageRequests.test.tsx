import React from 'react';
import { RecoilRoot } from 'recoil';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { render, screen, act } from '@testing-library/react';
import { ArtifactProvider, CodeBlockProvider } from '~/Providers';
import Markdown from '../Markdown';

type RequestKind = 'element' | 'image' | 'fetch' | 'xhr' | 'window-open' | 'navigation';
type RecordedRequest = { kind: RequestKind; url: string };

/** Attributes the browser fetches as soon as the element is in the document. */
const FETCHING_ATTRIBUTES: Record<string, string[]> = {
  img: ['src', 'srcset'],
  source: ['src', 'srcset'],
  video: ['src', 'poster'],
  audio: ['src'],
  iframe: ['src'],
  embed: ['src'],
  object: ['data'],
  input: ['src'],
  image: ['href', 'xlink:href'],
  link: ['href'],
};

/**
 * Records every request the rendered page would make: resources the DOM asks for (an element
 * with a fetching attribute, or a `url(...)` in an inline style), `Image().src` assignments,
 * `fetch`, XHR, `window.open`, and the navigation a link's activation starts. jsdom performs
 * none of these, so the recorder stands in for the browser's network layer and blocks them.
 */
function recordRequests() {
  const requests: RecordedRequest[] = [];
  const seen = new WeakMap<Element, Set<string>>();
  const add = (kind: RequestKind, url: string) => {
    requests.push({ kind, url: new URL(url, window.location.href).href });
  };

  const inspect = (element: Element) => {
    const attributes = FETCHING_ATTRIBUTES[element.localName] ?? [];
    const keys = seen.get(element) ?? new Set<string>();
    seen.set(element, keys);
    const values = attributes
      .map((name) => element.getAttribute(name))
      .filter((value): value is string => !!value);
    const style = element.getAttribute('style') ?? '';
    for (const match of style.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      values.push(match[1]);
    }
    for (const value of values) {
      const urls =
        element.localName === 'img' || element.localName === 'source'
          ? value.split(',').map((candidate) => candidate.trim().split(/\s+/)[0])
          : [value];
      for (const url of urls) {
        if (url && !keys.has(url)) {
          keys.add(url);
          add('element', url);
        }
      }
    }
  };
  const inspectTree = (root: Node) => {
    if (root instanceof Element) {
      inspect(root);
      root.querySelectorAll('*').forEach(inspect);
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'attributes') {
        inspect(mutation.target as Element);
      }
      mutation.addedNodes.forEach(inspectTree);
    }
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true });

  const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    get(this: HTMLImageElement) {
      return srcDescriptor?.get?.call(this);
    },
    set(this: HTMLImageElement, value: string) {
      if (!this.isConnected) {
        add('image', value);
      }
      srcDescriptor?.set?.call(this, value);
    },
  });

  const originalFetch = window.fetch;
  const recordingFetch = (input: RequestInfo | URL): Promise<Response> => {
    add('fetch', input instanceof Request ? input.url : String(input));
    return Promise.reject(new Error('blocked by the request recorder'));
  };
  window.fetch = Object.assign(recordingFetch, { preconnect: () => undefined });
  const xhrOpen = jest.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(function (
    _method: string,
    url: string | URL,
  ) {
    add('xhr', String(url));
  });
  const windowOpen = jest.spyOn(window, 'open').mockImplementation((url?: string | URL) => {
    if (url) {
      add('window-open', String(url));
    }
    return null;
  });
  /* Bubble phase on the document runs after React's own handlers on the root, so a handler that
   * cancels the click (and so the navigation) is honored. */
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.('a[href]');
    if (!event.defaultPrevented && anchor instanceof HTMLAnchorElement) {
      add('navigation', anchor.href);
      event.preventDefault();
    }
  };
  document.addEventListener('click', onClick);

  return {
    /** Lets the MutationObserver deliver what the last render changed. */
    flush: () => act(() => Promise.resolve()),
    to: (host: string) => requests.filter((request) => new URL(request.url).host === host),
    all: () => [...requests],
    stop: () => {
      observer.disconnect();
      if (srcDescriptor) {
        Object.defineProperty(HTMLImageElement.prototype, 'src', srcDescriptor);
      }
      window.fetch = originalFetch;
      xhrOpen.mockRestore();
      windowOpen.mockRestore();
      document.removeEventListener('click', onClick);
    },
  };
}

const renderReply = (content: string) =>
  render(
    <MemoryRouter>
      <RecoilRoot>
        <ArtifactProvider>
          <CodeBlockProvider>
            <Markdown content={content} isLatestMessage={false} />
          </CodeBlockProvider>
        </ArtifactProvider>
      </RecoilRoot>
    </MemoryRouter>,
  );

const REMOTE_HOST = 'images.example.net';
const REPLY = [
  'Here is the chart you asked for:',
  '',
  `![Q3 revenue](https://${REMOTE_HOST}/charts/q3.png?session=abc123)`,
  '',
  'And the one already on this install: ![logo](/images/u/logo.png)',
].join('\n');

describe('requests a reply with an image makes', () => {
  let recorder: ReturnType<typeof recordRequests>;

  beforeEach(() => {
    recorder = recordRequests();
  });

  afterEach(() => {
    recorder.stop();
  });

  it('records every kind of request it claims to, so an empty log means something', async () => {
    render(<img src={`https://${REMOTE_HOST}/eager.png`} alt="" />);
    const probe = new Image();
    probe.src = `https://${REMOTE_HOST}/constructed.png`;
    await window.fetch(`https://${REMOTE_HOST}/fetched`).catch(() => undefined);
    window.open(`https://${REMOTE_HOST}/opened`);
    render(<a href={`https://${REMOTE_HOST}/clicked`} aria-label="probe link" />);
    await userEvent.setup().click(screen.getByRole('link', { name: 'probe link' }));
    await recorder.flush();

    /* Sorted: the observer delivers element requests after the synchronous ones. */
    expect(
      recorder
        .to(REMOTE_HOST)
        .map((request) => request.kind)
        .sort(),
    ).toEqual(['element', 'fetch', 'image', 'navigation', 'window-open']);
  });

  it('makes no request to the remote host before the click, and one after', async () => {
    const user = userEvent.setup();
    renderReply(REPLY);
    await recorder.flush();

    expect(recorder.to(REMOTE_HOST)).toEqual([]);
    expect(recorder.all()).toEqual([
      { kind: 'element', url: 'http://localhost:3080/images/u/logo.png' },
    ]);
    expect(screen.getByTestId('markdown-image-placeholder')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: /Image from images\.example\.net/ }));
    await recorder.flush();

    expect(recorder.to(REMOTE_HOST)).toEqual([
      {
        kind: 'navigation',
        url: `https://${REMOTE_HOST}/charts/q3.png?session=abc123`,
      },
    ]);
  });

  it('opens that one request in a new tab, with no referrer and no opener', async () => {
    renderReply(REPLY);
    const link = screen.getByRole('link', { name: /Image from images\.example\.net/ });

    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
  });
});
