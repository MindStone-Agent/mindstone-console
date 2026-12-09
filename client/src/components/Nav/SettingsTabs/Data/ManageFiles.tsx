import { useRef, useState } from 'react';
import { Label, Button } from '@librechat/client';
import ChatAttachmentsScope from '~/components/MindStone/ChatAttachmentsScope';
import { MyFilesModal } from '~/components/Chat/Input/Files/MyFilesModal';
import { useLocalize } from '~/hooks';

export const ManageFiles = () => {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <Label>{localize('com_mindstone_chat_attachments')}</Label>
        <ChatAttachmentsScope className="text-xs" />
      </div>
      <Button
        ref={triggerRef}
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={localize('com_mindstone_chat_attachments_manage')}
      >
        {localize('com_ui_manage')}
      </Button>
      {open && <MyFilesModal open={open} onOpenChange={setOpen} triggerRef={triggerRef} />}
    </div>
  );
};
