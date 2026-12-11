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
 * The stream with each gateway status chunk taken out and handed to `sink`; every other byte passes through
 * unchanged. Events are read whole (up to the blank line that ends one), so a status split across network
 * reads is still found.
 */
export function takeMindStoneReplyStatuses(
  body: ReadableStream<Uint8Array>,
  sink: MindStoneReplyStatusSink,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffered = '';
  /** Passes on each whole event in `buffered`, keeping a partial one; a status event is handed to the sink. */
  const flushEvents = (
    controller: TransformStreamDefaultController<Uint8Array>,
    final: boolean,
  ) => {
    let out = '';
    for (;;) {
      const match = /\r?\n\r?\n/.exec(buffered);
      if (match == null) {
        break;
      }
      const end = match.index + match[0].length;
      const event = buffered.slice(0, end);
      buffered = buffered.slice(end);
      const status = statusOfEvent(event);
      if (status) {
        try {
          sink(status);
        } catch {
          // A sink that fails loses the status line, never the reply.
        }
        continue;
      }
      out += event;
    }
    if (final && buffered) {
      out += buffered;
      buffered = '';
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

/** The status in one SSE event, read from its `data:` lines. */
function statusOfEvent(event: string): MindStoneReplyStatus | undefined {
  if (!event.includes('"mindstone"')) {
    return undefined;
  }
  const data = event
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  try {
    return readMindStoneReplyStatus(JSON.parse(data));
  } catch {
    return undefined;
  }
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
    return new Response(takeMindStoneReplyStatuses(response.body, sink), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
