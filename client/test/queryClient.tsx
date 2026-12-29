import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';

/** A query client of the test's own, so no read is cached from one test to the next. */
export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: Infinity } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
}

/** Renders inside a QueryClientProvider of the test's own (or the one given). */
export function renderWithQueryClient(
  ui: ReactElement,
  options: Omit<RenderOptions, 'wrapper'> & { client?: QueryClient } = {},
) {
  const { client = testQueryClient(), ...rest } = options;
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return { client, ...render(ui, { wrapper: Wrapper, ...rest }) };
}
