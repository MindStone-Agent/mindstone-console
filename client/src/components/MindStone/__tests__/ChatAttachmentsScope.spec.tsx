import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import ChatAttachmentsScope from '../ChatAttachmentsScope';
import { CloseSettingsContext } from '../closeSettings';
import english from '~/locales/en/translation.json';

/** The English strings themselves, so the words a reader sees are what is checked. */
const mockLocalize = (key: string) => (english as Record<string, string>)[key] ?? key;
let mockRole: string | undefined = 'ADMIN';
const mockSetSidebarOpen = jest.fn();
let mockSmallScreen = false;
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: () => mockSmallScreen,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: mockRole ? { role: mockRole } : undefined }),
}));

const SCOPE =
  'Files you attached to chat messages. Each one is sent with the message it was attached to.';
const NOT_KB = "They aren't added to the knowledge base.";
const REUSE = 'Click a file to attach it to this chat too.';
const ADMIN_KB =
  'To give the agent a reference document to draw on in your chats, add it to the knowledge base. A persona that lists shared knowledge bases uses this one only if it lists it.';
const USER_KB = 'To use a file in another chat, attach it there too.';

const show = (props: Parameters<typeof ChatAttachmentsScope>[0] = {}) =>
  render(
    <MemoryRouter initialEntries={['/c/new']}>
      <Routes>
        <Route path="/c/new" element={<ChatAttachmentsScope {...props} />} />
        <Route path="/mindstone/documents" element={<main data-testid="kb-page" />} />
      </Routes>
    </MemoryRouter>,
  );

describe('ChatAttachmentsScope (console #153)', () => {
  it('on a phone, following the link closes the sidebar drawer, which would cover the page; on a desktop it leaves the sidebar alone', () => {
    mockSmallScreen = true;
    const first = show();
    fireEvent.click(screen.getByRole('link', { name: 'Open the knowledge base' }));
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(false);
    first.unmount();
    mockSetSidebarOpen.mockClear();
    mockSmallScreen = false;
    show();
    fireEvent.click(screen.getByRole('link', { name: 'Open the knowledge base' }));
    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
  });

  it('inside Settings, following the link closes Settings too, so it does not stay open over the page', () => {
    const closeSettings = jest.fn();
    const onNavigate = jest.fn();
    render(
      <MemoryRouter initialEntries={['/c/new']}>
        <CloseSettingsContext.Provider value={closeSettings}>
          <Routes>
            <Route path="/c/new" element={<ChatAttachmentsScope onNavigate={onNavigate} />} />
            <Route path="/mindstone/documents" element={<main data-testid="kb-page" />} />
          </Routes>
        </CloseSettingsContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Open the knowledge base' }));
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('kb-page')).toBeInTheDocument();
  });

  afterEach(() => {
    mockRole = 'ADMIN';
    mockSmallScreen = false;
    mockSetSidebarOpen.mockClear();
  });

  it('says what chat attachments are, and an Admin gets a link to the knowledge base', () => {
    show();
    const scope = screen.getByTestId('ms-chat-attachments-scope');
    expect(scope).toHaveTextContent(`${SCOPE} ${NOT_KB}`);
    expect(scope).not.toHaveTextContent(REUSE);
    expect(screen.getByTestId('ms-chat-attachments-kb')).toHaveTextContent(ADMIN_KB);
    expect(screen.getByRole('link', { name: 'Open the knowledge base' })).toHaveAttribute(
      'href',
      '/mindstone/documents',
    );
  });

  it("a User, whose chats don't use the knowledge base, is told how to reuse a file instead, with no link", () => {
    mockRole = 'USER';
    show();
    expect(screen.getByTestId('ms-chat-attachments-kb')).toHaveTextContent(USER_KB);
    expect(screen.getByTestId('ms-chat-attachments-scope')).toHaveTextContent(SCOPE);
    expect(screen.getByTestId('ms-chat-attachments-scope')).not.toHaveTextContent('knowledge base');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('with no signed-in user yet, it says the User line, never the Admin link', () => {
    mockRole = undefined;
    show();
    expect(screen.getByTestId('ms-chat-attachments-kb')).toHaveTextContent(USER_KB);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it("a User's side panel says click-to-attach once, without repeating it as a second line", () => {
    mockRole = 'USER';
    show({ clickToAttach: true });
    expect(screen.getByTestId('ms-chat-attachments-scope')).toHaveTextContent(`${SCOPE} ${REUSE}`);
    expect(screen.getByTestId('ms-chat-attachments-scope')).not.toHaveTextContent('knowledge base');
    expect(screen.queryByTestId('ms-chat-attachments-kb')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-chat-attachments-scope')).not.toHaveTextContent(USER_KB);
  });

  it('the side panel adds that clicking a file attaches it to this chat', () => {
    show({ clickToAttach: true });
    expect(screen.getByTestId('ms-chat-attachments-scope')).toHaveTextContent(
      `${SCOPE} ${NOT_KB} ${REUSE}`,
    );
  });

  it('following the link calls onNavigate (so a dialog closes) and opens the knowledge base', () => {
    const onNavigate = jest.fn();
    show({ onNavigate });
    fireEvent.click(screen.getByRole('link', { name: 'Open the knowledge base' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('kb-page')).toBeInTheDocument();
  });

  it('on the knowledge base page itself, an Admin gets the line but no link back to the same page', () => {
    render(
      <MemoryRouter initialEntries={['/mindstone/documents']}>
        <Routes>
          <Route path="/mindstone/documents" element={<ChatAttachmentsScope />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('ms-chat-attachments-kb')).toHaveTextContent(ADMIN_KB);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
