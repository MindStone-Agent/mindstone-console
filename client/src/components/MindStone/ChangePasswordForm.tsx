/**
 * The change-your-own-password form (MindStone Console #160): the current password, a new one and
 * the new one again, sent to POST /api/user/password. Used by the temporary-password screen and by
 * Settings > Account > Security (#169). On success the server has ended every session and set a
 * fresh one in its cookie, so the app is loaded again to pick it up.
 */
import { useId, useState } from 'react';
import { request } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';
import openApp from './openApp';

const input =
  'w-full rounded border border-border-medium bg-surface-primary px-2 py-1.5 text-sm text-text-primary';

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { message?: unknown } } })?.response?.data;
  return typeof data?.message === 'string' ? data.message : undefined;
}

export default function ChangePasswordForm({
  heading,
  intro,
  extra,
  className,
  testId,
  currentLabel,
}: {
  /** The form's heading, which also labels it. */
  heading: ReactNode;
  intro?: ReactNode;
  /** Shown beside the submit button (the temporary-password screen's Sign out). */
  extra?: ReactNode;
  className?: string;
  testId?: string;
  /** The first field's label: "Temporary password" by default, "Current password" in Settings. */
  currentLabel?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (next !== again) {
      setError(localize('com_mindstone_pw_mismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await request.post('/api/user/password', { currentPassword: current, newPassword: next });
      openApp();
    } catch (err) {
      setError(errorText(err) ?? localize('com_mindstone_pw_failed'));
      setBusy(false);
    }
  };

  const field = (
    key: string,
    label: string,
    value: string,
    set: (v: string) => void,
    auto: string,
  ) => (
    <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-${key}`}>
      {label}
      <input
        id={`${id}-${key}`}
        type="password"
        className={input}
        value={value}
        autoComplete={auto}
        onChange={(e) => set(e.target.value)}
        required
      />
    </label>
  );

  return (
    <form
      className={className}
      aria-labelledby={`${id}-title`}
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div id={`${id}-title`}>{heading}</div>
      {intro}
      {field(
        'current',
        currentLabel ?? localize('com_mindstone_pw_current'),
        current,
        setCurrent,
        'current-password',
      )}
      {field('new', localize('com_mindstone_pw_new'), next, setNext, 'new-password')}
      {field('again', localize('com_mindstone_pw_confirm'), again, setAgain, 'new-password')}
      {error && (
        <p role="alert" className="text-sm text-status-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="submit"
          className="rounded bg-surface-submit px-4 py-1.5 text-sm text-white hover:bg-surface-submit-hover disabled:opacity-50"
          disabled={busy}
        >
          {localize('com_mindstone_pw_submit')}
        </button>
        {extra}
      </div>
    </form>
  );
}
