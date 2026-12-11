/**
 * Shell tools for the agent on the MindStone settings page: Off, In the sandbox (recommended) or On the
 * server (unsandboxed). It reads and sets the gateway's GET/PUT /admin/tools/shell (through the admin
 * proxy), which writes sandbox.enabled and routing.pi.gatewayBuiltinTools together and audits each change.
 * Every change needs advanced settings (the gateway refuses any PUT without them). While they are off the
 * radios are disabled, with the reason beside them and a way to turn them on in place (#178); a grant that
 * ends while the page is open is still asked for inline when the save is refused. "On the server" asks for
 * a second click under a plain warning. "In the sandbox" is offered only when the gateway has a sandbox
 * (the Docker stack). Admin only, like the whole settings page; shell tools are for the Admin's chats.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import AdvancedRetry, { refusalReason, unlocksWithAdvanced } from './AdvancedRetry';
import { CONFIRMATION } from './confirmation';
import { radio, radioLocked } from './radio';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const primary = 'rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const UNLOCK_PATHS = ['tools.shell'];
/** Joins the classes that apply (kept local: `~/utils` loads far more than this card needs). */
const classes = (...names: (string | false)[]) => names.filter(Boolean).join(' ');

export type ShellMode = 'off' | 'sandbox' | 'server';
export type ShellToolsState = {
  mode: ShellMode | 'custom';
  tools: string[];
  terminalTools: string[];
  carryOver: boolean;
  sandbox: { available: boolean; reason?: string };
};

const MODES: ShellMode[] = ['off', 'sandbox', 'server'];
const LABEL: Record<ShellMode, TranslationKeys> = {
  off: 'com_mindstone_shell_off',
  sandbox: 'com_mindstone_shell_sandbox',
  server: 'com_mindstone_shell_server',
};
const HINT: Record<ShellMode, TranslationKeys> = {
  off: 'com_mindstone_shell_off_hint',
  sandbox: 'com_mindstone_shell_sandbox_hint',
  server: 'com_mindstone_shell_server_hint',
};
const SAVED: Record<ShellMode, TranslationKeys> = {
  off: 'com_mindstone_shell_saved_off',
  sandbox: 'com_mindstone_shell_saved_sandbox',
  server: 'com_mindstone_shell_saved_server',
};

/** The gateway's answer, kept only when it has the shape this card reads. */
export function shellToolsStateOf(data: unknown): ShellToolsState | null {
  if (data === null || typeof data !== 'object') return null;
  const value = data as Partial<ShellToolsState>;
  const modes = ['off', 'sandbox', 'server', 'custom'];
  if (typeof value.mode !== 'string' || !modes.includes(value.mode)) return null;
  const sandbox =
    value.sandbox && typeof value.sandbox === 'object' ? value.sandbox : { available: false };
  return {
    mode: value.mode,
    tools: Array.isArray(value.tools) ? value.tools.filter((t) => typeof t === 'string') : [],
    terminalTools: Array.isArray(value.terminalTools)
      ? value.terminalTools.filter((t) => typeof t === 'string')
      : [],
    carryOver: value.carryOver === true,
    sandbox: {
      available: sandbox.available === true,
      ...(typeof sandbox.reason === 'string' ? { reason: sandbox.reason } : {}),
    },
  };
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

export default function ShellTools({
  advanced,
  onUnlocked,
}: {
  /** Whether advanced settings are on, as the page read them; undefined while unknown (nothing is locked). */
  advanced?: boolean;
  /** Reads the page's permissions again, once advanced settings were turned on here. */
  onUnlocked?: () => void | Promise<void>;
} = {}) {
  const localize = useLocalize();
  const [state, setState] = useState<ShellToolsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmServer, setConfirmServer] = useState(false);
  /** The choice just clicked, shown checked while its save runs; cleared on success, reverted on refusal or cancel. */
  const [pending, setPending] = useState<ShellMode | null>(null);
  const [askAdvanced, setAskAdvanced] = useState<ShellMode | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** The in-place unlock, opened from the locked note. */
  const [unlocking, setUnlocking] = useState(false);
  /** Every change is refused without advanced settings, so the choices are shown locked (#178). */
  const locked = advanced === false;
  const current = state?.mode;
  const unlockButton = useRef<HTMLButtonElement>(null);
  const modes = useRef<HTMLFieldSetElement>(null);
  /** Where keyboard focus goes once the in-place unlock closes: back to its button, or to the choices. */
  const focusNext = useRef<'button' | 'choices' | null>(null);
  /** Bumped when a grant ends, so focus moves even if the lock lifting elsewhere already closed the prompt. */
  const [grantEnded, setGrantEnded] = useState(0);

  // Once the lock engages (advanced settings turned off, or ended), nothing started before it may go on:
  // the On the server warning and the retry prompt close, and the marker shows the saved mode.
  // Once the lock lifts (here or on the Advanced card), the in-place prompt has nothing left to do, so it
  // closes and can't come back, or take focus, if advanced settings are turned off again later.
  useEffect(() => {
    if (!locked) {
      setUnlocking(false);
      return;
    }
    setConfirmServer(false);
    setPending(null);
    setAskAdvanced(null);
  }, [locked]);

  // Focus is moved after the render that shows its target, never left on the page body.
  useEffect(() => {
    if (unlocking) return;
    if (focusNext.current === 'button' && locked) {
      focusNext.current = null;
      unlockButton.current?.focus();
    } else if (focusNext.current === 'choices' && !locked) {
      focusNext.current = null;
      const choices = modes.current;
      (
        choices?.querySelector<HTMLInputElement>('input:checked:not(:disabled)') ??
        choices?.querySelector<HTMLInputElement>('input:not(:disabled)')
      )?.focus();
    } else if (focusNext.current === 'choices' && locked) {
      // The page read its permissions again and they're still off: back to the button.
      focusNext.current = null;
      unlockButton.current?.focus();
    }
  }, [unlocking, locked, grantEnded]);

  const load = useCallback(async () => {
    try {
      const data = await request.get(`${BASE}/tools/shell`);
      const next = shellToolsStateOf(data);
      setState(next);
      setLoadError(next ? null : localize('com_mindstone_shell_unreadable'));
    } catch (error) {
      const reason = refusalReason(error);
      setLoadError(
        `${localize('com_mindstone_shell_unreadable')}${reason ? ` ${visibleText(reason)}` : ''}`,
      );
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (mode: ShellMode) => {
    setSaving(true);
    setResult(null);
    setAskAdvanced(null);
    try {
      const data = await request.put(`${BASE}/tools/shell`, { mode });
      const next = shellToolsStateOf(data);
      if (next) setState(next);
      setPending(null);
      setConfirmServer(false);
      setResult({ ok: true, text: localize(SAVED[mode]) });
    } catch (error) {
      // Refused: the radios go back to the saved setting.
      setPending(null);
      setConfirmServer(false);
      const reason = refusalReason(error);
      if (unlocksWithAdvanced(error, UNLOCK_PATHS)) setAskAdvanced(mode);
      const text =
        statusOf(error) === 403
          ? localize('com_mindstone_not_changed')
          : `${localize('com_mindstone_not_saved')}${reason ? ` ${visibleText(reason)}` : ''}`;
      setResult({ ok: false, text });
    } finally {
      setSaving(false);
    }
  };

  const choose = (mode: ShellMode) => {
    // Locked: the gateway would refuse it, so nothing is sent (the disabled group already stops a click).
    if (locked) return;
    if (mode === current && !confirmServer && pending === null) return;
    setResult(null);
    setAskAdvanced(null);
    if (mode === 'server') {
      // Unsandboxed on the server: a second click, under the warning.
      setPending(null);
      setConfirmServer(true);
      return;
    }
    setConfirmServer(false);
    // Shown checked at once, while the save runs.
    setPending(mode);
    void save(mode);
  };

  const busy = saving || state === null;
  const lockedId = 'ms-shell-tools-locked';

  return (
    <section className={card} aria-labelledby="ms-shell-tools-title" data-testid="ms-shell-tools">
      <h2 id="ms-shell-tools-title" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_shell_title')}
      </h2>
      {/* Locked, the note below says advanced settings are needed: the hint doesn't say it twice. */}
      <p className="mb-2 text-pretty text-sm text-text-secondary">
        {localize(locked ? 'com_mindstone_shell_hint_locked' : 'com_mindstone_shell_hint')}
      </p>
      {loadError && (
        <p role="alert" className="mb-2 text-sm text-status-error">
          {loadError}
        </p>
      )}
      {state?.carryOver && (
        <p className="mb-2 text-sm text-status-warning" data-testid="ms-shell-tools-carry-over">
          {localize('com_mindstone_shell_carry_over', { 0: state.terminalTools.join(', ') })}
        </p>
      )}
      {current === 'custom' && (
        <p className="mb-2 text-sm text-text-secondary" data-testid="ms-shell-tools-custom">
          {localize('com_mindstone_shell_custom', { 0: state?.tools.join(', ') || '-' })}
        </p>
      )}
      {locked && (
        // Outside the fieldset, so the way to turn them on stays reachable by keyboard.
        <div
          className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded border border-border-light bg-surface-secondary px-3 py-2 text-sm"
          data-testid="ms-shell-tools-locked"
        >
          <LockKeyhole className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden="true" />
          {/* At least 12rem before the button wraps below, so the reason never squeezes to a word a line. */}
          <p id={lockedId} className="min-w-[12rem] flex-1 text-pretty text-text-secondary">
            {localize('com_mindstone_shell_locked')}
          </p>
          {/* Stays mounted while the prompt is open (hidden, aria-expanded), so focus can come back to it. */}
          <button
            ref={unlockButton}
            type="button"
            className={`${secondary} min-h-11 sm:min-h-0`}
            hidden={unlocking}
            aria-expanded={unlocking}
            aria-controls="ms-shell-tools-unlock-form"
            onClick={() => setUnlocking(true)}
            data-testid="ms-shell-tools-unlock"
          >
            {localize('com_mindstone_shell_unlock')}
          </button>
        </div>
      )}
      {locked && unlocking && (
        <div className="mb-3" id="ms-shell-tools-unlock-form">
          <AdvancedRetry
            testId="ms-shell-tools-unlock-form"
            text={localize('com_mindstone_shell_unlock_hint', { 0: CONFIRMATION })}
            buttonLabel={localize('com_mindstone_turn_on')}
            focusOnOpen
            onGranted={async () => {
              // The page reads its permissions again first, so the locked note never shows again in between;
              // then focus goes to the choices, now unlocked.
              focusNext.current = 'choices';
              await onUnlocked?.();
              setUnlocking(false);
              setGrantEnded((n) => n + 1);
            }}
            onCancel={() => {
              focusNext.current = 'button';
              setUnlocking(false);
            }}
          />
        </div>
      )}
      <fieldset
        ref={modes}
        className={classes(
          'flex flex-col gap-2',
          // Locked: the group is a panel with the same edge and background as the note above it, and its radios,
          // names and explanations are at half strength, the standard disabled look (#178).
          locked &&
            'cursor-not-allowed rounded border border-border-light bg-surface-secondary px-3 py-2',
        )}
        disabled={busy || locked}
        aria-disabled={locked || undefined}
        aria-describedby={locked ? lockedId : undefined}
        data-testid="ms-shell-modes"
      >
        <legend className="sr-only">{localize('com_mindstone_shell_title')}</legend>
        {MODES.map((mode) => {
          const unavailable = mode === 'sandbox' && state !== null && !state.sandbox.available;
          const checked = confirmServer ? mode === 'server' : (pending ?? current) === mode;
          /** Locked, the saved mode (what the gateway has), never a choice in flight. */
          const isCurrent = current === mode;
          return (
            // Locked, the radio, the name and the explanation are at half strength (WCAG exempts an inactive
            // control from contrast); the "Current setting" chip stays at full strength, so the saved mode reads.
            <label
              key={mode}
              className={classes('flex items-start gap-2 text-sm', locked && 'cursor-not-allowed')}
              data-testid={`ms-shell-option-${mode}`}
            >
              {/* As tall as the label's first line, so the radio sits on its centre (#178). */}
              <span
                className="flex h-5 shrink-0 items-center"
                data-testid={`ms-shell-radio-${mode}`}
              >
                <input
                  type="radio"
                  className={locked ? radioLocked : radio}
                  name="ms-shell-mode"
                  value={mode}
                  checked={checked}
                  disabled={unavailable}
                  aria-describedby={locked ? lockedId : undefined}
                  onChange={() => choose(mode)}
                  data-testid={`ms-shell-mode-${mode}`}
                />
              </span>
              <span>
                {/* While locked, the chosen mode also says so in words. The marker moves to its own line whole
                    when the label leaves no room, aligned with it. */}
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={classes('font-medium', locked && 'opacity-50')}>
                    {localize(LABEL[mode])}
                  </span>
                  {locked && isCurrent && (
                    <span
                      className="inline-block whitespace-nowrap rounded-full border border-border-medium px-2 py-px text-xs text-text-primary"
                      data-testid="ms-shell-current"
                    >
                      {localize('com_mindstone_shell_current')}
                    </span>
                  )}
                </span>
                <span
                  className={classes(
                    'block text-pretty text-text-secondary',
                    locked && 'opacity-50',
                  )}
                >
                  {localize(HINT[mode])}
                  {unavailable && state?.sandbox.reason
                    ? ` ${localize('com_mindstone_shell_sandbox_unavailable', { 0: visibleText(state.sandbox.reason) })}`
                    : ''}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {confirmServer && current !== 'server' && (
        <div
          className="mt-3 flex flex-col gap-2 rounded border border-status-warning-border p-3"
          data-testid="ms-shell-server-warning"
        >
          <p className="text-sm">{localize('com_mindstone_shell_server_warning')}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={saving || locked}
              onClick={() => void save('server')}
              data-testid="ms-shell-server-confirm"
            >
              {localize('com_mindstone_shell_server_confirm')}
            </button>
            <button
              type="button"
              className={secondary}
              disabled={saving}
              onClick={() => {
                setConfirmServer(false);
                setPending(null);
              }}
            >
              {localize('com_ui_cancel')}
            </button>
          </div>
        </div>
      )}
      {askAdvanced && (
        <div className="mt-3">
          <AdvancedRetry
            testId="ms-shell-tools-advanced"
            text={localize('com_mindstone_shell_needs_advanced', { 0: CONFIRMATION })}
            buttonLabel={localize('com_mindstone_turn_on_and_save')}
            disabled={saving}
            onGranted={() => save(askAdvanced)}
            onCancel={() => {
              setAskAdvanced(null);
              setPending(null);
            }}
          />
        </div>
      )}
      {/* Two live regions that stay mounted: a region that changes its role isn't announced reliably. */}
      <div className="mt-2 text-sm" data-testid="ms-shell-tools-result">
        <p role="status" className="text-status-success">
          {result?.ok ? result.text : ''}
        </p>
        <p role="alert" className="text-status-error">
          {result && !result.ok ? result.text : ''}
        </p>
      </div>
    </section>
  );
}
