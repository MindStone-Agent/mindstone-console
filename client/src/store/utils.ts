import { atom } from 'recoil';
import type { LocalStorageKey } from 'librechat-data-provider';
import type { RecoilState } from 'recoil';
import { isPerUserStorageKey, saveLocalStorageItem } from '~/utils/localStorage';

/** Every atom `atomWithLocalStorage` made, with its key. */
const storageAtoms: Array<{ key: LocalStorageKey; atom: RecoilState<unknown> }> = [];

/** The key of every atom `atomWithLocalStorage` made. */
export function storageAtomKeys(): string[] {
  return storageAtoms.map(({ key }) => key);
}

/** The atoms kept under a per-user key: an account change resets them in memory. */
export function perUserStorageAtoms(): RecoilState<unknown>[] {
  return storageAtoms.filter(({ key }) => isPerUserStorageKey(key)).map(({ atom }) => atom);
}

// Improved helper function to create atoms with localStorage
export function atomWithLocalStorage<T>(
  key: LocalStorageKey,
  defaultValue: T,
  normalizeSavedValue: (value: T) => T = (value) => value,
) {
  const storageAtom = atom<T>({
    key,
    default: defaultValue,
    effects_UNSTABLE: [
      ({ setSelf, onSet }) => {
        /**
         * The default is captured when the module is evaluated, which can be
         * long before anything subscribes — a login screen resized before the
         * app mounts, for instance. Every path that falls back to it re-checks
         * that assumption here. A caller without a normalizer gets the identity
         * function, so this is inert for them.
         */
        const resolveDefault = () => normalizeSavedValue(defaultValue);
        const savedValue = localStorage.getItem(key);

        if (savedValue === null) {
          const normalizedDefault = resolveDefault();
          if (!Object.is(normalizedDefault, defaultValue)) {
            setSelf(normalizedDefault);
          }
        }
        if (savedValue !== null) {
          try {
            const parsedValue = JSON.parse(savedValue) as T;
            const normalizedValue = normalizeSavedValue(parsedValue);
            if (!Object.is(normalizedValue, parsedValue)) {
              saveLocalStorageItem(key, JSON.stringify(normalizedValue));
            }
            setSelf(normalizedValue);
          } catch (e) {
            console.error(
              `Error parsing localStorage key "${key}", \`savedValue\`: defaultValue, error:`,
              e,
            );
            /** The stored value is unusable, so the normalized default replaces it. */
            const normalizedDefault = resolveDefault();
            saveLocalStorageItem(key, JSON.stringify(normalizedDefault));
            setSelf(normalizedDefault);
          }
        }

        onSet((newValue: T, _oldValue, isReset) => {
          /** A reset goes back to the default in memory only: writing the default would stand in for the
           * server's default for the next account (useSpeechSettingsInit skips a key already saved). */
          if (isReset) {
            return;
          }
          saveLocalStorageItem(key, JSON.stringify(newValue));
        });
      },
    ],
  });
  storageAtoms.push({ key, atom: storageAtom as RecoilState<unknown> });
  return storageAtom;
}
