/**
 * The write helper takes only keys the lists name (console #268), in its type and when it runs: a `LocalStorageKeys`
 * value, a key in one of its families, or a kept library key. Anything else is refused and logged, so a key missing
 * from the lists fails closed instead of being saved where no clear can see it.
 *
 *   D1 a key on no list is not written, through the helper, a storage atom of either kind, or the library storage;
 *      each says so once, in the "unlisted key" bucket
 *   D2 a key in each family, and a kept library key, is written
 *   D3 every storage atom the client makes is under a listed key
 *   D4 a per-user save refused by the owner guard is logged in the "owner guard" bucket
 *   L1 the lists agree: no kept key is cleared by a per-user prefix, no value is listed twice, every family is an
 *      enum value, and the keys ruled per-user or kept are where they were ruled
 */
import { getDefaultStore } from 'jotai';
import { RecoilRoot, useSetRecoilState } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import {
  LocalStorageKeys,
  LOCAL_STORAGE_KEY_FAMILIES,
  KEPT_LOCAL_STORAGE_KEY_FAMILIES,
  LOCAL_STORAGE_KEYS_NOT_PER_USER,
} from 'librechat-data-provider';
import type { LocalStorageKey } from 'librechat-data-provider';
import {
  guardedLocalStorage,
  isListedStorageKey,
  isPerUserStorageKey,
  saveLocalStorageItem,
  setStorageTabAccount,
  resetStorageGuardForTests,
  resetRefusedWriteLogForTests,
} from '~/utils/localStorage';
import {
  createStorageAtom,
  createTabIsolatedAtom,
  jotaiStorageAtomKeys,
} from '~/store/jotai-utils';
import { atomWithLocalStorage, storageAtomKeys } from '~/store/utils';
import { ownTabStorage } from 'test/storageOwner';
import '~/store';
import '~/store/autoScroll';
import '~/store/clockFormat';
import '~/store/fontSize';
import '~/store/showThinking';
import '~/store/smoothStreaming';
import '~/store/weekStart';
import '~/components/Conversations/chatFilters';
import '~/hooks/Agents/workspacePreferences';

const UNLISTED = 'not-a-listed-key';

let warn: jest.SpyInstance;
beforeEach(() => {
  localStorage.clear();
  resetStorageGuardForTests();
  resetRefusedWriteLogForTests();
  ownTabStorage();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  resetStorageGuardForTests();
});

const refusals = () =>
  warn.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.startsWith('localStorage write refused'));

describe('the write helper', () => {
  it('D1 a key on no list is not written by any path, and each path logs it once as an unlisted key', () => {
    const viaHelper = saveLocalStorageItem(UNLISTED as LocalStorageKey, '"x"');
    saveLocalStorageItem(UNLISTED as LocalStorageKey, '"again"');
    guardedLocalStorage.setItem(`${UNLISTED}-library`, '"x"');
    /** Starts with an enum value, but is not one, and the value is not a family. */
    saveLocalStorageItem(`${LocalStorageKeys.LANGUAGE}-${UNLISTED}` as LocalStorageKey, '"x"');
    getDefaultStore().set(createStorageAtom(`${UNLISTED}-jotai` as LocalStorageKey, 0), 1);
    getDefaultStore().set(createTabIsolatedAtom(`${UNLISTED}-tab` as LocalStorageKey, 0), 1);
    const recoilAtom = atomWithLocalStorage(`${UNLISTED}-recoil` as LocalStorageKey, 0);
    const { result } = renderHook(() => useSetRecoilState(recoilAtom), { wrapper: RecoilRoot });
    act(() => result.current(1));

    expect(viaHelper).toBe(false);
    expect(Object.keys(localStorage).filter((key) => key.includes(UNLISTED))).toEqual([]);
    expect(refusals()).toEqual([
      `localStorage write refused [unlisted key]: ${UNLISTED}`,
      `localStorage write refused [unlisted key]: ${UNLISTED}-library`,
      `localStorage write refused [unlisted key]: ${LocalStorageKeys.LANGUAGE}-${UNLISTED}`,
      `localStorage write refused [unlisted key]: ${UNLISTED}-jotai`,
      `localStorage write refused [unlisted key]: ${UNLISTED}-tab`,
      `localStorage write refused [unlisted key]: ${UNLISTED}-recoil`,
    ]);
  });

  it('D1 the type takes no key outside the lists', () => {
    // @ts-expect-error a key on no list is not a LocalStorageKey
    const refused = saveLocalStorageItem('not-in-the-type', '"x"');
    expect(refused).toBe(false);
  });

  it('D2 a key in each family, and a kept library key, is written', () => {
    const keys = [
      ...LOCAL_STORAGE_KEY_FAMILIES.map((family) => `${family}sample` as LocalStorageKey),
      ...LOCAL_STORAGE_KEY_FAMILIES.map((family) => `${family}sample_TIMESTAMP` as LocalStorageKey),
      ...Object.keys(KEPT_LOCAL_STORAGE_KEY_FAMILIES).map(
        (prefix) => `${prefix}sample` as LocalStorageKey,
      ),
    ];
    const written = keys.map((key) => saveLocalStorageItem(key, '"x"'));
    expect(written.every(Boolean)).toBe(true);
    expect(keys.filter((key) => localStorage.getItem(key) == null)).toEqual([]);
    expect(refusals()).toEqual([]);
  });

  it('D3 every storage atom the client makes is under a listed key', () => {
    const keys = [...storageAtomKeys(), ...jotaiStorageAtomKeys()].filter(
      (key) => !key.startsWith(UNLISTED),
    );
    expect(keys.length).toBeGreaterThan(60);
    expect(keys.filter((key) => !isListedStorageKey(key))).toEqual([]);
  });

  it('D4 a per-user save the owner guard refuses is logged in its own bucket', () => {
    setStorageTabAccount({ id: 'another-account' });
    const wrote = saveLocalStorageItem(`${LocalStorageKeys.TEXT_DRAFT}new`, 'x');
    expect(wrote).toBe(false);
    expect(refusals()).toEqual([
      `localStorage write refused [owner guard]: ${LocalStorageKeys.TEXT_DRAFT}new`,
    ]);
  });
});

describe('the key lists', () => {
  const values = Object.values(LocalStorageKeys) as string[];
  const kept = Object.keys(LOCAL_STORAGE_KEYS_NOT_PER_USER);
  const perUser = values.filter((key) => !kept.includes(key));

  it('L1 no kept key is cleared by a per-user prefix, and no value is listed twice', () => {
    expect(kept.filter((key) => perUser.some((prefix) => key.startsWith(prefix)))).toEqual([]);
    expect(
      Object.keys(KEPT_LOCAL_STORAGE_KEY_FAMILIES).filter((prefix) => isPerUserStorageKey(prefix)),
    ).toEqual([]);
    expect(values.filter((value, i) => values.indexOf(value) !== i)).toEqual([]);
  });

  it('L1 every family is an enum value', () => {
    expect(LOCAL_STORAGE_KEY_FAMILIES.filter((family) => !values.includes(family))).toEqual([]);
  });

  it('L1 the keys are per-user or kept as ruled', () => {
    for (const key of [
      LocalStorageKeys.FAVORITES,
      LocalStorageKeys.CODE_WORKSPACE_PREFERENCES,
      LocalStorageKeys.TAB_PRESENCE_,
      LocalStorageKeys.IS_TEMPORARY,
      LocalStorageKeys.DEFAULT_TEMPORARY_CHAT,
      LocalStorageKeys.AUTO_SEND_PROMPTS,
      LocalStorageKeys.ALWAYS_MAKE_PROD,
      LocalStorageKeys.CUSTOM_KEYBOARD_SHORTCUTS,
      LocalStorageKeys.STEER_INTERRUPTS_BY_DEFAULT,
      LocalStorageKeys.ENGINE_STT,
      LocalStorageKeys.ENGINE_TTS,
      LocalStorageKeys.VOICE,
      LocalStorageKeys.STORAGE_OWNER,
    ]) {
      expect([key, isPerUserStorageKey(key)]).toEqual([key, true]);
    }
    for (const key of [
      LocalStorageKeys.SUBMITTED_PASTES,
      LocalStorageKeys.SIDEBAR_WIDTH,
      LocalStorageKeys.LANGUAGE,
      LocalStorageKeys.ACTIVE_PANEL,
      LocalStorageKeys.MS_THEME,
      LocalStorageKeys.CHAT_BADGES,
    ]) {
      expect([key, isPerUserStorageKey(key)]).toEqual([key, false]);
    }
    expect(Object.keys(LocalStorageKeys)).not.toContain('LIVE_TAB_');
    expect(Object.keys(LocalStorageKeys)).not.toContain('SUBMITTED_PASTE_FILE_IDS');
  });
});
