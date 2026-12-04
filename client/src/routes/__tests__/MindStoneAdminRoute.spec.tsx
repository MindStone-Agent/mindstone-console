import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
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
              <p>admin page</p>
            </MindStoneAdminRoute>
          }
        />
        <Route path="/c/new" element={<p>new chat</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MindStoneAdminRoute', () => {
  it('shows the page to an admin', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderAt('/mindstone');
    expect(screen.getByText('admin page')).toBeInTheDocument();
  });

  it('sends a regular user to a new chat', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderAt('/mindstone');
    expect(screen.getByText('new chat')).toBeInTheDocument();
    expect(screen.queryByText('admin page')).toBeNull();
  });

  it('shows nothing while the user is still loading', () => {
    mockUser = undefined;
    renderAt('/mindstone');
    expect(screen.queryByText('admin page')).toBeNull();
    expect(screen.queryByText('new chat')).toBeNull();
  });
});
