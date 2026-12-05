/**
 * RuntimeBrand against the real ThemeProvider (only the startup config is mocked):
 * the brand applies and clears, and the person's saved light/dark choice survives both.
 */
import { ThemeProvider } from '@librechat/client';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RuntimeBrand from '../RuntimeBrand';

let mockStartupConfig: Record<string, unknown> | undefined;
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: mockStartupConfig }) }));

const accent = () => document.documentElement.style.getPropertyValue('--accent-primary').trim();

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider>
        <RuntimeBrand />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  localStorage.setItem('color-theme', 'dark');
});

describe('RuntimeBrand with the real ThemeProvider', () => {
  it('applies the runtime colors and keeps the saved dark mode', async () => {
    mockStartupConfig = { brandTheme: { 'rgb-accent-primary': '1 2 3' } };
    await act(async () => {
      mount();
    });
    expect(accent()).toBe('1 2 3');
    expect(localStorage.getItem('theme-name')).toBe('brand');
    expect(localStorage.getItem('color-theme')).toBe('dark');
  });

  it('clears a stored brand once the deployment drops it, still keeping dark mode', async () => {
    mockStartupConfig = { brandTheme: { 'rgb-accent-primary': '1 2 3' } };
    let view: ReturnType<typeof mount> | undefined;
    await act(async () => {
      view = mount();
    });
    view?.unmount();

    mockStartupConfig = {};
    await act(async () => {
      mount();
    });
    expect(localStorage.getItem('theme-name')).toBeNull();
    expect(accent()).not.toBe('1 2 3');
    expect(localStorage.getItem('color-theme')).toBe('dark');
  });
});
