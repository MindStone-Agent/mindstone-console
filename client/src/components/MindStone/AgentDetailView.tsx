/**
 * One configured agent's details (console #203, #249). The gateway has no single-agent route, so
 * this reads the same admin list as the Agents page (GET /api/mindstone/admin/agents) and picks the
 * agent whose id is in the path. Whether its model reads images comes from the agents options read
 * (GET /api/mindstone/admin/agents/options), since the list doesn't say. Both are read with the
 * Agents page's shared hook (useAgentsApi), so a change saved on the page reads them again. The path
 * names the agent through agentPathSegment, the same helper the card's link uses.
 *
 * An agent the Console can change (canChangeAgent) has **Edit**, which opens the agent form in edit
 * mode on the same route (a card's Edit opens the page that way through router state), and
 * **Remove**, which opens the Remove dialog and, once the agent is gone, returns to the list. The
 * form's **Change model** opens the Change model dialog. The form is keyed on the agent's etag, so
 * a Reload after a stale save, or a model change, starts it again from the agent as it is now. The
 * page writes only through Save, Confirm and Remove.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { TranslationKeys } from '~/hooks';
import {
  accessText,
  agentIdFromPathSegment,
  lastPathSegment,
  canChangeAgent,
  canOpenChat,
  chatUrl,
  defaultBadgeText,
  modelHead,
  removeBlockedText,
  type AgentPageState,
  type AgentPairView,
  type AgentView,
} from './AgentsView';
import RemoveAgentDialog from './agents/RemoveAgentDialog';
import ChangeModelDialog from './agents/ChangeModelDialog';
import useAgentsApi from './agents/useAgentsApi';
import { visibleText } from './visibleText';
import AgentForm from './agents/AgentForm';
import { useLocalize } from '~/hooks';

type Localize = ReturnType<typeof useLocalize>;

type RequestError = {
  response?: { status?: number; data?: { error?: unknown; message?: unknown } };
};

function errorText(error: unknown): string | undefined {
  const data = (error as RequestError)?.response?.data;
  if (typeof data?.error === 'string') return data.error;
  return typeof data?.message === 'string' ? data.message : undefined;
}

/** A model the agents may use, as GET /admin/agents/options lists it (its ModelOption). */
export type ModelOptionView = {
  id: string;
  provider: string;
  name?: string;
  contextWindowTokens?: number;
  pages?: number;
  readsImages: boolean;
};

const IDENTITY_KEYS: Record<NonNullable<AgentView['identity']>, TranslationKeys> = {
  formed: 'com_mindstone_agents_identity_formed',
  pending: 'com_mindstone_agents_identity_pending',
  missing: 'com_mindstone_agents_identity_missing',
};

/** The identity state as a plain word: Formed, Pending or Missing. */
export function identityText(agent: AgentView, localize: Localize): string {
  const key = IDENTITY_KEYS[agent.identity ?? 'missing'] ?? 'com_mindstone_agents_identity_missing';
  return localize(key);
}

/**
 * Whether the agent's model reads images, from the options list (the agents list doesn't say): the
 * answer of the option whose provider and model id both equal the agent's. Undefined, so the page
 * says nothing about images, when the agent has no model or no provider, when no option matches
 * exactly (a model removed from the available list, or an options read that failed), or when
 * matching options disagree.
 */
export function modelReadsImages(agent: AgentView, models: ModelOptionView[]): boolean | undefined {
  const { id, provider } = agent.model;
  if (!id || !provider) return undefined;
  const answers = new Set(
    models
      .filter((model) => model.provider === provider && model.id === id)
      .map((model) => model.readsImages)
      .filter((value): value is boolean => typeof value === 'boolean'),
  );
  return answers.size === 1 ? [...answers][0] : undefined;
}

/**
 * The model in full: "provider · model, holds about N pages, reads images", with the provider shown
 * by the list's rule (modelHead: left out when unknown or when the id already names it), leaving out
 * the size when the gateway doesn't know it, leaving out reads images or does not read images when
 * the options list doesn't say (see modelReadsImages), and "No model set" for a null model id.
 */
export function modelDetailText(
  agent: AgentView,
  localize: Localize,
  readsImages?: boolean,
): string {
  const { id, provider, pages } = agent.model;
  if (!id) return localize('com_mindstone_agents_model_unset');
  const head = modelHead(id, provider);
  const parts = [head];
  if (typeof pages === 'number') {
    parts.push(localize('com_mindstone_agents_model_pages', { 0: String(pages) }));
  }
  if (typeof readsImages === 'boolean') {
    parts.push(
      localize(
        readsImages
          ? 'com_mindstone_agents_model_reads_images'
          : 'com_mindstone_agents_model_no_images',
      ),
    );
  }
  return parts.join(', ');
}

const TALKS_STATE_KEYS: Record<AgentView['talks']['state'], TranslationKeys> = {
  on: 'com_mindstone_agents_talk_on',
  off: 'com_mindstone_agents_talk_off',
  config: 'com_mindstone_agents_talk_config',
};

/** The whole-agent talk switch: talks to other agents on, off, or one-way by config. */
export function talksStateText(agent: AgentView, localize: Localize): string {
  const key = TALKS_STATE_KEYS[agent.talks.state] ?? 'com_mindstone_agents_talk_off';
  return localize(key);
}

const PAIR_STATE_KEYS: Record<AgentPairView['state'], TranslationKeys> = {
  on: 'com_mindstone_agents_pair_on',
  off: 'com_mindstone_agents_pair_off',
  'one-way': 'com_mindstone_agents_pair_one_way',
};

/** One partner's state: On, Off, or One-way (with its reason shown beside it). */
export function pairStateText(pair: AgentPairView, localize: Localize): string {
  const key = PAIR_STATE_KEYS[pair.state] ?? 'com_mindstone_agents_pair_off';
  return localize(key);
}

export default function MindStoneAgentDetailView() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const location = useLocation();
  const { agentId: param } = useParams<{ agentId: string }>();
  // The card links with agentPathSegment, whose characters a URL keeps as they are, and its
  // result is the canonical segment for the id. React Router percent-decodes the param before the
  // page sees it (%61 would arrive as "a"), so the id is read from the raw path segment instead:
  // a segment no card writes, that one included, names no agent.
  const segment = param === undefined ? undefined : lastPathSegment(location.pathname);
  const agentId = segment === undefined ? null : agentIdFromPathSegment(segment);
  const { list, options } = useAgentsApi('admin');
  const loadError = list.isError
    ? (errorText(list.error) ?? localize('com_mindstone_gateway_unreachable'))
    : null;
  const agents = loadError === null ? ((list.data as AgentView[] | undefined) ?? null) : null;
  // An options read that failed only leaves out whether the model reads images.
  const models = (options.data?.models ?? []) as ModelOptionView[];
  const load = () => Promise.all([list.refetch(), options.refetch()]);

  const agent = agentId === null ? null : (agents?.find((item) => item.id === agentId) ?? null);
  const name = agent ? visibleText(agent.name) : '';
  const chatEnabled = agent !== null && canOpenChat(agent);
  const badge = agent ? defaultBadgeText(agent, localize) : null;
  const changeable = agent !== null && canChangeAgent(agent);
  const removeBlocked = agent ? removeBlockedText(agent, localize) : null;

  /** The form is open: from Edit here, or a card's Edit (router state). */
  const [editing, setEditing] = useState(
    () => (location.state as AgentPageState | null)?.edit === true,
  );
  const [saved, setSaved] = useState(false);
  const [changingModel, setChangingModel] = useState(false);
  /** The agent whose Remove dialog is open, as it was when Remove was clicked. */
  const [removing, setRemoving] = useState<AgentView | null>(null);
  const showForm = editing && changeable && agent !== null;
  /** The form's heading, where focus goes once a model change is saved (the form starts again). */
  const editHeading = useRef<HTMLHeadingElement>(null);
  const [modelChanged, setModelChanged] = useState(false);

  // Edit mode from a card is read once: a reload or Back opens the read view.
  useEffect(() => {
    if ((location.state as AgentPageState | null)?.edit !== undefined) {
      navigate(location.pathname, { replace: true, state: null });
    }
    // Only the state the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!modelChanged) return;
    setModelChanged(false);
    editHeading.current?.focus();
  }, [modelChanged]);

  const chip = 'rounded-full border border-border-medium px-2 py-0.5 text-xs';
  const primary = 'rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex flex-col gap-2 rounded-xl bg-surface-primary-alt px-5 py-4">
          <Link
            to="/mindstone/agents"
            className="self-start text-sm text-accent-primary hover:underline"
            data-testid="ms-agent-detail-back"
          >
            {localize('com_mindstone_agents_back')}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1
              className="min-w-0 text-2xl font-semibold [overflow-wrap:anywhere]"
              data-testid="ms-agent-detail-name"
            >
              {agent ? name : localize('com_mindstone_agents_title')}
            </h1>
            {agent !== null && badge !== null && (
              <span className={chip} data-testid="ms-agent-detail-default">
                {badge}
              </span>
            )}
            {agent !== null && !chatEnabled && (
              <>
                <span
                  className={chip}
                  title={localize('com_mindstone_agents_readonly_note')}
                  aria-describedby="ms-agent-detail-readonly-note"
                  data-testid="ms-agent-detail-readonly"
                >
                  {localize('com_mindstone_agents_readonly')}
                </span>
                <span id="ms-agent-detail-readonly-note" className="sr-only">
                  {localize('com_mindstone_agents_readonly_note')}
                </span>
              </>
            )}
          </div>
        </div>

        {loadError !== null && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-xl border border-status-error p-4 text-sm text-status-error"
            data-testid="ms-agent-detail-load-error"
          >
            <p data-testid="ms-agent-detail-load-error-text">
              {localize('com_mindstone_agents_load_error', { 0: visibleText(loadError) })}
            </p>
            <button
              type="button"
              className={`self-start ${secondary} !border-status-error !text-status-error`}
              data-testid="ms-agent-detail-retry"
              onClick={() => void load()}
            >
              {localize('com_mindstone_agents_retry')}
            </button>
          </div>
        )}

        {loadError === null && agents === null && (
          <p className="text-sm text-text-secondary" data-testid="ms-agent-detail-loading">
            {localize('com_mindstone_agents_loading')}
          </p>
        )}

        {loadError === null && agents !== null && agent === null && (
          <div className="flex flex-col gap-2 rounded-xl border border-border-medium bg-surface-secondary p-4 text-sm">
            <p data-testid="ms-agent-detail-not-found">
              {localize('com_mindstone_agents_not_found')}
            </p>
            <Link
              to="/mindstone/agents"
              className="self-start text-accent-primary hover:underline"
              data-testid="ms-agent-detail-not-found-back"
            >
              {localize('com_mindstone_agents_back')}
            </Link>
          </div>
        )}

        {loadError === null && agent !== null && showForm && (
          <section
            className="rounded-xl border border-border-medium bg-surface-primary p-4"
            data-testid="ms-agent-detail-edit-form"
          >
            <h2
              ref={editHeading}
              tabIndex={-1}
              className="mb-3 text-lg font-medium"
              data-testid="ms-agent-detail-edit-heading"
            >
              {localize('com_mindstone_agents_detail_edit')}
            </h2>
            <AgentForm
              key={agent.etag}
              scope="admin"
              mode="edit"
              agent={agent}
              onSaved={() => {
                setEditing(false);
                setSaved(true);
              }}
              onCancel={() => setEditing(false)}
              onChangeModel={() => setChangingModel(true)}
              onReload={() => void load()}
            />
          </section>
        )}

        {loadError === null && agent !== null && !showForm && (
          <>
            {saved && (
              <p role="status" className="text-sm" data-testid="ms-agent-detail-saved">
                {localize('com_mindstone_agents_saved')}
              </p>
            )}
            <section className="rounded-xl border border-border-medium bg-surface-primary p-4">
              <h2 className="text-lg font-medium">
                {localize('com_mindstone_agents_detail_details')}
              </h2>
              <dl className="mt-3 flex flex-col gap-3 text-sm [&_dd]:[overflow-wrap:anywhere]">
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_id')}
                  </dt>
                  <dd className="break-all" data-testid="ms-agent-detail-id">
                    {visibleText(agent.id)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_purpose')}
                  </dt>
                  <dd data-testid="ms-agent-detail-purpose">
                    {agent.purpose
                      ? visibleText(agent.purpose)
                      : localize('com_mindstone_agents_no_purpose')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_identity')}
                  </dt>
                  <dd data-testid="ms-agent-detail-identity">{identityText(agent, localize)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_model')}
                  </dt>
                  <dd data-testid="ms-agent-detail-model">
                    {modelDetailText(agent, localize, modelReadsImages(agent, models))}
                  </dd>
                  {agent.model.allowed === false && (
                    <dd
                      className="mt-1 rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"
                      data-testid="ms-agent-detail-model-removed"
                    >
                      <span role="status">{localize('com_mindstone_agents_model_removed')}</span>
                    </dd>
                  )}
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_persona')}
                  </dt>
                  <dd data-testid="ms-agent-detail-persona">
                    {agent.persona
                      ? visibleText(agent.persona.name)
                      : localize('com_mindstone_agents_no_persona')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_access')}
                  </dt>
                  <dd data-testid="ms-agent-detail-access">{accessText(agent, localize)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-text-secondary">
                    {localize('com_mindstone_agents_field_recall')}
                  </dt>
                  <dd data-testid="ms-agent-detail-recall">
                    {localize('com_mindstone_agents_recall_follows')}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-xl border border-border-medium bg-surface-primary p-4">
              <h2 className="text-lg font-medium">
                {localize('com_mindstone_agents_detail_talks')}
              </h2>
              <p className="mt-3 text-sm" data-testid="ms-agent-detail-talks-state">
                {talksStateText(agent, localize)}
              </p>
              {agent.talks.reason && (
                <p
                  className="mt-1 text-sm text-text-secondary [overflow-wrap:anywhere]"
                  data-testid="ms-agent-detail-talks-reason"
                >
                  {visibleText(agent.talks.reason)}
                </p>
              )}
              {agent.pairView.length > 0 && (
                <ul className="mt-3 flex flex-col gap-2" data-testid="ms-agent-detail-pairs">
                  {agent.pairView.map((pair) => (
                    <li
                      key={pair.id}
                      className="flex flex-wrap items-center gap-2 text-sm"
                      data-testid={`ms-agent-detail-pair-${pair.id}`}
                    >
                      <span
                        className="min-w-0 [overflow-wrap:anywhere]"
                        data-testid={`ms-agent-detail-pair-name-${pair.id}`}
                      >
                        {visibleText(pair.name)}
                      </span>
                      <span className={chip} data-testid={`ms-agent-detail-pair-state-${pair.id}`}>
                        {pairStateText(pair, localize)}
                      </span>
                      {pair.reason && (
                        <span
                          className="min-w-0 text-xs text-text-secondary [overflow-wrap:anywhere]"
                          data-testid={`ms-agent-detail-pair-reason-${pair.id}`}
                        >
                          {visibleText(pair.reason)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {agent.askSelf && (
                <p className="mt-3 text-sm" data-testid="ms-agent-detail-ask-self">
                  {localize('com_mindstone_agents_talk_self')}
                </p>
              )}
            </section>
          </>
        )}

        {loadError === null && agent !== null && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={primary}
                disabled={!chatEnabled}
                aria-label={localize('com_mindstone_agents_chat_with', { 0: name })}
                aria-describedby={chatEnabled ? undefined : 'ms-agent-detail-readonly-note'}
                onClick={() => navigate(chatUrl(agent.id))}
                data-testid="ms-agent-detail-chat"
              >
                {localize('com_mindstone_agents_chat')}
              </button>
              {changeable && !showForm && (
                <button
                  type="button"
                  className={secondary}
                  aria-label={localize('com_mindstone_agents_edit_named', { 0: name })}
                  onClick={() => {
                    setSaved(false);
                    setEditing(true);
                  }}
                  data-testid="ms-agent-detail-edit"
                >
                  {localize('com_mindstone_agents_edit')}
                </button>
              )}
              {changeable && removeBlocked === null && (
                <button
                  type="button"
                  className={secondary}
                  aria-label={localize('com_mindstone_agents_remove_named', { 0: name })}
                  onClick={() => setRemoving(agent)}
                  data-testid="ms-agent-detail-remove"
                >
                  {localize('com_mindstone_agents_remove')}
                </button>
              )}
              {changeable && removeBlocked !== null && (
                <p
                  className="text-xs text-text-secondary"
                  data-testid="ms-agent-detail-remove-blocked"
                >
                  {removeBlocked}
                </p>
              )}
              {!changeable && chatEnabled && (
                <p
                  className="text-xs text-text-secondary"
                  data-testid="ms-agent-detail-write-blocked"
                >
                  {localize('com_mindstone_agents_readonly_write_note')}
                </p>
              )}
            </div>
            {changingModel && showForm && (
              <ChangeModelDialog
                agent={agent}
                onClose={() => setChangingModel(false)}
                onChanged={() => {
                  setChangingModel(false);
                  setModelChanged(true);
                }}
                onReload={() => void load()}
              />
            )}
          </>
        )}
        {removing !== null && (
          <RemoveAgentDialog
            scope="admin"
            agent={agent ?? removing}
            onClose={() => setRemoving(null)}
            onReload={() => void load()}
            onRemoved={(removed) => {
              const state: AgentPageState = { removed };
              navigate('/mindstone/agents', { state });
            }}
          />
        )}
      </div>
    </div>
  );
}
