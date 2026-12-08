import { render, screen } from '@testing-library/react';
import Sidebar from '../Sidebar';

jest.mock('../ExpandedPanel', () => ({
  __esModule: true,
  default: () => <div data-testid="rail" />,
}));
jest.mock('~/components/SidePanel/Nav', () => ({
  __esModule: true,
  default: () => (
    <a href="/mindstone/documents" data-testid="panel-link">
      Knowledge base
    </a>
  ),
}));

const renderSidebar = (expanded: boolean) =>
  render(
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
    />,
  );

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
});
