/**
 * Removing an agent (MindStone-Agent #534 §3.4), for an Admin's configured agent and a User's own.
 * The dialog says what removal does for that kind of agent, word for word: a configured agent's
 * conversations and what it learned stay, and a User's agent's memory goes permanently. Remove waits
 * until the agent's name is typed exactly as shown, then sends one DELETE with the agent's etag.
 *
 * - A refusal shows the gateway's sentence as sent (a running agent's "This agent is answering now.
 *   Try again when it finishes." included); a stale etag says so and offers Reload; a gateway that
 *   can't be reached gets the Console's one sentence.
 * - A User's agent may answer 202 `{ finished: false }` before its removal is done: the dialog then
 *   says "Finishing removal" with the gateway's sentence, and Retry sends DELETE again.
 * - A finished removal hands the page the agent's name and the gateway's `note`, when it sends one
 *   (a configured agent's folder left in place, say), for the page to show as sent.
 */
import { useId, useRef, useState } from 'react';
import { OGDialog, OGDialogContent, OGDialogTitle } from '@librechat/client';
import type { AgentsScope, AnyAgentView } from './types';
import type { FormErrors } from './agentErrors';
import { formErrors, readRefusal } from './agentErrors';
import { visibleText } from '../visibleText';
import useAgentsApi from './useAgentsApi';
import { useLocalize } from '~/hooks';

/** What a finished removal leaves for the page to say: the name as shown, and the gateway's note. */
export type RemovedAgent = { id: string; name: string; note?: string };

/**
 * The gateway's answer to DELETE: an Admin's `{ ok, removed, kept, note? }` (MindStone-Agent
 * API_REFERENCE, "Agents: the Agents page's write routes"), a User's `{ ok, removed }`, or a User's
 * 202 `{ finished: false, error }` while the removal is still running.
 */
type RemoveAnswer = { finished?: unknown; error?: unknown; note?: unknown } | undefined;

const primary = 'rounded bg-surface-submit px-4 py-2 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const field =
  'w-full rounded border border-border-medium bg-surface-secondary p-2 text-sm text-text-primary';

export default function RemoveAgentDialog({
  scope,
  agent,
  onClose,
  onRemoved,
  onReload,
}: {
  scope: AgentsScope;
  /** The agent as the page has it now; a Reload hands in its new etag. */
  agent: AnyAgentView;
  onClose: () => void;
  onRemoved: (removed: RemovedAgent) => void;
  /** Reads the agent again after a stale refusal. */
  onReload?: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const api = useAgentsApi(scope, { list: false, options: false });
  const name = visibleText(agent.name);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FormErrors | null>(null);
  /** The removal started but hasn't finished (a User's 202): the gateway's sentence. */
  const [finishing, setFinishing] = useState<string | null>(null);
  /** A removal is in flight: a second click sends nothing until it settles. */
  const inFlight = useRef(false);

  // The name as the dialog shows it, so hidden characters are typed as they are shown.
  const nameTyped = typed === name;

  const send = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setErrors(null);
    try {
      const answer = (await api.remove(agent)) as RemoveAnswer;
      if (answer?.finished === false) {
        setFinishing(typeof answer.error === 'string' ? visibleText(answer.error) : '');
        return;
      }
      onRemoved({
        id: agent.id,
        name,
        ...(typeof answer?.note === 'string' ? { note: visibleText(answer.note) } : {}),
      });
    } catch (error) {
      const refusal = readRefusal(error);
      if (refusal.finished === false) {
        setFinishing(refusal.error !== undefined ? visibleText(refusal.error) : '');
      } else if (refusal.status === undefined || refusal.status >= 500) {
        setErrors({ fields: {}, general: localize('com_mindstone_agents_remove_failed') });
      } else {
        setErrors(formErrors(error, [], localize));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const reload = () => {
    setErrors(null);
    onReload?.();
  };

  const blockedId = `${id}-blocked`;
  let blocked: string | null = null;
  if (busy) blocked = localize('com_mindstone_agents_removing');
  else if (finishing === null && !nameTyped) {
    blocked = localize('com_mindstone_agents_remove_type_needed');
  }
  const describedBy = blocked !== null ? blockedId : undefined;

  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="w-11/12 max-w-lg p-5"
        aria-describedby={`${id}-text`}
        data-testid="ms-agent-remove-dialog"
      >
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (finishing === null && nameTyped) void send();
          }}
        >
          <OGDialogTitle className="text-lg font-medium [overflow-wrap:anywhere]">
            {localize('com_mindstone_agents_remove_title', { 0: name })}
          </OGDialogTitle>
          <p
            id={`${id}-text`}
            className="text-sm [overflow-wrap:anywhere]"
            data-testid="ms-agent-remove-text"
          >
            {localize(
              scope === 'user'
                ? 'com_mindstone_agents_remove_user'
                : 'com_mindstone_agents_remove_configured',
              { 0: name },
            )}
          </p>
          {finishing === null ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-name`} className="text-sm [overflow-wrap:anywhere]">
                {localize('com_mindstone_agents_remove_type', { 0: name })}
              </label>
              <input
                id={`${id}-name`}
                className={field}
                value={typed}
                autoComplete="off"
                disabled={busy}
                aria-describedby={describedBy}
                onChange={(event) => setTyped(event.target.value)}
                data-testid="ms-agent-remove-name"
              />
            </div>
          ) : (
            <div role="status" className="flex flex-col gap-1 text-sm">
              <p className="font-medium" data-testid="ms-agent-remove-finishing">
                {localize('com_mindstone_agents_remove_finishing')}
              </p>
              {finishing && (
                <p
                  className="[overflow-wrap:anywhere]"
                  data-testid="ms-agent-remove-finishing-text"
                >
                  {finishing}
                </p>
              )}
            </div>
          )}
          {errors?.general && (
            <div
              role="alert"
              className="flex flex-col gap-2 text-sm text-status-error [overflow-wrap:anywhere]"
              data-testid="ms-agent-remove-error"
            >
              <p>{errors.general}</p>
              {errors.stale && onReload && (
                <button
                  type="button"
                  className={`self-start ${secondary}`}
                  onClick={reload}
                  data-testid="ms-agent-remove-reload"
                >
                  {localize('com_mindstone_agents_reload')}
                </button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {finishing === null ? (
              <button
                type="submit"
                className={primary}
                disabled={busy || !nameTyped}
                aria-describedby={describedBy}
                data-testid="ms-agent-remove-confirm"
              >
                {localize('com_mindstone_agents_remove')}
              </button>
            ) : (
              <button
                type="button"
                className={primary}
                disabled={busy}
                aria-describedby={describedBy}
                onClick={() => void send()}
                data-testid="ms-agent-remove-retry"
              >
                {localize('com_mindstone_agents_retry')}
              </button>
            )}
            <button
              type="button"
              className={secondary}
              disabled={busy}
              aria-describedby={describedBy}
              onClick={onClose}
              data-testid="ms-agent-remove-cancel"
            >
              {localize('com_mindstone_cancel')}
            </button>
            {blocked !== null && (
              <p
                id={blockedId}
                className="text-sm text-text-secondary"
                data-testid="ms-agent-remove-blocked"
              >
                {blocked}
              </p>
            )}
          </div>
        </form>
      </OGDialogContent>
    </OGDialog>
  );
}
