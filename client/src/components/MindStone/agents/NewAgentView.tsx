/**
 * The New agent page (MindStone-Agent #534 §3.3, console #249): MindStone > Agents > New agent, on
 * `mindstone/agents/new` behind the admin gate. It holds the agent form in the Admin scope; once the
 * gateway makes the agent, the form says "<Name> is ready." with its id, and Try it follows.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { AnyAgentView } from './types';
import { useLocalize } from '~/hooks';
import AgentForm from './AgentForm';
import TryIt from './TryIt';

export default function MindStoneNewAgentView() {
  const localize = useLocalize();
  const [created, setCreated] = useState<AnyAgentView | null>(null);

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex flex-col gap-2 rounded-xl bg-surface-primary-alt px-5 py-4">
          <Link
            to="/mindstone/agents"
            className="self-start text-sm text-accent-primary hover:underline"
            data-testid="ms-agent-new-back"
          >
            {localize('com_mindstone_agents_back')}
          </Link>
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_agents_new')}</h1>
        </div>
        <section
          className="rounded-xl border border-border-medium bg-surface-primary p-4"
          data-testid="ms-agent-new-form"
        >
          <AgentForm scope="admin" mode="create" onCreated={setCreated} />
        </section>
        {created !== null && <TryIt scope="admin" agent={created} />}
      </div>
    </div>
  );
}
