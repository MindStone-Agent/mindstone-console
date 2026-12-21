#!/usr/bin/env node
/**
 * Mutation check for the Agents page's agent form, its choices and its dialogs (console #249): the
 * shared hook client/src/components/MindStone/agents/useAgentsApi.ts, the form AgentForm.tsx, its
 * choices (ModelChoice, ModelLockedNote, PersonaChoice, AccessChoice, TalksWithChoice with
 * AskSelfOption), the advanced-settings prompt it holds (AdvancedRetry.tsx), and the refusal and talk
 * helpers (agentErrors.ts, talksInput.ts); and where the form is mounted (F1, F2, F37 on): the New
 * agent page and its route, Try it, Change model, the Remove dialog (its words in the English
 * strings included), and the Agents list and agent page's Edit and Remove. Each mutant
 * breaks one rule in the real code; the test named for that rule must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`typescript.transpileModule` reports no syntax error);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The client's dependencies are already installed
 * (node_modules is shared and read-only); jest runs from client/.
 *
 *   node scripts/mindstone-agent-forms-mutation.mjs               # every mutant
 *   node scripts/mindstone-agent-forms-mutation.mjs --only F3,F4  # mutants with these ids (or names containing them)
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
const DIR = 'client/src/components/MindStone/agents';
const FORM = `${DIR}/AgentForm.tsx`;
const ERRORS = `${DIR}/agentErrors.ts`;
const TALKS_INPUT = `${DIR}/talksInput.ts`;
const TALKS = `${DIR}/TalksWithChoice.tsx`;
const MODEL = `${DIR}/ModelChoice.tsx`;
const LOCKED = `${DIR}/ModelLockedNote.tsx`;
const PERSONA = `${DIR}/PersonaChoice.tsx`;
const ACCESS = `${DIR}/AccessChoice.tsx`;
const API = `${DIR}/useAgentsApi.ts`;
const ADVANCED_RETRY = 'client/src/components/MindStone/AdvancedRetry.tsx';
const SPECS = 'src/components/MindStone/agents/__tests__';
const CREATE_SPEC = `${SPECS}/AgentForm.create.spec.tsx`;
const EDIT_SPEC = `${SPECS}/AgentForm.edit.spec.tsx`;
const ERRORS_SPEC = `${SPECS}/AgentForm.errors.spec.tsx`;
const TALKS_SPEC = `${SPECS}/TalksWithChoice.spec.tsx`;
const MODEL_SPEC = `${SPECS}/ModelChoice.spec.tsx`;
const LOCKED_SPEC = `${SPECS}/ModelLockedNote.spec.tsx`;
const PERSONA_SPEC = `${SPECS}/PersonaChoice.spec.tsx`;
const ACCESS_SPEC = `${SPECS}/AccessChoice.spec.tsx`;
const API_SPEC = `${SPECS}/useAgentsApi.spec.tsx`;
const NEW_VIEW = `${DIR}/NewAgentView.tsx`;
const TRY = `${DIR}/TryIt.tsx`;
const CHANGE = `${DIR}/ChangeModelDialog.tsx`;
const REMOVE = `${DIR}/RemoveAgentDialog.tsx`;
const LIST = 'client/src/components/MindStone/AgentsView.tsx';
const DETAIL = 'client/src/components/MindStone/AgentDetailView.tsx';
const ROUTES = 'client/src/routes/index.tsx';
const LOCALE = 'client/src/locales/en/translation.json';
const NEW_SPEC = `${SPECS}/NewAgentView.spec.tsx`;
const TRY_SPEC = `${SPECS}/TryIt.spec.tsx`;
const CHANGE_SPEC = `${SPECS}/ChangeModelDialog.spec.tsx`;
const REMOVE_SPEC = `${SPECS}/RemoveAgentDialog.spec.tsx`;
const LIST_SPEC = 'src/components/MindStone/__tests__/AgentsView.spec.tsx';
const DETAIL_SPEC = 'src/components/MindStone/__tests__/AgentDetailView.spec.tsx';
const ROUTE_SPEC = 'src/routes/__tests__/agentsRoute.spec.tsx';
const NEW_ROUTE_SPEC = 'src/routes/__tests__/agentsNewRoute.spec.tsx';

// AdvancedRetry's reason guard can only be reached on a page that holds Turn on back without a
// reason of its own; the Models page does, and it has no mutation script, so its mutant lives here.
const MODELS_SPEC = 'src/components/MindStone/__tests__/ModelsView.spec.tsx';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** Each mutant: one exact replacement, the spec it runs, and the tests (full names) any of which must kill it. */
const MUTANTS = [
  {
    id: 'F3',
    name: 'onCreated not called after a 201',
    file: FORM,
    find: '          onCreated?.(result);\n',
    replace: '',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) AgentForm renders inside any container and hands the created agent to onCreated',
    ],
  },
  {
    id: 'F4',
    name: 'the id rendered as an input in edit mode',
    file: FORM,
    find: '            <span className="break-all font-mono">{visibleText(agent.id)}</span>\n',
    replace: '            <input className="break-all font-mono" readOnly value={agent.id} />\n',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) the id is never an input'],
  },
  {
    id: 'F5',
    name: 'the purpose counter counts to 200',
    file: FORM,
    find: '              1: String(DESCRIPTION_MAX),\n',
    replace: '              1: String(200),\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) purpose shows its counter and the hint, and a line break or 161st character is refused before sending',
    ],
  },
  {
    id: 'F6',
    name: 'a line break in the purpose allowed before sending',
    file: FORM,
    find: '    if (!purposeCheck.ok && (!editing || purpose !== startPurpose)) {\n',
    replace:
      '    if (!purposeCheck.ok && !purposeCheck.lineBreak && (!editing || purpose !== startPurpose)) {\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) purpose shows its counter and the hint, and a line break or 161st character is refused before sending',
    ],
  },
  {
    id: 'F7',
    name: 'the models no longer grouped by provider',
    file: MODEL,
    find: '      {modelsByProvider(options.models).map(([provider, models]) => (\n',
    replace:
      "      {[['all', options.models] as [string, AgentModelOption[]]].map(([provider, models]) => (\n",
    spec: MODEL_SPEC,
    kills: ['ModelChoice groups by provider'],
  },
  {
    id: 'F8',
    name: 'reads images ignored',
    file: MODEL,
    find: '              ...(model.readsImages === true\n',
    replace: '              ...(false\n',
    spec: MODEL_SPEC,
    kills: ['ModelChoice shows pages, reads images and size unknown'],
  },
  {
    id: 'F9',
    name: 'the first model selected instead of defaultModelForNew',
    file: MODEL,
    find: '  if (options.defaultModelForNew && offered.includes(options.defaultModelForNew)) {\n',
    replace: '  if (false) {\n',
    spec: MODEL_SPEC,
    kills: ['ModelChoice selects defaultModelForNew'],
  },
  {
    id: 'F10',
    name: 'a model without a size shows nothing instead of size unknown',
    file: MODEL,
    find: "                : localize('com_mindstone_agents_model_size_unknown'),\n",
    replace: "                : '',\n",
    spec: MODEL_SPEC,
    kills: ['ModelChoice shows pages, reads images and size unknown'],
  },
  {
    id: 'F11',
    name: 'the model note not rendered in the User scope',
    file: MODEL,
    find: '      {options.modelNote && (\n',
    replace: '      {options.modelNote && options.idRule !== undefined && (\n',
    spec: MODEL_SPEC,
    kills: ["ModelChoice the permanence note shows in both scopes, with each scope's text"],
  },
  {
    id: 'F12',
    name: "the Admin's model note shown in the User scope",
    file: MODEL,
    find: '          {visibleText(options.modelNote)}\n',
    replace: "          {localize('com_mindstone_agents_model_fixed_admin')}\n",
    spec: MODEL_SPEC,
    kills: ["ModelChoice the permanence note shows in both scopes, with each scope's text"],
  },
  {
    id: 'F13',
    name: "the reason a new agent can't be created removed from under Save",
    file: FORM,
    find: '        {saveBlocked !== null && (\n',
    replace: '        {false && (\n',
    spec: CREATE_SPEC,
    kills: [
      "AgentForm (create) with canCreate false, Save is disabled and the options' reason is shown and linked with aria-describedby",
    ],
  },
  {
    id: 'F14',
    name: "the persona's skills line removed",
    file: PERSONA,
    find: '      {chosen && (\n',
    replace: '      {false && (\n',
    spec: PERSONA_SPEC,
    kills: ['PersonaChoice a persona shows Comes with: its skills'],
  },
  {
    id: 'F15',
    name: 'the persona choice rendered in the User scope',
    file: PERSONA,
    find: "  if (scope !== 'admin') return null;\n",
    replace: '',
    spec: PERSONA_SPEC,
    kills: ['PersonaChoice renders nothing in user scope'],
  },
  {
    id: 'F16',
    name: "a new agent's access starts at Everyone",
    file: FORM,
    find: "  const [access, setAccess] = useState<AccessValue>(adminAgent?.access ?? 'admins');\n",
    replace:
      "  const [access, setAccess] = useState<AccessValue>(adminAgent?.access ?? 'everyone');\n",
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) Who can use it starts at Admins only for a new agent'],
  },
  {
    id: 'F17',
    name: 'Chosen Users enabled',
    file: ACCESS,
    find: '          checked={false}\n          disabled\n',
    replace: '          checked={false}\n',
    spec: ACCESS_SPEC,
    kills: ['AccessChoice Chosen Users is disabled with its reason'],
  },
  {
    id: 'F18',
    name: "Chosen Users' reason removed",
    file: ACCESS,
    find: "            {localize('com_mindstone_agents_access_chosen_why')}\n",
    replace: '',
    spec: ACCESS_SPEC,
    kills: ['AccessChoice Chosen Users is disabled with its reason'],
  },
  {
    id: 'F19',
    name: 'any 403 read as the advanced-settings refusal',
    file: ERRORS,
    find: "  return refusal.status === 403 && refusal.code === 'advanced';\n",
    replace: '  return refusal.status === 403;\n',
    spec: ERRORS_SPEC,
    kills: [
      "AgentForm refusals a 403 that isn't advanced (the proxy's Forbidden) shows its words and no unlock",
    ],
  },
  {
    id: 'F21',
    name: "the User mapper drops one of the owner's other agents",
    file: TALKS_INPUT,
    find: '      .filter((other) => other.id !== agent.id)\n',
    replace:
      '      .filter((other, index) => other.id !== agent.id && index < ownAgents.length - 1)\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice userTalksInput maps talks/talksWith/talksAvailable (§3.8.5) to the same input',
      'TalksWithChoice the same structure for an admin input and a user input, differing only in data-scope',
    ],
  },
  {
    id: 'F22',
    name: "the talk control's data-scope hard-coded",
    file: TALKS,
    find: '      data-scope={scope}\n',
    replace: '      data-scope="admin"\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice the same structure for an admin input and a user input, differing only in data-scope',
    ],
  },
  {
    id: 'F23',
    name: 'a one-way pair shown as checked',
    file: TALKS,
    find: "            const checked: boolean | 'mixed' = state === 'one-way' ? 'mixed' : state === 'on';\n",
    replace:
      "            const checked: boolean | 'mixed' = state === 'one-way' ? true : state === 'on';\n",
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice a one-way row is neither checked nor unchecked (aria-checked mixed) and shows its reason',
    ],
  },
  {
    id: 'F23b',
    name: "a pair the install's list sets left changeable (reasonCode ignored)",
    file: TALKS,
    find:
      "    if (pair.reasonCode === 'install_list') {\n" +
      "      return localize('com_mindstone_agents_talks_pair_install');\n" +
      '    }\n',
    replace: '',
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice a one-way pair set by the install's list or an agent's own switch can't change here, and says where",
    ],
  },
  {
    id: 'F24',
    name: 'a one-way pair changed without the confirm',
    file: TALKS,
    find: "      setConfirm({ kind: 'pair', pair });\n",
    replace: "      setPair(pair.id, 'on', true);\n",
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice changing a one-way row opens the confirm, and cancelling sends nothing',
    ],
  },
  {
    id: 'F25',
    name: 'confirmOneWay left out of the save',
    file: TALKS_INPUT,
    find: '    body.confirmOneWay = true;\n',
    replace: '',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) confirming sends pairs.on [id] with confirmOneWay true'],
  },
  {
    id: 'F26',
    name: 'the talk controls left enabled while agents cannot talk on this install',
    file: TALKS,
    find: '  const locked = unavailable || disabled;\n',
    replace: '  const locked = disabled;\n',
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice with delegation unavailable the controls are read-only and the gateway's reason shows",
    ],
  },
  {
    id: 'F27',
    name: 'the not-remembered note removed when the switch goes back on',
    file: TALKS,
    find: '        {forgetNote && (\n',
    replace: '        {false && (\n',
    spec: TALKS_SPEC,
    kills: ['TalksWithChoice turning the switch back on shows the not-remembered note before Save'],
  },
  {
    id: 'F27b',
    name: 'the switch no longer says what turning it off does',
    file: TALKS,
    find: '        {offNoteShown && (\n',
    replace: '        {false && (\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice says where it is turned off that the agent leaves the other lists and turning back on restores nothing',
    ],
  },
  {
    id: 'F28',
    name: 'turning the switch off also turns askSelf off',
    file: FORM,
    find: '            onChange={setTalks}\n',
    replace:
      '            onChange={(draft) => {\n' +
      '              setTalks(draft);\n' +
      "              if (draft.talks === 'off') setAskSelf(false);\n" +
      '            }}\n',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) turning the switch off sends no askSelf'],
  },
  {
    id: 'F29',
    name: 'More options open by default',
    file: FORM,
    find: '  const [moreOpen, setMoreOpen] = useState(false);\n',
    replace: '  const [moreOpen, setMoreOpen] = useState(true);\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) More options is collapsed; askSelf is off and sent only when changed',
    ],
  },
  {
    id: 'F30',
    name: 'formation sends the starter text too',
    file: FORM,
    find: "      identityMode === 'starter' ? { mode: 'starter', text: shownIdentity } : { mode: 'formation' };\n",
    replace:
      "      identityMode === 'starter' ? { mode: 'starter', text: shownIdentity } : ({ mode: 'formation', text: shownIdentity } as StarterIdentity);\n",
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) formation sends { mode: formation } and no text'],
  },
  {
    id: 'F31',
    name: 'the starter identity limit raised to 40,000 characters',
    file: FORM,
    find: 'export const IDENTITY_MAX = 4000;\n',
    replace: 'export const IDENTITY_MAX = 40000;\n',
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) text over 4,000 characters is refused before sending'],
  },
  {
    id: 'F32',
    name: 'the identity step rendered in the User scope',
    file: FORM,
    find: '      {isAdmin && !editing && (\n',
    replace: '      {!editing && (\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) user scope shows name, purpose and model only, and its body has no access, persona, identity or talks',
    ],
  },
  {
    id: 'F33',
    name: "a refusal's field ignored (every sentence above Save)",
    file: ERRORS,
    find: '    if (field !== undefined && known.includes(field)) {\n',
    replace: '    if (false) {\n',
    spec: ERRORS_SPEC,
    kills: [
      "AgentForm refusals each code's sentence shows under its field: name_taken",
      "AgentForm refusals each code's sentence shows under its field: purpose_invalid",
      "AgentForm refusals each code's sentence shows under its field: delegate_unknown",
    ],
  },
  {
    id: 'F34',
    name: "a 412 shows the gateway's text instead of the reload sentence",
    file: ERRORS,
    find: "    return { fields: {}, general: localize('com_mindstone_agents_stale'), stale: true };\n",
    replace: "    return { fields: {}, general: refusal.error ?? '', stale: true };\n",
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals 412 shows the reload sentence with a Reload button that reads the agent again',
    ],
  },
  {
    id: 'F35',
    name: "the User cap's sentence replaced by a generic one",
    file: ERRORS,
    find: '    place(refusal.field, refusal.error);\n',
    replace:
      "    place(refusal.field, refusal.code === 'limit_reached' ? localize('com_mindstone_agents_save_failed') : refusal.error);\n",
    spec: ERRORS_SPEC,
    kills: ["AgentForm refusals user scope: limit_reached shows the gateway's sentence"],
  },
  {
    id: 'F36',
    name: 'the form reset after a refused save',
    file: FORM,
    find: '      setErrors(shown);\n',
    replace: "      setErrors(shown);\n      setName('');\n      setPurpose('');\n",
    spec: ERRORS_SPEC,
    kills: ["AgentForm refusals a 502 shows the save-failed sentence and keeps the form's values"],
  },
  {
    id: 'F40',
    name: "a pair row's name shown without visibleText",
    file: TALKS,
    find: '{visibleText(pair.name)}</span>',
    replace: '{pair.name}</span>',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) an agent or persona name with markup or hidden characters shows as plain text',
    ],
  },
  {
    id: 'F41',
    name: "a User's agent offered a persona",
    file: FORM,
    find:
      '      {isAdmin && ((options.personas ?? []).length > 0 || adminAgent?.persona) && (\n' +
      '        <PersonaChoice\n' +
      '          scope={scope}\n',
    replace:
      '      {(options.personas !== undefined || adminAgent?.persona || true) && (\n' +
      '        <PersonaChoice\n' +
      '          scope="admin"\n',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) user agent: name, purpose and talks only'],
  },
  {
    id: 'F42',
    name: 'an unchanged name sent with every change',
    file: FORM,
    find: '    if (trimmed && trimmed !== agent.name) body.name = trimmed;\n',
    replace: '    if (trimmed) body.name = trimmed;\n',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) changing only the purpose sends { purpose } and ifMatch=<etag>'],
  },
  {
    id: 'F43',
    name: 'a change sent without the etag',
    file: API,
    find: 'request.patch(agentPath(scope, agent.id, agent.etag), body)',
    replace: 'request.patch(agentPath(scope, agent.id), body)',
    spec: API_SPEC,
    kills: ['useAgentsApi update and remove put the etag in ifMatch, encoded; create sends none'],
  },
  {
    id: 'F44',
    name: 'every pair sent, changed or not',
    file: TALKS_INPUT,
    find: "      if (chosen === undefined || chosen === baseline[pair.id] || chosen === 'one-way') continue;\n",
    replace: "      if (chosen === undefined || chosen === 'one-way') continue;\n",
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) unchecking B sends pairs.off [B] and names no other pair'],
  },
  {
    id: 'F45',
    name: "the locked model's explanation shown only with Change model",
    file: LOCKED,
    find: "        {localize(\n          scope === 'admin'\n",
    replace: "        {onChangeModel !== undefined && localize(\n          scope === 'admin'\n",
    spec: LOCKED_SPEC,
    kills: ['ModelLockedNote always shows the explanation'],
  },
  {
    id: 'F46',
    name: 'Change model shown in the User scope',
    file: LOCKED,
    find: "  const canChange = scope === 'admin' && onChangeModel !== undefined;\n",
    replace: '  const canChange = onChangeModel !== undefined;\n',
    spec: LOCKED_SPEC,
    kills: ['ModelLockedNote Admin: Change model button; user: none'],
  },
  {
    id: 'F49',
    name: 'the rename note removed from under Name',
    file: FORM,
    find: "          {editing && isAdmin ? ` ${localize('com_mindstone_agents_rename_note')}` : ''}\n",
    replace: "          {''}\n",
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) the rename note shows under Name in edit mode'],
  },
  {
    id: 'F57',
    name: "the chat's agent names not read again after a write",
    file: API,
    find: '      queryClient.invalidateQueries(NAMES_KEY),\n',
    replace: '',
    spec: API_SPEC,
    kills: [
      "useAgentsApi create, update and remove each invalidate the scope's list, ['mindstoneModelNames'] and [QueryKeys.models]",
    ],
  },
  {
    id: 'F58',
    name: "the User scope reads the Admin's path",
    file: API,
    find: "  user: '/api/mindstone/agents',\n",
    replace: "  user: '/api/mindstone/admin/agents',\n",
    spec: API_SPEC,
    kills: [
      'useAgentsApi admin reads /api/mindstone/admin/agents and /options; user reads /api/mindstone/agents and /options',
    ],
  },
  {
    id: 'F59',
    name: 'one list query key shared by both scopes',
    file: API,
    find: "  return ['mindstoneAgents', scope] as const;\n",
    replace: "  return ['mindstoneAgents'] as const;\n",
    spec: API_SPEC,
    kills: ["useAgentsApi the two scopes' caches never mix"],
  },
  {
    id: 'F60',
    name: 'the etag not URI-encoded (its quotes reach the proxy raw)',
    file: API,
    find: '?ifMatch=${encodeURIComponent(etag)}',
    replace: '?ifMatch=${etag}',
    spec: API_SPEC,
    kills: ['useAgentsApi update and remove put the etag in ifMatch, encoded; create sends none'],
  },
  {
    id: 'F61',
    name: 'the persona step keyed on the scope instead of the options',
    file: FORM,
    find: '      {isAdmin && ((options.personas ?? []).length > 0 || adminAgent?.persona) && (\n',
    replace: '      {isAdmin && (\n',
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) options without personas render no persona step'],
  },
  {
    id: 'F62',
    name: 'askSelf dropped from the create body',
    file: FORM,
    find: '    if (askSelf) body.askSelf = true;\n',
    replace: '',
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) the create body carries every field of POST /admin/agents (§3.1)'],
  },
  {
    id: 'F63',
    name: "Chosen Users' described-by reason removed",
    file: ACCESS,
    find: '          aria-describedby={chosenWhyId}\n',
    replace: '',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) every disabled control has a described-by reason'],
  },
  {
    id: 'F65',
    name: 'the advanced-settings grant posted before every create',
    file: API,
    find: '      const result = await request.post(base, body);\n',
    replace:
      "      await request.post('/api/mindstone/admin/permissions/advanced', {}).catch(() => undefined);\n" +
      '      const result = await request.post(base, body);\n',
    spec: API_SPEC,
    kills: ['useAgentsApi no write posts permissions/advanced unless a 403 advanced came first'],
  },

  // Review round 1.
  {
    id: 'R3',
    name: 'a User-scope 403 advanced read as the unlock (silence, no sentence)',
    file: ERRORS,
    find: "  if (isAdvancedRefusal(error) && known.includes('access')) {\n",
    replace: '  if (isAdvancedRefusal(error)) {\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the User scope never shows the unlock: a 403 advanced shows its sentence',
    ],
  },
  {
    id: 'R4',
    name: 'an invalid purpose as the only change reads as nothing changed',
    file: FORM,
    find: '    editing && Object.keys(pending).length === 0 && !purposeBad && !nameEmptied;\n',
    replace: '    editing && Object.keys(pending).length === 0 && !nameEmptied;\n',
    spec: EDIT_SPEC,
    kills: [
      "AgentForm (edit) an invalid purpose as the only change says what's wrong, not that nothing changed",
    ],
  },
  {
    id: 'R5',
    name: 'a cleared name skipped silently when editing',
    file: FORM,
    find: '    if ((!editing || nameEmptied) && !name.trim()) {\n',
    replace: '    if (!editing && !name.trim()) {\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a cleared name is refused before sending, alone or beside another change',
    ],
  },
  {
    id: 'R6',
    name: "each scope's off note swapped for the other's",
    file: TALKS,
    find:
      '              input.remembersPairs\n' +
      "                ? 'com_mindstone_agents_talks_off_note_user'\n" +
      "                : 'com_mindstone_agents_talks_off_note',\n",
    replace:
      '              input.remembersPairs\n' +
      "                ? 'com_mindstone_agents_talks_off_note'\n" +
      "                : 'com_mindstone_agents_talks_off_note_user',\n",
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice Admin scope: the off note stays while the switch is off and never says the User scope's words",
      'TalksWithChoice User scope: off only pauses asking, and turning it back on brings back the saved pair choices',
    ],
  },
  {
    id: 'R7',
    name: "the Admin's not-remembered note shown in the User scope",
    file: TALKS,
    find: '  const forgetNote = switchedBackOn && !input.remembersPairs;\n',
    replace: '  const forgetNote = switchedBackOn;\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice User scope: off only pauses asking, and turning it back on brings back the saved pair choices',
    ],
  },
  {
    id: 'R8',
    name: "a User's switch back on checks every pair instead of the saved choices",
    file: TALKS,
    find: "              input.talks === 'on' || input.remembersPairs ? pair.state : ('on' as const),\n",
    replace: "              input.talks === 'on' ? pair.state : ('on' as const),\n",
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice User scope: off only pauses asking, and turning it back on brings back the saved pair choices',
    ],
  },
  {
    id: 'R9',
    name: "a User's switch back on compared with every pair on (sends pairs nobody changed)",
    file: TALKS_INPUT,
    find: "  const switchedOn = draft.talks === 'on' && input.talks !== 'on' && !input.remembersPairs;\n",
    replace: "  const switchedOn = draft.talks === 'on' && input.talks !== 'on';\n",
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice User scope: off only pauses asking, and turning it back on brings back the saved pair choices',
    ],
  },
  {
    id: 'R10',
    name: "a paused User agent's pairs read from talksWith instead of the kept choices",
    file: TALKS_INPUT,
    find: '            switchOn\n              ? talksWith.has(other.id)\n',
    replace: '            true\n              ? talksWith.has(other.id)\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice User scope: off only pauses asking, and turning it back on brings back the saved pair choices',
    ],
  },
  {
    id: 'R11',
    name: 'the off note hidden while the switch is off',
    file: TALKS,
    find: "  const offNoteShown = value.talks !== 'config' && !forgetNote;\n",
    replace: "  const offNoteShown = value.talks === 'on' && !forgetNote;\n",
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice Admin scope: the off note stays while the switch is off and never says the User scope's words",
    ],
  },
  {
    id: 'R12',
    name: 'the switch described by a note that is not shown',
    file: TALKS,
    find: '  else if (forgetNote) switchReasonId = onNoteId;\n',
    replace: '  else if (forgetNote) switchReasonId = offNoteId;\n',
    spec: TALKS_SPEC,
    kills: ['TalksWithChoice every aria-describedby in the control names an element that is shown'],
  },
  {
    id: 'R13',
    name: 'a persona the options no longer offer shown as None',
    file: PERSONA,
    find: '        {missing && (\n',
    replace: '        {false && (\n',
    spec: PERSONA_SPEC,
    kills: [
      'PersonaChoice a persona the options no longer offer shows as "<name> (not available)", not None',
    ],
  },
  {
    id: 'R14',
    name: 'the persona step shown for an empty persona list',
    file: FORM,
    find: '      {isAdmin && ((options.personas ?? []).length > 0 || adminAgent?.persona) && (\n',
    replace: '      {isAdmin && (options.personas !== undefined || adminAgent?.persona) && (\n',
    spec: CREATE_SPEC,
    kills: ['AgentForm (create) options with an empty persona list render no persona step'],
  },
  {
    id: 'R15',
    name: "an Admin agent's fields taken in the User scope",
    file: FORM,
    find: '  const adminAgent = isAdmin && isAdminAgent(agent) ? agent : undefined;\n',
    replace: '  const adminAgent = isAdminAgent(agent) ? agent : undefined;\n',
    spec: EDIT_SPEC,
    kills: [
      "AgentForm (edit) a User-scope form never takes an Admin agent's placeholder name or fields",
    ],
  },
  {
    id: 'R16',
    name: 'the id rule read on with its capital (two colons in one line)',
    file: FORM,
    find: '              0: sentenceTail(visibleText(options.idRule)),\n',
    replace: '              0: visibleText(options.idRule),\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) before saving, the id rule (options.idRule) shows under Name; after 201 the id is shown read-only and has no input',
    ],
  },
  {
    id: 'R17',
    name: "the other agent's switch reason without its name",
    file: TALKS,
    find: "      return localize('com_mindstone_agents_talks_pair_askable', { 0: visibleText(pair.name) });\n",
    replace: "      return localize('com_mindstone_agents_talks_pair_askable');\n",
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice a one-way pair set by the install's list or an agent's own switch can't change here, and says where",
    ],
  },
  {
    id: 'R18',
    name: 'the ready line names the id instead of the name',
    file: FORM,
    find: "          {localize('com_mindstone_agents_created', { 0: visibleText(created.name) })}\n",
    replace:
      "          {localize('com_mindstone_agents_created', { 0: visibleText(created.id) })}\n",
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) before saving, the id rule (options.idRule) shows under Name; after 201 the id is shown read-only and has no input',
    ],
  },
  {
    id: 'R19',
    name: 'the line about agents whose own switch is off removed',
    file: TALKS,
    find: '        {othersOffNote && (\n',
    replace: '        {false && (\n',
    spec: TALKS_SPEC,
    kills: [
      'TalksWithChoice a new agent, or one switched back on, says pairs with agents whose switch is off stay off',
    ],
  },
  {
    id: 'R22',
    name: 'a second submit while a save is in flight sends again',
    file: FORM,
    find: '    if (inFlight.current) return;\n',
    replace: '',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight a second submit while a save is in flight sends nothing',
    ],
  },
  {
    id: 'R23',
    name: '"Make it two-way" enabled while a save is in flight',
    file: TALKS,
    find: "              onClick={() => choose('on')}\n              disabled={disabled}\n",
    replace: "              onClick={() => choose('on')}\n",
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight the one-way confirm buttons are disabled while a save is in flight',
    ],
  },
  {
    id: 'R24',
    name: '"Turn it off both ways" enabled while a save is in flight',
    file: TALKS,
    find: "              onClick={() => choose('off')}\n              disabled={disabled}\n",
    replace: "              onClick={() => choose('off')}\n",
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight the one-way confirm buttons are disabled while a save is in flight',
      'AgentForm (edit) a save in flight the race: a refusal that arrives after the form changed sends exactly the saves clicked',
    ],
  },
  {
    id: 'R25',
    name: "the confirm's Cancel enabled while a save is in flight",
    file: TALKS,
    find: '              onClick={() => setConfirm(null)}\n              disabled={disabled}\n',
    replace: '              onClick={() => setConfirm(null)}\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight the one-way confirm buttons are disabled while a save is in flight',
    ],
  },
  {
    id: 'R26',
    name: "a paused User agent's pair read from its own side only",
    file: TALKS_INPUT,
    find: '              : !(offWith.has(other.id) || (other.talksOffWith ?? []).includes(agent.id))\n',
    replace: '              : !offWith.has(other.id)\n',
    spec: TALKS_SPEC,
    kills: ["TalksWithChoice a paused User agent's pair reads off when either side turned it off"],
  },
  {
    id: 'R27',
    name: 'the note about other agents shown with no other agents',
    file: TALKS,
    find: "    value.talks === 'on' && input.pairs.length > 0 && (input.isNew === true || switchedBackOn);\n",
    replace: "    value.talks === 'on' && (input.isNew === true || switchedBackOn);\n",
    spec: TALKS_SPEC,
    kills: ['TalksWithChoice a new agent with no other agents says nothing about their switches'],
  },
  {
    id: 'R28',
    name: 'a proper noun at the start of the id rule lowered',
    file: FORM,
    find: '  return /^[A-Z][a-z]*\\b/.test(text)',
    replace: '  return /^[A-Z][a-z]/.test(text)',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) the id rule reads on after "Its id is" with only a common first word lowered',
    ],
  },
  // Review round 4: the grant never saves.
  {
    id: 'G1',
    name: 'the grant also saves (create)',
    file: FORM,
    find: '                  setGranted(true);\n',
    replace: '                  setGranted(true);\n                  submitNow();\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals turning advanced settings on sends no save: only the grant route is called until Save',
    ],
  },
  {
    id: 'G1b',
    name: 'the grant also saves (edit, after the form changed)',
    file: FORM,
    find: '                  setGranted(true);\n',
    replace: '                  setGranted(true);\n                  submitNow();\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight the race: a refusal that arrives after the form changed sends exactly the saves clicked',
    ],
  },
  {
    id: 'G2',
    name: 'the unlock left up after the grant',
    file: FORM,
    find: '                onGranted: () => {\n                  setErrors(null);\n',
    replace: '                onGranted: () => {\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals turning advanced settings on sends no save: only the grant route is called until Save',
    ],
  },
  {
    id: 'G3',
    name: 'no "Save again to apply" line after the grant',
    file: FORM,
    find: '      {granted && (\n',
    replace: '      {false && (\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals turning advanced settings on sends no save: only the grant route is called until Save',
      'AgentForm refusals after the grant, Save sends the form on screen, once',
    ],
  },
  {
    id: 'G4',
    name: 'the unlock offered after the form went back to Admins only',
    file: FORM,
    find: "          errors?.advanced && access === 'everyone'\n",
    replace: '          errors?.advanced\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals switching to Admins only after the refusal withdraws the unlock, and Save sends with no grant',
    ],
  },
  {
    id: 'R2',
    name: 'a second 403 advanced re-sends by itself',
    file: FORM,
    find: '      setErrors(shown);\n',
    replace:
      '      setErrors(shown);\n' +
      '      if (shown.advanced) void Promise.resolve().then(() => submitNow());\n',
    spec: ERRORS_SPEC,
    kills: ['AgentForm refusals a second 403 advanced never re-sends by itself'],
  },
  {
    id: 'G5',
    name: "a multi-field 422 item named by path isn't placed under its field",
    file: ERRORS,
    find: "          const field = [item.field, item.path].find((value) => typeof value === 'string');\n",
    replace: "          const field = [item.field].find((value) => typeof value === 'string');\n",
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals a multi-field 422 that names each item by path is placed the same way',
    ],
  },
  {
    id: 'G6',
    name: "a new agent's pair with a switch-off agent shown as on",
    file: TALKS_INPUT,
    find: "      return theirs === undefined || theirs === 'on'\n",
    replace: '      return true\n',
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice a new agent's pair with an agent whose own switch is off starts off, can't be turned on, and says why",
    ],
  },
  {
    id: 'G7',
    name: "a new agent's pair with a switch-off agent left changeable without its reason",
    file: TALKS,
    find:
      '    if (pair.otherSwitchOff) {\n' +
      "      return localize('com_mindstone_agents_talks_pair_other_off', { 0: visibleText(pair.name) });\n" +
      '    }\n',
    replace: '',
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice a new agent's pair with an agent whose own switch is off starts off, can't be turned on, and says why",
    ],
  },
  {
    id: 'G8',
    name: "a pair that is off only because the other agent's switch is off sent as a choice",
    file: TALKS_INPUT,
    find: "    .filter(([id, state]) => state === 'off' && !fixed.has(id))\n",
    replace: "    .filter(([, state]) => state === 'off')\n",
    spec: TALKS_SPEC,
    kills: [
      "TalksWithChoice a new agent's pair with an agent whose own switch is off starts off, can't be turned on, and says why",
    ],
  },
  {
    id: 'G9',
    name: "the new-agent form doesn't read the other agents' switches",
    file: FORM,
    find: '        : adminNewTalksInput(options, adminAgents);\n',
    replace: '        : adminNewTalksInput(options);\n',
    spec: CREATE_SPEC,
    kills: [
      "AgentForm (create) a new agent reads the agents list: a pair with an agent whose switch is off starts off and isn't sent",
    ],
  },
  {
    id: 'G10',
    name: 'a failed read of the agents list leaves the new-agent form loading',
    file: FORM,
    find: '    api.list.data === undefined && (userEdit || (adminCreate && !api.list.isError));\n',
    replace: '    api.list.data === undefined && (userEdit || adminCreate);\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) the agents list could not be read the form still opens, every pair shown on with the others-off note, and no pairs are sent',
      'AgentForm (create) the agents list could not be read a refused save sends no pairs, shows the refusal, and shows no created screen',
    ],
  },
  {
    id: 'G11',
    name: 'a save leaves the grant status shown',
    file: FORM,
    find: '    setGranted(false);\n',
    replace: '',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight a Save that succeeds after the grant shows Saved and drops the grant status',
    ],
  },
  {
    id: 'G12',
    name: "a new agent's pair with a config-set switch read as switched off",
    file: TALKS_INPUT,
    find:
      "      if (theirs === 'config') {\n" +
      "        return { id: agent.id, name: agent.name, state: 'off', otherSwitchConfig: true };\n" +
      '      }\n',
    replace: '',
    spec: CREATE_SPEC,
    kills: [
      "AgentForm (create) a pair with an agent whose switch is set in the config is locked, says the form doesn't set it, and isn't sent",
    ],
  },
  {
    id: 'G13',
    name: 'Save left enabled while the grant runs',
    file: FORM,
    find:
      '  } else if (granting) {\n' +
      "    saveBlocked = localize('com_mindstone_agents_waiting_for_advanced');\n",
    replace: '',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the grant and a save never run together while the grant runs, Save waits and says why, and neither a click nor a submit sends',
    ],
  },
  {
    id: 'G14',
    name: 'a submit while the grant runs sends a save',
    file: FORM,
    find: '    if (granting) return;\n',
    replace: '',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the grant and a save never run together while the grant runs, Save waits and says why, and neither a click nor a submit sends',
    ],
  },
  {
    id: 'G15',
    name: 'Turn on left enabled while a save runs',
    file: ACCESS,
    find:
      '          disabled={disabled}\n' +
      "          disabledReason={localize('com_mindstone_agents_access_unlock_saving')}\n",
    replace: "          disabledReason={localize('com_mindstone_agents_access_unlock_saving')}\n",
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the grant and a save never run together while a save runs, Turn on waits and says why; a refused save gives it back',
    ],
  },
  {
    id: 'G16',
    name: 'a grant that never answers is never given up, so Save waits for ever',
    file: ADVANCED_RETRY,
    find: '            timedOut = true;\n            controller.abort();\n',
    replace: '            timedOut = true;\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the grant and a save never run together a grant that never answers is given up after GRANT_TIMEOUT_MS: it says so, and Save works and sends once',
    ],
  },
  // Closing review of round 5.
  {
    id: 'G17',
    name: 'a pair a later list read locks shown from the stale draft',
    file: TALKS,
    find: "              value.talks === 'off' || pair.otherSwitchOff || pair.otherSwitchConfig\n",
    replace: "              value.talks === 'off'\n",
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) a pair a later read of the list locks is shown unchecked, even from the draft made before, and is not sent',
    ],
  },
  {
    id: 'G18',
    name: 'a saved change leaves the advanced refusal and its unlock shown',
    file: FORM,
    find:
      '        const result = await api.update(agent, body as UpdateAgentBody);\n' +
      '        setErrors(null);\n',
    replace: '        const result = await api.update(agent, body as UpdateAgentBody);\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight a Save that succeeds after the refusal, with no grant, shows Saved and clears the unlock and the refusal',
    ],
  },
  {
    id: 'G19',
    name: "the unlock's Cancel no longer says why it waits",
    file: ADVANCED_RETRY,
    find:
      '            disabled={busy}\n' +
      '            aria-describedby={reasonShown ? reasonId : undefined}\n' +
      '            onClick={onCancel}\n',
    replace: '            disabled={busy}\n            onClick={onCancel}\n',
    spec: ERRORS_SPEC,
    kills: [
      'AgentForm refusals the grant and a save never run together while a save runs, Turn on waits and says why; a refused save gives it back',
    ],
  },
  {
    id: 'G20',
    name: 'a Turn on held back with no reason given links to an empty reason',
    file: ADVANCED_RETRY,
    find: '  const reasonShown = reason !== undefined;\n',
    replace: '  const reasonShown = disabled && !granting;\n',
    spec: MODELS_SPEC,
    kills: [
      'Models page: the background models (MindStone-Agent #317) a Turn on the page holds back without a reason of its own links to no reason',
    ],
  },
  {
    id: 'G21',
    name: 'a refused save resets the talk choices to where they started',
    file: FORM,
    find: '      setErrors(shown);\n',
    replace:
      '      setErrors(shown);\n' +
      '      setTalks(talksInput ? draftFromInput(talksInput) : null);\n',
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) the agents list could not be read a pair unchecked by hand is sent, and a refused save keeps the draft',
    ],
  },
  // --- AC-2b: the form mounted (New agent, Try it, Change model, Remove, Edit) ---
  {
    id: 'F1',
    name: "New agent's link points at the list",
    file: LIST,
    find: '          <Link to="/mindstone/agents/new" className={primary} data-testid="ms-agents-new">\n',
    replace:
      '          <Link to="/mindstone/agents" className={primary} data-testid="ms-agents-new">\n',
    spec: LIST_SPEC,
    kills: [
      'MindStone > Agents, New agent, Edit and Remove (console #249) New agent opens the New agent page',
    ],
  },
  {
    id: 'F2',
    name: 'the New agent route without the admin gate',
    file: ROUTES,
    find:
      '              element: (\n' +
      '                <MindStoneAdminRoute>\n' +
      '                  <MindStoneNewAgentView />\n' +
      '                </MindStoneAdminRoute>\n' +
      '              ),\n',
    replace: '              element: <MindStoneNewAgentView />,\n',
    spec: ROUTE_SPEC,
    kills: ['New agent route (console #249) the New agent page is behind the admin gate'],
  },
  {
    id: 'F37',
    name: 'create returns before the names and models are read again',
    file: API,
    find: '      const result = await request.post(base, body);\n      await refreshAfterWrite();\n',
    replace:
      '      const result = await request.post(base, body);\n      void refreshAfterWrite();\n',
    spec: NEW_SPEC,
    kills: ['NewAgentView Try it shows only after the names and models invalidations resolved'],
  },
  {
    id: 'F67',
    name: 'Chat with built from the name instead of the id',
    file: TRY,
    find: '          onClick={() => navigate(chatUrl(agent.id))}\n',
    replace: '          onClick={() => navigate(chatUrl(agent.name))}\n',
    spec: TRY_SPEC,
    kills: ['TryIt Chat with <Name> opens /c/new with endpoint MindStone and model mindstone/<id>'],
  },
  {
    id: 'F38',
    name: 'Try delegation sends the prompt itself (submit=true)',
    file: TRY,
    find: "  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}`, prompt });\n",
    replace:
      "  const params = new URLSearchParams({ endpoint: 'MindStone', model: `mindstone/${id}`, prompt, submit: 'true' });\n",
    spec: TRY_SPEC,
    kills: [
      "TryIt Try delegation opens the default agent's chat with the prompt and no submit=true",
    ],
  },
  {
    id: 'F39',
    name: 'Try delegation offered while delegation is unavailable',
    file: TRY,
    find: '    if (available?.ok === false) {\n',
    replace: '    if (false) {\n',
    spec: TRY_SPEC,
    kills: ['TryIt hidden with its reason when delegation is unavailable'],
  },
  {
    id: 'F68',
    name: 'Try delegation offered while the pair with the default agent is off',
    file: TRY,
    find: "    if (pair?.state !== 'on') {\n",
    replace: '    if (pair === undefined) {\n',
    spec: TRY_SPEC,
    kills: ["TryIt hidden with its reason when the pair with the default agent isn't on"],
  },
  {
    id: 'F66',
    name: "Chat with carries a model override holding the agent's model id",
    file: TRY,
    find: '          onClick={() => navigate(chatUrl(agent.id))}\n',
    replace:
      "          onClick={() => navigate(`${chatUrl(agent.id)}&model=${encodeURIComponent(agent.model.id ?? '')}`)}\n",
    spec: TRY_SPEC,
    kills: [
      'TryIt Chat with and Try delegation put only endpoint, model=mindstone/<id> and prompt in the URL',
    ],
  },
  {
    id: 'F70',
    name: "visibleText dropped from Try it's Chat with label",
    file: TRY,
    find: "          {localize('com_mindstone_agents_chat_with', { 0: name })}\n",
    replace: "          {localize('com_mindstone_agents_chat_with', { 0: agent.name })}\n",
    spec: TRY_SPEC,
    kills: ['TryIt a name with markup or hidden characters shows as plain text'],
  },
  {
    id: 'F47',
    name: 'the smaller-window warning on every change',
    file: CHANGE,
    find: '  if (next.pages >= now) return null;\n',
    replace: '',
    spec: CHANGE_SPEC,
    kills: [
      'ChangeModelDialog warns when the new model is smaller, not when it is larger or the same',
    ],
  },
  {
    id: 'F86',
    name: 'the smaller-window warning shown when one size is unknown',
    file: CHANGE,
    find: "  if (typeof now !== 'number' || typeof next.pages !== 'number') return null;\n",
    replace: "  if (typeof now !== 'number' && typeof next.pages !== 'number') return null;\n",
    spec: CHANGE_SPEC,
    kills: ['ChangeModelDialog no warning when either size is unknown'],
  },
  {
    id: 'F48',
    name: 'confirmModelChange left out of the change',
    file: CHANGE,
    find: '      const result = await api.update(agent, { model: choice.id, confirmModelChange: true });\n',
    replace: '      const result = await api.update(agent, { model: choice.id });\n',
    spec: CHANGE_SPEC,
    kills: ['ChangeModelDialog Confirm sends model and confirmModelChange with ifMatch, once'],
  },
  {
    id: 'F74',
    name: "Confirm enabled while the agent's own model is chosen",
    file: CHANGE,
    find: '  const sameAsNow = chosen === current;\n',
    replace: '  const sameAsNow = false;\n',
    spec: CHANGE_SPEC,
    kills: [
      'ChangeModelDialog Confirm waits while the agent model is chosen, with its reason',
      'ChangeModelDialog the current model stays chosen when it left the list, and Confirm waits for another model, with its reason',
    ],
  },
  {
    id: 'F80',
    name: "Change model's Confirm loses its reason",
    file: CHANGE,
    find: "                [blocked !== null ? blockedId : '', warning !== null ? warningId : '']\n",
    replace: "                [warning !== null ? warningId : '']\n",
    spec: CHANGE_SPEC,
    kills: ['ChangeModelDialog every disabled control has a described-by reason that is shown'],
  },
  {
    id: 'F69',
    name: "visibleText dropped from the Remove dialog's sentence",
    file: REMOVE,
    find: '              { 0: name },\n',
    replace: '              { 0: agent.name },\n',
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog a name with markup or hidden characters shows as plain text'],
  },
  {
    id: 'F51',
    name: "the running refusal shown in the Console's words, not the gateway's",
    file: REMOVE,
    find: '        setErrors(formErrors(error, [], localize));\n',
    replace:
      "        setErrors(refusal.code === 'running' ? { fields: {}, general: `${name} is answering right now. Try again when it finishes.` } : formErrors(error, [], localize));\n",
    spec: REMOVE_SPEC,
    kills: ["RemoveAgentDialog 409 running shows the gateway's sentence as sent"],
  },
  {
    id: 'F52',
    name: "a configured agent's dialog shows the User text",
    file: REMOVE,
    find: "                : 'com_mindstone_agents_remove_configured',\n",
    replace: "                : 'com_mindstone_agents_remove_user',\n",
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog configured: the dialog says what stays, word for word'],
  },
  {
    id: 'F53',
    name: 'the typed name compared ignoring case',
    file: REMOVE,
    find: '  const nameTyped = typed === name;\n',
    replace: '  const nameTyped = typed.toLowerCase() === name.toLowerCase();\n',
    spec: REMOVE_SPEC,
    kills: [
      'RemoveAgentDialog Remove is disabled until the name is typed exactly (case and spaces), with the reason',
    ],
  },
  {
    id: 'F87',
    name: 'the typed name compared ignoring spaces around it',
    file: REMOVE,
    find: '  const nameTyped = typed === name;\n',
    replace: '  const nameTyped = typed.trim() === name;\n',
    spec: REMOVE_SPEC,
    kills: [
      'RemoveAgentDialog Remove is disabled until the name is typed exactly (case and spaces), with the reason',
    ],
  },
  {
    id: 'F76',
    name: 'a second Remove while the first is in flight sends DELETE again',
    file: REMOVE,
    find: '    if (inFlight.current) return;\n',
    replace: '',
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog Remove sends DELETE with ifMatch once (a double click included)'],
  },
  {
    id: 'F54',
    name: "a User agent's dialog shows the configured text (the permanence note gone)",
    file: REMOVE,
    find: "                ? 'com_mindstone_agents_remove_user'\n",
    replace: "                ? 'com_mindstone_agents_remove_configured'\n",
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog user: the dialog says removal is permanent, word for word'],
  },
  {
    id: 'F55',
    name: 'the "permanently" sentence cut from the User text',
    file: LOCALE,
    find: '  "com_mindstone_agents_remove_user": "Removing {{0}} deletes its memory, its conversations\' recall and its Documents permanently. Your chat history in the Console stays.",\n',
    replace: '  "com_mindstone_agents_remove_user": "Your chat history in the Console stays.",\n',
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog user: the dialog says removal is permanent, word for word'],
  },
  {
    id: 'F56',
    name: "a User agent's 202 taken as a finished removal",
    file: REMOVE,
    find: '      if (answer?.finished === false) {\n',
    replace: '      if (false) {\n',
    spec: REMOVE_SPEC,
    kills: [
      "RemoveAgentDialog user 202 shows Finishing removal and the gateway's sentence; Retry sends DELETE again",
    ],
  },
  {
    id: 'F78',
    name: 'Retry closes the dialog without sending',
    file: REMOVE,
    find: '                onClick={() => void send()}\n',
    replace: '                onClick={onClose}\n',
    spec: REMOVE_SPEC,
    kills: [
      "RemoveAgentDialog user 202 shows Finishing removal and the gateway's sentence; Retry sends DELETE again",
    ],
  },
  {
    id: 'F79',
    name: 'the Remove button loses its reason',
    file: REMOVE,
    find: '                disabled={busy || !nameTyped}\n                aria-describedby={describedBy}\n',
    replace: '                disabled={busy || !nameTyped}\n',
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog every disabled control has a described-by reason that is shown'],
  },
  {
    id: 'F64',
    name: 'Change model hidden when the model is no longer allowed',
    file: LOCKED,
    find: "  const canChange = scope === 'admin' && onChangeModel !== undefined;\n",
    replace:
      "  const canChange = scope === 'admin' && onChangeModel !== undefined && model.allowed !== false;\n",
    spec: LOCKED_SPEC,
    kills: [
      'ModelLockedNote a model no longer allowed shows the removed-model note, beside Change model',
    ],
  },
  {
    id: 'F81',
    name: 'the removed-model note left out of the locked model',
    file: LOCKED,
    find: '      {model.allowed === false && (\n',
    replace: '      {false && (\n',
    spec: LOCKED_SPEC,
    kills: [
      'ModelLockedNote a model no longer allowed shows the removed-model note, beside Change model',
    ],
  },
  {
    id: 'F50',
    name: 'Remove offered on the default agent and the agent connectors answer as',
    file: LIST,
    find: '  return key ? localize(key) : null;\n',
    replace: '  return null;\n',
    spec: LIST_SPEC,
    kills: [
      "MindStone > Agents, New agent, Edit and Remove (console #249) Remove is replaced by its reason for default and the connectors' agent",
    ],
  },
  {
    id: 'F75',
    name: 'Remove hidden while the agent is running',
    file: LIST,
    find: "  connectors: 'com_mindstone_agents_remove_connectors',\n};\n",
    replace:
      "  connectors: 'com_mindstone_agents_remove_connectors',\n  running: 'com_mindstone_agents_remove_default',\n};\n",
    spec: LIST_SPEC,
    kills: [
      'MindStone > Agents, New agent, Edit and Remove (console #249) Remove stays offered while the agent is running',
    ],
  },
  {
    id: 'F72',
    name: "a card's Edit opens the read view",
    file: LIST,
    find: '                          onClick={() => navigate(agentDetailPath(agent.id), { state: EDIT_STATE })}\n',
    replace: '                          onClick={() => navigate(agentDetailPath(agent.id))}\n',
    spec: LIST_SPEC,
    kills: [
      "MindStone > Agents, New agent, Edit and Remove (console #249) a card's Edit opens that agent's page in edit mode",
    ],
  },
  {
    id: 'F73',
    name: 'Edit and Remove on a card the gateway marks not addressable',
    file: LIST,
    find: '  return agent.addressable === true && canOpenChat(agent);\n',
    replace: '  return canOpenChat(agent);\n',
    spec: LIST_SPEC,
    kills: [
      'MindStone > Agents, New agent, Edit and Remove (console #249) a read-only card has no Edit or Remove',
    ],
  },
  {
    id: 'F82',
    name: 'an agent whose id is new sent as a plain segment',
    file: LIST,
    find: "  return PLAIN_SEGMENT.test(text) && text !== '.' && text !== '..' && !NEW_PAGE_SEGMENT.test(text);\n",
    replace: "  return PLAIN_SEGMENT.test(text) && text !== '.' && text !== '..';\n",
    spec: NEW_ROUTE_SPEC,
    kills: [
      'the New agent route and agents named new (console #249) an agent whose id is new opens its own detail page from its card, not the New agent page',
    ],
  },
  {
    id: 'F83',
    name: 'only a lower-case new encoded',
    file: LIST,
    find: 'const NEW_PAGE_SEGMENT = /^new$/i;\n',
    replace: 'const NEW_PAGE_SEGMENT = /^new$/;\n',
    spec: NEW_ROUTE_SPEC,
    kills: [
      'the New agent route and agents named new (console #249) an agent whose id is NEW opens its own detail page from its card, not the New agent page',
      'the New agent route and agents named new (console #249) an agent whose id is New opens its own detail page from its card, not the New agent page',
    ],
  },
  {
    id: 'F85',
    name: 'the New agent page opened by /New and /NEW too',
    file: ROUTES,
    find: '              caseSensitive: true,\n',
    replace: '',
    spec: NEW_ROUTE_SPEC,
    kills: [
      'the New agent route and agents named new (console #249) /mindstone/agents/NEW names no agent and opens no form',
      'the New agent route and agents named new (console #249) /mindstone/agents/New names no agent and opens no form',
    ],
  },
  {
    id: 'F71',
    name: 'after Reload the form keeps the old agent (its next save sends the old values)',
    file: DETAIL,
    find: '              key={agent.etag}\n',
    replace: '',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) after a 412, Reload shows the agent as the gateway has it now, and the next save sends its etag',
    ],
  },
  {
    id: 'F77',
    name: 'the agent page stays on the removed agent',
    file: DETAIL,
    find: "              navigate('/mindstone/agents', { state });\n",
    replace: '              void state;\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) removing from the agent page returns to the list, where it is gone',
    ],
  },
  {
    id: 'F84',
    name: 'a write sent when the edit form opens',
    file: FORM,
    find: '  const [moreOpen, setMoreOpen] = useState(false);\n',
    replace:
      '  const [moreOpen, setMoreOpen] = useState(() => {\n' +
      '    if (editing) void api.update(agent, { name: agent.name }).catch(() => undefined);\n' +
      '    return false;\n' +
      '  });\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) Edit opens the form in edit mode on the same route; Cancel returns to the read view',
    ],
  },
  {
    id: 'F88',
    name: 'the gateway note on a removal not shown',
    file: LIST,
    find: '            {removed.note !== undefined && (\n',
    replace: '            {false && (\n',
    spec: LIST_SPEC,
    kills: [
      "MindStone > Agents, New agent, Edit and Remove (console #249) a removal from the list: the card is gone, and the gateway's note shows as sent",
    ],
  },
  {
    id: 'F89',
    name: 'the gateway note on a removal dropped by the dialog',
    file: REMOVE,
    find: "        ...(typeof answer?.note === 'string' ? { note: visibleText(answer.note) } : {}),\n",
    replace: '',
    spec: REMOVE_SPEC,
    kills: [
      "RemoveAgentDialog hands the page the gateway's note as sent, and no note when none is sent",
    ],
  },
  {
    id: 'F90',
    name: 'the list Remove dialog keeps the agent as clicked (a Reload sends the old etag again)',
    file: LIST,
    find: '  const removingNow = removing\n    ? (agents?.find((agent) => agent.id === removing.id) ?? removing)\n    : null;\n',
    replace: '  const removingNow = removing;\n',
    spec: LIST_SPEC,
    kills: [
      "MindStone > Agents, after a stale Remove and router state (console #249) Reload after a stale Remove sends the agent's new etag",
    ],
  },
  {
    id: 'F91',
    name: "the agent page's Remove dialog keeps the agent as clicked (a Reload sends the old etag again)",
    file: DETAIL,
    find: '            agent={agent ?? removing}\n',
    replace: '            agent={removing}\n',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail, Edit, Change model and Remove (console #249) Reload after a stale Remove sends the agent's new etag",
    ],
  },
  {
    id: 'F92',
    name: 'a card Chat opens but the Console cannot change says nothing about Edit and Remove',
    file: LIST,
    find: '                      {!changeable && chatEnabled && (\n',
    replace: '                      {false && (\n',
    spec: LIST_SPEC,
    kills: [
      'MindStone > Agents, New agent, Edit and Remove (console #249) a read-only card has no Edit or Remove',
    ],
  },
  {
    id: 'F93',
    name: 'an agent page Chat opens but the Console cannot change says nothing about Edit and Remove',
    file: DETAIL,
    find: '              {!changeable && chatEnabled && (\n',
    replace: '              {false && (\n',
    spec: DETAIL_SPEC,
    kills: [
      "MindStone > Agent detail, Edit, Change model and Remove (console #249) a read-only agent's page has no Edit or Remove, even when opened in edit mode",
    ],
  },
  {
    id: 'F94',
    name: 'Change model offered while the form has unsaved changes (a model change drops them)',
    file: FORM,
    find: '          disabled={saving || unsaved}\n',
    replace: '          disabled={saving}\n',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) Change model waits, with its reason, while the form has unsaved changes',
    ],
  },
  {
    id: 'F95',
    name: 'focus left on the page body after a model change',
    file: DETAIL,
    find: '    editHeading.current?.focus();\n',
    replace: '',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) after a model change, focus moves to the Edit agent heading',
    ],
  },
  {
    id: 'F96',
    name: 'Cancel disabled during a save with no reason',
    file: FORM,
    find: '            aria-describedby={waitId}\n            onClick={onCancel}\n',
    replace: '            onClick={onCancel}\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight every disabled control has a described-by reason that is shown while a save is in flight',
    ],
  },
  {
    id: 'F97',
    name: 'the removal banner comes back on Back or reload (router state kept)',
    file: LIST,
    find: '      navigate(location.pathname, { replace: true, state: null });\n',
    replace: '',
    spec: LIST_SPEC,
    kills: [
      'MindStone > Agents, after a stale Remove and router state (console #249) the removal banner is read once: Back to the list does not bring it back',
    ],
  },
  {
    id: 'F98',
    name: 'edit mode comes back on Back or reload (router state kept)',
    file: DETAIL,
    find: '      navigate(location.pathname, { replace: true, state: null });\n',
    replace: '',
    spec: DETAIL_SPEC,
    kills: [
      'MindStone > Agent detail, Edit, Change model and Remove (console #249) edit mode from a card is read once: Back to the page opens the read view',
    ],
  },
  {
    id: 'F99',
    name: 'Escape closes the Remove dialog while the DELETE is in flight',
    file: REMOVE,
    find: '        if (!open && !inFlight.current) onClose();\n',
    replace: '        if (!open) onClose();\n',
    spec: REMOVE_SPEC,
    kills: ['RemoveAgentDialog Escape while the DELETE is in flight leaves the dialog open'],
  },
  {
    id: 'F100',
    name: "Try delegation says there is no default agent when the default agent's id can't be opened",
    file: TRY,
    find: "      return { blocked: localize('com_mindstone_agents_try_default_unopenable') };\n",
    replace: "      return { blocked: localize('com_mindstone_agents_try_no_default') };\n",
    spec: TRY_SPEC,
    kills: ["TryIt hidden with its own reason when the default agent's id is one Chat can't open"],
  },
  {
    id: 'F101',
    name: 'TALKS: confirm-on loses withWait',
    file: TALKS,
    find:
      "              onClick={() => choose('on')}\n" +
      '              disabled={disabled}\n' +
      '              aria-describedby={withWait(undefined)}\n' +
      "              data-testid=\"ms-talks-confirm-on\"\n",
    replace:
      "              onClick={() => choose('on')}\n" +
      '              disabled={disabled}\n' +
      '              aria-describedby={undefined}\n' +
      "              data-testid=\"ms-talks-confirm-on\"\n",
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) a save in flight the one-way confirm buttons are disabled while a save is in flight',
    ],
  },
  {
    id: 'F102',
    name: 'FORM: starter radio loses waitId',
    file: FORM,
    find:
      '              checked={identityMode === \'starter\'}\n' +
      '              disabled={saving}\n' +
      '              aria-describedby={waitId}\n' +
      "              onChange={() => setIdentityMode('starter')}\n",
    replace:
      '              checked={identityMode === \'starter\'}\n' +
      '              disabled={saving}\n' +
      '              aria-describedby={undefined}\n' +
      "              onChange={() => setIdentityMode('starter')}\n",
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) while a create is in flight, every control it holds back says Saving…',
    ],
  },
  {
    id: 'F103',
    name: 'MODEL: wait id dropped',
    file: MODEL,
    find: "      disabled && waitReasonId ? waitReasonId : '',\n",
    replace: "      '',\n",
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) while a create is in flight, every control it holds back says Saving…',
    ],
  },
  {
    id: 'F104',
    name: 'FORM: identity text loses waitId',
    file: FORM,
    find: "              aria-describedby={describe(fieldError('identity') && `${id}-identity-error`, waitId)}\n",
    replace: "              aria-describedby={describe(fieldError('identity') && `${id}-identity-error`)}\n",
    spec: CREATE_SPEC,
    kills: [
      'AgentForm (create) while a create is in flight, every control it holds back says Saving…',
    ],
  },
  {
    id: 'F105',
    name: 'unsaved treated as any pending field rather than a real change',
    file: FORM,
    find: '  const unsaved = editing && !nothingChanged;\n',
    replace: '  const unsaved = editing && Object.keys(pending).length > 0;\n',
    spec: EDIT_SPEC,
    kills: [
      'AgentForm (edit) Change model waits while the purpose holds a refused edit or the name is emptied',
    ],
  },
  {
    id: 'F106',
    name: 'AdvancedRetry: granting no longer drives the shown reason',
    file: ADVANCED_RETRY,
    find: '  const reason = granting ? ',
    replace: '  const reason = false ? ',
    spec: EDIT_SPEC,
    kills: ['AgentForm (edit) a save in flight while the grant runs, Turn on and Cancel say why they wait'],
  },
  {
    id: 'F107',
    name: 'the New agent page hides who the created agent was paired with',
    file: NEW_VIEW,
    find: '        {created !== null &&\n          (() => {\n            const names = pairedNames(created);\n',
    replace: '        {false &&\n          (() => {\n            const names = pairedNames(created);\n',
    spec: NEW_SPEC,
    kills: [
      "NewAgentView after 201, who it was paired with shows from the answer's own pairView",
      'NewAgentView after 201 with no pair turned on, it says so',
    ],
  },
  {
    id: 'F108',
    name: 'the New agent page says "yet" for an agent whose talks switch is off',
    file: NEW_VIEW,
    find: "const off = 'pairView' in created && created.talks.state === 'off';\n",
    replace: 'const off = false;\n',
    spec: NEW_SPEC,
    kills: ['NewAgentView after 201 with its talks switch off, it says talks are off, not "yet"'],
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
      `FAIL usage: node scripts/mindstone-agent-forms-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agent-forms-mutation-'));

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

/** Throws when the file does not parse as TypeScript/TSX (or, for the English strings, as JSON). */
function checkParses(path) {
  if (path.endsWith('.json')) {
    JSON.parse(readFileSync(path, 'utf8'));
    return;
  }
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
