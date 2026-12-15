import React from 'react';
import mermaid from 'mermaid';
import { SWRConfig } from 'swr';
import { ThemeContext } from '@librechat/client';
import { renderHook, waitFor } from '@testing-library/react';
import { MERMAID_LOCKS, isRemoteDiagramSourcesError } from '~/utils/diagram/sources';
import { recordRequests } from 'test/requests';
import useMermaid from '../useMermaid';

/**
 * mermaid's layout can't run in jsdom, so `render` is a stand-in that requests every address in
 * the diagram the way mermaid's layout requests image shapes, actor icons and CSS resources. The
 * request log then shows whether the hook let mermaid near a diagram at all.
 */
jest.mock('mermaid', () => ({
  __esModule: true,
  default: {
    parse: jest.fn(),
    initialize: jest.fn(),
    render: jest.fn(async (_id: string, text: string) => {
      for (const match of text.matchAll(/(?:https?:)?\/\/[^\s"')]+/g)) {
        new globalThis.Image().src = match[0];
      }
      return { svg: '<svg id="d"><g></g></svg>' };
    }),
  },
}));

const mermaidMock = mermaid as unknown as {
  parse: jest.Mock;
  initialize: jest.Mock;
  render: jest.Mock;
};

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
    <ThemeContext.Provider
      value={
        {
          theme: 'system',
          setTheme: () => undefined,
          resolvedMode: 'light',
          highContrast: false,
          setThemeRGB: () => undefined,
          setThemeDefinition: () => undefined,
          setThemeName: () => undefined,
          resetTheme: () => undefined,
        } as React.ContextType<typeof ThemeContext>
      }
    >
      {children}
    </ThemeContext.Provider>
  </SWRConfig>
);

const REMOTE = 'remote.example';
const DIAGRAMS: Array<[string, string]> = [
  ['an image shape', `flowchart TD\n  A@{ img: "https://${REMOTE}/shape.png", label: "x" }`],
  [
    'a sequence actor icon',
    `sequenceDiagram\n  participant A\n  properties A: {"icon": "https://${REMOTE}/icon.png"}`,
  ],
  [
    'a CSS url() in a classDef',
    `stateDiagram-v2\n  A --> B\n  classDef c fill:url(//${REMOTE}/fill.svg#g)\n  class A c`,
  ],
];

describe('useMermaid and diagrams that load from other hosts', () => {
  let recorder: ReturnType<typeof recordRequests>;

  beforeEach(() => {
    jest.clearAllMocks();
    mermaidMock.parse.mockResolvedValue(true);
    recorder = recordRequests();
  });

  afterEach(() => {
    recorder.stop();
  });

  it('has a render stand-in whose requests the recorder sees', async () => {
    await mermaidMock.render('probe', `flowchart TD\n  A@{ img: "https://${REMOTE}/probe.png" }`);

    expect(recorder.to(REMOTE)).toHaveLength(1);
  });

  it.each(DIAGRAMS)(
    'makes no request to the other host for %s, and never calls mermaid',
    async (_label, content) => {
      const { result } = renderHook(() => useMermaid({ content }), { wrapper });

      await waitFor(() => expect(result.current.error).toBeDefined());
      await recorder.flush();

      expect(recorder.to(REMOTE)).toEqual([]);
      expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true);
      expect(result.current.error).toHaveProperty('hosts', [REMOTE]);
      expect(mermaidMock.parse).not.toHaveBeenCalled();
      expect(mermaidMock.initialize).not.toHaveBeenCalled();
      expect(mermaidMock.render).not.toHaveBeenCalled();
    },
  );

  it('still draws a diagram whose link only names another host, without requesting it', async () => {
    const content = `flowchart TD\n  A --> B\n  click A href "https://docs.example.com" _blank`;
    const { result } = renderHook(() => useMermaid({ content }), { wrapper });

    await waitFor(() => expect(result.current.svg).toBeDefined());
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);
  });

  it("locks the label sanitizer, HTML labels and CSS options against the diagram's own directives", async () => {
    const { result } = renderHook(
      () =>
        useMermaid({
          content: 'flowchart TD\n  A --> B',
          config: { htmlLabels: true, secure: [], dompurifyConfig: {} },
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.svg).toBeDefined());
    const [config] = mermaidMock.initialize.mock.calls[0];
    expect(config.htmlLabels).toBe(false);
    expect(config.secure).toEqual(MERMAID_LOCKS.secure);
    expect(config.dompurifyConfig).toEqual(MERMAID_LOCKS.dompurifyConfig);
    expect(config.securityLevel).toBe('strict');
  });

  it('reports the refusal rather than showing the last diagram it drew', async () => {
    let content = 'flowchart TD\n  A --> B';
    const { result, rerender } = renderHook(() => useMermaid({ content }), { wrapper });
    await waitFor(() => expect(result.current.svg).toBeDefined());

    content = `flowchart TD\n  A@{ img: "https://${REMOTE}/late.png" }`;
    rerender();

    await waitFor(() => expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true));
    expect(result.current.svg).toBeUndefined();
    expect(recorder.to(REMOTE)).toEqual([]);
  });
});
