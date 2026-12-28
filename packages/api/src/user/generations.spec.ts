import type { OwnedGenerationControl } from './generations';
import { abortOwnedGeneration, getOwnedGeneration, isOwnedBy } from './generations';

/** Suppress winston Console transport output (survives jest.resetModules) */
jest.spyOn(console, 'log').mockImplementation();

/** Methods read `this`, as the real GenerationJobManager does, so an unbound call throws. */
class FakeJobManager {
  private jobs = new Map([
    ['s1', { createdAt: 7, metadata: { userId: 'u1' } }],
    ['s2', { createdAt: 8, metadata: { userId: 'other' } }],
    ['s3', { createdAt: 9, metadata: { userId: 'u1', tenantId: 't1' } }],
    ['s4', { createdAt: 10, metadata: {} }],
  ]);

  readonly abortOptions: unknown[] = [];

  readonly aborted: string[] = [];

  async getJob(streamId: string) {
    return this.jobs.get(streamId);
  }

  async abortJob(streamId: string, options?: unknown) {
    this.aborted.push(streamId);
    this.abortOptions.push(options);
    return {
      success: true,
      jobData: null,
      content: [],
      finalEvent: null,
      text: '',
      collectedUsage: [],
    };
  }
}

const control = (manager: FakeJobManager) => manager as unknown as OwnedGenerationControl;

describe('isOwnedBy', () => {
  it.each([
    ['the same user, no tenant on either', { userId: 'u1' }, { id: 'u1' }, true],
    [
      'the same user and tenant',
      { userId: 'u1', tenantId: 't1' },
      { id: 'u1', tenantId: 't1' },
      true,
    ],
    ['a record from before tenants', { userId: 'u1' }, { id: 'u1', tenantId: 't1' }, true],
    ['another user', { userId: 'u2' }, { id: 'u1' }, false],
    [
      'the same user in another tenant',
      { userId: 'u1', tenantId: 't1' },
      { id: 'u1', tenantId: 't2' },
      false,
    ],
    [
      'a tenant record for a caller with none',
      { userId: 'u1', tenantId: 't1' },
      { id: 'u1' },
      false,
    ],
    ['a record with no owner', {}, { id: 'u1' }, false],
    ['a caller with no id', { userId: '' }, { id: '' }, false],
    ['no record', undefined, { id: 'u1' }, false],
  ])('%s', (_case, record, user, owned) => {
    expect(isOwnedBy(record, user)).toBe(owned);
  });
});

describe('getOwnedGeneration', () => {
  it("returns the caller's own generation and reads someone else's as missing", async () => {
    const manager = new FakeJobManager();
    await expect(getOwnedGeneration('s1', { id: 'u1' }, control(manager))).resolves.toMatchObject({
      createdAt: 7,
    });
    await expect(getOwnedGeneration('s2', { id: 'u1' }, control(manager))).resolves.toBeUndefined();
    await expect(
      getOwnedGeneration('missing', { id: 'u1' }, control(manager)),
    ).resolves.toBeUndefined();
  });
});

describe('abortOwnedGeneration', () => {
  it("stops the caller's own run, fenced to the epoch it read", async () => {
    const manager = new FakeJobManager();

    const result = await abortOwnedGeneration('s1', { id: 'u1' }, control(manager));

    expect(result.success).toBe(true);
    expect(manager.aborted).toEqual(['s1']);
    expect(manager.abortOptions).toEqual([{ expectedCreatedAt: 7 }]);
  });

  it("stops a run in the caller's own tenant", async () => {
    const manager = new FakeJobManager();

    const result = await abortOwnedGeneration('s3', { id: 'u1', tenantId: 't1' }, control(manager));

    expect(result.success).toBe(true);
    expect(manager.aborted).toEqual(['s3']);
  });

  it.each([
    ['another user', 's2', { id: 'u1' }],
    ['another tenant', 's3', { id: 'u1', tenantId: 't2' }],
    ['a run with no recorded owner', 's4', { id: 'u1' }],
    ['a missing run', 'missing', { id: 'u1' }],
  ])('reports %s as not found without stopping anything', async (_case, streamId, user) => {
    const manager = new FakeJobManager();

    const result = await abortOwnedGeneration(streamId, user, control(manager));

    expect(result).toEqual({
      success: false,
      failureReason: 'job_not_found',
      jobData: null,
      content: [],
      finalEvent: null,
      text: '',
      collectedUsage: [],
    });
    expect(manager.aborted).toEqual([]);
  });
});

/** The same rule against the real generation job manager, with its in-memory stores. */
describe('abortOwnedGeneration with the real job manager', () => {
  async function configureManager() {
    const { GenerationJobManager } = await import('../stream/GenerationJobManager');
    const { InMemoryJobStore } = await import('../stream/implementations/InMemoryJobStore');
    const { InMemoryEventTransport } = await import(
      '../stream/implementations/InMemoryEventTransport'
    );
    GenerationJobManager.configure({
      jobStore: new InMemoryJobStore(),
      eventTransport: new InMemoryEventTransport(),
      isRedis: false,
      cleanupOnComplete: false,
    });
    GenerationJobManager.initialize();
    return GenerationJobManager;
  }

  beforeEach(() => {
    jest.resetModules();
  });

  it("leaves another user's running generation and its reply as they were", async () => {
    const manager = await configureManager();
    const job = await manager.createJob('convo-a', 'user-a', 'convo-a');
    manager.setContentParts('convo-a', [{ type: 'text', text: 'the reply so far' }], job.createdAt);

    const result = await abortOwnedGeneration('convo-a', { id: 'user-b' }, manager);

    expect(result).toMatchObject({ success: false, failureReason: 'job_not_found', content: [] });
    const after = await manager.getJob('convo-a');
    expect(after?.status).toBe('running');
    expect(after?.createdAt).toBe(job.createdAt);

    const ownStop = await abortOwnedGeneration('convo-a', { id: 'user-a' }, manager);
    expect(ownStop.success).toBe(true);
    expect(ownStop.content).toEqual([{ type: 'text', text: 'the reply so far' }]);

    await manager.destroy();
  });

  it('does not stop a replacement generation that started after the owner check read the run', async () => {
    const manager = await configureManager();
    const replacement = await manager.createJob('convo-a', 'user-a', 'convo-a');
    /** The owner check read the earlier run at this id; the generation there now is a later one. */
    const staleRead: OwnedGenerationControl = {
      getJob: async (streamId) => {
        const current = await manager.getJob(streamId);
        return current && { ...current, createdAt: current.createdAt - 1 };
      },
      abortJob: (streamId, options) => manager.abortJob(streamId, options),
    };

    const result = await abortOwnedGeneration('convo-a', { id: 'user-a' }, staleRead);

    expect(result.success).toBe(false);
    expect(result.failureReason).toBe('generation_replaced');
    const after = await manager.getJob('convo-a');
    expect(after?.status).toBe('running');
    expect(after?.createdAt).toBe(replacement.createdAt);

    await manager.destroy();
  });
});
