import { isDiagramNotDrawnError } from '../notDrawn';
import { renderDiagramInFrame } from '../frame';

/** The diagram frames in the page; they sit in a shadow root of their own. */
const liveIframes = (): HTMLIFrameElement[] =>
  Array.from(
    document
      .querySelector('[data-diagram-frames]')
      ?.shadowRoot?.querySelectorAll<HTMLIFrameElement>('iframe[data-diagram-frame]') ?? [],
  );

/** A frame that is done gets an empty document, and is removed within 2 seconds. */
const REMOVAL_MS = 2_000;

/* jsdom runs no script in a `srcdoc` frame, so a frame made here never reports in. */
describe('a frame that never reports ready', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('is removed after 30 seconds, and its diagram fails with the renderer-unavailable reason', async () => {
    jest.useFakeTimers();
    const outcome = renderDiagramInFrame({
      id: 'd1',
      text: 'flowchart TD\n  A --> B',
      config: {},
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(liveIframes()).toHaveLength(1);

    jest.advanceTimersByTime(29_999);
    expect(liveIframes()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    const error = await Promise.race([outcome, Promise.resolve('still waiting')]);

    expect(isDiagramNotDrawnError(error)).toBe(true);
    expect((error as { reason?: string }).reason).toBe('renderer-unavailable');
    await jest.advanceTimersByTimeAsync(REMOVAL_MS);
    expect(liveIframes()).toHaveLength(0);
  });

  it('is given an empty document before it is removed', async () => {
    jest.useFakeTimers();
    const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
    const documents: string[] = [];
    const spy = jest
      .spyOn(HTMLIFrameElement.prototype, 'srcdoc', 'set')
      .mockImplementation(function (this: HTMLIFrameElement, value: string) {
        documents.push(value);
        srcdoc.set!.call(this, value);
      });
    try {
      const outcome = renderDiagramInFrame({
        id: 'd1',
        text: 'flowchart TD\n  A --> B',
        config: {},
      });
      outcome.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(30_000 + REMOVAL_MS);
    } finally {
      spy.mockRestore();
    }

    expect(documents).toHaveLength(2);
    expect(documents[0]).toContain('<script');
    expect(documents[1]).toBe('<!doctype html><title></title>');
    expect(liveIframes()).toHaveLength(0);
  });

  it("gives each message's diagrams a frame of their own", async () => {
    jest.useFakeTimers();
    const renders = [
      renderDiagramInFrame({ id: 'a1', text: 'flowchart TD\n  A --> B', config: {}, scope: 'm1' }),
      renderDiagramInFrame({ id: 'a2', text: 'flowchart TD\n  C --> D', config: {}, scope: 'm1' }),
      renderDiagramInFrame({ id: 'b1', text: 'flowchart TD\n  E --> F', config: {}, scope: 'm2' }),
    ];
    renders.forEach((render) => render.catch(() => undefined));

    expect(liveIframes()).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(30_000 + REMOVAL_MS);
    await Promise.allSettled(renders);
    expect(liveIframes()).toHaveLength(0);
  });

  it('keeps at most four frames alive, and makes the next when one goes', async () => {
    jest.useFakeTimers();
    const renders = Array.from({ length: 6 }, (_, i) =>
      renderDiagramInFrame({ id: `d${i}`, text: 'flowchart TD\n  A --> B', config: {} }),
    );
    renders.forEach((render) => render.catch(() => undefined));
    await Promise.resolve();

    expect(liveIframes()).toHaveLength(4);
    await jest.advanceTimersByTimeAsync(30_000 + REMOVAL_MS);
    expect(liveIframes()).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(30_000);
    await Promise.allSettled(renders);
    expect(liveIframes()).toHaveLength(0);
  });

  it('gives a diagram with no scope a frame of its own', async () => {
    jest.useFakeTimers();
    const first = renderDiagramInFrame({ id: 'd1', text: 'flowchart TD\n  A --> B', config: {} });
    const second = renderDiagramInFrame({ id: 'd2', text: 'flowchart TD\n  C --> D', config: {} });
    first.catch(() => undefined);
    second.catch(() => undefined);

    expect(liveIframes()).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(30_000 + REMOVAL_MS);
    await Promise.allSettled([first, second]);
    expect(liveIframes()).toHaveLength(0);
  });

  it('is given an empty document when it is dropped for loading a second one', async () => {
    jest.useFakeTimers();
    const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
    const documents: string[] = [];
    const spy = jest
      .spyOn(HTMLIFrameElement.prototype, 'srcdoc', 'set')
      .mockImplementation(function (this: HTMLIFrameElement, value: string) {
        documents.push(value);
        srcdoc.set!.call(this, value);
      });
    try {
      const outcome = renderDiagramInFrame({
        id: 'd1',
        text: 'flowchart TD\n  A --> B',
        config: {},
      });
      outcome.catch(() => undefined);
      const [iframe] = liveIframes();
      /* Its own document, then another one: the frame navigated. */
      iframe.dispatchEvent(new Event('load'));
      iframe.dispatchEvent(new Event('load'));
      await jest.advanceTimersByTimeAsync(REMOVAL_MS);
    } finally {
      spy.mockRestore();
    }

    expect(documents).toHaveLength(2);
    expect(documents[1]).toBe('<!doctype html><title></title>');
    expect(liveIframes()).toHaveLength(0);
  });

  it('puts its frames in a shadow root, which window.frames does not list', () => {
    jest.useFakeTimers();
    const render = renderDiagramInFrame({ id: 'd1', text: 'flowchart TD\n  A --> B', config: {} });
    render.catch(() => undefined);

    expect(liveIframes()).toHaveLength(1);
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    jest.advanceTimersByTime(30_000 + REMOVAL_MS);
  });
});
