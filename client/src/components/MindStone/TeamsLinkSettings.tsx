/**
 * A person's own Teams link (MindStone-Agent #491), in Settings, Account, Microsoft Teams.
 *
 * With Users' agents on, a person gets a one-time code here and sends it to the MindStone bot in a Teams
 * 1:1 chat. From then on their 1:1 messages go to the agent they choose here (their first agent by
 * default; an Admin's default is the install's agent). Group chats and channels are unchanged. It reads
 * and changes only the signed-in person's own link, through /api/mindstone-teams.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone-teams';

export type TeamsLinkState = {
  ok: boolean;
  /** false: Users' agents are off, so there is nothing to link. */
  available?: boolean;
  linked?: boolean;
  linkedAt?: string;
  /** The Teams display name that linked. */
  linkedAs?: string;
  /** false: the chosen agent was removed or isn't this person's any more. */
  agentAvailable?: boolean;
  /** true: the Admin reviews Teams replies before they're sent, so Teams messages go to the shared agent. */
  repliesReviewed?: boolean;
  /** The agent whose Teams conversation's classification level this person can reset (#531), or null. */
  levelReset?: { agentId: string } | null;
  agentId?: string | null;
  defaultAgentId?: string | null;
  choices?: { id: string | null; name: string }[];
};

/** The link state, or undefined while it loads or when it can't be read. */
export function useTeamsLink(): { state?: TeamsLinkState; reload: () => Promise<void> } {
  const [state, setState] = useState<TeamsLinkState>();
  const reload = useCallback(async () => {
    try {
      setState(await request.get<TeamsLinkState>(`${BASE}/link`));
    } catch {
      setState(undefined);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { state, reload };
}

/** Whether a link can be made here: Users' agents are on and the gateway answered. */
export function teamsLinkAvailable(state: TeamsLinkState | undefined): boolean {
  return state?.ok === true && state.available !== false;
}

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

export default function TeamsLinkSettings() {
  const localize = useLocalize();
  const { state, reload } = useTeamsLink();
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const selectId = useId();

  if (!teamsLinkAvailable(state) || !state) return null;

  const run = async (work: () => Promise<void>, failed: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) ?? failed });
    } finally {
      setBusy(false);
    }
  };

  const getCode = () =>
    run(async () => {
      setCode(await request.post(`${BASE}/link-code`, {}));
    }, localize('com_mindstone_teams_link_code_failed'));

  const choose = (agentId: string | null) =>
    run(async () => {
      await request.put(`${BASE}/link`, { agentId });
      await reload();
      setMessage({ ok: true, text: localize('com_mindstone_teams_link_agent_saved') });
    }, localize('com_mindstone_teams_link_failed'));

  const resetLevel = (agentId: string) =>
    run(async () => {
      await request.post(`${BASE}/agents/${encodeURIComponent(agentId)}/classification/reset`, {});
      setConfirmReset(false);
      setMessage({ ok: true, text: localize('com_mindstone_teams_link_reset_done') });
    }, localize('com_mindstone_teams_link_reset_failed'));

  const unlink = () =>
    run(async () => {
      await request.delete(`${BASE}/link`);
      setCode(null);
      await reload();
      setMessage({ ok: true, text: localize('com_mindstone_teams_link_unlinked') });
    }, localize('com_mindstone_teams_link_failed'));

  const checkLinked = () =>
    run(async () => {
      await reload();
    }, localize('com_mindstone_teams_link_failed'));

  const choices = state.choices ?? [];
  const defaultName = choices.find((choice) => choice.id === state.defaultAgentId)?.name;
  // A User's default is their first agent; an Admin's is the install's agent, which the gateway lists first.
  const options: { id: string | null; label: string }[] = choices.some(
    (choice) => choice.id === null,
  )
    ? choices.map((choice) => ({ id: choice.id, label: choice.name }))
    : [
        {
          id: null,
          label: defaultName
            ? localize('com_mindstone_teams_link_default_agent', { 0: defaultName })
            : localize('com_mindstone_teams_link_install_agent'),
        },
        ...choices.map((choice) => ({ id: choice.id, label: choice.name })),
      ];
  // A chosen agent that is gone stays selected, named as gone, so the card shows what Teams does: it refuses.
  const chosenGone = Boolean(state.agentId) && state.agentAvailable === false;
  if (chosenGone)
    options.unshift({
      id: state.agentId ?? null,
      label: localize('com_mindstone_teams_link_agent_gone'),
    });

  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="ms-teams-link">
      <p className="text-pretty text-text-secondary">{localize('com_mindstone_teams_link_hint')}</p>
      {state.repliesReviewed === true && (
        <p className="text-pretty font-medium" data-testid="ms-teams-link-reviewed">
          {localize('com_mindstone_teams_link_reviewed')}
        </p>
      )}
      {state.linked && (
        <>
          <p data-testid="ms-teams-link-state">
            {state.linkedAs
              ? localize('com_mindstone_teams_link_linked_as', {
                  0: state.linkedAs,
                  1: state.linkedAt ? new Date(state.linkedAt).toLocaleString() : '',
                })
              : localize('com_mindstone_teams_link_linked', {
                  0: state.linkedAt ? new Date(state.linkedAt).toLocaleString() : '',
                })}
          </p>
          {chosenGone && (
            <p className="text-pretty text-red-600" data-testid="ms-teams-link-agent-gone">
              {localize('com_mindstone_teams_link_agent_gone_hint')}
            </p>
          )}
          <label htmlFor={selectId} className="font-medium">
            {localize('com_mindstone_teams_link_agent_label')}
          </label>
          <select
            id={selectId}
            className="rounded-md border border-border-medium bg-surface-primary px-2 py-1"
            value={state.agentId ?? ''}
            disabled={busy}
            onChange={(event) => void choose(event.target.value === '' ? null : event.target.value)}
            data-testid="ms-teams-link-agent"
          >
            {options.map((option) => (
              <option key={option.id ?? ''} value={option.id ?? ''}>
                {option.label}
              </option>
            ))}
          </select>
          <div>
            <button
              type="button"
              className="rounded-md border border-border-medium px-3 py-1"
              disabled={busy}
              onClick={() => void unlink()}
              data-testid="ms-teams-unlink"
            >
              {localize('com_mindstone_teams_link_unlink')}
            </button>
          </div>
          {state.levelReset && (
            // #531: the person's own reset of their Teams conversation's classification level, on the agent Teams uses.
            <div className="flex flex-col gap-2" data-testid="ms-teams-level-reset">
              {confirmReset ? (
                <>
                  <p className="text-pretty">
                    {localize('com_mindstone_teams_link_reset_confirm')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="rounded-md border border-border-medium px-3 py-1"
                      disabled={busy}
                      onClick={() => void resetLevel(state.levelReset!.agentId)}
                      data-testid="ms-teams-level-reset-confirm"
                    >
                      {localize('com_mindstone_teams_link_reset_yes')}
                    </button>
                    <button
                      type="button"
                      className="rounded-md border border-border-medium px-3 py-1"
                      disabled={busy}
                      onClick={() => setConfirmReset(false)}
                    >
                      {localize('com_mindstone_teams_link_reset_cancel')}
                    </button>
                  </div>
                </>
              ) : (
                <div>
                  <button
                    type="button"
                    className="rounded-md border border-border-medium px-3 py-1"
                    disabled={busy}
                    onClick={() => setConfirmReset(true)}
                    data-testid="ms-teams-level-reset-start"
                  >
                    {localize('com_mindstone_teams_link_reset')}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {!state.linked && code && (
        <>
          <p className="font-mono text-lg tracking-wider" data-testid="ms-teams-link-code">
            {code.code}
          </p>
          <p className="text-pretty">
            {localize('com_mindstone_teams_link_code_how', {
              0: new Date(code.expiresAt).toLocaleTimeString(),
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-md border border-border-medium px-3 py-1"
              disabled={busy}
              onClick={() => void checkLinked()}
              data-testid="ms-teams-link-check"
            >
              {localize('com_mindstone_teams_link_check')}
            </button>
            <button
              type="button"
              className="rounded-md border border-border-medium px-3 py-1"
              disabled={busy}
              onClick={() => void getCode()}
            >
              {localize('com_mindstone_teams_link_new_code')}
            </button>
          </div>
        </>
      )}
      {!state.linked && !code && (
        <div>
          <button
            type="button"
            className="rounded-md border border-border-medium px-3 py-1"
            disabled={busy}
            onClick={() => void getCode()}
            data-testid="ms-teams-link-get-code"
          >
            {localize('com_mindstone_teams_link_get_code')}
          </button>
        </div>
      )}
      {message && (
        <p role="status" className={message.ok ? 'text-text-secondary' : 'text-red-600'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
