/**
 * The Settings panel's scroll area, with a fade at the bottom while there is more below (console #169):
 * a card cut off at the panel's edge, such as Data & Privacy's Danger zone, read as the end of the
 * page. The fade is decorative (aria-hidden) and lets clicks through; it goes once the area is
 * scrolled to the end, or when everything fits. It doesn't animate, so there is no motion to reduce.
 * Also used by the Updates card's release notes (#178), with the fade in that box's own colour.
 */
import { useEffect, useState } from 'react';
import { twMerge } from 'tailwind-merge';
import type { HTMLAttributes, ReactNode } from 'react';

/** Whether an element has content below what it shows (a pixel of slack for rounding). */
export function hasMoreBelow(el: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>) {
  return el.scrollHeight - el.scrollTop - el.clientHeight > 1;
}

export default function ScrollCue({
  className,
  children,
  fadeClassName = 'from-surface-dialog',
  cueTestId = 'settings-scroll-cue',
  ...rest
}: {
  className?: string;
  children: ReactNode;
  /**
   * The fade's colour, the scroll area's own background, so it works in every theme and colour mode. Merged
   * with tailwind-merge (what `cn` uses, imported directly: `~/utils` loads far more than this needs), so a
   * class given here replaces the default it conflicts with (a height, a colour) instead of racing it.
   */
  fadeClassName?: string;
  cueTestId?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children'>) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    if (!el) {
      return;
    }
    const update = () => setMore(hasMoreBelow(el));
    update();
    el.addEventListener('scroll', update, { passive: true });
    // The content changes size when a tab, a search or an expanding control changes it.
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    resize?.observe(el);
    const observeChildren = () => {
      for (const child of Array.from(el.children)) {
        resize?.observe(child);
      }
    };
    observeChildren();
    const mutation =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            observeChildren();
            update();
          })
        : undefined;
    mutation?.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener('scroll', update);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [el]);

  return (
    // Scroll padding the height of the fade, so a control reached with Tab isn't left under it.
    <div {...rest} ref={setEl} className={twMerge('scroll-pb-10', className)}>
      {children}
      {more && (
        <div
          aria-hidden="true"
          data-testid={cueTestId}
          className={twMerge(
            'pointer-events-none sticky bottom-0 -mt-10 h-10 bg-gradient-to-t to-transparent',
            fadeClassName,
          )}
        />
      )}
    </div>
  );
}
