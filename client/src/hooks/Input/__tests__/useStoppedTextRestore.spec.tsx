import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { renderHook, waitFor } from '@testing-library/react';
import useStoppedTextRestore from '../useStoppedTextRestore';
import store from '~/store';

/** #100: an early abort's stopped text goes back in the live composer only while it is empty. */
describe('useStoppedTextRestore', () => {
  function setup(composerValue: string) {
    const textarea = document.createElement('textarea');
    textarea.value = composerValue;
    const textAreaRef = { current: textarea };
    const setValue = jest.fn();
    const observed: { pending?: string } = {};
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <RecoilRoot
        initializeState={({ set }) =>
          set(store.stoppedComposerTextByConvoId('convo-1'), 'Write three sentences about tides.')
        }
      >
        {children}
      </RecoilRoot>
    );
    renderHook(
      () => {
        useStoppedTextRestore({ conversationId: 'convo-1', textAreaRef, setValue });
        observed.pending = useRecoilValue(store.stoppedComposerTextByConvoId('convo-1'));
      },
      { wrapper },
    );
    return { setValue, observed };
  }

  it('puts the stopped text in an empty composer, once', async () => {
    const { setValue, observed } = setup('');
    await waitFor(() => expect(observed.pending).toBeUndefined());
    expect(setValue).toHaveBeenCalledTimes(1);
    expect(setValue).toHaveBeenCalledWith('text', 'Write three sentences about tides.', {
      shouldDirty: true,
      shouldValidate: true,
    });
  });

  it('leaves a composer the user has typed in alone', async () => {
    const { setValue, observed } = setup('half typed');
    await waitFor(() => expect(observed.pending).toBeUndefined());
    expect(setValue).not.toHaveBeenCalled();
  });
});
