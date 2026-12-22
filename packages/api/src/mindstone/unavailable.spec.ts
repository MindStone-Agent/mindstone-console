import { unavailableAgentText, wrapMindStoneUnavailableAgentFetch } from './unavailable';

const CHAT = 'http://gateway.test/v1/chat/completions';
/** The gateway's refusal (MindStone-Agent #391): the same bytes for every reason. */
const refusal = () =>
  new Response(
    JSON.stringify({
      error: {
        message: 'there is no agent with that id that this request can use',
        type: 'invalid_request_error',
        code: 'agent_unavailable',
      },
    }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  );
const body = (model: string, stream: boolean) => ({
  method: 'POST',
  body: JSON.stringify({ model, stream, messages: [{ role: 'user', content: 'hi' }] }),
});

describe('wrapMindStoneUnavailableAgentFetch (console #263)', () => {
  it('a streamed chat refused with agent_unavailable becomes the reply, as a stream', async () => {
    const fetch = wrapMindStoneUnavailableAgentFetch(async () => refusal());
    const response = await fetch(CHAT, body('mindstone/ua-abc123def456', true));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const frames = (await response.text()).split('\n\n').filter(Boolean);
    expect(frames).toHaveLength(3);
    const first = JSON.parse(frames[0].slice('data: '.length));
    expect(first.choices[0].delta).toEqual({
      role: 'assistant',
      content: "The agent ua-abc123def456 isn't available. Start a new chat with another agent.",
    });
    expect(first.model).toBe('mindstone/ua-abc123def456');
    expect(JSON.parse(frames[1].slice('data: '.length)).choices[0].finish_reason).toBe('stop');
    expect(frames[2]).toBe('data: [DONE]');
    expect(response.url).toBe(CHAT);
  });

  it('a chat not streamed gets the reply as a chat completion', async () => {
    const fetch = wrapMindStoneUnavailableAgentFetch(async () => refusal());
    const response = await fetch(CHAT, body('mindstone/nobody', false));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.object).toBe('chat.completion');
    expect(json.choices[0].message).toEqual({
      role: 'assistant',
      content: "The agent nobody isn't available. Start a new chat with another agent.",
    });
  });

  it('the text names only an id by the gateway rule, else no id at all', () => {
    expect(unavailableAgentText('mindstone/scout')).toBe(
      "The agent scout isn't available. Start a new chat with another agent.",
    );
    for (const model of ['mindstone/a b', 'mindstone/<b>x</b>', `mindstone/${'a'.repeat(65)}`, 7]) {
      expect(unavailableAgentText(model)).toBe(
        "This agent isn't available. Start a new chat with another agent.",
      );
    }
  });

  it('any other 404 is passed on as it came', async () => {
    const other = new Response(
      JSON.stringify({
        error: { message: 'nope', type: 'invalid_request_error', code: 'model_not_found' },
      }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    );
    const fetch = wrapMindStoneUnavailableAgentFetch(async () => other.clone());
    const response = await fetch(CHAT, body('mindstone/scout', true));
    expect([response.status, await response.text()]).toEqual([404, await other.text()]);
  });

  it('the same refusal on another path, or an answer that is not 404, is passed on', async () => {
    const onModels = await wrapMindStoneUnavailableAgentFetch(async () => refusal())(
      'http://gateway.test/v1/models',
    );
    expect([onModels.status, await onModels.text()]).toEqual([404, await refusal().text()]);
    const ok = new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const passed = await wrapMindStoneUnavailableAgentFetch(async () => ok.clone())(
      CHAT,
      body('mindstone/x', true),
    );
    expect([passed.status, await passed.text()]).toEqual([200, '{}']);
  });
});
