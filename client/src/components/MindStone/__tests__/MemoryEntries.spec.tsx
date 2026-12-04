/**
 * The memory viewer: the list of memory files with its filter and paging, and
 * the text of a selected file, shown as plain text. Read only: the section
 * only ever makes GET requests.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MemoryEntries, { FILTER_DELAY_MS, SCAN_LIMIT, entryUrl } from '../MemoryEntries';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));
jest.mock('~/hooks', () => {
  // One function, as the real hook keeps it.
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const BASE = '/api/mindstone/admin';
const LIST = `${BASE}/memory/entries`;

type Entry = {
  id: string;
  title?: string;
  size: number;
  modifiedAt: string;
  indexed?: boolean;
  tooLarge?: boolean;
};

const ENTRIES: Entry[] = [
  {
    id: 'notes/project.md',
    title: 'Project notes',
    size: 2048,
    modifiedAt: '2026-01-02T03:04:05.000Z',
    indexed: true,
  },
  { id: 'MEMORY.md', size: 300, modifiedAt: '2026-01-01T00:00:00.000Z', indexed: false },
  {
    id: 'my notes/plan #1.md',
    title: 'Plan',
    size: 6 * 1024 * 1024,
    modifiedAt: '2025-12-31T00:00:00.000Z',
    tooLarge: true,
  },
];

function listAnswer(entries: Entry[], extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    entries,
    total: entries.length,
    offset: 0,
    limit: 200,
    truncated: false,
    notShown: { links: 0, other: 0 },
    ...extra,
  };
}

function refusal(status: number, error?: string) {
  return { response: { status, data: error === undefined ? {} : { ok: false, error } } };
}

/** Every URL the section asked for, in order. */
const urls = () => mockGet.mock.calls.map(([url]) => String(url));
/** The requests for one entry's text. */
const reads = () => urls().filter((url) => url.startsWith(`${LIST}/`));

/** Answers the list with `list`, and one entry's text with `read`. */
function respond(
  list: (url: string) => unknown,
  read: (url: string) => unknown = () => {
    throw new Error('no entry text was expected');
  },
) {
  mockGet.mockImplementation(async (url: string) =>
    url.startsWith(`${LIST}/`) ? read(url) : list(url),
  );
}

const rows = () => screen.getAllByTestId('ms-mem-entry');
const row = (text: string) => {
  const found = rows().find((button) => button.textContent?.includes(text));
  if (!found) {
    throw new Error(`no row with ${text}`);
  }
  return found;
};

describe('MindStone memory viewer', () => {
  afterEach(() => {
    mockGet.mockReset();
    jest.useRealTimers();
  });

  it('lists the memory files: title or id, id, size, time, and the index and size marks', async () => {
    respond(() => listAnswer(ENTRIES));
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(urls()).toEqual([LIST]);
    expect(rows()).toHaveLength(3);

    const first = row('notes/project.md');
    expect(first.tagName).toBe('BUTTON');
    expect(first).toHaveTextContent('Project notes');
    expect(first).toHaveTextContent('com_mindstone_mem_size_kib 2');
    expect(first).toHaveTextContent(
      `com_mindstone_mem_entry_modified ${new Date('2026-01-02T03:04:05.000Z').toLocaleString()}`,
    );
    expect(first).toHaveTextContent('com_mindstone_mem_entry_indexed');
    expect(first).not.toHaveTextContent('com_mindstone_mem_entry_not_indexed');
    expect(first).not.toHaveTextContent('com_mindstone_mem_entry_too_large');

    // No title: the id stands in for it.
    const second = rows()[1];
    expect(second.textContent?.startsWith('MEMORY.mdMEMORY.md')).toBe(true);
    expect(second).toHaveTextContent('com_mindstone_mem_size_bytes 300');
    expect(second).toHaveTextContent('com_mindstone_mem_entry_not_indexed');

    // The index could not be read for this one: no mark either way.
    const third = row('my notes/plan #1.md');
    expect(third).toHaveTextContent('com_mindstone_mem_size_mib 6');
    expect(third).toHaveTextContent('com_mindstone_mem_entry_too_large');
    expect(third).not.toHaveTextContent('indexed');

    expect(screen.getByTestId('ms-mem-count')).toHaveTextContent(
      'com_mindstone_mem_entries_count 3 3',
    );
    expect(screen.getByTestId('ms-mem-entries')).toHaveTextContent(
      'com_mindstone_mem_entries_intro',
    );
    expect(screen.queryByTestId('ms-mem-more')).not.toBeInTheDocument();
    // Nothing is selected, and no entry text was asked for.
    expect(screen.queryByTestId('ms-mem-shown')).not.toBeInTheDocument();
    expect(reads()).toEqual([]);
  });

  it('says how many items the recall index holds only when there are some', async () => {
    respond(() =>
      listAnswer(ENTRIES, {
        notShown: { links: 0, other: 0, transcriptChunks: 1200, scopedChunks: 0 },
      }),
    );
    const { unmount } = render(<MemoryEntries />);
    expect(await screen.findByTestId('ms-mem-not-shown')).toHaveTextContent(
      `com_mindstone_mem_entries_not_shown ${new Intl.NumberFormat().format(1200)} 0`,
    );
    unmount();

    // Counts of zero, and counts that are absent (the index could not be read): no sentence.
    for (const notShown of [
      { links: 2, other: 1, transcriptChunks: 0, scopedChunks: 0 },
      { links: 2, other: 1 },
    ]) {
      respond(() => listAnswer(ENTRIES, { notShown }));
      const view = render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      expect(screen.queryByTestId('ms-mem-not-shown')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('says how many items in the memory folder are not listed, only when there are some', async () => {
    for (const [notShown, expected] of [
      [{ links: 2, other: 1 }, 'com_mindstone_mem_entries_skipped 3'],
      [{ links: 0, other: 1200 }, `com_mindstone_mem_entries_skipped ${(1200).toLocaleString()}`],
      [{ links: 1, other: 0 }, 'com_mindstone_mem_entries_skipped_one 1'],
      [{ other: 1, transcriptChunks: 5 }, 'com_mindstone_mem_entries_skipped_one 1'],
      [{ links: 0, other: 0, transcriptChunks: 5, scopedChunks: 5 }, null],
      [{}, null],
      [undefined, null],
    ] as const) {
      respond(() => listAnswer(ENTRIES, { notShown }));
      const view = render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      expect([notShown, screen.queryByTestId('ms-mem-skipped')?.textContent ?? null]).toEqual([
        notShown,
        expected,
      ]);
      view.unmount();
    }
  });

  it('says the folder holds more files than are searched only when the gateway says so', async () => {
    respond(() => listAnswer(ENTRIES, { scanLimited: true }));
    const { unmount } = render(<MemoryEntries />);
    expect((await screen.findByTestId('ms-mem-scan-limited')).textContent).toBe(
      `com_mindstone_mem_entries_scan_limited ${new Intl.NumberFormat().format(SCAN_LIMIT)}`,
    );
    expect(SCAN_LIMIT).toBe(20000);
    unmount();

    // Absent, false, or anything that is not true: no sentence.
    for (const extra of [{}, { scanLimited: false }, { scanLimited: 'true' }, { scanLimited: 1 }]) {
      respond(() => listAnswer(ENTRIES, extra));
      const view = render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      expect(screen.queryByTestId('ms-mem-scan-limited')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('the sentence about searched files goes away when a later answer no longer carries it', async () => {
    jest.useFakeTimers();
    respond((url) => listAnswer(ENTRIES, url === LIST ? { scanLimited: true } : {}));
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-scan-limited');
    fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'plan' } });
    await act(async () => {
      jest.advanceTimersByTime(FILTER_DELAY_MS);
    });
    await waitFor(() => expect(urls()).toEqual([LIST, `${LIST}?q=plan`]));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-mem-scan-limited')).not.toBeInTheDocument(),
    );
  });

  it('sends the filter as q once typing pauses, and starts paging over', async () => {
    jest.useFakeTimers();
    respond((url) => {
      if (url === LIST) {
        return listAnswer(ENTRIES, { total: 500, truncated: true, nextOffset: 200 });
      }
      if (url === `${LIST}?q=plan%20%26%20more`) {
        return listAnswer([ENTRIES[2]], { total: 300, truncated: true, nextOffset: 200 });
      }
      if (url === `${LIST}?q=plan%20%26%20more&offset=200`) {
        return listAnswer([ENTRIES[0]], { total: 300, offset: 200 });
      }
      throw new Error(`unexpected GET ${url}`);
    });
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(screen.getByTestId('ms-mem-more')).toBeInTheDocument();

    const filter = screen.getByTestId('ms-mem-filter');
    expect(filter).toHaveAccessibleName('com_mindstone_mem_filter');
    fireEvent.change(filter, { target: { value: 'pl' } });
    fireEvent.change(filter, { target: { value: ' plan & more ' } });
    // Nothing is sent while typing.
    act(() => {
      jest.advanceTimersByTime(FILTER_DELAY_MS - 1);
    });
    expect(urls()).toEqual([LIST]);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    // One request, from the first entry again: no offset carried over.
    expect(urls()).toEqual([LIST, `${LIST}?q=plan%20%26%20more`]);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent('my notes/plan #1.md');
    expect(screen.getByTestId('ms-mem-count')).toHaveTextContent(
      'com_mindstone_mem_entries_count 1 300',
    );

    // Show more keeps the filter.
    await act(async () => {
      fireEvent.click(screen.getByTestId('ms-mem-more'));
    });
    expect(urls()[2]).toBe(`${LIST}?q=plan%20%26%20more&offset=200`);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByTestId('ms-mem-more')).not.toBeInTheDocument();
  });

  it('says so when nothing matches the filter, and when there are no memory files', async () => {
    jest.useFakeTimers();
    respond(() => listAnswer([]));
    render(<MemoryEntries />);
    expect(await screen.findByTestId('ms-mem-empty')).toHaveTextContent(
      'com_mindstone_mem_entries_none',
    );
    expect(screen.getByTestId('ms-mem-empty')).toHaveAttribute('role', 'status');
    fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'zzz' } });
    await act(async () => {
      jest.advanceTimersByTime(FILTER_DELAY_MS);
    });
    await waitFor(() =>
      expect(screen.getByTestId('ms-mem-empty')).toHaveTextContent(
        'com_mindstone_mem_entries_no_match',
      ),
    );
  });

  it('show more asks for the next offset the gateway gave and adds to the list', async () => {
    const page = (from: number, size: number): Entry[] =>
      Array.from({ length: size }, (_, i) => ({
        id: `n/${from + i}.md`,
        size: 10,
        modifiedAt: '2026-01-01T00:00:00.000Z',
      }));
    respond((url) => {
      if (url === LIST) {
        return listAnswer(page(0, 3), { total: 7, truncated: true, nextOffset: 3 });
      }
      if (url === `${LIST}?offset=3`) {
        // One entry comes again (the folder changed between the two requests): listed once.
        return listAnswer([...page(2, 1), ...page(3, 2)], {
          total: 7,
          offset: 3,
          truncated: true,
          nextOffset: 6,
        });
      }
      if (url === `${LIST}?offset=6`) {
        return listAnswer(page(5, 2), { total: 7, offset: 6 });
      }
      throw new Error(`unexpected GET ${url}`);
    });
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(rows()).toHaveLength(3);

    fireEvent.click(screen.getByTestId('ms-mem-more'));
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(screen.getByTestId('ms-mem-more'));
    await waitFor(() => expect(rows()).toHaveLength(7));
    expect(urls()).toEqual([LIST, `${LIST}?offset=3`, `${LIST}?offset=6`]);
    expect(rows().map((button) => button.textContent?.match(/n\/\d\.md/)?.[0])).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((i) => `n/${i}.md`),
    );
    expect(screen.getByTestId('ms-mem-count')).toHaveTextContent(
      'com_mindstone_mem_entries_count 7 7',
    );
    expect(screen.queryByTestId('ms-mem-more')).not.toBeInTheDocument();
  });

  it('asks for an entry by its id: each name encoded, the slash between names kept', async () => {
    expect(entryUrl('notes/project.md')).toBe(`${LIST}/notes/project.md`);
    expect(entryUrl('my notes/plan #1.md')).toBe(`${LIST}/my%20notes/plan%20%231.md`);
    expect(entryUrl('a/b?c=d&e/100%.md')).toBe(`${LIST}/a/b%3Fc%3Dd%26e/100%25.md`);

    respond(
      () => listAnswer(ENTRIES),
      (url) => ({ ok: true, entry: { id: 'x.md', size: 2 }, content: `text of ${url}` }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(reads()).toEqual([]);

    fireEvent.click(row('notes/project.md'));
    expect(await screen.findByTestId('ms-mem-text')).toHaveTextContent('notes/project.md');
    expect(reads()).toEqual([`${LIST}/notes/project.md`]);
    expect(row('notes/project.md')).toHaveAttribute('aria-current', 'true');
    expect(row('MEMORY.md')).not.toHaveAttribute('aria-current');

    fireEvent.click(row('my notes/plan #1.md'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-mem-text')).toHaveTextContent('my%20notes/plan%20%231.md'),
    );
    expect(reads()).toEqual([`${LIST}/notes/project.md`, `${LIST}/my%20notes/plan%20%231.md`]);
    expect(row('my notes/plan #1.md')).toHaveAttribute('aria-current', 'true');
    expect(row('notes/project.md')).not.toHaveAttribute('aria-current');
    // Only GET requests, and the selection is in neither the address nor storage.
    expect(window.location.href).not.toContain('plan');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('shows the text as text: markup and markdown in it stay characters', async () => {
    const content =
      '# Heading\n\n<script>window.__memoryRan = true</script>\n<img src=x onerror="window.__memoryRan = true">\n**bold** [a link](javascript:alert(1))\n  two spaces kept';
    respond(
      () => listAnswer(ENTRIES),
      () => ({
        ok: true,
        entry: { ...ENTRIES[0] },
        content,
        truncated: false,
        maxBytes: 262144,
        redacted: false,
      }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('notes/project.md'));
    const text = await screen.findByTestId('ms-mem-text');
    expect(text.tagName).toBe('PRE');
    expect(text.textContent).toBe(content);
    // No element was made from the text: one text node and nothing else.
    expect(text.children).toHaveLength(0);
    expect(text.childNodes).toHaveLength(1);
    expect(document.querySelector('script, img, a, strong, h1')).toBeNull();
    expect((window as unknown as { __memoryRan?: boolean }).__memoryRan).toBeUndefined();
    // A labelled block that can be reached and scrolled from the keyboard.
    expect(text).toHaveAccessibleName('com_mindstone_mem_entry_text_label notes/project.md');
    expect(text).toHaveAttribute('tabindex', '0');
    expect(within(screen.getByTestId('ms-mem-shown')).getByRole('heading')).toHaveTextContent(
      'Project notes',
    );
    expect(screen.queryByTestId('ms-mem-truncated')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-mem-redacted')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-mem-too-large')).not.toBeInTheDocument();
  });

  it('shows characters that would not be seen, in the text and in a title', async () => {
    respond(
      () => listAnswer([{ ...ENTRIES[0], title: 'Plan\u202Efdp' }]),
      () => ({ ok: true, entry: { ...ENTRIES[0] }, content: 'a\u200Bb\u202Ec' }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(rows()[0]).toHaveTextContent('Plan\\u{202E}fdp');
    fireEvent.click(rows()[0]);
    expect((await screen.findByTestId('ms-mem-text')).textContent).toBe('a\\u{200B}b\\u{202E}c');
  });

  it('shows such characters in an id everywhere the id is used, the label of the text included', async () => {
    const id = 'no\u202Etes/x\u200B.md';
    const shownId = 'no\\u{202E}tes/x\\u{200B}.md';
    const entry = { id, size: 10, modifiedAt: '2026-01-01T00:00:00.000Z' };
    respond(
      () => listAnswer([entry]),
      () => ({ ok: true, entry, content: 'x' }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    expect(rows()[0].textContent).not.toMatch(/[\u202E\u200B]/);
    expect(rows()[0]).toHaveTextContent(shownId);
    fireEvent.click(rows()[0]);
    const text = await screen.findByTestId('ms-mem-text');
    expect(text.getAttribute('aria-label')).toBe(`com_mindstone_mem_entry_text_label ${shownId}`);
    expect(screen.getByTestId('ms-mem-shown').textContent).not.toMatch(/[\u202E\u200B]/);
    // The request still names the file as it is.
    expect(reads()).toEqual([`${LIST}/no%E2%80%AEtes/x%E2%80%8B.md`]);
  });

  it('says when only the start of a file is shown, and when secrets were masked', async () => {
    respond(
      () => listAnswer(ENTRIES),
      () => ({
        ok: true,
        entry: { ...ENTRIES[0], size: 3 * 1024 * 1024 },
        content: 'token: [redacted secret]',
        truncated: true,
        maxBytes: 262144,
        redacted: true,
      }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('notes/project.md'));
    const truncated = await screen.findByTestId('ms-mem-truncated');
    expect(truncated).toHaveTextContent(
      'com_mindstone_mem_entry_truncated com_mindstone_mem_size_kib 256 com_mindstone_mem_size_mib 3',
    );
    expect(truncated).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('ms-mem-redacted')).toHaveTextContent(
      'com_mindstone_mem_entry_redacted',
    );
    expect(screen.getByTestId('ms-mem-redacted')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('ms-mem-text').textContent).toBe('token: [redacted secret]');
  });

  it('says a file is too large to show, and shows no text for it', async () => {
    respond(
      () => listAnswer(ENTRIES),
      () => ({
        ok: true,
        entry: { ...ENTRIES[2], tooLarge: true },
        tooLarge: true,
        maxBytes: 5 * 1024 * 1024,
      }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('my notes/plan #1.md'));
    expect(await screen.findByTestId('ms-mem-too-large')).toHaveTextContent(
      'com_mindstone_mem_entry_too_large_note com_mindstone_mem_size_mib 6 com_mindstone_mem_size_mib 5',
    );
    expect(screen.queryByTestId('ms-mem-text')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-mem-truncated')).not.toBeInTheDocument();
  });

  it('a selected file that has gone clears the selection, says so, and reads the list again', async () => {
    let gone = false;
    respond(
      () => listAnswer(gone ? ENTRIES.slice(1) : ENTRIES),
      () => {
        gone = true;
        throw refusal(404, 'no such memory entry');
      },
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('notes/project.md'));
    const notice = await screen.findByTestId('ms-mem-entries-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('ms-mem-shown')).not.toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(2));
    // The list was read again, and only now does the notice say so.
    await waitFor(() => expect(notice.textContent).toBe('com_mindstone_mem_entry_gone_reread'));
    expect(rows().some((button) => button.hasAttribute('aria-current'))).toBe(false);
    expect(urls()).toEqual([LIST, `${LIST}/notes/project.md`, LIST]);
    expect(screen.queryByTestId('ms-mem-entries-error')).not.toBeInTheDocument();
  });

  it('does not say the list was read again until it has been, or when reading it failed', async () => {
    let lists = 0;
    let failReload: (reason: unknown) => void = () => undefined;
    respond(
      () => {
        lists += 1;
        return lists === 1
          ? listAnswer(ENTRIES)
          : new Promise((_resolve, reject) => {
              failReload = reject;
            });
      },
      () => {
        throw refusal(404, 'no such memory entry');
      },
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('notes/project.md'));
    // While the list is being read again: the file has gone, and nothing more is claimed.
    const notice = await screen.findByTestId('ms-mem-entries-notice');
    expect(notice.textContent).toBe('com_mindstone_mem_entry_gone');
    await waitFor(() => expect(lists).toBe(2));
    expect(notice.textContent).toBe('com_mindstone_mem_entry_gone');

    await act(async () => {
      failReload(refusal(503, "the memory folder can't be read; fix it on the gateway host"));
    });
    expect(await screen.findByTestId('ms-mem-entries-error')).toHaveTextContent(
      "the memory folder can't be read; fix it on the gateway host",
    );
    expect(screen.getByTestId('ms-mem-entries-notice').textContent).toBe(
      'com_mindstone_mem_entry_gone',
    );
  });

  it('a file that has gone reads the list again with the filter it has now, not the one at the click', async () => {
    jest.useFakeTimers();
    let refuseRead: (reason: unknown) => void = () => undefined;
    respond(
      (url) => {
        if (url === LIST) {
          return listAnswer(ENTRIES);
        }
        if (url === `${LIST}?q=mem`) {
          return listAnswer([ENTRIES[1]]);
        }
        throw new Error(`unexpected GET ${url}`);
      },
      () =>
        new Promise((_resolve, reject) => {
          refuseRead = reject;
        }),
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    // The read starts while the list has no filter, and is still waiting when the filter changes.
    fireEvent.click(row('notes/project.md'));
    fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'mem' } });
    await act(async () => {
      jest.advanceTimersByTime(FILTER_DELAY_MS);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(urls()).toEqual([LIST, `${LIST}/notes/project.md`, `${LIST}?q=mem`]);

    await act(async () => {
      refuseRead(refusal(404, 'no such memory entry'));
    });
    await waitFor(() => expect(urls()).toHaveLength(4));
    expect(urls()[3]).toBe(`${LIST}?q=mem`);
    await waitFor(() =>
      expect(screen.getByTestId('ms-mem-entries-notice').textContent).toBe(
        'com_mindstone_mem_entry_gone_reread',
      ),
    );
    // The box and the list still agree.
    expect(screen.getByTestId('ms-mem-filter')).toHaveValue('mem');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('MEMORY.md');
  });

  describe('two files selected one after the other', () => {
    type Waiting = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
    const A = `${LIST}/notes/project.md`;
    const B = `${LIST}/MEMORY.md`;

    /** Selects the first file, then the second, with both reads still waiting. */
    async function selectBoth() {
      const waiting: Record<string, Waiting> = {};
      respond(
        () => listAnswer(ENTRIES),
        (url) =>
          new Promise((resolve, reject) => {
            waiting[url] = { resolve, reject };
          }),
      );
      render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      fireEvent.click(row('notes/project.md'));
      fireEvent.click(row('MEMORY.md'));
      expect(reads()).toEqual([A, B]);
      await act(async () => {
        waiting[B].resolve({ ok: true, entry: { ...ENTRIES[1] }, content: 'text of the second' });
      });
      expect(screen.getByTestId('ms-mem-text').textContent).toBe('text of the second');
      return waiting;
    }

    it("the first one's late text never replaces the second one's", async () => {
      const waiting = await selectBoth();
      await act(async () => {
        waiting[A].resolve({ ok: true, entry: { ...ENTRIES[0] }, content: 'text of the first' });
      });
      expect(screen.getByTestId('ms-mem-text').textContent).toBe('text of the second');
      expect(within(screen.getByTestId('ms-mem-shown')).getByRole('heading').textContent).toBe(
        'MEMORY.md',
      );
      expect(row('MEMORY.md')).toHaveAttribute('aria-current', 'true');
    });

    it("the first one's late 404 does not clear the second one, or read the list again", async () => {
      const waiting = await selectBoth();
      await act(async () => {
        waiting[A].reject(refusal(404, 'no such memory entry'));
      });
      expect(screen.getByTestId('ms-mem-text').textContent).toBe('text of the second');
      expect(row('MEMORY.md')).toHaveAttribute('aria-current', 'true');
      expect(screen.queryByTestId('ms-mem-entries-notice')).not.toBeInTheDocument();
      expect(urls()).toEqual([LIST, A, B]);
    });

    it("the first one's late error is not shown under the second one", async () => {
      const waiting = await selectBoth();
      await act(async () => {
        waiting[A].reject(refusal(503, 'the first could not be read'));
      });
      expect(screen.getByTestId('ms-mem-text').textContent).toBe('text of the second');
      expect(screen.queryByTestId('ms-mem-read-error')).not.toBeInTheDocument();
    });
  });

  it("shows the gateway's words when an entry cannot be read, and keeps the list", async () => {
    respond(
      () => listAnswer(ENTRIES),
      () => {
        throw refusal(503, "the memory folder can't be read; fix it on the gateway host");
      },
    );
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(row('MEMORY.md'));
    const error = await screen.findByTestId('ms-mem-read-error');
    expect(error).toHaveTextContent("the memory folder can't be read; fix it on the gateway host");
    expect(error).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('ms-mem-text')).not.toBeInTheDocument();
    expect(rows()).toHaveLength(3);
  });

  it('tells a non-admin an entry is for admins, and never shows an answer that is not text', async () => {
    for (const [error, expected] of [
      [{ response: { status: 403, data: { message: 'Forbidden' } } }, 'com_mindstone_admin_only'],
      [
        { response: { status: 400, data: { error: { stack: 'at x' } } } },
        'com_mindstone_gateway_unreachable',
      ],
      [
        { response: { status: 502, data: '<html>bad</html>' } },
        'com_mindstone_gateway_unreachable',
      ],
      [new Error('Network Error at http://x'), 'com_mindstone_gateway_unreachable'],
    ] as const) {
      respond(
        () => listAnswer(ENTRIES),
        () => {
          throw error;
        },
      );
      const view = render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      fireEvent.click(row('MEMORY.md'));
      expect((await screen.findByTestId('ms-mem-read-error')).textContent).toBe(expected);
      view.unmount();
    }
  });

  it("shows the gateway's words when the list cannot be read (503)", async () => {
    respond(() => {
      throw refusal(503, "the memory folder can't be read; fix it on the gateway host");
    });
    render(<MemoryEntries />);
    const error = await screen.findByTestId('ms-mem-entries-error');
    expect(error).toHaveTextContent("the memory folder can't be read; fix it on the gateway host");
    expect(error).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('ms-mem-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-mem-empty')).not.toBeInTheDocument();
  });

  it('tells a non-admin the list is for admins, and says so when the gateway gives no reason', async () => {
    respond(() => {
      throw refusal(403);
    });
    const view = render(<MemoryEntries />);
    expect(await screen.findByTestId('ms-mem-entries-error')).toHaveTextContent(
      'com_mindstone_admin_only',
    );
    view.unmount();
    respond(() => {
      throw new Error('network');
    });
    render(<MemoryEntries />);
    expect(await screen.findByTestId('ms-mem-entries-error')).toHaveTextContent(
      'com_mindstone_gateway_unreachable',
    );
  });

  it('an answer for an earlier filter never replaces the newer one', async () => {
    jest.useFakeTimers();
    let releaseFirst: (value: unknown) => void = () => undefined;
    respond((url) => {
      if (url === LIST) {
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return listAnswer([ENTRIES[1]]);
    });
    render(<MemoryEntries />);
    fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'mem' } });
    await act(async () => {
      jest.advanceTimersByTime(FILTER_DELAY_MS);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(async () => {
      releaseFirst(listAnswer(ENTRIES));
    });
    expect(rows()).toHaveLength(1);
    expect(urls()).toEqual([LIST, `${LIST}?q=mem`]);
  });

  it('a show more still waiting when the filter changes adds nothing, and does not hold the button', async () => {
    jest.useFakeTimers();
    let releaseMore: (value: unknown) => void = () => undefined;
    respond((url) => {
      if (url === LIST) {
        return listAnswer([ENTRIES[0]], { total: 3, nextOffset: 1 });
      }
      if (url === `${LIST}?offset=1`) {
        return new Promise((resolve) => {
          releaseMore = resolve;
        });
      }
      if (url === `${LIST}?q=plan`) {
        return listAnswer([ENTRIES[2]], { total: 2, nextOffset: 1 });
      }
      throw new Error(`unexpected GET ${url}`);
    });
    render(<MemoryEntries />);
    await screen.findByTestId('ms-mem-list');
    fireEvent.click(screen.getByTestId('ms-mem-more'));
    expect(screen.getByTestId('ms-mem-more')).toBeDisabled();
    fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'plan' } });
    await act(async () => {
      jest.advanceTimersByTime(FILTER_DELAY_MS);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent('my notes/plan #1.md');
    await act(async () => {
      releaseMore(listAnswer([ENTRIES[1]], { total: 3 }));
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('my notes/plan #1.md');
    expect(screen.getByTestId('ms-mem-more')).not.toBeDisabled();
  });

  describe('a filter ending in half of a character pair (an emoji cut in two)', () => {
    const half = 'a\ud83d';
    const original = Object.getOwnPropertyDescriptor(String.prototype, 'toWellFormed');
    afterEach(() => {
      if (original) {
        Object.defineProperty(String.prototype, 'toWellFormed', original);
      }
    });

    async function type() {
      jest.useFakeTimers();
      respond((url) => listAnswer(url === LIST ? ENTRIES : []));
      render(<MemoryEntries />);
      await screen.findByTestId('ms-mem-list');
      fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: half } });
      await act(async () => {
        jest.advanceTimersByTime(FILTER_DELAY_MS * 2);
      });
    }

    it('is sent with the half replaced, where the browser can do that', async () => {
      expect(typeof (half as { toWellFormed?: unknown }).toWellFormed).toBe('function');
      expect(() => encodeURIComponent(half)).toThrow();
      await type();
      expect(urls()).toEqual([LIST, `${LIST}?q=a%EF%BF%BD`]);
      await screen.findByTestId('ms-mem-empty');
      expect(screen.queryByTestId('ms-mem-entries-error')).not.toBeInTheDocument();
    });

    it('is not sent where the browser cannot: the list stays as it is, with no error', async () => {
      Object.defineProperty(String.prototype, 'toWellFormed', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      await type();
      expect(urls()).toEqual([LIST]);
      expect(rows()).toHaveLength(3);
      expect(screen.queryByTestId('ms-mem-entries-error')).not.toBeInTheDocument();
      // Typing on to a whole character sends the filter as usual.
      fireEvent.change(screen.getByTestId('ms-mem-filter'), { target: { value: 'a\ud83d\ude00' } });
      await act(async () => {
        jest.advanceTimersByTime(FILTER_DELAY_MS);
      });
      expect(urls()).toEqual([LIST, `${LIST}?q=a%F0%9F%98%80`]);
    });
  });
});
