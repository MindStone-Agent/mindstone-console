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
