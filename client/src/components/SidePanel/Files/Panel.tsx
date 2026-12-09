import type { TFile } from 'librechat-data-provider';
import ChatAttachmentsScope from '~/components/MindStone/ChatAttachmentsScope';
import { useGetFiles } from '~/data-provider';
import { columns } from './PanelColumns';
import DataTable from './PanelTable';

export default function FilesPanel() {
  const { data: files = [] } = useGetFiles<TFile[]>();

  return (
    <div className="h-auto w-full px-3 pb-3 pt-2">
      <ChatAttachmentsScope clickToAttach className="mb-3 px-1 text-xs" />
      <DataTable columns={columns} data={files} />
    </div>
  );
}
