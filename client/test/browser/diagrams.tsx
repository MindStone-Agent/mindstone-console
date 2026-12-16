/**
 * Browser harness for `e2e/diagrams/`: renders replies through the real `Markdown` pipeline (code
 * block, `Mermaid`, `useMermaid`, the sandboxed diagram frame), with the app's own providers and
 * i18n and no backend. `?case=a,b` picks the cases; `?check=off` turns the diagram text check off,
 * so a test can show the frame alone keeps a diagram from loading anything.
 */
import '~/polyfills/regeneratorRuntime';
import React from 'react';
import { RecoilRoot } from 'recoil';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider, ToastProvider } from '@librechat/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ArtifactProvider, CodeBlockProvider, MessageContext } from '~/Providers';
import Markdown from '~/components/Chat/Messages/Content/Markdown';
import * as sources from '~/utils/diagram/sources';
import { initializeI18n } from '~/locales/i18n';
import { DIAGRAM_CASES } from './cases';
import '@librechat/client/style.css';
import '~/style.css';

type SourceCheckSwitch = { setDiagramSourceCheckForTests?: (enabled: boolean) => void };

/** Diagrams a test adds with `window.addDiagramText(name, text, message)`, and their messages. */
const ADDED: Record<string, string> = {};
const MESSAGE_OF: Record<string, string> = {};

function Case({ id }: { id: string }) {
  const markdown = '```mermaid\n' + (DIAGRAM_CASES[id] ?? ADDED[id]) + '\n```';
  return (
    <section data-case={id} className="my-3 rounded-lg border border-border-light p-3">
      <h2 className="mb-2 font-semibold">{id}</h2>
      <MessageContext.Provider
        value={
          {
            messageId: MESSAGE_OF[id] ?? `m-${id}`,
            conversationId: 'c1',
            isExpanded: true,
            isSubmitting: false,
          } as never
        }
      >
        <div className="markdown prose dark:prose-invert light w-full break-words">
          <Markdown content={markdown} isLatestMessage={false} />
        </div>
      </MessageContext.Provider>
    </section>
  );
}

/**
 * `window.addDiagramCase(id)` adds a case after the page has loaded; `window.addDiagramText(name,
 * text, message)` adds a diagram of any text under a new name, in the message with that id (each
 * case is a message of its own otherwise).
 */
function Cases({ initial }: { initial: string[] }) {
  const [ids, setIds] = React.useState(initial);
  React.useEffect(() => {
    (window as unknown as { addDiagramCase: (id: string) => void }).addDiagramCase = (id) =>
      setIds((previous) => (id in DIAGRAM_CASES ? [...previous, id] : previous));
    (
      window as unknown as {
        addDiagramText: (name: string, text: string, message?: string) => void;
      }
    ).addDiagramText = (name, text, message) => {
      ADDED[name] = text;
      if (message) {
        MESSAGE_OF[name] = message;
      }
      setIds((previous) => [...previous, name]);
    };
    document.body.dataset.harnessReady = 'true';
  }, []);
  return (
    <main className="mx-auto max-w-[900px] p-4">
      {ids.map((id) => (
        <Case key={id} id={id} />
      ))}
    </main>
  );
}

async function main() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('check') === 'off') {
    (sources as SourceCheckSwitch).setDiagramSourceCheckForTests?.(false);
  }
  await initializeI18n();
  const initial = (params.get('case') ?? '').split(',').filter((id) => id in DIAGRAM_CASES);
  createRoot(document.getElementById('root') as HTMLElement).render(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <ThemeProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={['/c/c1']}>
              <ArtifactProvider>
                <CodeBlockProvider>
                  <Cases initial={initial} />
                </CodeBlockProvider>
              </ArtifactProvider>
            </MemoryRouter>
          </ToastProvider>
        </ThemeProvider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

main();
