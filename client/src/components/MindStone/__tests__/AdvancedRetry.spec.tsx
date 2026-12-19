/**
 * The advanced-settings prompt every page shares: while its grant runs, Turn on and Cancel are
 * disabled and say so; a page's own reason shows only while the page holds the prompt back.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdvancedRetry from '../AdvancedRetry';
import { describedBy, expectGrantWaits, holdNextGrant } from 'test/advancedGranting';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));
const mockPost = jest.fn(async () => ({ ok: true }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { post: (url: string, body: unknown) => (mockPost as jest.Mock)(url, body) },
}));

function renderPrompt(props: Partial<React.ComponentProps<typeof AdvancedRetry>> = {}) {
  render(
    <AdvancedRetry
      testId="prompt"
      text="Needs it"
      buttonLabel="Turn on now"
      onGranted={async () => undefined}
      onCancel={() => undefined}
      {...props}
    />,
  );
  return screen.getByTestId('prompt');
}

const confirm = () =>
  fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
    target: { value: 'enable advanced settings' },
  });

beforeEach(() => mockPost.mockClear());

it('while the grant runs, Turn on and Cancel say it is turning on, then the prompt answers again', async () => {
  const held = holdNextGrant(mockPost);
  const prompt = renderPrompt();
  confirm();
  fireEvent.click(screen.getByRole('button', { name: 'Turn on now' }));
  expectGrantWaits(
    prompt,
    'Turn on now',
    'com_mindstone_cancel',
    'com_mindstone_advanced_turning_on',
  );
  await held.release();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_mindstone_cancel' })).toBeEnabled(),
  );
  expect(describedBy(screen.getByRole('button', { name: 'com_mindstone_cancel' }))).toBe('');
});

it("the page's own reason shows while the page holds the prompt back, and the grant's reason wins while it runs", async () => {
  const held = holdNextGrant(mockPost);
  const view = render(
    <AdvancedRetry
      testId="prompt"
      text="Needs it"
      buttonLabel="Turn on now"
      disabled
      disabledReason="Waiting for the save."
      onGranted={async () => undefined}
      onCancel={() => undefined}
    />,
  );
  const cancel = screen.getByRole('button', { name: 'com_mindstone_cancel' });
  expect([cancel.hasAttribute('disabled'), describedBy(cancel)]).toEqual([
    true,
    'Waiting for the save.',
  ]);
  view.rerender(
    <AdvancedRetry
      testId="prompt"
      text="Needs it"
      buttonLabel="Turn on now"
      disabledReason="Waiting for the save."
      onGranted={async () => undefined}
      onCancel={() => undefined}
    />,
  );
  expect(describedBy(screen.getByRole('button', { name: 'com_mindstone_cancel' }))).toBe('');
  confirm();
  fireEvent.click(screen.getByRole('button', { name: 'Turn on now' }));
  expectGrantWaits(
    screen.getByTestId('prompt'),
    'Turn on now',
    'com_mindstone_cancel',
    'com_mindstone_advanced_turning_on',
  );
  await held.release();
});
