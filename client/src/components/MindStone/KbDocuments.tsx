/**
 * The documents of one knowledge base (#279): add .md and .txt files by picking or dropping them,
 * see what the knowledge base holds, remove an uploaded document, and watch the index state. The
 * gateway re-indexes by itself after an upload or a removal.
 *
 * Self-contained: it reads and writes `<base>/sources` under the admin proxy, so the same component
 * serves any knowledge base whose routes have that shape. Limits and accepted types always come from
 * the gateway's answer. A gateway that answers without them is an older one that takes no documents.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const ADMIN = '/api/mindstone/admin';
/** The most files one pick or drop may hold; the Console's own number, not the gateway's. */
export const BATCH_MAX = 20;
/** How often the index state is asked for while it says indexing, and for how long. */
export const POLL_MS = 3000;
export const POLL_MAX = 100;
/** A poll that has not answered after this long no longer holds the next one back. */
export const POLL_STALE_MS = 30_000;
/** How much of a gateway message is shown. */
const MESSAGE_MAX = 300;

type KbDocument = { id: string; title: string; size: number; addedAt: string; uploaded: boolean };
type KbIndex = {
  state: 'indexing' | 'ready' | 'error';
  message?: string;
  entryCount?: number;
  indexedAt?: string;
};
type KbLimits = { maxDocumentBytes: number; acceptedTypes: string[] };
type SourcesAnswer = { documents?: unknown; index?: unknown; limits?: unknown };
/**
 * The three fields sit beside `sources` in the gateway's answer; inside it is read too. `exists` is
 * false for a knowledge base that is only made by its first upload.
 */
export type SourcesResponse = SourcesAnswer & { sources?: SourcesAnswer; exists?: unknown };
/** What this component shows of an answer. */
export type Loaded = { documents?: KbDocument[]; index?: KbIndex; limits?: KbLimits };
type Row = {
  key: number;
  name: string;
  state: 'waiting' | 'uploading' | 'added' | 'failed' | 'not_sent';
  note?: string;
};

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' && data.error ? data.error : undefined;
}

function errorStatus(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } })?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

function short(text: string): string {
  const chars = Array.from(text);
  return chars.length > MESSAGE_MAX ? `${chars.slice(0, MESSAGE_MAX).join('')}…` : text;
}

/** Only the fields this page uses, and only in the shapes it expects. */
function readAnswer(answer: SourcesAnswer | undefined): Loaded {
  const loaded: Loaded = {};
  if (Array.isArray(answer?.documents)) {
    loaded.documents = (answer.documents as Array<Partial<KbDocument> | null>)
      .filter((doc): doc is Partial<KbDocument> => typeof doc?.id === 'string' && doc.id !== '')
      .map((doc) => ({
        id: doc.id as string,
        title: typeof doc.title === 'string' && doc.title ? doc.title : (doc.id as string),
        size: typeof doc.size === 'number' ? doc.size : NaN,
        addedAt: typeof doc.addedAt === 'string' ? doc.addedAt : '',
        uploaded: doc.uploaded === true,
      }));
  }
  const index = answer?.index as Partial<KbIndex> | undefined;
  if (index?.state === 'indexing' || index?.state === 'ready' || index?.state === 'error') {
    loaded.index = {
      state: index.state,
      message: typeof index.message === 'string' && index.message ? index.message : undefined,
      entryCount: typeof index.entryCount === 'number' ? index.entryCount : undefined,
    };
  }
  // Limits are used only when they can be: a size above 0, and at least one type that is a dot and a
  // name. Without them there is no upload zone.
  const limits = answer?.limits as
    | { maxDocumentBytes?: unknown; acceptedTypes?: unknown }
    | undefined;
  const maxDocumentBytes = limits?.maxDocumentBytes;
  const acceptedTypes = (Array.isArray(limits?.acceptedTypes) ? limits.acceptedTypes : []).filter(
    (type): type is string => typeof type === 'string' && type.startsWith('.') && type.length > 1,
  );
  if (
    typeof maxDocumentBytes === 'number' &&
    Number.isFinite(maxDocumentBytes) &&
    maxDocumentBytes > 0 &&
    acceptedTypes.length > 0
  ) {
    loaded.limits = { maxDocumentBytes, acceptedTypes };
  }
  return loaded;
}

function readBytes(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/**
 * The file's text, or null when its bytes are not UTF-8. Decoded strictly: file.text() would put a
 * replacement character where a bad byte was and the document would be stored damaged.
 */
function decodeText(bytes: ArrayBuffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

export default function KbDocuments({
  base,
  name,
  heading,
  hideWithoutDocuments = false,
  ownPage = false,
  readyNote,
  reloadKey,
  onChanged,
  onBusy,
  onLoaded,
}: {
  /** The knowledge base's routes under the admin proxy, each segment already encoded: `personas/<persona>/knowledgebases/<kb>`. */
  base: string;
  /** What to call the knowledge base in button labels. */
  name: string;
  heading?: string;
  /** Render nothing when the gateway's answer has no `documents` (an older gateway). */
  hideWithoutDocuments?: boolean;
  /**
   * On a page of its own rather than inside an editor. The first read says what the page can do: a
   * 404 is a gateway without these routes, shown as one that takes no documents, and the Console's
   * own 403 reads as it does on the other pages.
   */
  ownPage?: boolean;
  /** A line under the list, shown while it holds a document and the index is ready. */
  readyNote?: string;
  /**
   * Read the knowledge base again when this number changes: whoever changed it by another route (a
   * pasted text, a URL, an ingest) raises it.
   */
  reloadKey?: number;
  /** After an upload batch, a removal, or indexing that ended: whoever shows this KB elsewhere reloads. */
  onChanged?: () => void;
  /** True while a batch of files is being sent. */
  onBusy?: (busy: boolean) => void;
  /**
   * Each answer to a read of the sources, as it is shown: the answer itself, for whoever shows other
   * parts of it, and what this component took from it. This component is the one reader.
   */
  onLoaded?: (answer: SourcesResponse, shown: Loaded) => void;
}) {
  const localize = useLocalize();
  const url = `${ADMIN}/${base}/sources`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  /** The one line read out while a batch runs and when it ends. */
  const [progress, setProgress] = useState('');
  const [alert, setAlert] = useState('');
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [stillIndexing, setStillIndexing] = useState(false);
  /** The first read was a 404 on a page of its own: the gateway has no such routes. */
  const [missing, setMissing] = useState(false);
  /** Raised by an upload or a removal, so the wait for the index starts over. */
  const [pollEpoch, setPollEpoch] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const limitsId = useId();
  const mounted = useRef(true);
  const cancelled = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Where the focus goes next: back to a document's Remove button, or to Add documents. */
  const [refocus, setRefocus] = useState<{ remove: string } | 'add' | null>(null);
  /**
   * Only the latest read may set the list: an older, slower answer is dropped. An upload or a removal
   * that is answered counts as later than any read asked before it.
   */
  const ticket = useRef(0);
  /**
   * When the poll that is out was asked, 0 for none. The next one waits for it, or a slow gateway
   * would never be heard; one that has not answered in POLL_STALE_MS is waited for no longer.
   */
  const polling = useRef(0);
  const wasIndexing = useRef(false);
  /** The alert a failed read put up, '' for none: a read that succeeds takes down that one only. */
  const readAlert = useRef('');
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const busyChanged = useRef(onBusy);
  busyChanged.current = onBusy;
  const loadedChanged = useRef(onLoaded);
  loadedChanged.current = onLoaded;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Files not yet sent stay unsent once the page is gone.
      cancelled.current = true;
      busyChanged.current?.(false);
    };
  }, []);

  const load = useCallback(
    async (quiet: boolean) => {
      const mine = ++ticket.current;
      try {
        const answer = await request.get<SourcesResponse>(url);
        if (!mounted.current || mine !== ticket.current) {
          return;
        }
        const next = readAnswer({
          documents: answer?.documents ?? answer?.sources?.documents,
          index: answer?.index ?? answer?.sources?.index,
          limits: answer?.limits ?? answer?.sources?.limits,
        });
        if (answer?.exists === false) {
          // Not made yet, so nothing is indexed: no index line, and nothing to wait for.
          next.index = undefined;
        }
        const indexing = next.index?.state === 'indexing';
        if (wasIndexing.current && !indexing) {
          changed.current?.();
        }
        wasIndexing.current = indexing;
        if (!quiet) {
          // What an earlier read could not say, this one has. Any other alert stays.
          const said = readAlert.current;
          readAlert.current = '';
          setAlert((now) => (said && now === said ? '' : now));
        }
        setLoaded(next);
        loadedChanged.current?.(answer ?? {}, next);
      } catch (error) {
        if (!quiet && mounted.current && mine === ticket.current) {
          const status = ownPage ? errorStatus(error) : undefined;
          if (status === 404) {
            setMissing(true);
            return;
          }
          const said = short(
            errorText(error) ??
              localize(
                status === 403 ? 'com_mindstone_admin_only' : 'com_mindstone_gateway_unreachable',
              ),
          );
          readAlert.current = said;
          setAlert(said);
        }
      }
    },
    [url, localize, ownPage],
  );

  useEffect(() => {
    setLoaded(null);
    setMissing(false);
    wasIndexing.current = false;
    void load(false);
  }, [load]);

  const lastReloadKey = useRef(reloadKey);
  useEffect(() => {
    if (reloadKey === lastReloadKey.current) {
      return;
    }
    lastReloadKey.current = reloadKey;
    void load(false);
  }, [reloadKey, load]);

  const indexing = loaded?.index?.state === 'indexing';
  useEffect(() => {
    if (!indexing) {
      return;
    }
    setStillIndexing(false);
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      if (polls > POLL_MAX) {
        clearInterval(timer);
        setStillIndexing(true);
        return;
      }
      const asked = Date.now();
      if (polling.current && asked - polling.current < POLL_STALE_MS) {
        return;
      }
      polling.current = asked;
      void load(true).finally(() => {
        if (polling.current === asked) {
          polling.current = 0;
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [indexing, pollEpoch, load]);

  /** The gateway's answer to an upload or a removal says indexing: shown at once, then polled. */
  const showIndex = (index: unknown, change: (documents: KbDocument[]) => KbDocument[]) => {
    const next = readAnswer({ index }).index ?? { state: 'indexing' as const };
    // A read asked before this answer does not know the change: it is dropped when it lands.
    ticket.current += 1;
    // Nor is it waited for: the wait for the index starts over with a poll of its own.
    polling.current = 0;
    wasIndexing.current = next.state === 'indexing';
    setLoaded((now) =>
      now ? { ...now, index: next, documents: change(now.documents ?? []) } : now,
    );
    setPollEpoch((epoch) => epoch + 1);
  };

  const sizeText = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) {
      return '';
    }
    if (bytes < 1024) {
      return localize('com_mindstone_kbdoc_size_bytes', { 0: String(bytes) });
    }
    const kb = bytes / 1024;
    return kb < 1024
      ? localize('com_mindstone_kbdoc_size_kb', { 0: String(Number(kb.toFixed(1))) })
      : localize('com_mindstone_kbdoc_size_mb', { 0: String(Number((kb / 1024).toFixed(1))) });
  };

  const limits = loaded?.limits;
  const typesText = (types: string[]): string =>
    types.length < 2
      ? (types[0] ?? '')
      : localize('com_mindstone_kbdoc_and', {
          0: types.slice(0, -1).join(', '),
          1: types[types.length - 1],
        });

  const addFiles = async (files: File[]) => {
    if (!limits || running || removing || files.length === 0) {
      return;
    }
    setAlert('');
    setProgress('');
    setConfirming(null);
    if (files.length > BATCH_MAX) {
      setRows([]);
      setAlert(
        localize('com_mindstone_kbdoc_too_many', {
          0: String(files.length),
          1: String(BATCH_MAX),
        }),
      );
      return;
    }
    const accepted = limits.acceptedTypes.map((type) => type.toLowerCase());
    const batch: Row[] = files.map((file, key) => {
      const lower = file.name.toLowerCase();
      if (!accepted.some((type) => lower.endsWith(type) && lower.length > type.length)) {
        return {
          key,
          name: file.name,
          state: 'failed',
          note: localize('com_mindstone_kbdoc_refused_type', {
            0: typesText(limits.acceptedTypes),
          }),
        };
      }
      if (file.size === 0) {
        return {
          key,
          name: file.name,
          state: 'failed',
          note: localize('com_mindstone_kbdoc_refused_empty'),
        };
      }
      if (file.size > limits.maxDocumentBytes) {
        return {
          key,
          name: file.name,
          state: 'failed',
          note: localize('com_mindstone_kbdoc_refused_large', {
            0: sizeText(limits.maxDocumentBytes),
          }),
        };
      }
      return { key, name: file.name, state: 'waiting' };
    });
    const set = (key: number, state: Row['state'], note?: string) => {
      batch[key] = { ...batch[key], state, note };
      if (mounted.current) {
        setRows([...batch]);
      }
    };
    const toSend = batch.filter((row) => row.state === 'waiting').map((row) => row.key);
    cancelled.current = false;
    setRows([...batch]);
    setRunning(true);
    busyChanged.current?.(true);
    let sent = 0;
    // One after another: the gateway takes one document a request, and the order stays the admin's.
    for (const key of toSend) {
      if (cancelled.current) {
        set(key, 'not_sent');
        continue;
      }
      sent += 1;
      set(key, 'uploading');
      if (mounted.current) {
        setProgress(
          localize('com_mindstone_kbdoc_progress', { 0: String(sent), 1: String(toSend.length) }),
        );
      }
      let content: string | null;
      try {
        content = decodeText(await readBytes(files[key]));
      } catch {
        set(key, 'failed', localize('com_mindstone_kbdoc_refused_unreadable'));
        continue;
      }
      // A NUL is no part of plain text. UTF-16 text with no mark at its start decodes as UTF-8 full of them.
      if (content === null || content.includes('\u0000')) {
        set(key, 'failed', localize('com_mindstone_kbdoc_refused_not_text'));
        continue;
      }
      try {
        const result = (await request.post(url, {
          kind: 'document',
          title: files[key].name,
          content,
        })) as { document?: unknown; index?: unknown };
        set(key, 'added');
        if (mounted.current) {
          const added = readAnswer({ documents: [result?.document] }).documents ?? [];
          showIndex(result?.index, (documents) => [
            ...added,
            ...documents.filter((doc) => !added.some((one) => one.id === doc.id)),
          ]);
        }
      } catch (error) {
        set(key, 'failed', short(errorText(error) ?? localize('com_mindstone_kbdoc_failed')));
      }
    }
    if (!mounted.current) {
      return;
    }
    const addedCount = batch.filter((row) => row.state === 'added').length;
    setProgress(
      localize('com_mindstone_kbdoc_summary', {
        0: String(addedCount),
        1: String(batch.length - addedCount),
      }),
    );
    setRunning(false);
    busyChanged.current?.(false);
    await load(true);
    changed.current?.();
  };

  const remove = async (id: string) => {
    setRemoving(true);
    setAlert('');
    try {
      const result = (await request.delete(`${url}/${encodeURIComponent(id)}`)) as {
        index?: unknown;
      };
      if (!mounted.current) {
        return;
      }
      setConfirming(null);
      // Its row is gone, so the focus goes to Add documents, once that button is on again.
      setRefocus('add');
      showIndex(result?.index, (documents) => documents.filter((doc) => doc.id !== id));
      await load(true);
      changed.current?.();
    } catch (error) {
      if (mounted.current) {
        setAlert(short(errorText(error) ?? localize('com_mindstone_kbdoc_remove_failed')));
      }
    } finally {
      if (mounted.current) {
        setRemoving(false);
      }
    }
  };

  useEffect(() => {
    if (refocus === 'add' && !running && !removing) {
      // Only when the focus was left with nothing, or is still in here: a user who has gone on to
      // another control keeps their place.
      const active = document.activeElement;
      if (!active || active === document.body || root.current?.contains(active)) {
        addButton.current?.focus();
      }
      setRefocus(null);
    }
  }, [refocus, running, removing]);

  if (!loaded && missing) {
    return (
      <p className="text-sm text-text-secondary" data-testid="ms-kbdocs-unsupported">
        {localize('com_mindstone_kbdoc_unsupported')}
      </p>
    );
  }
  if (!loaded) {
    return alert ? (
      <p role="alert" className="text-sm text-status-error" data-testid="ms-kbdocs-alert">
        {visibleText(alert)}
      </p>
    ) : null;
  }
  if (!loaded.documents && hideWithoutDocuments) {
    // Nothing of this component is shown, but a read that failed is still said.
    return alert ? (
      <p role="alert" className="text-sm text-status-error" data-testid="ms-kbdocs-alert">
        {visibleText(alert)}
      </p>
    ) : null;
  }

  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-2 py-1 text-sm disabled:opacity-50';
  const danger = 'rounded bg-red-600 px-2 py-1 text-sm text-white disabled:opacity-50';
  const index = loaded.index;
  const locked = running || removing;
  const rowText: Record<Row['state'], string> = {
    waiting: localize('com_mindstone_kbdoc_waiting'),
    uploading: localize('com_mindstone_kbdoc_uploading'),
    added: localize('com_mindstone_kbdoc_added'),
    failed: '',
    not_sent: localize('com_mindstone_kbdoc_not_sent'),
  };

  return (
    <div ref={root} className="flex flex-col gap-2" data-testid="ms-kbdocs">
      {heading && <h5 className="text-sm font-medium">{heading}</h5>}
      {limits && !ownPage && (
        <p className="text-xs text-text-secondary" data-testid="ms-kbdocs-auto-indexed">
          {localize('com_mindstone_kbdoc_auto_indexed')}
        </p>
      )}
      {limits ? (
        <div
          className={`flex flex-col gap-1 rounded border border-dashed p-2 ${
            dragging ? 'border-border-heavy bg-surface-secondary' : 'border-border-medium'
          }`}
          data-testid="ms-kbdocs-zone"
          data-dragging={dragging ? 'true' : 'false'}
          onDragOver={(event) => {
            event.preventDefault();
            if (!locked) {
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (files.length === 0 && !locked) {
              // Text or a link was dragged in.
              setAlert(localize('com_mindstone_kbdoc_drop_files'));
              return;
            }
            void addFiles(files);
          }}
        >
          <input
            ref={input}
            type="file"
            multiple
            hidden
            tabIndex={-1}
            aria-hidden="true"
            accept={limits.acceptedTypes.join(',')}
            data-testid="ms-kbdocs-input"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              // The same file can be picked again after a failure.
              event.target.value = '';
              void addFiles(files);
            }}
          />
          <button
            ref={addButton}
            type="button"
            className="rounded px-2 py-3 text-sm disabled:opacity-50"
            disabled={locked}
            aria-label={localize('com_mindstone_kbdoc_add_named', { 0: name })}
            aria-describedby={limitsId}
            data-testid="ms-kbdocs-add"
            onClick={() => input.current?.click()}
          >
            <span className="font-medium">{localize('com_mindstone_kbdoc_add')}</span>{' '}
            <span className="text-text-secondary">{localize('com_mindstone_kbdoc_drop_hint')}</span>
          </button>
          <p id={limitsId} className="text-xs text-text-secondary" data-testid="ms-kbdocs-limits">
            {localize('com_mindstone_kbdoc_limits', {
              0: typesText(limits.acceptedTypes),
              1: sizeText(limits.maxDocumentBytes),
              2: String(BATCH_MAX),
            })}
          </p>
        </div>
      ) : (
        <p className="text-xs text-text-secondary" data-testid="ms-kbdocs-unsupported">
          {localize('com_mindstone_kbdoc_unsupported')}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" data-testid="ms-kbdocs-rows">
          {rows.map((row) => (
            <li key={row.key} data-testid={`ms-kbdocs-row-${row.key}`} data-state={row.state}>
              <span className="font-mono">{visibleText(row.name)}</span>:{' '}
              <span
                className={row.state === 'failed' ? 'text-status-error' : 'text-text-secondary'}
              >
                {row.state === 'failed' ? visibleText(row.note ?? '') : rowText[row.state]}
              </span>
            </li>
          ))}
        </ul>
      )}
      {running && (
        <button
          type="button"
          className={`${secondary} self-start`}
          data-testid="ms-kbdocs-cancel"
          onClick={() => {
            cancelled.current = true;
          }}
        >
          {localize('com_mindstone_kbdoc_cancel_rest')}
        </button>
      )}
      <p role="status" className="text-sm" data-testid="ms-kbdocs-progress">
        {progress}
      </p>
      {alert && (
        <p role="alert" className="text-sm text-status-error" data-testid="ms-kbdocs-alert">
          {visibleText(alert)}
        </p>
      )}
      {/* Two elements, never one whose role changes: a problem is an alert of its own. */}
      {index && index.state !== 'error' && (
        <p role="status" className="text-sm" data-testid="ms-kbdocs-index" data-state={index.state}>
          {index.state === 'indexing' && localize('com_mindstone_kbdoc_indexing')}
          {index.state === 'ready' &&
            (index.entryCount === undefined
              ? localize('com_mindstone_kbdoc_ready_plain')
              : localize('com_mindstone_kbdoc_ready', { 0: String(index.entryCount) }))}
          {index.message && ` ${visibleText(short(index.message))}`}
          {index.state === 'indexing' &&
            stillIndexing &&
            ` ${localize('com_mindstone_kbdoc_still_indexing')}`}
        </p>
      )}
      {index?.state === 'error' && (
        <p
          role="alert"
          className="text-sm text-status-error"
          data-testid="ms-kbdocs-index"
          data-state="error"
        >
          {index.message
            ? visibleText(short(index.message))
            : localize('com_mindstone_kbdoc_index_error')}
        </p>
      )}
      {loaded.documents && (
        <ul
          className="flex flex-col gap-1 text-xs"
          aria-label={localize('com_mindstone_kbdoc_list')}
          data-testid="ms-kbdocs-list"
        >
          {loaded.documents.length === 0 && (
            <li className="text-text-secondary" data-testid="ms-kbdocs-none">
              {localize('com_mindstone_kbdoc_none')}
            </li>
          )}
          {loaded.documents.map((doc) => {
            const added = doc.addedAt ? new Date(doc.addedAt) : undefined;
            const when = added && !Number.isNaN(added.getTime()) ? added.toLocaleString() : '';
            const title = visibleText(doc.title);
            return (
              <li
                key={doc.id}
                className="flex flex-col gap-1"
                data-testid={`ms-kbdocs-doc-${doc.id}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{title}</span>
                  <span className="text-text-secondary">{sizeText(doc.size)}</span>
                  <span className="text-text-secondary">{when}</span>
                  {!doc.uploaded && (
                    <span className="text-text-secondary">
                      {localize('com_mindstone_kbdoc_not_from_page')}
                    </span>
                  )}
                  {doc.uploaded && confirming !== doc.id && (
                    <button
                      type="button"
                      className={secondary}
                      disabled={locked}
                      aria-label={localize('com_mindstone_kbdoc_remove_named', { 0: title })}
                      data-testid={`ms-kbdocs-remove-${doc.id}`}
                      ref={(button) => {
                        if (
                          button &&
                          refocus !== null &&
                          refocus !== 'add' &&
                          refocus.remove === doc.id
                        ) {
                          button.focus();
                          setRefocus(null);
                        }
                      }}
                      onClick={() => {
                        setAlert('');
                        setConfirming(doc.id);
                      }}
                    >
                      {localize('com_mindstone_kbdoc_remove')}
                    </button>
                  )}
                </div>
                {doc.uploaded && confirming === doc.id && (
                  <div className="flex flex-col gap-2 rounded bg-surface-secondary p-2">
                    <p className="text-sm">
                      {localize('com_mindstone_kbdoc_confirm', { 0: title })}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={danger}
                        disabled={locked}
                        data-testid={`ms-kbdocs-confirm-${doc.id}`}
                        onClick={() => void remove(doc.id)}
                      >
                        {localize('com_mindstone_kbdoc_confirm_remove')}
                      </button>
                      <button
                        type="button"
                        className={secondary}
                        disabled={removing}
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- the question just appeared; focus goes to its safe answer
                        autoFocus
                        onClick={() => {
                          setConfirming(null);
                          setRefocus({ remove: doc.id });
                        }}
                      >
                        {localize('com_mindstone_cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {readyNote && index?.state === 'ready' && (loaded.documents?.length ?? 0) > 0 && (
        <p className="text-sm text-text-secondary" data-testid="ms-kbdocs-ready-note">
          {readyNote}
        </p>
      )}
    </div>
  );
}
