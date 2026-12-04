/**
 * The memory viewer, a section of the Memory page: the agent's memory files,
 * newest first, with a filter, and the text of the one that is selected. Read
 * only. The text is stored content, so it is shown as plain text and never as
 * markdown or HTML, and it is kept in this component's state only.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

type Entry = {
  id: string;
  title?: string;
  size: number;
  modifiedAt: string;
  indexed?: boolean;
  tooLarge?: boolean;
};

type NotShown = {
  links?: number;
  other?: number;
  transcriptChunks?: number;
  scopedChunks?: number;
};

type ListAnswer = {
  entries?: Entry[];
  total?: number;
  nextOffset?: number;
  notShown?: NotShown;
  scanLimited?: boolean;
};

type ReadAnswer = {
  entry?: Entry;
  content?: string;
  truncated?: boolean;
  redacted?: boolean;
  tooLarge?: boolean;
  maxBytes?: number;
};

type Localize = ReturnType<typeof useLocalize>;
type Failure = { status?: number; text?: string };

const BASE = '/api/mindstone/admin';
/** The longest filter the gateway takes. */
const FILTER_MAX = 200;
/** How long typing has to pause before the filter is sent. */
export const FILTER_DELAY_MS = 300;
/** How many files the gateway scans; it says so (scanLimited) when the folder holds more. */
export const SCAN_LIMIT = 20000;

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const secondary = 'rounded border border-border-medium px-3 py-1 text-sm disabled:opacity-50';
const mark = 'rounded border border-border-light px-1.5 py-0.5 text-xs text-text-secondary';

/** The path of one entry: each name encoded, the / between names kept. */
export function entryUrl(id: string): string {
  return `${BASE}/memory/entries/${id.split('/').map(encodeURIComponent).join('/')}`;
}

function listUrl(q: string, offset: number): string {
  const params: string[] = [];
  if (q) {
    params.push(`q=${encodeURIComponent(q)}`);
  }
  if (offset > 0) {
    params.push(`offset=${offset}`);
  }
  return `${BASE}/memory/entries${params.length ? `?${params.join('&')}` : ''}`;
}

/**
 * The filter as it can be sent. Half of a character pair (an emoji cut in two) cannot be
 * encoded: it is replaced where the browser can do that, and otherwise the answer is null.
 */
function sendable(text: string): string | null {
  const wellFormed = (text as { toWellFormed?: () => string }).toWellFormed;
  const whole = typeof wellFormed === 'function' ? wellFormed.call(text) : text;
  try {
    encodeURIComponent(whole);
    return whole;
  } catch {
    return null;
  }
}

function failure(error: unknown): Failure {
  const response = (error as { response?: { status?: number; data?: { error?: unknown } } })
    ?.response;
  const text = response?.data?.error;
  return { status: response?.status, text: typeof text === 'string' ? text : undefined };
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

function sizeText(bytes: unknown, localize: Localize): string {
  const size = count(bytes);
  const number = (value: number) =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
  if (size < 1024) {
    return localize('com_mindstone_mem_size_bytes', { 0: number(size) });
  }
  if (size < 1024 * 1024) {
    return localize('com_mindstone_mem_size_kib', { 0: number(size / 1024) });
  }
  return localize('com_mindstone_mem_size_mib', { 0: number(size / (1024 * 1024)) });
}

function whenText(iso: unknown): string {
  const date = typeof iso === 'string' ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
}

export default function MemoryEntries() {
  const localize = useLocalize();
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | undefined>(undefined);
  const [notShown, setNotShown] = useState<NotShown | undefined>(undefined);
  const [scanLimited, setScanLimited] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [shown, setShown] = useState<ReadAnswer | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Only the newest list request and the newest read may change what is shown. */
  const listRequest = useRef(0);
  const readRequest = useRef(0);
  /** The list is read again when the filter changes, never because the wording function did. */
  const words = useRef(localize);
  words.current = localize;
  /** The filter the list is showing now, for a reload that starts after it changed. */
  const queryNow = useRef(query);
  queryNow.current = query;

  /** True once this request's answer is what the list shows; false when it failed or a newer one took over. */
  const loadList = useCallback(async (q: string, offset: number): Promise<boolean> => {
    const mine = ++listRequest.current;
    try {
      const answer = await request.get<ListAnswer>(listUrl(q, offset));
      if (mine !== listRequest.current) {
        return false;
      }
      const page = Array.isArray(answer?.entries) ? answer.entries : [];
      setEntries((before) => {
        if (offset === 0 || !before) {
          return page;
        }
        // A file changed between two pages can come twice: each id is listed once.
        const have = new Set(before.map((entry) => entry.id));
        return [...before, ...page.filter((entry) => !have.has(entry.id))];
      });
      setTotal(count(answer?.total));
      setNextOffset(typeof answer?.nextOffset === 'number' ? answer.nextOffset : undefined);
      setNotShown(answer?.notShown);
      setScanLimited(answer?.scanLimited === true);
      setListError(null);
      return true;
    } catch (error) {
      if (mine !== listRequest.current) {
        return false;
      }
      // The proxy refuses non-admins (403) before the gateway is ever asked.
      const { status, text } = failure(error);
      setListError(
        status === 403
          ? words.current('com_mindstone_admin_only')
          : (text ?? words.current('com_mindstone_gateway_unreachable')),
      );
      return false;
    } finally {
      if (mine === listRequest.current) {
        setLoadingMore(false);
      }
    }
  }, []);

  // The filter is sent once typing pauses. One that cannot be sent leaves the list as it is.
  useEffect(() => {
    const next = sendable(filter.trim());
    if (next === null || next === query) {
      return;
    }
    const timer = setTimeout(() => setQuery(next), FILTER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [filter, query]);

  // The first page, again whenever the filter changes: paging starts over.
  useEffect(() => {
    setEntries(null);
    setNextOffset(undefined);
    void loadList(query, 0);
  }, [query, loadList]);

  const showMore = () => {
    if (nextOffset === undefined) {
      return;
    }
    setLoadingMore(true);
    void loadList(query, nextOffset);
  };

  const select = async (id: string) => {
    const mine = ++readRequest.current;
    setSelected(id);
    setShown(null);
    setReadError(null);
    setNotice(null);
    try {
      const answer = await request.get<ReadAnswer>(entryUrl(id));
      if (mine === readRequest.current) {
        setShown(answer ?? {});
      }
    } catch (error) {
      if (mine !== readRequest.current) {
        return;
      }
      const { status, text } = failure(error);
      if (status === 404) {
        // The file has gone since it was listed: nothing stays selected, and the list is read
        // again with the filter it has now, which may not be the one it had at the click.
        setSelected(null);
        setNotice(localize('com_mindstone_mem_entry_gone'));
        const reread = await loadList(queryNow.current, 0);
        // Said only once it is true; when the list could not be read, its own error shows.
        if (reread && mine === readRequest.current) {
          setNotice(localize('com_mindstone_mem_entry_gone_reread'));
        }
        return;
      }
      setReadError(
        status === 403
          ? localize('com_mindstone_admin_only')
          : (text ?? localize('com_mindstone_gateway_unreachable')),
      );
    }
  };

  const transcripts = count(notShown?.transcriptChunks);
  const scoped = count(notShown?.scopedChunks);
  const skipped = count(notShown?.links) + count(notShown?.other);
  const selectedEntry = shown?.entry ?? entries?.find((entry) => entry.id === selected);
  const tooLarge = shown?.tooLarge === true || shown?.entry?.tooLarge === true;

  return (
    <section className={card} aria-labelledby="ms-mem-entries" data-testid="ms-mem-entries">
      <h2 id="ms-mem-entries" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_mem_entries_title')}
      </h2>
      <p className="text-sm text-text-secondary">{localize('com_mindstone_mem_entries_intro')}</p>
      {transcripts + scoped > 0 && (
        <p className="mt-1 text-sm text-text-secondary" data-testid="ms-mem-not-shown">
          {localize('com_mindstone_mem_entries_not_shown', {
            0: new Intl.NumberFormat().format(transcripts),
            1: new Intl.NumberFormat().format(scoped),
          })}
        </p>
      )}
      {skipped > 0 && (
        <p className="mt-1 text-sm text-text-secondary" data-testid="ms-mem-skipped">
          {localize(
            skipped === 1
              ? 'com_mindstone_mem_entries_skipped_one'
              : 'com_mindstone_mem_entries_skipped',
            { 0: new Intl.NumberFormat().format(skipped) },
          )}
        </p>
      )}
      {scanLimited && (
        <p className="mt-1 text-sm text-text-secondary" data-testid="ms-mem-scan-limited">
          {localize('com_mindstone_mem_entries_scan_limited', {
            0: new Intl.NumberFormat().format(SCAN_LIMIT),
          })}
        </p>
      )}

      <div className="mt-3 flex flex-col gap-1">
        <label htmlFor="ms-mem-filter" className="text-sm">
          {localize('com_mindstone_mem_filter')}
        </label>
        <input
          id="ms-mem-filter"
          type="search"
          value={filter}
          maxLength={FILTER_MAX}
          autoComplete="off"
          onChange={(event) => setFilter(event.target.value)}
          className="rounded border border-border-medium bg-surface-primary px-2 py-1 text-sm"
          data-testid="ms-mem-filter"
        />
      </div>

      {listError && (
        <p role="alert" className="mt-3 text-red-500" data-testid="ms-mem-entries-error">
          {listError}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm" data-testid="ms-mem-entries-notice">
          {notice}
        </p>
      )}
      {!listError && !entries && (
        <p role="status" className="mt-3 text-sm text-text-secondary">
          {localize('com_mindstone_mem_entries_loading')}
        </p>
      )}
      {!listError && entries && entries.length === 0 && (
        <p role="status" className="mt-3 text-sm text-text-secondary" data-testid="ms-mem-empty">
          {localize(
            query ? 'com_mindstone_mem_entries_no_match' : 'com_mindstone_mem_entries_none',
          )}
        </p>
      )}

      {entries && entries.length > 0 && (
        <>
          <p role="status" className="mt-3 text-xs text-text-secondary" data-testid="ms-mem-count">
            {localize('com_mindstone_mem_entries_count', {
              0: new Intl.NumberFormat().format(entries.length),
              1: new Intl.NumberFormat().format(Math.max(total, entries.length)),
            })}
          </p>
          <ul
            className="mt-1 flex max-h-96 flex-col divide-y divide-border-light overflow-y-auto rounded border border-border-light"
            data-testid="ms-mem-list"
          >
            {entries.map((entry) => {
              const current = entry.id === selected;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-current={current ? 'true' : undefined}
                    onClick={() => void select(entry.id)}
                    className={`flex w-full flex-col gap-0.5 px-2 py-1.5 text-left hover:bg-surface-hover ${
                      current ? 'bg-surface-secondary' : ''
                    }`}
                    data-testid="ms-mem-entry"
                  >
                    <span className="break-words text-sm font-medium">
                      {visibleText(entry.title || entry.id)}
                    </span>
                    <span className="break-all font-mono text-xs text-text-secondary">
                      {visibleText(entry.id)}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
                      <span>{sizeText(entry.size, localize)}</span>
                      {whenText(entry.modifiedAt) && (
                        <span>
                          {localize('com_mindstone_mem_entry_modified', {
                            0: whenText(entry.modifiedAt),
                          })}
                        </span>
                      )}
                      {typeof entry.indexed === 'boolean' && (
                        <span className={mark}>
                          {localize(
                            entry.indexed
                              ? 'com_mindstone_mem_entry_indexed'
                              : 'com_mindstone_mem_entry_not_indexed',
                          )}
                        </span>
                      )}
                      {entry.tooLarge && (
                        <span className={mark}>
                          {localize('com_mindstone_mem_entry_too_large')}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {nextOffset !== undefined && (
            <button
              type="button"
              className={`${secondary} mt-2`}
              disabled={loadingMore}
              onClick={showMore}
              data-testid="ms-mem-more"
            >
              {localize('com_mindstone_mem_entries_more')}
            </button>
          )}
        </>
      )}

      {selected !== null && (
        <div className="mt-4 flex flex-col gap-2" data-testid="ms-mem-shown">
          <h3 id="ms-mem-shown-title" className="break-words text-base font-medium">
            {visibleText(selectedEntry?.title || selected)}
          </h3>
          <p className="break-all font-mono text-xs text-text-secondary">{visibleText(selected)}</p>
          {readError && (
            <p role="alert" className="text-red-500" data-testid="ms-mem-read-error">
              {readError}
            </p>
          )}
          {!readError && !shown && (
            <p role="status" className="text-sm text-text-secondary">
              {localize('com_mindstone_mem_entry_loading')}
            </p>
          )}
          {shown && tooLarge && (
            <p role="status" className="text-sm" data-testid="ms-mem-too-large">
              {localize('com_mindstone_mem_entry_too_large_note', {
                0: sizeText(shown.entry?.size, localize),
                1: sizeText(shown.maxBytes, localize),
              })}
            </p>
          )}
          {shown && !tooLarge && shown.truncated === true && (
            <p role="status" className="text-sm" data-testid="ms-mem-truncated">
              {localize('com_mindstone_mem_entry_truncated', {
                0: sizeText(shown.maxBytes, localize),
                1: sizeText(shown.entry?.size, localize),
              })}
            </p>
          )}
          {shown && !tooLarge && shown.redacted === true && (
            <p role="status" className="text-sm" data-testid="ms-mem-redacted">
              {localize('com_mindstone_mem_entry_redacted')}
            </p>
          )}
          {shown && !tooLarge && typeof shown.content === 'string' && (
            <pre
              role="region"
              aria-label={localize('com_mindstone_mem_entry_text_label', {
                0: visibleText(selected),
              })}
              // Focusable, so the text can be scrolled from the keyboard.
              tabIndex={0}
              className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded border border-border-light bg-surface-secondary p-2 font-mono text-xs [overflow-wrap:anywhere]"
              data-testid="ms-mem-text"
            >
              {visibleText(shown.content)}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
