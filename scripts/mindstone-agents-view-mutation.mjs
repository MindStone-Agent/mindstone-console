#!/usr/bin/env node
/**
 * Mutation check for the Agents page (console #203): the read-only list of agents in
 * client/src/components/MindStone/AgentsView.tsx, one agent's detail page in
 * client/src/components/MindStone/AgentDetailView.tsx, their admin routes, and the sidebar section
 * that links to them (client/src/components/MindStone/MindStoneSection.tsx). Each mutant breaks one rule in
 * the real code; the test named for that rule must then fail on an assertion. A mutant counts as
 * killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`typescript.transpileModule` reports no syntax error);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The client's dependencies are already installed
 * (node_modules is shared and read-only); jest runs from client/.
 *
 *   node scripts/mindstone-agents-view-mutation.mjs               # every mutant
 *   node scripts/mindstone-agents-view-mutation.mjs --only A2,A4  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'client');
const VIEW = 'client/src/components/MindStone/AgentsView.tsx';
const ROUTES = 'client/src/routes/index.tsx';
const VIEW_SPEC = 'src/components/MindStone/__tests__/AgentsView.spec.tsx';
const DETAIL = 'client/src/components/MindStone/AgentDetailView.tsx';
const DETAIL_SPEC = 'src/components/MindStone/__tests__/AgentDetailView.spec.tsx';
const NAV = 'client/src/components/MindStone/MindStoneSection.tsx';
const NAV_SPEC = 'src/components/MindStone/__tests__/MindStoneSection.spec.tsx';
const ROUTE_SPEC = 'src/routes/__tests__/agentsRoute.spec.tsx';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** Each mutant: one exact replacement, the spec it runs, and the tests (full names) any of which must kill it. */
const MUTANTS = [
  {
    id: 'A2',
    name: 'the default badge shown on every agent',
    file: VIEW,
    find:
      'export function defaultBadgeText(agent: AgentView, localize: Localize): string | null {\n' +
      '  if (agent.isDefault && agent.answersConnectors) {\n' +
      "    return localize('com_mindstone_agents_default_badge');\n" +
      '  }\n' +
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_only');\n" +
      "  if (agent.answersConnectors) return localize('com_mindstone_agents_answers_connectors');\n" +
      '  return null;\n' +
      '}',
    replace:
      'export function defaultBadgeText(_agent: AgentView, localize: Localize): string | null {\n' +
      "  return localize('com_mindstone_agents_default_badge');\n" +
      '}',
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) shows the default badge on the default agent only'],
  },
  {
    id: 'A3',
    name: 'the amber chip for a removed model never shown',
    file: VIEW,
    find: '                    {agent.model.allowed === false && (',
    replace: '                    {false && (',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows an amber chip when the model was removed from the available list',
    ],
  },
  {
    id: 'A4',
    name: 'the admin gate removed from the Agents route',
    file: ROUTES,
    find:
      "              path: 'mindstone/agents',\n" +
      '              element: (\n' +
      '                <MindStoneAdminRoute>\n' +
      '                  <MindStoneAgentsView />\n' +
      '                </MindStoneAdminRoute>\n' +
      '              ),\n',
    replace:
      "              path: 'mindstone/agents',\n              element: <MindStoneAgentsView />,\n",
    spec: ROUTE_SPEC,
    kills: [
      'agents route (console #203) shows a non-Admin the not-allowed page, not the Agents page',
    ],
  },
  {
    id: 'A5',
    name: 'an Edit button wired to a request before the editor exists',
    file: VIEW,
    find:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                    </div>\n',
    replace:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                      <button\n' +
      '                        type="button"\n' +
      '                        onClick={() =>\n' +
      '                          void request.patch(`${BASE}/agents/${agent.id}`, { name: agent.name })\n' +
      '                        }\n' +
      '                      >\n' +
      '                        Edit\n' +
      '                      </button>\n' +
      '                    </div>\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'A16',
    name: 'a disabled Remove button shown before the editor exists',
    file: VIEW,
    find:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                    </div>\n',
    replace:
      "                        {localize('com_mindstone_agents_chat')}\n" +
      '                      </button>\n' +
      '                      <button type="button" disabled>\n' +
      '                        Remove\n' +
      '                      </button>\n' +
      '                    </div>\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'A17',
    name: 'the provider shown again when the model id already names it',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = false;\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A18',
    name: 'the provider prefix matched without its slash',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = id === provider || id.startsWith(provider);\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A21',
    name: 'the provider shown again when the gateway set it to the model id',
    file: VIEW,
    find: '  const named = id === provider || id.startsWith(`${provider}/`);\n',
    replace: '  const named = id.startsWith(`${provider}/`);\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'A19',
    name: 'the model chip allowed to wrap',
    file: VIEW,
    find: 'className={`${chip} min-w-0 max-w-full truncate`}',
    replace: 'className={chip}',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps the model chip on one line, cut with an ellipsis, with the full text as its tooltip',
    ],
  },
  {
    id: 'A20',
    name: 'the model chip tooltip removed',
    file: VIEW,
    find: '                        title={modelText}\n',
    replace: '',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps the model chip on one line, cut with an ellipsis, with the full text as its tooltip',
    ],
  },
  {
    id: 'A6',
    name: 'an agent whose id cannot be opened has Chat left enabled',
    file: VIEW,
    find: '                        disabled={!chatEnabled}\n',
    replace: '                        disabled={false}\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) disables Chat and shows a read-only note for an agent whose id cannot be opened',
    ],
  },
  {
    id: 'A7',
    name: 'the one-agent callout shown on every list',
    file: VIEW,
    find: '            {agents.length === 1 && (',
    replace: '            {true && (',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows a callout on a one-agent install and not with two agents',
    ],
  },
  {
    id: 'A8',
    name: 'Chat opens on the bare id, not the agent model',
    file: VIEW,
    find: "  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}` });",
    replace: "  const params = new URLSearchParams({ endpoint: 'MindStone', model: id });",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) Chat opens a new chat on the agent model'],
  },
  {
    id: 'A10',
    name: 'the badge ignores answersConnectors (only isDefault counts)',
    file: VIEW,
    find:
      '  if (agent.isDefault && agent.answersConnectors) {\n' +
      "    return localize('com_mindstone_agents_default_badge');\n" +
      '  }\n' +
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_only');\n" +
      "  if (agent.answersConnectors) return localize('com_mindstone_agents_answers_connectors');\n" +
      '  return null;',
    replace:
      "  if (agent.isDefault) return localize('com_mindstone_agents_default_badge');\n" +
      '  return null;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows just Default when the default agent does not answer connectors',
      'MindStone > Agents (console #203) shows Answers connectors when a different agent answers connectors',
    ],
  },
  {
    id: 'A11',
    name: 'the amber warning styling removed from the removed-model chip',
    file: VIEW,
    find: 'className="rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"',
    replace:
      'className="rounded border border-border-medium px-2 py-0.5 text-xs text-text-primary"',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows an amber chip when the model was removed from the available list',
    ],
  },
  {
    id: 'A12',
    name: 'Chat disabled only when the gateway also marks the agent not addressable',
    file: VIEW,
    find: '                        disabled={!chatEnabled}\n',
    replace: '                        disabled={!agent.addressable && !chatEnabled}\n',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) disables Chat for an id that cannot be opened even when the gateway marks it addressable',
    ],
  },
  {
    id: 'A13',
    name: 'the dot dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_-]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id starts with a dot',
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'A14',
    name: 'the dash dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'A15',
    name: 'upper case letters dropped from the openable agent id characters',
    file: VIEW,
    find: 'export const OPENABLE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;',
    replace: 'export const OPENABLE_AGENT_ID = /^[a-z0-9_.-]+$/;',
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) keeps Chat enabled for a non-addressable agent whose id has a dash and upper case',
    ],
  },
  {
    id: 'R1',
    name: 'Everyone reads as Everyone (always)',
    file: VIEW,
    find: "  everyone: 'com_mindstone_agents_access_everyone',\n",
    replace: "  everyone: 'com_mindstone_agents_access_always',\n",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) says Everyone for an agent everyone can use'],
  },
  {
    id: 'R2',
    name: 'a one-way pair listed as a partner the agent talks with',
    file: VIEW,
    find: "      .filter((pair) => pair.state === 'on')\n",
    replace: "      .filter((pair) => pair.state === 'on' || pair.state === 'one-way')\n",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) lists the on pairs it talks with, separated by commas, and not its one-way pair',
    ],
  },
  {
    id: 'R3',
    name: "the talk-with names joined by a space instead of ', '",
    file: VIEW,
    find: "        text: localize('com_mindstone_agents_talk_with', { 0: names.join(', ') }),\n",
    replace: "        text: localize('com_mindstone_agents_talk_with', { 0: names.join(' ') }),\n",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) lists the on pairs it talks with, separated by commas, and not its one-way pair',
    ],
  },
  {
    id: 'R4',
    name: 'the model chip provider and size fallbacks removed',
    file: VIEW,
    find:
      '  const head = modelHead(id, provider);\n' +
      "  return typeof pages === 'number'\n" +
      "    ? localize('com_mindstone_agents_model_chip', { 0: head, 1: String(pages) })\n" +
      '    : head;',
    replace:
      "  const head = `${visibleText(provider ?? '')} · ${visibleText(id)}`;\n" +
      "  return localize('com_mindstone_agents_model_chip', { 0: head, 1: String(pages) });",
    spec: VIEW_SPEC,
    kills: [
      'MindStone > Agents (console #203) shows the model chip without a provider',
      'MindStone > Agents (console #203) shows the model chip without a size',
      'MindStone > Agents (console #203) shows the model chip with neither a provider nor a size as the model alone',
    ],
  },
  {
    id: 'R5',
    name: 'the No model set fallback removed for a null model id',
    file: VIEW,
    find: "  if (!id) return localize('com_mindstone_agents_model_unset');\n",
    replace: "  if (!id) return '';\n",
    spec: VIEW_SPEC,
    kills: ['MindStone > Agents (console #203) says No model set when the model id is null'],
  },
  {
    id: 'D1',
    name: 'the unknown-id state removed from the agent detail page',
    file: DETAIL,
    find: '        {loadError === null && agents !== null && agent === null && (',
    replace: '        {loadError === null && agents !== null && false && (',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail (console #203) says the agent isn't in the install's config with a link back to the list",
    ],
  },
  {
    id: 'D2',
    name: 'a one-way pair listed as on in the agent detail page',
    file: DETAIL,
    find: "  'one-way': 'com_mindstone_agents_pair_one_way',\n",
    replace: "  'one-way': 'com_mindstone_agents_pair_on',\n",
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) lists every pair with its state, and a one-way pair with its reason',
    ],
  },
  {
    id: 'D3',
    name: 'the formed and pending identity words swapped on the agent detail page',
    file: DETAIL,
    find:
      "  formed: 'com_mindstone_agents_identity_formed',\n" +
      "  pending: 'com_mindstone_agents_identity_pending',\n",
    replace:
      "  formed: 'com_mindstone_agents_identity_pending',\n" +
      "  pending: 'com_mindstone_agents_identity_formed',\n",
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows the identity state as plain words: Formed, Pending and Missing',
    ],
  },
  {
    id: 'D4',
    name: 'the admin gate removed from the agent detail route',
    file: ROUTES,
    find:
      "              path: 'mindstone/agents/:agentId',\n" +
      '              element: (\n' +
      '                <MindStoneAdminRoute>\n' +
      '                  <MindStoneAgentDetailView />\n' +
      '                </MindStoneAdminRoute>\n' +
      '              ),\n',
    replace:
      "              path: 'mindstone/agents/:agentId',\n" +
      '              element: <MindStoneAgentDetailView />,\n',
    spec: ROUTE_SPEC,
    kills: [
      'agent detail route (console #203) shows a non-Admin the not-allowed page, not the agent detail page',
    ],
  },
  {
    id: 'D5',
    name: 'the Chat rule inverted: an id that cannot be opened gets Chat, and a valid id does not',
    file: VIEW,
    find: '  return OPENABLE_AGENT_ID.test(agent.id);\n',
    replace: '  return !OPENABLE_AGENT_ID.test(agent.id);\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows Read-only and disables Chat for an id that cannot be opened',
    ],
  },
  {
    id: 'D6',
    name: 'an Edit button wired to a request on the agent detail page before the editor exists',
    file: DETAIL,
    find:
      "                {localize('com_mindstone_agents_chat')}\n" +
      '              </button>\n' +
      '            </div>\n',
    replace:
      "                {localize('com_mindstone_agents_chat')}\n" +
      '              </button>\n' +
      '              <button\n' +
      '                type="button"\n' +
      '                onClick={() =>\n' +
      '                  void request.patch(`${BASE}/agents/${agent.id}`, { name: agent.name })\n' +
      '                }\n' +
      '              >\n' +
      '                Edit\n' +
      '              </button>\n' +
      '            </div>\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'D32',
    name: 'a disabled Remove button shown on the agent detail page before the editor exists',
    file: DETAIL,
    find:
      "                {localize('com_mindstone_agents_chat')}\n" +
      '              </button>\n' +
      '            </div>\n',
    replace:
      "                {localize('com_mindstone_agents_chat')}\n" +
      '              </button>\n' +
      '              <button type="button" disabled>\n' +
      '                Remove\n' +
      '              </button>\n' +
      '            </div>\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows no Edit or Remove until the agent editor arrives, and sends no request',
    ],
  },
  {
    id: 'D33',
    name: "the agent detail page shows the provider by its own rule, not the list's modelHead",
    file: DETAIL,
    find: '  const head = modelHead(id, provider);\n  const parts = [head];\n',
    replace:
      '  const head = provider ? `${visibleText(provider)} · ${visibleText(id)}` : visibleText(id);\n' +
      '  const parts = [head];\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) does not repeat a provider the model id already names',
    ],
  },
  {
    id: 'D7',
    name: 'the amber note for a removed model never shown on the agent detail page',
    file: DETAIL,
    find: '                  {agent.model.allowed === false && (',
    replace: '                  {false && (',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows an amber note when the model was removed from the available list',
    ],
  },
  {
    id: 'D8',
    name: 'reads images and does not read images swapped on the agent detail page',
    file: DETAIL,
    find:
      '        readsImages\n' +
      "          ? 'com_mindstone_agents_model_reads_images'\n" +
      "          : 'com_mindstone_agents_model_no_images',\n",
    replace:
      '        readsImages\n' +
      "          ? 'com_mindstone_agents_model_no_images'\n" +
      "          : 'com_mindstone_agents_model_reads_images',\n",
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows the model with its provider, size and that it reads images',
    ],
  },
  {
    id: 'D9',
    name: 'a model the options list does not name said not to read images',
    file: DETAIL,
    find: "  if (typeof readsImages === 'boolean') {\n",
    replace: '  if (true) {\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) leaves out whether it reads images when the options list does not say',
    ],
  },
  {
    id: 'D10',
    name: 'the detail page uses the path segment as the id without decoding it',
    file: DETAIL,
    find: '  const agentId = segment === undefined ? null : agentIdFromPathSegment(segment);\n',
    replace: '  const agentId = segment ?? null;\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) opens the detail page from the card for a dot',
      'MindStone > Agent detail (console #203) opens the detail page from the card for a slash',
    ],
  },
  {
    id: 'D11',
    name: 'a dot-segment agent id sent as a plain path segment',
    file: VIEW,
    find: "  return PLAIN_SEGMENT.test(text) && text !== '.' && text !== '..';\n",
    replace: '  return PLAIN_SEGMENT.test(text);\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) opens the detail page from the card for a dot',
      'MindStone > Agent detail (console #203) opens the detail page from the card for two dots',
    ],
  },
  {
    id: 'D12',
    name: 'the empty agent id sent as a plain (empty) path segment',
    file: VIEW,
    find: 'const PLAIN_SEGMENT = /^[\\w.-]+$/;\n',
    replace: 'const PLAIN_SEGMENT = /^[\\w.-]*$/;\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) opens the detail page from the card for the empty id',
    ],
  },
  {
    id: 'D13',
    name: 'encodeURIComponent used for an id that is not plain (throws on a lone surrogate)',
    file: VIEW,
    find: '  return `${ENCODED_MARK}${hex}`;\n',
    replace: '  return `${ENCODED_MARK}${encodeURIComponent(id)}`;\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail path (console #203) shows the list when an agent id holds a lone surrogate',
    ],
  },
  {
    id: 'D14',
    name: 'any segment without the ~ mark read as an id, even one no card writes',
    file: VIEW,
    find: '  if (!segment.startsWith(ENCODED_MARK)) return isPlainSegment(segment) ? segment : null;\n',
    replace: '  if (!segment.startsWith(ENCODED_MARK)) return segment;\n',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail (console #203) says the agent isn't in the install's config for a path no card links to",
    ],
  },
  {
    id: 'D15',
    name: 'reads images matched on the model id alone, ignoring the provider',
    file: DETAIL,
    find: '      .filter((model) => model.provider === provider && model.id === id)\n',
    replace: '      .filter((model) => model.id === id)\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) takes reads images from the option whose provider and model both match',
    ],
  },
  {
    id: 'D16',
    name: 'an agent with no provider takes reads images from any option with its model id',
    file: DETAIL,
    find:
      '  if (!id || !provider) return undefined;\n' +
      '  const answers = new Set(\n' +
      '    models\n' +
      '      .filter((model) => model.provider === provider && model.id === id)\n',
    replace:
      '  if (!id) return undefined;\n' +
      '  const answers = new Set(\n' +
      '    models\n' +
      '      .filter((model) => (!provider || model.provider === provider) && model.id === id)\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) says nothing about images when the agent has no provider',
    ],
  },
  {
    id: 'D17',
    name: 'a path segment that is not the canonical one for an id opens that agent',
    file: VIEW,
    find: '  return agentPathSegment(id) === segment ? id : null;\n',
    replace: '  return id;\n',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail (console #203) says the agent isn't in the install's config for a path no card links to",
      'MindStone > Agent detail path (console #203) reads a segment no card writes as no agent',
    ],
  },
  {
    id: 'D18',
    name: 'the detail page reads the router param (percent-decoded) instead of the raw path segment',
    file: DETAIL,
    find: '  const segment = param === undefined ? undefined : lastPathSegment(location.pathname);\n',
    replace: '  const segment = param;\n',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail (console #203) says the agent isn't in the install's config for a path no card links to",
    ],
  },
  {
    id: 'D19',
    name: 'a long agent name left to be clipped (no wrapping on the name heading)',
    file: DETAIL,
    find: '              className="min-w-0 text-2xl font-semibold [overflow-wrap:anywhere]"\n',
    replace: '              className="text-2xl font-semibold"\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D20',
    name: 'a long purpose or field value left to be clipped (no wrapping on the definition list)',
    file: DETAIL,
    find: '<dl className="mt-3 flex flex-col gap-3 text-sm [&_dd]:[overflow-wrap:anywhere]">',
    replace: '<dl className="mt-3 flex flex-col gap-3 text-sm">',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D21',
    name: 'a long agent id left to be clipped (break-all dropped)',
    file: DETAIL,
    find: '                  <dd className="break-all" data-testid="ms-agent-detail-id">',
    replace: '                  <dd data-testid="ms-agent-detail-id">',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D22',
    name: 'a long talk-switch reason left to be clipped',
    file: DETAIL,
    find: '                  className="mt-1 text-sm text-text-secondary [overflow-wrap:anywhere]"\n',
    replace: '                  className="mt-1 text-sm text-text-secondary"\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D23',
    name: 'a long pair name left to be clipped',
    file: DETAIL,
    find:
      '                      <span\n' +
      '                        className="min-w-0 [overflow-wrap:anywhere]"\n',
    replace: '                      <span\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D24',
    name: 'a long pair reason left to be clipped',
    file: DETAIL,
    find: '                          className="min-w-0 text-xs text-text-secondary [overflow-wrap:anywhere]"\n',
    replace: '                          className="text-xs text-text-secondary"\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) wraps a long name, id and reason inside the card instead of cutting them off',
    ],
  },
  {
    id: 'D25',
    name: 'the removed-model note is a dd with role=status instead of a status inside the dd',
    file: DETAIL,
    find:
      '                    <dd\n' +
      '                      className="mt-1 rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"\n' +
      '                      data-testid="ms-agent-detail-model-removed"\n' +
      '                    >\n' +
      '                      <span role="status">{localize(\'com_mindstone_agents_model_removed\')}</span>\n' +
      '                    </dd>\n',
    replace:
      '                    <dd\n' +
      '                      role="status"\n' +
      '                      className="mt-1 rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"\n' +
      '                      data-testid="ms-agent-detail-model-removed"\n' +
      '                    >\n' +
      "                      {localize('com_mindstone_agents_model_removed')}\n" +
      '                    </dd>\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows an amber note when the model was removed from the available list',
    ],
  },
  {
    id: 'D26',
    name: 'the agent picked by an id that matches regardless of case',
    file: DETAIL,
    find: '  const agent = agentId === null ? null : (agents?.find((item) => item.id === agentId) ?? null);\n',
    replace:
      '  const agent =\n' +
      '    agentId === null\n' +
      '      ? null\n' +
      '      : (agents?.find((item) => item.id.toLowerCase() === agentId.toLowerCase()) ?? null);\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) opens the agent whose id matches exactly, not one that differs only in case',
    ],
  },
  {
    id: 'D27',
    name: 'matching options that disagree given one answer for reads images',
    file: DETAIL,
    find: '  return answers.size === 1 ? [...answers][0] : undefined;\n',
    replace: '  return answers.size > 0 ? [...answers][0] : undefined;\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) leaves out whether it reads images when matching options disagree',
    ],
  },
  {
    id: 'D28',
    name: 'the talk-switch reason never shown on the agent detail page',
    file: DETAIL,
    find: '              {agent.talks.reason && (\n',
    replace: '              {false && (\n',
    spec: DETAIL_SPEC,
    kills: ['MindStone > Agent detail (console #203) shows the talk switch state and its reason'],
  },
  {
    id: 'D29',
    name: 'a pair reason never shown on the agent detail page',
    file: DETAIL,
    find: '                      {pair.reason && (\n',
    replace: '                      {false && (\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) lists every pair with its state, and a one-way pair with its reason',
    ],
  },
  {
    id: 'D30',
    name: 'a placeholder name cut to MindStone instead of shown as the gateway sends it',
    file: DETAIL,
    find: "              {agent ? name : localize('com_mindstone_agents_title')}\n",
    replace:
      "              {agent ? (agent.nameIsPlaceholder ? 'MindStone' : name) : localize('com_mindstone_agents_title')}\n",
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) shows a placeholder name from the gateway as it came, MindStone (research_bot)',
    ],
  },
  {
    id: 'D31',
    name: 'a path ending with a slash read as an empty segment (the trailing slash not dropped)',
    file: VIEW,
    find: "  return pathname.replace(/\\/+$/, '').split('/').pop();\n",
    replace: "  return pathname.split('/').pop();\n",
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail (console #203) reads the agent id from a path that ends with a slash',
    ],
  },
  {
    id: 'N1',
    name: 'the sidebar drops the Agents highlight on an agent detail page',
    file: NAV,
    find:
      '        const current =\n' +
      '          location.pathname === to ||\n' +
      "          (to !== '/mindstone' && location.pathname.startsWith(`${to}/`));\n",
    replace: '        const current = location.pathname === to;\n',
    spec: NAV_SPEC,
    kills: [
      'MindStone sidebar section (#53) keeps the Agents link highlighted on an agent detail page, and not Settings (#203)',
    ],
  },
  {
    id: 'N2',
    name: 'the sidebar highlights Settings on every MindStone page',
    file: NAV,
    find: "          (to !== '/mindstone' && location.pathname.startsWith(`${to}/`));\n",
    replace: '          location.pathname.startsWith(`${to}/`);\n',
    spec: NAV_SPEC,
    kills: [
      'MindStone sidebar section (#53) keeps the Agents link highlighted on an agent detail page, and not Settings (#203)',
      'MindStone sidebar section (#53) highlights Settings only on its own path, not on a MindStone page',
    ],
  },
];

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-agents-view-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agents-view-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
}

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Throws when the file does not parse as TypeScript/TSX. */
function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** Runs one client spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd: CLIENT,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
  // A Ctrl-C reaches jest too (the whole process group): stop here rather than read its death as a result.
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

let problems = 0;
const rows = [];

console.log('-- control run (unmutated)');
/** spec -> every test named by the selected mutants that use it. */
const controlBySpec = new Map();
for (const mutant of selected) {
  const names = controlBySpec.get(mutant.spec) ?? [];
  controlBySpec.set(mutant.spec, [...new Set([...names, ...mutant.kills])]);
}
for (const [spec, names] of controlBySpec) {
  const control = runSpec(spec, names);
  await tick();
  for (const name of names) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control ${spec}: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    checkParses(path);
    const { ran, results } = runSpec(mutant.spec, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
