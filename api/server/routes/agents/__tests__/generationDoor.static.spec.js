/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check: only a generation's owner can stop it, or learn it exists, on any route that names
 * an existing generation. It holds the code to that in three ways:
 *
 * 1. Every read of a generation by id anywhere in `api/` and `packages/api/src` (outside tests)
 *    goes through the door (`ownedGenerationOrMissing` / `getOwnedGeneration` /
 *    `abortOwnedGeneration`), or is listed in `api/test/generationReadAllowlist.js` with the same
 *    count and a reason. A read is any by-id `getJob`, `getJobStore().getJob`, `abortJob`,
 *    `getResumeState`, `getCleanupJob`, a stream subscription, a destructured or re-bound one, or a
 *    computed access to the job manager.
 * 2. Every route registered in the route files below is classified (door, create, or names no
 *    generation, with a reason), in any registration form; each door handler opens the door before
 *    it touches the job manager by id; chat start keeps its fixed answer.
 * 3. Every route file that reaches the job manager is one of those route files or a fixed rule.
 *
 * The checker is run against edited sources first, to show it fails on each form it must catch.
 */
const fs = require('fs');
const path = require('path');
const ALLOWLIST = require('../../../../test/generationReadAllowlist');

const ROOT = path.join(__dirname, '../../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Files that are not shipped code: tests, mocks, builds, dependencies. */
const NOT_CODE =
  /(^|\/)(node_modules|dist|coverage|__tests__|__mocks__|__test-utils__|test|tests|specs?|e2e)(\/|$)|\.(spec|test)\.[jt]sx?$|\.d\.ts$/;
const SCANNED_ROOTS = ['api', 'packages/api/src'];

/** One by-id read of a generation, in any of the forms it can take. */
const READS = [
  /\.\s*getJob\s*\(/,
  /\.\s*abortJob\s*\(/,
  /\.\s*getResumeState\s*\(/,
  /\.\s*getCleanupJob\s*\(/,
  /\bGenerationJobManager\s*\.\s*(subscribe|subscribeWithResume)\s*\(/,
  /\{[^{}]*\b(getJob|abortJob|getResumeState|getCleanupJob)\b[^{}]*\}\s*=/,
  /\b(getJob|abortJob|getResumeState)\s*\.\s*(call|apply|bind)\s*\(/,
  /\bGenerationJobManager\s*\[/,
];

const API_DOOR = /\bownedGenerationOrMissing\(/;
const PACKAGE_DOOR = /\b(getOwnedGeneration|abortOwnedGeneration)\(/;
/** A by-id touch of the job manager: a read, a subscription, a stop, a steering or approval call. */
const DIRECT_TOUCH =
  /\b(GenerationJobManager|generations)\s*\.\s*(getJob|getResumeState|subscribe|subscribeWithResume|abortJob|getJobStore|updateMetadata|expireApproval|steering\s*\.\s*\w+|approvals\s*\.\s*\w+)\s*\(/;
/** A read of the generation itself inside a door handler. */
const DIRECT_READ =
  /\b(GenerationJobManager|generations)\s*\.\s*(getJob|getJobStore\(\)\s*\??\.\s*getJob)\s*\(|\{[^}]*\bgetJob\b[^}]*\}\s*=\s*GenerationJobManager/;

/** Files whose route registrations must all be classified. */
const ROUTE_FILES = [
  'api/server/routes/agents/index.js',
  'api/server/routes/agents/chat.js',
  'api/server/routes/assistants/chatV1.js',
  'api/server/routes/assistants/chatV2.js',
  'api/server/routes/code-environments.js',
];

const NO_JOB_REGISTRY = 'the code-environment registry; no generation is read';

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
  'api/server/routes/code-environments.js GET /': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js POST /pairings': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js POST /': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js GET /:environmentId/status': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js PATCH /:environmentId/settings': {
    none: NO_JOB_REGISTRY,
  },
  'api/server/routes/code-environments.js DELETE /:environmentId': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js PATCH /conversations/:conversationId/decision': {
    door: 'code-move',
  },
};

/**
 * Where each door opens: the handler's source, from `start` to the next top-level declaration.
 * `reReadsAfterDoor` marks a handler whose later reads are the owner's own run, epoch-fenced,
 * after the door has let it through (each such read is also on the allowlist).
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
  'code-move': {
    file: 'packages/api/src/code/http.ts',
    start: 'async function moveConversationDecision(',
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

/** A route file reaches the job manager when it names it or hands it to a handler factory. */
const REACHES_JOB_MANAGER = /\bGenerationJobManager\b|\bgenerations\s*:\s*GenerationJobManager\b/;

const isComment = (line) => /^\s*(\/\/|\/?\*)/.test(line);

/** Every by-id read of a generation in a file, by trimmed source line, with its count. */
function readsIn(text) {
  const reads = new Map();
  for (const line of text.split('\n')) {
    if (isComment(line) || !READS.some((pattern) => pattern.test(line))) {
      continue;
    }
    const key = line.trim();
    reads.set(key, (reads.get(key) ?? 0) + 1);
  }
  return reads;
}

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

/** Every route a file registers, in any form; a form the check can't read is reported as such. */
function routesIn(file, text) {
  const found = [];
  const pattern = /\brouter\s*\.\s*(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/g;
  let match;
  while ((match = pattern.exec(text)) != null) {
    found.push(`${file} ${match[1].toUpperCase()} ${match[3]}`);
  }
  if (/\brouter\s*\.\s*route\s*\(/.test(text)) {
    found.push(`${file} router.route() (unsupported registration form)`);
  }
  const registrations = (text.match(/\brouter\s*\.\s*(get|post|put|patch|delete|all)\s*\(/g) ?? [])
    .length;
  const named = found.filter((route) => !route.endsWith('(unsupported registration form)')).length;
  if (registrations !== named) {
    found.push(`${file} a registration without a literal path (unsupported registration form)`);
  }
  return found;
}

/** Returns every rule the sources break; an empty list means the door holds. */
function checkDoor(sources, allowlist = ALLOWLIST) {
  const problems = [];

  /** 1. Every by-id read is behind the door or listed. */
  const listedDirs = allowlist.filter((entry) => entry.dir != null).map((entry) => entry.dir);
  const listed = new Map();
  for (const entry of allowlist.filter((item) => item.file != null)) {
    if (typeof entry.reason !== 'string' || entry.reason.length < 20) {
      problems.push(`allowlist entry for ${entry.file} has no reason`);
    }
    const reads = listed.get(entry.file) ?? new Map();
    for (const [line, count] of Object.entries(entry.reads)) {
      reads.set(line, (reads.get(line) ?? 0) + count);
    }
    listed.set(entry.file, reads);
  }
  for (const [file, text] of Object.entries(sources)) {
    if (NOT_CODE.test(file) || listedDirs.some((dir) => file.startsWith(dir))) {
      continue;
    }
    const found = readsIn(text);
    const allowed = listed.get(file) ?? new Map();
    for (const [line, count] of found) {
      const allowedCount = allowed.get(line) ?? 0;
      if (count > allowedCount) {
        problems.push(`unlisted generation read in ${file}: ${line}`);
      }
    }
    for (const [line, count] of allowed) {
      if ((found.get(line) ?? 0) < count) {
        problems.push(`allowlist entry no longer matches ${file}: ${line}`);
      }
    }
  }
  for (const file of listed.keys()) {
    if (sources[file] == null) {
      problems.push(`allowlist names a file that is not scanned: ${file}`);
    }
  }

  /** 2. Every route is classified; every door opens first; chat start keeps its answer. */
  const registered = ROUTE_FILES.flatMap((file) => routesIn(file, sources[file] ?? ''));
  for (const route of registered) {
    if (ROUTES[route] == null) {
      problems.push(`unclassified route: ${route}`);
    }
  }
  for (const route of Object.keys(ROUTES)) {
    if (!registered.includes(route)) {
      problems.push(`classified route no longer registered: ${route}`);
    }
  }
  const doors = new Set(
    Object.values(ROUTES)
      .flatMap((entry) => (entry.door == null ? [] : [].concat(entry.door)))
      .concat('messages'),
  );
  for (const name of doors) {
    const handler = HANDLERS[name];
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
  const creates = new Set(Object.values(ROUTES).flatMap((entry) => entry.create ?? []));
  for (const name of [...creates, 'conversation-delete']) {
    const rule = FIXED[name];
    for (const must of rule.must) {
      if (!must.test(sources[rule.file] ?? '')) {
        problems.push(`${name}: fixed answer missing (${must})`);
      }
    }
  }

  /** 3. Every route file that reaches the job manager is classified or a fixed rule. */
  const fixedFiles = new Set(Object.values(FIXED).map((rule) => rule.file));
  for (const [file, text] of Object.entries(sources)) {
    if (!file.startsWith('api/server/routes/') || NOT_CODE.test(file)) {
      continue;
    }
    if (REACHES_JOB_MANAGER.test(text) && !ROUTE_FILES.includes(file) && !fixedFiles.has(file)) {
      problems.push(`route file reaches the job manager but is not classified: ${file}`);
    }
  }
  return problems;
}

function codeFiles(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (NOT_CODE.test(rel)) {
      continue;
    }
    if (entry.isDirectory()) {
      codeFiles(rel, out);
    } else if (/\.(js|ts|mjs|cjs)$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

const realSources = () => {
  const files = new Set([
    ...SCANNED_ROOTS.flatMap((dir) => codeFiles(dir)),
    ...ROUTE_FILES,
    ...Object.values(HANDLERS).map((handler) => handler.file),
    ...Object.values(FIXED).map((rule) => rule.file),
  ]);
  return Object.fromEntries([...files].map((file) => [file, read(file)]));
};

describe('the generation door (static)', () => {
  const base = realSources();

  it('holds across api/ and packages/api/src', () => {
    expect(checkDoor(base)).toEqual([]);
  });

  it('scans the whole tree, including the stores and the door', () => {
    const files = Object.keys(base);
    expect(files.length).toBeGreaterThan(500);
    expect(files).toEqual(
      expect.arrayContaining([
        'packages/api/src/stream/GenerationJobManager.ts',
        'packages/api/src/code/http.ts',
        'api/server/services/Agents/triggers.js',
      ]),
    );
  });

  describe('the checker fails', () => {
    const IDX = 'api/server/routes/agents/index.js';
    const peek =
      'async (req, res) => {\n  const job = await GenerationJobManager.getJob(req.params.streamId);\n  res.json({ exists: job != null });\n});\n';
    const expectProblem = (sources, pattern) =>
      expect(checkDoor(sources)).toEqual(expect.arrayContaining([expect.stringMatching(pattern)]));
    const edited = (file, edit) => {
      const broken = edit(base[file]);
      expect(broken).not.toBe(base[file]);
      return { ...base, [file]: broken };
    };

    it.each([
      [
        'router.get',
        (t) => `${t}\nrouter.get('/chat/peek/:streamId', ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'router.route().get',
        (t) => `${t}\nrouter.route('/chat/peek/:streamId').get(${peek}`,
        /router\.route\(\) \(unsupported registration form\)/,
      ],
      [
        'a double-quoted path',
        (t) => `${t}\nrouter.get("/chat/peek/:streamId", ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'a template path',
        (t) => `${t}\nrouter.get(\`/chat/peek/:streamId\`, ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'router.all',
        (t) => `${t}\nrouter.all('/chat/peek/:streamId', ${peek}`,
        /unclassified route: .* ALL \/chat\/peek/,
      ],
      [
        'a path held in a variable',
        (t) => `${t}\nconst PEEK = '/chat/peek/:streamId';\nrouter.get(PEEK, ${peek}`,
        /a registration without a literal path/,
      ],
    ])('on a new route registered with %s', (_form, edit, pattern) => {
      const sources = edited(IDX, edit);
      expectProblem(sources, pattern);
      expectProblem(sources, /^unlisted generation read in api\/server\/routes\/agents\/index\.js/);
    });

    it('on a re-read through getJobStore().getJob after the door', () => {
      expectProblem(
        edited(IDX, (t) =>
          t.replace(
            '  const job = await ownedGenerationOrMissing(req, streamId);',
            '  const job = await ownedGenerationOrMissing(req, streamId);\n  const raw = await GenerationJobManager.getJobStore().getJob(streamId);\n  if (raw && !job) return res.status(403).end();',
          ),
        ),
        /^unlisted generation read in .*index\.js: const raw = await GenerationJobManager\.getJobStore\(\)\.getJob/,
      );
    });

    it('on a re-read through a destructured getJob after the door', () => {
      const sources = edited(IDX, (t) =>
        t.replace(
          '  const job = await ownedGenerationOrMissing(req, streamId);',
          '  const job = await ownedGenerationOrMissing(req, streamId);\n  const { getJob } = GenerationJobManager;\n  if ((await getJob.call(GenerationJobManager, streamId)) && !job) return res.status(403).end();',
        ),
      );
      expectProblem(
        sources,
        /^unlisted generation read in .*index\.js: const \{ getJob \} = GenerationJobManager;/,
      );
      expectProblem(sources, /^unlisted generation read in .*index\.js: if \(\(await getJob\.call/);
    });

    it('on a direct read in a helper outside any handler (the jobless status answer)', () => {
      expectProblem(
        edited(IDX, (t) =>
          t.replace(
            'async function sendJoblessStatus(req, res, conversationId) {',
            'async function sendJoblessStatus(req, res, conversationId) {\n  if (await GenerationJobManager.getJob(conversationId)) return res.status(403).end();',
          ),
        ),
        /^unlisted generation read in .*index\.js: if \(await GenerationJobManager\.getJob\(conversationId\)\)/,
      );
    });

    it('on a read in a file no route list names (a new service)', () => {
      const file = 'api/server/services/Peek/peek.js';
      expectProblem(
        { ...base, [file]: 'module.exports = (id) => GenerationJobManager.getJob(id);\n' },
        /^unlisted generation read in api\/server\/services\/Peek\/peek\.js/,
      );
    });

    it('on a route file that reaches the job manager outside the route lists', () => {
      const file = 'api/server/routes/peek.js';
      expectProblem(
        {
          ...base,
          [file]:
            "const { GenerationJobManager, createPeekHandlers } = require('@librechat/api');\nconst handlers = createPeekHandlers({ generations: GenerationJobManager });\n",
        },
        /^route file reaches the job manager but is not classified: api\/server\/routes\/peek\.js/,
      );
    });

    it('when a steering handler skips the door', () => {
      expectProblem(
        edited('packages/api/src/agents/steering/request.ts', (t) =>
          t.replace(
            /(async function handleSteerArmInternal\([\s\S]*?)await getOwnedGeneration\(streamId, user, GenerationJobManager\)/,
            '$1await GenerationJobManager.getJob(streamId)',
          ),
        ),
        /^steer-arm: never opens the door/,
      );
    });

    it('when the code-environment move reads the generation directly', () => {
      expectProblem(
        edited('packages/api/src/code/http.ts', (t) =>
          t.replace(
            'getOwnedGeneration(conversationId, { id: userId, tenantId }, generations),',
            'generations.getJob(conversationId),',
          ),
        ),
        /^code-move: never opens the door|^unlisted generation read in packages\/api\/src\/code\/http\.ts/,
      );
    });

    it("when chat start passes the store's owner refusal through", () => {
      expectProblem(
        edited('api/server/controllers/agents/request.js', (t) =>
          t.replace('await refuseConvoAccess(req, res);', 'throw error;'),
        ),
        /^chat-start: fixed answer missing/,
      );
    });

    it('when an allowlisted read is added again, or an entry goes stale', () => {
      const file = 'api/server/services/Agents/triggers.js';
      expectProblem(
        edited(file, (t) => `${t}\nconst extra = (id) => GenerationJobManager.getJob(id);\n`),
        /^unlisted generation read in api\/server\/services\/Agents\/triggers\.js/,
      );
      expectProblem(
        edited(file, (t) =>
          t.replace(
            'getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),',
            'getGenerationJob: () => null,',
          ),
        ),
        /^allowlist entry no longer matches api\/server\/services\/Agents\/triggers\.js/,
      );
    });

    it('when an allowlist entry has no reason', () => {
      const [first, ...rest] = ALLOWLIST.filter((entry) => entry.file != null);
      expect(
        checkDoor(base, [
          ...ALLOWLIST.filter((e) => e.dir != null),
          { ...first, reason: '' },
          ...rest,
        ]),
      ).toEqual([`allowlist entry for ${first.file} has no reason`]);
    });
  });
});
