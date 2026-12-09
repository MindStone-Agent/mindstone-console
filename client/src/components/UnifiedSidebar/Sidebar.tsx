import { memo, useLayoutEffect, useRef } from 'react';
import type { NavLink } from '~/common';
import SidePanelNav from '~/components/SidePanel/Nav';
import ExpandedPanel from './ExpandedPanel';
import { cn } from '~/utils';

function Sidebar({
  links,
  expanded,
  width,
  minWidth,
  maxWidth,
  onCollapse,
  onExpand,
  onLeaveInsights,
  onResizeStart,
  onResizeKeyboard,
}: {
  links: NavLink[];
  expanded: boolean;
  width: number;
  minWidth: number;
  maxWidth: number;
  onCollapse: () => void;
  onExpand: () => void;
  onLeaveInsights: () => void;
  onResizeStart: (e: React.MouseEvent) => void;
  onResizeKeyboard: (direction: 'shrink' | 'grow') => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  /** Whether focus was last inside the panel. Making it inert can blur it to the body before this effect runs. */
  const focusInPanel = useRef(false);
  useLayoutEffect(() => {
    if (expanded) {
      return;
    }
    const active = document.activeElement;
    const lostFocus =
      (active != null && panelRef.current?.contains(active)) ||
      (focusInPanel.current && (active == null || active === document.body));
    focusInPanel.current = false;
    if (lostFocus) {
      /** Closed with focus inside, hand it to the rail toggle that reopens the panel, not the page body. */
      containerRef.current
        ?.querySelector<HTMLElement>('[data-testid="open-sidebar-button"]')
        ?.focus();
    }
  }, [expanded]);
  return (
    <>
      <div ref={containerRef} className="flex h-full w-full overflow-hidden">
        <ExpandedPanel
          links={links}
          expanded={expanded}
          onCollapse={onCollapse}
          onExpand={onExpand}
          onLeaveInsights={onLeaveInsights}
        />
        <nav
          ref={panelRef}
          onFocus={() => {
            focusInPanel.current = true;
          }}
          onBlur={(e) => {
            /** A blur to nowhere (null) is what inert does; keep the flag so the effect can hand focus on. */
            if (e.relatedTarget != null && !e.currentTarget.contains(e.relatedTarget as Node)) {
              focusInPanel.current = false;
            }
          }}
          className={cn(
            /** The resize separator to the right is transparent until hovered, so
             *  the panel has no resting right edge. That is deliberate in the
             *  standard themes, where `surface-primary-alt` carries the boundary
             *  on its own; in high contrast both sides are the same pure white or
             *  pure black, so the edge has to be drawn. */
            'min-h-0 flex-1 overflow-hidden bg-surface-primary-alt high-contrast:border-r high-contrast:border-border-light',
            expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          style={{ transition: expanded ? 'opacity 200ms ease 80ms' : 'opacity 150ms ease' }}
          aria-hidden={!expanded}
          /** Closed, the panel is squeezed under the page, invisible and click-through, but its links stayed in the
           *  tab order (and aria-hidden over focusable content). Inert takes them out, as the phone drawer does. */
          inert={!expanded ? '' : undefined}
        >
          <SidePanelNav links={links} />
        </nav>
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={Math.round(width)}
        aria-valuemin={Math.round(minWidth)}
        aria-valuemax={Math.round(maxWidth)}
        tabIndex={expanded ? 0 : -1}
        className={cn(
          'absolute right-0 top-0 z-10 h-full w-1 cursor-col-resize transition-colors hover:bg-border-medium active:bg-border-heavy',
          expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        style={{ transition: expanded ? 'opacity 200ms ease 80ms' : 'opacity 150ms ease' }}
        onMouseDown={onResizeStart}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            onResizeKeyboard('shrink');
          } else if (e.key === 'ArrowRight') {
            onResizeKeyboard('grow');
          }
        }}
      />
    </>
  );
}

export default memo(Sidebar);
