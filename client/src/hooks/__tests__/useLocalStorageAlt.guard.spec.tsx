/**
 * A pin kept through `useLocalStorageAlt` when the write guard refuses the save (console #268).
 *
 *   U1 a skipped save sends no storage event and logs nothing
 *   U1 a save that lands sends one storage event (control)
 */
import { renderHook, act } from '@testing-library/react';
import { LocalStorageKeys } from 'librechat-data-provider';
import { resetStorageGuardForTests } from '~/utils/localStorage';
import useLocalStorageAlt from '../useLocalStorageAlt';
import { ownTabStorage } from 'test/storageOwner';

const PIN_KEY = `${LocalStorageKeys.LAST_CODE_TOGGLE_}pinned`;

let events: string[] = [];
const onStorage = (event: StorageEvent) => {
  events.push(String(event.key));
};

beforeEach(() => {
  localStorage.clear();
  events = [];
  window.addEventListener('storage', onStorage);
});

afterEach(() => {
  resetStorageGuardForTests();
  window.removeEventListener('storage', onStorage);
  localStorage.clear();
});

describe('useLocalStorageAlt with the write guard (console #268)', () => {
  it('U1 a skipped save sends no storage event and logs nothing', () => {
    // No owner of the browser's per-user data is written, so this tab's per-user saves are refused.
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = renderHook(() => useLocalStorageAlt<boolean>(PIN_KEY, false));
    act(() => {
      result.current[1](true);
    });
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem(PIN_KEY)).toBeNull();
    expect(events).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('U1 a save that lands sends one storage event (control)', () => {
    ownTabStorage();
    const { result } = renderHook(() => useLocalStorageAlt<boolean>(PIN_KEY, false));
    act(() => {
      result.current[1](true);
    });
    expect(localStorage.getItem(PIN_KEY)).toBe('true');
    expect(events).toEqual([PIN_KEY]);
  });
});
