/**
 * Every by-id call on the generation job manager, a job store or the event transport in `api/` and
 * `packages/api/src` that does not go through the door (`ownedGenerationOrMissing` /
 * `getOwnedGeneration` / `abortOwnedGeneration`). The static row
 * (`api/server/routes/agents/__tests__/generationDoor.static.spec.js`) is a check that fails on a new
 * read through the job manager's methods or the stream module's exports: on any such call that is
 * neither behind the door nor listed here with the same count, and on any entry here that no longer
 * matches the code.
 *
 * One group per file: the exact source lines (trimmed) where each call starts, how many times each
 * appears, and one reason (what reads or writes the generation, and why it does not go through the
 * door). A `dir` group covers the stores' own internals. Each group needs one sign-off in review.
 */
module.exports = [
  {
    dir: 'packages/api/src/stream/',
    reason:
      "The generation job manager and its job stores' own internals: these files implement the reads every door is built on, and take ids from their callers, never from a request. Every runtime name the directory exports is pinned in the static row's stream exports, read with the TypeScript parser in every ES module export form (CommonJS `module.exports` and `exports.x` aren't read).",
  },
  {
    file: 'packages/api/src/user/generations.ts',
    reason:
      "The door itself: getOwnedGeneration's read, and abortOwnedGeneration's stop of the job the door returned, fenced to the epoch it read.",
    reads: {
      'const job = await control.getJob(streamId);': 1,
      'return control.abortJob(streamId, { expectedCreatedAt: job.createdAt });': 1,
    },
  },
  {
    file: 'api/server/routes/agents/index.js',
    reason:
      "After the door, in the same handler, on the job it returned: the stream route's subscribe calls and sync mark, the status route's resume snapshot (epoch-fenced, then re-verified through the door), and the abort route's stop (epoch-fenced). The two steering claimDetailed reads (the no-generation status answer and the status route) are owner-scoped in the store: they return only the caller's own parked steers.",
    reads: {
      'const claimed = await GenerationJobManager.steering.claimDetailed(': 2,
      'await GenerationJobManager.subscribeWithResume(streamId, writeEvent, onDone, onError, {': 1,
      'GenerationJobManager.markSyncSent(streamId, authorizedGenerationCreatedAt);': 1,
      'result = await GenerationJobManager.subscribe(streamId, writeEvent, onDone, onError, {': 1,
      'resumeState = await GenerationJobManager.getResumeState(conversationId, authorizedCreatedAt);': 1,
      'const abortResult = await GenerationJobManager.abortJob(jobStreamId, {': 1,
    },
  },
  {
    file: 'api/server/controllers/agents/resume.js',
    reason:
      "The resume controller after its door (ownedGenerationOrMissing(req, streamId)): every later read and write is the owner's own paused run, fenced to its epoch, including the stale scheduled-run stop. The helpers holding some of these (resolveSegmentContent, persistRePauseProgress, finalizeResumedTurn) are called only from the controller, after the door.",
    reads: {
      ': ((await GenerationJobManager.getResumeState(streamId, expectedCreatedAt))': 1,
      'const jobData = await GenerationJobManager.getJobStore().getJob(streamId);': 1,
      ': ((await GenerationJobManager.getResumeState(streamId, job.createdAt))?.aggregatedContent ??': 1,
      'const terminalClaim = await GenerationJobManager.claimTerminalJob(': 1,
      'return GenerationJobManager.emitChunk(': 1,
      'const abortResult = await GenerationJobManager.abortJob(streamId, {': 2,
      'await GenerationJobManager.expireApproval(streamId, pendingAction?.actionId, job.createdAt);': 1,
      'const answerSnapshot = await GenerationJobManager.getResumeState(streamId, job.createdAt);': 1,
      'resumeState = await GenerationJobManager.getResumeState(streamId, job.createdAt, {': 1,
      'const terminalJob = await GenerationJobManager.getJob(streamId).catch(() => null);': 1,
      'const currentJob = await GenerationJobManager.getJob(streamId).catch(() => null);': 9,
      'GenerationJobManager.approvals.resolve(': 1,
      'await GenerationJobManager.persistAgentEventDetachedTerminalEvidence(': 1,
      'await GenerationJobManager.retryTerminalHostAction(streamId, job.createdAt);': 1,
      'const preemptRearm = GenerationJobManager.rearmQueuedPreempts(streamId, job.createdAt).catch(': 1,
      'await GenerationJobManager.getJobStore().updateJob(': 1,
      'GenerationJobManager.setContentParts(streamId, client.contentParts, job.createdAt);': 1,
      '!(await GenerationJobManager.beginProviderExecution(': 1,
      'await GenerationJobManager.updateMetadata(': 1,
      'const ownsPausePersistence = await GenerationJobManager.approvals.ownsPausePersistence(': 1,
      '(await GenerationJobManager.failPausePersistence(': 1,
      'const released = await GenerationJobManager.approvals.finishPausePersistence(': 1,
      'const liveJob = await GenerationJobManager.getJobStore().getJob(streamId);': 1,
      '(await GenerationJobManager.completeJob(streamId, errorMessage, job.createdAt)) === true;': 1,
      'await GenerationJobManager.markProviderExecutionDrained?.(': 1,
    },
  },
  {
    file: 'api/server/controllers/agents/request.js',
    reason:
      "Chat start, the create route: it creates a generation and doesn't name one. Its reads and writes are its own run's: its deduplicated start after the caller's own idempotency claim (keyed by the caller), its new job after createJob, and the run's own events, metadata and completion. An id another owner holds, on the first start or on a duplicate of it, is answered with the conversation-access refusal before that generation is used for anything. Agent-trigger continuations (an internal trigger identity) read their parent generation only to wait until it settles. A first message whose conversation the caller already has saved reads the job of that conversation's own id only to tell a live run, which it leaves to the claim, from none, which it answers as settled (console #288).",
    reads: {
      'const job = await GenerationJobManager.getJob(streamId);': 1,
      'return GenerationJobManager.getJob(streamId);': 1,
      'parentJob = await GenerationJobManager.getJob(conversationId);': 1,
      'parentJob = await GenerationJobManager.getJob(streamId);': 1,
      'const liveJob = await GenerationJobManager.getJob(streamId).catch(() => jobUnknown);': 1,
      'const job = await GenerationJobManager.createJob(streamId, userId, conversationId, {': 1,
      '!(await GenerationJobManager.beginProviderExecution(': 1,
      'const committed = await GenerationJobManager.steering.consumeRecovered(': 1,
      'GenerationJobManager.getResumeState(streamId, jobCreatedAt),': 1,
      'GenerationJobManager.getJobStore().getJob(streamId),': 1,
      'await GenerationJobManager.updateMetadata(': 2,
      'await GenerationJobManager.completeJob(': 1,
      'await GenerationJobManager.markProviderExecutionDrained?.(': 3,
      'void GenerationJobManager.updateMetadata(': 1,
      'GenerationJobManager.setContentParts(streamId, client.contentParts, jobCreatedAt);': 1,
      'terminalClaim = await GenerationJobManager.claimTerminalJob(': 1,
      'const currentJob = await GenerationJobManager.getJob(streamId);': 1,
      'await GenerationJobManager.emitChunk(': 1,
      'GenerationJobManager.updateMetadata(': 2,
      'GenerationJobManager.emitChunk(': 1,
      'await GenerationJobManager.persistAgentEventDetachedTerminalEvidence(': 1,
      'await GenerationJobManager.retryTerminalHostAction(streamId, jobCreatedAt);': 1,
      'const ownsPausePersistence = await GenerationJobManager.approvals.ownsPausePersistence(': 1,
      '(await GenerationJobManager.failPausePersistence(': 1,
      'const released = await GenerationJobManager.approvals.finishPausePersistence(': 1,
      '(await GenerationJobManager.completeJob(streamId, generationError, jobCreatedAt, {': 1,
      '(await GenerationJobManager.completeJob(streamId, err.message, jobCreatedAt).catch(': 1,
      '? GenerationJobManager.completeJob(streamId, initializationError, jobCreatedAt, {': 1,
      ': GenerationJobManager.completeJob(streamId, initializationError, jobCreatedAt);': 1,
    },
  },
  {
    file: 'api/server/controllers/agents/client.js',
    reason:
      "The agent client inside a running generation reads and writes its own stream (events, activity labels, metadata, the approval pause, content parts and graph, staged steers, live-job checks), by the run's own id, never one from a request.",
    reads: {
      'await GenerationJobManager.emitChunk(': 4,
      'const emit = GenerationJobManager.emitChunk(': 1,
      'GenerationJobManager.markActivityLabels(streamId, this.jobCreatedAt).catch(() =>': 2,
      'GenerationJobManager.markActivityLabels(streamId, this.jobCreatedAt).catch(() => {': 2,
      'GenerationJobManager.emitChunk(': 3,
      'markResumable: () => GenerationJobManager.markActivityLabels(streamId, this.jobCreatedAt),': 1,
      'GenerationJobManager.updateMetadata(streamId, { contextMeta }, this.jobCreatedAt),': 1,
      'paused = await GenerationJobManager.approvals.pause(': 1,
      'const currentJob = await GenerationJobManager.getJob(staged.streamId).catch(() => null);': 1,
      'const liveJob = await GenerationJobManager.getJobStore().getJob(streamId);': 2,
      '? GenerationJobManager.emitChunk(streamId, event, { expectedCreatedAt: this.jobCreatedAt })': 1,
      'GenerationJobManager.setGraph(streamId, run.Graph, this.jobCreatedAt);': 1,
      'GenerationJobManager.setContentParts(streamId, this.contentParts, this.jobCreatedAt);': 1,
    },
  },
  {
    file: 'api/server/controllers/agents/callbacks.js',
    reason:
      "Event writers inside a running generation: they emit the run's own chunks to its own stream id, given by the run; no request names it.",
    reads: {
      'await GenerationJobManager.emitChunk(streamId, eventData, { expectedCreatedAt });': 1,
      'GenerationJobManager.emitChunk(': 1,
      'GenerationJobManager.emitChunk(streamId, payload, { expectedCreatedAt: jobCreatedAt }),': 1,
    },
  },
  {
    file: 'api/server/services/ActionService.js',
    reason:
      "Event writers inside a running generation: action events emitted to the run's own stream id, given by the run; no request names it.",
    reads: {
      'await GenerationJobManager.emitChunk(streamId, eventData, {': 1,
      'await GenerationJobManager.emitChunk(streamId, successEventData, {': 1,
    },
  },
  {
    file: 'api/server/services/MCP.js',
    reason:
      "Event writers inside a running generation: MCP events emitted to the run's own stream id, given by the run; no request names it.",
    reads: {
      'await GenerationJobManager.emitChunk(streamId, eventData, {': 3,
    },
  },
  {
    file: 'api/server/services/ToolService.js',
    reason:
      "Event writers inside a running generation: tool run-step events emitted to the run's own stream id, given by the run; no request names it.",
    reads: {
      'await GenerationJobManager.emitChunk(streamId, runStepEvent, {': 1,
      'await GenerationJobManager.emitChunk(streamId, runStepDeltaEvent, {': 1,
      'await GenerationJobManager.emitChunk(streamId, runStepCompletedEvent, {': 1,
    },
  },
  {
    file: 'api/server/services/Tools/search.js',
    reason:
      "Event writers inside a running generation: search results emitted to the run's own stream id, given by the run; no request names it.",
    reads: {
      'GenerationJobManager.emitChunk(': 1,
    },
  },
  {
    file: 'packages/api/src/agents/memory.ts',
    reason:
      "Event writers inside a running generation: memory events emitted to the run's own stream id, given by the run; no request names it.",
    reads: {
      'GenerationJobManager.emitChunk(': 1,
    },
  },
  {
    file: 'api/server/middleware/validate/subagentThreadTurn.js',
    reason:
      "The resume path's subagent-thread guard: it reads only the caller's own subagent conversation's generation, checks the owner and tenant inline, and answers only whether a human resume is allowed.",
    reads: {
      'const job = await GenerationJobManager.getJob(conversationId);': 1,
    },
  },
  {
    file: 'api/server/controllers/UserController.js',
    reason:
      "Account deletion and the Admin stop-work route (stopUserGenerations): the ids come from the account's own listing (getAccountCleanupJobIdsForUser), not the request, and each job is filtered to that user and tenant before it is stopped.",
    reads: {
      'job: await GenerationJobManager.getCleanupJob(streamId),': 1,
      'GenerationJobManager.abortJob(streamId, {': 1,
      'GenerationJobManager.getCleanupJob(id),': 1,
    },
  },
  {
    file: 'api/server/routes/convos.js',
    reason:
      "Conversation delete: drains generations of the caller's own conversations; the ids come from the caller's own matched rows and caller-scoped indexes, each job is filtered to the caller's user and tenant before the stop, and the answer says nothing about a job.",
    reads: {
      'return await GenerationJobManager.getCleanupJob(conversationId);': 1,
      'const abortResult = await GenerationJobManager.abortJob(conversationId, {': 1,
      'GenerationJobManager.getCleanupJob(id),': 1,
    },
  },
  {
    file: 'api/server/services/Agents/triggers.js',
    reason:
      "The agent-trigger service: reads generations by ids from its own trigger and queued-turn records (a queued turn's conversation is authorized as the caller's own at enqueue); no route answers with the job.",
    reads: {
      'getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),': 4,
    },
  },
  {
    file: 'api/server/services/Endpoints/agents/eventChildLease.js',
    reason:
      'The event child lease (internal): stops the child generation the lease itself holds, by the id in the lease.',
    reads: {
      'abortGeneration: (streamId, options) => GenerationJobManager.abortJob(streamId, options),': 1,
    },
  },
  {
    file: 'api/server/services/Endpoints/agents/initialize.js',
    reason:
      "Initialization of a run, after chat start's createJob or resume's door: background tool-claim recovery reads the claim's own conversation generation, and the run's collected usage is set on its own stream.",
    reads: {
      '(conversationId) => GenerationJobManager.getJob(conversationId),': 1,
      'GenerationJobManager.setCollectedUsage(streamId, collectedUsage, jobCreatedAt);': 1,
    },
  },
  {
    file: 'api/server/services/Endpoints/agents/subagentThreadStore.js',
    reason:
      "Subagent task cancel, from conversation delete and account drain: task ids come from the caller's own lease records; it checks the owner and tenant inline before the stop and answers only true or false.",
    reads: {
      'let job = await GenerationJobManager.getJob(taskId);': 1,
      'await GenerationJobManager.abortJob(taskId, {': 1,
      'job = await GenerationJobManager.getJob(taskId);': 1,
    },
  },
  {
    file: 'packages/api/src/agents/remote/lifecycle.ts',
    reason:
      'Remote API run lifecycle: creates, reads, runs and completes its own run, at an id the server made (generateResponseId).',
    reads: {
      'started = await this.manager.beginProviderExecution(': 1,
      'await this.manager.completeJob(': 1,
      'const completed = await this.manager.completeJob(': 1,
      'const job = await this.manager.getJob(this.runId);': 1,
      'this.manager.abandonProviderExecution(this.runId, this.createdAt, this.providerExecutionId);': 1,
      'const drained = await this.manager.markProviderExecutionDrained(': 1,
      'await manager.completeJob(job.streamId, reason, job.createdAt);': 1,
      'const job = await deps.manager.createJob(runId, userId, conversationId, {': 1,
    },
  },
  {
    file: 'packages/api/src/schedules/service.ts',
    reason:
      "The schedule service: reads, marks and removes generations of the caller's own schedule occurrences, by ids from its own records (minted with randomUUID); jobMatchesIdentity checks the owner before any stop or delete, and the answer says nothing about a job.",
    reads: {
      'const job = await GenerationJobManager.getJobStore()?.getJob(conversationId);': 1,
      'const job = await store.getJob(conversationId);': 2,
      'await GenerationJobManager.updateMetadata(': 3,
      'const aborted = await GenerationJobManager.abortJob(conversationId, {': 1,
      'await store.deleteJob(conversationId, job.createdAt);': 2,
      'const job = await store?.getJob(streamId).catch(() => null);': 1,
      'await store?.deleteJob(streamId, jobCreatedAt).catch((err) => {': 1,
    },
  },
  {
    file: 'packages/api/src/agents/steering/request.ts',
    reason:
      "The steering routes after their door (getOwnedGeneration first in each handler): queueing, cancelling and arming steers on the caller's own run, its preempt requests and steer events. Steer receipts are read by the caller's own request id and used only when isOwnedBy says they are the caller's.",
    reads: {
      'void GenerationJobManager.emitChunkFromAnyReplica(': 1,
      'const receipt = await GenerationJobManager.steering.getReceipt(streamId, clientSteerId);': 2,
      'const result = await GenerationJobManager.steering.enqueueWithReceipt(': 1,
      'const result = await GenerationJobManager.steering.enqueueVersioned(': 1,
      'void GenerationJobManager.requestPreempt(': 2,
      'const discarded = await GenerationJobManager.steering.discardLeftover(': 1,
      'const removed = await GenerationJobManager.steering.cancel(streamId, steerId, job.createdAt);': 1,
      'const disarm = GenerationJobManager.noteSteersRemoved(streamId, [steerId], job.createdAt);': 1,
      '} = await GenerationJobManager.steering.armVersioned(streamId, body.steerId, job.createdAt);': 1,
    },
  },
  {
    file: 'packages/api/src/agents/steering/runtime.ts',
    reason:
      "Steering inside a running generation: drains, restores, arms and preempt waits on the run's own stream id, given by the run.",
    reads: {
      'GenerationJobManager.steering.drain(opts.streamId, opts.jobCreatedAt),': 1,
      'const armedBeforeDrain = GenerationJobManager.getArmedPreemptIds(streamId, jobCreatedAt);': 1,
      'GenerationJobManager.clearPreemptRequests(streamId, armedBeforeDrain, jobCreatedAt);': 1,
      'await GenerationJobManager.steering.restoreClaimed(streamId, failedSteers, jobCreatedAt)': 1,
      'void GenerationJobManager.noteSteersRemoved(streamId, [...spent], jobCreatedAt);': 1,
      'const admission = await GenerationJobManager.steering.admitTerminal(': 1,
      'shouldPreempt: () => GenerationJobManager.isPreemptRequested(streamId),': 1,
      'GenerationJobManager.subscribePreempt(streamId, wake, jobCreatedAt),': 1,
    },
  },
  {
    file: 'packages/api/src/agents/subagentActivity.ts',
    reason:
      "The subagent activity stream: reached only after the caller's own parent and child threads and the task lease match (the static row's subagent-activity rule), then it subscribes and emits on that task's stream.",
    reads: {
      'const demanded = await this.transport.hasDemand(streamId);': 1,
      'await this.transport.renewDemand?.(streamId, DEMAND_TTL_MS);': 1,
      'if (this.transport.getSubscriberCount(streamId) > 0) return;': 1,
      'this.transport.cleanup(streamId);': 1,
      'const synchronizeAttachment = this.transport.getSubscriberCount(streamId) === 0;': 1,
      'const subscription = this.transport.subscribe(': 1,
      'await this.transport.emitDone(streamId, {': 1,
      'this.transport.closeLocalSubscribers?.(streamId, SHUTDOWN_SUBSCRIBER_ERROR);': 1,
    },
  },
];
