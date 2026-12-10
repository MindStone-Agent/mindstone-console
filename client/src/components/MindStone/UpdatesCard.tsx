/**
 * Updates (MindStone-Agent #322): this install's versions, the newest MindStone-Agent
 * release the gateway's last check saw, its notes, and Check now. Admin pages only.
 *
 * The release notes come from GitHub through the gateway and are untrusted: they are
 * formatted as Markdown with no HTML, no images and https links only (ReleaseNotes, #173).
 *
 * Updating from here (#322 part C): with the host updater running (install-stack.sh
 * --with-updater), Update asks it for the newer release. The gateway only records
 * the request; the updater installs it on the host by commit, with a backup, a
 * health check and rollback, and writes its status, which this card shows and
 * re-reads every few seconds while a request waits or an update runs. Without the
 * updater, the card shows the installer command instead.
 */
import { useCallback, useEffect, useState } from 'react';
import { Constants, request } from 'librechat-data-provider';
import ReleaseNotes from './ReleaseNotes';
import { useLocalize } from '~/hooks';

const UPDATES_URL = '/api/mindstone/admin/updates';

export type UpdatesView = {
  current?: { version?: string | null };
  check?: { check?: boolean; intervalHours?: number; repo?: string };
  checkedAt?: string | null;
  latest?: {
    version: string;
    tag: string;
    url?: string;
    publishedAt?: string | null;
    prerelease?: boolean;
    notes?: string;
    consoleVersion?: string | null;
  } | null;
  updateAvailable?: boolean;
  error?: string | null;
  /**
   * The installer that made this install (MindStone-Agent #357): `sh` (install-stack.sh, macOS and Linux) or `ps1`
   * (install-stack.ps1, Windows). Absent when the gateway can't tell (a stack started another way, or one installed
   * before the installers recorded it).
   */
  installer?: 'sh' | 'ps1';
  /**
   * Which half of the install was built from a local checkout (MindStone-Agent #375): `both` (as in one repository
   * with the Console in console/), `msa` (the Console cloned at its ref) or `console` (MindStone-Agent from GitHub).
   * A half from a checkout ignores its ref and a half from GitHub doesn't, so each case gets its own command, and no
   * Update button: the host updater doesn't update such an install.
   */
  localSource?: 'both' | 'msa' | 'console';
  /** The host updater (#322 part C), as the gateway reads its read-only status. */
  updater?: {
    installed?: boolean;
    lastSeen?: string | null;
    /**
     * Whether the installer turned the host updater on or off (MindStone-Agent #453): it is on by default,
     * `--without-updater` turns it off, and `unavailable` is a machine that can't run it (no python3, launchd
     * or systemd user session). Null or absent on a stack the installer didn't make, or a gateway from before
     * #453.
     */
    mode?: 'on' | 'off' | 'unavailable' | null;
    /** False only when the updater's heartbeat says this Linux user doesn't linger: it stops at logout. */
    linger?: false;
    status?: {
      state?: string;
      version?: string;
      /** The version the run updated from (MindStone-Agent #453). */
      fromVersion?: string;
      requestedBy?: string;
      startedAt?: string;
      finishedAt?: string;
      backup?: string;
      error?: string;
    } | null;
    pending?: { version: string; requestedBy: string; at: string } | null;
  };
};

/** Updater states in which an update is under way. */
const BUSY_STATES = new Set(['running', 'rolling_back']);
/** How often the card re-reads the status while a request waits or an update runs. */
export const POLL_MS = 5_000;
/**
 * How long the card waits, once a request is no longer waiting, for a run of it to show up. The updater
 * says "running" as soon as it takes a request (MindStone-Agent, the updater's early status), so a run
 * appears within moments; none by then means the request was withdrawn (another tab or admin), and the
 * card stops following. While the run is under way the card follows it by its own status.
 */
export const PICKUP_GRACE_MS = 60_000;

type Requested = { version: string; at: string; until: number };

/**
 * Whether the updater's status is the run for a request made at `at`: the same version, started (or, for
 * a request it refused, finished) no earlier than the request. A second's slack: the updater writes whole
 * seconds, the gateway milliseconds.
 */
export function isRunFor(
  status: NonNullable<NonNullable<UpdatesView['updater']>['status']> | null | undefined,
  requested: Pick<Requested, 'version' | 'at'>,
): boolean {
  if (!status || status.version !== requested.version) return false;
  const when = Date.parse(status.startedAt ?? status.finishedAt ?? '');
  const asked = Date.parse(requested.at);
  return Number.isFinite(when) && Number.isFinite(asked) && when >= asked - 1000;
}

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** The colour of the run line: success, under way, or anything else (an error). */
function runClass(state: string): string {
  if (state === 'succeeded') return 'text-status-success';
  if (BUSY_STATES.has(state)) return 'text-text-primary';
  return 'text-status-error';
}

/** What the updater's last run says, in words; its error is the updater's own. */
export function runText(
  status: NonNullable<NonNullable<UpdatesView['updater']>['status']>,
  localize: ReturnType<typeof useLocalize>,
  stalled = false,
): string {
  const version = status.version ?? '?';
  const at = when(status.finishedAt ?? status.startedAt);
  // A run whose updater stopped checking in has stopped (MindStone-Agent #453: the updater beats once a minute
  // while it works); the updater marks it failed when it next runs, as its lock names the run.
  if (stalled && (status.state === 'running' || status.state === 'rolling_back')) {
    return localize('com_mindstone_updates_run_stalled', { 0: version });
  }
  switch (status.state) {
    case 'running':
      return localize('com_mindstone_updates_run_running', { 0: version });
    case 'rolling_back':
      return localize('com_mindstone_updates_run_rolling_back', { 0: version });
    case 'succeeded':
      return status.fromVersion
        ? localize('com_mindstone_updates_run_succeeded_from', {
            0: version,
            1: at,
            2: status.fromVersion,
          })
        : localize('com_mindstone_updates_run_succeeded', { 0: version, 1: at });
    case 'rolled_back':
      return localize('com_mindstone_updates_run_rolled_back', {
        0: version,
        1: status.error ?? '',
      });
    case 'rollback_failed':
      return localize('com_mindstone_updates_run_rollback_failed', {
        0: version,
        1: status.backup ?? '',
      });
    case 'failed':
      // Only a run that started the update names a backup folder (the updater marks it failed when it was
      // interrupted, MindStone-Agent #453): it says where its backup and log are, not that it didn't run.
      if (status.backup) {
        return localize('com_mindstone_updates_run_interrupted', {
          0: version,
          1: status.error ?? '',
          2: status.backup,
        });
      }
      return localize('com_mindstone_updates_run_other', {
        0: version,
        1: status.error ?? status.state ?? '',
      });
    default:
      return localize('com_mindstone_updates_run_other', {
        0: version,
        1: status.error ?? status.state ?? '',
      });
  }
}

const DEFAULT_REPO = 'MindStone-Agent/MindStone-Agent';

/**
 * Why there's no Update button, by the installer's choice (MindStone-Agent #453): turned off with
 * --without-updater, a machine that can't run it, on but not checking in, or unknown (a stack the installer didn't make, or a gateway from
 * before #453). Windows has no host updater yet.
 */
export function noUpdaterKey(
  installer: UpdatesView['installer'],
  mode: NonNullable<UpdatesView['updater']>['mode'],
):
  | 'com_mindstone_updates_no_updater_windows'
  | 'com_mindstone_updates_updater_off'
  | 'com_mindstone_updates_updater_unavailable'
  | 'com_mindstone_updates_updater_not_running'
  | 'com_mindstone_updates_no_updater' {
  if (installer === 'ps1') return 'com_mindstone_updates_no_updater_windows';
  if (mode === 'off') return 'com_mindstone_updates_updater_off';
  if (mode === 'unavailable') return 'com_mindstone_updates_updater_unavailable';
  if (mode === 'on') return 'com_mindstone_updates_updater_not_running';
  return 'com_mindstone_updates_no_updater';
}

/**
 * The update command for a release pair, as the installer that made the install is run (it isn't kept in the install
 * folder, so the command fetches it at the release's own tag): `curl … | bash -s -- --ref …` for install-stack.sh,
 * `& ([scriptblock]::Create((irm …))) -Ref …` for install-stack.ps1 (MindStone-Agent #357). The tags are semver (the
 * gateway only keeps those); the repo is the one the gateway checks for releases, when it is an owner/name. Null when
 * the gateway can't tell which installer made the install: the card points at the README instead.
 */
export function updateCommand(
  latest: NonNullable<UpdatesView['latest']>,
  installer: UpdatesView['installer'],
  repo?: string,
): string | null {
  const from = repo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : DEFAULT_REPO;
  const raw = `https://raw.githubusercontent.com/${from}/${latest.tag}`;
  if (installer === 'ps1') {
    const consoleRef = latest.consoleVersion ? ` -ConsoleRef v${latest.consoleVersion}` : '';
    return `& ([scriptblock]::Create((irm ${raw}/install-stack.ps1))) -Ref ${latest.tag}${consoleRef}`;
  }
  if (installer === 'sh') {
    const consoleRef = latest.consoleVersion ? ` --console-ref v${latest.consoleVersion}` : '';
    return `curl -fsSL ${raw}/install-stack.sh | bash -s -- --ref ${latest.tag}${consoleRef}`;
  }
  return null;
}

/**
 * The update command for an install built partly or wholly from local checkouts (MindStone-Agent #375), after the
 * checkouts are pulled. The installer reuses the checkouts saved in `.env`, and for a half from GitHub the ref saved
 * there unless one is given:
 * - `both`: run the installer again from the MindStone-Agent checkout, with no ref;
 * - `msa`: the same, with the Console's release as its ref (the Console is cloned at it);
 * - `console`: MindStone-Agent from GitHub at the release, the installer fetched at its tag, with no Console ref.
 * Null when the installer is unknown.
 */
export function localUpdateCommand(
  latest: NonNullable<UpdatesView['latest']>,
  installer: UpdatesView['installer'],
  localSource: NonNullable<UpdatesView['localSource']>,
  repo?: string,
): string | null {
  if (installer !== 'sh' && installer !== 'ps1') return null;
  if (localSource === 'console') {
    return updateCommand({ ...latest, consoleVersion: null }, installer, repo);
  }
  const ps1 = installer === 'ps1';
  const run = ps1
    ? 'powershell -ExecutionPolicy Bypass -File .\\install-stack.ps1'
    : './install-stack.sh';
  if (localSource === 'msa' && latest.consoleVersion) {
    return `${run} ${ps1 ? '-ConsoleRef' : '--console-ref'} v${latest.consoleVersion}`;
  }
  return run;
}

const LOCAL_SOURCES = ['both', 'msa', 'console'] as const;
const LOCAL_TEXT = {
  both: 'com_mindstone_updates_local_both',
  msa: 'com_mindstone_updates_local_msa',
  console: 'com_mindstone_updates_local_console',
} as const;

export default function UpdatesCard({ className }: { className: string }) {
  const localize = useLocalize();
  const [view, setView] = useState<UpdatesView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** A gateway without release checks (before MindStone-Agent #322) answers 404: no card then. */
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  /**
   * The request this card made, followed until its run has ended. The updater takes the request out of the
   * gateway before it writes "running", so for a few seconds nothing is pending and the status is still the
   * previous run's: without this the card would stop following and offer Update again.
   */
  const [requested, setRequested] = useState<Requested | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await request.get<UpdatesView>(UPDATES_URL));
      setLoadError(null);
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status === 404) {
        setUnavailable(true);
        return;
      }
      setLoadError(errorText(error) ?? localize('com_mindstone_updates_load_failed'));
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  // The update banner links here (/mindstone#ms-updates): bring the card into view once it has content.
  useEffect(() => {
    if (view && typeof window !== 'undefined' && window.location.hash === '#ms-updates') {
      document.getElementById('ms-updates')?.scrollIntoView?.({ block: 'start' });
    }
  }, [view]);

  const updater = view?.updater;
  // The updater can take a request (MindStone-Agent #453): checking in, and not turned off or unavailable. A
  // heartbeat from before --without-updater stays fresh for a few minutes; it never offers the button.
  const updaterReady =
    Boolean(updater?.installed) && updater?.mode !== 'off' && updater?.mode !== 'unavailable';
  const pending = updater?.pending ?? null;
  const runState = updater?.status?.state;
  const busyRun = runState !== undefined && BUSY_STATES.has(runState);
  // Any waiting request is followed, whichever tab or admin made it (a reload included), with no deadline
  // while it waits. Once it stops waiting, a run of it must show up within PICKUP_GRACE_MS.
  const pendingVersion = pending?.version;
  const pendingAt = pending?.at;
  useEffect(() => {
    if (pendingVersion !== undefined && pendingAt !== undefined) {
      setRequested((previous) =>
        previous &&
        previous.version === pendingVersion &&
        previous.at === pendingAt &&
        previous.until === Infinity
          ? previous
          : { version: pendingVersion, at: pendingAt, until: Infinity },
      );
    } else {
      setRequested((previous) =>
        previous && previous.until === Infinity
          ? { ...previous, until: Date.now() + PICKUP_GRACE_MS }
          : previous,
      );
    }
  }, [pendingVersion, pendingAt]);
  // Our request's run has ended (or we've waited long enough since the pickup): stop following it.
  const followDone =
    requested !== null &&
    (Date.now() > requested.until ||
      (!pending && !busyRun && isRunFor(updater?.status, requested)));
  useEffect(() => {
    if (followDone) setRequested(null);
  }, [followDone]);
  // The deadline is checked when the card renders; make sure it renders at the deadline itself, so it
  // never waits on a poll whose answer happens to change nothing.
  const [, setDeadlineTick] = useState(0);
  const until = requested?.until;
  useEffect(() => {
    if (until === undefined || !Number.isFinite(until)) return;
    const timer = setTimeout(
      () => setDeadlineTick((tick) => tick + 1),
      Math.max(0, until - Date.now()) + 50,
    );
    return () => clearTimeout(timer);
  }, [until]);
  const following = requested !== null && !followDone;
  const underWay = Boolean(pending) || busyRun || following;

  // While a request waits or an update runs, re-read the status so the card follows it to the end.
  useEffect(() => {
    if (!underWay) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [underWay, load]);

  const applyUpdate = async (version: string) => {
    setApplying(true);
    setApplyError(null);
    try {
      const next = (await request.post(`${UPDATES_URL}/apply`, { version })) as UpdatesView;
      setView(next);
      const waiting = next?.updater?.pending;
      setRequested({
        version,
        at: waiting?.at ?? new Date().toISOString(),
        // Still waiting: no deadline until the updater takes it (the effect above starts it then).
        until: waiting ? Infinity : Date.now() + PICKUP_GRACE_MS,
      });
      setConfirming(false);
    } catch (error) {
      setApplyError(errorText(error) ?? localize('com_mindstone_updates_apply_failed'));
    } finally {
      setApplying(false);
    }
  };

  const withdraw = async () => {
    setApplying(true);
    setApplyError(null);
    try {
      await request.delete(`${UPDATES_URL}/request`);
      // Withdrawn before the updater took it: nothing to follow.
      setRequested(null);
    } catch (error) {
      // 404: the updater picked it up in the meantime; the reload shows what it is doing.
      if ((error as { response?: { status?: number } })?.response?.status !== 404) {
        setApplyError(errorText(error) ?? localize('com_mindstone_updates_withdraw_failed'));
      }
    } finally {
      setApplying(false);
      void load();
    }
  };

  const checkNow = async () => {
    setBusy(true);
    setCheckError(null);
    try {
      setView((await request.post(`${UPDATES_URL}/check`, {})) as UpdatesView);
    } catch (error) {
      setCheckError(errorText(error) ?? localize('com_mindstone_updates_check_failed'));
    } finally {
      setBusy(false);
    }
  };

  if (unavailable) return null;

  const checksOff = view?.check?.check === false;
  const latest = view?.latest ?? null;
  // The installer's own command; none when the gateway can't tell which installer made the install (#357).
  const command = latest ? updateCommand(latest, view?.installer, view?.check?.repo) : null;
  /** Built partly or wholly from local checkouts (#375): its own command, and the host updater doesn't update it. */
  const localSource = LOCAL_SOURCES.find((kind) => kind === view?.localSource);
  const local = localSource !== undefined;
  const localCommand =
    latest && localSource
      ? localUpdateCommand(latest, view?.installer, localSource, view?.check?.repo)
      : null;

  return (
    <section className={className} aria-labelledby="ms-updates" data-testid="ms-updates">
      <h2 id="ms-updates" className="mb-2 text-lg font-medium">
        {localize('com_mindstone_updates')}
      </h2>
      {loadError && (
        <p role="alert" className="text-sm text-status-error">
          {loadError}
        </p>
      )}
      {view && (
        <div className="flex flex-col gap-2 text-sm">
          <p data-testid="ms-updates-current">
            {localize('com_mindstone_updates_current', {
              0: view.current?.version ?? localize('com_mindstone_updates_unknown'),
              1: Constants.VERSION,
            })}
          </p>
          {checksOff && (
            <p data-testid="ms-updates-off" className="text-text-secondary">
              {localize('com_mindstone_updates_off')}
            </p>
          )}
          {!checksOff && !view.checkedAt && (
            <p className="text-text-secondary">{localize('com_mindstone_updates_not_checked')}</p>
          )}
          {view.checkedAt && (
            <p className="text-text-secondary" data-testid="ms-updates-checked">
              {localize('com_mindstone_updates_checked', { 0: when(view.checkedAt) })}
            </p>
          )}
          {view.error && (
            <p role="status" className="text-status-error" data-testid="ms-updates-error">
              {localize('com_mindstone_updates_error', { 0: view.error })}
            </p>
          )}
          {latest && view.updateAvailable && (
            <div
              data-testid="ms-updates-available"
              className="rounded-lg border border-status-success-border bg-status-success-subtle p-3"
            >
              <p className="font-medium text-status-success">
                {localize('com_mindstone_updates_available', { 0: latest.version })}
              </p>
              {latest.consoleVersion && (
                <p className="text-text-secondary">
                  {localize('com_mindstone_updates_tested_with', { 0: latest.consoleVersion })}
                </p>
              )}
              {updaterReady && !local && !underWay && !confirming && (
                <button
                  type="button"
                  data-testid="ms-updates-update"
                  className="mt-2 rounded bg-surface-submit px-3 py-1 text-white disabled:opacity-50"
                  onClick={() => {
                    setApplyError(null);
                    setConfirming(true);
                  }}
                >
                  {localize('com_mindstone_updates_update', { 0: latest.version })}
                </button>
              )}
              {updaterReady && !local && !underWay && confirming && (
                <div data-testid="ms-updates-confirm" className="mt-2 flex flex-col gap-2">
                  <p>
                    {localize('com_mindstone_updates_confirm', {
                      0: latest.version,
                      1: view.current?.version ?? localize('com_mindstone_updates_unknown'),
                    })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="ms-updates-confirm-yes"
                      className="rounded bg-surface-submit px-3 py-1 text-white disabled:opacity-50"
                      disabled={applying}
                      onClick={() => void applyUpdate(latest.version)}
                    >
                      {localize('com_mindstone_updates_confirm_yes')}
                    </button>
                    <button
                      type="button"
                      className="rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover disabled:opacity-50"
                      disabled={applying}
                      onClick={() => setConfirming(false)}
                    >
                      {localize('com_mindstone_updates_confirm_no')}
                    </button>
                  </div>
                </div>
              )}
              {local && (
                <>
                  <p className="mt-2 text-text-secondary" data-testid="ms-updates-local">
                    {localize(
                      localCommand && localSource
                        ? LOCAL_TEXT[localSource]
                        : 'com_mindstone_updates_local_no_command',
                      {
                        0: latest.tag,
                        1: latest.consoleVersion
                          ? `v${latest.consoleVersion}`
                          : localize('com_mindstone_updates_local_console_release'),
                      },
                    )}
                  </p>
                  {localCommand && (
                    <>
                      <code
                        data-testid="ms-updates-command"
                        className="mt-1 block break-all rounded bg-surface-secondary px-2 py-1 font-mono text-xs"
                      >
                        {localCommand}
                      </code>
                      <p className="mt-1 text-xs text-text-secondary" data-testid="ms-updates-dir">
                        {localize(
                          view.installer === 'ps1'
                            ? 'com_mindstone_updates_dir_windows'
                            : 'com_mindstone_updates_dir',
                        )}
                      </p>
                    </>
                  )}
                </>
              )}
              {!local && !updaterReady && command && (
                <>
                  <p className="mt-2 text-text-secondary">
                    {localize('com_mindstone_updates_how')}
                  </p>
                  <code
                    data-testid="ms-updates-command"
                    className="mt-1 block break-all rounded bg-surface-secondary px-2 py-1 font-mono text-xs"
                  >
                    {command}
                  </code>
                  <p className="mt-1 text-xs text-text-secondary" data-testid="ms-updates-dir">
                    {localize(
                      view.installer === 'ps1'
                        ? 'com_mindstone_updates_dir_windows'
                        : 'com_mindstone_updates_dir',
                    )}
                  </p>
                </>
              )}
              {!local && !updaterReady && !command && (
                <p className="mt-2 text-text-secondary" data-testid="ms-updates-readme">
                  {localize('com_mindstone_updates_readme', { 0: latest.tag })}
                </p>
              )}
            </div>
          )}
          {pending && (
            <div data-testid="ms-updates-pending" className="flex flex-wrap items-center gap-2">
              <span role="status">
                {localize(
                  updaterReady
                    ? 'com_mindstone_updates_pending'
                    : 'com_mindstone_updates_pending_waiting',
                  {
                    0: pending.version,
                    1: pending.requestedBy,
                    2: when(pending.at),
                  },
                )}
              </span>
              <button
                type="button"
                data-testid="ms-updates-withdraw"
                className="rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover disabled:opacity-50"
                disabled={applying}
                onClick={() => void withdraw()}
              >
                {localize('com_mindstone_updates_withdraw')}
              </button>
            </div>
          )}
          {!pending && following && requested && !isRunFor(updater?.status, requested) && (
            <p role="status" data-testid="ms-updates-starting">
              {localize('com_mindstone_updates_starting', { 0: requested.version })}
            </p>
          )}
          {!pending &&
            updater?.status?.state &&
            !(following && requested && !isRunFor(updater.status, requested)) && (
              <p
                role="status"
                data-testid="ms-updates-run"
                className={runClass(updater.status.state)}
              >
                {runText(
                  updater.status,
                  localize,
                  busyRun && !updaterReady && updater.mode === 'on',
                )}
              </p>
            )}
          {applyError && (
            <p role="alert" className="text-status-error" data-testid="ms-updates-apply-error">
              {applyError}
            </p>
          )}
          {/* The host updater's state (MindStone-Agent #453), whether or not a release is waiting: why there's no
              Update button, and the Linux lingering warning (only on an explicit false: macOS sends no field). */}
          {/* Shown during a run too: the updater beats once a minute while it works (MindStone-Agent #453), so
              a run that stops checking in has stopped (a logout, a reboot), and the Admin gets the fix. */}
          {!local && !updaterReady && (view.installer || updater?.mode) && (
            <div data-testid="ms-updates-updater-state">
              <p className="text-text-secondary" data-testid="ms-updates-no-updater">
                {localize(noUpdaterKey(view.installer, updater?.mode))}
              </p>
              {view.installer !== 'ps1' && updater?.mode === 'on' && (
                <p className="mt-1 text-text-secondary" data-testid="ms-updates-not-running-fix">
                  {localize(
                    updater.linger === false
                      ? 'com_mindstone_updates_linger_not_running'
                      : 'com_mindstone_updates_not_running_log',
                  )}
                </p>
              )}
            </div>
          )}
          {updaterReady && !local && updater?.linger === false && (
            <p className="text-text-secondary" data-testid="ms-updates-linger">
              {localize('com_mindstone_updates_linger')}
            </p>
          )}
          {latest && !view.updateAvailable && (
            <p data-testid="ms-updates-current-latest">
              {localize('com_mindstone_updates_up_to_date', { 0: latest.version })}
            </p>
          )}
          {latest && (latest.notes || latest.url) && (
            <details data-testid="ms-updates-notes">
              {/* 44 px tall at phone width, a finger's target, like the card's buttons (#178). */}
              <summary className="cursor-pointer py-3 text-text-secondary sm:py-0">
                {localize('com_mindstone_updates_notes', { 0: latest.version })}
              </summary>
              {/* Untrusted text from the release: formatted, with no HTML, images or non-https links (#173). */}
              {latest.notes && <ReleaseNotes notes={latest.notes} />}
              {latest.url && latest.url.startsWith('https://github.com/') && (
                <a
                  href={latest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex min-h-11 items-center text-link underline hover:text-link-hover sm:min-h-0"
                >
                  {localize('com_mindstone_updates_release_link')}
                </a>
              )}
            </details>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="min-h-11 rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover disabled:opacity-50 sm:min-h-0"
              disabled={busy || checksOff}
              onClick={() => void checkNow()}
            >
              {busy
                ? localize('com_mindstone_updates_checking')
                : localize('com_mindstone_updates_check_now')}
            </button>
            {checkError && (
              <span role="alert" className="text-status-error">
                {checkError}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
