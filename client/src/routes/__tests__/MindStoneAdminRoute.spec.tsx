import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import MindStoneAdminRoute from '../MindStoneAdminRoute';

let mockUser: { id: string; role: string } | undefined;
let mockAppTitle: string | undefined;
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: mockUser }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/components/MindStone/MobileHeader', () => ({
  __esModule: true,
  default: () => <div data-testid="mindstone-mobile-header" />,
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockAppTitle ? { appTitle: mockAppTitle } : undefined }),
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/mindstone"
          element={
            <MindStoneAdminRoute>
              <div data-testid="admin-page" />
            </MindStoneAdminRoute>
          }
        />
        <Route path="/c/new" element={<div data-testid="new-chat" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MindStoneAdminRoute', () => {
  it('shows the page to an admin, under the phone top bar', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderAt('/mindstone');
    expect(screen.getByTestId('admin-page')).toBeInTheDocument();
    expect(screen.getByTestId('mindstone-mobile-header')).toBeInTheDocument();
  });

  it('tells a regular user the page is for admins, with a link back to chat', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderAt('/mindstone');
    expect(screen.queryByTestId('admin-page')).toBeNull();
    expect(screen.getByTestId('mindstone-mobile-header')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'com_mindstone_admins_only_title' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'com_mindstone_admins_only_back' }));
    expect(screen.getByTestId('new-chat')).toBeInTheDocument();
  });

  it("sets the tab to the deployment's name", () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    mockAppTitle = 'Example Co';
    document.title = 'Some chat';
    renderAt('/mindstone');
    expect(document.title).toBe('Example Co');
    mockAppTitle = undefined;
  });

  it('shows nothing while the user is still loading', () => {
    mockUser = undefined;
    renderAt('/mindstone');
    expect(screen.queryByTestId('admin-page')).toBeNull();
    expect(screen.queryByTestId('new-chat')).toBeNull();
  });
});
