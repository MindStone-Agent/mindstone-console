/**
 * Who can use an Admin's agent (MindStone-Agent #534 §3.3 step 5): Admins only by default, Everyone
 * with advanced settings, Chosen Users not yet (with why), and the default agent fixed.
 */
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import type { AccessValue } from '../AccessChoice';
import AccessChoice from '../AccessChoice';

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

function Choice({ start = 'admins' as AccessValue }) {
  const [value, setValue] = useState<AccessValue>(start);
  return <AccessChoice scope="admin" value={value} onChange={setValue} />;
}

function describedText(element: HTMLElement): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

describe('AccessChoice', () => {
  it('Admins only is the default', () => {
    render(<Choice />);
    expect(screen.getByTestId('ms-agent-access-admins')).toBeChecked();
    expect(screen.getByTestId('ms-agent-access-everyone')).not.toBeChecked();
    expect(describedText(screen.getByTestId('ms-agent-access-everyone'))).toBe(
      'Needs advanced settings.',
    );
  });

  it('Chosen Users is disabled with its reason', () => {
    render(<Choice />);
    const chosen = screen.getByTestId('ms-agent-access-chosen');
    expect(chosen).toBeDisabled();
    expect(describedText(chosen)).toBe('Arrives with user permissions.');
  });

  it("default's access is read-only with its reason (Everyone, always)", () => {
    render(<Choice start="always" />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByTestId('ms-agent-access-fixed').textContent).toBe('Everyone (always)');
    expect(screen.getByTestId('ms-agent-access-fixed-why').textContent).toBe(
      "The default agent is always open to everyone, so this can't change.",
    );
  });

  it('renders nothing in user scope', () => {
    const { container } = render(
      <AccessChoice scope="user" value="admins" onChange={() => undefined} />,
    );
    expect(container.innerHTML).toBe('');
  });
});
