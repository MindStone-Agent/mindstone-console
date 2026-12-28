import React from 'react';
import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import Settings from '../Assistants';

/** Keep this unit spec independent of query providers: the real localizer text, no assistants listed. */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) =>
    (jest.requireActual('~/locales/en/translation.json') as Record<string, string>)[key] ?? key,
  useDebouncedInput: jest.requireActual('~/hooks/Conversations/useDebouncedInput').default,
  useAssistantListMap: () => ({}),
}));

const PRESET_PREFIX = 'PRESET-PREFIX';
const PRESET_INSTRUCTIONS = 'PRESET-INSTRUCTIONS';

describe.each([EModelEndpoint.assistants, EModelEndpoint.azureAssistants])(
  'Assistants preset settings on %s: a preset sets no run instructions',
  (endpoint) => {
    function renderSettings(readonly: boolean) {
      const conversation = {
        conversationId: 'convo-1',
        endpoint,
        model: 'gpt-4o-mini',
        assistant_id: '',
        promptPrefix: PRESET_PREFIX,
        instructions: PRESET_INSTRUCTIONS,
      } as unknown as TConversation;
      return render(
        <Settings
          conversation={conversation}
          setOption={jest.fn(() => jest.fn())}
          models={['gpt-4o-mini']}
          readonly={readonly}
        />,
      );
    }

    it.each([
      ['editable', false],
      ['read-only', true],
    ])(
      'shows no instructions field, even for a preset that has instructions (%s)',
      (_mode, readonly) => {
        const { container } = renderSettings(readonly);

        const fields = Array.from(container.querySelectorAll('textarea, input[type="text"]'));
        expect(fields.map((field) => field.id)).toEqual(['promptPrefix']);
        expect(container.querySelector('#instructions')).toBeNull();
        expect(screen.queryByDisplayValue(PRESET_INSTRUCTIONS)).toBeNull();
        expect(screen.queryByText(/Override Instructions/)).toBeNull();
        expect(container.textContent ?? '').not.toContain(PRESET_INSTRUCTIONS);
      },
    );

    it("keeps the preset's additional instructions field", () => {
      renderSettings(false);

      expect(screen.getByDisplayValue(PRESET_PREFIX)).toHaveAttribute('id', 'promptPrefix');
    });
  },
);
