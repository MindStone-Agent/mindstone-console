/**
 * Users' agents on the MindStone settings page (console #387, MindStone-Agent #555): whether each person can create
 * their own agents, and how many each may have. It reads and sets the gateway's GET/PUT /admin/users-agents through
 * the admin proxy, which signs each request as the Console and sends a change only once advanced settings read as on.
 *
 * - The state and the limit show for every Admin. The switch and the limit form show only with advanced settings on;
 *   while they're off the card says so and offers to turn them on in place.
 * - Turning on or off first lists what changes, and nothing is sent until the Admin confirms. The gateway then
 *   answers with the migration it ran and `restartRequired`, with its own `bootId`; the card restarts the gateway
 *   and waits for a status from a new process (bootWait.ts). After turning on, the doctor is read from that new
 *   process (an answer from the old one is not shown) and its Users' agents lines are shown as sent.
 * - A refusal (no usable Console key, a request the gateway can't verify, a check that would fail) is shown in the
 *   gateway's own words, and nothing changes. A refused restart (no supervisor) says the change applies once the
 *   gateway restarts on its host, with a way to check again.
 * - The limit is a whole number from 1 to 1000, checked here before anything is sent. A lower limit removes no
 *   agents; while Users' agents are on, the card shows how many people are over it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import AdvancedRetry, { refusalReason } from './AdvancedRetry';
import { newBootId, waitForNewBoot } from './bootWait';
import { CONFIRMATION } from './confirmation';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const primary = 'rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
/** The gateway's limit on each person's agents (MindStone-Agent multiUser.maxAgentsPerUser). */
const CAP_MAX = 1000;
/** How many times the doctor is read after a restart, waiting for an answer from the new process. */
const DOCTOR_TRIES = 3;

export type UsersAgentsState = {
  enabled: boolean;
  maxAgentsPerUser: number;
  etag?: string;
  bootId?: string;
};
type Change = { enabled: boolean } | { maxAgentsPerUser: number };
type ChangeAnswer = {
  enabled?: unknown;
  restartRequired?: unknown;
  bootId?: unknown;
  migration?: unknown;
  overCapOwners?: unknown;
};
type DoctorCheck = { id: string; severity: string; title: string };
export type DoctorLines = {
  summary: { pass: number; warn: number; fail: number };
  checks: DoctorCheck[];
};

/**
 * What changes when Users' agents are turned on, then off: MindStone-Agent core's own sentences
 * (USERS_AGENTS_TEXT), copied here.
 */
const TURN_ON: TranslationKeys[] = [
  'com_mindstone_ua_on_signing',
  'com_mindstone_ua_on_own',
  'com_mindstone_ua_on_nothing_moved',
  'com_mindstone_ua_on_restart',
];
const TURN_OFF: TranslationKeys[] = [
  'com_mindstone_ua_off_stop',
  'com_mindstone_ua_off_data',
  'com_mindstone_ua_off_keep',
  'com_mindstone_ua_off_signed',
];
const SEVERITY: Partial<Record<string, TranslationKeys>> = {
  pass: 'com_mindstone_ua_doctor_pass',
  warn: 'com_mindstone_ua_doctor_warn',
  fail: 'com_mindstone_ua_doctor_fail',
  info: 'com_mindstone_ua_doctor_info',
};

/** The gateway's answer, kept only when it has the shape this card reads. */
export function usersAgentsStateOf(data: unknown): UsersAgentsState | null {
  if (data === null || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  if (typeof value.enabled !== 'boolean' || !Number.isInteger(value.maxAgentsPerUser)) return null;
  return {
    enabled: value.enabled,
    maxAgentsPerUser: value.maxAgentsPerUser as number,
    ...(typeof value.etag === 'string' ? { etag: value.etag } : {}),
    ...(typeof value.bootId === 'string' ? { bootId: value.bootId } : {}),
  };
}

/** The limit the form holds, when it is a whole number from 1 to 1000 written in digits; otherwise null. */
export function capOf(text: string): number | null {
  const value = text.trim();
  if (!/^[0-9]{1,4}$/.test(value)) return null;
  const cap = Number(value);
  return cap >= 1 && cap <= CAP_MAX ? cap : null;
}

/** The doctor's summary and its lines about Users' agents (the Console key and each multiUser check). */
export function doctorLinesOf(report: unknown): DoctorLines | null {
  if (report === null || typeof report !== 'object') return null;
  const { checks, summary } = report as { checks?: unknown; summary?: unknown };
  if (!Array.isArray(checks) || summary === null || typeof summary !== 'object') return null;
  const count = (name: string) => {
    const value = (summary as Record<string, unknown>)[name];
    return typeof value === 'number' ? value : 0;
  };
  return {
    summary: { pass: count('pass'), warn: count('warn'), fail: count('fail') },
    checks: checks.filter(
      (check): check is DoctorCheck =>
        check !== null &&
        typeof check === 'object' &&
        typeof check.id === 'string' &&
        typeof check.severity === 'string' &&
        typeof check.title === 'string' &&
        (check.id === 'identity.consoleKey' || check.id.startsWith('multiUser.')),
    ),
  };
}

export default function UsersAgentsCard({
  advanced,
  onUnlocked,
  timing,
}: {
  /** Whether advanced settings are on, as the page read them; undefined while unknown (no controls). */
  advanced?: boolean;
  /** Reads the page's permissions again, once advanced settings were turned on here. */
  onUnlocked?: () => void | Promise<void>;
  /** For the tests only: the wait's poll interval and deadline (2 s and 60 s otherwise). */
  timing?: { pollMs?: number; deadlineMs?: number };
}) {
  const localize = useLocalize();
  const [state, setState] = useState<UsersAgentsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'on' | 'off' | null>(null);
  const [busy, setBusy] = useState(false);
  /** What happened, in order: the migration, the restart, the new process. */
  const [lines, setLines] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [doctor, setDoctor] = useState<DoctorLines | null>(null);
  const [doctorNote, setDoctorNote] = useState<string | null>(null);
  /** A refused restart: the bootId of the process still running, for Check again. */
  const [pendingBoot, setPendingBoot] = useState<string | null>(null);
  /** A restart was asked for, but the change's answer named no process, so it can't be confirmed here. */
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [capDraft, setCapDraft] = useState('');
  const [capResult, setCapResult] = useState<{ ok: boolean; text: string; detail?: string } | null>(
    null,
  );
  const [unlocking, setUnlocking] = useState(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  /** Every change needs advanced settings, so the controls show only while they're on. */
  const canChange = advanced === true;
  const pollMs = timing?.pollMs ?? 2000;
  const deadlineMs = timing?.deadlineMs ?? 60_000;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const add = (line: string) => setLines((previous) => [...previous, line]);

  const load = useCallback(async () => {
    try {
      const next = usersAgentsStateOf(await request.get(`${BASE}/users-agents`));
      setState(next);
      setLoadError(next ? null : localize('com_mindstone_ua_unreadable'));
      if (next) setCapDraft((draft) => (draft === '' ? String(next.maxAgentsPerUser) : draft));
    } catch (error) {
      const reason = refusalReason(error);
      setLoadError(
        `${localize('com_mindstone_ua_unreadable')}${reason ? ` ${visibleText(reason)}` : ''}`,
      );
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async (change: Change) => {
    const query = state?.etag ? `?ifMatch=${encodeURIComponent(state.etag)}` : '';
    return (await request.put(`${BASE}/users-agents${query}`, change)) as ChangeAnswer;
  };

  const migrationLine = (migration: unknown) => {
    if (migration === null || typeof migration !== 'object') return null;
    const { version, steps } = migration as { version?: unknown; steps?: unknown };
    if (typeof version !== 'number' || !Array.isArray(steps)) return null;
    return localize('com_mindstone_ua_migration', {
      0: String(version),
      1: steps.filter((step) => typeof step === 'string').join(', '),
    });
  };

  /** Restarts the gateway when the change needs it and waits for the new process: its bootId, or null. */
  const restartAndWait = async (answer: ChangeAnswer, target: 'on' | 'off') => {
    if (answer.restartRequired !== true) {
      add(
        localize(
          target === 'on' ? 'com_mindstone_ua_no_change_on' : 'com_mindstone_ua_no_change_off',
        ),
      );
      return null;
    }
    const oldBootId =
      typeof answer.bootId === 'string' && answer.bootId !== '' ? answer.bootId : undefined;
    try {
      await request.post(`${BASE}/restart`, {});
    } catch (error) {
      const reason = refusalReason(error);
      setFailure(
        `${reason ? `${visibleText(reason)} ` : ''}${localize('com_mindstone_ua_restart_refused')}`,
      );
      // Check again compares bootIds, so it is offered only when the answer named this process.
      if (oldBootId !== undefined) setPendingBoot(oldBootId);
      return null;
    }
    if (oldBootId === undefined) {
      // The answer doesn't name its process, so a status from a new one can't be told from the old one's: no
      // wait and no doctor read; the page says it can't confirm the restart (in the status lines, so it is
      // announced) and offers a reload.
      add(localize('com_mindstone_ua_unconfirmed'));
      setUnconfirmed(true);
      return null;
    }
    add(localize('com_mindstone_ua_restarting'));
    const waited = await waitForNewBoot({
      oldBootId,
      read: () => request.get(`${BASE}/status`),
      sleep,
      pollMs,
      deadlineMs,
      cancelled: () => gone.current,
    });
    if (waited.outcome === 'cancelled') return null;
    if (waited.outcome === 'timeout') {
      setFailure(localize('com_mindstone_rst_not_back'));
      return null;
    }
    add(localize(target === 'on' ? 'com_mindstone_ua_back_on' : 'com_mindstone_ua_back_off'));
    return waited.bootId;
  };

  /** The doctor's answer from the process `bootId`; an answer from any other process is not shown. */
  const readDoctor = async (bootId: string) => {
    for (let tries = 0; tries < DOCTOR_TRIES && !gone.current; tries += 1) {
      if (tries > 0) await sleep(pollMs);
      let answer: { bootId?: unknown; report?: unknown };
      try {
        answer = (await request.get(`${BASE}/doctor`)) as { bootId?: unknown; report?: unknown };
      } catch (error) {
        const reason = refusalReason(error);
        setDoctorNote(
          `${localize('com_mindstone_ua_doctor_unread')}${reason ? ` ${visibleText(reason)}` : ''}`,
        );
        return;
      }
      if (answer?.bootId === bootId) {
        const read = doctorLinesOf(answer.report);
        if (read) setDoctor(read);
        else setDoctorNote(localize('com_mindstone_ua_doctor_unread'));
        return;
      }
    }
    setDoctorNote(localize('com_mindstone_ua_doctor_old'));
  };

  const change = async (target: 'on' | 'off') => {
    setConfirming(null);
    setBusy(true);
    setLines([]);
    setFailure(null);
    setDoctor(null);
    setDoctorNote(null);
    setPendingBoot(null);
    setUnconfirmed(false);
    setCapResult(null);
    try {
      let answer: ChangeAnswer;
      try {
        answer = await send({ enabled: target === 'on' });
      } catch (error) {
        // Refused: nothing changed. The refusal's own sentence, as it was sent.
        const reason = refusalReason(error);
        setFailure(reason ? visibleText(reason) : localize('com_mindstone_not_changed'));
        return;
      }
      if (target === 'on') {
        const migration = migrationLine(answer.migration);
        if (migration) add(migration);
        const boot = await restartAndWait(answer, 'on');
        if (boot) await readDoctor(boot);
      } else {
        await restartAndWait(answer, 'off');
      }
    } finally {
      setBusy(false);
      if (!gone.current) await load();
    }
  };

  const checkAgain = async () => {
    setBusy(true);
    try {
      const status = await request.get(`${BASE}/status`);
      if (newBootId(status, pendingBoot ?? undefined) !== undefined) {
        setPendingBoot(null);
        setFailure(null);
        add(localize('com_mindstone_ua_back'));
        await load();
      } else {
        add(localize('com_mindstone_ua_not_restarted'));
      }
    } catch {
      add(localize('com_mindstone_ua_not_restarted'));
    } finally {
      setBusy(false);
    }
  };

  const cap = capOf(capDraft);
  const saveCap = async () => {
    if (cap === null) return;
    setBusy(true);
    setCapResult(null);
    setLines([]);
    setFailure(null);
    try {
      const answer = await send({ maxAgentsPerUser: cap });
      const count = typeof answer.overCapOwners === 'number' ? answer.overCapOwners : 0;
      setCapResult({
        ok: true,
        text: localize('com_mindstone_ua_cap_saved'),
        // Counted only while Users' agents are on: off, the count is not "0 people".
        detail:
          answer.enabled === true
            ? localize('com_mindstone_ua_over_cap', { 0: String(count) })
            : localize('com_mindstone_ua_over_cap_off'),
      });
    } catch (error) {
      const reason = refusalReason(error);
      setCapResult({
        ok: false,
        text: reason ? visibleText(reason) : localize('com_mindstone_not_saved'),
      });
    } finally {
      setBusy(false);
      await load();
    }
  };

  const target = state?.enabled ? 'off' : 'on';
  const capRuleId = 'ms-users-agents-cap-rule';

  return (
    <section className={card} aria-labelledby="ms-users-agents-title" data-testid="ms-users-agents">
      <h2 id="ms-users-agents-title" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_ua_title')}
      </h2>
      <p className="mb-2 text-pretty text-sm text-text-secondary">
        {localize('com_mindstone_ua_hint')}
      </p>
      {loadError && (
        <p role="alert" className="mb-2 text-sm text-status-error">
          {loadError}
        </p>
      )}
      {state && (
        <p className="mb-2 text-sm" data-testid="ms-users-agents-state">
          <strong>
            {localize(state.enabled ? 'com_mindstone_ua_state_on' : 'com_mindstone_ua_state_off')}
          </strong>{' '}
          {localize('com_mindstone_ua_cap_line', { 0: String(state.maxAgentsPerUser) })}
        </p>
      )}
      {advanced === false && (
        <div
          className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded border border-border-light bg-surface-secondary px-3 py-2 text-sm"
          data-testid="ms-users-agents-locked"
        >
          <p className="min-w-[12rem] flex-1 text-pretty text-text-secondary">
            {localize('com_mindstone_ua_locked')}
          </p>
          {!unlocking && (
            <button
              type="button"
              className={`${secondary} min-h-11 sm:min-h-0`}
              onClick={() => setUnlocking(true)}
              data-testid="ms-users-agents-unlock"
            >
              {localize('com_mindstone_ua_unlock')}
            </button>
          )}
          {unlocking && (
            <div className="w-full">
              <AdvancedRetry
                testId="ms-users-agents-unlock-form"
                text={localize('com_mindstone_ua_unlock_hint', { 0: CONFIRMATION })}
                buttonLabel={localize('com_mindstone_turn_on')}
                focusOnOpen
                onGranted={async () => {
                  await onUnlocked?.();
                  setUnlocking(false);
                }}
                onCancel={() => setUnlocking(false)}
              />
            </div>
          )}
        </div>
      )}
      {state && canChange && (
        <div className="flex flex-col gap-3">
          {confirming === null && (
            <div>
              <button
                type="button"
                className={primary}
                disabled={busy}
                onClick={() => setConfirming(target)}
                data-testid="ms-users-agents-switch"
              >
                {localize(
                  target === 'on' ? 'com_mindstone_ua_turn_on' : 'com_mindstone_ua_turn_off',
                )}
              </button>
            </div>
          )}
          {confirming !== null && (
            <div
              className="flex flex-col gap-2 rounded border border-status-warning-border p-3"
              data-testid="ms-users-agents-confirm"
            >
              <p className="text-sm font-medium">
                {localize(
                  confirming === 'on' ? 'com_mindstone_ua_on_title' : 'com_mindstone_ua_off_title',
                )}
              </p>
              <ul className="list-disc pl-5 text-sm">
                {(confirming === 'on' ? TURN_ON : TURN_OFF).map((key) => (
                  <li key={key}>{localize(key)}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primary}
                  disabled={busy}
                  onClick={() => void change(confirming)}
                  data-testid="ms-users-agents-confirm-button"
                >
                  {localize(
                    confirming === 'on'
                      ? 'com_mindstone_ua_confirm_on'
                      : 'com_mindstone_ua_confirm_off',
                  )}
                </button>
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  onClick={() => setConfirming(null)}
                >
                  {localize('com_mindstone_cancel')}
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2" htmlFor="ms-users-agents-cap">
              {localize('com_mindstone_ua_cap_label')}
            </label>
            <input
              id="ms-users-agents-cap"
              className="w-24 rounded border border-border-medium bg-surface-secondary p-1"
              inputMode="numeric"
              value={capDraft}
              onChange={(event) => setCapDraft(event.target.value)}
              aria-describedby={capRuleId}
              aria-invalid={cap === null || undefined}
              data-testid="ms-users-agents-cap"
            />
            <button
              type="button"
              className={secondary}
              disabled={busy || cap === null}
              onClick={() => void saveCap()}
              data-testid="ms-users-agents-cap-save"
            >
              {localize('com_mindstone_ua_cap_save')}
            </button>
            <p id={capRuleId} className="w-full text-text-secondary">
              {localize('com_mindstone_ua_cap_rule')}
            </p>
          </div>
        </div>
      )}
      {/* Live regions that stay mounted: a region that changes its role isn't announced reliably. */}
      <div className="mt-2 text-sm" data-testid="ms-users-agents-result">
        <div role="status">
          {lines.map((line, index) => (
            <p key={index} data-testid="ms-users-agents-line">
              {line}
            </p>
          ))}
          {capResult?.ok && (
            <p className="text-status-success" data-testid="ms-users-agents-cap-result">
              {capResult.text} {capResult.detail}
            </p>
          )}
        </div>
        <div role="alert" className="text-status-error" data-testid="ms-users-agents-failure">
          {failure}
          {capResult && !capResult.ok ? capResult.text : ''}
        </div>
      </div>
      {pendingBoot !== null && (
        <button
          type="button"
          className={`${secondary} mt-2`}
          disabled={busy}
          onClick={() => void checkAgain()}
          data-testid="ms-users-agents-check-again"
        >
          {localize('com_mindstone_ua_check_again')}
        </button>
      )}
      {unconfirmed && (
        <div
          className="mt-2 flex flex-wrap items-center gap-2 text-sm"
          data-testid="ms-users-agents-unconfirmed"
        >
          <button
            type="button"
            className={secondary}
            onClick={() => window.location.reload()}
            data-testid="ms-users-agents-reload"
          >
            {localize('com_mindstone_ua_reload')}
          </button>
        </div>
      )}
      {doctor && (
        <div className="mt-2 text-sm" data-testid="ms-users-agents-doctor">
          <p>
            {localize('com_mindstone_ua_doctor_title', {
              0: String(doctor.summary.pass),
              1: String(doctor.summary.warn),
              2: String(doctor.summary.fail),
            })}
          </p>
          <ul className="list-disc pl-5">
            {doctor.checks.map((check) => (
              <li key={check.id} data-testid={`ms-users-agents-doctor-${check.id}`}>
                {localize(SEVERITY[check.severity] ?? 'com_mindstone_ua_doctor_info')}:{' '}
                {visibleText(check.title)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {doctorNote && (
        <p className="mt-2 text-sm text-text-secondary" data-testid="ms-users-agents-doctor-note">
          {doctorNote}
        </p>
      )}
      <details className="mt-3 text-sm" data-testid="ms-users-agents-help">
        <summary className="cursor-pointer text-text-secondary">
          {localize('com_mindstone_ua_help')}
        </summary>
        <ul className="mt-2 list-disc pl-5 text-text-secondary">
          <li>{localize('com_mindstone_ua_help_advanced')}</li>
          <li>{localize('com_mindstone_ua_help_key')}</li>
          <li>{localize('com_mindstone_ua_help_restart')}</li>
          <li>{localize('com_mindstone_ua_help_cap')}</li>
        </ul>
      </details>
    </section>
  );
}
