import { act, render, screen } from '@testing-library/react';
import ScrollCue, { hasMoreBelow } from '../ScrollCue';

/** Gives the scroll area the sizes jsdom doesn't compute. */
function size(el: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: sizes.scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: sizes.clientHeight });
}

describe('Settings scroll cue (console #169)', () => {
  it('counts content below the visible part, with a pixel of slack', () => {
    expect(hasMoreBelow({ scrollHeight: 900, clientHeight: 500, scrollTop: 0 })).toBe(true);
    expect(hasMoreBelow({ scrollHeight: 900, clientHeight: 500, scrollTop: 398 })).toBe(true);
    expect(hasMoreBelow({ scrollHeight: 900, clientHeight: 500, scrollTop: 399 })).toBe(false);
    expect(hasMoreBelow({ scrollHeight: 900, clientHeight: 500, scrollTop: 400 })).toBe(false);
    expect(hasMoreBelow({ scrollHeight: 900, clientHeight: 500, scrollTop: 399.5 })).toBe(false);
    expect(hasMoreBelow({ scrollHeight: 500, clientHeight: 500, scrollTop: 0 })).toBe(false);
  });

  it('fades the bottom while there is more below, and not once scrolled to the end', () => {
    const { container } = render(
      <ScrollCue className="area">
        <p data-testid="tall-content" />
      </ScrollCue>,
    );
    const area = container.querySelector('.area') as HTMLElement;
    size(area, { scrollHeight: 900, clientHeight: 500 });
    act(() => {
      area.dispatchEvent(new Event('scroll'));
    });
    const cue = screen.getByTestId('settings-scroll-cue');
    expect(cue).toHaveAttribute('aria-hidden', 'true');
    expect(cue).toHaveClass('pointer-events-none', 'sticky', 'bottom-0');

    act(() => {
      area.scrollTop = 400;
      area.dispatchEvent(new Event('scroll'));
    });
    expect(screen.queryByTestId('settings-scroll-cue')).toBeNull();
  });

  it('shows no fade when everything fits', () => {
    const { container } = render(
      <ScrollCue className="area">
        <p data-testid="short-content" />
      </ScrollCue>,
    );
    const area = container.querySelector('.area') as HTMLElement;
    size(area, { scrollHeight: 300, clientHeight: 500 });
    act(() => {
      area.dispatchEvent(new Event('scroll'));
    });
    expect(screen.queryByTestId('settings-scroll-cue')).toBeNull();
  });

  it('takes its fade colour as an option, and a conflicting class replaces the default (#178)', () => {
    const { container } = render(
      <ScrollCue className="area" fadeClassName="h-6 from-surface-secondary" cueTestId="cue">
        <p />
      </ScrollCue>,
    );
    const area = container.querySelector('.area') as HTMLElement;
    size(area, { scrollHeight: 900, clientHeight: 500 });
    act(() => {
      area.dispatchEvent(new Event('scroll'));
    });
    const cue = screen.getByTestId('cue');
    expect(cue).toHaveClass('h-6', 'from-surface-secondary', 'sticky', 'bottom-0');
    expect(cue).not.toHaveClass('h-10');
  });

  it('keeps the Settings dialog default: its own colour and test id', () => {
    const { container } = render(
      <ScrollCue className="area">
        <p />
      </ScrollCue>,
    );
    const area = container.querySelector('.area') as HTMLElement;
    size(area, { scrollHeight: 900, clientHeight: 500 });
    act(() => {
      area.dispatchEvent(new Event('scroll'));
    });
    expect(screen.getByTestId('settings-scroll-cue')).toHaveClass('from-surface-dialog', 'h-10');
  });
});
