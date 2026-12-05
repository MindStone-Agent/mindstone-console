/**
 * Keeps the sidebar on the MindStone panel while a MindStone page is open
 * (punch list #12): opening /mindstone/* selects the panel, which marks the
 * current page, and leaving those pages goes back to the panel that was open
 * before (the chats, after a reload on a MindStone page), unless the admin
 * picked another one in the meantime. It only picks
 * the panel; whether the sidebar is open stays the admin's choice.
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { DEFAULT_PANEL, useActivePanel } from '~/Providers';

export const MINDSTONE_PANEL = 'mindstone';

export function isMindStonePath(pathname: string): boolean {
  return pathname === '/mindstone' || pathname.startsWith('/mindstone/');
}

export default function MindStonePanelSync({ links }: { links: { id: string }[] }) {
  const { pathname } = useLocation();
  const { active, setActive } = useActivePanel();
  const hasPanel = links.some((link) => link.id === MINDSTONE_PANEL);
  const onPage = hasPanel && isMindStonePath(pathname);
  /** The panel to go back to when the admin leaves the MindStone pages. */
  const previous = useRef<string | null>(null);
  /** Whether this sidebar has shown a page outside MindStone since it mounted. */
  const seenOtherPage = useRef(false);

  useEffect(() => {
    if (onPage) {
      if (previous.current === null) {
        /**
         * Opened from another panel: go back to it. Already on the MindStone
         * panel: keep it if the admin opened it from a chat page; after a
         * reload or a link straight to a MindStone page there is nothing to
         * go back to, so the chats are next.
         */
        if (active !== MINDSTONE_PANEL) {
          previous.current = active;
        } else {
          previous.current = seenOtherPage.current ? MINDSTONE_PANEL : DEFAULT_PANEL;
        }
      }
      if (active !== MINDSTONE_PANEL) {
        setActive(MINDSTONE_PANEL);
      }
      return;
    }
    if (previous.current !== null) {
      if (active === MINDSTONE_PANEL && previous.current !== MINDSTONE_PANEL) {
        setActive(previous.current);
      }
      previous.current = null;
    }
    // `active` is read, not watched: a panel the admin picks on a MindStone page stays picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onPage, setActive]);

  useEffect(() => {
    if (!isMindStonePath(pathname)) {
      seenOtherPage.current = true;
    }
  }, [pathname]);

  return null;
}
