import { atom, getDefaultStore } from 'jotai';
import { RESET, createJSONStorage } from 'jotai/utils';
import type { SyncStorage } from 'jotai/vanilla/utils/atomWithStorage';
import type { LocalStorageKey } from 'librechat-data-provider';
import type { PrimitiveAtom, SetStateAction } from 'jotai';
import { guardedLocalStorage, saveLocalStorageItem } from '~/utils/localStorage';

/** A storage atom's value before its first read (console #268). */
const UNREAD = Symbol('unread');
/** A storage atom's value in memory, or `UNREAD`; a new object on every change, so a reset is always seen. */
type Slot<T> = { value: T | typeof UNREAD };

/** Every storage atom this module makes, `atomFamily` members as they are made (console #268). */
const storageAtomSlots = new Set<PrimitiveAtom<Slot<unknown>>>();

/** The key of every storage atom this module makes. */
const storageAtomKeySet = new Set<string>();

/** The key of every storage atom this module made so far. */
export function jotaiStorageAtomKeys(): string[] {
  return [...storageAtomKeySet];
}

/**
 * An atom kept in localStorage that never reads storage when it is made (console #268): a module loads before the
 * page's startup clear, so a read then could hold the last account's value. Its first read, a mount or a `get`,
 * takes storage as it is then; a write sets memory and storage. `resetStorageAtoms` puts it back to unread.
 */
function createLazyStorageAtom<T>(key: LocalStorageKey, defaultValue: T, storage: SyncStorage<T>) {
  const slotAtom = atom<Slot<T>>({ value: UNREAD });
  slotAtom.onMount = (setSlot) => {
    setSlot({ value: storage.getItem(key, defaultValue) });
    return storage.subscribe?.(key, (value) => setSlot({ value }), defaultValue);
  };
  storageAtomSlots.add(slotAtom as unknown as PrimitiveAtom<Slot<unknown>>);
  storageAtomKeySet.add(key);
  const read = (slot: Slot<T>): T =>
    slot.value === UNREAD ? storage.getItem(key, defaultValue) : slot.value;
  return atom(
    (get) => read(get(slotAtom)),
    (get, set, update: SetStateAction<T> | typeof RESET) => {
      if (update === RESET) {
        set(slotAtom, { value: defaultValue });
        storage.removeItem(key);
        return;
      }
      const next =
        typeof update === 'function' ? (update as (previous: T) => T)(read(get(slotAtom))) : update;
      set(slotAtom, { value: next });
      storage.setItem(key, next);
    },
  );
}

/**
 * Puts every storage atom back to unread (console #268), once this tab's account changed. An atom is reset to unread,
 * so its next read takes storage as it is after the clear: its default when nothing is saved. Storage itself is not
 * touched.
 */
export function resetStorageAtoms(store = getDefaultStore()): void {
  storageAtomSlots.forEach((slotAtom) => store.set(slotAtom, { value: UNREAD }));
}

/** Jotai's own localStorage JSON storage (its reads, and its sync across tabs), with each write made through
 * `saveLocalStorageItem` (console #268). */
const savedJSONStorage = (() => {
  const storage = createJSONStorage<unknown>();
  return {
    ...storage,
    /** Jotai names the key as text: the helper's checks apply all the same. */
    setItem: (key: string, newValue: unknown): void => {
      guardedLocalStorage.setItem(key, JSON.stringify(newValue));
    },
  };
})();

/**
 * Create a simple atom with localStorage persistence, synced across tabs, read when it is first used
 *
 * @param key - localStorage key
 * @param defaultValue - default value if no saved value exists
 * @returns Jotai atom with localStorage persistence
 */
export function createStorageAtom<T>(key: LocalStorageKey, defaultValue: T) {
  return createLazyStorageAtom<T>(key, defaultValue, savedJSONStorage as SyncStorage<T>);
}

/**
 * Create an atom with localStorage persistence and side effects
 * Useful when you need to apply changes to the DOM or trigger other actions
 *
 * @param key - localStorage key
 * @param defaultValue - default value if no saved value exists
 * @param onWrite - callback function to run when the value changes
 * @returns Jotai atom with localStorage persistence and side effects
 */
export function createStorageAtomWithEffect<T>(
  key: LocalStorageKey,
  defaultValue: T,
  onWrite: (value: T) => void,
) {
  const baseAtom = createStorageAtom(key, defaultValue);

  return atom(
    (get) => get(baseAtom),
    (get, set, newValue: T) => {
      set(baseAtom, newValue);
      if (typeof window !== 'undefined') {
        onWrite(newValue);
      }
    },
  );
}

/**
 * Create a SyncStorage adapter that reads/writes to localStorage but does NOT
 * subscribe to browser `storage` events. This prevents cross-tab synchronization
 * for atoms where each tab should maintain independent state.
 *
 * Use this for atoms that represent per-tab working state (e.g., favorites toggle,
 * MCP server selections) rather than user preferences.
 */
export function createTabIsolatedStorage<Value>(): SyncStorage<Value> {
  return {
    getItem(key: string, initialValue: Value): Value {
      if (typeof window === 'undefined') {
        return initialValue;
      }
      try {
        const stored = localStorage.getItem(key);
        if (stored === null) {
          return initialValue;
        }
        return JSON.parse(stored) as Value;
      } catch {
        return initialValue;
      }
    },
    setItem(key: string, newValue: Value): void {
      if (typeof window === 'undefined') {
        return;
      }
      try {
        guardedLocalStorage.setItem(key, JSON.stringify(newValue));
      } catch {
        // quota exceeded or other write error — silently ignore
      }
    },
    removeItem(key: string): void {
      if (typeof window === 'undefined') {
        return;
      }
      try {
        localStorage.removeItem(key);
      } catch {
        // silently ignore
      }
    },
    // subscribe intentionally omitted — prevents cross-tab sync via storage events
  };
}

/**
 * Create an atom with localStorage persistence that does NOT sync across tabs.
 * Parallels `createStorageAtom` but uses tab-isolated storage; read when it is first used.
 *
 * @param key - localStorage key
 * @param defaultValue - default value if no saved value exists
 * @returns Jotai atom with localStorage persistence, isolated per tab
 */
export function createTabIsolatedAtom<T>(key: LocalStorageKey, defaultValue: T) {
  return createLazyStorageAtom<T>(key, defaultValue, createTabIsolatedStorage<T>());
}

/**
 * Initialize a value from localStorage and optionally apply it
 * Useful for applying saved values on app startup (e.g., theme, fontSize)
 *
 * @param key - localStorage key
 * @param defaultValue - default value if no saved value exists
 * @param onInit - optional callback to run with the loaded value
 * @returns The loaded value (or default if none exists)
 */
export function initializeFromStorage<T>(
  key: LocalStorageKey,
  defaultValue: T,
  onInit?: (value: T) => void,
): T {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return defaultValue;
  }

  try {
    const savedValue = localStorage.getItem(key);
    const value = savedValue ? (JSON.parse(savedValue) as T) : defaultValue;

    if (onInit) {
      onInit(value);
    }

    return value;
  } catch (error) {
    console.error(`Error initializing ${key} from localStorage, using default. Error:`, error);

    // Reset corrupted value
    try {
      saveLocalStorageItem(key, JSON.stringify(defaultValue));
    } catch (setError) {
      console.error(`Error resetting corrupted ${key} in localStorage:`, setError);
    }

    if (onInit) {
      onInit(defaultValue);
    }

    return defaultValue;
  }
}
