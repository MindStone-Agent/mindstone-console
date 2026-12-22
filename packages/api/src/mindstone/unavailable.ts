import type { FetchLike } from './replyStatus';

/**
 * A chat that names an agent the user may not use any more (console #263): another user's User agent, a User agent
 * that was deleted, or one that never existed. The MindStone gateway refuses such a turn before anything is stored,
 * with a 404 whose OpenAI-style error has this code, and the same answer for every one of them (MindStone-Agent
 * #391), so it never says whether a User agent exists. The Console shows any answer that isn't 2xx as a model
 * provider failure, so the MindStone endpoint's fetch turns this one refusal into the assistant's reply, in the chat
 * itself: one plain sentence, in the words of the gateway's refusal for a removed agent (#675), that names only the
 * id the chat already names. Every other answer is passed on as it came.
 */
export const MINDSTONE_AGENT_UNAVAILABLE_CODE = 'agent_unavailable';

/**
 * An agent id as the chat names it, by the gateway's id rule. The 64-character cap is the Console's own limit on
 * what it repeats back, not the gateway's: a longer id is answered without naming it.
 */
const AGENT_ID = /^mindstone\/([A-Za-z0-9_.-]{1,64})$/;

/** The reply the chat shows for that refusal. */
export function unavailableAgentText(model: unknown): string {
  const id = typeof model === 'string' ? AGENT_ID.exec(model)?.[1] : undefined;
  return `${id ? `The agent ${id}` : 'This agent'} isn't available. Start a new chat with another agent.`;
}

/** The request's model and whether it asked for a stream, from the JSON body the client sent. */
function requestOf(init: RequestInit | undefined): { model?: unknown; stream: boolean } {
  if (typeof init?.body !== 'string') {
    return { stream: false };
  }
  try {
    const body = JSON.parse(init.body) as { model?: unknown; stream?: unknown };
    return { model: body?.model, stream: body?.stream === true };
  } catch {
    return { stream: false };
  }
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** The reply as the gateway sends its own refusals to the Console: a stream of one chunk, then stop, then done. */
function replyResponse(model: unknown, stream: boolean, url: string): Response {
  const id = `chatcmpl-console-${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  const shownModel = typeof model === 'string' ? model : '';
  const content = unavailableAgentText(model);
  let response: Response;
  if (stream) {
    const chunk = (delta: Record<string, unknown>, finish: string | null) =>
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: shownModel, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    response = new Response(
      `${chunk({ role: 'assistant', content }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );
  } else {
    response = new Response(
      JSON.stringify({
        id,
        object: 'chat.completion',
        created,
        model: shownModel,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  // A Response built here has no url; the provider client may read it (in errors, for one).
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

/**
 * A fetch for the MindStone endpoint: the gateway's `agent_unavailable` refusal of a chat completion becomes the
 * assistant's reply (above). Any other response, and any other request, is returned as it came.
 */
export function wrapMindStoneUnavailableAgentFetch(baseFetch: FetchLike): FetchLike {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const response = await baseFetch(input, init);
    if (response.status !== 404) {
      return response;
    }
    const url = urlOf(input);
    let path = '';
    try {
      path = new URL(url).pathname;
    } catch {
      return response;
    }
    const type = response.headers.get('content-type') ?? '';
    if (!path.endsWith('/chat/completions') || !type.includes('application/json')) {
      return response;
    }
    let code: unknown;
    try {
      code = ((await response.clone().json()) as { error?: { code?: unknown } })?.error?.code;
    } catch {
      return response;
    }
    if (code !== MINDSTONE_AGENT_UNAVAILABLE_CODE) {
      return response;
    }
    const { model, stream } = requestOf(init);
    return replyResponse(model, stream, response.url || url);
  };
}
