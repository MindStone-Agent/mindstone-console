import { SystemRoles } from 'librechat-data-provider';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AccountSettings from '../AccountSettings';

let mockRole: string | undefined;
let mockSmallScreen = false;
let mockAfterSlide: (() => void) | undefined;
const mockSetSidebarOpen = jest.fn((_next: boolean, afterSlide?: () => void) => {
  mockAfterSlide = afterSlide;
});

jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useSetRecoilState: () => jest.fn(),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 'u1', name: 'Pat', email: 'pat@example.com', role: mockRole },
    isAuthenticated: true,
    logout: jest.fn(),
  }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: {} }),
  useGetUserBalance: () => ({ data: undefined }),
}));
jest.mock('@librechat/client', () => ({
  GearIcon: () => null,
  DropdownMenuSeparator: () => <hr />,
  Avatar: () => null,
  useMediaQuery: () => mockSmallScreen,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: mockSetSidebarOpen }));
jest.mock('../Settings', () => () => null);
jest.mock('~/components/Nav/SettingsTabs/General/ArchivedChatsModal', () => ({
  ArchivedChatsModal: () => null,
}));
jest.mock('~/store', () => ({ showShortcutsDialog: {} }));
let mockPending = 0;
jest.mock('~/components/MindStone/pendingApprovals', () => ({
  PendingApprovalsBadge: () =>
    mockPending > 0 ? <span data-testid="ms-pending-approvals">{mockPending}</span> : null,
}));

function renderMenu() {
  render(
    <MemoryRouter initialEntries={['/c/new']}>
      <Routes>
        <Route path="/c/new" element={<AccountSettings />} />
        <Route path="/mindstone" element={<p data-testid="mindstone-page" />} />
        <Route path="/mindstone/usage" element={<p data-testid="usage-page" />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByTestId('nav-user'));
}

describe('AccountSettings MindStone link', () => {
  beforeEach(() => {
    mockPending = 0;
    mockSmallScreen = false;
    mockAfterSlide = undefined;
    mockSetSidebarOpen.mockClear();
  });

  it('shows admins a MindStone item that opens /mindstone', async () => {
    mockRole = SystemRoles.ADMIN;
    renderMenu();
    fireEvent.click(await screen.findByTestId('nav-mindstone'));
    expect(await screen.findByTestId('mindstone-page')).toBeInTheDocument();
    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
  });

  it('closes the drawer first on a phone, then opens /mindstone', async () => {
    mockRole = SystemRoles.ADMIN;
    mockSmallScreen = true;
    renderMenu();
    fireEvent.click(await screen.findByTestId('nav-mindstone'));
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(false, expect.any(Function));
    // Nothing navigates until the drawer's slide hands over.
    expect(screen.queryByTestId('mindstone-page')).toBeNull();
    act(() => mockAfterSlide?.());
    expect(await screen.findByTestId('mindstone-page')).toBeInTheDocument();
  });

  it('does not show the item to other users', async () => {
    mockRole = SystemRoles.USER;
    renderMenu();
    expect(await screen.findByTestId('nav-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-mindstone')).toBeNull();
  });

  it.each([SystemRoles.USER, SystemRoles.ADMIN])(
    'shows every user (%s) a My usage item that opens /mindstone/usage (MindStone-Agent #323)',
    async (role) => {
      mockRole = role;
      renderMenu();
      fireEvent.click(await screen.findByTestId('nav-usage'));
      expect(await screen.findByTestId('usage-page')).toBeInTheDocument();
    },
  );

  it('shows the waiting approvals on the MindStone item (punch list #15)', async () => {
    mockRole = SystemRoles.ADMIN;
    mockPending = 3;
    renderMenu();
    const item = await screen.findByTestId('nav-mindstone');
    expect(item).toHaveTextContent('com_mindstone_nav');
    expect(item.querySelector('[data-testid="ms-pending-approvals"]')).toHaveTextContent('3');
  });
});
