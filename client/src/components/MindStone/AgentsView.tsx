/**
 * The Agents page (console #203, #249): the agents this install defines, one card per agent. The list
 * is the gateway's admin read route through the Console's admin proxy (GET /api/mindstone/admin/agents),
 * read with the Agents page's shared hook (useAgentsApi), so a change saved anywhere on the page reads
 * it again. A card's name opens the agent's detail page; **New agent** opens the New agent page. A
 * card the Console can change has **Edit**, which opens the agent's page in edit mode, and **Remove**,
 * which opens the Remove dialog; Remove gives way to its reason on the default agent and the agent
 * connectors answer as, which the gateway never removes. The page writes only through those dialogs.
 */
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { RemovedAgent } from './agents/RemoveAgentDialog';
import type { AgentView } from './agents/types';
import type { TranslationKeys } from '~/hooks';
import RemoveAgentDialog from './agents/RemoveAgentDialog';
import useAgentsApi from './agents/useAgentsApi';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

export type { AgentModelView, AgentPairView, AgentView } from './agents/types';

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

/**
 * Whether the Console can change or remove this agent: the gateway names it in a write path only
 * when it is addressable (any other id is its `404 not_found`), and the Console only when Chat can
 * open it. A card that fails either is read-only: no Edit and no Remove.
 */
export function canChangeAgent(agent: AgentView): boolean {
  return agent.addressable === true && canOpenChat(agent);
}

const REMOVE_BLOCKED_KEYS: Record<string, TranslationKeys> = {
  default: 'com_mindstone_agents_remove_default',
  connectors: 'com_mindstone_agents_remove_connectors',
};

/**
 * Why Remove isn't offered: the default agent and the agent connectors answer as are never removed.
 * A running agent keeps Remove, so the gateway's own refusal can say why (it may have finished by
 * the time anyone clicks).
 */
export function removeBlockedText(agent: AgentView, localize: Localize): string | null {
  const reason = agent.removable?.ok === false ? agent.removable.reason : undefined;
  const key = reason ? REMOVE_BLOCKED_KEYS[reason] : undefined;
  return key ? localize(key) : null;
}

/**
 * Router state between the Agents pages: a card's Edit opens the agent's page in edit mode, with no
 * URL of its own; a removal on the agent's page brings the list what was removed.
 */
export type AgentPageState = { edit?: boolean; removed?: RemovedAgent };

const EDIT_STATE: AgentPageState = { edit: true };

/**
 * The model as a reader sees it: "provider · model", or the model alone when the provider isn't known
 * or the id already names it. The gateway's model id is the full key ("ollama/glm-5.3-flash:cloud"),
 * and for a model Pi doesn't list it sets the provider to the id itself, so in both cases the provider
 * would show twice. The Agents list and an agent's detail page both use this.
 */
export function modelHead(id: string, provider?: string | null): string {
  const model = visibleText(id);
  if (!provider) return model;
  const named = id === provider || id.startsWith(`${provider}/`);
  return named ? model : `${visibleText(provider)} · ${model}`;
}

/** "provider · model, about N pages" (see modelHead), or without the size when it isn't known. */
export function modelChipText(agent: AgentView, localize: Localize): string {
  const { id, provider, pages } = agent.model;
  if (!id) return localize('com_mindstone_agents_model_unset');
  const head = modelHead(id, provider);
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

/**
 * The New agent page's own segment. React Router matches a static segment in any case, so "new",
 * "New" and "NEW" would all open the New agent page: an agent with such an id is encoded instead.
 */
const NEW_PAGE_SEGMENT = /^new$/i;

function isPlainSegment(text: string): boolean {
  return PLAIN_SEGMENT.test(text) && text !== '.' && text !== '..' && !NEW_PAGE_SEGMENT.test(text);
}

/**
 * The detail page's path segment for an agent id. An id of letters, digits, underscore, dash and dot
 * (other than "." and "..", which a browser and React Router resolve as relative segments, and "new"
 * in any case, the New agent page's segment) is used as it is. Any other id, the empty one included, is "~" followed by each of its UTF-16 code units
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
  const location = useLocation();
  const { list } = useAgentsApi('admin', { list: true, options: false });
  const loadError = list.isError
    ? (errorText(list.error) ?? localize('com_mindstone_gateway_unreachable'))
    : null;
  const agents = loadError === null ? ((list.data as AgentView[] | undefined) ?? null) : null;
  const load = () => list.refetch();
  /** The agent whose Remove dialog is open, as it was when Remove was clicked. */
  const [removing, setRemoving] = useState<AgentView | null>(null);
  /** The last removal, from this page's dialog or from the agent's own page. */
  const [removed, setRemoved] = useState<RemovedAgent | null>(
    () => (location.state as AgentPageState | null)?.removed ?? null,
  );
  // The removal is read once: a reload or Back doesn't bring its banner back.
  useEffect(() => {
    if ((location.state as AgentPageState | null)?.removed !== undefined) {
      navigate(location.pathname, { replace: true, state: null });
    }
    // Only the state the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The dialog follows the list, so a Reload after a stale refusal sends the agent's new etag.
  const removingNow = removing
    ? (agents?.find((agent) => agent.id === removing.id) ?? removing)
    : null;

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
          <Link to="/mindstone/agents/new" className={primary} data-testid="ms-agents-new">
            {localize('com_mindstone_agents_new')}
          </Link>
        </div>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_agents_intro')}</p>
        {removed !== null && (
          <div
            role="status"
            className="flex flex-col gap-1 rounded-xl border border-border-medium bg-surface-secondary p-3 text-sm"
            data-testid="ms-agents-removed"
          >
            <p data-testid="ms-agents-removed-text">
              {localize('com_mindstone_agents_removed', { 0: removed.name })}
            </p>
            {removed.note !== undefined && (
              <p
                className="text-text-secondary [overflow-wrap:anywhere]"
                data-testid="ms-agents-removed-note"
              >
                {removed.note}
              </p>
            )}
          </div>
        )}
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
                const modelText = modelChipText(agent, localize);
                const changeable = canChangeAgent(agent);
                const removeBlocked = removeBlockedText(agent, localize);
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
                      <span
                        className={`${chip} min-w-0 max-w-full truncate`}
                        title={modelText}
                        data-testid={`ms-agent-model-${agent.id}`}
                      >
                        {modelText}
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
                      {changeable && (
                        <button
                          type="button"
                          className={secondary}
                          aria-label={localize('com_mindstone_agents_edit_named', { 0: name })}
                          onClick={() => navigate(agentDetailPath(agent.id), { state: EDIT_STATE })}
                          data-testid={`ms-agent-edit-${agent.id}`}
                        >
                          {localize('com_mindstone_agents_edit')}
                        </button>
                      )}
                      {changeable && removeBlocked === null && (
                        <button
                          type="button"
                          className={secondary}
                          aria-label={localize('com_mindstone_agents_remove_named', { 0: name })}
                          onClick={() => {
                            setRemoved(null);
                            setRemoving(agent);
                          }}
                          data-testid={`ms-agent-remove-${agent.id}`}
                        >
                          {localize('com_mindstone_agents_remove')}
                        </button>
                      )}
                      {changeable && removeBlocked !== null && (
                        <p
                          className="self-center text-xs text-text-secondary"
                          data-testid={`ms-agent-remove-blocked-${agent.id}`}
                        >
                          {removeBlocked}
                        </p>
                      )}
                      {!changeable && chatEnabled && (
                        <p
                          className="self-center text-xs text-text-secondary"
                          data-testid={`ms-agent-write-blocked-${agent.id}`}
                        >
                          {localize('com_mindstone_agents_readonly_write_note')}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {removingNow !== null && (
          <RemoveAgentDialog
            scope="admin"
            agent={removingNow}
            onClose={() => setRemoving(null)}
            onReload={() => void load()}
            onRemoved={(result) => {
              setRemoving(null);
              setRemoved(result);
            }}
          />
        )}
      </div>
    </div>
  );
}
