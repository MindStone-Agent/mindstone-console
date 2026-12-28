import React, { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { RecoilRoot, useSetRecoilState } from 'recoil';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TStartupConfig } from 'librechat-data-provider';
import type { ArtifactsContextValue } from '~/Providers';
import type { Artifact } from '~/common';
import { ArtifactsProvider, EditorProvider } from '~/Providers';
import { useCodeState } from '~/Providers/EditorContext';
import Artifacts from '../Artifacts';
import store from '~/store';

/**
 * The real panel, `useArtifacts`, tabs and Run card. Only Sandpack itself is replaced, by a
 * marker that says which artifact's code it was given (the request log in
 * ArtifactPreviewRequests.test.tsx runs the real one), the Monaco editor, which jsdom can't run,
 * and the download button, which needs the files API.
 */
const mockStartup: { config: Partial<TStartupConfig> | undefined } = { config: {} };

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartup.config }),
  useGetSharedStartupConfig: () => ({ data: mockStartup.config }),
}));

jest.mock('../ArtifactPreview', () => ({
  ArtifactPreview: ({
    files,
    fileKey,
  }: {
    files: Record<string, string | { code: string } | undefined>;
    fileKey: string;
  }) => {
    const file = files[fileKey];
    return <div data-testid="sandpack-preview">{typeof file === 'string' ? file : file?.code}</div>;
  },
}));

jest.mock('../ArtifactCodeEditor', () => ({ ArtifactCodeEditor: () => null }));
jest.mock('../DownloadArtifact', () => ({ __esModule: true, default: () => null }));

const html = (id: string, content: string, lastUpdateTime: number): Artifact => ({
  id,
  identifier: id,
  title: `${id}.html`,
  type: 'text/html',
  content,
  messageId: 'msg-1',
  index: 0,
  lastUpdateTime,
});

const react = (id: string, content: string, lastUpdateTime: number): Artifact => ({
  ...html(id, content, lastUpdateTime),
  title: id,
  type: 'application/vnd.react',
});

type Driver = {
  select: (id: string) => void;
  put: (artifact: Artifact) => void;
  edit: (code: string) => void;
};

function StateDriver({ driver }: { driver: Driver }) {
  const setArtifacts = useSetRecoilState(store.artifactsState);
  const setCurrentArtifactId = useSetRecoilState(store.currentArtifactId);
  const { setCurrentCode } = useCodeState();
  useEffect(() => {
    driver.edit = (code) => setCurrentCode(code);
    driver.select = (id) => setCurrentArtifactId(id);
    driver.put = (artifact) => setArtifacts((prev) => ({ ...prev, [artifact.id]: artifact }));
  }, [driver, setArtifacts, setCurrentArtifactId, setCurrentCode]);
  return null;
}

const idle: ArtifactsContextValue = {
  isSubmitting: false,
  latestMessageId: 'msg-1',
  latestMessageText: '',
  conversationId: 'conv-1',
};

function Panel({ context, driver }: { context: ArtifactsContextValue; driver: Driver }) {
  return (
    <ArtifactsProvider value={context}>
      <EditorProvider>
        <StateDriver driver={driver} />
        <Artifacts />
      </EditorProvider>
    </ArtifactsProvider>
  );
}

function renderPanel(artifacts: Artifact[], currentId: string) {
  const queryClient = new QueryClient();
  const driver: Driver = { select: () => undefined, put: () => undefined, edit: () => undefined };
  const tree = (context: ArtifactsContextValue) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/c/conv-1']}>
        <RecoilRoot
          initializeState={({ set }) => {
            set(store.artifactsState, Object.fromEntries(artifacts.map((a) => [a.id, a])));
            set(store.currentArtifactId, currentId);
            set(store.artifactsVisibility, true);
          }}
        >
          <Panel context={context} driver={driver} />
        </RecoilRoot>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree(idle));
  return {
    ...view,
    driver,
    update: (context: ArtifactsContextValue) => view.rerender(tree(context)),
  };
}

/**
 * Lookups go through `expect`, so a broken rule fails these tests on an assertion (which
 * scripts/image-loading-mutation.mjs requires) rather than on a missing element.
 */
const card = async () => {
  await waitFor(() => expect(screen.queryByTestId('artifact-run-card')).not.toBeNull());
  return screen.getByTestId('artifact-run-card');
};
const textOf = (testId: string) => screen.queryByTestId(testId)?.textContent ?? '';
const codeShown = () => screen.queryByLabelText('Code')?.textContent ?? '';
const runButton = () => screen.getByRole('button', { name: 'Run preview' });
const preview = () => screen.queryByTestId('sandpack-preview');
const sentTo = (host: string) => `The preview's code is sent to ${host} to build.`;

beforeEach(() => {
  mockStartup.config = {};
});

describe('the Run card', () => {
  it('shows the bundler host, the line saying the code is sent there, and the source hosts', async () => {
    const source = [
      "import Chart from 'chart.js';",
      "const KEY = 'https://cdn.example.org/lib/chart.js?key=abc123';",
      'export default () => <link href="https://bücher.example/fonts/a.css?session=s1" />;',
    ].join('\n');
    renderPanel([react('chart', source, 1)], 'chart');

    const shown = await card();
    expect(textOf('artifact-run-bundler')).toBe(sentTo('2-19-8-sandpack.codesandbox.io'));
    const hosts = textOf('artifact-run-hosts');
    expect(hosts).toMatch(/^It may also load from: /);
    expect(hosts).toContain('cdn.example.org');
    expect(hosts).toContain('xn--bcher-kva.example');
    expect(hosts).toContain('cdn.tailwindcss.com');
    expect(hosts).not.toMatch(/chart\.js|key=|abc123|bücher|fonts|session|\//);
    expect(shown).toHaveTextContent(
      "Read from the preview's text: it may miss sites or list ones that aren't contacted.",
    );
    expect(codeShown()).toContain('https://cdn.example.org/lib/chart.js?key=abc123');
    expect(preview()).toBeNull();
  });

  it('lists a host the code names without a scheme', async () => {
    renderPanel([html('page', '<img src="//relative.example/x.png?d=1">', 1)], 'page');

    await card();
    expect(textOf('artifact-run-hosts')).toContain('relative.example');
    expect(textOf('artifact-run-hosts')).not.toMatch(/x\.png|d=1/);
  });

  it("shows the editor's text, and the hosts in it, once the user has edited the code", async () => {
    const { driver } = renderPanel([html('page', '<p>own</p>', 1)], 'page');
    await card();

    act(() => driver.edit('<p>edited</p><img src="https://edited.example.net/x.png">'));
    await waitFor(() => expect(codeShown()).toContain('<p>edited</p>'));
    expect(textOf('artifact-run-hosts')).toContain('edited.example.net');
  });

  it('names the static preview host for an HTML artifact', async () => {
    renderPanel([html('page', '<h1>Hello</h1>', 1)], 'page');

    await card();
    expect(textOf('artifact-run-bundler')).toBe(
      sentTo('preview.sandpack-static-server.codesandbox.io'),
    );
  });

  it('shows a self-hosted bundler URL as its own host', async () => {
    mockStartup.config = {
      bundlerURL: 'https://bundler.internal.example:8443/sandpack/',
      staticBundlerURL: 'https://static.internal.example/',
    };
    const { driver } = renderPanel(
      [react('app', 'export default () => null;', 1), html('page', '<p>x</p>', 2)],
      'app',
    );

    await card();
    expect(textOf('artifact-run-bundler')).toBe(sentTo('bundler.internal.example:8443'));

    act(() => driver.select('page'));
    await waitFor(() =>
      expect(textOf('artifact-run-bundler')).toBe(sentTo('static.internal.example')),
    );
    expect(document.body.textContent).not.toContain('codesandbox.io');
  });

  it("waits for the install's settings before it says where the code goes or offers Run", async () => {
    mockStartup.config = undefined;
    renderPanel([html('page', '<p>x</p>', 1)], 'page');

    await card();
    expect(textOf('artifact-run-bundler')).toBe('Checking where this install builds previews...');
    expect(runButton()).toBeDisabled();
    expect(document.body.textContent).not.toContain('codesandbox.io');
  });
});

describe('Run', () => {
  it('mounts the preview for that artifact only', async () => {
    const user = userEvent.setup();
    const { driver } = renderPanel(
      [html('first', '<p>first</p>', 1), html('second', '<p>second</p>', 2)],
      'first',
    );
    await card();
    expect(preview()).toBeNull();

    await user.click(runButton());
    expect(preview()).toHaveTextContent('<p>first</p>');
    expect(screen.queryByTestId('artifact-run-card')).toBeNull();

    act(() => driver.select('second'));
    await waitFor(() => expect(codeShown()).toContain('<p>second</p>'));
    expect(preview()).toBeNull();

    act(() => driver.select('first'));
    await waitFor(() => expect(preview()).toHaveTextContent('<p>first</p>'));
  });

  it('is needed again for a new version of the same artifact', async () => {
    const user = userEvent.setup();
    const { driver } = renderPanel([html('page', '<p>v1</p>', 1)], 'page');
    await card();
    await user.click(runButton());
    expect(preview()).toHaveTextContent('<p>v1</p>');

    act(() => driver.put(html('page', '<p>v2 <img src="https://new.example.net/x.png"></p>', 2)));

    await waitFor(() => expect(codeShown()).toContain('<p>v2'));
    expect(preview()).toBeNull();
    expect(textOf('artifact-run-hosts')).toContain('new.example.net');

    await user.click(runButton());
    expect(preview()).toHaveTextContent('<p>v2');
  });

  it('is needed again when the content grows past the version that ran, or changes at the same length', async () => {
    const user = userEvent.setup();
    const { driver } = renderPanel([html('page', '<p>v1</p>', 1)], 'page');
    await card();
    await user.click(runButton());
    expect(preview()).toHaveTextContent('<p>v1</p>');

    act(() => driver.put(html('page', '<p>v1</p><img src="https://more.example.net/x.png">', 2)));
    await waitFor(() => expect(codeShown()).toContain('more.example.net'));
    expect(preview()).toBeNull();

    await user.click(runButton());
    expect(preview()).toHaveTextContent('more.example.net');
    act(() => driver.put(html('page', '<p>v2</p><img src="https://more.example.net/x.png">', 3)));
    await waitFor(() => expect(codeShown()).toContain('<p>v2</p>'));
    expect(preview()).toBeNull();
  });

  it('is not carried to an artifact that streams in while the panel is open', async () => {
    const user = userEvent.setup();
    const { driver, update } = renderPanel([html('first', '<p>first</p>', 1)], 'first');
    await card();
    await user.click(runButton());
    expect(preview()).toHaveTextContent('<p>first</p>');

    const streamed = { ...html('next', '<p>next</p>', 2), messageId: 'msg-2' };
    update({ ...idle, isSubmitting: true, latestMessageId: 'msg-2' });
    act(() => driver.put({ ...streamed, content: '<p>ne' }));
    act(() => driver.put(streamed));
    update({ ...idle, isSubmitting: false, latestMessageId: 'msg-2' });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

    expect(preview()).toBeNull();
    expect(codeShown()).toContain('<p>next</p>');
  });
});
