/**
 * Shell tools for the agent on Settings: reads GET tools/shell; Off and In the sandbox save at once;
 * On the server asks for a second click under the warning; a 403 that names tools.shell asks for advanced
 * settings inline and saves again; In the sandbox can't be picked when the gateway has no sandbox; an
 * install that lost its shell tools on update says so.
 */
import { useState } from 'react';
import { join } from 'path';
import { readFileSync } from 'fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ShellTools, { shellToolsStateOf } from '../ShellTools';
import english from '~/locales/en/translation.json';
import { expectGrantWaits, holdNextGrant } from 'test/advancedGranting';

/** Stable, as the real useLocalize is (a useCallback): a new function each render would re-run every load. */
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key} ${Object.values(values).join(' ')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

type Json = Record<string, unknown>;
let state: Json;
let refuseNext: { status: number; data: Json } | null;
/** When set, a PUT waits for this before answering: the save is in flight until it resolves. */
let holdPut: Promise<void> | null;
const mockGet = jest.fn(async (_url: string) => state);
const mockPut = jest.fn(async (_url: string, body: Json) => {
  if (holdPut) await holdPut;
  if (refuseNext) {
    const refusal = refuseNext;
    refuseNext = null;
    throw { response: refusal };
  }
  state = { ...state, mode: body.mode };
  return state;
});
const mockPost = jest.fn(async (_url: string, _body: Json) => ({ ok: true }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    put: (url: string, body: Json) => mockPut(url, body),
    post: (url: string, body: Json) => mockPost(url, body),
  },
}));

const base = (over: Json = {}): Json => ({
  ok: true,
  mode: 'off',
  tools: [],
  terminalTools: [],
  carryOver: false,
  sandbox: { available: true },
  ...over,
});

beforeEach(() => {
  state = base();
  refuseNext = null;
  holdPut = null;
  mockGet.mockClear();
  mockPut.mockClear();
  mockPost.mockClear();
});

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../ShellTools.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it('keeps only an answer with a known mode', () => {
  expect(shellToolsStateOf({ mode: 'nope' })).toBeNull();
  expect(shellToolsStateOf(null)).toBeNull();
  expect(shellToolsStateOf({ mode: 'custom', tools: ['bash', 7] })?.tools).toEqual(['bash']);
});

it('shows the current mode and puts In the sandbox on at once', async () => {
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_shell_saved_sandbox'),
  );
  expect(mockPut).toHaveBeenCalledWith('/api/mindstone/admin/tools/shell', { mode: 'sandbox' });
  expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeChecked();
});

it('On the server needs a second click under the warning', async () => {
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-server'));
  expect(screen.getByTestId('ms-shell-server-warning')).toHaveTextContent(
    'com_mindstone_shell_server_warning',
  );
  expect(mockPut).not.toHaveBeenCalled();
  // Only the pending choice is checked while the warning shows.
  expect(screen.getByTestId('ms-shell-mode-server')).toBeChecked();
  expect(screen.getByTestId('ms-shell-mode-off')).not.toBeChecked();
  fireEvent.click(screen.getByTestId('ms-shell-server-confirm'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_shell_saved_server'),
  );
  expect(mockPut).toHaveBeenCalledWith('/api/mindstone/admin/tools/shell', { mode: 'server' });
  expect(screen.queryByTestId('ms-shell-server-warning')).toBeNull();
});

it('a refusal for advanced settings asks inline, then saves again', async () => {
  refuseNext = {
    status: 403,
    data: {
      ok: false,
      error: 'changing shell tools needs the advanced-settings permission',
      errors: [{ path: 'tools.shell', error: 'needs the advanced-settings permission' }],
    },
  };
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  await waitFor(() => expect(screen.getByTestId('ms-shell-tools-advanced')).toBeInTheDocument());
  expect(screen.getByRole('alert', { hidden: false })).toBeTruthy();
  const phrase = screen.getByLabelText('com_mindstone_confirmation');
  fireEvent.change(phrase, { target: { value: 'enable advanced settings' } });
  fireEvent.click(screen.getByText('com_mindstone_turn_on_and_save'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_shell_saved_sandbox'),
  );
  expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/permissions/advanced', {
    enabled: true,
    confirm: 'enable advanced settings',
  });
  expect(mockPut).toHaveBeenCalledTimes(2);
});

it('while the retry grant runs, Turn on and Cancel say why they wait', async () => {
  refuseNext = {
    status: 403,
    data: {
      ok: false,
      error: 'changing shell tools needs the advanced-settings permission',
      errors: [{ path: 'tools.shell', error: 'needs the advanced-settings permission' }],
    },
  };
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  const panel = await screen.findByTestId('ms-shell-tools-advanced');
  fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
    target: { value: 'enable advanced settings' },
  });
  const held = holdNextGrant(mockPost);
  fireEvent.click(screen.getByText('com_mindstone_turn_on_and_save'));
  expectGrantWaits(
    panel,
    'com_mindstone_turn_on_and_save',
    'com_mindstone_cancel',
    'com_mindstone_advanced_turning_on',
  );
  await held.release();
});

it('In the sandbox is not offered when the gateway has no sandbox', async () => {
  state = base({ sandbox: { available: false, reason: 'this install has no sandbox' } });
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeDisabled());
  expect(screen.getByText(/this install has no sandbox/)).toBeInTheDocument();
});

it('an install that lost its shell tools on update says so, without changing anything', async () => {
  state = base({ carryOver: true, terminalTools: ['read', 'bash'] });
  render(<ShellTools />);
  await waitFor(() =>
    expect(screen.getByTestId('ms-shell-tools-carry-over')).toHaveTextContent('read, bash'),
  );
  expect(mockPut).not.toHaveBeenCalled();
});

it('a partial list set by hand reads as custom', async () => {
  state = base({ mode: 'custom', tools: ['bash'] });
  render(<ShellTools />);
  await waitFor(() =>
    expect(screen.getByTestId('ms-shell-tools-custom')).toHaveTextContent('bash'),
  );
  for (const mode of ['off', 'sandbox', 'server'])
    expect(screen.getByTestId(`ms-shell-mode-${mode}`)).not.toBeChecked();
});

it('picking the mode that is already set sends nothing', async () => {
  state = base({ mode: 'sandbox' });
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  expect(mockPut).not.toHaveBeenCalled();
});

it('the clicked choice shows checked at once, while its save is in flight', async () => {
  let release: () => void = () => undefined;
  holdPut = new Promise<void>((resolve) => {
    release = resolve;
  });
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  // The PUT hasn't answered yet: the click has landed anyway.
  expect(mockPut).toHaveBeenCalledWith('/api/mindstone/admin/tools/shell', { mode: 'sandbox' });
  expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeChecked();
  expect(screen.getByTestId('ms-shell-mode-off')).not.toBeChecked();
  release();
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_shell_saved_sandbox'),
  );
  expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeChecked();
});

it('a refused save puts the radios back to the saved setting, then asks for advanced settings', async () => {
  let release: () => void = () => undefined;
  holdPut = new Promise<void>((resolve) => {
    release = resolve;
  });
  refuseNext = {
    status: 403,
    data: {
      ok: false,
      error: 'changing shell tools needs the advanced-settings permission',
      errors: [{ path: 'tools.shell', error: 'needs the advanced-settings permission' }],
    },
  };
  render(<ShellTools />);
  await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
  fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
  expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeChecked();
  // The PUT is sent before the prompt appears.
  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('ms-shell-tools-advanced')).toBeNull();
  release();
  await waitFor(() => expect(screen.getByTestId('ms-shell-tools-advanced')).toBeInTheDocument());
  expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked();
  expect(screen.getByTestId('ms-shell-mode-sandbox')).not.toBeChecked();
});

describe('locked while advanced settings are off (#178)', () => {
  it('shows the radios disabled, with the reason tied to them, and sends nothing', async () => {
    render(<ShellTools advanced={false} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    const reason = screen.getByText('com_mindstone_shell_locked');
    expect(reason.id).toBeTruthy();
    const group = screen.getByTestId('ms-shell-modes');
    expect(group).toBeDisabled();
    expect(group).toHaveAttribute('aria-describedby', reason.id);
    for (const mode of ['off', 'sandbox', 'server']) {
      const radio = screen.getByTestId(`ms-shell-mode-${mode}`);
      expect(radio).toBeDisabled();
      // A screen reader hears why on the radio itself.
      expect(radio).toHaveAccessibleDescription('com_mindstone_shell_locked');
    }
    // The current setting says so in words, at full strength, while the locked radios are dimmed.
    expect(screen.getByTestId('ms-shell-option-off')).toContainElement(
      screen.getByTestId('ms-shell-current'),
    );
    expect(screen.getAllByTestId('ms-shell-current')).toHaveLength(1);
    // One piece: it moves to the next line whole rather than splitting its outline.
    expect(screen.getByTestId('ms-shell-current')).toHaveClass('inline-block', 'whitespace-nowrap');
    // The unlock button is a finger's target at phone width.
    expect(screen.getByTestId('ms-shell-tools-unlock')).toHaveClass('min-h-11', 'sm:min-h-0');
    // Locked looks disabled, the standard way (WCAG exempts an inactive control from contrast): aria-disabled, a
    // not-allowed cursor, and a panel with the locked note's edge and background; every radio, name and
    // explanation at half strength, the same in both themes. The "Current setting" chip stays at full strength.
    expect(group).toHaveAttribute('aria-disabled', 'true');
    expect(group).toHaveClass(
      'cursor-not-allowed',
      'rounded',
      'border',
      'border-border-light',
      'bg-surface-secondary',
    );
    const note = screen.getByTestId('ms-shell-tools-locked');
    for (const c of ['rounded', 'border', 'border-border-light', 'bg-surface-secondary'])
      expect(note).toHaveClass(c);
    for (const mode of ['off', 'sandbox', 'server']) {
      const option = screen.getByTestId(`ms-shell-option-${mode}`);
      expect(option).toHaveClass('cursor-not-allowed');
      const input = screen.getByTestId(`ms-shell-mode-${mode}`);
      expect(input).toHaveClass('appearance-none', 'opacity-50', 'cursor-not-allowed');
      expect(input).not.toHaveClass('cursor-pointer');
      // The gap between the chosen ring and dot is the locked group's surface, not the card's.
      expect(input.className).toContain(
        'checked:shadow-[inset_0_0_0_2px_rgb(var(--surface-secondary))]',
      );
      expect(input.className).not.toContain('--surface-primary))]');
      expect(option.querySelector('.font-medium')).toHaveClass('opacity-50');
      expect(option.querySelector('span.block')).toHaveClass('opacity-50');
    }
    const chip = screen.getByTestId('ms-shell-current');
    expect(chip).toHaveClass('text-text-primary');
    for (let el: HTMLElement | null = chip; el && el !== group; el = el.parentElement)
      expect(el.className).not.toMatch(/opacity/);
    // The hint doesn't repeat what the locked note says.
    expect(screen.getByText('com_mindstone_shell_hint_locked')).toBeInTheDocument();
    expect(screen.queryByText('com_mindstone_shell_hint')).toBeNull();
    fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
    expect(mockPut).not.toHaveBeenCalled();
  });

  it('turns advanced settings on in place, from a control the keyboard reaches, then unlocks', async () => {
    const onUnlocked = jest.fn();
    const { rerender } = render(<ShellTools advanced={false} onUnlocked={onUnlocked} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    const unlock = screen.getByRole('button', { name: 'com_mindstone_shell_unlock' });
    // Outside the disabled group, so it stays enabled and focusable.
    expect(unlock).toBeEnabled();
    expect(unlock.closest('fieldset')).toBeNull();
    unlock.focus();
    expect(unlock).toHaveFocus();
    fireEvent.click(unlock);
    const form = screen.getByTestId('ms-shell-tools-unlock-form');
    expect(form).toHaveTextContent('com_mindstone_shell_unlock_hint enable advanced settings');
    fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_turn_on' }));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/permissions/advanced', {
      enabled: true,
      confirm: 'enable advanced settings',
    });
    // Turning them on saves no mode by itself.
    expect(mockPut).not.toHaveBeenCalled();
    // The page reads its permissions again and passes them down: the radios work.
    rerender(<ShellTools advanced={true} onUnlocked={onUnlocked} />);
    expect(screen.queryByTestId('ms-shell-tools-locked')).toBeNull();
    expect(screen.getByTestId('ms-shell-mode-sandbox')).toBeEnabled();
    expect(screen.getByTestId('ms-shell-mode-sandbox')).not.toHaveAttribute('aria-describedby');
    fireEvent.click(screen.getByTestId('ms-shell-mode-sandbox'));
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone/admin/tools/shell', { mode: 'sandbox' }),
    );
  });

  it('with advanced settings on, nothing is locked', async () => {
    render(<ShellTools advanced={true} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    // Unlocked, nothing in the group is dimmed and the radios take the pointer.
    expect(screen.getByTestId('ms-shell-modes').innerHTML).not.toMatch(
      /opacity|cursor-not-allowed/,
    );
    expect(screen.getByTestId('ms-shell-modes')).not.toHaveClass('border');
    expect(screen.getByTestId('ms-shell-mode-off')).toHaveClass('cursor-pointer');
    expect(screen.queryByTestId('ms-shell-tools-locked')).toBeNull();
    expect(screen.getByTestId('ms-shell-modes')).toBeEnabled();
    expect(screen.getByTestId('ms-shell-modes')).not.toHaveAttribute('aria-disabled');
    expect(screen.getByTestId('ms-shell-mode-off')).toHaveClass(
      'border-border-heavy',
      'checked:bg-text-primary',
    );
    expect(screen.queryByTestId('ms-shell-current')).toBeNull();
  });

  it('centres each radio on the first line of its label', async () => {
    render(<ShellTools advanced={true} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    for (const mode of ['off', 'sandbox', 'server']) {
      // A box as tall as the label's line (text-sm: 20 px), centring the radio in it.
      expect(screen.getByTestId(`ms-shell-mode-${mode}`).parentElement).toHaveClass(
        'flex',
        'h-5',
        'items-center',
      );
    }
  });
});

describe('keyboard focus through the in-place unlock (#178)', () => {
  /** The page around the card: its permissions, read again once the card turns them on. */
  function Host({ gate }: { gate: Promise<void> }) {
    const [advanced, setAdvanced] = useState(false);
    return (
      <ShellTools
        advanced={advanced}
        onUnlocked={async () => {
          await gate;
          setAdvanced(true);
        }}
      />
    );
  }

  it('opening focuses the phrase; Cancel puts focus back on the button', async () => {
    render(<ShellTools advanced={false} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    const unlock = screen.getByTestId('ms-shell-tools-unlock');
    unlock.focus();
    fireEvent.click(unlock);
    expect(document.activeElement).toBe(screen.getByLabelText('com_mindstone_confirmation'));
    // The button stays mounted, hidden, and says its prompt is open.
    expect(unlock).toHaveAttribute('hidden');
    expect(unlock).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(unlock));
    expect(unlock).not.toHaveAttribute('hidden');
    expect(unlock).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('after Turn on, the locked note never comes back while the page reloads, and focus lands on the current mode', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    render(<Host gate={gate} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-tools-unlock'));
    fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_turn_on' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    // Granted, the page still reading: the prompt stays (busy), and the unlock button doesn't flash back.
    expect(screen.getByTestId('ms-shell-tools-unlock-form')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_mindstone_shell_unlock' })).toBeNull();
    expect(screen.getByRole('button', { name: 'com_mindstone_turn_on' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByTestId('ms-shell-tools-locked')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('ms-shell-mode-off')),
    );
  });

  it('while the unlock grant runs, Turn on and Cancel say why they wait', async () => {
    render(<ShellTools advanced={false} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-tools-unlock'));
    const form = screen.getByTestId('ms-shell-tools-unlock-form');
    fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    const held = holdNextGrant(mockPost);
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_turn_on' }));
    expectGrantWaits(
      form,
      'com_mindstone_turn_on',
      'com_mindstone_cancel',
      'com_mindstone_advanced_turning_on',
    );
    await held.release();
  });

  it('when the page still reads them off after the grant, focus goes back to the button', async () => {
    const onUnlocked = jest.fn(async () => undefined);
    render(<ShellTools advanced={false} onUnlocked={onUnlocked} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-tools-unlock'));
    fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_turn_on' }));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalled());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('ms-shell-tools-unlock')),
    );
  });
});

describe('when the lock lifts elsewhere with the prompt open (#178)', () => {
  it('the prompt closes for good: turned off again later, it stays closed and focus stays put', async () => {
    const { rerender } = render(
      <>
        <button type="button" data-testid="advanced-card" />
        <ShellTools advanced={false} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-tools-unlock'));
    expect(screen.getByTestId('ms-shell-tools-unlock-form')).toBeInTheDocument();
    // Turned on from the Advanced card instead of the prompt.
    const advancedCard = screen.getByTestId('advanced-card');
    advancedCard.focus();
    rerender(
      <>
        <button type="button" data-testid="advanced-card" />
        <ShellTools advanced={true} />
      </>,
    );
    await waitFor(() => expect(screen.queryByTestId('ms-shell-tools-unlock-form')).toBeNull());
    // Then turned off again from it.
    rerender(
      <>
        <button type="button" data-testid="advanced-card" />
        <ShellTools advanced={false} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('ms-shell-tools-locked')).toBeInTheDocument());
    expect(screen.queryByTestId('ms-shell-tools-unlock-form')).toBeNull();
    expect(screen.getByTestId('ms-shell-tools-unlock')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('ms-shell-tools-unlock')).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(screen.getByTestId('advanced-card'));
  });
});

describe("when the lock lifts elsewhere while the card's own grant is in flight (#178)", () => {
  it('focus still lands on the current mode, and relocking later leaves focus where it is', async () => {
    let lift!: (on: boolean) => void;
    function Host() {
      const [advanced, setAdvanced] = useState(false);
      lift = setAdvanced;
      return (
        <>
          <button type="button" data-testid="advanced-card" />
          <ShellTools advanced={advanced} onUnlocked={async () => setAdvanced(true)} />
        </>
      );
    }
    let answer!: () => void;
    mockPost.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => (answer = () => resolve({ ok: true }))),
    );
    render(<Host />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-tools-unlock'));
    fireEvent.change(screen.getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_turn_on' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    // Another reload on the page reads advanced settings on before the grant answers.
    act(() => lift(true));
    await waitFor(() => expect(screen.queryByTestId('ms-shell-tools-locked')).toBeNull());
    answer();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('ms-shell-mode-off')),
    );
    // Later, turned off from the Advanced card: focus stays there.
    const advancedCard = screen.getByTestId('advanced-card');
    advancedCard.focus();
    act(() => lift(false));
    await waitFor(() => expect(screen.getByTestId('ms-shell-tools-locked')).toBeInTheDocument());
    expect(document.activeElement).toBe(advancedCard);
  });
});

describe('when the lock engages mid-change (#178)', () => {
  it('closes the On the server warning and marks the saved mode, not the one in flight', async () => {
    const { rerender } = render(<ShellTools advanced={true} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-mode-server'));
    expect(screen.getByTestId('ms-shell-server-warning')).toBeInTheDocument();
    // Advanced settings turned off elsewhere on the page.
    rerender(<ShellTools advanced={false} />);
    await waitFor(() => expect(screen.queryByTestId('ms-shell-server-warning')).toBeNull());
    expect(screen.getByTestId('ms-shell-option-off')).toContainElement(
      screen.getByTestId('ms-shell-current'),
    );
    expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked();
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("the warning's confirm can't send a change while locked", async () => {
    // Opened while unlocked, then locked within the same render: the confirm is disabled before any effect.
    const { rerender } = render(<ShellTools advanced={true} />);
    await waitFor(() => expect(screen.getByTestId('ms-shell-mode-off')).toBeChecked());
    fireEvent.click(screen.getByTestId('ms-shell-mode-server'));
    const confirm = screen.getByTestId('ms-shell-server-confirm');
    expect(confirm).toBeEnabled();
    rerender(<ShellTools advanced={false} />);
    expect(screen.queryByTestId('ms-shell-server-confirm')).toBeNull();
    expect(mockPut).not.toHaveBeenCalled();
  });
});
