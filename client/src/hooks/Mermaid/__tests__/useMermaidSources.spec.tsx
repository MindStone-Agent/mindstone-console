import React from 'react';
import { SWRConfig } from 'swr';
import { ThemeContext } from '@librechat/client';
import { renderHook, waitFor } from '@testing-library/react';
import { isDiagramNotDrawnError } from '~/utils/diagram/notDrawn';
import { renderDiagramInFrame } from '~/utils/diagram/frame';
import { useDebouncedMermaid } from '../useDebouncedMermaid';
import * as sources from '~/utils/diagram/sources';
import { recordRequests } from 'test/requests';
import useMermaid from '../useMermaid';

const { MERMAID_LOCKS, isRemoteDiagramSourcesError } = sources;

/**
 * jsdom can't host the sandboxed frame mermaid runs in, so the frame is a stand-in that requests
 * every address in the diagram, as an unconfined renderer would. The request log then shows
 * whether the hook let a diagram reach the renderer at all. The frame itself is tested in
 * Chromium (`e2e/diagrams/`).
 */
jest.mock('~/utils/diagram/frame', () => ({
  renderDiagramInFrame: jest.fn(),
}));

const frameMock = renderDiagramInFrame as jest.Mock;

const themeValue = {
  theme: 'system',
  setTheme: () => undefined,
  resolvedMode: 'light',
  highContrast: false,
  setThemeRGB: () => undefined,
  setThemeDefinition: () => undefined,
  setThemeName: () => undefined,
  resetTheme: () => undefined,
} as React.ContextType<typeof ThemeContext>;

/** The hook's own SWR options apply: only a fresh cache is supplied. */
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map() }}>
    <ThemeContext.Provider value={themeValue}>{children}</ThemeContext.Provider>
  </SWRConfig>
);

const REMOTE = 'remote.example';
const R = `https://${REMOTE}`;

/** Forms the check reads, and forms an earlier version of it missed. */
const DIAGRAMS: Array<[string, string]> = [
  ['an image shape', `flowchart TD\n  A@{ img: "${R}/shape.png", label: "x" }`],
  [
    'a sequence actor icon',
    `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/icon.png"}`,
  ],
  [
    'a CSS url() in a classDef',
    `stateDiagram-v2\n  A --> B\n  classDef c fill:url(//${REMOTE}/fill.svg#g)\n  class A c`,
  ],
  [
    'an actor icon ended by ;',
    `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/semi.png"};\n  A->>A: hi`,
  ],
  [
    'an actor icon ended by #',
    `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/hash.png"} #c\n  A->>A: hi`,
  ],
  [
    'an actor icon with a statement after ;',
    `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/semi2.png"}; A->>A: hi`,
  ],
  [
    'lines ended by a lone CR',
    `sequenceDiagram\r  participant A\r  properties A: {"icon": "${R}/cr.png"}\r  A->>A: hi`,
  ],
  [
    'an image value on the next line',
    `flowchart TD\n  A@{\n    img:\n      "${R}/nextline.png"\n    label: x\n    h: 40\n  }`,
  ],
  [
    'an explicit ? img key',
    `flowchart TD\n  A@{\n    ? img\n    : ${R}/explicit.png\n    label: x\n    h: 40\n  }`,
  ],
  [
    'an image value behind a comment',
    `flowchart TD\n  A@{\n    img: #c\n      ${R}/comment.png\n    label: x\n    h: 40\n  }`,
  ],
  [
    'a quoted url() with ) inside',
    `stateDiagram-v2\n  A --> B\n  classDef c background-image:url('${R}/q)x.png')\n  class A c`,
  ],
];

describe('useMermaid and diagrams that load from other hosts', () => {
  let recorder: ReturnType<typeof recordRequests>;

  beforeEach(() => {
    frameMock.mockReset();
    frameMock.mockImplementation(async ({ text }: { text: string }) => {
      for (const match of text.matchAll(/(?:https?:)?\/\/[^\s"')]+/g)) {
        new Image().src = match[0];
      }
      return '<svg id="d"><g></g></svg>';
    });
    recorder = recordRequests();
  });

  afterEach(() => {
    recorder.stop();
    jest.restoreAllMocks();
  });

  it('has a renderer stand-in whose requests the recorder sees', async () => {
    await frameMock({
      id: 'probe',
      text: `flowchart TD\n  A@{ img: "${R}/probe.png" }`,
      config: {},
    });

    expect(recorder.to(REMOTE)).toHaveLength(1);
  });

  it.each(DIAGRAMS)(
    'makes no request to the other host for %s, and never renders it',
    async (_label, content) => {
      const { result } = renderHook(() => useMermaid({ content }), { wrapper });

      await waitFor(() => expect(result.current.error).toBeDefined());
      await recorder.flush();

      expect(recorder.to(REMOTE)).toEqual([]);
      expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true);
      expect(frameMock).not.toHaveBeenCalled();
    },
  );

  it('names the host when it can read it', async () => {
    const { result } = renderHook(() => useMermaid({ content: DIAGRAMS[0][1] }), { wrapper });

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error).toHaveProperty('hosts', [REMOTE]);
  });

  it('still draws a diagram whose link only names another host, without requesting it', async () => {
    const content = 'flowchart TD\n  A --> B\n  click A href "https://docs.example.com" _blank';
    const { result } = renderHook(() => useMermaid({ content }), { wrapper });

    await waitFor(() => expect(result.current.svg).toBeDefined());
    expect(frameMock).toHaveBeenCalledTimes(1);
  });

  it("sends the renderer the locks, whatever the caller's config says", async () => {
    const { result } = renderHook(
      () =>
        useMermaid({
          content: 'flowchart TD\n  A --> B',
          config: { htmlLabels: true, secure: [], dompurifyConfig: {} },
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.svg).toBeDefined());
    const { config } = frameMock.mock.calls[0][0];
    expect(config.htmlLabels).toBe(false);
    expect(config.secure).toEqual(MERMAID_LOCKS.secure);
    expect(config.dompurifyConfig).toEqual(MERMAID_LOCKS.dompurifyConfig);
    expect(config.securityLevel).toBe('strict');
  });

  it('reports the refusal rather than showing the last diagram it drew', async () => {
    let content = 'flowchart TD\n  A --> B';
    const { result, rerender } = renderHook(() => useMermaid({ content }), { wrapper });
    await waitFor(() => expect(result.current.svg).toBeDefined());

    content = `flowchart TD\n  A@{ img: "${R}/late.png" }`;
    rerender();

    await waitFor(() => expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true));
    expect(result.current.svg).toBeUndefined();
    expect(recorder.to(REMOTE)).toEqual([]);
  });

  it('surfaces a refusal through the debounced hook the diagram component uses, at once', async () => {
    const { result } = renderHook(() => useDebouncedMermaid({ content: DIAGRAMS[3][1] }), {
      wrapper,
    });

    await waitFor(() => expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true), {
      timeout: 1500,
    });
    expect(result.current.isLoading).toBe(false);
  });

  it('shows a refusal at once and never asks again, with the production retry settings', async () => {
    const check = jest.spyOn(sources, 'findRemoteDiagramSources');
    const { result } = renderHook(() => useMermaid({ content: DIAGRAMS[3][1] }), { wrapper });

    await waitFor(() => expect(isRemoteDiagramSourcesError(result.current.error)).toBe(true), {
      timeout: 500,
    });
    /* SWR's first retry would come within 0.5 to 3 seconds of the error. */
    await new Promise((resolve) => setTimeout(resolve, 3500));

    expect(check).toHaveBeenCalledTimes(1);
    expect(frameMock).not.toHaveBeenCalled();
  }, 10_000);

  const TOO_LARGE_SVG = `<svg id="d">${' '.repeat(5_000_001)}</svg>`;

  it.each([
    [
      'naming more than 200 addresses',
      'too-many-sources',
      'flowchart TD\n  A --> B\n' +
        Array.from(
          { length: 201 },
          (_, i) => `  classDef c${i} fill:url(/images/p${i}.svg)\n`,
        ).join(''),
    ],
    [
      'longer than 50,000 characters',
      'too-large',
      `flowchart TD\n  A --> B\n  %% ${'ab '.repeat(17_000)}`,
    ],
  ])(
    'shows a diagram %s as its source with the reason, at once, without rendering it',
    async (_label, reason, content) => {
      const { result } = renderHook(() => useDebouncedMermaid({ content }), { wrapper });

      await waitFor(() => expect(isDiagramNotDrawnError(result.current.error)).toBe(true), {
        timeout: 1500,
      });
      expect((result.current.error as { reason?: string }).reason).toBe(reason);
      expect(frameMock).not.toHaveBeenCalled();
    },
  );

  it('reports a diagram too large to draw rather than showing the last diagram it drew', async () => {
    let content = 'flowchart TD\n  A --> B';
    const { result, rerender } = renderHook(() => useMermaid({ content }), { wrapper });
    await waitFor(() => expect(result.current.svg).toBeDefined());

    frameMock.mockResolvedValue(TOO_LARGE_SVG);
    content = 'flowchart TD\n  A --> C';
    rerender();

    await waitFor(() => expect(isDiagramNotDrawnError(result.current.error)).toBe(true));
    expect(result.current.svg).toBeUndefined();
  });

  it('shows a diagram too large to draw at once, through the debounced hook, and never asks again', async () => {
    frameMock.mockResolvedValue(TOO_LARGE_SVG);
    const { result } = renderHook(
      () => useDebouncedMermaid({ content: 'flowchart TD\n  A --> B' }),
      {
        wrapper,
      },
    );

    await waitFor(() => expect(isDiagramNotDrawnError(result.current.error)).toBe(true), {
      timeout: 1500,
    });
    expect(result.current.isLoading).toBe(false);
    /* SWR's first retry would come within 0.5 to 3 seconds of the error. */
    await new Promise((resolve) => setTimeout(resolve, 3500));

    expect(frameMock).toHaveBeenCalledTimes(1);
  }, 10_000);
});
