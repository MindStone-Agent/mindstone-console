/**
 * The New agent page (MindStone-Agent #534 §3.3, console #249): MindStone > Agents > New agent, on
 * `mindstone/agents/new` behind the admin gate. It holds the agent form in the Admin scope; once the
 * gateway makes the agent, the form says "<Name> is ready." with its id, who it was paired with on
 * creation (the 201 answer's own `agent.pairView`, the entries the gateway turned on), and Try it
 * follows.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { AnyAgentView } from './types';
import { visibleText } from '../visibleText';
import { useLocalize } from '~/hooks';
import AgentForm from './AgentForm';
import TryIt from './TryIt';

/** The agent's own pair names, as `agent.pairView` names them, for a config whose switch is on. */
function pairedNames(agent: AnyAgentView): string[] {
  if (!('pairView' in agent)) return [];
  return agent.pairView.filter((pair) => pair.state === 'on').map((pair) => visibleText(pair.name));
}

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
        {created !== null &&
          (() => {
            const names = pairedNames(created);
            const off = 'pairView' in created && created.talks.state === 'off';
            let line = localize('com_mindstone_agents_created_talks_none');
            if (names.length > 0) {
              line = `${localize('com_mindstone_agents_talk_with', { 0: names.join(', ') })}.`;
            }
            if (off) line = localize('com_mindstone_agents_talk_off');
            return (
              <p className="text-sm text-text-secondary" data-testid="ms-agent-new-talks">
                {line}
              </p>
            );
          })()}
        {created !== null && <TryIt scope="admin" agent={created} />}
      </div>
    </div>
  );
}
