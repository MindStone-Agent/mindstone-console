/**
 * New agent, from the chat's agent picker (console #250): the agent form in the Admin scope, create
 * mode, in a dialog. It is the same form as the New agent page, not a second one.
 *
 * - Only a 201 closes it: `onCreated` gets the agent as the gateway answered, once the names and
 *   models have been read again. A refusal keeps it open with the sentence under its field.
 * - Cancel and Escape close it and send nothing.
 * - While a save runs, and until the reads it starts again have answered, it can't be dismissed:
 *   Cancel waits (the form's own rule), and Escape and a click outside do nothing. A save then
 *   never answers for a dialog that was closed or opened again.
 * - When the install can't make an agent (`canCreate: false`), the form shows the gateway's reason
 *   beside Save.
 *
 * The picker's menu closes when New agent is chosen, so its host keeps this dialog outside the menu,
 * and says where focus goes when it closes (`onCloseAutoFocus`): the row that opened it is gone.
 */
import { useRef } from 'react';
import { OGDialog, OGDialogContent, OGDialogTitle } from '@librechat/client';
import type { AnyAgentView } from './types';
import { useLocalize } from '~/hooks';
import AgentForm from './AgentForm';

export type NewAgentDialogProps = {
  onClose: () => void;
  onCreated: (agent: AnyAgentView) => void;
  /** Where focus goes when the dialog closes; call `preventDefault` to place it yourself. */
  onCloseAutoFocus?: (event: Event) => void;
};

export default function NewAgentDialog({
  onClose,
  onCreated,
  onCloseAutoFocus,
}: NewAgentDialogProps) {
  const localize = useLocalize();
  /** Whether a save is running: the dialog stays until it answers. */
  const saving = useRef(false);
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving.current) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="max-h-[90vh] w-11/12 max-w-2xl overflow-y-auto p-5"
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        data-testid="ms-new-agent-dialog"
      >
        <div className="flex flex-col gap-3" data-testid="ms-new-agent-dialog-body">
          <OGDialogTitle className="text-lg font-medium">
            {localize('com_mindstone_agents_new')}
          </OGDialogTitle>
          <AgentForm
            scope="admin"
            mode="create"
            onCreated={onCreated}
            onCancel={onClose}
            onSavingChange={(now) => {
              saving.current = now;
            }}
          />
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
