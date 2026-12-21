/**
 * An agent's model once it exists (MindStone-Agent #417, Q19, Q21): read-only, always with why it
 * stays fixed; Change model for an Admin only.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { adminAgent, USER_MODEL_FIXED_TEXT } from 'test/agentsFixtures';
import ModelLockedNote from '../ModelLockedNote';

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

const ADMIN_FIXED =
  "This agent's model was chosen when it was created and stays fixed, so its memory window and behavior stay consistent. As an Admin, you can change it with Change model.";

describe('ModelLockedNote', () => {
  it('always shows the explanation', () => {
    for (const scope of ['admin', 'user'] as const) {
      for (const onChangeModel of [undefined, () => undefined]) {
        const view = render(
          <ModelLockedNote
            scope={scope}
            model={adminAgent().model}
            onChangeModel={onChangeModel}
          />,
        );
        expect(screen.getByTestId('ms-agent-model-locked-model').textContent).toBe(
          'ollama/qwen3:14b, about 63 pages',
        );
        expect(screen.getByTestId('ms-agent-model-locked-why').textContent).toBe(
          scope === 'admin' ? ADMIN_FIXED : USER_MODEL_FIXED_TEXT,
        );
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('radio')).toBeNull();
        view.unmount();
      }
    }
  });

  it('Admin: Change model button; user: none', () => {
    const onChangeModel = jest.fn();
    const admin = render(
      <ModelLockedNote scope="admin" model={adminAgent().model} onChangeModel={onChangeModel} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change model' }));
    expect(onChangeModel).toHaveBeenCalledTimes(1);
    admin.unmount();
    render(
      <ModelLockedNote scope="user" model={adminAgent().model} onChangeModel={onChangeModel} />,
    );
    expect(screen.queryByRole('button', { name: 'Change model' })).toBeNull();
  });

  it("user text is #558's MODEL_FIXED_TEXT word for word", () => {
    render(<ModelLockedNote scope="user" model={{ id: null, provider: null }} />);
    expect(screen.getByTestId('ms-agent-model-locked-why').textContent).toBe(USER_MODEL_FIXED_TEXT);
    expect(screen.getByTestId('ms-agent-model-locked-model').textContent).toBe('No model set');
  });

  it('a model no longer allowed shows the removed-model note, beside Change model', () => {
    const onChangeModel = jest.fn();
    const removed = render(
      <ModelLockedNote
        scope="admin"
        model={{ ...adminAgent().model, allowed: false }}
        onChangeModel={onChangeModel}
      />,
    );
    expect(screen.queryByTestId('ms-agent-model-locked-removed')?.textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect(screen.getByRole('status').textContent).toBe(
      screen.getByTestId('ms-agent-model-locked-removed').textContent,
    );
    expect(screen.queryByRole('button', { name: 'Change model' })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change model' }));
    expect(onChangeModel).toHaveBeenCalledTimes(1);
    removed.unmount();
    render(
      <ModelLockedNote scope="admin" model={adminAgent().model} onChangeModel={onChangeModel} />,
    );
    expect(screen.queryByTestId('ms-agent-model-locked-removed')).toBeNull();
  });
});
