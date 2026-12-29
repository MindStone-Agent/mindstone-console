import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MindStoneSection, { MINDSTONE_PAGES } from '../MindStoneSection';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: mockSetSidebarOpen }));
let mockSmall = false;
jest.mock('@librechat/client', () => ({ useMediaQuery: () => mockSmall }));

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <MindStoneSection />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MindStone sidebar section (#53)', () => {
  afterEach(() => {
    mockSetSidebarOpen.mockReset();
    mockSmall = false;
  });

  it('links to every MindStone page, Memory included', () => {
    renderAt('/c/new');
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(MINDSTONE_PAGES.map((page) => page.to));
    expect(hrefs).toEqual(
      expect.arrayContaining([
        '/mindstone/personas',
        '/mindstone/agents',
        '/mindstone/skills',
        '/mindstone/documents',
        '/mindstone/memory',
        '/mindstone/approvals',
        '/mindstone/users',
        '/mindstone',
      ]),
    );
  });

  it('goes to the page on a click, from the chat page', () => {
    renderAt('/c/new');
    fireEvent.click(screen.getByTestId('mindstone-nav-personas'));
    expect(screen.getByTestId('where')).toHaveTextContent('/mindstone/personas');
  });

  it('lists Agents with Personas, Skills and Documents, and goes there on a click (#279)', () => {
    renderAt('/c/new');
    const links = screen.getAllByRole('link');
    expect(links.slice(0, 4).map((a) => a.getAttribute('href'))).toEqual([
      '/mindstone/personas',
      '/mindstone/agents',
      '/mindstone/skills',
      '/mindstone/documents',
    ]);
    const agents = screen.getByTestId('mindstone-nav-agents');
    expect(agents).toHaveTextContent('com_mindstone_agents_title');
    fireEvent.click(agents);
    expect(screen.getByTestId('where')).toHaveTextContent('/mindstone/agents');
    expect(agents).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByTestId('mindstone-nav-documents'));
    const documents = screen.getByTestId('mindstone-nav-documents');
    expect(documents).toHaveTextContent('com_mindstone_docs_title');
    expect(screen.getByTestId('where')).toHaveTextContent('/mindstone/documents');
    expect(documents).toHaveAttribute('aria-current', 'page');
  });

  it('marks the page you are on', () => {
    renderAt('/mindstone/memory');
    expect(screen.getByTestId('mindstone-nav-memory')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('mindstone-nav-skills')).not.toHaveAttribute('aria-current');
  });

  it('keeps the Agents link highlighted on an agent detail page, and not Settings (#203)', () => {
    renderAt('/mindstone/agents/research_bot');
    const agents = screen.getByTestId('mindstone-nav-agents');
    expect(agents).toHaveAttribute('aria-current', 'page');
    expect(agents.className).toContain('bg-surface-active-alt');
    expect(screen.getByTestId('mindstone-nav-mindstone')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('mindstone-nav-users')).not.toHaveAttribute('aria-current');
  });

  it('highlights Settings only on its own path, not on a MindStone page', () => {
    renderAt('/mindstone');
    expect(screen.getByTestId('mindstone-nav-mindstone')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('mindstone-nav-agents')).not.toHaveAttribute('aria-current');
  });

  it('closes the sidebar first on a phone, then goes', () => {
    mockSmall = true;
    renderAt('/c/new');
    fireEvent.click(screen.getByTestId('mindstone-nav-skills'));
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(false, expect.any(Function));
    const afterSlide = mockSetSidebarOpen.mock.calls[0][1] as () => void;
    act(() => afterSlide());
    expect(screen.getByTestId('where')).toHaveTextContent('/mindstone/skills');
  });

  it('leaves a modified click to the browser (a new tab)', () => {
    renderAt('/c/new');
    fireEvent.click(screen.getByTestId('mindstone-nav-skills'), { metaKey: true });
    expect(screen.getByTestId('where')).toHaveTextContent('/c/new');
  });
});
