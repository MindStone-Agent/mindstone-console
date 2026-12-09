/**
 * Settings > Account for a MindStone account (console #169): who you are signed in as, and changing
 * your own password, which every local account can do since #160 (POST /api/user/password). Before,
 * the tab held only the avatar and two-factor sign-in, so it read as mostly empty.
 */
import { useState } from 'react';
import { useAuthContext, useLocalize } from '~/hooks';
import ChangePasswordForm from './ChangePasswordForm';

/** Account > Profile: the account's name, email and username. An Admin changes them on the Users page. */
export function AccountDetails() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const rows: Array<[string, string | undefined]> = [
    [localize('com_mindstone_account_name'), user?.name],
    [localize('com_mindstone_account_email'), user?.email],
    [localize('com_mindstone_account_username'), user?.username],
  ];
  return (
    <div className="flex flex-col gap-2" data-testid="ms-account-details">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-text-secondary">{label}</dt>
            <dd className="break-words text-text-primary">
              {value || localize('com_mindstone_account_not_set')}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-text-secondary">
        {localize('com_mindstone_account_details_note')}
      </p>
    </div>
  );
}

/** Account > Security: change your own password (local accounts only; see the registry). */
export function AccountPassword() {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm">{localize('com_mindstone_account_password')}</span>
        <button
          type="button"
          className="rounded-lg border border-border-medium px-3 py-1.5 text-sm hover:bg-surface-hover"
          onClick={() => setOpen(true)}
        >
          {localize('com_mindstone_account_password_change')}
        </button>
      </div>
    );
  }
  return (
    <ChangePasswordForm
      testId="ms-account-password"
      currentLabel={localize('com_mindstone_account_password_current')}
      className="flex flex-col gap-3"
      heading={
        <h3 className="text-sm font-medium">{localize('com_mindstone_account_password')}</h3>
      }
      intro={
        <p className="text-xs text-text-secondary">
          {localize('com_mindstone_account_password_note')}
        </p>
      }
      extra={
        <button
          type="button"
          className="text-sm text-text-secondary underline hover:text-text-primary"
          onClick={() => setOpen(false)}
        >
          {localize('com_ui_cancel')}
        </button>
      }
    />
  );
}
