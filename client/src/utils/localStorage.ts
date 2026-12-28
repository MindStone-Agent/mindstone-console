import {
  LocalStorageKeys,
  LOCAL_STORAGE_KEY_FAMILIES,
  KEPT_LOCAL_STORAGE_KEY_FAMILIES,
  LOCAL_STORAGE_KEYS_NOT_PER_USER,
  TConversation,
  isUUID,
} from 'librechat-data-provider';
import type { LocalStorageKey } from 'librechat-data-provider';
import { accountIdOf } from './redirect';

/** The keys, and key prefixes, one account's own client state is kept under: every
 * `LocalStorageKeys` value except those `LOCAL_STORAGE_KEYS_NOT_PER_USER` lists with its reason. A
 * key added to the enum is cleared with the session unless it is listed there. */
const PER_USER_STORAGE_KEYS = (Object.values(LocalStorageKeys) as string[]).filter(
  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),
);

/** Whether `key` is one of the per-user keys, or starts with one. */
export const isPerUserStorageKey = (key: string): boolean =>
  PER_USER_STORAGE_KEYS.some((prefix) => key.startsWith(prefix));

/** Whether localStorage holds any account's own client state: a per-user key other than the owner (console #268). */
export function hasPerUserStorage(): boolean {
  return Object.keys(localStorage).some(
    (key) => key !== LocalStorageKeys.STORAGE_OWNER && isPerUserStorageKey(key),
  );
}

/**
 * The owner of the per-user data in localStorage (console #268), as `recordStorageOwner` wrote it, or null: the only
 * reader of the owner key. Throws what `getItem` throws; each caller decides what storage that can't be read means.
 */
function readStorageOwner(): string | null {
  return localStorage.getItem(LocalStorageKeys.STORAGE_OWNER);
}

/**
 * Whether the per-user data in localStorage may belong to another account than `user` (console #268). With no owner
 * written, any per-user data counts as another account's (data saved before the owner was kept); with none, there is
 * nothing to clear. Once an owner is written, an account id that is empty on either side is never the same account.
 * Storage that can't be read holds nothing to clear.
 */
export function storageOwnerDiffers(
  user: { id?: unknown; _id?: unknown } | null | undefined,
): boolean {
  try {
    const owner = readStorageOwner();
    if (owner == null) return hasPerUserStorage();
    const id = accountIdOf(user);
    return owner === '' || id === '' || owner !== id;
  } catch {
    return false;
  }
}

/**
 * Writes `user` as the owner of the per-user data in localStorage (console #268), the only writer of the owner. The
 * owner is written only over itself: when it names another account, or none, the per-user data is cleared first, in
 * the same task, so data another tab saved meanwhile never stays under this account.
 */
export function recordStorageOwner(user: { id?: unknown; _id?: unknown } | null | undefined): void {
  try {
    const id = accountIdOf(user);
    if (readStorageOwner() !== id) {
      clearLocalStorage();
    }
    localStorage.setItem(LocalStorageKeys.STORAGE_OWNER, id);
  } catch {
    // Storage that can't be written holds no per-user data either.
  }
}

/**
 * Whether the browser's per-user data already belongs to `account`, an account id as `accountIdOf` writes it: the
 * owner names it. An empty or missing account, no owner, or storage that can't be read is not owned, so the caller
 * clears.
 */
export function storageOwnedBy(account: string | null | undefined): boolean {
  if (account == null || account === '') return false;
  try {
    return readStorageOwner() === account;
  } catch {
    return false;
  }
}

/** The account this tab is signed in as, for the write guard (console #268); empty while it is signed out. */
let storageTabAccount = '';

/** Set for the rest of this page once a signed-in tab's per-user save is refused (console #268): the owner names
 * another account or none. Nothing unsets it; a reload starts a new page. */
let savesRefused = false;

/** Starts the guard over as a new page does (console #268); for tests, whose page outlives one row. */
export function resetStorageGuardForTests(): void {
  storageTabAccount = '';
  savesRefused = false;
}

/** Records a refused save of this tab's per-user data, when the tab is signed in. */
function noteRefusedSave(): void {
  if (storageTabAccount !== '') {
    savesRefused = true;
  }
}

/**
 * Whether this tab may make a deletion on its own (console #268): a cleanup, a retry, a deletion nobody clicked. Not
 * once a per-user save of this signed-in tab was refused in this page, or would be now (the owner is another
 * account or none). Its records of other tabs' work are then missing, so it can't tell what they still hold or sent.
 * A file may be left behind; none is deleted. A deletion the person clicks for a file doesn't ask this.
 */
export function deferredDeletionsAllowed(): boolean {
  if (storageTabAccount !== '' && !storageOwnedByThisTab()) {
    noteRefusedSave();
  }
  return !savesRefused;
}

/** Sets the account this tab is signed in as, or none for `undefined` (console #268). */
export function setStorageTabAccount(
  user: { id?: unknown; _id?: unknown } | null | undefined,
): void {
  storageTabAccount = accountIdOf(user);
}

/**
 * Whether this tab may save per-user data (console #268): the owner written for the browser is the account this tab
 * is signed in as. No owner (a logout elsewhere removed it) or another account's (a sign-in elsewhere wrote it)
 * refuses the save, as does a tab that is signed out or storage that can't be read.
 */
export function storageOwnedByThisTab(): boolean {
  if (storageTabAccount === '') return false;
  try {
    const owner = readStorageOwner();
    return owner != null && owner === storageTabAccount;
  } catch {
    return false;
  }
}

/** Every `LocalStorageKeys` value, for the write helper's check. */
const LISTED_STORAGE_KEYS = new Set<string>(Object.values(LocalStorageKeys));

/** The prefixes a listed key may be written under with text after it: the enum's families and the kept library keys. */
const LISTED_STORAGE_KEY_PREFIXES: readonly string[] = [
  ...LOCAL_STORAGE_KEY_FAMILIES,
  ...Object.keys(KEPT_LOCAL_STORAGE_KEY_FAMILIES),
];

/** Whether the client may write `key`: a `LocalStorageKeys` value, a key in one of its families, or a kept library key. */
export const isListedStorageKey = (key: string): boolean =>
  LISTED_STORAGE_KEYS.has(key) ||
  LISTED_STORAGE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));

/** Why a write was refused: a key on no list, or a per-user key while the owner is another account or none. */
export type RefusedWriteBucket = 'unlisted key' | 'owner guard';

/** The refusals already logged in this page, one line per bucket and key. */
const refusalsLogged = new Set<string>();

/** Logs a refused write once per bucket and key in this page, under a fixed prefix a journey can count. */
function logRefusedWrite(bucket: RefusedWriteBucket, key: string): void {
  const entry = `${bucket}\n${key}`;
  if (refusalsLogged.has(entry)) {
    return;
  }
  refusalsLogged.add(entry);
  console.warn(`localStorage write refused [${bucket}]: ${key}`);
}

/** Forgets which refusals this page logged; for tests, whose page outlives one row. */
export function resetRefusedWriteLogForTests(): void {
  refusalsLogged.clear();
}

/**
 * Every write made through `saveLocalStorageItem` or `guardedLocalStorage`, typed or not (console #268); the owner
 * key is written only by `recordStorageOwner`. A key on no list is refused and logged, so a key missing from the
 * lists fails closed. A per-user key is written only while this tab owns the browser's per-user data
 * (`storageOwnedByThisTab`). Says whether it wrote; throws what `setItem` throws.
 */
function saveListedItem(key: string, value: string): boolean {
  if (key === LocalStorageKeys.STORAGE_OWNER) {
    // Written only by `recordStorageOwner`, which clears first when it changes.
    return false;
  }
  if (!isListedStorageKey(key)) {
    logRefusedWrite('unlisted key', key);
    return false;
  }
  if (isPerUserStorageKey(key) && !storageOwnedByThisTab()) {
    noteRefusedSave();
    logRefusedWrite('owner guard', key);
    return false;
  }
  localStorage.setItem(key, value);
  return true;
}

/** The one way the client writes localStorage (console #268), for a key the lists name (`LocalStorageKey`). */
export function saveLocalStorageItem(key: LocalStorageKey, value: string): boolean {
  return saveListedItem(key, value);
}

/** localStorage for a library that takes a storage object and names its own keys: its writes pass the same checks. */
export const guardedLocalStorage = {
  getItem: (key: string): string | null => localStorage.getItem(key),
  setItem: (key: string, value: string): void => {
    saveListedItem(key, value);
  },
  removeItem: (key: string): void => localStorage.removeItem(key),
};

export function getLocalStorageItems() {
  const items = {
    lastSelectedModel: localStorage.getItem(LocalStorageKeys.LAST_MODEL) ?? '',
    lastSelectedTools: localStorage.getItem(LocalStorageKeys.LAST_TOOLS) ?? '',
    lastConversationSetup: localStorage.getItem(LocalStorageKeys.LAST_CONVO_SETUP + '_0') ?? '',
  };

  const lastSelectedModel = items.lastSelectedModel
    ? (JSON.parse(items.lastSelectedModel) as Record<string, string | undefined> | null)
    : {};
  const lastSelectedTools = items.lastSelectedTools
    ? (JSON.parse(items.lastSelectedTools) as string[] | null)
    : [];
  const lastConversationSetup = items.lastConversationSetup
    ? (JSON.parse(items.lastConversationSetup) as Partial<TConversation> | null)
    : {};

  return {
    lastSelectedModel,
    lastSelectedTools,
    lastConversationSetup,
  };
}

/** Drops every composer draft. These hold whatever the user typed, and a paste held as a file
 * keeps its entire text in the files draft, so they outlive a sign-out and the browser tab keeps
 * its identity across an in-app account switch: the ordinary draft restore could otherwise hand
 * the next account the previous one's writing. Called on the way out of a session rather than only
 * on the way in, because a social sign-in returns through the silent refresh and never passes the
 * login mutation at all. */
export function clearComposerDraftStorage() {
  Object.keys(localStorage).forEach((key) => {
    if (
      key.startsWith(LocalStorageKeys.FILES_DRAFT) ||
      key.startsWith(LocalStorageKeys.TEXT_DRAFT)
    ) {
      localStorage.removeItem(key);
    }
  });
}

/** Clears the client state a session leaves in localStorage: on signing out, and when an open tab
 * loads fresh for the account now signed in. */
export function clearLocalStorage(skipFirst?: boolean) {
  /** Ahead of `skipFirst`: that exception exists to preserve the first pane's settings, and a
   * shared browser is no place to make an exception for someone else's writing. */
  clearComposerDraftStorage();
  const keys = Object.keys(localStorage);
  keys.forEach((key) => {
    if (skipFirst === true && key.endsWith('0')) {
      return;
    }
    if (isPerUserStorageKey(key)) {
      localStorage.removeItem(key);
    }
  });
}

export function clearConversationStorage(conversationId?: string | null) {
  if (!conversationId) {
    return;
  }
  if (!isUUID.safeParse(conversationId)?.success) {
    console.warn(
      `Conversation ID ${conversationId} is not a valid UUID. Skipping local storage cleanup.`,
    );
    return;
  }
  const keys = Object.keys(localStorage);
  keys.forEach((key) => {
    if (key.includes(conversationId)) {
      localStorage.removeItem(key);
    }
  });
}
export function clearAllConversationStorage() {
  const keys = Object.keys(localStorage);
  keys.forEach((key) => {
    if (
      key.startsWith(LocalStorageKeys.LAST_MCP_) ||
      key.startsWith(LocalStorageKeys.LAST_CODE_TOGGLE_) ||
      key.startsWith(LocalStorageKeys.LAST_MEMORY_TOGGLE_) ||
      key.startsWith(LocalStorageKeys.TEXT_DRAFT) ||
      key.startsWith(LocalStorageKeys.ASST_ID_PREFIX) ||
      key.startsWith(LocalStorageKeys.AGENT_ID_PREFIX) ||
      key.startsWith(LocalStorageKeys.LAST_CONVO_SETUP) ||
      key === LocalStorageKeys.LAST_SPEC ||
      key === LocalStorageKeys.LAST_MODEL ||
      key === LocalStorageKeys.LAST_TOOLS
    ) {
      localStorage.removeItem(key);
    }
  });
}
