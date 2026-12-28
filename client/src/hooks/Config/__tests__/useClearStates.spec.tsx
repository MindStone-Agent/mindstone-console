import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import { LocalStorageKeys } from 'librechat-data-provider';
import useClearStates from '../useClearStates';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <RecoilRoot>{children}</RecoilRoot>
);

const DRAFT = `${LocalStorageKeys.TEXT_DRAFT}conv-1`;
const SETUP = `${LocalStorageKeys.LAST_CONVO_SETUP}_1`;

describe('useClearStates', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(DRAFT, 'ONE-DRAFT');
    localStorage.setItem(SETUP, '{"model":"one"}');
  });

  it('clears the per-user keys in localStorage, as signing out does', async () => {
    const { result } = renderHook(() => useClearStates(), { wrapper });

    await act(async () => {
      await result.current();
    });

    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(localStorage.getItem(SETUP)).toBeNull();
  });

  it('with `storage: false`, resets the in-memory state only', async () => {
    const { result } = renderHook(() => useClearStates(), { wrapper });

    await act(async () => {
      await result.current(undefined, { storage: false });
    });

    expect(localStorage.getItem(DRAFT)).toBe('ONE-DRAFT');
    expect(localStorage.getItem(SETUP)).toBe('{"model":"one"}');
  });
});
