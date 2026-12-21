#!/usr/bin/env node
/**
 * Mutation check for the header agent picker for Admins and who answered (console #250): the picker's
 * "Your agents" heading and New agent row (EndpointItem.tsx), the New agent dialog and its host
 * (NewAgentDialog.tsx, the form's save report in AgentForm.tsx, ModelSelector.tsx,
 * ModelSelectorContext.tsx), the model list the menu shows
 * (useMindStoneModelNames.ts), the new agent's chat (ModelSelectorContext.tsx,
 * ModelSelectorChatContext.tsx, and the create's wait for the models list in useAgentsApi.ts) and
 * the selection its header shows from the start (ModelSelectorContext.tsx), the names cache the admin
 * proxy clears after an agent write, an approved name change or a saved agent description
 * (api/server/routes/mindstone.js, the rule in
 * packages/api/src/mindstone/agentNamesWrite.ts, and the clear in mindstoneModelNames.js; its
 * `if (pending === read)` guard is not mutated: without it a read from before a clear can end the
 * shared read a later request started, which costs one more gateway read and never a wrong answer), the
 * chat's names the Approvals page and the descriptions card in Settings read again after an approved
 * name change or a saved description (ApprovalsView.tsx, AgentDescriptions.tsx), the names route's
 * `answeredBy` (api/server/routes/mindstoneModelNames.js and the rule it calls,
 * packages/api/src/mindstone/answeredBy.ts), the label rule and the four places that label a reply, and the MindStone endpoint's real
 * configuration (mindstone/librechat.yaml) for what a chat, a title and a summary send.
 *
 * Each mutant breaks one rule in the real code or configuration; a test named for that rule must
 * then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is
 *   stale);
 * - every file it changes parses: `typescript.transpileModule` for TypeScript, `node --check` for
 *   JavaScript, `JSON.parse` for JSON, the YAML loader for YAML;
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first). The control run
 *   also runs the captured-body spec's positive control, which must pass: it shows the capture sees
 *   a model override when one is sent.
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The specs run from their own workspaces (client,
 * api, packages/api), and nothing is rebuilt: a mutant in packages/api's source is killed only by
 * packages/api's own specs, which load the source. The api workspace's specs load packages/api's
 * built dist/, so run `npm run build:api` on the unmutated tree first.
 *
 *   node scripts/mindstone-agent-picker-mutation.mjs               # every mutant
 *   node scripts/mindstone-agent-picker-mutation.mjs --only P3,D2  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const yaml = require('js-yaml');

const CLIENT = 'client';
const API = 'api';
const PKG = 'packages/api';

const ENDPOINTS = 'client/src/components/Chat/Menus/Endpoints';
const ITEM = `${ENDPOINTS}/components/EndpointItem.tsx`;
const SELECTOR = `${ENDPOINTS}/ModelSelector.tsx`;
const SELECTOR_CONTEXT = `${ENDPOINTS}/ModelSelectorContext.tsx`;
const CHAT_CONTEXT = `${ENDPOINTS}/ModelSelectorChatContext.tsx`;
const AGENTS_API = 'client/src/components/MindStone/agents/useAgentsApi.ts';
const FORM = 'client/src/components/MindStone/agents/AgentForm.tsx';
const DIALOG = 'client/src/components/MindStone/agents/NewAgentDialog.tsx';
const NAMES_HOOK = 'client/src/hooks/Endpoint/useMindStoneModelNames.ts';
const MESSAGE_ACTIONS = 'client/src/hooks/Messages/useMessageActions.tsx';
const CONVO = 'client/src/components/Conversations/Convo.tsx';
const SEARCH_MESSAGE = 'client/src/components/Chat/Messages/SearchMessage.tsx';
const CONVO_ICON = 'client/src/components/Conversations/ConversationEndpointIcon.tsx';
const ROUTE = 'api/server/routes/mindstoneModelNames.js';
const PROXY = 'api/server/routes/mindstone.js';
const AGENT_WRITE = 'packages/api/src/mindstone/agentNamesWrite.ts';
const ANSWERED_BY = 'packages/api/src/mindstone/answeredBy.ts';
const YAML = 'mindstone/librechat.yaml';
const APPROVALS = 'client/src/components/MindStone/ApprovalsView.tsx';
const DESCRIPTIONS = 'client/src/components/MindStone/AgentDescriptions.tsx';

const PICKER_SPEC =
  'src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.agentPicker.spec.tsx';
const ITEM_SPEC = 'src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx';
const DIALOG_SPEC = 'src/components/MindStone/agents/__tests__/NewAgentDialog.spec.tsx';
const API_SPEC = 'src/components/MindStone/agents/__tests__/useAgentsApi.spec.tsx';
const HOOK_SPEC = 'src/hooks/Endpoint/__tests__/useMindStoneAgentName.spec.tsx';
const MESSAGE_SPEC = 'src/components/Chat/Messages/ui/__tests__/MessageRender.agentName.spec.tsx';
const CONVO_SPEC = 'src/components/Conversations/__tests__/Convo.agentName.spec.tsx';
const SEARCH_SPEC = 'src/components/Chat/Messages/__tests__/SearchMessage.agentName.spec.tsx';
const ICON_SPEC =
  'src/components/Conversations/__tests__/ConversationEndpointIcon.agentName.spec.tsx';
const ROUTE_SPEC = 'server/routes/__tests__/mindstoneModelNames.spec.js';
const WIRE_SPEC = 'src/agents/__tests__/mindstoneNoModelOverride.spec.ts';
const ANSWERED_BY_SPEC = 'src/mindstone/answeredBy.spec.ts';
const AGENT_WRITE_SPEC = 'src/mindstone/agentNamesWrite.spec.ts';
const NAMES_AFTER_WRITE_SPEC = 'server/routes/__tests__/mindstoneNamesAfterAgentWrite.spec.js';
const RENAME_SPEC = 'src/components/MindStone/__tests__/ApprovalsView.rename.spec.tsx';
const DESCRIPTIONS_SPEC = 'src/components/MindStone/__tests__/AgentDescriptions.spec.tsx';
const NEW_CHAT_SPEC =
  'src/components/Chat/Menus/Endpoints/__tests__/ModelSelectorContext.newAgentChat.spec.tsx';
const HEADER_SPEC =
  'src/components/Chat/Menus/Endpoints/__tests__/ModelSelector.newAgentHeader.spec.tsx';

const ADMINS = 'the header agent picker for Admins';
const USERS = 'the header picker for Users';
const picker = (name) => [CLIENT, PICKER_SPEC, `${ADMINS} ${name}`];
const userPicker = (name) => [CLIENT, PICKER_SPEC, `${USERS} ${name}`];
const dialog = (name) => [CLIENT, DIALOG_SPEC, `NewAgentDialog ${name}`];
const HOOK_DESCRIBE =
  'who answered (#250): a model the User cannot address reads as the agent that answered it';
const hook = (name) => [CLIENT, HOOK_SPEC, `${HOOK_DESCRIBE} ${name}`];
const NAMES_204 = 'MindStone model names (#53) who gets which names (#204)';
const route = (name) => [API, ROUTE_SPEC, `${NAMES_204} who answered (#250) ${name}`];
const rule = (name) => [PKG, ANSWERED_BY_SPEC, `answeredByFor ${name}`];
const newChat = (name) => [CLIENT, NEW_CHAT_SPEC, `the new agent's chat ${name}`];
const newHeader = (name) => [CLIENT, HEADER_SPEC, `the new agent's chat header (#250) ${name}`];
const afterWrite = (name) => [
  API,
  NAMES_AFTER_WRITE_SPEC,
  `the model names after an agent write (#250) ${name}`,
];
const afterApproval = (name) => [
  API,
  NAMES_AFTER_WRITE_SPEC,
  `the model names after an approved name change and a saved description (MindStone-Agent #543) ${name}`,
];
const agentWrite = (name) => [PKG, AGENT_WRITE_SPEC, `agentWriteChangesNames ${name}`];
const renameNames = (name) => [
  CLIENT,
  RENAME_SPEC,
  `MindStone approvals: the agent renamed from chat (MindStone-Agent #543) C6: the chat's agent names after a decision ${name}`,
];
const descriptionNames = (name) => [
  CLIENT,
  DESCRIPTIONS_SPEC,
  `AgentDescriptions the chat's agent names after a save ${name}`,
];
const wire = (name) => [PKG, WIRE_SPEC, `no model override on the wire (#250) ${name}`];

const SITE_KILLS = [
  [
    CLIENT,
    MESSAGE_SPEC,
    "the reply sender label for a MindStone agent a reply from an agent outside the User's list is headed with default's name",
  ],
  [
    CLIENT,
    CONVO_SPEC,
    "a MindStone conversation's row names its agent for screen readers a conversation with an agent outside the User's list is described with default's name",
  ],
  [
    CLIENT,
    SEARCH_SPEC,
    "a MindStone reply in search results a reply from an agent outside the User's list is headed with default's name",
  ],
  [
    CLIENT,
    ICON_SPEC,
    "the conversation list icon for a MindStone conversation names default in the tooltip for an agent outside the User's list",
  ],
];

/** Tests that must pass on the unmutated code though no mutant names them: the positive control. */
const CONTROLS = [wire('the capture sees an override when one is sent')];

const NEW_ROW = '      {agentPicker && <MindStoneNewAgentRow />}\n';
const CHAT_AFTER_RENDER =
  '      newConversationAfterRender({ preset: { endpoint: MINDSTONE_ENDPOINT, model } });\n';
const ROUTE_CALL = 'answeredByFor({ isAdmin: isMindStoneAdmin(user), ids })';

/**
 * Each mutant: its edits (one exact replacement each), and the tests (workspace, spec, full name)
 * any of which must kill it.
 */
const MUTANTS = [
  {
    id: 'P1',
    name: 'Your agents heading dropped for Admins',
    edits: [{ file: ITEM, find: '      {agentPicker ? (\n', replace: '      {false ? (\n' }],
    kills: [
      picker(
        'Admin, two agents: the menu is headed Your agents and lists each agent by name with its description',
      ),
    ],
  },
  {
    id: 'P2',
    name: 'New agent row not rendered for Admins',
    edits: [{ file: ITEM, find: NEW_ROW, replace: '' }],
    kills: [picker('Admin: New agent is the last row')],
  },
  {
    id: 'P3',
    name: 'New agent row placed before the agent rows',
    edits: [
      { file: ITEM, find: NEW_ROW, replace: '' },
      {
        file: ITEM,
        find: '      {agentPicker ? (\n',
        replace: `${NEW_ROW}      {agentPicker ? (\n`,
      },
    ],
    kills: [
      picker('Admin: New agent is the last row'),
      picker('Admin: New agent stays last while searching, and the search never hides it'),
    ],
  },
  {
    id: 'P4',
    name: 'New agent row filtered by the search text',
    edits: [
      {
        file: ITEM,
        find: NEW_ROW,
        replace: '      {agentPicker && !searchValue && <MindStoneNewAgentRow />}\n',
      },
    ],
    kills: [picker('Admin: New agent stays last while searching, and the search never hides it')],
  },
  {
    id: 'P5',
    name: 'one-agent single row kept for Admins',
    edits: [
      {
        file: ITEM,
        find: '  const onlyModel = hasGroupedSpecs || isAdmin ? undefined : mindStoneOnlyModel(endpoint);\n',
        replace:
          '  const onlyModel = hasGroupedSpecs ? undefined : mindStoneOnlyModel(endpoint);\n',
      },
    ],
    kills: [
      picker('Admin, only the default agent: the row opens the menu with that agent and New agent'),
    ],
  },
  {
    id: 'P6',
    name: 'New agent row shown to every role',
    edits: [
      {
        file: ITEM,
        find: '  const isAdmin = user?.role === SystemRoles.ADMIN;\n',
        replace: '  const isAdmin = true;\n',
      },
    ],
    kills: [
      userPicker('User, one agent: one row that selects it, no menu, no New agent'),
      userPicker('User, two agents: the menu as today, no heading, no New agent'),
    ],
  },
  {
    id: 'P7',
    name: 'one-agent rule dropped for everyone',
    edits: [
      {
        file: ITEM,
        find: '  const onlyModel = hasGroupedSpecs || isAdmin ? undefined : mindStoneOnlyModel(endpoint);\n',
        replace: '  const onlyModel: string | undefined = undefined;\n',
      },
    ],
    kills: [
      userPicker('User, one agent: one row that selects it, no menu, no New agent'),
      [
        CLIENT,
        ITEM_SPEC,
        'EndpointItem an endpoint with one model gives MindStone with one agent a row that selects the agent, with no menu inside',
      ],
    ],
  },
  {
    id: 'P8',
    name: 'the menu lists every model the gateway sends',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  return agents.length > 0 ? agents : models;\n',
        replace: '  return models;\n',
      },
    ],
    kills: [picker('Admin: a provider model the gateway lists is not a row')],
  },
  {
    id: 'P9',
    name: 'New agent row waits for the names',
    edits: [
      {
        file: ITEM,
        find: NEW_ROW,
        replace: '      {agentPicker && endpoint.modelNames && <MindStoneNewAgentRow />}\n',
      },
    ],
    kills: [
      picker('Admin, names not read yet: rows show ids, New agent is there and opens the dialog'),
    ],
  },
  {
    id: 'D1',
    name: 'dialog form in the user scope',
    edits: [
      {
        file: DIALOG,
        find: '            scope="admin"\n            mode="create"\n',
        replace: '            scope="user"\n            mode="create"\n',
      },
    ],
    kills: [
      dialog(
        'the dialog holds AgentForm in the Admin scope, create mode: it reads /api/mindstone/admin/agents/options',
      ),
    ],
  },
  {
    id: 'D2',
    name: 'dialog rendered inside the menu content',
    edits: [
      {
        file: SELECTOR,
        find:
          '      {newAgentOpen && (\n' +
          '        <NewAgentDialog\n' +
          '          onClose={closeNewAgent}\n' +
          '          onCreated={handleNewAgentCreated}\n' +
          '          onCloseAutoFocus={focusTrigger}\n' +
          '        />\n' +
          '      )}\n',
        replace: '',
      },
      {
        file: ITEM,
        find: "import { useAuthContext, useFavorites, useLocalize } from '~/hooks';\n",
        replace:
          "import { useAuthContext, useFavorites, useLocalize } from '~/hooks';\n" +
          "import NewAgentDialog from '~/components/MindStone/agents/NewAgentDialog';\n",
      },
      {
        file: ITEM,
        find: '  const { openNewAgent } = useModelSelectorContext();\n  return (\n    <MenuItem\n',
        replace:
          '  const { openNewAgent, newAgentOpen, closeNewAgent, handleNewAgentCreated } =\n' +
          '    useModelSelectorContext();\n' +
          '  return (\n' +
          '    <>\n' +
          '    {newAgentOpen && (\n' +
          '      <NewAgentDialog onClose={closeNewAgent} onCreated={handleNewAgentCreated} />\n' +
          '    )}\n' +
          '    <MenuItem\n',
      },
      {
        file: ITEM,
        find: '    </MenuItem>\n  );\n};\n\n/**\n * Lazily-rendered',
        replace: '    </MenuItem>\n    </>\n  );\n};\n\n/**\n * Lazily-rendered',
      },
    ],
    kills: [picker('choosing New agent closes the menu and leaves the dialog open')],
  },
  {
    id: 'D3',
    name: 'save selects the new agent in the open conversation',
    edits: [
      {
        file: SELECTOR_CONTEXT,
        find: CHAT_AFTER_RENDER,
        replace:
          '      handleSelectModel(\n' +
          '        mappedEndpoints.find((item) => item.value === MINDSTONE_ENDPOINT) as Endpoint,\n' +
          '        model,\n' +
          '      );\n',
      },
    ],
    kills: [
      picker(
        'Save: one POST to /api/mindstone/admin/agents, then the dialog closes and a new chat opens on mindstone/<id>',
      ),
    ],
  },
  {
    id: 'D3b',
    name: 'new chat opened before the fresh model list is read',
    edits: [
      {
        file: SELECTOR_CONTEXT,
        find: CHAT_AFTER_RENDER,
        replace: '      newConversation({ preset: { endpoint: MINDSTONE_ENDPOINT, model } });\n',
      },
    ],
    kills: [
      newChat(
        'opens as a new conversation on mindstone/<id>, after the list the create read is rendered',
      ),
    ],
  },
  {
    id: 'D4',
    name: 'dialog closes on any answer, refusals included',
    edits: [
      {
        file: DIALOG,
        find: 'data-testid="ms-new-agent-dialog-body">',
        replace: 'data-testid="ms-new-agent-dialog-body" onSubmit={onClose}>',
      },
    ],
    kills: [
      dialog('a 409 name_taken shows under Name and the dialog stays open'),
      picker('a 409 name_taken shows under Name and the dialog stays open'),
    ],
  },
  {
    id: 'D5',
    name: 'Cancel not wired: the dialog stays open',
    edits: [{ file: DIALOG, find: 'onCancel={onClose}', replace: 'onCancel={() => undefined}' }],
    kills: [dialog('Cancel and Escape send no request and close the dialog')],
  },
  {
    id: 'D6',
    name: "New agent row disabled when creating isn't allowed",
    edits: [
      {
        file: ITEM,
        find: '      onClick={openNewAgent}\n',
        replace: '      onClick={openNewAgent}\n      disabled\n',
      },
    ],
    kills: [
      picker(
        "with canCreate false, New agent still opens the dialog, which shows the gateway's reason",
      ),
    ],
  },
  {
    id: 'D7',
    name: "Escape doesn't close the dialog",
    edits: [
      {
        file: DIALOG,
        find: '      onOpenChange={(open) => {\n        if (!open && !saving.current) onClose();\n      }}\n',
        replace: '      onOpenChange={() => undefined}\n',
      },
    ],
    kills: [dialog('Cancel and Escape send no request and close the dialog')],
  },
  {
    id: 'D8',
    name: 'focus not returned to the model button when the dialog closes',
    edits: [{ file: SELECTOR, find: '    triggerRef.current?.focus();\n', replace: '' }],
    kills: [
      picker(
        'focus moves into the dialog when it opens, and back to the model button when it closes',
      ),
    ],
  },
  {
    id: 'D9',
    name: "falls back to a chat on another agent when the new one isn't listed",
    edits: [
      {
        file: SELECTOR_CONTEXT,
        find: '      const listed = models?.[MINDSTONE_ENDPOINT]?.includes(model) === true;\n',
        replace: '      const listed = true;\n',
      },
    ],
    kills: [
      newChat(
        "a new agent the list doesn't name opens no chat on another agent: the conversation stays and a line says it was saved",
      ),
      newChat('a failed read of the list opens no chat either, and says the agent was saved'),
    ],
  },
  {
    id: 'D10',
    name: "the create's models read cut short by a names re-read",
    edits: [
      { file: AGENTS_API, find: '    await modelsReadsSettled(queryClient);\n', replace: '' },
    ],
    kills: [
      newChat(
        'a names read that cuts the models read short: the chat still opens on the new agent once the list names it',
      ),
      [
        CLIENT,
        API_SPEC,
        'useAgentsApi create waits for a models read already in flight, and answers only after it settles',
      ],
      [
        CLIENT,
        API_SPEC,
        'useAgentsApi update waits for a models read already in flight, and answers only after it settles',
      ],
      [
        CLIENT,
        API_SPEC,
        'useAgentsApi remove waits for a models read already in flight, and answers only after it settles',
      ],
    ],
    /** The one wait serves create, update and remove: each path's own test must fail. */
    killsAll: true,
  },
  {
    id: 'D11',
    name: 'the dialog closes on Escape while saving',
    edits: [
      {
        file: DIALOG,
        find: '        if (!open && !saving.current) onClose();\n',
        replace: '        if (!open) onClose();\n',
      },
    ],
    kills: [
      picker(
        'Escape and outside click while saving do nothing; when the save answers, the chat opens on the new agent',
      ),
    ],
  },
  {
    id: 'D12',
    name: 'saving not cleared after a refusal',
    edits: [{ file: FORM, find: '      onSavingChange?.(false);\n', replace: '' }],
    kills: [dialog('a refused save ends the save: Escape closes the dialog again')],
  },
  {
    id: 'D3c',
    name: 'the after-render queue bypassed',
    edits: [
      {
        file: CHAT_CONTEXT,
        find: '    (params: NewConversationParams) => setQueuedNewChat(params),\n',
        replace: '    (params: NewConversationParams) => newConversationRef.current(params),\n',
      },
    ],
    kills: [
      newChat(
        'opens as a new conversation on mindstone/<id>, after the list the create read is rendered',
      ),
    ],
  },
  {
    id: 'D14',
    name: "the new chat's header reads the previous agent until the selection effects catch up",
    edits: [
      {
        file: SELECTOR_CONTEXT,
        find: "      setSelectedValues({ endpoint: MINDSTONE_ENDPOINT, model, modelSpec: '' });\n",
        replace: '',
      },
    ],
    kills: [
      newHeader('from the moment the new chat renders, the header never reads the previous agent'),
    ],
  },
  {
    id: 'D16',
    name: 'an agent write leaves the names cache as it was',
    edits: [{ file: PROXY, find: '      clearNamesCache();\n', replace: '' }],
    kills: [
      afterWrite(
        'a successful POST agents clears the kept names: the next names read goes to the gateway and lists the agents as they now are',
      ),
    ],
  },
  {
    id: 'D17',
    name: 'a refused write clears the names cache',
    edits: [
      {
        file: AGENT_WRITE,
        find: '  if (status < 200 || status > 299) {\n    return false;\n  }\n',
        replace: '',
      },
    ],
    kills: [agentWrite('a refused or failed write changes nothing')],
  },
  {
    id: 'D18',
    name: 'a read clears the names cache',
    edits: [
      {
        file: AGENT_WRITE,
        find: "  if (method === 'PATCH' || method === 'DELETE') {\n",
        replace: "  if (method === 'PATCH' || method === 'DELETE' || method === 'GET') {\n",
      },
    ],
    kills: [agentWrite('a read changes nothing')],
  },
  {
    id: 'D19',
    name: 'a names read in flight when a write lands fills the names cache after it',
    edits: [
      {
        file: ROUTE,
        find: '        if (started === generation) {\n          cached = { at: Date.now(), value, ttl: CACHE_MS };\n        }\n',
        replace: '        cached = { at: Date.now(), value, ttl: CACHE_MS };\n',
      },
    ],
    kills: [
      afterWrite(
        "a names read in flight when a write lands doesn't fill the kept names after it, and a read after the write doesn't wait for it",
      ),
    ],
  },
  {
    id: 'D20',
    name: 'a names read after a write joins the read in flight from before it',
    edits: [
      {
        file: ROUTE,
        find: '  generation += 1;\n  cached = { at: 0, value: null, ttl: CACHE_MS };\n  pending = null;\n',
        replace: '  generation += 1;\n  cached = { at: 0, value: null, ttl: CACHE_MS };\n',
      },
    ],
    kills: [
      afterWrite(
        "a names read in flight when a write lands doesn't fill the kept names after it, and a read after the write doesn't wait for it",
      ),
    ],
  },
  {
    id: 'D21',
    name: 'a names read in flight when a write lands keeps its failure after it',
    edits: [
      {
        file: ROUTE,
        find: '        if (started === generation) {\n          cached = { at: Date.now(), value: NOTHING, ttl: FAILURE_CACHE_MS };\n        }\n',
        replace: '        cached = { at: Date.now(), value: NOTHING, ttl: FAILURE_CACHE_MS };\n',
      },
    ],
    kills: [
      afterWrite(
        'a names read in flight when a write lands and then failing leaves no failure kept: the next names read goes to the gateway',
      ),
    ],
  },
  {
    id: 'D22',
    name: 'an approved name change leaves the names cache as it was',
    edits: [
      {
        file: AGENT_WRITE,
        find: '    return APPROVE_PATH.test(path) && isAgentRename(body);\n',
        replace: '    return false;\n',
      },
    ],
    kills: [agentWrite('an approved agent name change changes the names')],
  },
  {
    id: 'D23',
    name: 'an approval of another kind clears the names cache',
    edits: [
      {
        file: AGENT_WRITE,
        find: '    return APPROVE_PATH.test(path) && isAgentRename(body);\n',
        replace: '    return APPROVE_PATH.test(path);\n',
      },
    ],
    kills: [agentWrite('an approval of another kind changes nothing')],
  },
  {
    id: 'D24',
    name: 'a description edit leaves the names cache as it was',
    edits: [
      {
        file: AGENT_WRITE,
        find: "  if (method === 'PATCH' && path === 'config/agents') {\n    return true;\n  }\n",
        replace: '',
      },
    ],
    kills: [agentWrite('a saved agent description changes the descriptions')],
  },
  {
    id: 'D25',
    name: "the proxy doesn't pass the gateway's answer to the names rule",
    edits: [
      {
        file: PROXY,
        find: 'status: response.status, body: answer })',
        replace: 'status: response.status })',
      },
    ],
    kills: [
      afterApproval(
        'an approved agent_rename clears the kept names: the next names read goes to the gateway and shows the new name',
      ),
    ],
  },
  {
    id: 'D26',
    name: "an approved name change leaves the chat's names as they were",
    edits: [
      {
        file: APPROVALS,
        find: '        await queryClient.invalidateQueries(NAMES_KEY);\n',
        replace: '',
      },
    ],
    kills: [
      renameNames(
        'an approved name change reads the chat names again before the page says the name changed',
      ),
    ],
  },
  {
    id: 'D27',
    name: "a saved description leaves the chat's names as they were",
    edits: [
      {
        file: DESCRIPTIONS,
        find: '      await queryClient.invalidateQueries(NAMES_KEY);\n',
        replace: '',
      },
    ],
    kills: [
      descriptionNames(
        'a saved description reads the chat names again before the field says it saved',
      ),
    ],
  },
  {
    id: 'A1',
    name: "answeredBy left out of a User's answer",
    edits: [
      {
        file: ROUTE,
        find: '  return { names: only(all.names, ids), descriptions: only(all.descriptions, ids), answeredBy };\n',
        replace:
          '  return { names: only(all.names, ids), descriptions: only(all.descriptions, ids) };\n',
      },
    ],
    kills: [
      route(
        "a User's answer says an agent outside their list is answered by default, and lists only their own agents",
      ),
    ],
  },
  {
    id: 'A2',
    name: 'Admins given answeredBy',
    edits: [
      { file: ANSWERED_BY, find: '  if (isAdmin) {\n    return undefined;\n  }\n', replace: '' },
    ],
    kills: [rule('the Admin short-cut gives no rule')],
  },
  {
    id: 'A3',
    name: "answeredBy lists the agents the User can't use",
    edits: [
      {
        file: ROUTE,
        find: ROUTE_CALL,
        replace:
          'answeredByFor({ isAdmin: isMindStoneAdmin(user), ids: new Set(Object.keys(all.names)) })',
      },
    ],
    kills: [
      [
        API,
        ROUTE_SPEC,
        `${NAMES_204} doesn't give a User an Admins-only agent's name or description, and asks the gateway with the User's own id and role`,
      ],
      route(
        "a User's answer says an agent outside their list is answered by default, and lists only their own agents",
      ),
    ],
  },
  {
    id: 'A4',
    name: 'answeredBy kept in the shared cache',
    edits: [
      {
        file: ANSWERED_BY,
        find: 'export function answeredByFor({\n',
        replace: 'let kept: MindStoneAnsweredBy | undefined;\nexport function answeredByFor({\n',
      },
      {
        file: ANSWERED_BY,
        find: '  return {\n    otherwise: MINDSTONE_ANSWERED_OTHERWISE,\n',
        replace: '  return (kept ??= {\n    otherwise: MINDSTONE_ANSWERED_OTHERWISE,\n',
      },
      {
        file: ANSWERED_BY,
        find: '    listed: Array.from(ids).filter((id) => AGENT_MODEL.test(id)),\n  };\n}\n',
        replace: '    listed: Array.from(ids).filter((id) => AGENT_MODEL.test(id)),\n  });\n}\n',
      },
    ],
    kills: [rule('nothing is kept from one call to the next: each rule is made from its own ids')],
  },
  {
    id: 'A5',
    name: 'answeredBy sent with an empty list when the read fails',
    edits: [
      {
        file: ANSWERED_BY,
        find: '  if (ids === undefined) {\n    return undefined;\n  }\n',
        replace:
          '  if (ids === undefined) {\n    return { otherwise: MINDSTONE_ANSWERED_OTHERWISE, listed: [] };\n  }\n',
      },
    ],
    kills: [rule("a list that couldn't be read gives no rule, never an empty one")],
  },
  {
    id: 'A6',
    name: 'listed takes ids the names rule refuses',
    edits: [
      {
        file: ANSWERED_BY,
        find: '    listed: Array.from(ids).filter((id) => AGENT_MODEL.test(id)),\n',
        replace: "    listed: Array.from(ids).filter((id) => id.startsWith('mindstone/')),\n",
      },
    ],
    kills: [rule('only ids by the names rule are listed: a malformed id is not repeated back')],
  },
  {
    id: 'H1',
    name: 'answeredBy ignored by the hook',
    edits: [
      {
        file: NAMES_HOOK,
        find: '    () => mindStoneAgentName(endpoint, model, names, answeredBy),\n',
        replace: '    () => mindStoneAgentName(endpoint, model, names),\n',
      },
    ],
    kills: [hook("an agent outside the User's list reads default's name"), ...SITE_KILLS],
  },
  {
    id: 'H2',
    name: "answeredBy applied before the agent's own name",
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const answering = names?.[model] === undefined ? answeringModel(model, answeredBy) : model;\n',
        replace: '  const answering = answeringModel(model, answeredBy);\n',
      },
    ],
    kills: [hook('an agent in the names keeps its own name')],
  },
  {
    id: 'H3',
    name: 'ua- ids relabelled',
    edits: [
      {
        file: NAMES_HOOK,
        find: "  if (rule === null || !model.startsWith('mindstone/') || spellsUserAgent(model)) {\n",
        replace: "  if (rule === null || !model.startsWith('mindstone/')) {\n",
      },
    ],
    kills: [hook('a ua- id is never relabelled')],
  },
  {
    id: 'H4',
    name: 'relabelled when there is no answeredBy',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  const rule = answeredBy ?? null;\n',
        replace: "  const rule = answeredBy ?? { otherwise: 'mindstone/default', listed: [] };\n",
      },
    ],
    kills: [hook('no answeredBy (Admin, failed read): a model in neither list keeps the sender')],
  },
  {
    id: 'H5',
    name: "the model id shown when default's name is unknown",
    edits: [
      {
        file: NAMES_HOOK,
        find: '  return agentDisplayName(name);\n',
        replace: '  return agentDisplayName(name ?? model);\n',
      },
    ],
    kills: [hook("default's name unknown: the sender, never the model id")],
  },
  {
    id: 'H6',
    name: 'an agent in listed with no name reads as the default agent',
    edits: [
      {
        file: NAMES_HOOK,
        find: '  return rule.listed.includes(model) ? model : rule.otherwise;\n',
        replace: '  return rule.otherwise;\n',
      },
    ],
    kills: [
      hook("an agent in listed with no name yet keeps the sender (never the default agent's name)"),
    ],
  },
  {
    id: 'H7',
    name: 'a ua- id in another case or spelling relabelled',
    edits: [
      {
        file: NAMES_HOOK,
        find:
          '  const folded = model\n' +
          "    .normalize('NFKC')\n" +
          "    .replace(/[\\s\\p{Cc}\\p{Cf}]/gu, '')\n" +
          '    .toLowerCase();\n',
        replace: '  const folded = model;\n',
      },
    ],
    kills: [
      hook("a ua- id in another spelling is never relabelled, whether or not Users' agents are on"),
    ],
  },
  {
    id: 'S1',
    name: 'reply header ignores the agent name',
    edits: [
      {
        file: MESSAGE_ACTIONS,
        find: '      return agentName?.text ?? message?.sender;\n',
        replace: '      return message?.sender;\n',
      },
    ],
    kills: [SITE_KILLS[0]],
  },
  {
    id: 'S2',
    name: 'row ignores the agent name',
    edits: [
      {
        file: CONVO,
        find: '          agentName={agentName?.full}\n',
        replace: '          agentName={undefined}\n',
      },
    ],
    kills: [SITE_KILLS[1]],
  },
  {
    id: 'S3',
    name: 'search result ignores the agent name',
    edits: [
      {
        file: SEARCH_MESSAGE,
        find: "    return agentName?.text ?? message?.sender ?? '';\n",
        replace: "    return message?.sender ?? '';\n",
      },
    ],
    kills: [SITE_KILLS[2]],
  },
  {
    id: 'S4',
    name: 'icon tooltip ignores the agent name',
    edits: [
      {
        file: CONVO_ICON,
        find: '      label={agentName?.full}\n',
        replace: '      label={undefined}\n',
      },
    ],
    kills: [SITE_KILLS[3]],
  },
  {
    id: 'C1',
    name: "a model override added to the MindStone endpoint's request params",
    edits: [
      {
        file: YAML,
        find: '      addParams:\n        maxRetries: 0\n',
        replace:
          '      addParams:\n        maxRetries: 0\n        metadata:\n          model: provider/model-x\n',
      },
    ],
    kills: [
      wire('a chat turn names mindstone/researcher and sends no model override'),
      wire('a title request names mindstone/title and sends no model override'),
      wire('a summary request names mindstone/summary and sends no model override'),
    ],
    /** C1 must fail all three request kinds, not just one. */
    killsAll: true,
  },
  {
    id: 'C2',
    name: 'titles sent to another model',
    edits: [
      {
        file: YAML,
        find: "      titleModel: 'mindstone/title'\n",
        replace: "      titleModel: 'provider/model-x'\n",
      },
    ],
    kills: [wire('a title request names mindstone/title and sends no model override')],
  },
  {
    id: 'C3',
    name: 'summaries sent to another model',
    edits: [
      {
        file: YAML,
        find: "  model: 'mindstone/summary'\n",
        replace: "  model: 'provider/model-x'\n",
      },
    ],
    kills: [wire('a summary request names mindstone/summary and sends no model override')],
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
      `FAIL usage: node scripts/mindstone-agent-picker-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agent-picker-mutation-'));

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

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Throws when the file does not parse as what it is. */
function checkParses(path) {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.json')) {
    JSON.parse(text);
    return;
  }
  if (path.endsWith('.yaml')) {
    yaml.load(text);
    return;
  }
  if (path.endsWith('.js')) {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    return;
  }
  const result = ts.transpileModule(text, {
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

/**
 * Runs the given spec files of one workspace in one jest run; returns, per file, whether its suite
 * ran and { name -> { status, assertion } }.
 */
function runSpecs(workspace, files, namesByFile) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', ...files, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    { cwd: join(ROOT, workspace), encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return new Map(files.map((file) => [file, { ran: false, results: {} }]));
  }
  const byFile = new Map();
  for (const file of files) {
    const suite = report.testResults.find((r) => r.name.endsWith(file));
    const ran =
      Boolean(suite) &&
      !/Test suite failed to run/.test(suite.message ?? '') &&
      (suite.assertionResults ?? []).length > 0;
    const results = {};
    for (const name of namesByFile.get(file) ?? []) {
      const found = suite?.assertionResults?.find((r) => r.fullName === name);
      results[name] = found
        ? {
            status: found.status,
            assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
          }
        : { status: 'missing', assertion: false };
    }
    byFile.set(file, { ran, results });
  }
  return byFile;
}

/** Runs every named test, grouped by workspace; returns [workspace, file, name, ran, result] rows. */
function runKills(kills) {
  const byWorkspace = new Map();
  for (const [workspace, file, name] of kills) {
    if (!byWorkspace.has(workspace)) byWorkspace.set(workspace, new Map());
    const files = byWorkspace.get(workspace);
    files.set(file, [...new Set([...(files.get(file) ?? []), name])]);
  }
  const rows = [];
  for (const [workspace, files] of byWorkspace) {
    const results = runSpecs(workspace, [...files.keys()], files);
    for (const [file, names] of files) {
      const { ran, results: byName } = results.get(file);
      for (const name of names) rows.push([workspace, file, name, ran, byName[name]]);
    }
  }
  return rows;
}

let problems = 0;
const table = [];

console.log('-- control run (unmutated)');
const controlKills = [...selected.flatMap((m) => m.kills), ...CONTROLS];
for (const [, file, name, ran, result] of runKills(controlKills)) {
  if (!ran || result.status !== 'passed') {
    problems += 1;
    console.log(
      `FAIL control ${file}: "${name}" is ${ran ? result.status : 'not run'} on the unmutated code`,
    );
  }
}
await tick();
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log(
  'ok control: every named test passes on the unmutated code, and the positive control sees an override',
);

for (const mutant of selected) {
  const originals = new Map();
  let applied = true;
  for (const edit of mutant.edits) {
    const path = join(ROOT, edit.file);
    if (!originals.has(path)) originals.set(path, readFileSync(path, 'utf8'));
    const current = readFileSync(path, 'utf8');
    const count = current.split(edit.find).length - 1;
    if (count !== 1) {
      applied = false;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${edit.file}`,
      );
      break;
    }
    mutated.set(path, originals.get(path));
    writeFileSync(path, current.replace(edit.find, edit.replace));
  }
  if (!applied) {
    problems += 1;
    restoreAll();
    table.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  let verdict = 'SURVIVED';
  try {
    for (const path of originals.keys()) checkParses(path);
    const killedBy = [];
    for (const [, file, name, ran, result] of runKills(mutant.kills)) {
      if (!ran) {
        console.log(`   ${mutant.id}: ${file} did not run (crash, not a kill)`);
        continue;
      }
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    const killed = mutant.killsAll ? killedBy.length === mutant.kills.length : killedBy.length > 0;
    if (killed) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: survived${mutant.killsAll ? ` (killed by ${killedBy.length} of the ${mutant.kills.length} it must fail)` : ''}`,
      );
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restoreAll();
  }
  table.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of table) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${table.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
