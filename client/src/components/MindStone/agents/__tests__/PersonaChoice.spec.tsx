/**
 * An Admin's persona choice (MindStone-Agent #534 §3.3 step 4): None or a persona, with its skills.
 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { adminOptions } from 'test/agentsFixtures';
import PersonaChoice from '../PersonaChoice';

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

const PERSONAS = adminOptions().personas ?? [];

function Choice({
  scope,
  onPick,
}: {
  scope: 'admin' | 'user';
  onPick?: (id: string | null) => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <PersonaChoice
      scope={scope}
      personas={PERSONAS}
      value={value}
      onChange={(id) => {
        setValue(id);
        onPick?.(id);
      }}
    />
  );
}

describe('PersonaChoice', () => {
  it('None is the default and sends persona null', () => {
    const onPick = jest.fn();
    render(<Choice scope="admin" onPick={onPick} />);
    const select = screen.getByTestId('ms-agent-persona-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0].textContent).toBe('None');
    fireEvent.change(select, { target: { value: 'analyst' } });
    fireEvent.change(select, { target: { value: '' } });
    expect(onPick.mock.calls).toEqual([['analyst'], [null]]);
  });

  it('a persona shows Comes with: its skills', () => {
    render(<Choice scope="admin" />);
    expect(screen.queryByTestId('ms-agent-persona-skills')).toBeNull();
    fireEvent.change(screen.getByTestId('ms-agent-persona-select'), {
      target: { value: 'analyst' },
    });
    expect(screen.queryByTestId('ms-agent-persona-skills')?.textContent).toBe(
      'Comes with: web-search, summarize',
    );
    fireEvent.change(screen.getByTestId('ms-agent-persona-select'), {
      target: { value: 'router' },
    });
    expect(screen.queryByTestId('ms-agent-persona-skills')?.textContent).toBe(
      'Comes with no skills.',
    );
  });

  it('renders nothing in user scope', () => {
    const { container } = render(<Choice scope="user" />);
    expect(container.innerHTML).toBe('');
  });

  it('a persona the options no longer offer shows as "<name> (not available)", not None', () => {
    render(
      <PersonaChoice
        scope="admin"
        personas={PERSONAS}
        current={{ id: 'ghost', name: 'Ghost' }}
        value="ghost"
        onChange={() => undefined}
      />,
    );
    const select = screen.getByTestId('ms-agent-persona-select') as HTMLSelectElement;
    expect(select.value).toBe('ghost');
    expect(select.selectedOptions[0]?.textContent).toBe('Ghost (not available)');
  });
});
