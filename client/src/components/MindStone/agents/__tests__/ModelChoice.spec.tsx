/**
 * The New agent form's model choice (MindStone-Agent #534 §3.3 step 3, #417): the offered models
 * only, by provider, with their size in pages, whether they read images, and the permanence note.
 */
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import type { AgentOptions } from '../types';
import { ADMIN_MODEL_NOTE, adminOptions, USER_MODEL_NOTE, userOptions } from 'test/agentsFixtures';
import ModelChoice, { initialModel } from '../ModelChoice';

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

function Choice({ options }: { options: AgentOptions }) {
  const [value, setValue] = useState(() => initialModel(options));
  return <ModelChoice options={options} value={value} onChange={setValue} />;
}

describe('ModelChoice', () => {
  it('groups by provider', () => {
    render(<Choice options={adminOptions()} />);
    const values = (name: string) => {
      const group = screen.queryByRole('group', { name });
      return group
        ? within(group)
            .getAllByRole('radio')
            .map((radio) => radio.getAttribute('value'))
        : null;
    };
    expect(values('ollama')).toEqual(['ollama/qwen3:14b', 'ollama/llava:7b']);
    expect(values('openai')).toEqual(['openai/gpt-5-mini']);
  });

  it('shows pages, reads images and size unknown', () => {
    render(<Choice options={adminOptions()} />);
    expect(screen.getByTestId('ms-agent-model-facts-ollama/qwen3:14b').textContent).toBe(
      'holds about 63 pages of conversation',
    );
    expect(screen.getByTestId('ms-agent-model-facts-openai/gpt-5-mini').textContent).toBe(
      'holds about 615 pages of conversation, reads images',
    );
    expect(screen.getByTestId('ms-agent-model-facts-ollama/llava:7b').textContent).toBe(
      'size unknown, reads images',
    );
  });

  it('selects defaultModelForNew', () => {
    render(<Choice options={adminOptions()} />);
    expect(screen.getByRole('radio', { name: /GPT-5 mini/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Qwen3 14B/ })).not.toBeChecked();
    expect(initialModel(adminOptions({ defaultModelForNew: 'gone/model' }))).toBe(
      'ollama/qwen3:14b',
    );
    expect(initialModel(adminOptions({ models: [] }))).toBe('');
  });

  it('lists only options.models (a model in the agents list but not in options is absent)', () => {
    render(<Choice options={adminOptions()} />);
    expect(
      screen
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value'))
        .sort(),
    ).toEqual(
      adminOptions()
        .models.map((model) => model.id)
        .sort(),
    );
    expect(screen.queryByDisplayValue('anthropic/claude-x')).toBeNull();
  });

  it("the permanence note shows in both scopes, with each scope's text", () => {
    const admin = render(<Choice options={adminOptions()} />);
    expect(screen.getByTestId('ms-agent-model-note').textContent).toBe(ADMIN_MODEL_NOTE);
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.getAttribute('aria-describedby')).toContain(
        screen.getByTestId('ms-agent-model-note').id,
      );
    }
    admin.unmount();
    render(<Choice options={userOptions()} />);
    expect(screen.queryByTestId('ms-agent-model-note')?.textContent).toBe(USER_MODEL_NOTE);
    // The User options carry no pages yet: the size says it isn't known rather than guessing.
    expect(screen.getByTestId('ms-agent-model-facts-ollama/qwen3:14b').textContent).toBe(
      'size unknown',
    );
  });
});
