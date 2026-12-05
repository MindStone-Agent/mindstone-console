import { act, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import type { NavigateFunction } from 'react-router-dom';
import MindStonePanelSync, { isMindStonePath } from '../PanelSync';
import { ActivePanelProvider, useActivePanel } from '~/Providers';

const LINKS = [{ id: 'conversations' }, { id: 'mindstone' }];

let navigate: NavigateFunction;
let panel: ReturnType<typeof useActivePanel>;
function Probe() {
  navigate = useNavigate();
  panel = useActivePanel();
  return null;
}

function renderAt(path: string, links = LINKS) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ActivePanelProvider>
        <MindStonePanelSync links={links} />
        <Probe />
      </ActivePanelProvider>
    </MemoryRouter>,
  );
}

describe('MindStone panel follows the MindStone pages (punch list #12)', () => {
  beforeEach(() => localStorage.clear());

  it('opens the MindStone panel on a MindStone page and goes back after', () => {
    renderAt('/c/new');
    expect(panel.active).toBe('conversations');
    act(() => navigate('/mindstone/approvals'));
    expect(panel.active).toBe('mindstone');
    act(() => navigate('/mindstone/memory'));
    expect(panel.active).toBe('mindstone');
    act(() => navigate('/c/new'));
    expect(panel.active).toBe('conversations');
  });

  it('opens it when the page is loaded straight from its address', () => {
    renderAt('/mindstone');
    expect(panel.active).toBe('mindstone');
  });

  it('goes back to the chats after a reload on a MindStone page', () => {
    // The MindStone panel was the open one when the page reloaded.
    localStorage.setItem('side:active-panel', 'mindstone');
    renderAt('/mindstone/approvals');
    expect(panel.active).toBe('mindstone');
    act(() => navigate('/c/new'));
    expect(panel.active).toBe('conversations');
  });

  it('keeps the MindStone panel when the admin opened it from a chat page', () => {
    renderAt('/c/new');
    act(() => panel.setActive('mindstone'));
    act(() => navigate('/mindstone/personas'));
    act(() => navigate('/c/new'));
    expect(panel.active).toBe('mindstone');
  });

  it('keeps a panel the admin picks while on a MindStone page', () => {
    renderAt('/mindstone/providers');
    act(() => panel.setActive('conversations'));
    act(() => navigate('/mindstone/mcp'));
    expect(panel.active).toBe('conversations');
    act(() => navigate('/c/new'));
    expect(panel.active).toBe('conversations');
  });

  it('does nothing for a user without the MindStone panel', () => {
    renderAt('/mindstone', [{ id: 'conversations' }]);
    expect(panel.active).toBe('conversations');
  });

  it('matches only MindStone paths', () => {
    expect(isMindStonePath('/mindstone')).toBe(true);
    expect(isMindStonePath('/mindstone/secrets')).toBe(true);
    expect(isMindStonePath('/mindstones')).toBe(false);
    expect(isMindStonePath('/c/mindstone')).toBe(false);
  });
});
