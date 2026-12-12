import {
  readMindStoneReplyStatus,
  isMindStoneGatewayEndpoint,
  takeMindStoneReplyStatuses,
  withMindStoneReplyStatusSink,
  wrapMindStoneReplyStatusFetch,
} from './replyStatus';
import type { FetchLike, MindStoneReplyStatus } from './replyStatus';

const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;
const statusChunk = chunk(
  { reasoning_content: 'Writing a proposal for your approval…\n' },
  { mindstone: { status: 'reply_held' } },
);
const textA = chunk({ role: 'assistant', content: 'Here it is:' });
const thinking = chunk({ reasoning_content: 'Using the read tool…\n' });
const textB = chunk({ content: ' Done.' });
const done = 'data: [DONE]\n\n';

/** A stream that gives `text` in reads of `size` bytes (a status split across reads, at size 7). */
function streamOf(text: string, size = text.length): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}
const readAll = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

describe('MindStone reply statuses', () => {
  it('reads a reply_held chunk, and nothing else', () => {
    expect(readMindStoneReplyStatus(JSON.parse(statusChunk.slice(6)))).toEqual({
      status: 'reply_held',
      text: 'Writing a proposal for your approval…',
    });
    expect(readMindStoneReplyStatus(JSON.parse(thinking.slice(6)))).toBeUndefined();
    expect(readMindStoneReplyStatus({ mindstone: { status: 'other' } })).toBeUndefined();
  });

  it.each([1, 7, 64, 100000])(
    'takes the status out of the stream, whole events at a time, and passes every other byte as it came (reads of %d bytes)',
    async (size) => {
      const statuses: MindStoneReplyStatus[] = [];
      const out = await readAll(
        takeMindStoneReplyStatuses(
          streamOf(textA + statusChunk + thinking + textB + done, size),
          (s) => statuses.push(s),
        ),
      );
      expect(out).toBe(textA + thinking + textB + done);
      expect(statuses).toEqual([
        { status: 'reply_held', text: 'Writing a proposal for your approval…' },
      ]);
    },
  );

  it('keeps an unfinished last event, and keeps the stream when the sink throws', async () => {
    const out = await readAll(
      takeMindStoneReplyStatuses(streamOf(textA + statusChunk + 'data: {"partial"'), () => {
        throw new Error('sink failed');
      }),
    );
    expect(out).toBe(textA + 'data: {"partial"');
  });

  it('finds events ended with CR line ends (SSE allows them), and passes the rest as it came', async () => {
    const cr = (text: string) => text.replace(/\n/g, '\r');
    const statuses: MindStoneReplyStatus[] = [];
    const out = await readAll(
      takeMindStoneReplyStatuses(streamOf(cr(textA + statusChunk + textB + done), 3), (s) =>
        statuses.push(s),
      ),
    );
    expect(out).toBe(cr(textA + textB + done));
    expect(statuses.map((s) => s.text)).toEqual(['Writing a proposal for your approval…']);
  });

  it('passes on a status chunk that also carries content, without its status fields', async () => {
    const both = chunk(
      { content: 'Kept text.', reasoning_content: 'Writing a proposal for your approval…\n' },
      { mindstone: { status: 'reply_held' } },
    );
    const statuses: MindStoneReplyStatus[] = [];
    const out = await readAll(
      takeMindStoneReplyStatuses(streamOf(textA + both + done, 5), (s) => statuses.push(s)),
    );
    expect(statuses).toHaveLength(1);
    expect(out.startsWith(textA)).toBe(true);
    const forwarded = JSON.parse(out.slice(textA.length).split('\n\n')[0].slice(6));
    expect(forwarded.choices[0].delta).toEqual({ content: 'Kept text.' });
    expect(forwarded.mindstone).toBeUndefined();
    expect(out.endsWith(done)).toBe(true);
  });

  it("keeps a forwarded status event's other lines (event:, id:, retry:, a comment), with its line endings", async () => {
    const data = JSON.stringify({
      id: 'c1',
      choices: [{ index: 0, delta: { content: 'Kept.', reasoning_content: 'Writing…\n' } }],
      mindstone: { status: 'reply_held' },
    });
    const event = `: note\r\nevent: message\r\nid: 42\r\nretry: 1000\r\ndata: ${data}\r\n\r\n`;
    const out = await readAll(takeMindStoneReplyStatuses(streamOf(event + done, 4), () => {}));
    const forwarded = out.slice(0, out.indexOf('\r\n\r\n') + 4);
    expect(
      forwarded.startsWith(': note\r\nevent: message\r\nid: 42\r\nretry: 1000\r\ndata: '),
    ).toBe(true);
    expect(forwarded.endsWith('\r\n\r\n')).toBe(true);
    const line = forwarded.split('\r\n').find((entry) => entry.startsWith('data: '));
    const json = JSON.parse(line!.slice(6));
    expect(json.choices[0].delta).toEqual({ content: 'Kept.' });
    expect(json.mindstone).toBeUndefined();
    expect(out.endsWith(done)).toBe(true);
  });

  it('reads a 2 MB event in 1 KB reads without scanning it again on every read', async () => {
    const big = chunk({ content: 'x'.repeat(2_000_000) });
    const started = Date.now();
    const out = await readAll(
      takeMindStoneReplyStatuses(streamOf(big + statusChunk + done, 1024), () => {}),
    );
    expect(out).toBe(big + done);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('knows the MindStone endpoint by its x-mindstone headers', () => {
    expect(isMindStoneGatewayEndpoint({ 'x-mindstone-user-id': '{{LIBRECHAT_USER_ID}}' })).toBe(
      true,
    );
    expect(isMindStoneGatewayEndpoint({ 'X-MindStone-History': 'full' })).toBe(true);
    expect(isMindStoneGatewayEndpoint({ authorization: 'x' })).toBe(false);
    expect(isMindStoneGatewayEndpoint(undefined)).toBe(false);
  });

  describe('the fetch', () => {
    const sse = () =>
      Promise.resolve(
        new Response(streamOf(textA + statusChunk + textB + done, 9), {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        }),
      );

    it('sends the status to the sink of the request that made the call, read when the call is made', async () => {
      const statuses: MindStoneReplyStatus[] = [];
      const wrapped = wrapMindStoneReplyStatusFetch(sse as unknown as FetchLike);
      const response = await withMindStoneReplyStatusSink(
        (s) => statuses.push(s),
        () => wrapped('http://gateway/v1/chat/completions'),
      );
      // Read outside the sink's scope: the sink was taken when the call was made.
      expect(await response.text()).toBe(textA + textB + done);
      expect(statuses).toEqual([
        { status: 'reply_held', text: 'Writing a proposal for your approval…' },
      ]);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
    });

    it('keeps the response url, and drops the encoding and length headers of a body it changed', async () => {
      const original = new Response(streamOf(textA + statusChunk + done), {
        headers: {
          'content-type': 'text/event-stream',
          'content-length': '999',
          'content-encoding': 'gzip',
        },
      });
      Object.defineProperty(original, 'url', { value: 'http://gateway/v1/chat/completions' });
      const wrapped = wrapMindStoneReplyStatusFetch((async () => original) as unknown as FetchLike);
      const response = await withMindStoneReplyStatusSink(
        () => {},
        () => wrapped('http://gateway/v1/chat/completions'),
      );
      expect(response.url).toBe('http://gateway/v1/chat/completions');
      expect(response.headers.get('content-length')).toBeNull();
      expect(response.headers.get('content-encoding')).toBeNull();
      expect(await response.text()).toBe(textA + done);
    });

    it('with no sink, returns the response as it came (the status reaches the reply as before)', async () => {
      const wrapped = wrapMindStoneReplyStatusFetch(sse as unknown as FetchLike);
      expect(await (await wrapped('http://gateway/v1/chat/completions')).text()).toBe(
        textA + statusChunk + textB + done,
      );
    });

    it('leaves a response that is not a stream as it came', async () => {
      const json = JSON.stringify({ mindstone: { status: 'reply_held' } });
      const wrapped = wrapMindStoneReplyStatusFetch((() =>
        Promise.resolve(
          new Response(json, { headers: { 'content-type': 'application/json' } }),
        )) as unknown as FetchLike);
      const statuses: MindStoneReplyStatus[] = [];
      const response = await withMindStoneReplyStatusSink(
        (s) => statuses.push(s),
        () => wrapped('http://gateway/v1/models'),
      );
      expect(await response.text()).toBe(json);
      expect(statuses).toEqual([]);
    });
  });
});
