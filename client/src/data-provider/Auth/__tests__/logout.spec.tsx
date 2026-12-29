/**
 * @jest-environment @happy-dom/jest-environment
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLogoutUserMutation } from '../mutations';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, logout: jest.fn(() => Promise.resolve({})) },
  };
});

function wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>{children}</RecoilRoot>
    </QueryClientProvider>
  );
}

describe('signing out', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each([
    ['the setting that makes a saved prompt version the production one', 'alwaysMakeProd', 'false'],
    ['the custom keyboard shortcuts', 'customKeyboardShortcuts', '{"archive":"mod+a"}'],
    ['the default for a message sent during a run', 'steerInterruptsByDefault', 'true'],
    [
      "a tab's live record",
      'librechat-live-tab:tab-one',
      '{"seenAt":1,"attachments":{"0":["file-one"]}}',
    ],
  ])('clears %s', async (_what, key, value) => {
    localStorage.setItem(key, value);
    localStorage.setItem('unrelated-key', 'keep-me');
    const { result } = renderHook(() => useLogoutUserMutation(), { wrapper });

    act(() => {
      result.current.mutate(undefined);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem('unrelated-key')).toBe('keep-me');
  });

  it('keeps the sent-paste ledger, which only ever stops a cleanup from deleting a sent paste', async () => {
    localStorage.setItem('librechat-submitted-paste-file-ids', '{"file-one":1}');
    const { result } = renderHook(() => useLogoutUserMutation(), { wrapper });

    act(() => {
      result.current.mutate(undefined);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(localStorage.getItem('librechat-submitted-paste-file-ids')).toBe('{"file-one":1}');
  });
});
