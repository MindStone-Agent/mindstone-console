import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import MindStoneAdminRoute from '../MindStoneAdminRoute';

let mockUser: { id: string; role: string } | undefined;
jest.mock('~/hooks', () => ({ useAuthContext: () => ({ user: mockUser }) }));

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
  it('shows the page to an admin', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderAt('/mindstone');
    expect(screen.getByTestId('admin-page')).toBeInTheDocument();
  });

  it('sends a regular user to a new chat', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderAt('/mindstone');
    expect(screen.getByTestId('new-chat')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-page')).toBeNull();
  });

  it('shows nothing while the user is still loading', () => {
    mockUser = undefined;
    renderAt('/mindstone');
    expect(screen.queryByTestId('admin-page')).toBeNull();
    expect(screen.queryByTestId('new-chat')).toBeNull();
  });
});
