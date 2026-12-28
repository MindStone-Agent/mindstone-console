/**
 * A stand-in MindStone gateway for e2e/specs/mindstone (console #263). It records the model of every chat it is sent
 * and answers as the MindStone-Agent gateway does at the commits below, for the agents of one fixed install. Its
 * answers copy these ranges, so a change on the gateway side shows as drift here:
 *
 * MindStone-Agent fcb0bdf9f7d3e253ded6acbee8c8f6d59f6a9be7 (main, with removed agents, #675 / MindStone-Agent #709,
 * and User agents, #558). The removed-agent code below is the same at 867b844c, the release #263 was built against.
 * - packages/mindstone-gateway/src/index.ts:1897-1902 (the first push on :1902), 1905  the model list, one
 *   `mindstone/<agentId>` per agent a caller may address (`mayAddressAgent`, core config/removed-agents.ts:113-118).
 *   Left out: :1902's second push (each agent's `defaultModel`) and :1903 (the install's `routing.defaultModel`),
 *   provider model ids this install doesn't set, and :1904's `mindstone/default` for an install with no agents.
 *   Each entry's `context_length` and `pricing` are added as the gateway's `/v1/models` adds them
 *   (`openAiModelsWithContext`, index.ts:1948-1955, answered at :11357)
 * - index.ts:1906-1910, 1924-1928  the model list also holds the caller's own User agents, with their names
 * - index.ts:2137-2148  `agentIdFromModel`: an id the caller can't address, or no configured agent, runs as
 *   `default`; a `ua-` id names that User agent
 * - index.ts:2846-2855  who is told: an Admin always, a User only for an agent Users could use when it was removed
 * - index.ts:11584-11605  the Console's request (it forwards a role) gets the refusal as a 200 assistant reply,
 *   streamed when asked (`openAiStreamFrames`, index.ts:681-687); nothing is stored and no model is asked
 * - packages/mindstone-core/src/config/removed-agents.ts:96-100  the text, "<Name> was removed. Start a new chat
 *   with another agent."
 * - core config/removed-agents.ts:75-82  a configured id or `default` is never refused
 * - index.ts:2857-2861  anyone else's request for a User agent goes on to the store check
 * - index.ts:3656-3674, 11612-11625  the store check: a `ua-` id the caller doesn't own (another user's, a deleted
 *   one, one that never existed) gets the same 404 for every reason, `agent_unavailable`, before anything is stored
 *   (scripts/smoke-user-agents-routes.sh:1023, GR6, pins the deleted id as byte-for-byte the unknown id's answer)
 * - index.ts:1427-1461, 11785-11793, 12138-12153  an Admin's model the gateway doesn't have (#638), asked by the
 *   Console: the route refuses it before any model is asked, and the refusal is the assistant's reply (200), with
 *   the text "The model <id> isn't available: no model provider on this gateway has it. Choose another model, or
 *   add the provider that serves it." The gateway's 404 `model_not_found` is only for callers that forward no role.
 *
 * What it does not copy: the model's own answer, which is the fixed line "<Name> (<agentId>) answered.", the identity
 * signature check (#394), and storage. "Nothing is stored for a refused turn" is the gateway's guarantee, covered by
 * its own smoke (scripts/smoke-agent-removed.sh T1, T1b, T1g at fcb0bdf9, whose checks are in
 * scripts/smoke-agent-removed-checks.mjs); here a refused turn is recorded as
 * refused and never as answered.
 *
 * Test controls (never on a real gateway): GET /__log, POST /__remove (removes Scout and Vault, with whether Users
 * could use each), POST /__userAgent {owner, id, name}, POST /__deleteUserAgent {id}, GET /__health.
 * Listens on 127.0.0.1:E2E_MINDSTONE_GATEWAY_PORT.
 */
const http = require('node:http');

const port = Number(process.env.E2E_MINDSTONE_GATEWAY_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error('E2E_MINDSTONE_GATEWAY_PORT must be set');
}

const state = {
  /** Configured agents: id -> name. */
  agents: { default: 'Rhea', aria: 'Aria', scout: 'Scout', vault: 'Vault' },
  /** routing.nonOwnerAgents: the agents Users may address, with `default` always. */
  usersMay: ['default', 'aria', 'scout'],
  /** admin/removed-agents.json: id -> { name, usersCouldAsk }. */
  removed: {},
  /** User agents: id -> { owner, name }. */
  userAgents: {},
};
const log = [];

const AGENT_MODEL = /^mindstone\/([A-Za-z0-9_.-]+)$/;
const REMOVED_TAIL = 'was removed. Start a new chat with another agent.';
const AGENT_UNAVAILABLE_TEXT = 'there is no agent with that id that this request can use';

/** A forwarded role "admin" is the owner, any other role is not, none is the owner (identity-signature.ts:326-330). */
function audienceOf(req) {
  const role = req.headers['x-mindstone-user-role'];
  if (role === undefined) return 'owner';
  return String(role).toLowerCase() === 'admin' ? 'owner' : 'non_owner';
}
const mayAddress = (id, audience) =>
  audience === 'owner' || id === 'default' || state.usersMay.includes(id);

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function reply(res, { stream, model, content }) {
  const id = `chatcmpl-notice-${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  if (stream) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
    });
    const chunk = (delta, finish) =>
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.write(chunk({ role: 'assistant', content }, null));
    res.write(chunk({}, 'stop'));
    res.end('data: [DONE]\n\n');
    return;
  }
  send(res, 200, {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
}

function chat(req, res, body) {
  const audience = audienceOf(req);
  const userId = req.headers['x-mindstone-user-id'] ?? null;
  const model = typeof body.model === 'string' ? body.model : 'mindstone/default';
  const stream = body.stream === true;
  const named = AGENT_MODEL.exec(model)?.[1];
  const entry = { audience, userId, model };

  if (model === 'mindstone/title' || model === 'mindstone/summary') {
    log.push({ ...entry, kind: 'utility' });
    // A test's TAG-<word> in the conversation becomes the title, so the conversation list can find the chat.
    const tag = JSON.stringify(body.messages ?? []).match(/TAG-[a-z]+/)?.[0];
    const title = tag ? `Chat ${tag}` : 'Chat';
    return reply(res, { stream, model, content: model === 'mindstone/title' ? title : 'Summary' });
  }
  // Removed (#675): an id that isn't configured, in the record; told to the owner, or a User for a Users' agent.
  const removed = named && !state.agents[named] ? state.removed[named] : undefined;
  if (removed && (audience === 'owner' || removed.usersCouldAsk === true)) {
    log.push({ ...entry, kind: 'refused', code: 'agent_removed' });
    return reply(res, { stream, model, content: `${removed.name} ${REMOVED_TAIL}` });
  }
  // A User agent (#391): only its owner's turn runs; any other is the same 404 before anything is stored.
  if (named && named.startsWith('ua-')) {
    const agent = state.userAgents[named];
    if (!agent || agent.owner !== userId) {
      log.push({ ...entry, kind: 'refused', code: 'agent_unavailable' });
      return send(res, 404, {
        error: {
          message: AGENT_UNAVAILABLE_TEXT,
          type: 'invalid_request_error',
          code: 'agent_unavailable',
        },
      });
    }
    log.push({ ...entry, kind: 'answered', runsAs: named });
    return reply(res, { stream, model, content: `${agent.name} (${named}) answered.` });
  }
  // An Admin's model the gateway doesn't have (#638), from the Console: the refusal is the reply.
  const configured = named && state.agents[named];
  if (audience === 'owner' && !configured) {
    log.push({ ...entry, kind: 'refused', code: 'model_not_found' });
    return reply(res, {
      stream,
      model,
      content: `The model ${model} isn't available: no model provider on this gateway has it. Choose another model, or add the provider that serves it.`,
    });
  }
  const runsAs = configured && mayAddress(named, audience) ? named : 'default';
  log.push({ ...entry, kind: 'answered', runsAs });
  return reply(res, { stream, model, content: `${state.agents[runsAs]} (${runsAs}) answered.` });
}

function models(req, res) {
  const audience = audienceOf(req);
  const userId = req.headers['x-mindstone-user-id'] ?? null;
  const data = Object.keys(state.agents)
    .filter((id) => mayAddress(id, audience))
    .map((id) => ({
      id: `mindstone/${id}`,
      object: 'model',
      created: 0,
      owned_by: 'mindstone-agent',
    }));
  for (const [id, agent] of Object.entries(state.userAgents)) {
    if (agent.owner === userId) {
      data.push({
        id: `mindstone/${id}`,
        object: 'model',
        created: 0,
        owned_by: 'mindstone-agent',
        name: agent.name,
      });
    }
  }
  for (const entry of data) {
    entry.context_length = 1_000_000;
    entry.pricing = { prompt: '0', completion: '0' };
  }
  send(res, 200, { object: 'list', data });
}

http
  .createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const path = new URL(req.url, 'http://gateway').pathname;
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        body = {};
      }
      if (req.method === 'GET' && path === '/__health') return send(res, 200, { ok: true });
      if (req.method === 'GET' && path === '/__log') return send(res, 200, log);
      if (req.method === 'POST' && path === '/__remove') {
        for (const id of ['scout', 'vault']) {
          if (!state.agents[id]) continue;
          state.removed[id] = {
            name: state.agents[id],
            usersCouldAsk: state.usersMay.includes(id),
          };
          delete state.agents[id];
          state.usersMay = state.usersMay.filter((agentId) => agentId !== id);
        }
        return send(res, 200, { ok: true, removed: state.removed });
      }
      if (req.method === 'POST' && path === '/__userAgent') {
        state.userAgents[body.id] = { owner: body.owner, name: body.name };
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/__deleteUserAgent') {
        delete state.userAgents[body.id];
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && path === '/v1/models') return models(req, res);
      if (req.method === 'GET' && path === '/admin/status') {
        const agents = Object.entries(state.agents).map(([agentId, name]) => ({ agentId, name }));
        return send(res, 200, { ok: true, system: { agents } });
      }
      if (req.method === 'POST' && path === '/v1/chat/completions') return chat(req, res, body);
      return send(res, 404, { ok: false, error: 'not in the stand-in gateway' });
    });
  })
  .listen(port, '127.0.0.1', () =>
    console.log(`[e2e] stand-in MindStone gateway on 127.0.0.1:${port}`),
  );
