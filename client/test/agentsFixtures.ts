/**
 * Stubs of the agents routes' answers for the Agents page's write UI, shaped as the gateway sends
 * them: the Admin read routes as released (GET /admin/agents and /admin/agents/options), the write
 * answers as the agents write routes are specified (201 and 200 `{ ok, agent }`), and the User
 * routes with the fields that talking to your own agents adds. Etags have the gateway's real form,
 * a quoted hex string, which is what the Console's proxy accepts as ifMatch.
 */
import type { AgentOptions, AgentView, UserAgentView } from '~/components/MindStone/agents/types';

export const ADMIN_MODEL_NOTE =
  "This agent's model was chosen when it was created and stays fixed, so its memory window and behavior stay consistent. As an Admin, you can change it with Change model.";
export const USER_MODEL_NOTE = 'This choice is permanent for this agent.';
export const USER_MODEL_FIXED_TEXT =
  "This agent's model was chosen when it was created and stays fixed, so the agent keeps a consistent memory window and behaviour. To use a different model, create a new agent.";

/** GET /admin/agents/options 200 (API_REFERENCE:807-811 at 28a4ffbe). */
export function adminOptions(over: Partial<AgentOptions> = {}): AgentOptions {
  return {
    ok: true,
    models: [
      {
        id: 'ollama/qwen3:14b',
        provider: 'ollama',
        name: 'Qwen3 14B',
        contextWindowTokens: 40960,
        pages: 63,
        readsImages: false,
      },
      {
        id: 'openai/gpt-5-mini',
        provider: 'openai',
        name: 'GPT-5 mini',
        contextWindowTokens: 400000,
        pages: 615,
        readsImages: true,
      },
      { id: 'ollama/llava:7b', provider: 'ollama', readsImages: true },
    ],
    defaultModelForNew: 'openai/gpt-5-mini',
    personas: [
      { id: 'analyst', name: 'Analyst', skills: ['web-search', 'summarize'] },
      { id: 'router', name: 'Router', skills: [] },
    ],
    agents: [
      { id: 'default', name: 'MindStone' },
      { id: 'research_bot', name: 'Research bot' },
    ],
    limits: { max: null, remaining: null },
    canCreate: true,
    nameRule: '1 to 60 characters of plain text on one line',
    idRule: 'Made from the name: lower-case letters, digits and hyphens.',
    modelNote: ADMIN_MODEL_NOTE,
    delegationAvailable: { ok: true },
    ...over,
  };
}

/**
 * One AgentView of GET /admin/agents (API_REFERENCE:812-817 at 28a4ffbe), also the `agent` of
 * POST's 201 and PATCH's 200 `{ ok, agent }` (:839, :843).
 */
export function adminAgent(over: Partial<AgentView> = {}): AgentView {
  return {
    id: 'research_bot',
    kind: 'configured',
    owner: null,
    name: 'Research bot',
    nameIsPlaceholder: false,
    purpose: 'Looks things up and sums them up.',
    model: {
      id: 'ollama/qwen3:14b',
      provider: 'ollama',
      contextWindowTokens: 40960,
      pages: 63,
      follows: 'own',
      allowed: true,
      available: true,
    },
    persona: { id: 'analyst', name: 'Analyst' },
    access: 'admins',
    talks: { state: 'on' },
    pairView: [
      { id: 'default', name: 'MindStone', state: 'on' },
      { id: 'writer', name: 'Writer', state: 'on' },
    ],
    askSelf: false,
    identity: 'formed',
    isDefault: false,
    answersConnectors: false,
    addressable: true,
    etag: '"0123456789abcdef0123456789abcdef"',
    removable: { ok: true },
    ...over,
  };
}

export function userOptions(over: Partial<AgentOptions> = {}): AgentOptions {
  return {
    ok: true,
    models: [
      { id: 'ollama/qwen3:14b', provider: 'ollama', contextWindowTokens: 40960 },
      { id: 'openai/gpt-5-mini', provider: 'openai', contextWindowTokens: 400000 },
    ],
    defaultModelForNew: 'ollama/qwen3:14b',
    rankedRecallDefault: true,
    limits: { max: 5, remaining: 3 },
    canCreate: true,
    nameRule: '1 to 60 characters of plain text on one line',
    modelNote: USER_MODEL_NOTE,
    ...over,
  };
}

export function userAgent(over: Partial<UserAgentView> = {}): UserAgentView {
  return {
    id: 'ua-aaaaaaaaaaaa',
    kind: 'owned',
    owner: 'you',
    name: 'Planner',
    purpose: 'Plans my week.',
    model: {
      id: 'ollama/qwen3:14b',
      provider: 'ollama',
      follows: 'own',
      contextWindowTokens: 40960,
    },
    rankedRecall: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    etag: '"fedcba9876543210fedcba9876543210"',
    persona: null,
    talks: true,
    talksWith: ['ua-bbbbbbbbbbbb'],
    talksAvailable: { ok: true },
    ...over,
  };
}

/** A User's three agents: Planner talks with Researcher, not with Writer. */
export function userAgents(): UserAgentView[] {
  return [
    userAgent(),
    userAgent({
      id: 'ua-bbbbbbbbbbbb',
      name: 'Researcher',
      etag: '"11111111111111111111111111111111"',
      talksWith: ['ua-aaaaaaaaaaaa', 'ua-cccccccccccc'],
    }),
    userAgent({
      id: 'ua-cccccccccccc',
      name: 'Writer',
      etag: '"22222222222222222222222222222222"',
      talksWith: ['ua-bbbbbbbbbbbb'],
    }),
  ];
}

/*
 * The write answers the Agents page's dialogs read, pinned to MindStone-Agent #683's
 * docs/gateway/API_REFERENCE.md at 28a4ffbe ("Agents: the Agents page's write routes") and, for a
 * User's agent, to #558's user-api.ts at e31648b7. Each cites the line it follows.
 */

/** DELETE /admin/agents/<id> 200 (API_REFERENCE:846): `{ ok, removed, kept }`, the folder moved. */
export function adminRemoved(id = 'research_bot') {
  return {
    ok: true,
    removed: id,
    kept: { conversations: true, memory: true, identity: 'moved' as const },
  };
}

/**
 * DELETE /admin/agents/<id> 200 with the folder left in place (API_REFERENCE:846 `note?`, :867
 * "otherwise it stays, kept.identity is "left" and note says why"); the note's words are
 * agents-write.ts:516 at 28a4ffbe.
 */
export function adminRemovedLeft(id = 'research_bot') {
  return {
    ok: true,
    removed: id,
    kept: { conversations: true, memory: true, identity: 'left' as const },
    note: `agents/${id}/ was left in place: it is a link, isn't a folder directly in agents/, or holds another agent's file.`,
  };
}

/** The gateway's sentence for a running agent's removal (API_REFERENCE:898; agents-write.ts:96). */
export const RUNNING_TEXT = 'This agent is answering now. Try again when it finishes.';

/** The gateway's sentence for a model sent without confirmModelChange (API_REFERENCE:860, :890). */
export const MODEL_LOCKED_TEXT =
  "This agent's model was chosen when it was created. Use Change model to change it.";

/** The gateway's sentence for a model the install doesn't offer (API_REFERENCE:889; admin-api.ts:741). */
export const MODEL_NOT_ALLOWED_TEXT =
  "That model isn't in this install's list of available models. Choose one from the list, or add it to the list on the Models page.";

/** A refusal body (API_REFERENCE:836): `{ ok: false, error, code, field? }`. */
export function refusalBody(code: string, error: string, field?: string) {
  return { ok: false, error, code, ...(field ? { field } : {}) };
}

/** DELETE /user/agents/<id> 200 (user-api.ts:287 at e31648b7): `{ ok, removed }`. */
export function userRemoved(id = 'ua-aaaaaaaaaaaa') {
  return { ok: true, removed: id };
}

/** DELETE /user/agents/<id> 202 (user-api.ts:263, :284, the sentence :552 at e31648b7). */
export function userRemoveUnfinished(id = 'ua-aaaaaaaaaaaa') {
  return {
    ok: true,
    removed: id,
    finished: false,
    error:
      "The agent is removed, but its files couldn't all be removed yet. Send the removal again to finish it.",
  };
}
