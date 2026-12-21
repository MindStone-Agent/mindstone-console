/**
 * The agent form (MindStone-Agent #534 §3.3, §3.4, §3.6): one form for a new agent and for changing
 * one, in either scope. It shows the fields the scope and the options offer, and no others:
 *
 * - Both scopes: the name, "What is this agent for?", the model (chosen when the agent is made, then
 *   shown read-only), and "Talks to my other agents" once the agent exists (a User's new agent joins
 *   every pair by default).
 * - An Admin's configured agent also has its persona, who can use it, how its identity starts, and
 *   More options ("Can ask itself for a fresh start").
 *
 * A change sends only the fields that changed. A refusal puts the gateway's sentence under the field
 * it names; Everyone refused for want of advanced settings offers the unlock, which only turns them
 * on (the Admin then saves again); the grant and a save never run together, each control saying
 * why it waits. While a save runs, "Saving…" shows beside Save and every control it holds back points at
 * it. Change model waits while the form has unsaved changes, and says so. A stale etag says so and
 * offers Reload. The form has no page around it, so the
 * Agents page and the chat's New agent dialog can both hold it.
 */
import { useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  AgentOptions,
  AgentsScope,
  AgentView,
  AnyAgentView,
  CreateAgentBody,
  StarterIdentity,
  TalksDraft,
  TalksInput,
  UpdateAgentBody,
  UserAgentView,
} from './types';
import type { AccessValue } from './AccessChoice';
import type { FormErrors } from './agentErrors';
import {
  adminNewTalksInput,
  adminTalksInput,
  draftFromInput,
  talksChanges,
  talksForCreate,
  userTalksInput,
} from './talksInput';
import { checkAgentDescription, DESCRIPTION_MAX } from '../AgentDescriptions';
import ModelChoice, { initialModel } from './ModelChoice';
import ModelLockedNote from './ModelLockedNote';
import TalksWithChoice from './TalksWithChoice';
import { visibleText } from '../visibleText';
import PersonaChoice from './PersonaChoice';
import AskSelfOption from './AskSelfOption';
import { formErrors } from './agentErrors';
import AccessChoice from './AccessChoice';
import useAgentsApi from './useAgentsApi';
import { useLocalize } from '~/hooks';

/** The longest starter identity the gateway takes. */
export const IDENTITY_MAX = 4000;

/** The fields the form can put a sentence under; any other goes above Save. */
export const FORM_FIELDS = [
  'name',
  'purpose',
  'model',
  'persona',
  'access',
  'talks',
  'pairs',
  'identity',
] as const;

const primary = 'rounded bg-surface-submit px-4 py-2 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const field =
  'w-full rounded border border-border-medium bg-surface-secondary p-2 text-sm text-text-primary';

type Localize = ReturnType<typeof useLocalize>;

function isAdminAgent(agent: AnyAgentView | undefined): agent is AgentView {
  return agent !== undefined && 'pairView' in agent;
}

/** A sentence read on after other words: "Made from the name" becomes "made from the name". */
export function sentenceTail(text: string): string {
  // Only a leading capitalized common word: "MindStone" keeps its capital.
  return /^[A-Z][a-z]*\b/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** The starter identity the form proposes, from the name and purpose. */
export function starterIdentity(name: string, purpose: string, localize: Localize): string {
  const trimmedName = name.trim();
  const trimmedPurpose = purpose.trim();
  if (!trimmedName) return '';
  return localize('com_mindstone_agents_identity_prefill', {
    0: trimmedName,
    1: trimmedPurpose,
  }).trim();
}

export type AgentFormProps = {
  scope: AgentsScope;
  mode: 'create' | 'edit';
  /** The agent being changed (edit). */
  agent?: AnyAgentView;
  /** A new agent was made: its view, as the gateway answered. */
  onCreated?: (agent: AnyAgentView) => void;
  /** A change was saved. */
  onSaved?: (agent: AnyAgentView | undefined) => void;
  onCancel?: () => void;
  /** Opens Change model, for an Admin's agent. */
  onChangeModel?: () => void;
  /** Reads the agent again after a stale save; the list is read again when not given. */
  onReload?: () => void;
  /** A save started (true) or ended (false), whatever its answer: a refusal or error ends it too. */
  onSavingChange?: (saving: boolean) => void;
};

export default function AgentForm(props: AgentFormProps) {
  const localize = useLocalize();
  const { scope, mode } = props;
  const userEdit = scope === 'user' && mode === 'edit';
  // A new Admin agent reads the list too: each other agent's own switch decides its pair's start.
  const adminCreate = scope === 'admin' && mode === 'create';
  const api = useAgentsApi(scope, { list: userEdit || adminCreate, options: true });

  if (api.options.isError) {
    return (
      <div
        role="alert"
        className="flex flex-col gap-2 rounded border border-status-error p-3 text-sm text-status-error"
        data-testid="ms-agent-form-options-error"
      >
        <p>{localize('com_mindstone_agents_options_error')}</p>
        <button
          type="button"
          className={`self-start ${secondary}`}
          onClick={() => void api.options.refetch()}
          data-testid="ms-agent-form-options-retry"
        >
          {localize('com_mindstone_agents_retry')}
        </button>
      </div>
    );
  }
  const listPending =
    api.list.data === undefined && (userEdit || (adminCreate && !api.list.isError));
  if (!api.options.data || listPending) {
    return (
      <p className="text-sm text-text-secondary" data-testid="ms-agent-form-loading">
        {localize('com_mindstone_agents_loading')}
      </p>
    );
  }
  return (
    <AgentFormBody
      {...props}
      api={api}
      options={api.options.data}
      ownAgents={(userEdit ? (api.list.data ?? []) : []) as UserAgentView[]}
      adminAgents={(adminCreate ? (api.list.data ?? []) : []) as AgentView[]}
    />
  );
}

function AgentFormBody({
  scope,
  mode,
  agent,
  onCreated,
  onSaved,
  onCancel,
  onChangeModel,
  onReload,
  onSavingChange,
  api,
  options,
  ownAgents,
  adminAgents,
}: AgentFormProps & {
  api: ReturnType<typeof useAgentsApi>;
  options: AgentOptions;
  ownAgents: UserAgentView[];
  adminAgents: AgentView[];
}) {
  const localize = useLocalize();
  const id = useId();
  const isAdmin = scope === 'admin';
  const editing = mode === 'edit' && agent !== undefined;
  // An Admin's fields come only with the Admin scope, whatever shape the agent has.
  const adminAgent = isAdmin && isAdminAgent(agent) ? agent : undefined;
  const placeholderName = adminAgent?.nameIsPlaceholder === true;

  const startName = editing && !placeholderName ? agent.name : '';
  const startPurpose = editing ? agent.purpose : '';
  const [name, setName] = useState(startName);
  const [purpose, setPurpose] = useState(startPurpose);
  const [model, setModel] = useState(() => initialModel(options));
  const [persona, setPersona] = useState<string | null>(adminAgent?.persona?.id ?? null);
  const [access, setAccess] = useState<AccessValue>(adminAgent?.access ?? 'admins');
  const [askSelf, setAskSelf] = useState(adminAgent?.askSelf ?? false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [identityMode, setIdentityMode] = useState<StarterIdentity['mode']>('starter');
  const [identityText, setIdentityText] = useState<string | null>(null);

  /** The talk control: shown for an Admin's agents, and for a User's once the agent exists. */
  const talksInput: TalksInput | null = useMemo(() => {
    if (isAdmin)
      return adminAgent
        ? adminTalksInput(adminAgent, options)
        : adminNewTalksInput(options, adminAgents);
    if (editing) return userTalksInput(agent as UserAgentView, ownAgents);
    return null;
  }, [isAdmin, adminAgent, options, adminAgents, editing, agent, ownAgents]);
  const [talks, setTalks] = useState<TalksDraft | null>(() =>
    talksInput ? draftFromInput(talksInput) : null,
  );

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FormErrors | null>(null);
  const [created, setCreated] = useState<AnyAgentView | null>(null);
  const [saved, setSaved] = useState(false);
  /** Advanced settings were turned on after a refusal: the Admin saves again, nothing saves for them. */
  const [granted, setGranted] = useState(false);
  /** The grant is running: Save waits for it, so the grant can't settle over a save's result. */
  const [granting, setGranting] = useState(false);
  /** A save is in flight: a second submit does nothing until it settles. */
  const inFlight = useRef(false);

  const purposeCheck = checkAgentDescription(purpose);
  const purposeLength = [...purpose.trim()].length;
  const shownIdentity = identityText ?? starterIdentity(name, purpose, localize);

  const changes = (): UpdateAgentBody => {
    if (!editing) return {};
    const body: UpdateAgentBody = {};
    const trimmed = name.trim();
    if (trimmed && trimmed !== agent.name) body.name = trimmed;
    if (purposeCheck.ok && (purposeCheck.value ?? '') !== agent.purpose) {
      body.purpose = purposeCheck.value ?? '';
    }
    if (adminAgent) {
      if (persona !== (adminAgent.persona?.id ?? null)) body.persona = persona;
      if (adminAgent.access !== 'always' && access !== adminAgent.access && access !== 'always') {
        body.access = access;
      }
      if (askSelf !== adminAgent.askSelf) body.askSelf = askSelf;
    }
    if (talksInput && talks) Object.assign(body, talksChanges(talksInput, talks));
    return body;
  };
  const pending = editing ? changes() : {};
  /** A purpose changed into one the gateway refuses: a change, and Save says what's wrong. */
  const purposeBad = editing && purpose !== startPurpose && !purposeCheck.ok;
  /** A name the agent had, cleared: a change, refused before sending rather than skipped. */
  const nameEmptied = editing && startName !== '' && !name.trim();
  const nothingChanged =
    editing && Object.keys(pending).length === 0 && !purposeBad && !nameEmptied;
  /** The form holds changes not yet saved: Change model waits, so a model change can't drop them. */
  const unsaved = editing && !nothingChanged;

  /** Checks the form can make before sending: a sentence per field, or none. */
  const localProblems = (): Record<string, string> => {
    const problems: Record<string, string> = {};
    if ((!editing || nameEmptied) && !name.trim()) {
      problems.name = localize('com_mindstone_agents_name_needed');
    }
    if (!purposeCheck.ok && (!editing || purpose !== startPurpose)) {
      problems.purpose = localize(
        purposeCheck.lineBreak
          ? 'com_mindstone_agents_purpose_one_line'
          : 'com_mindstone_agents_purpose_too_long',
        { 0: String(DESCRIPTION_MAX) },
      );
    }
    if (
      !editing &&
      isAdmin &&
      identityMode === 'starter' &&
      [...shownIdentity].length > IDENTITY_MAX
    ) {
      problems.identity = localize('com_mindstone_agents_identity_too_long', {
        0: String(IDENTITY_MAX),
      });
    }
    return problems;
  };

  const createBody = (): CreateAgentBody => {
    const body: CreateAgentBody = {
      name: name.trim(),
      purpose: purposeCheck.ok ? (purposeCheck.value ?? '') : purpose,
      model,
    };
    if (!isAdmin) return body;
    body.persona = persona;
    body.access = access === 'everyone' ? 'everyone' : 'admins';
    if (talks && talksInput) Object.assign(body, talksForCreate(talksInput, talks));
    if (askSelf) body.askSelf = true;
    body.identity =
      identityMode === 'starter' ? { mode: 'starter', text: shownIdentity } : { mode: 'formation' };
    return body;
  };

  const send = async (body: CreateAgentBody | UpdateAgentBody) => {
    if (granting) return;
    inFlight.current = true;
    setSaving(true);
    onSavingChange?.(true);
    // The unlock stays while the save runs, its Turn on waiting with a reason, so the two never overlap.
    setErrors((shown) => (shown?.advanced ? shown : null));
    setSaved(false);
    setGranted(false);
    try {
      if (editing) {
        const result = await api.update(agent, body as UpdateAgentBody);
        setErrors(null);
        setSaved(true);
        onSaved?.(result);
      } else {
        const result = await api.create(body as CreateAgentBody);
        setErrors(null);
        if (result) {
          setCreated(result);
          onCreated?.(result);
        }
      }
    } catch (error) {
      // Only the fields this form shows; a sentence for any other (the model, once fixed) goes above Save.
      const shownFields = FORM_FIELDS.filter(
        (key) =>
          (isAdmin || !['persona', 'access', 'identity'].includes(key)) &&
          (!editing || !['model', 'identity'].includes(key)) &&
          (talksInput !== null || !['talks', 'pairs'].includes(key)),
      );
      const shown = formErrors(error, shownFields, localize);
      setErrors(shown);
    } finally {
      inFlight.current = false;
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  /** Saves what is on screen now: the local checks, then the body built from the form. */
  const submitNow = () => {
    if (inFlight.current) return;
    const problems = localProblems();
    if (Object.keys(problems).length > 0) {
      setErrors({ fields: problems });
      return;
    }
    if (editing && nothingChanged) return;
    void send(editing ? pending : createBody());
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    submitNow();
  };

  const reload = () => {
    setErrors(null);
    if (onReload) onReload();
    else void api.list.refetch();
  };

  if (created) {
    return (
      <div className="flex flex-col gap-1 text-sm" data-testid="ms-agent-form-created">
        <p role="status">
          {localize('com_mindstone_agents_created', { 0: visibleText(created.name) })}
        </p>
        {isAdmin && (
          <p>
            {localize('com_mindstone_agents_field_id')}:{' '}
            <span className="break-all font-mono" data-testid="ms-agent-form-created-id">
              {visibleText(created.id)}
            </span>
          </p>
        )}
      </div>
    );
  }

  const fieldError = (key: string) => errors?.fields[key];
  /** "Saving…" beside Save; every control a save holds back points at it. */
  const savingId = `${id}-saving`;
  const waitId = saving ? savingId : undefined;
  const describe = (...ids: (string | false | undefined)[]) =>
    ids.filter(Boolean).join(' ') || undefined;
  const canCreate = editing || options.canCreate;
  const saveBlockedId = `${id}-save-blocked`;
  let saveBlocked: string | null = null;
  if (!canCreate) {
    saveBlocked = visibleText(options.reason ?? localize('com_mindstone_agents_cannot_create'));
  } else if (granting) {
    saveBlocked = localize('com_mindstone_agents_waiting_for_advanced');
  } else if (nothingChanged) {
    saveBlocked = localize('com_mindstone_agents_nothing_changed');
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={submit}
      noValidate
      data-testid="ms-agent-form"
      data-scope={scope}
      data-mode={mode}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-name`} className="text-sm font-medium">
          {localize('com_mindstone_agents_field_name')}
        </label>
        <input
          id={`${id}-name`}
          className={field}
          value={name}
          placeholder={placeholderName && agent ? visibleText(agent.name) : undefined}
          disabled={saving}
          aria-invalid={fieldError('name') ? true : undefined}
          aria-describedby={describe(
            `${id}-name-hint`,
            fieldError('name') && `${id}-name-error`,
            waitId,
          )}
          onChange={(event) => setName(event.target.value)}
          data-testid="ms-agent-name-input"
        />
        <p id={`${id}-name-hint`} className="text-xs text-text-secondary">
          {options.nameRule ? visibleText(options.nameRule) : ''}
          {editing && isAdmin ? ` ${localize('com_mindstone_agents_rename_note')}` : ''}
        </p>
        {!editing && isAdmin && options.idRule && (
          <p className="text-xs text-text-secondary" data-testid="ms-agent-id-rule">
            {localize('com_mindstone_agents_id_rule', {
              0: sentenceTail(visibleText(options.idRule)),
            })}
          </p>
        )}
        {editing && isAdmin && (
          <p className="text-xs" data-testid="ms-agent-form-id">
            {localize('com_mindstone_agents_field_id')}:{' '}
            <span className="break-all font-mono">{visibleText(agent.id)}</span>
          </p>
        )}
        {fieldError('name') && (
          <p id={`${id}-name-error`} role="alert" className="text-sm text-status-error">
            {fieldError('name')}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-purpose`} className="text-sm font-medium">
          {localize('com_mindstone_agents_purpose_label')}
        </label>
        <input
          id={`${id}-purpose`}
          className={field}
          value={purpose}
          disabled={saving}
          aria-invalid={fieldError('purpose') ? true : undefined}
          aria-describedby={describe(
            `${id}-purpose-hint`,
            `${id}-purpose-count`,
            fieldError('purpose') && `${id}-purpose-error`,
            waitId,
          )}
          onChange={(event) => setPurpose(event.target.value)}
          data-testid="ms-agent-purpose-input"
        />
        <div className="flex justify-between gap-2 text-xs text-text-secondary">
          <p id={`${id}-purpose-hint`}>{localize('com_mindstone_agents_purpose_hint')}</p>
          <p id={`${id}-purpose-count`} data-testid="ms-agent-purpose-count">
            {localize('com_mindstone_agents_purpose_count', {
              0: String(purposeLength),
              1: String(DESCRIPTION_MAX),
            })}
          </p>
        </div>
        {fieldError('purpose') && (
          <p id={`${id}-purpose-error`} role="alert" className="text-sm text-status-error">
            {fieldError('purpose')}
          </p>
        )}
      </div>

      {editing ? (
        <ModelLockedNote
          scope={scope}
          model={agent.model}
          onChangeModel={onChangeModel}
          disabled={saving || unsaved}
          disabledReason={
            !saving && unsaved ? localize('com_mindstone_agents_change_model_unsaved') : undefined
          }
          waitReasonId={waitId}
        />
      ) : (
        <ModelChoice
          options={options}
          value={model}
          onChange={setModel}
          error={fieldError('model')}
          disabled={saving}
          waitReasonId={waitId}
        />
      )}

      {isAdmin && ((options.personas ?? []).length > 0 || adminAgent?.persona) && (
        <PersonaChoice
          scope={scope}
          personas={options.personas ?? []}
          current={adminAgent?.persona ?? undefined}
          value={persona}
          onChange={setPersona}
          error={fieldError('persona')}
          disabled={saving}
          waitReasonId={waitId}
        />
      )}

      <AccessChoice
        scope={scope}
        value={access}
        onChange={setAccess}
        error={fieldError('access')}
        disabled={saving}
        waitReasonId={waitId}
        needsAdvanced={
          // Only while the refusal stands and the form still asks for Everyone: turning advanced
          // settings on saves nothing; the Admin presses Save, which sends the form as it is.
          errors?.advanced && access === 'everyone'
            ? {
                onGranted: () => {
                  setErrors(null);
                  setGranted(true);
                },
                onGranting: setGranting,
                onCancel: () => setErrors(null),
              }
            : undefined
        }
      />

      {talksInput && talks && (
        <div className="flex flex-col gap-1">
          <TalksWithChoice
            scope={scope}
            input={talksInput}
            value={talks}
            onChange={setTalks}
            disabled={saving}
            waitReasonId={waitId}
          />
          {(fieldError('talks') || fieldError('pairs')) && (
            <p
              role="alert"
              className="text-sm text-status-error"
              data-testid="ms-agent-talks-error"
            >
              {[fieldError('talks'), fieldError('pairs')].filter(Boolean).join(' ')}
            </p>
          )}
        </div>
      )}

      {isAdmin && !editing && (
        <fieldset className="flex flex-col gap-1" data-testid="ms-agent-form-identity">
          <legend className="text-sm font-medium">
            {localize('com_mindstone_agents_field_identity')}
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={`${id}-identity`}
              checked={identityMode === 'starter'}
              disabled={saving}
              aria-describedby={waitId}
              onChange={() => setIdentityMode('starter')}
              data-testid="ms-agent-identity-starter"
            />
            {localize('com_mindstone_agents_identity_starter')}
          </label>
          {identityMode === 'starter' && (
            <textarea
              className={`${field} ml-6 min-h-[5rem] w-auto`}
              value={shownIdentity}
              disabled={saving}
              aria-label={localize('com_mindstone_agents_identity_starter')}
              aria-describedby={describe(fieldError('identity') && `${id}-identity-error`, waitId)}
              onChange={(event) => setIdentityText(event.target.value)}
              data-testid="ms-agent-identity-text"
            />
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={`${id}-identity`}
              checked={identityMode === 'formation'}
              disabled={saving}
              aria-describedby={waitId}
              onChange={() => setIdentityMode('formation')}
              data-testid="ms-agent-identity-formation"
            />
            {localize('com_mindstone_agents_identity_formation')}
          </label>
          <p className="text-xs text-text-secondary">
            {localize('com_mindstone_agents_identity_keeps_name')}
          </p>
          {fieldError('identity') && (
            <p id={`${id}-identity-error`} role="alert" className="text-sm text-status-error">
              {fieldError('identity')}
            </p>
          )}
        </fieldset>
      )}

      {isAdmin && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className="self-start text-sm text-accent-primary hover:underline"
            aria-expanded={moreOpen}
            aria-controls={`${id}-more`}
            onClick={() => setMoreOpen((open) => !open)}
            data-testid="ms-agent-more-options"
          >
            {localize('com_mindstone_agents_more_options')}
          </button>
          {moreOpen && (
            <div id={`${id}-more`} className="ml-2">
              <AskSelfOption
                value={askSelf}
                onChange={setAskSelf}
                disabled={saving}
                waitReasonId={waitId}
              />
            </div>
          )}
        </div>
      )}

      {errors?.general && (
        <div
          role="alert"
          className="flex flex-col gap-2 text-sm text-status-error"
          data-testid="ms-agent-form-error"
        >
          <p>{errors.general}</p>
          {errors.stale && (
            <button
              type="button"
              className={`self-start ${secondary}`}
              onClick={reload}
              data-testid="ms-agent-form-reload"
            >
              {localize('com_mindstone_agents_reload')}
            </button>
          )}
        </div>
      )}
      {saved && (
        <p role="status" className="text-sm" data-testid="ms-agent-form-saved">
          {localize('com_mindstone_agents_saved')}
        </p>
      )}
      {granted && (
        <p role="status" className="text-sm" data-testid="ms-agent-form-granted">
          {localize('com_mindstone_agents_advanced_on')}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className={primary}
          disabled={saving || saveBlocked !== null}
          aria-describedby={describe(saveBlocked !== null && saveBlockedId, waitId)}
          data-testid="ms-agent-form-save"
        >
          {localize(editing ? 'com_mindstone_agents_save' : 'com_mindstone_agents_create')}
        </button>
        {onCancel && (
          <button
            type="button"
            className={secondary}
            disabled={saving}
            aria-describedby={waitId}
            onClick={onCancel}
            data-testid="ms-agent-form-cancel"
          >
            {localize('com_mindstone_cancel')}
          </button>
        )}
        {saving && (
          <p
            id={savingId}
            role="status"
            className="text-sm text-text-secondary"
            data-testid="ms-agent-form-saving"
          >
            {localize('com_mindstone_agents_access_unlock_saving')}
          </p>
        )}
        {saveBlocked !== null && (
          <p
            id={saveBlockedId}
            className="text-sm text-text-secondary [overflow-wrap:anywhere]"
            data-testid="ms-agent-form-save-blocked"
          >
            {saveBlocked}
          </p>
        )}
      </div>
    </form>
  );
}
