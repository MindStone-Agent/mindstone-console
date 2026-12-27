/**
 * Every read of a generation by id in `api/` and `packages/api/src` that does not go through the
 * door (`ownedGenerationOrMissing` / `getOwnedGeneration` / `abortOwnedGeneration`). The static row
 * (`api/server/routes/agents/__tests__/generationDoor.static.spec.js`) fails on any read that is
 * neither behind the door nor listed here with the same count, and on any entry here that no
 * longer matches the code.
 *
 * Each entry names the file, the exact source lines (trimmed) with how many times each appears,
 * and why: what reads the generation, and why it does not go through the door. A `dir` entry covers
 * every read under that directory. Every entry needs sign-off in review.
 */
module.exports = [
  {
    dir: 'packages/api/src/stream/',
    reason:
      'The generation job manager and its job stores: these files implement the reads every door is built on. They take ids from their callers, never from a request.',
  },
  {
    file: 'packages/api/src/user/generations.ts',
    reads: {
      'const job = await control.getJob(streamId);': 1,
      'return control.abortJob(streamId, { expectedCreatedAt: job.createdAt });': 1,
    },
    reason:
      "The door itself: getOwnedGeneration's read, and abortOwnedGeneration's stop of the job the door returned, fenced to the epoch it read.",
  },
  {
    file: 'api/server/routes/agents/index.js',
    reads: {
      'await GenerationJobManager.subscribeWithResume(streamId, writeEvent, onDone, onError, {': 1,
      'result = await GenerationJobManager.subscribe(streamId, writeEvent, onDone, onError, {': 1,
      'resumeState = await GenerationJobManager.getResumeState(conversationId, authorizedCreatedAt);': 1,
      'const abortResult = await GenerationJobManager.abortJob(jobStreamId, {': 1,
    },
    reason:
      "After the door, in the same handler, on the job it returned: the stream route's subscribe calls, the status route's resume snapshot (epoch-fenced, then re-verified through the door), and the abort route's stop (epoch-fenced).",
  },
  {
    file: 'api/server/controllers/agents/resume.js',
    reads: {
      ': ((await GenerationJobManager.getResumeState(streamId, expectedCreatedAt))': 1,
      'const jobData = await GenerationJobManager.getJobStore().getJob(streamId);': 1,
      ': ((await GenerationJobManager.getResumeState(streamId, job.createdAt))?.aggregatedContent ??': 1,
      'const abortResult = await GenerationJobManager.abortJob(streamId, {': 2,
      'const answerSnapshot = await GenerationJobManager.getResumeState(streamId, job.createdAt);': 1,
      'resumeState = await GenerationJobManager.getResumeState(streamId, job.createdAt, {': 1,
      'const terminalJob = await GenerationJobManager.getJob(streamId).catch(() => null);': 1,
      'const currentJob = await GenerationJobManager.getJob(streamId).catch(() => null);': 9,
      'const liveJob = await GenerationJobManager.getJobStore().getJob(streamId);': 1,
    },
    reason:
      "The resume controller after its door (ownedGenerationOrMissing(req, streamId)): every later read is the owner's own paused run, fenced to its epoch, including the stale scheduled-run stop. Three of these sit in helpers (resolveSegmentContent, persistRePauseProgress, finalizeResumedTurn) that only the controller calls, after the door.",
  },
  {
    file: 'api/server/controllers/agents/request.js',
    reads: {
      'const job = await GenerationJobManager.getJob(streamId);': 1,
      'return GenerationJobManager.getJob(streamId);': 1,
      'GenerationJobManager.getResumeState(streamId, jobCreatedAt),': 1,
      'GenerationJobManager.getJobStore().getJob(streamId),': 1,
      'const currentJob = await GenerationJobManager.getJob(streamId);': 1,
    },
    reason:
      "Chat start, the create route (PM ruling): it creates a generation and doesn't name one. It reads its own deduplicated start after the caller's idempotency claim (keyed by the caller) and its own new job after createJob. An id another owner holds is refused by the store and answered with the conversation-access refusal (the static row's create rule).",
  },
  {
    file: 'api/server/controllers/agents/request.js',
    reads: {
      'parentJob = await GenerationJobManager.getJob(conversationId);': 1,
      'parentJob = await GenerationJobManager.getJob(streamId);': 1,
    },
    reason:
      'Agent-trigger continuations (an internal trigger identity, not a browser request): chat start reads the parent generation only to wait until it settles; it never answers with any of it.',
  },
  {
    file: 'api/server/controllers/agents/client.js',
    reads: {
      'const currentJob = await GenerationJobManager.getJob(staged.streamId).catch(() => null);': 1,
      'const liveJob = await GenerationJobManager.getJobStore().getJob(streamId);': 2,
    },
    reason:
      "The agent client inside a running generation reads its own stream (staged steers, live-job checks). The id is the run's own, never one from a request.",
  },
  {
    file: 'api/server/middleware/validate/subagentThreadTurn.js',
    reads: { 'const job = await GenerationJobManager.getJob(conversationId);': 1 },
    reason:
      "Chat start's subagent-thread guard: it checks the owner and tenant inline (stricter than the door: an untenanted job doesn't match a tenanted user) and only answers whether a human resume is allowed; nothing of the job reaches the caller.",
  },
  {
    file: 'api/server/controllers/UserController.js',
    reads: {
      'job: await GenerationJobManager.getCleanupJob(streamId),': 1,
      'GenerationJobManager.abortJob(streamId, {': 1,
      'GenerationJobManager.getCleanupJob(id),': 1,
    },
    reason:
      "Account deletion and the Admin stop-work route (stopUserGenerations): the ids come from the account's own listing (getAccountCleanupJobIdsForUser), not the request, and each job is filtered to that user and tenant before it is stopped.",
  },
  {
    file: 'api/server/routes/convos.js',
    reads: {
      'return await GenerationJobManager.getCleanupJob(conversationId);': 1,
      'const abortResult = await GenerationJobManager.abortJob(conversationId, {': 1,
      'GenerationJobManager.getCleanupJob(id),': 1,
    },
    reason:
      "Conversation delete (static row only, PM ruling): drains generations of the caller's own conversations; each job is filtered to the caller's user and tenant before the stop, and the answer says nothing about a job.",
  },
  {
    file: 'api/server/services/Agents/triggers.js',
    reads: {
      'getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),': 4,
    },
    reason:
      'The agent-trigger service (internal): reads generations by ids from its own trigger records to schedule and settle deliveries; no browser request names them.',
  },
  {
    file: 'api/server/services/Endpoints/agents/eventChildLease.js',
    reads: {
      'abortGeneration: (streamId, options) => GenerationJobManager.abortJob(streamId, options),': 1,
    },
    reason:
      'The event child lease (internal): stops the child generation the lease itself holds, by the id in the lease.',
  },
  {
    file: 'api/server/services/Endpoints/agents/initialize.js',
    reads: { '(conversationId) => GenerationJobManager.getJob(conversationId),': 1 },
    reason:
      "Background tool-claim recovery for the run being initialized (internal): reads the claim's own conversation generation to tell whether a dead claim can be recovered.",
  },
  {
    file: 'api/server/services/Endpoints/agents/subagentThreadStore.js',
    reads: {
      'let job = await GenerationJobManager.getJob(taskId);': 1,
      'await GenerationJobManager.abortJob(taskId, {': 1,
      'job = await GenerationJobManager.getJob(taskId);': 1,
    },
    reason:
      "Subagent task cancel (cancelUnroutedGeneration): reached only after the caller's own parent and child threads are checked; it checks the owner and tenant inline before the stop and answers only true or false.",
  },
  {
    file: 'packages/api/src/agents/remote/lifecycle.ts',
    reads: { 'const job = await this.manager.getJob(this.runId);': 1 },
    reason: 'Remote API run lifecycle: reads its own run, at an id the server made.',
  },
  {
    file: 'packages/api/src/schedules/service.ts',
    reads: {
      'const job = await GenerationJobManager.getJobStore()?.getJob(conversationId);': 1,
      'const job = await store.getJob(conversationId);': 2,
      'const aborted = await GenerationJobManager.abortJob(conversationId, {': 1,
      'const job = await store?.getJob(streamId).catch(() => null);': 1,
    },
    reason:
      "The schedule service: reads generations of the caller's own schedule occurrences, by ids from its own records; jobMatchesIdentity checks the owner before any stop, and the answer says nothing about a job.",
  },
];
