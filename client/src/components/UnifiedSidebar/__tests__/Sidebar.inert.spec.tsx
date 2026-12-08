import { render, screen } from '@testing-library/react';
import Sidebar from '../Sidebar';

jest.mock('../ExpandedPanel', () => ({
  __esModule: true,
  default: () => (
    <div data-testid="rail">
      <button type="button" data-testid="open-sidebar-button" aria-label="Open sidebar" />
    </div>
  ),
}));
jest.mock('~/components/SidePanel/Nav', () => ({
  __esModule: true,
  default: () => <a href="/mindstone/documents" data-testid="panel-link" aria-label="link" />,
}));

const sidebar = (expanded: boolean) => (
  <Sidebar
    links={[]}
    expanded={expanded}
    width={320}
    minWidth={240}
    maxWidth={480}
    onCollapse={jest.fn()}
    onExpand={jest.fn()}
    onLeaveInsights={jest.fn()}
    onResizeStart={jest.fn()}
    onResizeKeyboard={jest.fn()}
  />
);
const renderSidebar = (expanded: boolean) => render(sidebar(expanded));

/**
 * A closed sidebar panel is squeezed under the page: invisible and click-through. Its links must not stay in the tab
 * order either (console #155: the journey's click on a closed panel's Knowledge base link timed out behind the page).
 */
describe('Sidebar panel when closed (console #155)', () => {
  it('is inert, so nothing in it can be focused or clicked', () => {
    renderSidebar(false);
    const panel = screen.getByTestId('panel-link').closest('nav');
    expect(panel).toHaveAttribute('inert');
    expect(panel).toHaveAttribute('aria-hidden', 'true');
  });

  it('open, it is not inert', () => {
    renderSidebar(true);
    const panel = screen.getByTestId('panel-link').closest('nav');
    expect(panel).not.toHaveAttribute('inert');
  });

  it('closing it with focus inside hands focus to the rail toggle, not the page body', () => {
    const { rerender } = renderSidebar(true);
    screen.getByTestId('panel-link').focus();
    expect(screen.getByTestId('panel-link')).toHaveFocus();
    rerender(sidebar(false));
    expect(screen.getByTestId('open-sidebar-button')).toHaveFocus();
  });

  it('closing it when inert has already blurred the link to the body still hands focus to the toggle', () => {
    const { rerender } = renderSidebar(true);
    screen.getByTestId('panel-link').focus();
    (document.activeElement as HTMLElement).blur();
    rerender(sidebar(false));
    expect(screen.getByTestId('open-sidebar-button')).toHaveFocus();
  });

  it('closing it with focus elsewhere leaves focus where it is', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    const { rerender } = renderSidebar(true);
    outside.focus();
    rerender(sidebar(false));
    expect(outside).toHaveFocus();
    outside.remove();
  });
});
