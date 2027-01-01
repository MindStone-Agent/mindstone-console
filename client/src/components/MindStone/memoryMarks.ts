/**
 * Which routes the "Memories in this chat" panel reads and marks through (console #432), and how it reads the
 * gateway's answers. Decided in the browser for what to show only: the Console's proxies and the gateway check every
 * request again.
 *
 * - A User agent (`mindstone/ua-<id>`): the user agents router, for its owner, Admin or User.
 * - Any other MindStone agent, for an Admin: the Admin pages' proxy (the install's own memory).
 * - Anything else (a User on the default or a configured agent, another endpoint, a new conversation): no route, so
 *   the panel asks nothing and shows nothing.
 */
import { isMindStoneAgentModel } from 'librechat-data-provider';
import { planConversationId } from './PlanCard';

/** A User agent's model: `mindstone/` and the gateway's own id rule (MindStone-Agent ROUTE_USER_AGENT_ID). */
const USER_AGENT_MODEL = /^mindstone\/(ua-[a-z0-9]{1,61})$/;

/** The two routes for one conversation, and whose they are: an Admin's answers show counts, a User agent's don't. */
export type MarkRoute = { kind: 'admin' | 'user'; list: string; mark: string };

export function markRoute(input: {
  conversationId: string | null | undefined;
  endpoint: string | null | undefined;
  model: string | null | undefined;
  isAdmin: boolean;
}): MarkRoute | undefined {
  const id = planConversationId(input.conversationId);
  if (!id || !isMindStoneAgentModel(input.endpoint, input.model)) {
    return undefined;
  }
  const conversation = encodeURIComponent(id);
  const own = USER_AGENT_MODEL.exec(input.model ?? '');
  if (own) {
    return {
      kind: 'user',
      list: `/api/mindstone/agents/${own[1]}/conversations/${conversation}/memories`,
      mark: `/api/mindstone/agents/${own[1]}/memory/feedback`,
    };
  }
  if (input.isAdmin) {
    return {
      kind: 'admin',
      list: `/api/mindstone/admin/conversations/${conversation}/memories`,
      mark: '/api/mindstone/admin/memory/feedback',
    };
  }
  return undefined;
}

/** How a memory came up, in the gateway's words and order. */
export type MemoryHow = 'injected' | 'searched' | 'read';
const HOWS: readonly MemoryHow[] = ['injected', 'searched', 'read'];

/** One memory the panel lists: the gateway's fields it shows, and the id it sends back (never shown). */
export type ListedMemory = { memoryId: string; title?: string; how: MemoryHow[]; lastAt?: string };

/**
 * The listed memories from the list's answer, in the gateway's order (newest first). An item without a usable id is
 * dropped; a title that isn't text is left out (the panel says "A memory without a title"); an unknown way of coming
 * up is left out.
 */
export function listedMemories(answer: unknown): ListedMemory[] {
  const memories = (answer as { memories?: unknown } | null | undefined)?.memories;
  if (!Array.isArray(memories)) {
    return [];
  }
  const out: ListedMemory[] = [];
  const ids = new Set<string>();
  for (const item of memories) {
    if (item === null || typeof item !== 'object') continue;
    const { memoryId, title, how, lastAt } = item as Record<string, unknown>;
    if (typeof memoryId !== 'string' || memoryId === '' || ids.has(memoryId)) continue;
    ids.add(memoryId);
    out.push({
      memoryId,
      ...(typeof title === 'string' && title.trim() !== '' ? { title } : {}),
      how: Array.isArray(how) ? HOWS.filter((value) => how.includes(value)) : [],
      ...(typeof lastAt === 'string' ? { lastAt } : {}),
    });
  }
  return out;
}

export type Outcome = 'helped' | 'prevented';

/**
 * What the panel takes from a mark's answer, and nothing more: whether it counted (`applied`) or was already counted
 * (`capped`), and the one count that outcome moves. Any other field of the answer (its other weights, the memory's
 * id) is never read, so it never reaches the page.
 */
export type MarkResult = { result: 'applied' | 'capped'; count?: number };

export function markResult(answer: unknown, outcome: Outcome): MarkResult | undefined {
  const body = answer as { result?: unknown; weights?: Record<string, unknown> } | null | undefined;
  const result = body?.result;
  if (result !== 'applied' && result !== 'capped') {
    return undefined;
  }
  const weights = body?.weights;
  let value: unknown;
  if (weights !== null && typeof weights === 'object') {
    value = outcome === 'helped' ? weights.hits : weights.prevented;
  }
  return {
    result,
    ...(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? { count: value }
      : {}),
  };
}

/**
 * Why a mark failed, for its line: the memory can't be marked here any more, no permission to mark (an Admin who may
 * read the configuration but not change it), too many requests, or anything else.
 */
export type MarkFailure = 'gone' | 'forbidden' | 'busy' | 'failed';

export function markFailure(error: unknown): MarkFailure {
  const response = (error as { response?: { status?: number; data?: { code?: unknown } } })
    ?.response;
  if (response?.status === 404 && response.data?.code === 'memory_not_found') {
    return 'gone';
  }
  if (response?.status === 403) {
    return 'forbidden';
  }
  if (response?.status === 429 || response?.data?.code === 'rate_limited') {
    return 'busy';
  }
  return 'failed';
}
