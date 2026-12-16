import { isDiagramNotDrawnError } from '../notDrawn';
import { renderDiagramInFrame } from '../frame';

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
    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(1);

    jest.advanceTimersByTime(29_999);
    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    const error = await Promise.race([outcome, Promise.resolve('still waiting')]);

    expect(isDiagramNotDrawnError(error)).toBe(true);
    expect((error as { reason?: string }).reason).toBe('renderer-unavailable');
    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(0);
  });

  it("gives each message's diagrams a frame of their own", async () => {
    jest.useFakeTimers();
    const renders = [
      renderDiagramInFrame({ id: 'a1', text: 'flowchart TD\n  A --> B', config: {}, scope: 'm1' }),
      renderDiagramInFrame({ id: 'a2', text: 'flowchart TD\n  C --> D', config: {}, scope: 'm1' }),
      renderDiagramInFrame({ id: 'b1', text: 'flowchart TD\n  E --> F', config: {}, scope: 'm2' }),
    ];
    renders.forEach((render) => render.catch(() => undefined));

    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(2);
    jest.advanceTimersByTime(30_000);
    await Promise.allSettled(renders);
    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(0);
  });

  it('keeps at most four frames alive, and makes the next when one goes', async () => {
    jest.useFakeTimers();
    const renders = Array.from({ length: 6 }, (_, i) =>
      renderDiagramInFrame({ id: `d${i}`, text: 'flowchart TD\n  A --> B', config: {} }),
    );
    renders.forEach((render) => render.catch(() => undefined));
    const frames = () => document.querySelectorAll('iframe[data-diagram-frame]').length;
    await Promise.resolve();

    expect(frames()).toBe(4);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(frames()).toBe(2);
    await jest.advanceTimersByTimeAsync(30_000);
    await Promise.allSettled(renders);
    expect(frames()).toBe(0);
  });

  it('gives a diagram with no scope a frame of its own', async () => {
    jest.useFakeTimers();
    const first = renderDiagramInFrame({ id: 'd1', text: 'flowchart TD\n  A --> B', config: {} });
    const second = renderDiagramInFrame({ id: 'd2', text: 'flowchart TD\n  C --> D', config: {} });
    first.catch(() => undefined);
    second.catch(() => undefined);

    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(2);
    jest.advanceTimersByTime(30_000);
    await Promise.allSettled([first, second]);
    expect(document.querySelectorAll('iframe[data-diagram-frame]')).toHaveLength(0);
  });
});
