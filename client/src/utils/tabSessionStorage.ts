/**
 * The sessionStorage keys, and key prefixes, that hold this tab's signed-in account's own work (console #268), each
 * with what it holds. sessionStorage belongs to one tab, so the tab's last account guards it: a page load as another
 * account removes every key here. localStorage is shared by every tab and is guarded by its owner instead.
 */
export const PER_USER_SESSION_STORAGE_KEYS: Readonly<Record<string, string>> = {
  post_login_redirect_to: 'the address to open after a sign-in through another site',
  'librechat-retained-file-deletions': 'uploads whose deletion failed, kept for the tab to retry',
  'librechat-pending-file-discards': 'uploads a new chat discarded before their records were known',
  'librechat-pasted-text-file-ids': 'which attached files came from a paste',
  'librechat.subagent-control:':
    'a stop or a message sent to a running subagent, kept for its retry',
  'mindstone:setup-banner-dismissed': 'the setup banner, dismissed',
  'mindstone:update-banner-dismissed': 'the update dismissed from the banner',
};

/** The sessionStorage keys that hold nothing of one account's own, each with the reason they stay. */
export const SESSION_STORAGE_KEYS_NOT_PER_USER: Readonly<Record<string, string>> = {
  signed_in_account: "the tab's last account itself, the record that guards the keys above",
  'librechat-tab-session': "this browser tab's id, which its drafts' tab claims name",
  'mindstone:setup-done': "whether the server's setup is done, the same for every account",
  'lc-rum-queue':
    "this page load's own timing samples, queued before the app starts and sent at startup",
  'lc-asset-recovery-at':
    'when this tab last reloaded to recover stale app files, a once-a-minute guard (client/index.html)',
};

/** Whether `key` is one of the per-user sessionStorage keys, or starts with one. */
export const isPerUserSessionStorageKey = (key: string): boolean =>
  Object.keys(PER_USER_SESSION_STORAGE_KEYS).some((listed) => key.startsWith(listed));

/** Removes every per-user key from this tab's sessionStorage (console #268). Storage that can't be read holds none. */
export function clearPerUserSessionStorage(): void {
  try {
    Object.keys(sessionStorage)
      .filter(isPerUserSessionStorageKey)
      .forEach((key) => sessionStorage.removeItem(key));
  } catch {
    // Nothing to clear.
  }
}
