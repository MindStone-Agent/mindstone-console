import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A status the MindStone gateway sends about the reply it is streaming (MindStone-Agent #416): a chunk with
 * a top-level `"mindstone": { "status": "reply_held" }` and its text as `delta.reasoning_content`, for example
 * "Writing a proposal for your approval…". The Console shows it as a line under the streaming reply, not as
 * thinking: the chunk is taken out of the model stream and handed to the request's sink, which sends it to the
 * browser as its own event.
 */
export type MindStoneReplyStatus = { status: 'reply_held'; text: string };
export type MindStoneReplyStatusSink = (status: MindStoneReplyStatus) => void;
/** The fetch shape the OpenAI client takes (`configuration.fetch`); the global fetch fits it. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** The SSE event the browser gets for a reply status. */
export const MINDSTONE_REPLY_STATUS_EVENT = 'mindstone_reply_status';

const sinkStorage = new AsyncLocalStorage<MindStoneReplyStatusSink>();

/** Runs `fn` with `sink` receiving the reply statuses of the model calls made inside it. */
export function withMindStoneReplyStatusSink<T>(sink: MindStoneReplyStatusSink, fn: () => T): T {
  return sinkStorage.run(sink, fn);
}

/** True for a custom endpoint that is the MindStone gateway: it forwards the gateway's `x-mindstone-*` headers. */
export function isMindStoneGatewayEndpoint(
  headers: Record<string, unknown> | undefined | null,
): boolean {
  return Object.keys(headers ?? {}).some((name) => name.toLowerCase().startsWith('x-mindstone-'));
}

/** The status a parsed stream chunk carries, if it is a gateway status chunk. */
export function readMindStoneReplyStatus(chunk: unknown): MindStoneReplyStatus | undefined {
  if (chunk == null || typeof chunk !== 'object') {
    return undefined;
  }
  const status = (chunk as { mindstone?: { status?: unknown } }).mindstone?.status;
  if (status !== 'reply_held') {
    return undefined;
  }
  const choices = (chunk as { choices?: Array<{ delta?: { reasoning_content?: unknown } }> })
    .choices;
  const text = choices?.[0]?.delta?.reasoning_content;
  return { status, text: typeof text === 'string' ? text.trim() : '' };
}

/**
 * Where the first event in `text` ends (just past the blank line that ends it), scanning from `from`; -1 when no
 * whole event is there yet. A line ends at CRLF, LF or a lone CR (SSE allows all three); a CR at the very end waits
 * for the next read (a LF may follow it), unless the stream has ended.
 */
function eventEnd(text: string, from: number, final: boolean): { end: number; scanned: number } {
  // 1 or 2: a line break of that length at `at`; 0: none; -1: can't tell until more text arrives.
  const breakAt = (at: number): number => {
    if (at >= text.length) return final ? 0 : -1;
    const char = text[at];
    if (char === '\n') return 1;
    if (char !== '\r') return 0;
    if (at + 1 < text.length) return text[at + 1] === '\n' ? 2 : 1;
    return final ? 1 : -1;
  };
  let at = from;
  while (at < text.length) {
    const first = breakAt(at);
    if (first < 0) return { end: -1, scanned: at };
    if (first === 0) {
      at += 1;
      continue;
    }
    const second = breakAt(at + first);
    if (second < 0) return { end: -1, scanned: at };
    if (second > 0) return { end: at + first + second, scanned: at + first + second };
    at += first;
  }
  return { end: -1, scanned: at };
}

/**
 * The stream with each gateway status event taken out and handed to `sink`. Events are read whole (up to the blank
 * line that ends one, at CRLF, LF or CR line ends), so a status split across network reads is still found. Every
 * other event passes through as it came. A status event that also carries content or tool calls (the gateway
 * sends none) is passed on without its status fields, never dropped: its `data:` lines become one line holding the
 * chunk minus `mindstone` and `reasoning_content`, and its other lines (`event:`, `id:`, `retry:`, comments) stay.
 *
 * Limits, stated: the stream is decoded and encoded again as UTF-8, so a byte-order mark is dropped and invalid
 * UTF-8 becomes U+FFFD (the gateway writes valid UTF-8 JSON, with no BOM). An event read in many small pieces is
 * kept as one growing string, which costs more than linear time on a very large event; the gateway's events are
 * small, so that doesn't arise in practice.
 */
export function takeMindStoneReplyStatuses(
  body: ReadableStream<Uint8Array>,
  sink: MindStoneReplyStatusSink,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffered = '';
  /** How far `buffered` is known to hold no event end (a large event isn't scanned again on every read). */
  let scanned = 0;
  /** Passes on each whole event in `buffered`, keeping a partial one; a status event is handed to the sink. */
  const flushEvents = (
    controller: TransformStreamDefaultController<Uint8Array>,
    final: boolean,
  ) => {
    let out = '';
    for (;;) {
      const found = eventEnd(buffered, scanned, final);
      if (found.end < 0) {
        scanned = found.scanned;
        break;
      }
      const event = buffered.slice(0, found.end);
      buffered = buffered.slice(found.end);
      scanned = 0;
      const taken = statusOfEvent(event);
      if (taken) {
        try {
          sink(taken.status);
        } catch {
          // A sink that fails loses the status line, never the reply.
        }
        out += taken.forward ?? '';
        continue;
      }
      out += event;
    }
    if (final && buffered) {
      out += buffered;
      buffered = '';
      scanned = 0;
    }
    if (out) {
      controller.enqueue(encoder.encode(out));
    }
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffered += decoder.decode(chunk, { stream: true });
        flushEvents(controller, false);
      },
      flush(controller) {
        buffered += decoder.decode();
        flushEvents(controller, true);
      },
    }),
  );
}

/**
 * The status in one SSE event, read from its `data:` lines, and what to pass on instead: nothing, or, when the
 * chunk also carries content or tool calls, the chunk without its status fields.
 */
function statusOfEvent(
  event: string,
): { status: MindStoneReplyStatus; forward?: string } | undefined {
  if (!event.includes('"mindstone"')) {
    return undefined;
  }
  const data = event
    .split(/\r\n|\r|\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  let chunk: unknown;
  try {
    chunk = JSON.parse(data);
  } catch {
    return undefined;
  }
  const status = readMindStoneReplyStatus(chunk);
  if (!status) {
    return undefined;
  }
  const parsed = chunk as {
    mindstone?: unknown;
    choices?: Array<{ delta?: Record<string, unknown> }>;
  };
  const delta = parsed.choices?.[0]?.delta;
  const carries =
    (typeof delta?.content === 'string' && delta.content !== '') ||
    (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0);
  if (!carries) {
    return { status };
  }
  const { mindstone: _status, ...rest } = parsed;
  const { reasoning_content: _reasoning, ...keptDelta } = delta ?? {};
  const kept = {
    ...rest,
    choices: [{ ...parsed.choices![0], delta: keptDelta }, ...(parsed.choices ?? []).slice(1)],
  };
  return { status, forward: withData(event, JSON.stringify(kept)) };
}

/**
 * `event` with its `data:` lines replaced by one `data:` line holding `data`, where the first one was. Every other
 * line (`event:`, `id:`, `retry:`, a comment) stays, in order, with the event's own line ending.
 */
function withData(event: string, data: string): string {
  const newline = /\r\n|\r|\n/.exec(event)?.[0] ?? '\n';
  const lines = event.split(/\r\n|\r|\n/).filter((line) => line !== '');
  const out: string[] = [];
  let placed = false;
  for (const line of lines) {
    if (line.startsWith('data:')) {
      if (!placed) {
        out.push(`data: ${data}`);
      }
      placed = true;
      continue;
    }
    out.push(line);
  }
  return `${out.join(newline)}${newline}${newline}`;
}

/**
 * A fetch for the MindStone endpoint: a streamed response has its status chunks taken out and sent to the
 * sink of the request that made the call (read when the call is made). With no sink, the response is
 * returned as it came, so the status still reaches the reply as it did before (as thinking).
 */
export function wrapMindStoneReplyStatusFetch(baseFetch: FetchLike): FetchLike {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const sink = sinkStorage.getStore();
    const response = await baseFetch(input, init);
    const type = response.headers.get('content-type') ?? '';
    if (!sink || !response.body || !type.includes('text/event-stream')) {
      return response;
    }
    // The body is already decoded and is changed: its encoding and length headers no longer apply.
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    const wrapped = new Response(takeMindStoneReplyStatuses(response.body, sink), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    // A Response built here has no url; the provider client may read it (in errors, for one).
    Object.defineProperty(wrapped, 'url', { value: response.url });
    return wrapped;
  };
}
