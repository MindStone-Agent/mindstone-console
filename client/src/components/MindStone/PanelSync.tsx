/**
 * Keeps the sidebar on the MindStone panel while a MindStone page is open
 * (punch list #12): opening /mindstone/* selects the panel, which marks the
 * current page, and leaving those pages goes back to the panel that was open
 * before, unless the admin picked another one in the meantime. It only picks
 * the panel; whether the sidebar is open stays the admin's choice.
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useActivePanel } from '~/Providers';

export const MINDSTONE_PANEL = 'mindstone';

export function isMindStonePath(pathname: string): boolean {
  return pathname === '/mindstone' || pathname.startsWith('/mindstone/');
}

export default function MindStonePanelSync({ links }: { links: { id: string }[] }) {
  const { pathname } = useLocation();
  const { active, setActive } = useActivePanel();
  const hasPanel = links.some((link) => link.id === MINDSTONE_PANEL);
  const onPage = hasPanel && isMindStonePath(pathname);
  /** The panel to go back to, while this component is the one that left it. */
  const previous = useRef<string | null>(null);

  useEffect(() => {
    if (onPage) {
      if (active !== MINDSTONE_PANEL) {
        previous.current = active;
        setActive(MINDSTONE_PANEL);
      }
      return;
    }
    if (previous.current !== null) {
      if (active === MINDSTONE_PANEL) {
        setActive(previous.current);
      }
      previous.current = null;
    }
    // `active` is read, not watched: a panel the admin picks on a MindStone page stays picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onPage, setActive]);

  return null;
}
