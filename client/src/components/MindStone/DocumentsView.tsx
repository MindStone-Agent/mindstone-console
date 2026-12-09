/**
 * The knowledge base (#279, renamed from Documents in console #153): the files the agent can use in
 * its answers, with no persona needed. They live in one shared knowledge base on the gateway, made by
 * the first upload. The upload zone, the list and the index state are KbDocuments, the same component
 * a persona's knowledge base uses. The help block says what goes here, how the agent uses it, how it
 * differs from chat attachments, and how personas use it, so a first-time reader needn't ask.
 */
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MyFilesModal } from '~/components/Chat/Input/Files/MyFilesModal';
import KbDocuments from './KbDocuments';
import { useLocalize } from '~/hooks';

/** The shared knowledge base's routes under the admin proxy. Its id is this fixed word. */
const BASE = 'knowledgebases/documents';

export default function MindStoneDocumentsView() {
  const localize = useLocalize();
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const attachmentsRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_docs_title')}</h1>
          <Link to="/mindstone" className="text-sm text-link underline hover:text-link-hover">
            {localize('com_mindstone_docs_back')}
          </Link>
        </div>
        <section
          aria-label={localize('com_mindstone_docs_help')}
          className="rounded-xl border border-border-light bg-surface-primary-alt px-5 py-4"
          data-testid="ms-docs-help"
        >
          <ul className="flex flex-col gap-2 text-sm text-text-secondary">
            <li data-testid="ms-docs-intro">
              <span className="font-semibold text-text-primary">
                {localize('com_mindstone_docs_what_label')}
              </span>{' '}
              {localize('com_mindstone_docs_intro')}
            </li>
            <li data-testid="ms-docs-scope">
              <span className="font-semibold text-text-primary">
                {localize('com_mindstone_docs_how_label')}
              </span>{' '}
              {localize('com_mindstone_docs_scope')}
            </li>
            <li data-testid="ms-docs-not-attachments">
              <span className="font-semibold text-text-primary">
                {localize('com_mindstone_docs_not_label')}
              </span>{' '}
              {localize('com_mindstone_docs_not_attachments')}{' '}
              <button
                ref={attachmentsRef}
                type="button"
                className="text-link underline hover:text-link-hover"
                onClick={() => setAttachmentsOpen(true)}
              >
                {localize('com_mindstone_docs_attachments_link')}
              </button>
            </li>
            <li data-testid="ms-docs-persona-note">
              <span className="font-semibold text-text-primary">
                {localize('com_mindstone_docs_personas_label')}
              </span>{' '}
              {localize('com_mindstone_docs_persona_note')}{' '}
              <Link to="/mindstone/personas" className="text-link underline hover:text-link-hover">
                {localize('com_mindstone_docs_personas_link')}
              </Link>
            </li>
          </ul>
        </section>
        <section
          className="rounded-xl border border-border-medium bg-surface-primary p-4"
          aria-label={localize('com_mindstone_docs_title')}
        >
          <KbDocuments
            base={BASE}
            name={localize('com_mindstone_docs_name')}
            ownPage
            readyNote={localize('com_mindstone_docs_try')}
          />
        </section>
      </div>
      {attachmentsOpen && (
        <MyFilesModal
          open={attachmentsOpen}
          onOpenChange={setAttachmentsOpen}
          triggerRef={attachmentsRef}
        />
      )}
    </div>
  );
}
