import mongoose from 'mongoose';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';
import type { PermissionPrincipalChange } from './provisioning';
import { createPermissionPrincipalMethods } from './provisioning';
import { createModels } from '../models';

describe.each([false, true])('principal storage with transactions: %s', (transactions) => {
  let mongo: MongoMemoryServer | MongoMemoryReplSet;
  const invalidate = jest.fn().mockResolvedValue(undefined);
  let storage: ReturnType<typeof createPermissionPrincipalMethods>;

  /** Starting a replica set under a full parallel run can take longer than the default hook budget. */
  beforeAll(async () => {
    mongo = transactions
      ? await MongoMemoryReplSet.create({
          replSet: { count: 1, storageEngine: 'wiredTiger' },
          instanceOpts: [{ args: ['--nounixsocket'] }],
        })
      : await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    // Transactions must not race the fixture’s background collection/index initialization.
    await Promise.all([mongoose.models.User.init(), mongoose.models.Group.init()]);
    storage = createPermissionPrincipalMethods(mongoose, invalidate);
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    invalidate.mockClear();
    await Promise.all([mongoose.models.User.deleteMany({}), mongoose.models.Group.deleteMany({})]);
  });

  it('never creates a principal: a change without an id rolls back the batch and writes nothing', async () => {
    const group = await mongoose.models.Group.create({
      name: 'Stored',
      source: 'entra',
      idOnTheSource: 'stored',
      memberIds: ['old-member'],
    });
    const before = await mongoose.models.Group.findById(group._id).lean<{ memberIds: string[] }>();
    const changes: PermissionPrincipalChange[] = [
      { kind: 'group', id: group._id.toString(), data: { memberIds: ['new-member'] } },
      {
        kind: 'user',
        data: {
          name: 'Directory',
          email: 'directory@example.com',
          provider: 'openid',
          emailVerified: false,
        },
      },
    ];
    const outcome = (batch: PermissionPrincipalChange[]) =>
      storage.persistPermissionPrincipals(batch).then(
        () => 'written',
        (error: Error) => error.message,
      );
    expect(await outcome(changes)).toBe('A permission change never creates a principal');
    expect(
      await outcome([
        {
          kind: 'group',
          data: { name: 'New', source: 'entra', idOnTheSource: 'new', memberIds: ['new-member'] },
        },
      ]),
    ).toBe('A permission change never creates a principal');
    expect(await mongoose.models.User.countDocuments()).toBe(0);
    expect(await mongoose.models.Group.countDocuments()).toBe(1);
    expect(
      (await mongoose.models.Group.findById(group._id).lean<{ memberIds: string[] }>())?.memberIds,
    ).toEqual(before?.memberIds);
    if (transactions) expect(invalidate).not.toHaveBeenCalled();
    else
      expect(invalidate).toHaveBeenCalledWith(expect.arrayContaining(['old-member', 'new-member']));
  });

  it('persists the entire staged batch in input order and invalidates affected members', async () => {
    const first = await mongoose.models.Group.create({ name: 'First', memberIds: ['old'] });
    const second = await mongoose.models.Group.create({ name: 'Second', memberIds: ['other'] });
    const ids = await storage.persistPermissionPrincipals([
      { kind: 'group', id: second._id.toString(), data: { memberIds: ['next'] } },
      { kind: 'group', id: first._id.toString(), data: { memberIds: [] } },
    ]);
    expect(ids).toEqual([second._id.toString(), first._id.toString()]);
    expect(
      (await mongoose.models.Group.findById(first._id).lean<{ memberIds: string[] }>())?.memberIds,
    ).toEqual([]);
    expect(
      (await mongoose.models.Group.findById(second._id).lean<{ memberIds: string[] }>())?.memberIds,
    ).toEqual(['next']);
    expect(invalidate).toHaveBeenCalledWith(expect.arrayContaining(['old', 'other', 'next']));
  });

  it('does not roll back a concurrent writer over its newer group state', async () => {
    if (transactions) return;
    const group = await mongoose.models.Group.create({ name: 'Stored', memberIds: ['old'] });
    const user = await mongoose.models.User.create({ email: 'stored@example.com' });
    jest.spyOn(mongoose.models.User, 'updateOne').mockImplementationOnce((async () => {
      await mongoose.models.Group.updateOne(
        { _id: group._id },
        { $set: { memberIds: ['concurrent'], updatedAt: new Date(Date.now() + 1000) } },
      );
      throw new Error('Later write failed');
    }) as never);
    await expect(
      storage.persistPermissionPrincipals([
        { kind: 'group', id: group._id.toString(), data: { memberIds: ['attempted'] } },
        { kind: 'user', id: user._id.toString(), data: { email: 'stored@example.com' } },
      ]),
    ).rejects.toThrow('Principal rollback failed');
    expect(
      (await mongoose.models.Group.findById(group._id).lean<{ memberIds: string[] }>())?.memberIds,
    ).toEqual(['concurrent']);
  });

  it('finds a role principal only by an existing role name', async () => {
    await mongoose.models.Role.deleteMany({});
    await mongoose.models.Role.create({ name: 'EDITORS' });
    await expect(storage.findPermissionRole({ name: 'USER' })).resolves.toEqual({ name: 'USER' });
    await expect(storage.findPermissionRole({ name: 'ADMIN' })).resolves.toEqual({ name: 'ADMIN' });
    await expect(storage.findPermissionRole({ name: 'EDITORS' })).resolves.toEqual({
      name: 'EDITORS',
    });
    await expect(storage.findPermissionRole({ name: 'NO_SUCH_ROLE' })).resolves.toBeNull();
    await expect(
      storage.findPermissionRole({ name: { $ne: null } as unknown as string }),
    ).resolves.toBeNull();
  });
});
