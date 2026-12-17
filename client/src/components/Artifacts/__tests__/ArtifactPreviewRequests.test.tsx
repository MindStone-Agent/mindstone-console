import React from 'react';
import { webcrypto } from 'node:crypto';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import type { ArtifactsContextValue } from '~/Providers';
import {
  ShareContext,
  MessageContext,
  EditorProvider,
  ArtifactProvider,
  CodeBlockProvider,
  ArtifactsProvider,
} from '~/Providers';
import { startupConfigKey, sharedStartupConfigKey } from '~/data-provider/Endpoints/queries';
import { ShareArtifactsContainer } from '~/components/Share/ShareArtifacts';
import Markdown from '~/components/Chat/Messages/Content/Markdown';
import { recordRequests } from 'test/requests';
import Artifacts from '../Artifacts';
import store from '~/store';

/**
 * The requests a reply with an artifact makes, in chat and in a shared link, with the real
 * directive parser, artifact rows, panel, Run card and Sandpack client. Sandpack builds its iframe
 * in the page, so the bundler address it would load is in the request log; jsdom loads none of it.
 *
 * jsdom lacks three things Sandpack's client touches: `crypto.subtle` (it hashes an id),
 * `MessageChannel` (the static client talks to its relay frame), and an iframe window to navigate
 * to about:blank when the preview unmounts. The stand-ins below only make those calls succeed.
 */
const STATIC_BUNDLER = 'preview.sandpack-static-server.codesandbox.io';
const RUNTIME_BUNDLER = '2-19-8-sandpack.codesandbox.io';
/** The static client loads each preview from `<id>-` prefixed onto the configured host. */
const isStaticBundlerHost = (host: string) =>
  host.endsWith(STATIC_BUNDLER) && /^[a-z0-9]+-$/.test(host.slice(0, -STATIC_BUNDLER.length));
const SOURCE_HOSTS = ['cdn.example.org', 'img.example.net', 'api.example.com'];
/**
 * The panel shows the Code tab while a reply streams, and the code editor there (Monaco, through
 * @monaco-editor/react's default loader) loads its own scripts from this CDN. No artifact code goes
 * with them, but it is a request to another host before Run; the tests name it rather than hide it.
 */
const isCodeEditorScript = (url: string) =>
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/monaco-editor@[\d.]+\/min\/vs\//.test(url);

const htmlArtifact = (title: string, body: string) =>
  [
    `:::artifact{identifier="${title.toLowerCase().replace(/\s+/g, '-')}" type="text/html" title="${title}"}`,
    '```html',
    '<script src="https://cdn.example.org/lib.js"></script>',
    '<img src="https://img.example.net/hero.png?session=abc">',
    body,
    '```',
    ':::',
  ].join('\n');

const reactArtifact = (title: string) =>
  [
    `:::artifact{identifier="${title.toLowerCase().replace(/\s+/g, '-')}" type="application/vnd.react" title="${title}"}`,
    '```tsx',
    "fetch('https://api.example.com/v1/data');",
    'export default function App() { return <img src="https://img.example.net/a.png" />; }',
    '```',
    ':::',
  ].join('\n');

type Reply = { messageId: string; text: string };

function Reply({ reply }: { reply: Reply }) {
  return (
    <MessageContext.Provider value={{ messageId: reply.messageId, isExpanded: true }}>
      <ArtifactProvider>
        <CodeBlockProvider>
          <Markdown content={reply.text} isLatestMessage={false} />
        </CodeBlockProvider>
      </ArtifactProvider>
    </MessageContext.Provider>
  );
}

/** Opens the panel under the same condition `Presentation` does. */
function ChatPanel() {
  const artifacts = useRecoilValue(store.artifactsState);
  const visible = useRecoilValue(store.artifactsVisibility);
  const currentId = useRecoilValue(store.currentArtifactId);
  if (!visible || currentId == null || Object.keys(artifacts ?? {}).length === 0) {
    return null;
  }
  return (
    <EditorProvider>
      <Artifacts />
    </EditorProvider>
  );
}

function newQueryClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(startupConfigKey(false), {});
  client.setQueryData(sharedStartupConfigKey('share-1'), {});
  return client;
}

function renderChat(replies: Reply[], context: ArtifactsContextValue) {
  const client = newQueryClient();
  const tree = (rs: Reply[], ctx: ArtifactsContextValue) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/c/conv-1']}>
        <RecoilRoot>
          {rs.map((reply) => (
            <Reply key={reply.messageId} reply={reply} />
          ))}
          <ArtifactsProvider value={ctx}>
            <ChatPanel />
          </ArtifactsProvider>
        </RecoilRoot>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree(replies, context));
  return { rerender: (rs: Reply[], ctx: ArtifactsContextValue) => view.rerender(tree(rs, ctx)) };
}

function renderShare(reply: Reply) {
  const messages = [
    { messageId: 'user-1', text: 'Make me a landing page', isCreatedByUser: true },
    { messageId: reply.messageId, text: reply.text, isCreatedByUser: false },
  ] as TMessage[];
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={['/share/share-1']}>
        <RecoilRoot>
          <ShareContext.Provider value={{ isSharedConvo: true, shareId: 'share-1' }}>
            <ShareArtifactsContainer
              messages={messages}
              conversationId="conv-1"
              mainContent={<Reply reply={reply} />}
            />
          </ShareContext.Provider>
        </RecoilRoot>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const idle = (latestMessageId: string, latestMessageText = ''): ArtifactsContextValue => ({
  isSubmitting: false,
  latestMessageId,
  latestMessageText,
  conversationId: 'conv-1',
});

const sleep = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe('requests an artifact preview makes', () => {
  let recorder: ReturnType<typeof recordRequests>;
  const originalSubtle = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
  const originalMessageChannel = globalThis.MessageChannel;
  const contentWindow = Object.getOwnPropertyDescriptor(
    HTMLIFrameElement.prototype,
    'contentWindow',
  );

  /** Every request that leaves the install. */
  const remote = () =>
    recorder.all().filter((request) => new URL(request.url).origin !== window.location.origin);
  const hostsOf = (requests: { url: string }[]) => requests.map((r) => new URL(r.url).host);
  /* Waits and checks through `expect`, so a broken rule fails on an assertion (which
   * scripts/image-loading-mutation.mjs requires), not on a missing element. */
  const panelOpen = async () => {
    await waitFor(() => expect(document.getElementById('artifact-viewer')).not.toBeNull());
    await sleep(50);
  };
  const cardText = () => screen.queryByTestId('artifact-run-card')?.textContent ?? '';

  beforeAll(() => {
    Object.defineProperty(globalThis.crypto, 'subtle', {
      configurable: true,
      value: webcrypto.subtle,
    });
    globalThis.MessageChannel = class {
      port1 = { postMessage: () => undefined, close: () => undefined, onmessage: null };
      port2 = { postMessage: () => undefined, close: () => undefined, onmessage: null };
    } as unknown as typeof MessageChannel;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get: () => ({ location: { replace: () => undefined }, postMessage: () => undefined }),
    });
  });

  afterAll(() => {
    if (originalSubtle) {
      Object.defineProperty(globalThis.crypto, 'subtle', originalSubtle);
    }
    globalThis.MessageChannel = originalMessageChannel;
    if (contentWindow) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', contentWindow);
    }
  });

  beforeEach(() => {
    /* Sandpack's static client appends a hidden relay frame to the body and leaves it there
     * after the preview unmounts, so one test's frame would still be in the next test's page. */
    document.querySelectorAll('iframe').forEach((frame) => frame.remove());
    recorder = recordRequests();
  });

  afterEach(() => {
    recorder.stop();
  });

  it('records the bundler frame Sandpack builds, so an empty log before Run means something', async () => {
    const user = userEvent.setup();
    renderChat([{ messageId: 'msg-1', text: reactArtifact('Dashboard') }], idle('msg-1'));
    await user.click(await screen.findByRole('button', { name: /Dashboard/ }));
    await user.click(await screen.findByRole('button', { name: 'Run preview' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await recorder.flush();

    expect(remote()).toEqual([{ kind: 'element', url: `https://${RUNTIME_BUNDLER}/` }]);
  });

  it('(c) makes no remote request when the panel is first opened, and only the bundler request after Run', async () => {
    const user = userEvent.setup();
    renderChat(
      [
        {
          messageId: 'msg-1',
          text: `Here it is:\n\n${htmlArtifact('Landing page', '<h1>Hi</h1>')}`,
        },
      ],
      idle('msg-1'),
    );
    const row = await screen.findByRole('button', { name: /Landing page/ });
    await recorder.flush();
    expect(remote()).toEqual([]);

    await user.click(row);
    await panelOpen();
    await recorder.flush();
    expect(remote()).toEqual([]);
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.queryByTestId('artifact-run-bundler')?.textContent).toBe(
      `The preview's code is sent to ${STATIC_BUNDLER} to build.`,
    );

    await user.click(screen.getByRole('button', { name: 'Run preview' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await recorder.flush();

    const after = remote();
    expect(after.length).toBeGreaterThan(0);
    expect(hostsOf(after).every(isStaticBundlerHost)).toBe(true);
    expect(hostsOf(after)).not.toEqual(expect.arrayContaining([expect.stringMatching(/example/)]));
  });

  it('(a) makes no request to the bundler or the artifact hosts when a new artifact streams in after the panel was opened once', async () => {
    const user = userEvent.setup();
    const first: Reply = { messageId: 'msg-1', text: reactArtifact('Dashboard') };
    const view = renderChat([first], idle('msg-1'));
    await user.click(await screen.findByRole('button', { name: /Dashboard/ }));
    await panelOpen();

    const full = `Updated:\n\n${htmlArtifact('Landing page', '<h1>Streamed</h1>')}`;
    const cuts = [40, 120, 200, full.length - 4, full.length];
    for (const cut of cuts) {
      const text = full.slice(0, cut);
      view.rerender([first, { messageId: 'msg-2', text }], {
        ...idle('msg-2', text),
        isSubmitting: true,
      });
      await sleep(40);
    }
    view.rerender([first, { messageId: 'msg-2', text: full }], idle('msg-2', full));
    await sleep(80);
    await recorder.flush();

    const before = remote();
    expect(hostsOf(before).filter(isStaticBundlerHost)).toEqual([]);
    expect(hostsOf(before)).not.toContain(RUNTIME_BUNDLER);
    expect(hostsOf(before).filter((host) => SOURCE_HOSTS.includes(host))).toEqual([]);
    expect(document.querySelector('iframe')).toBeNull();
    expect(before.filter((request) => !isCodeEditorScript(request.url))).toEqual([]);
    expect(cardText()).toContain('<h1>Streamed</h1>');

    await user.click(screen.getByRole('button', { name: 'Run preview' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await recorder.flush();
    const added = remote().slice(before.length);
    expect(added.length).toBeGreaterThan(0);
    expect(hostsOf(added).every(isStaticBundlerHost)).toBe(true);
  });

  it('(a) does not carry a Run to an artifact that streams in after it', async () => {
    const user = userEvent.setup();
    const first: Reply = { messageId: 'msg-1', text: reactArtifact('Dashboard') };
    const view = renderChat([first], idle('msg-1'));
    await user.click(await screen.findByRole('button', { name: /Dashboard/ }));
    await user.click(await screen.findByRole('button', { name: 'Run preview' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await recorder.flush();
    const ran = remote().length;

    const full = htmlArtifact('Landing page', '<h1>Next</h1>');
    view.rerender([first, { messageId: 'msg-2', text: full.slice(0, 150) }], {
      ...idle('msg-2', full.slice(0, 150)),
      isSubmitting: true,
    });
    await sleep(40);
    view.rerender([first, { messageId: 'msg-2', text: full }], {
      ...idle('msg-2', full),
      isSubmitting: true,
    });
    await sleep(40);
    view.rerender([first, { messageId: 'msg-2', text: full }], idle('msg-2', full));
    await sleep(80);
    await recorder.flush();

    expect(
      remote()
        .slice(ran)
        .filter((request) => !isCodeEditorScript(request.url)),
    ).toEqual([]);
    expect(document.querySelector('iframe')).toBeNull();
    expect(cardText()).toContain('<h1>Next</h1>');
  });

  it('(b) opens no panel and makes no remote request on a shared link until a row is clicked and Run', async () => {
    const user = userEvent.setup();
    renderShare({ messageId: 'msg-1', text: htmlArtifact('Landing page', '<h1>Shared</h1>') });
    const row = await screen.findByRole('button', { name: /Landing page/ });
    await sleep(50);
    await recorder.flush();

    expect(screen.queryByTestId('artifact-run-card')).toBeNull();
    expect(document.getElementById('artifact-viewer')).toBeNull();
    expect(remote()).toEqual([]);

    await user.click(row);
    await panelOpen();
    await recorder.flush();
    expect(remote()).toEqual([]);
    expect(screen.queryByLabelText('Code')?.textContent).toContain('<h1>Shared</h1>');

    /* The shared panel sits in react-resizable-panels, whose capturing pointerdown listener
     * cancels every pointerdown in jsdom (no element has a box there, so each one lands on the
     * resize handle), and user-event then sends no click. The button's own click is sent here. */
    fireEvent.click(screen.getByRole('button', { name: 'Run preview' }));
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await recorder.flush();
    const after = remote();
    expect(after.length).toBeGreaterThan(0);
    expect(hostsOf(after).every(isStaticBundlerHost)).toBe(true);
  });
});
