import { recordStorageOwner, setStorageTabAccount } from '~/utils/localStorage';

/**
 * Signs the test's tab in as the owner of the browser's per-user data, as a signed-in page is (console #268), so its
 * per-user saves land. Call it again after anything that clears localStorage, which removes the owner too.
 */
export function ownTabStorage(account = 'test-account'): void {
  setStorageTabAccount({ id: account });
  recordStorageOwner({ id: account });
}
