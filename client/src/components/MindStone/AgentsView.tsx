/**
 * The Agents page (console #203): the agents this install defines, one card per agent, read-only for
 * now. The list is the gateway's admin read route through the Console's admin proxy
 * (GET /api/mindstone/admin/agents). A card's name opens the agent's detail page. The New agent
 * page, the editor and removing an agent come in a later change, so Edit and Remove are shown but
 * disabled and this page sends no write at all.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';

/** One agent's model, as the gateway resolves it for a turn. */
export type AgentModelView = {
  id: string | null;
  provider?: string | null;
  contextWindowTokens?: number | null;
  /** The context window in pages of about 650 tokens, rounded down. */
  pages?: number | null;
  follows?: 'own' | 'install-default';
  /** Whether routing.availableModels still offers it. */
  allowed?: boolean;
  /** Whether Pi lists the model and its provider is configured. */
  available: boolean;
};

/** Another agent as this one sees it: what it may ask, and why not when it's limited by the config. */
export type AgentPairView = {
  id: string;
  name: string;
  state: 'on' | 'off' | 'one-way';
  reason?: string;
};

/** One configured agent, as GET /admin/agents returns it. */
export type AgentView = {
  id: string;
  kind?: string;
  owner?: null;
  name: string;
  nameIsPlaceholder: boolean;
  purpose: string;
  model: AgentModelView;
  persona: { id: string; name: string } | null;
  access: 'admins' | 'everyone' | 'always';
  talks: { state: 'on' | 'off' | 'config'; reason?: string };
  pairView: AgentPairView[];
  askSelf: boolean;
  identity?: 'formed' | 'pending' | 'missing';
  isDefault: boolean;
  answersConnectors: boolean;
  addressable: boolean;
  etag: string;
  removable?: { ok: boolean; reason?: 'default' | 'connectors' | 'running' };
};

type Localize = ReturnType<typeof useLocalize>;

type RequestError = {
  response?: { status?: number; data?: { error?: unknown; message?: unknown } };
};

function errorText(error: unknown): string | undefined {
  const data = (error as RequestError)?.response?.data;
  if (typeof data?.error === 'string') return data.error;
  return typeof data?.message === 'string' ? data.message : undefined;
}

/** An agent id the Console can open in a chat: letters, digits, underscore, dash and dot. */
export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;

/** Whether Chat can open this agent; the id's shape decides, not the gateway's addressable flag. */
export function canOpenChat(agent: AgentView): boolean {
  return OPENABLE_AGENT_ID.test(agent.id);
}

/** "provider · model, about N pages", or the model alone when its provider or size isn't known. */
export function modelChipText(agent: AgentView, localize: Localize): string {
  const { id, provider, pages } = agent.model;
  if (!id) return localize('com_mindstone_agents_model_unset');
  const model = visibleText(id);
  const head = provider ? `${visibleText(provider)} · ${model}` : model;
  return typeof pages === 'number'
    ? localize('com_mindstone_agents_model_chip', { 0: head, 1: String(pages) })
    : head;
}

const ACCESS_KEYS: Record<AgentView['access'], TranslationKeys> = {
  admins: 'com_mindstone_agents_access_admins',
  everyone: 'com_mindstone_agents_access_everyone',
  always: 'com_mindstone_agents_access_always',
};

/** Who can use the agent: Admins only, Everyone, or Everyone (always) for the default agent. */
export function accessText(agent: AgentView, localize: Localize): string {
  return localize(ACCESS_KEYS[agent.access] ?? 'com_mindstone_agents_access_admins');
}

/** The default badge: the default agent, the one answering connectors, or both when they are the same agent. */
export function defaultBadgeText(agent: AgentView, localize: Localize): string | null {
  if (agent.isDefault && agent.answersConnectors) {
    return localize('com_mindstone_agents_default_badge');
  }
  if (agent.isDefault) return localize('com_mindstone_agents_default_only');
  if (agent.answersConnectors) return localize('com_mindstone_agents_answers_connectors');
  return null;
}

export type TalkChip = { key: string; text: string; title?: string };

/** The chips that say who the agent talks with, or why it can't. */
export function talkChips(agent: AgentView, localize: Localize): TalkChip[] {
  const chips: TalkChip[] = [];
  if (agent.talks.state === 'off') {
    chips.push({ key: 'off', text: localize('com_mindstone_agents_talk_off') });
  } else if (agent.talks.state === 'config') {
    chips.push({
      key: 'config',
      text: localize('com_mindstone_agents_talk_config'),
      ...(agent.talks.reason ? { title: visibleText(agent.talks.reason) } : {}),
    });
  } else {
    const names = agent.pairView
      .filter((pair) => pair.state === 'on')
      .map((pair) => visibleText(pair.name));
    if (names.length > 0) {
      chips.push({
        key: 'with',
        text: localize('com_mindstone_agents_talk_with', { 0: names.join(', ') }),
      });
    }
  }
  const oneWay = agent.pairView.filter((pair) => pair.state === 'one-way');
  if (agent.talks.state !== 'config' && oneWay.length > 0) {
    const reasons = oneWay
      .map((pair) => pair.reason)
      .filter((reason): reason is string => Boolean(reason));
    chips.push({
      key: 'one-way',
      text: localize('com_mindstone_agents_talk_one_way', {
        0: oneWay.map((pair) => visibleText(pair.name)).join(', '),
      }),
      ...(reasons.length > 0 ? { title: visibleText(reasons.join(' ')) } : {}),
    });
  }
  if (agent.askSelf) {
    chips.push({ key: 'self', text: localize('com_mindstone_agents_talk_self') });
  }
  return chips;
}

/** The new-chat address that opens on the agent's own model (mindstone/<id>). */
export function chatUrl(id: string): string {
  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}` });
  return `/c/new?${params.toString()}`;
}

/**
 * An id that goes into the detail page's path as it is: letters, digits, underscore, dash and dot
 * (\w is A-Z, a-z, 0-9 and underscore without the u flag). It is its own rule, not Chat's.
 */
const PLAIN_SEGMENT = /^[\w.-]+$/;

/** Starts an encoded segment; a plain segment never holds it. */
const ENCODED_MARK = '~';

const ENCODED_HEX = /^(?:[0-9a-f]{4})*$/;

function isPlainSegment(text: string): boolean {
  return PLAIN_SEGMENT.test(text) && text !== '.' && text !== '..';
}

/**
 * The detail page's path segment for an agent id. An id of letters, digits, underscore, dash and dot
 * (other than "." and "..", which a browser and React Router resolve as relative segments) is used
 * as it is. Any other id, the empty one included, is "~" followed by each of its UTF-16 code units
 * as four lowercase hex digits ("a b" is "~006100200062", "." is "~002e"). The result only ever
 * holds characters a URL keeps as they are, so nothing on the way decodes or resolves it, and the
 * encoding never throws, even for a lone surrogate.
 */
export function agentPathSegment(id: string): string {
  if (isPlainSegment(id)) return id;
  let hex = '';
  for (let index = 0; index < id.length; index += 1) {
    hex += id.charCodeAt(index).toString(16).padStart(4, '0');
  }
  return `${ENCODED_MARK}${hex}`;
}

/**
 * The agent id a detail page path segment names: the reverse of agentPathSegment, and only for the
 * exact segment agentPathSegment would write. A segment it could not have made (a stray percent
 * sign, a space, hex of the wrong length or in upper case, a "~" around an id that is its own
 * segment anyway) names no agent and gives null, so no two paths name the same agent.
 */
/**
 * The last segment of a detail page path, as the browser has it: React Router decodes its params,
 * so the raw path is read, with any trailing slash dropped (/mindstone/agents/research_bot/ names
 * research_bot).
 */
export function lastPathSegment(pathname: string): string | undefined {
  return pathname.replace(/\/+$/, '').split('/').pop();
}

export function agentIdFromPathSegment(segment: string): string | null {
  if (!segment.startsWith(ENCODED_MARK)) return isPlainSegment(segment) ? segment : null;
  const hex = segment.slice(ENCODED_MARK.length);
  if (!ENCODED_HEX.test(hex)) return null;
  let id = '';
  for (let index = 0; index < hex.length; index += 4) {
    id += String.fromCharCode(parseInt(hex.slice(index, index + 4), 16));
  }
  return agentPathSegment(id) === segment ? id : null;
}

/** The detail page's path for an agent id (see agentPathSegment). */
export function agentDetailPath(id: string): string {
  return `/mindstone/agents/${agentPathSegment(id)}`;
}

export default function MindStoneAgentsView() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await request.get<{ ok?: boolean; agents?: AgentView[] }>(`${BASE}/agents`);
      setAgents(Array.isArray(result?.agents) ? result.agents : []);
      setLoadError(null);
    } catch (error) {
      setAgents(null);
      setLoadError(errorText(error) ?? localize('com_mindstone_gateway_unreachable'));
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
  const chip = 'rounded-full border border-border-medium px-2 py-0.5 text-xs';
  const primary = 'rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_agents_title')}</h1>
        </div>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_agents_intro')}</p>
        {loadError !== null && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-xl border border-status-error p-4 text-sm text-status-error"
            data-testid="ms-agents-load-error"
          >
            <p>{localize('com_mindstone_agents_load_error', { 0: visibleText(loadError) })}</p>
            <button
              type="button"
              className={`self-start ${secondary} !border-status-error !text-status-error`}
              data-testid="ms-agents-retry"
              onClick={() => void load()}
            >
              {localize('com_mindstone_agents_retry')}
            </button>
          </div>
        )}
        {loadError === null && agents === null && (
          <p className="text-sm text-text-secondary" data-testid="ms-agents-loading">
            {localize('com_mindstone_agents_loading')}
          </p>
        )}
        {loadError === null && agents !== null && (
          <>
            {agents.length === 1 && (
              <p
                className="rounded-xl border border-border-medium bg-surface-secondary p-3 text-sm"
                data-testid="ms-agents-one-callout"
              >
                {localize('com_mindstone_agents_second')}
              </p>
            )}
            {agents.length === 0 && (
              <p className="text-sm text-text-secondary" data-testid="ms-agents-none">
                {localize('com_mindstone_agents_none')}
              </p>
            )}
            <ul className="flex flex-col gap-3" data-testid="ms-agents-list">
              {agents.map((agent, index) => {
                const badge = defaultBadgeText(agent, localize);
                const name = visibleText(agent.name);
                const chatEnabled = canOpenChat(agent);
                const talks = talkChips(agent, localize);
                const domId = `ms-agent-${index}`;
                const readonlyNoteId = `${domId}-readonly-note`;
                const editorNoteId = `${domId}-editor-note`;
                return (
                  <li key={agent.id} className={card} data-testid={`ms-agent-${agent.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2
                            className="text-lg font-medium"
                            data-testid={`ms-agent-name-${agent.id}`}
                          >
                            <Link
                              to={agentDetailPath(agent.id)}
                              className="hover:underline"
                              data-testid={`ms-agent-open-${agent.id}`}
                            >
                              {name}
                            </Link>
                          </h2>
                          {badge !== null && (
                            <span className={chip} data-testid={`ms-agent-default-${agent.id}`}>
                              {badge}
                            </span>
                          )}
                          {!chatEnabled && (
                            <>
                              <span
                                className={chip}
                                title={localize('com_mindstone_agents_readonly_note')}
                                aria-describedby={readonlyNoteId}
                                data-testid={`ms-agent-readonly-${agent.id}`}
                              >
                                {localize('com_mindstone_agents_readonly')}
                              </span>
                              <span id={readonlyNoteId} className="sr-only">
                                {localize('com_mindstone_agents_readonly_note')}
                              </span>
                            </>
                          )}
                        </div>
                        {agent.purpose && (
                          <p
                            className="text-sm text-text-secondary"
                            data-testid={`ms-agent-purpose-${agent.id}`}
                          >
                            {visibleText(agent.purpose)}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <span className={chip} data-testid={`ms-agent-model-${agent.id}`}>
                        {modelChipText(agent, localize)}
                      </span>
                      {agent.model.allowed === false && (
                        <span
                          role="status"
                          className="rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"
                          data-testid={`ms-agent-model-removed-${agent.id}`}
                        >
                          {localize('com_mindstone_agents_model_removed')}
                        </span>
                      )}
                      <span className={chip} data-testid={`ms-agent-persona-${agent.id}`}>
                        {agent.persona
                          ? visibleText(agent.persona.name)
                          : localize('com_mindstone_agents_no_persona')}
                      </span>
                      <span className={chip} data-testid={`ms-agent-access-${agent.id}`}>
                        {accessText(agent, localize)}
                      </span>
                    </div>
                    {talks.length > 0 && (
                      <div
                        className="mt-2 flex flex-wrap gap-2"
                        data-testid={`ms-agent-talks-${agent.id}`}
                      >
                        {talks.map((talk) => (
                          <span
                            key={talk.key}
                            className={chip}
                            title={talk.title}
                            aria-describedby={
                              talk.title ? `${domId}-talk-${talk.key}-note` : undefined
                            }
                            data-testid={`ms-agent-talk-${agent.id}-${talk.key}`}
                          >
                            {talk.text}
                          </span>
                        ))}
                        {talks.map((talk) =>
                          talk.title ? (
                            <span
                              key={`${talk.key}-note`}
                              id={`${domId}-talk-${talk.key}-note`}
                              className="sr-only"
                            >
                              {talk.title}
                            </span>
                          ) : null,
                        )}
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={primary}
                        disabled={!chatEnabled}
                        aria-label={localize('com_mindstone_agents_chat_with', { 0: name })}
                        aria-describedby={chatEnabled ? undefined : readonlyNoteId}
                        onClick={() => navigate(chatUrl(agent.id))}
                        data-testid={`ms-agent-chat-${agent.id}`}
                      >
                        {localize('com_mindstone_agents_chat')}
                      </button>
                      <button
                        type="button"
                        className={secondary}
                        disabled
                        title={localize('com_mindstone_agents_editor_soon')}
                        data-testid={`ms-agent-edit-${agent.id}`}
                        aria-describedby={editorNoteId}
                      >
                        {localize('com_mindstone_agents_edit')}
                      </button>
                      <button
                        type="button"
                        className={secondary}
                        disabled
                        title={localize('com_mindstone_agents_editor_soon')}
                        data-testid={`ms-agent-remove-${agent.id}`}
                        aria-describedby={editorNoteId}
                      >
                        {localize('com_mindstone_agents_remove')}
                      </button>
                      <span id={editorNoteId} className="sr-only">
                        {localize('com_mindstone_agents_editor_soon')}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
