import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import { ManageFiles } from '../ManageFiles';

/** The English strings themselves, so the words a reader sees are what is checked. */
const mockLocalize = (key: string) => (english as Record<string, string>)[key] ?? key;
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { role: 'USER' } }),
}));
jest.mock('~/components/Chat/Input/Files/MyFilesModal', () => ({
  MyFilesModal: () => null,
}));

describe('Settings > Data: Chat attachments (console #153)', () => {
  it('is labeled Chat attachments, says their scope, and its Manage button is named by that label', () => {
    render(
      <MemoryRouter>
        <ManageFiles />
      </MemoryRouter>,
    );
    expect(screen.getByText('Chat attachments')).toBeInTheDocument();
    expect(screen.queryByText('Manage Files')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-chat-attachments-scope')).toHaveTextContent(
      'Files you attached to chat messages. Each one is sent with the message it was attached to.',
    );
    expect(screen.getByTestId('ms-chat-attachments-scope')).not.toHaveTextContent('Click a file');
    expect(screen.getByRole('button', { name: 'Chat attachments' })).toBeInTheDocument();
  });
});
