/**
 * Try it, once a new agent is made (MindStone-Agent #534 §3.3, "Created"). It shows after the create
 * has read the agents list, the names and the models again, so the chat it opens already knows the
 * agent by name.
 *
 * - **Chat with <Name>** opens a new chat on the agent's own model (`mindstone/<id>`).
 * - **Try delegation** (Admins) opens the default agent's chat (`default` when the install lists it,
 *   else the agent marked default) with a prompt that asks the new agent for two things at once. The
 *   prompt is only put in the box: nothing is sent until the Admin sends it. It gives way to its
 *   reason when agents can't ask each other on this install, when there is no default agent, when
 *   the default agent's id is one Chat can't open, or when the pair between the new agent and the
 *   default agent isn't on. A User's Try delegation waits for
 *   Users' agents talking to each other, so a User sees Chat with only.
 *
 * Neither address carries anything but the endpoint, the agent's own model id and the prompt: no
 * model override, and never `submit=true`.
 */
import { useNavigate } from 'react-router-dom';
import type { AgentView, AgentsScope, AnyAgentView } from './types';
import { OPENABLE_AGENT_ID, chatUrl } from '../AgentsView';
import { visibleText } from '../visibleText';
import useAgentsApi from './useAgentsApi';
import { useLocalize } from '~/hooks';

const primary = 'rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

/** A new chat on an agent's own model with a prompt in the box, not sent. */
export function chatWithPromptUrl(id: string, prompt: string): string {
  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}`, prompt });
  return `/c/new?${params.toString()}`;
}

/** The agent Try delegation asks from: `default` when listed, else the agent marked default. */
export function delegationHost(agents: AgentView[]): AgentView | undefined {
  return agents.find((agent) => agent.id === 'default') ?? agents.find((agent) => agent.isDefault);
}

export default function TryIt({ scope, agent }: { scope: AgentsScope; agent: AnyAgentView }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const isAdmin = scope === 'admin';
  const api = useAgentsApi(scope, { list: isAdmin, options: isAdmin });
  const name = visibleText(agent.name);
  const chatOk = OPENABLE_AGENT_ID.test(agent.id);

  /** Try delegation: its address, or why it can't run; nothing in User scope or before the reads. */
  const tryDelegation = (): { url: string } | { blocked: string } | null => {
    if (!isAdmin || !api.list.data || !api.options.data) return null;
    const agents = api.list.data as AgentView[];
    const host = delegationHost(agents);
    // The list read after the create is the agent as it is now; the create's answer until then.
    const fresh = (agents.find((item) => item.id === agent.id) ?? agent) as AgentView;
    const pair = host ? (fresh.pairView ?? []).find((item) => item.id === host.id) : undefined;
    const available = api.options.data.delegationAvailable;
    if (available?.ok === false) {
      return {
        blocked: visibleText(
          available.reason ?? localize('com_mindstone_agents_talks_unavailable'),
        ),
      };
    }
    if (!host) {
      return { blocked: localize('com_mindstone_agents_try_no_default') };
    }
    if (!OPENABLE_AGENT_ID.test(host.id)) {
      return { blocked: localize('com_mindstone_agents_try_default_unopenable') };
    }
    if (pair?.state !== 'on') {
      return {
        blocked: localize('com_mindstone_agents_try_no_pair', {
          0: name,
          1: visibleText(host.name),
        }),
      };
    }
    const prompt = localize('com_mindstone_agents_try_prompt', { 0: name });
    return { url: chatWithPromptUrl(host.id, prompt) };
  };
  const delegation = tryDelegation();

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border-medium bg-surface-primary p-4"
      data-testid="ms-agent-try-it"
    >
      <h2 className="text-lg font-medium">{localize('com_mindstone_agents_try_title')}</h2>
      {chatOk ? (
        <button
          type="button"
          className={`self-start ${primary} [overflow-wrap:anywhere]`}
          onClick={() => navigate(chatUrl(agent.id))}
          data-testid="ms-agent-try-chat"
        >
          {localize('com_mindstone_agents_chat_with', { 0: name })}
        </button>
      ) : (
        <p className="text-sm text-text-secondary" data-testid="ms-agent-try-chat-blocked">
          {localize('com_mindstone_agents_readonly_note')}
        </p>
      )}
      {delegation !== null && 'url' in delegation && (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            className={`self-start ${secondary}`}
            aria-describedby="ms-agent-try-delegation-hint"
            onClick={() => navigate(delegation.url)}
            data-testid="ms-agent-try-delegation"
          >
            {localize('com_mindstone_agents_try_delegation')}
          </button>
          <p
            id="ms-agent-try-delegation-hint"
            className="text-xs text-text-secondary [overflow-wrap:anywhere]"
          >
            {localize('com_mindstone_agents_try_delegation_hint', { 0: name })}
          </p>
        </div>
      )}
      {delegation !== null && 'blocked' in delegation && (
        <p
          className="text-sm text-text-secondary [overflow-wrap:anywhere]"
          data-testid="ms-agent-try-delegation-blocked"
        >
          {delegation.blocked}
        </p>
      )}
    </section>
  );
}
