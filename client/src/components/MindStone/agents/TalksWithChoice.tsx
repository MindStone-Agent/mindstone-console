/**
 * "Talks to my other agents": one switch for the agent, and one row per other agent (a pair), the
 * same control for an Admin's configured agents and a User's own agents (MindStone-Agent #534, the
 * one-model condition). Each scope's view is mapped to the one input this takes (talksInput.ts).
 *
 * - The switch is on, off, or set one way in the config. Its note says what turning it off does in
 *   this scope, and stays shown while it is off:
 *   - An Admin's agent: turning it off takes the agent out of every other agent's list, and turning
 *     it back on doesn't bring back earlier choices (the config keeps none).
 *   - A User's agent: turning it off only pauses asking; the pair choices are kept, and turning it
 *     back on brings them back.
 * - A new agent, or one switched back on, joins every pair, but a pair with an agent whose own
 *   switch is off stays off until that switch is on, and the control says so. A new agent's pair
 *   with an agent whose switch is set in the config is left to the config and isn't sent.
 * - A pair is on, off, or one-way (set in the config). A one-way pair is never shown as checked or
 *   unchecked. Changing it, or a switch set in config, opens a confirm with two choices, each sent
 *   with `confirmOneWay`; Cancel changes nothing.
 * - A one-way pair the install's list of askable agents causes, or an agent's own switch causes,
 *   can't be changed here (its reason code says which), and the row says where to change it.
 * - When agents can't talk on this install, or the Admin manages a User's setting, everything is
 *   shown read-only with the reason. No control is ever disabled without its reason.
 */
import { useId, useState } from 'react';
import type { AgentPairView, AgentsScope, TalksDraft, TalksInput } from './types';
import { visibleText } from '../visibleText';
import { useLocalize } from '~/hooks';

type Confirm = { kind: 'pair'; pair: AgentPairView } | { kind: 'switch' };

const box =
  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border border-border-heavy text-xs';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

function mark(checked: boolean | 'mixed'): string {
  if (checked === 'mixed') return '–';
  return checked ? '✓' : '';
}

export default function TalksWithChoice({
  scope,
  input,
  value,
  onChange,
  disabled = false,
  waitReasonId,
}: {
  scope: AgentsScope;
  /** What the agent's view shows now. */
  input: TalksInput;
  /** The chosen state. */
  value: TalksDraft;
  onChange: (draft: TalksDraft) => void;
  /** While a save runs. */
  disabled?: boolean;
  /** The id of the form's sentence that says why the controls wait (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const unavailable = !input.available.ok;
  const unavailableText = input.available.managed
    ? visibleText(input.available.reason ?? localize('com_mindstone_agents_talks_managed'))
    : visibleText(input.available.reason ?? localize('com_mindstone_agents_talks_unavailable'));
  const unavailableId = `${id}-unavailable`;
  const offNoteId = `${id}-off-note`;
  const onNoteId = `${id}-on-note`;
  const pairsOffId = `${id}-pairs-off`;
  const locked = unavailable || disabled;
  /** Why a control waits while a save runs, added to whatever else explains it. */
  const waitId = disabled && waitReasonId ? waitReasonId : '';
  const withWait = (reason: string | undefined) =>
    [reason ?? '', waitId].filter(Boolean).join(' ') || undefined;

  const switchChecked: boolean | 'mixed' =
    value.talks === 'config' ? 'mixed' : value.talks === 'on';
  const switchedBackOn = value.talks === 'on' && input.talks !== 'on';
  /** An Admin's switch, back on: earlier choices aren't remembered, said before Save. */
  const forgetNote = switchedBackOn && !input.remembersPairs;
  /** What turning the switch off does, in this scope: shown whether it is on or off. */
  const offNoteShown = value.talks !== 'config' && !forgetNote;
  const othersOffNote =
    value.talks === 'on' && input.pairs.length > 0 && (input.isNew === true || switchedBackOn);

  /** What explains the switch, if anything is shown: why it can't change, config, or a note. */
  let switchReasonId: string | undefined;
  if (unavailable) switchReasonId = unavailableId;
  else if (value.talks === 'config') switchReasonId = `${id}-config`;
  else if (forgetNote) switchReasonId = onNoteId;
  else if (offNoteShown) switchReasonId = offNoteId;

  /** What explains a pair row, if anything: why nothing can change, the switch, or the row's reason. */
  const pairReasonId = (reasonId: string, explained: boolean): string | undefined => {
    if (unavailable) return unavailableId;
    if (value.talks !== 'on') return pairsOffId;
    return explained ? reasonId : undefined;
  };

  const setSwitch = (talks: TalksDraft['talks'], confirmOneWay = value.confirmOneWay) => {
    // Back on: the kept choices (a User's agent), as it has them now when it was on, else the fresh
    // default (every pair on).
    const pairs =
      talks === 'on' && value.talks !== 'on'
        ? Object.fromEntries(
            input.pairs.map((pair) => [
              pair.id,
              input.talks === 'on' || input.remembersPairs ? pair.state : ('on' as const),
            ]),
          )
        : value.pairs;
    onChange({ talks, pairs, confirmOneWay });
  };

  const clickSwitch = () => {
    if (locked) return;
    if (value.talks === 'config') {
      setConfirm({ kind: 'switch' });
      return;
    }
    setSwitch(value.talks === 'on' ? 'off' : 'on');
  };

  const setPair = (pairId: string, state: AgentPairView['state'], confirmOneWay = false) => {
    onChange({
      ...value,
      pairs: { ...value.pairs, [pairId]: state },
      confirmOneWay: value.confirmOneWay || confirmOneWay,
    });
  };

  /** A pair that can't change here, and why: off while the switch is, or set by another setting. */
  const pairLock = (pair: AgentPairView): string | null => {
    if (value.talks !== 'on') return localize('com_mindstone_agents_talks_pairs_need_switch');
    if (pair.otherSwitchOff) {
      return localize('com_mindstone_agents_talks_pair_other_off', { 0: visibleText(pair.name) });
    }
    if (pair.otherSwitchConfig) {
      return localize('com_mindstone_agents_talks_pair_other_config', {
        0: visibleText(pair.name),
      });
    }
    const state = value.pairs[pair.id] ?? pair.state;
    if (state !== 'one-way') return null;
    // Keyed on the gateway's reason code, never on its sentence.
    if (pair.reasonCode === 'install_list') {
      return localize('com_mindstone_agents_talks_pair_install');
    }
    if (pair.reasonCode === 'not_askable') {
      return localize('com_mindstone_agents_talks_pair_askable', { 0: visibleText(pair.name) });
    }
    return null;
  };

  const clickPair = (pair: AgentPairView) => {
    if (locked || pairLock(pair) !== null) return;
    const state = value.pairs[pair.id] ?? pair.state;
    if (state === 'one-way') {
      setConfirm({ kind: 'pair', pair });
      return;
    }
    setPair(pair.id, state === 'on' ? 'off' : 'on');
  };

  const choose = (state: 'on' | 'off') => {
    if (confirm?.kind === 'pair') setPair(confirm.pair.id, state, true);
    if (confirm?.kind === 'switch') setSwitch(state, true);
    setConfirm(null);
  };

  return (
    <section
      className="flex flex-col gap-3"
      data-testid="ms-talks-with"
      data-component="TalksWithChoice"
      data-scope={scope}
      aria-labelledby={`${id}-heading`}
    >
      <h3 id={`${id}-heading`} className="text-sm font-medium">
        {localize('com_mindstone_agents_detail_talks')}
      </h3>
      {unavailable && (
        <p
          id={unavailableId}
          className="text-sm text-text-secondary [overflow-wrap:anywhere]"
          data-testid="ms-talks-unavailable"
        >
          {unavailableText}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <button
          type="button"
          role="checkbox"
          aria-checked={switchChecked}
          aria-describedby={withWait(switchReasonId)}
          disabled={locked}
          className="flex items-center gap-2 self-start text-sm disabled:opacity-60"
          onClick={clickSwitch}
          data-testid="ms-talks-switch"
        >
          <span className={box} aria-hidden="true">
            {mark(switchChecked)}
          </span>
          {localize('com_mindstone_agents_talks_switch')}
        </button>
        {value.talks === 'config' && (
          <p
            id={`${id}-config`}
            className="text-xs text-text-secondary"
            data-testid="ms-talks-config"
          >
            {localize('com_mindstone_agents_talk_config')}
            {input.talksReason ? ` ${visibleText(input.talksReason)}` : ''}
          </p>
        )}
        {offNoteShown && (
          <p id={offNoteId} className="text-xs text-text-secondary" data-testid="ms-talks-off-note">
            {localize(
              input.remembersPairs
                ? 'com_mindstone_agents_talks_off_note_user'
                : 'com_mindstone_agents_talks_off_note',
            )}
          </p>
        )}
        {forgetNote && (
          <p
            id={onNoteId}
            role="status"
            className="text-xs text-text-warning"
            data-testid="ms-talks-on-note"
          >
            {localize('com_mindstone_agents_talks_on_note')}
          </p>
        )}
        {othersOffNote && (
          <p className="text-xs text-text-secondary" data-testid="ms-talks-others-off-note">
            {localize('com_mindstone_agents_talks_others_off')}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-sm">{localize('com_mindstone_agents_talks_with_label')}</p>
        {value.talks !== 'on' && input.pairs.length > 0 && (
          <p
            id={pairsOffId}
            className="text-xs text-text-secondary"
            data-testid="ms-talks-pairs-off"
          >
            {localize('com_mindstone_agents_talks_pairs_need_switch')}
          </p>
        )}
        {input.pairs.length === 0 && (
          <p className="text-xs text-text-secondary" data-testid="ms-talks-no-others">
            {localize('com_mindstone_agents_talks_no_others')}
          </p>
        )}
        <ul className="flex flex-col gap-1" data-testid="ms-talks-pairs">
          {input.pairs.map((pair) => {
            // With the switch off every pair is off; set in config, the pairs show as the config has
            // them. A pair locked by the other agent's switch is never shown checked, even from a
            // draft made before the agents list said so.
            const state =
              value.talks === 'off' || pair.otherSwitchOff || pair.otherSwitchConfig
                ? 'off'
                : (value.pairs[pair.id] ?? pair.state);
            const checked: boolean | 'mixed' = state === 'one-way' ? 'mixed' : state === 'on';
            const lock = pairLock(pair);
            const reasonId = `${id}-pair-${pair.id}-reason`;
            const showReason = state === 'one-way';
            const describedBy = pairReasonId(reasonId, showReason || lock !== null);
            return (
              <li
                key={pair.id}
                className="flex flex-col gap-0.5"
                data-testid={`ms-talks-pair-${pair.id}`}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  aria-describedby={withWait(describedBy)}
                  disabled={locked || lock !== null}
                  className="flex items-center gap-2 self-start text-sm disabled:opacity-60"
                  onClick={() => clickPair(pair)}
                  data-testid={`ms-talks-pair-toggle-${pair.id}`}
                >
                  <span className={box} aria-hidden="true">
                    {mark(checked)}
                  </span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{visibleText(pair.name)}</span>
                </button>
                {(showReason || lock !== null) && value.talks === 'on' && (
                  <p
                    id={reasonId}
                    className="ml-6 text-xs text-text-secondary [overflow-wrap:anywhere]"
                    data-testid={`ms-talks-pair-reason-${pair.id}`}
                  >
                    {showReason ? `${localize('com_mindstone_agents_talk_config')}. ` : ''}
                    {pair.reason ? `${visibleText(pair.reason)} ` : ''}
                    {lock ?? ''}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {confirm && (
        <div
          role="group"
          aria-labelledby={`${id}-confirm-text`}
          className="flex flex-col gap-2 rounded border border-border-medium p-3"
          data-testid="ms-talks-confirm"
        >
          <p id={`${id}-confirm-text`} className="text-sm">
            {confirm.kind === 'pair'
              ? localize('com_mindstone_agents_talks_confirm_pair', {
                  0: visibleText(confirm.pair.name),
                })
              : localize('com_mindstone_agents_talks_confirm_switch')}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={secondary}
              onClick={() => choose('on')}
              disabled={disabled}
              aria-describedby={withWait(undefined)}
              data-testid="ms-talks-confirm-on"
            >
              {localize(
                confirm.kind === 'pair'
                  ? 'com_mindstone_agents_talks_make_two_way'
                  : 'com_mindstone_agents_talks_turn_on_both',
              )}
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => choose('off')}
              disabled={disabled}
              aria-describedby={withWait(undefined)}
              data-testid="ms-talks-confirm-off"
            >
              {localize('com_mindstone_agents_talks_turn_off_both')}
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => setConfirm(null)}
              disabled={disabled}
              aria-describedby={withWait(undefined)}
              data-testid="ms-talks-confirm-cancel"
            >
              {localize('com_mindstone_cancel')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
