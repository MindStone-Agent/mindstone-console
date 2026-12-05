/**
 * Documents (#279): the files the agent can use in its answers, with no persona needed. They live in
 * one shared knowledge base on the gateway, made by the first upload. The upload zone, the list and
 * the index state are KbDocuments, the same component a persona's knowledge base uses.
 */
import { Link } from 'react-router-dom';
import KbDocuments from './KbDocuments';
import { useLocalize } from '~/hooks';

/** The shared knowledge base's routes under the admin proxy. Its id is this fixed word. */
const BASE = 'knowledgebases/documents';

export default function MindStoneDocumentsView() {
  const localize = useLocalize();
  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_docs_title')}</h1>
          <Link to="/mindstone" className="text-sm text-link underline hover:text-link-hover">
            {localize('com_mindstone_docs_back')}
          </Link>
        </div>
        <p className="text-sm text-text-secondary" data-testid="ms-docs-intro">
          {localize('com_mindstone_docs_intro')} {localize('com_mindstone_docs_scope')}
        </p>
        <p className="text-sm text-text-secondary" data-testid="ms-docs-persona-note">
          {localize('com_mindstone_docs_persona_note')}{' '}
          <Link to="/mindstone/personas" className="text-link underline hover:text-link-hover">
            {localize('com_mindstone_docs_personas_link')}
          </Link>
        </p>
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
    </div>
  );
}
