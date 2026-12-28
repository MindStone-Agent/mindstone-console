import { act, within } from '@testing-library/react';

/**
 * Holds the next POST of the advanced-settings grant open until `release()`, so a page can be read
 * while the grant runs. `post` is the spec's own `request.post` mock.
 */
export function holdNextGrant(post: jest.Mock): { release: () => Promise<void> } {
  let resolve: (value: unknown) => void = () => undefined;
  post.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  return { release: () => act(async () => resolve({ ok: true })) };
}

/** The text an element's aria-describedby points at. */
export function describedBy(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** While the grant runs, the prompt's Turn on and Cancel are disabled and say why. */
export function expectGrantWaits(
  prompt: HTMLElement,
  turnOnName: string,
  cancelName: string,
  reason: string,
): void {
  for (const name of [turnOnName, cancelName]) {
    const button = within(prompt).getByRole('button', { name }) as HTMLButtonElement;
    expect([name, button.disabled, describedBy(button)]).toEqual([name, true, reason]);
  }
}
