/**
 * Static check: every route that names an existing generation reads it through the one door
 * (`ownedGenerationOrMissing` on the api side, `getOwnedGeneration` / `abortOwnedGeneration` in
 * packages/api) before anything else touches the job manager by that id. Chat start, which creates
 * a generation, keeps its fixed answer for an id it can't start on. Every route registered in the
 * files below must be classified here, so a new route can't be added without a decision.
 * The checker is run against fixtures first, to show it can fail.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const API_DOOR = /\bownedGenerationOrMissing\(/;
const PACKAGE_DOOR = /\b(getOwnedGeneration|abortOwnedGeneration)\(/;
/** A by-id touch of the job manager: a read, a subscription, a stop, a steering or approval call. */
const DIRECT_TOUCH =
  /GenerationJobManager\.(getJob|getResumeState|subscribe|subscribeWithResume|abortJob|getJobStore|updateMetadata|expireApproval|steering\.\w+|approvals\.\w+)\(/;
const DIRECT_READ = /GenerationJobManager\.getJob\(/;

/** Files whose route registrations must all be classified. */
const ROUTE_FILES = [
  'api/server/routes/agents/index.js',
  'api/server/routes/agents/chat.js',
  'api/server/routes/assistants/chatV1.js',
  'api/server/routes/assistants/chatV2.js',
];

/**
 * Every route registered in ROUTE_FILES, by `file METHOD path`. `door` entries name the handler the
 * door must open; `create` is chat start; `none` gives why the route names no existing generation.
 */
const ROUTES = {
  'api/server/routes/agents/index.js GET /chat/stream/:streamId': { door: 'agents-stream' },
  'api/server/routes/agents/index.js GET /chat/status/:conversationId': { door: 'agents-status' },
  'api/server/routes/agents/index.js POST /chat/abort': { door: 'agents-abort' },
  'api/server/routes/agents/index.js POST /chat/steer': { door: 'steer' },
  'api/server/routes/agents/index.js POST /chat/steer/deliver': { door: 'steer' },
  'api/server/routes/agents/index.js POST /chat/steer/cancel': { door: 'steer-cancel' },
  'api/server/routes/agents/index.js POST /chat/steer/arm': { door: 'steer-arm' },
  'api/server/routes/agents/index.js GET /chat/active': {
    none: "lists the caller's own active ids by the caller's user id; names no id",
  },
  'api/server/routes/agents/index.js POST /chat/queued-turns': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/index.js GET /chat/queued-turns': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/index.js DELETE /chat/queued-turns/:queuedTurnId': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/chat.js POST /resume': { door: ['resume-context', 'resume'] },
  'api/server/routes/agents/chat.js POST /': { create: 'chat-start' },
  'api/server/routes/agents/chat.js POST /:endpoint': { create: 'chat-start' },
  'api/server/routes/assistants/chatV1.js POST /abort': { door: 'assistants-abort' },
  'api/server/routes/assistants/chatV2.js POST /abort': { door: 'assistants-abort' },
  'api/server/routes/assistants/chatV1.js POST /': {
    none: 'assistants chat runs on the assistants API, with no generation job',
  },
  'api/server/routes/assistants/chatV2.js POST /': {
    none: 'assistants chat runs on the assistants API, with no generation job',
  },
};

/**
 * Where each door opens: the handler's source, from `start` to the next top-level declaration.
 * `reReadsAfterDoor` lists a handler whose later reads are the owner's own run, epoch-fenced,
 * after the door has let it through.
 */
const HANDLERS = {
  'agents-stream': {
    file: 'api/server/routes/agents/index.js',
    start: "router.get('/chat/stream/:streamId'",
  },
  'agents-status': {
    file: 'api/server/routes/agents/index.js',
    start: "router.get('/chat/status/:conversationId'",
  },
  'agents-abort': { file: 'api/server/routes/agents/index.js', start: "router.post('/chat/abort'" },
  steer: {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerRequestInternal(',
    door: PACKAGE_DOOR,
  },
  'steer-cancel': {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerCancelInternal(',
    door: PACKAGE_DOOR,
  },
  'steer-arm': {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerArmInternal(',
    door: PACKAGE_DOOR,
  },
  'resume-context': {
    file: 'api/server/routes/agents/chat.js',
    start: 'const restoreResumeContext = async',
  },
  resume: {
    file: 'api/server/controllers/agents/resume.js',
    start: 'const ResumeAgentController = async',
    reReadsAfterDoor: true,
  },
  'assistants-abort': {
    file: 'api/server/middleware/abortMiddleware.js',
    start: 'async function abortMessage(',
    door: PACKAGE_DOOR,
  },
  /** Not a route file: the messages routes read a generation only through this middleware. */
  messages: {
    file: 'api/server/middleware/messageValidation.js',
    start: 'module.exports = createMessageRequestMiddleware(',
  },
};

/** Chat start's fixed answer for an id it can't start on, and conversation delete's owner filter. */
const FIXED = {
  'chat-start': {
    file: 'api/server/controllers/agents/request.js',
    must: [
      /error\?\.code === 'GENERATION_OWNER_MISMATCH'\) \{[\s\S]{0,600}?await refuseConvoAccess\(req, res\);/,
    ],
  },
  'conversation-delete': {
    file: 'api/server/routes/convos.js',
    must: [/job == null \|\| job\.metadata\?\.userId !== userId/, /jobTenantId !== tenantId/],
  },
};

/** The source of one handler: from its start to the next top-level declaration. */
function sliceHandler(text, start) {
  const from = text.indexOf(start);
  if (from < 0) {
    return null;
  }
  const rest = text.slice(from + start.length);
  const end = rest.search(/\n(router\.|export |async function |function |const [A-Za-z]+ = )/);
  return start + (end < 0 ? rest : rest.slice(0, end));
}

function routesIn(file, text) {
  const found = [];
  const pattern = /\brouter\.(get|post|put|patch|delete)\(\s*'([^']+)'/g;
  let match;
  while ((match = pattern.exec(text)) != null) {
    found.push(`${file} ${match[1].toUpperCase()} ${match[2]}`);
  }
  return found;
}

/** Returns every rule the sources break; an empty list means the door holds. */
function checkDoor(sources, routes = ROUTES, handlers = HANDLERS, fixed = FIXED) {
  const problems = [];
  const registered = ROUTE_FILES.flatMap((file) => routesIn(file, sources[file] ?? ''));
  for (const route of registered) {
    if (routes[route] == null) {
      problems.push(`unclassified route: ${route}`);
    }
  }
  for (const route of Object.keys(routes)) {
    if (!registered.includes(route)) {
      problems.push(`classified route no longer registered: ${route}`);
    }
  }
  const doors = new Set(
    Object.values(routes)
      .flatMap((entry) => (entry.door == null ? [] : [].concat(entry.door)))
      .concat('messages'),
  );
  for (const name of doors) {
    const handler = handlers[name];
    const body = handler && sliceHandler(sources[handler.file] ?? '', handler.start);
    if (!body) {
      problems.push(`${name}: handler not found`);
      continue;
    }
    const door = (handler.door ?? API_DOOR).exec(body);
    const touch = DIRECT_TOUCH.exec(body);
    if (!door) {
      problems.push(`${name}: never opens the door`);
      continue;
    }
    if (touch && touch.index < door.index) {
      problems.push(`${name}: touches the job manager by id before the door (${touch[0]})`);
    }
    if (!handler.reReadsAfterDoor && DIRECT_READ.test(body)) {
      problems.push(`${name}: reads a generation without the door`);
    }
  }
  const creates = new Set(Object.values(routes).flatMap((entry) => entry.create ?? []));
  for (const name of [...creates, 'conversation-delete']) {
    const rule = fixed[name];
    for (const must of rule.must) {
      if (!must.test(sources[rule.file] ?? '')) {
        problems.push(`${name}: fixed answer missing (${must})`);
      }
    }
  }
  return problems;
}

const realSources = () => {
  const files = new Set([
    ...ROUTE_FILES,
    ...Object.values(HANDLERS).map((handler) => handler.file),
    ...Object.values(FIXED).map((rule) => rule.file),
  ]);
  return Object.fromEntries([...files].map((file) => [file, read(file)]));
};

describe('the generation door (static)', () => {
  it('holds on every route that names an existing generation', () => {
    expect(checkDoor(realSources())).toEqual([]);
  });

  describe('the checker can fail', () => {
    const base = realSources();

    it('when a route reads a generation before the door', () => {
      const file = 'api/server/routes/agents/index.js';
      const broken = base[file].replace(
        'const job = await ownedGenerationOrMissing(req, streamId);',
        'const raw = await GenerationJobManager.getJob(streamId);\n  const job = await ownedGenerationOrMissing(req, streamId);',
      );
      expect(broken).not.toBe(base[file]);
      expect(checkDoor({ ...base, [file]: broken })).toEqual(
        expect.arrayContaining([expect.stringMatching(/^agents-stream: touches the job manager/)]),
      );
    });

    it('when a steering handler skips the door', () => {
      const file = 'packages/api/src/agents/steering/request.ts';
      const broken = base[file].replace(
        /(async function handleSteerArmInternal\([\s\S]*?)await getOwnedGeneration\(streamId, user, GenerationJobManager\)/,
        '$1await GenerationJobManager.getJob(streamId)',
      );
      expect(broken).not.toBe(base[file]);
      expect(checkDoor({ ...base, [file]: broken })).toEqual(
        expect.arrayContaining([expect.stringMatching(/^steer-arm: never opens the door/)]),
      );
    });

    it('when a new route is registered without a decision', () => {
      const file = 'api/server/routes/agents/index.js';
      const broken = `${base[file]}\nrouter.get('/chat/peek/:streamId', handler);\n`;
      expect(checkDoor({ ...base, [file]: broken })).toEqual([
        `unclassified route: ${file} GET /chat/peek/:streamId`,
      ]);
    });

    it("when chat start passes the store's owner refusal through", () => {
      const file = 'api/server/controllers/agents/request.js';
      const broken = base[file].replace('await refuseConvoAccess(req, res);', 'throw error;');
      expect(broken).not.toBe(base[file]);
      expect(checkDoor({ ...base, [file]: broken })).toEqual([
        expect.stringMatching(/^chat-start: fixed answer missing/),
      ]);
    });

    it('when the messages middleware reads a generation directly', () => {
      const file = 'api/server/middleware/messageValidation.js';
      const broken = base[file].replace(
        'ownedGenerationOrMissing({ user }, conversationId)',
        'GenerationJobManager.getJob(conversationId)',
      );
      expect(broken).not.toBe(base[file]);
      expect(checkDoor({ ...base, [file]: broken })).toEqual(
        expect.arrayContaining([expect.stringMatching(/^messages: never opens the door/)]),
      );
    });
  });
});
