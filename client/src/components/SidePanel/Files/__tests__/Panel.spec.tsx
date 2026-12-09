import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import FilesPanel from '../Panel';

/** The English strings themselves, so the words a reader sees are what is checked. */
const mockLocalize = (key: string) => (english as Record<string, string>)[key] ?? key;
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { role: 'ADMIN' } }),
}));
jest.mock('~/data-provider', () => ({
  useGetFiles: () => ({ data: [] }),
}));
/** The table is upstream's and has its own spec; this one is about the scope note above it. */
jest.mock('../PanelTable', () => ({
  __esModule: true,
  default: () => <div data-testid="files-table" />,
}));

describe('the Chat attachments side panel (console #153)', () => {
  it('says what chat attachments are and that clicking one attaches it here, above the list', () => {
    render(
      <MemoryRouter>
        <FilesPanel />
      </MemoryRouter>,
    );
    const scope = screen.getByTestId('ms-chat-attachments-scope');
    expect(scope).toHaveTextContent(
      "Files you attached to chat messages. Each one is sent with the message it was attached to. They aren't added to the knowledge base. Click a file to attach it to this chat too.",
    );
    expect(screen.getByRole('link', { name: 'Open the knowledge base' })).toHaveAttribute(
      'href',
      '/mindstone/documents',
    );
    expect(
      scope.compareDocumentPosition(screen.getByTestId('files-table')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
