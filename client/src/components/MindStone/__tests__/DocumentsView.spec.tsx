import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MindStoneDocumentsView from '../DocumentsView';
import english from '~/locales/en/translation.json';
import { POLL_MS } from '../KbDocuments';

/** The English strings themselves, so the page's words are what is checked. */
const mockLocalize = (key: string, values?: Record<string, string>) =>
  Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replace(`{{${name}}}`, value),
    (english as Record<string, string>)[key] ?? key,
  );
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

const URL = '/api/mindstone/admin/knowledgebases/documents/sources';
const LIMITS = {
  maxDocumentBytes: 5242880,
  maxDocuments: 200,
  maxTotalBytes: 20971520,
  maxRequestBytes: 12582912,
  maxTitleChars: 120,
  acceptedTypes: ['.md', '.txt'],
};
const DOC = {
  id: 'doc-0k3j5x9ab-0123456789ab',
  title: 'Handbook.md',
  size: 2048,
  addedAt: '2026-12-01T10:00:00.000Z',
  uploaded: true,
};
const TRY_IT = 'Try it: start a new chat and ask about something in a document.';
const NOT_YET = 'This gateway does not take document uploads yet.';

type Answer = Record<string, unknown>;
/** What the gateway answers before the first upload: no knowledge base yet. */
const notMadeYet = (): Answer => ({
  exists: false,
  sources: { text: [], urls: [] },
  documents: [],
  index: { state: 'ready', entryCount: 0 },
  limits: LIMITS,
});
const holding = (over: Answer = {}): Answer => ({
  ...notMadeYet(),
  exists: true,
  documents: [DOC],
  index: { state: 'ready', entryCount: 4 },
  ...over,
});

const page = () =>
  render(
    <MemoryRouter>
      <MindStoneDocumentsView />
    </MemoryRouter>,
  );

async function mount(first: Answer) {
  mockGet.mockResolvedValue(first);
  const view = page();
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

describe('the Documents page (#279)', () => {
  afterEach(() => {
    jest.useRealTimers();
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  it('says what the documents are for, in whose conversations, and where a persona keeps its own', async () => {
    await mount(notMadeYet());
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Documents$/);
    const intro = screen.getByTestId('ms-docs-intro');
    expect(intro).toHaveTextContent(
      'Add files here and the agent can use what they say in its answers.',
    );
    expect(intro).toHaveTextContent(
      'It is told which file each passage came from, so it can name the file.',
    );
    expect(intro).not.toHaveTextContent('it gives the file');
    expect(intro).toHaveTextContent(
      'The agent can use these documents in any conversation it answers as you, including apps you run through it.',
    );
    expect(screen.getByTestId('ms-docs-persona-note')).toHaveTextContent(
      'A persona can have documents of its own.',
    );
    expect(screen.getByTestId('ms-docs-persona-note')).toHaveTextContent(
      'A persona that lists knowledge bases uses these documents only if it lists Documents.',
    );
    expect(screen.getByRole('link', { name: 'Go to Personas' })).toHaveAttribute(
      'href',
      '/mindstone/personas',
    );
    expect(mockGet).toHaveBeenCalledWith(URL);
  });

  it('before the first upload: the zone and the empty line, nothing called ready, and no asking again', async () => {
    jest.useFakeTimers();
    mockGet.mockResolvedValue(notMadeYet());
    page();
    await act(async () => {});
    expect(screen.getByTestId('ms-kbdocs-zone')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: "Add documents to the agent's knowledge base" }),
    ).toBeEnabled();
    expect(screen.getByTestId('ms-kbdocs-none')).toHaveTextContent('No documents yet.');
    expect(screen.queryByTestId('ms-kbdocs-index')).not.toBeInTheDocument();
    expect(screen.queryByText(/Ready/)).not.toBeInTheDocument();
    expect(screen.queryByText(TRY_IT)).not.toBeInTheDocument();
    for (let count = 0; count < 5; count += 1) {
      await act(async () => {
        jest.advanceTimersByTime(POLL_MS);
      });
    }
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('the first upload goes to the shared knowledge base, and the list appears with Indexing', async () => {
    await mount(notMadeYet());
    mockPost.mockResolvedValue({
      ok: true,
      document: { ...DOC, title: 'a.md' },
      index: { state: 'indexing' },
    });
    mockGet.mockResolvedValue(
      holding({ documents: [{ ...DOC, title: 'a.md' }], index: { state: 'indexing' } }),
    );
    fireEvent.change(screen.getByTestId('ms-kbdocs-input'), {
      target: { files: [new File(['# Alpha'], 'a.md')] },
    });
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith(URL, {
      kind: 'document',
      title: 'a.md',
      content: '# Alpha',
    });
    expect(await screen.findByTestId(`ms-kbdocs-doc-${DOC.id}`)).toHaveTextContent('a.md');
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('Indexing…');
    expect(screen.queryByTestId('ms-kbdocs-none')).not.toBeInTheDocument();
    // The list is read again once the upload ends, from the same place.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(mockGet).toHaveBeenLastCalledWith(URL);
    expect(screen.getByTestId(`ms-kbdocs-doc-${DOC.id}`)).toBeInTheDocument();
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('Indexing…');
    expect(screen.queryByText(TRY_IT)).not.toBeInTheDocument();
  });

  it('removes a document with a DELETE under the same base', async () => {
    await mount(holding());
    mockDelete.mockResolvedValue({ ok: true, index: { state: 'indexing' } });
    mockGet.mockResolvedValue(holding({ documents: [], index: { state: 'indexing' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Handbook.md' }));
    fireEvent.click(screen.getByTestId(`ms-kbdocs-confirm-${DOC.id}`));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    expect(mockDelete).toHaveBeenCalledWith(`${URL}/${DOC.id}`);
    await waitFor(() =>
      expect(screen.queryByTestId(`ms-kbdocs-doc-${DOC.id}`)).not.toBeInTheDocument(),
    );
  });

  it('a gateway without these routes (404): says it takes no document uploads yet, and shows no zone', async () => {
    mockGet.mockRejectedValue({
      response: { status: 404, data: { ok: false, error: 'unknown admin endpoint' } },
    });
    page();
    expect(await screen.findByTestId('ms-kbdocs-unsupported')).toHaveTextContent(NOT_YET);
    expect(screen.queryByTestId('ms-kbdocs-zone')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-kbdocs-input')).not.toBeInTheDocument();
    expect(screen.queryByText('unknown admin endpoint')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The page's own words stay.
    expect(screen.getByTestId('ms-docs-intro')).toBeInTheDocument();
  });

  it("the Console's own 403 reads as it does on the other pages, with no zone", async () => {
    mockGet.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You don't have access to MindStone settings.",
    );
    expect(screen.queryByTestId('ms-kbdocs-zone')).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_YET)).not.toBeInTheDocument();
  });

  it("shows the gateway's own words when it refuses the read, and the usual line when it cannot be reached", async () => {
    mockGet.mockRejectedValue({
      response: { status: 403, data: { ok: false, error: 'admin role required' } },
    });
    const refused = page();
    expect(await screen.findByRole('alert')).toHaveTextContent('admin role required');
    refused.unmount();
    mockGet.mockRejectedValue(new Error('network'));
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not reach the MindStone gateway.',
    );
    expect(screen.queryByText(NOT_YET)).not.toBeInTheDocument();
  });

  it('says to try it only with a document and a ready index', async () => {
    const ready = await mount(holding());
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('Ready: 4 entries');
    expect(screen.getByText(TRY_IT)).toBeInTheDocument();
    ready.unmount();

    const empty = await mount(holding({ documents: [], index: { state: 'ready', entryCount: 0 } }));
    expect(screen.getByTestId('ms-kbdocs-none')).toBeInTheDocument();
    expect(screen.queryByText(TRY_IT)).not.toBeInTheDocument();
    empty.unmount();

    const indexing = await mount(holding({ index: { state: 'indexing' } }));
    expect(screen.getByTestId(`ms-kbdocs-doc-${DOC.id}`)).toBeInTheDocument();
    expect(screen.queryByText(TRY_IT)).not.toBeInTheDocument();
    indexing.unmount();

    await mount(holding({ index: { state: 'error', message: 'the embedder is not set up' } }));
    expect(screen.getByTestId(`ms-kbdocs-doc-${DOC.id}`)).toBeInTheDocument();
    expect(screen.queryByText(TRY_IT)).not.toBeInTheDocument();
  });
});
