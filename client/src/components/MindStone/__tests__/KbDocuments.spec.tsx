import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import KbDocuments, { BATCH_MAX, POLL_MAX, POLL_MS } from '../KbDocuments';
import PrivateKnowledgebases from '../PrivateKnowledgebases';

const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key}:${Object.values(values).join('|')}` : key;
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

const BASE = 'personas/atlas/knowledgebases/notes';
const URL = `/api/mindstone/admin/${BASE}/sources`;
const LIMITS = {
  maxDocumentBytes: 5242880,
  maxDocuments: 200,
  maxTotalBytes: 20971520,
  maxRequestBytes: 12582912,
  maxTitleChars: 120,
  acceptedTypes: ['.md', '.txt'],
};
const UPLOADED = {
  id: 'doc-0k3j5x9ab-0123456789ab',
  title: 'Handbook.md',
  size: 2048,
  addedAt: '2026-12-01T10:00:00.000Z',
  uploaded: true,
};
const ON_HOST = {
  id: 'plant/notes',
  title: 'plant/notes',
  size: 300,
  addedAt: '2026-11-01T10:00:00.000Z',
  uploaded: false,
};

type Answer = Record<string, unknown>;
const answer = (over: Answer = {}): Answer => ({
  sources: { text: [], urls: [] },
  documents: [],
  index: { state: 'ready', entryCount: 0 },
  limits: LIMITS,
  ...over,
});

const file = (name: string, content: BlobPart = 'some text') => new File([content], name);
/** A file made of exactly these bytes. */
const bytes = (values: number[]) => {
  const view = new Uint8Array(new ArrayBuffer(values.length));
  view.set(values);
  return view;
};
const pick = (files: File[]) =>
  fireEvent.change(screen.getByTestId('ms-kbdocs-input'), { target: { files } });
const added = (title: string, id = 'doc-aaaaaaaaa-000000000001') => ({
  ok: true,
  document: { id, title, size: 9, addedAt: '2026-12-04T10:00:00.000Z', uploaded: true },
  index: { state: 'indexing' },
});
const refusal = (status: number, error: string, code: string) => ({
  response: { status, data: { ok: false, error, code } },
});

async function mount(first: Answer = answer(), props: Record<string, unknown> = {}) {
  mockGet.mockResolvedValue(first);
  const view = render(<KbDocuments base={BASE} name="notes" {...props} />);
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

describe('knowledge-base documents (#279)', () => {
  afterEach(() => {
    jest.useRealTimers();
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  it('sends two picked files one after another, with the file name as title and the decoded text', async () => {
    await mount();
    let finishFirst: (value: unknown) => void = () => undefined;
    let finishSecond: (value: unknown) => void = () => undefined;
    mockPost
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (finishSecond = resolve)));
    pick([file('a.md', '# Alpha\ncafé'), file('b.txt', 'plain words')]);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenNthCalledWith(1, URL, {
      kind: 'document',
      title: 'a.md',
      content: '# Alpha\ncafé',
    });
    // The second waits for the first, and the picker is off while the batch runs.
    expect(screen.getByTestId('ms-kbdocs-row-0')).toHaveAttribute('data-state', 'uploading');
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveAttribute('data-state', 'waiting');
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent('com_mindstone_kbdoc_waiting');
    expect(screen.getByTestId('ms-kbdocs-add')).toBeDisabled();
    expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
      'com_mindstone_kbdoc_progress:1|2',
    );
    await act(async () => finishFirst(added('a.md')));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(mockPost).toHaveBeenNthCalledWith(2, URL, {
      kind: 'document',
      title: 'b.txt',
      content: 'plain words',
    });
    // From the first answer, before any reload: the document is listed and the index says indexing.
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ms-kbdocs-row-0')).toHaveTextContent('com_mindstone_kbdoc_added');
    expect(screen.getByTestId('ms-kbdocs-doc-doc-aaaaaaaaa-000000000001')).toHaveTextContent(
      'a.md',
    );
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('com_mindstone_kbdoc_indexing');
    await act(async () => finishSecond(added('b.txt', 'doc-aaaaaaaaa-000000000002')));
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:2|0',
      ),
    );
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent('com_mindstone_kbdoc_added');
    expect(screen.getByTestId('ms-kbdocs-add')).toBeEnabled();
    // The list is read again once the batch ends.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  });

  it('offers a multiple-file picker for the accepted types, behind a labelled button', async () => {
    await mount();
    const input = screen.getByTestId('ms-kbdocs-input');
    expect(input).toHaveAttribute('accept', '.md,.txt');
    expect(input).toHaveAttribute('multiple');
    const button = screen.getByRole('button', { name: 'com_mindstone_kbdoc_add_named:notes' });
    const click = jest.spyOn(input, 'click');
    fireEvent.click(button);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('refuses a .pdf on the page, naming the accepted types, and sends nothing', async () => {
    await mount();
    pick([file('report.pdf')]);
    expect(await screen.findByTestId('ms-kbdocs-row-0')).toHaveTextContent(
      'report.pdf: com_mindstone_kbdoc_refused_type:com_mindstone_kbdoc_and:.md|.txt',
    );
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:0|1',
      ),
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('refuses a file over the gateway limit, and an empty one, on the page', async () => {
    await mount(answer({ limits: { ...LIMITS, maxDocumentBytes: 10 } }));
    pick([file('big.md', 'eleven chars'), file('empty.txt', ''), file('ok.md', 'ten chars!')]);
    mockPost.mockResolvedValue(added('ok.md'));
    expect(await screen.findByTestId('ms-kbdocs-row-0')).toHaveTextContent(
      'big.md: com_mindstone_kbdoc_refused_large:com_mindstone_kbdoc_size_bytes:10',
    );
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent(
      'empty.txt: com_mindstone_kbdoc_refused_empty',
    );
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:1|2',
      ),
    );
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.calls[0][1].title).toBe('ok.md');
  });

  it('refuses a file whose bytes are not UTF-8 text, and sends the others', async () => {
    await mount();
    mockPost.mockResolvedValue(added('good.md'));
    // 0xC3 opens a two-byte character that 0x28 does not finish.
    pick([file('bad.txt', bytes([0x68, 0x69, 0xc3, 0x28])), file('good.md', 'fine')]);
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:1|1',
      ),
    );
    expect(screen.getByTestId('ms-kbdocs-row-0')).toHaveTextContent(
      'bad.txt: com_mindstone_kbdoc_refused_not_text',
    );
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith(URL, {
      kind: 'document',
      title: 'good.md',
      content: 'fine',
    });
  });

  it('takes none of a batch over 20 files and says so; 20 are all sent', async () => {
    await mount();
    mockPost.mockImplementation((_url: string, body: { title: string }) =>
      Promise.resolve(
        added(body.title, `doc-aaaaaaaaa-${body.title.padStart(12, '0').slice(0, 12)}`),
      ),
    );
    const files = (count: number) =>
      Array.from({ length: count }, (_unused, index) => file(`f${index}.md`));
    pick(files(BATCH_MAX + 1));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `com_mindstone_kbdoc_too_many:${BATCH_MAX + 1}|${BATCH_MAX}`,
    );
    expect(screen.queryByTestId('ms-kbdocs-rows')).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    pick(files(BATCH_MAX));
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        `com_mindstone_kbdoc_summary:${BATCH_MAX}|0`,
      ),
    );
    expect(mockPost).toHaveBeenCalledTimes(BATCH_MAX);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it("shows the gateway's refusal for the one file and carries on with the rest", async () => {
    await mount();
    mockPost
      .mockResolvedValueOnce(added('a.md'))
      .mockRejectedValueOnce(
        refusal(409, 'A document called b.md is already here.', 'document_exists'),
      )
      .mockResolvedValueOnce(added('c.md', 'doc-aaaaaaaaa-000000000003'));
    pick([file('a.md'), file('b.md'), file('c.md')]);
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:2|1',
      ),
    );
    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent(
      'b.md: A document called b.md is already here.',
    );
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveAttribute('data-state', 'failed');
    expect(screen.getByTestId('ms-kbdocs-row-2')).toHaveAttribute('data-state', 'added');
  });

  it('says so when a file fails with no words from the gateway', async () => {
    await mount();
    mockPost.mockRejectedValueOnce(new Error('Network Error'));
    pick([file('a.md')]);
    expect(await screen.findByText('com_mindstone_kbdoc_failed')).toBeInTheDocument();
  });

  it('cancels the files not yet sent', async () => {
    await mount();
    let finishFirst: (value: unknown) => void = () => undefined;
    mockPost.mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)));
    pick([file('a.md'), file('b.md'), file('c.md')]);
    fireEvent.click(await screen.findByTestId('ms-kbdocs-cancel'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await act(async () => finishFirst(added('a.md')));
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:1|2',
      ),
    );
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent('com_mindstone_kbdoc_not_sent');
    expect(screen.getByTestId('ms-kbdocs-row-2')).toHaveTextContent('com_mindstone_kbdoc_not_sent');
    expect(screen.queryByTestId('ms-kbdocs-cancel')).not.toBeInTheDocument();
  });

  it('takes dropped files as it takes picked ones, and shows the drag', async () => {
    await mount();
    mockPost.mockResolvedValue(added('dropped.txt'));
    const zone = screen.getByTestId('ms-kbdocs-zone');
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute('data-dragging', 'true');
    fireEvent.dragLeave(zone);
    expect(zone).toHaveAttribute('data-dragging', 'false');
    fireEvent.dragOver(zone);
    fireEvent.drop(zone, {
      dataTransfer: { files: [file('dropped.txt', 'from a drop'), file('x.docx')] },
    });
    expect(zone).toHaveAttribute('data-dragging', 'false');
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-progress')).toHaveTextContent(
        'com_mindstone_kbdoc_summary:1|1',
      ),
    );
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith(URL, {
      kind: 'document',
      title: 'dropped.txt',
      content: 'from a drop',
    });
    expect(screen.getByTestId('ms-kbdocs-row-1')).toHaveTextContent(
      'x.docx: com_mindstone_kbdoc_refused_type',
    );
  });

  it('lists the documents with size and time; Remove only on uploaded ones', async () => {
    await mount(
      answer({ documents: [UPLOADED, ON_HOST], index: { state: 'ready', entryCount: 7 } }),
    );
    const uploaded = screen.getByTestId(`ms-kbdocs-doc-${UPLOADED.id}`);
    expect(uploaded).toHaveTextContent('Handbook.md');
    expect(uploaded).toHaveTextContent('com_mindstone_kbdoc_size_kb:2');
    expect(uploaded).toHaveTextContent(new Date(UPLOADED.addedAt).toLocaleString());
    expect(within(uploaded).getByRole('button')).toHaveTextContent('com_mindstone_kbdoc_remove');
    expect(uploaded).not.toHaveTextContent('com_mindstone_kbdoc_on_host');
    const onHost = screen.getByTestId(`ms-kbdocs-doc-${ON_HOST.id}`);
    expect(onHost).toHaveTextContent('plant/notes');
    expect(onHost).toHaveTextContent('com_mindstone_kbdoc_size_bytes:300');
    expect(onHost).toHaveTextContent('com_mindstone_kbdoc_on_host');
    expect(within(onHost).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-kbdocs-none')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('com_mindstone_kbdoc_ready:7');
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveAttribute('role', 'status');
  });

  it('says what to do when there are no documents', async () => {
    await mount();
    expect(screen.getByTestId('ms-kbdocs-none')).toHaveTextContent('com_mindstone_kbdoc_none');
  });

  it('removes a document after a second click: one DELETE, the list again, indexing at once', async () => {
    await mount(answer({ documents: [UPLOADED, ON_HOST] }));
    let finishReload: (value: unknown) => void = () => undefined;
    mockDelete.mockResolvedValue({
      ok: true,
      removed: { id: UPLOADED.id },
      index: { state: 'indexing' },
    });
    fireEvent.click(screen.getByTestId(`ms-kbdocs-remove-${UPLOADED.id}`));
    // The first click only asks; Cancel takes it back.
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.getByText('com_mindstone_kbdoc_confirm:Handbook.md')).toBeInTheDocument();
    fireEvent.click(screen.getByText('com_mindstone_cancel'));
    expect(screen.queryByTestId(`ms-kbdocs-confirm-${UPLOADED.id}`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`ms-kbdocs-remove-${UPLOADED.id}`));
    mockGet.mockClear();
    mockGet.mockImplementationOnce(() => new Promise((resolve) => (finishReload = resolve)));
    fireEvent.click(screen.getByTestId(`ms-kbdocs-confirm-${UPLOADED.id}`));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(`${URL}/${UPLOADED.id}`);
    expect(mockGet).toHaveBeenCalledWith(URL);
    // Before the list comes back: the row is gone and the index says indexing, from the answer.
    expect(screen.queryByTestId(`ms-kbdocs-doc-${UPLOADED.id}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('com_mindstone_kbdoc_indexing');
    await act(async () =>
      finishReload(answer({ documents: [ON_HOST], index: { state: 'indexing', entryCount: 3 } })),
    );
    expect(screen.getByTestId(`ms-kbdocs-doc-${ON_HOST.id}`)).toBeInTheDocument();
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it("shows the gateway's words when a removal is refused, and keeps the document", async () => {
    await mount(answer({ documents: [UPLOADED] }));
    mockDelete.mockRejectedValue(refusal(409, 'This file was not uploaded here.', 'not_uploaded'));
    fireEvent.click(screen.getByTestId(`ms-kbdocs-remove-${UPLOADED.id}`));
    fireEvent.click(screen.getByTestId(`ms-kbdocs-confirm-${UPLOADED.id}`));
    expect(await screen.findByRole('alert')).toHaveTextContent('This file was not uploaded here.');
    expect(screen.getByTestId(`ms-kbdocs-doc-${UPLOADED.id}`)).toBeInTheDocument();
  });

  describe('the index state', () => {
    const tick = async (times = 1) => {
      for (let count = 0; count < times; count += 1) {
        await act(async () => {
          jest.advanceTimersByTime(POLL_MS);
        });
      }
    };
    async function mountIndexing() {
      jest.useFakeTimers();
      mockGet.mockResolvedValue(answer({ index: { state: 'indexing', entryCount: 0 } }));
      const view = render(<KbDocuments base={BASE} name="notes" />);
      await act(async () => {});
      expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent(
        'com_mindstone_kbdoc_indexing',
      );
      expect(mockGet).toHaveBeenCalledTimes(1);
      return view;
    }

    it('asks again every few seconds while indexing, and stops on ready', async () => {
      const onChanged = jest.fn();
      jest.useFakeTimers();
      mockGet.mockResolvedValue(answer({ index: { state: 'indexing', entryCount: 0 } }));
      render(<KbDocuments base={BASE} name="notes" onChanged={onChanged} />);
      await act(async () => {});
      await tick(2);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(onChanged).not.toHaveBeenCalled();
      mockGet.mockResolvedValue(answer({ index: { state: 'ready', entryCount: 12 } }));
      await tick();
      expect(mockGet).toHaveBeenCalledTimes(4);
      expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent(
        'com_mindstone_kbdoc_ready:12',
      );
      // Whoever shows this knowledge base elsewhere is told once.
      expect(onChanged).toHaveBeenCalledTimes(1);
      await tick(5);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('does not ask again when the first answer is ready', async () => {
      jest.useFakeTimers();
      mockGet.mockResolvedValue(answer());
      render(<KbDocuments base={BASE} name="notes" />);
      await act(async () => {});
      await tick(5);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('stops on an error and shows its message as given', async () => {
      await mountIndexing();
      mockGet.mockResolvedValue(
        answer({
          index: {
            state: 'error',
            message: 'No embedding provider is set. Recall still works by word match.',
            entryCount: 4,
          },
        }),
      );
      await tick();
      expect(mockGet).toHaveBeenCalledTimes(2);
      const index = screen.getByTestId('ms-kbdocs-index');
      expect(index.textContent).toBe(
        'No embedding provider is set. Recall still works by word match.',
      );
      expect(index).toHaveAttribute('role', 'alert');
      await tick(5);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('stops when the page goes away', async () => {
      const view = await mountIndexing();
      await tick();
      expect(mockGet).toHaveBeenCalledTimes(2);
      view.unmount();
      await tick(5);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('gives up after a while and says to check back; a failed read in between is passed over', async () => {
      await mountIndexing();
      mockGet.mockRejectedValueOnce(new Error('Network Error'));
      await tick(POLL_MAX);
      expect(mockGet).toHaveBeenCalledTimes(1 + POLL_MAX);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByTestId('ms-kbdocs-index')).not.toHaveTextContent(
        'com_mindstone_kbdoc_still_indexing',
      );
      await tick(3);
      expect(mockGet).toHaveBeenCalledTimes(1 + POLL_MAX);
      expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent(
        'com_mindstone_kbdoc_indexing com_mindstone_kbdoc_still_indexing',
      );
    });

    it('shows a message whatever the state', async () => {
      await mount(
        answer({
          index: { state: 'ready', entryCount: 2, message: 'Only part of big.md was indexed.' },
        }),
      );
      expect(screen.getByTestId('ms-kbdocs-index').textContent).toBe(
        'com_mindstone_kbdoc_ready:2 Only part of big.md was indexed.',
      );
    });
  });

  it('states the limits from the gateway answer, not from the page', async () => {
    const first = await mount();
    expect(screen.getByTestId('ms-kbdocs-limits').textContent).toBe(
      `com_mindstone_kbdoc_limits:com_mindstone_kbdoc_and:.md|.txt|com_mindstone_kbdoc_size_mb:5|${BATCH_MAX}`,
    );
    first.unmount();
    mockGet.mockReset();
    await mount(
      answer({
        limits: { ...LIMITS, maxDocumentBytes: 1572864, acceptedTypes: ['.md', '.txt', '.rst'] },
      }),
    );
    expect(screen.getByTestId('ms-kbdocs-limits').textContent).toBe(
      `com_mindstone_kbdoc_limits:com_mindstone_kbdoc_and:.md, .txt|.rst|com_mindstone_kbdoc_size_mb:1.5|${BATCH_MAX}`,
    );
    expect(screen.getByTestId('ms-kbdocs-input')).toHaveAttribute('accept', '.md,.txt,.rst');
    mockPost.mockResolvedValue(added('x.rst'));
    pick([file('x.rst')]);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  });

  it('an older gateway, with no documents or limits: no upload zone, and nothing at all when asked to hide', async () => {
    const old = { sources: { text: ['notes'], urls: [] } };
    const shown = await mount(old);
    expect(screen.getByTestId('ms-kbdocs-unsupported')).toHaveTextContent(
      'com_mindstone_kbdoc_unsupported',
    );
    expect(screen.queryByTestId('ms-kbdocs-zone')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-kbdocs-list')).not.toBeInTheDocument();
    shown.unmount();
    const hidden = await mount(old, { hideWithoutDocuments: true });
    expect(hidden.container).toBeEmptyDOMElement();
  });

  it('shows markup and hidden characters in titles and messages as text', async () => {
    const title = '<img src=x onerror=alert(1)>‮gnp.md';
    await mount(
      answer({
        documents: [{ ...UPLOADED, title }],
        index: { state: 'error', message: '<b>bold</b> failure' },
      }),
    );
    const row = screen.getByTestId(`ms-kbdocs-doc-${UPLOADED.id}`);
    expect(row).toHaveTextContent('<img src=x onerror=alert(1)>\\u{202E}gnp.md');
    expect(row.querySelector('img')).toBeNull();
    expect(screen.getByTestId('ms-kbdocs-index').textContent).toBe('<b>bold</b> failure');
    expect(screen.getByTestId('ms-kbdocs-index').querySelector('b')).toBeNull();
    mockPost.mockRejectedValue(refusal(400, '<i>not</i> text', 'not_text'));
    pick([file('<u>a</u>.md')]);
    await waitFor(() =>
      expect(screen.getByTestId('ms-kbdocs-row-0').textContent).toBe(
        '<u>a</u>.md: <i>not</i> text',
      ),
    );
  });

  it('inside an editor, a refused first read stays an alert, and there is no line under the list (as before the Documents page)', async () => {
    mockGet.mockRejectedValue(refusal(404, 'unknown admin endpoint', 'not_found'));
    const missing = render(<KbDocuments base={BASE} name="notes" />);
    expect(await screen.findByTestId('ms-kbdocs-alert')).toHaveTextContent(
      'unknown admin endpoint',
    );
    expect(screen.queryByTestId('ms-kbdocs-unsupported')).not.toBeInTheDocument();
    missing.unmount();
    mockGet.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    const refused = render(<KbDocuments base={BASE} name="notes" />);
    expect(await screen.findByTestId('ms-kbdocs-alert')).toHaveTextContent(
      'com_mindstone_gateway_unreachable',
    );
    refused.unmount();
    await mount(answer({ documents: [UPLOADED], index: { state: 'ready', entryCount: 3 } }));
    expect(screen.getByTestId('ms-kbdocs-index')).toHaveTextContent('com_mindstone_kbdoc_ready:3');
    expect(screen.queryByTestId('ms-kbdocs-ready-note')).not.toBeInTheDocument();
  });

  it('reads, adds and removes under the base it is given', async () => {
    const shared = '/api/mindstone/admin/knowledgebases/documents/sources';
    mockGet.mockResolvedValue(answer({ documents: [UPLOADED] }));
    mockPost.mockResolvedValue(added('a.md'));
    mockDelete.mockResolvedValue({
      ok: true,
      removed: { id: UPLOADED.id },
      index: { state: 'ready' },
    });
    render(<KbDocuments base="knowledgebases/documents" name="Documents" heading="Documents" />);
    expect(await screen.findByRole('heading', { name: 'Documents' })).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith(shared);
    pick([file('a.md', 'text')]);
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(shared, {
        kind: 'document',
        title: 'a.md',
        content: 'text',
      }),
    );
    await waitFor(() => expect(screen.getByTestId('ms-kbdocs-add')).toBeEnabled());
    fireEvent.click(screen.getByTestId(`ms-kbdocs-remove-${UPLOADED.id}`));
    fireEvent.click(screen.getByTestId(`ms-kbdocs-confirm-${UPLOADED.id}`));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(`${shared}/${UPLOADED.id}`));
    for (const [url] of [...mockGet.mock.calls, ...mockPost.mock.calls, ...mockDelete.mock.calls]) {
      expect(url.startsWith(shared)).toBe(true);
    }
  });
});

describe("a persona's knowledge bases with documents (#279)", () => {
  const ADMIN = '/api/mindstone/admin';
  const KB = { id: 'notes', name: 'Notes', indexed: true, entryCount: 3, sourceCount: 1 };

  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  function serve(sources: Answer) {
    mockGet.mockImplementation((url: string) => {
      if (url === `${ADMIN}/personas/atlas/knowledgebases`)
        return Promise.resolve({ knowledgebases: [KB] });
      if (url === `${ADMIN}/personas/atlas/knowledgebases/notes/sources`)
        return Promise.resolve(sources);
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
  }

  async function open() {
    render(<PrivateKnowledgebases personaId="atlas" advanced={false} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_pkb_sources_named:notes' }),
    );
    await act(async () => {});
  }

  it('an older gateway keeps the old source list and gets no upload zone', async () => {
    serve({
      sources: { text: ['plant-notes'], urls: [{ id: 'site', url: 'https://example.com' }] },
    });
    await open();
    expect(await screen.findByText('plant-notes.md')).toBeInTheDocument();
    expect(screen.getByText('site: https://example.com')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-kbdocs')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-pkb-notes-text')).toBeInTheDocument();
  });

  it('a gateway with documents lists them in place of the file names, and keeps URLs and pasted text', async () => {
    serve(
      answer({
        sources: {
          text: ['doc-0k3j5x9ab-0123456789ab', 'plant/notes'],
          urls: [{ id: 'site', url: 'https://example.com' }],
        },
        documents: [UPLOADED, ON_HOST],
      }),
    );
    await open();
    expect(await screen.findByTestId(`ms-kbdocs-doc-${UPLOADED.id}`)).toHaveTextContent(
      'Handbook.md',
    );
    expect(screen.queryByText('doc-0k3j5x9ab-0123456789ab.md')).not.toBeInTheDocument();
    expect(screen.queryByText('plant/notes.md')).not.toBeInTheDocument();
    expect(screen.getByText('site: https://example.com')).toBeInTheDocument();
    expect(screen.getByTestId('ms-kbdocs-zone')).toBeInTheDocument();
    expect(screen.getByTestId('ms-pkb-notes-text')).toBeInTheDocument();
    expect(screen.getByTestId('ms-pkb-notes-add-text')).toBeInTheDocument();
  });

  it('keeps the knowledge base open while files are being sent, and reloads its line after', async () => {
    serve(answer());
    await open();
    let finish: (value: unknown) => void = () => undefined;
    mockPost.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    pick([file('a.md')]);
    const toggle = screen.getByRole('button', { name: 'com_mindstone_pkb_close_named:notes' });
    await waitFor(() => expect(toggle).toBeDisabled());
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('ms-pkb-create')).toBeDisabled();
    mockGet.mockClear();
    await act(async () => finish(added('a.md')));
    await waitFor(() => expect(toggle).toBeEnabled());
    await waitFor(() =>
      expect(mockGet).toHaveBeenCalledWith(`${ADMIN}/personas/atlas/knowledgebases`),
    );
  });
});
