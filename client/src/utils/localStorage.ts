import {
  LocalStorageKeys,
  LOCAL_STORAGE_KEYS_NOT_PER_USER,
  TConversation,
  isUUID,
} from 'librechat-data-provider';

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

/** The keys, and key prefixes, one account's own client state is kept under: every
 * `LocalStorageKeys` value except those `LOCAL_STORAGE_KEYS_NOT_PER_USER` lists with its reason. A
 * key added to the enum is cleared with the session unless it is listed there. */
const PER_USER_STORAGE_KEYS = (Object.values(LocalStorageKeys) as string[]).filter(
  (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),
);

/**
 * Whether the per-user keys in localStorage are recorded as `account`'s own: the only reader of the
 * owner record. With no owner recorded, an empty one, an account that can't be told, or storage that
 * can't be read, they are not, and a clear for an account change removes them.
 */
export function storageOwnedBy(account: string | null | undefined): boolean {
  if (account == null || account === '') {
    return false;
  }
  try {
    const owner = localStorage.getItem(LocalStorageKeys.STORAGE_OWNER);
    return owner != null && owner !== '' && owner === account;
  } catch {
    return false;
  }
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
    if (PER_USER_STORAGE_KEYS.some((prefix) => key.startsWith(prefix))) {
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
