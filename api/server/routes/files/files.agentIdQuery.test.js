/**
 * An agent id in a file request is one string. A multipart upload is parsed by multer inside the
 * route, after the app-wide sanitizer, so a field named `agent_id[$regex]` arrives as an object; a
 * JSON body can carry an array. Neither may reach the agent query: the request is answered exactly
 * as one naming an agent that doesn't exist, whatever agents exist.
 *
 * Runs the real files router behind the production multer instance, with the real models on an
 * in-memory MongoDB; only file processing and storage are stubs.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, createMethods } = require('@librechat/data-schemas');
const {
  AccessRoleIds,
  ResourceType,
  PrincipalType,
  EToolResources,
} = require('librechat-data-provider');

jest.mock('~/server/services/Files/process', () => ({
  processDeleteRequest: jest.fn().mockResolvedValue({ deletedFileIds: [], failedFileIds: [] }),
  filterFile: jest.fn(),
  processFileUpload: jest.fn(),
  processAgentFileUpload: jest.fn(async ({ res }) => res.status(200).json({ ok: true })),
  processImageFile: jest.fn(async ({ res }) => res.status(200).json({ ok: true })),
}));
jest.mock('~/server/services/Files/strategies', () => ({
  getStrategyFunctions: jest.fn(() => ({})),
}));
jest.mock('~/server/controllers/assistants/helpers', () => ({ getOpenAIClient: jest.fn() }));
jest.mock('~/server/services/Tools/credentials', () => ({ loadAuthValues: jest.fn() }));
jest.mock('~/cache', () => ({ getLogStores: jest.fn(() => ({ get: jest.fn(), set: jest.fn() })) }));

const { createMulterInstance } = require('./multer');
const router = require('./files');
const imagesRouter = require('./images');

describe('file routes take an agent id only as one string', () => {
  let mongoServer;
  let app;
  let uploads;
  let methods;
  let callerId;
  let otherAgent;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    methods = createMethods(mongoose);
    await methods.seedDefaultRoles();
    uploads = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'agent-id-uploads-'));
    const upload = await createMulterInstance({ fileConfig: undefined });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: callerId.toString(), role: 'USER' };
      req.config = { fileStrategy: 'local', paths: { uploads, images: uploads } };
      next();
    });
    app.post('/files', upload.single('file'));
    app.use('/files', router);
    app.post('/images', upload.single('file'));
    app.use('/images', imagesRouter);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
    fs.rmSync(uploads, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await mongoose.models.Agent.deleteMany({});
    await mongoose.models.AclEntry.deleteMany({});
    callerId = new mongoose.Types.ObjectId();
    const ownerId = new mongoose.Types.ObjectId();
    otherAgent = await methods.createAgent({
      id: `agent_${uuidv4().replace(/-/g, '')}`,
      name: 'Someone else',
      provider: 'openai',
      model: 'gpt-4',
      author: ownerId,
      tool_resources: { [EToolResources.file_search]: { file_ids: ['kept-file'] } },
    });
    await methods.grantPermission(
      PrincipalType.USER,
      ownerId,
      ResourceType.AGENT,
      otherAgent._id,
      (await methods.findRoleByIdentifier(AccessRoleIds.AGENT_OWNER)).permBits,
      ownerId,
    );
  });

  const upload = (fields) => {
    let call = request(app).post('/files');
    for (const [name, value] of fields) call = call.field(name, value);
    return call.attach('file', Buffer.from('hello'), {
      filename: 'a.txt',
      contentType: 'text/plain',
    });
  };
  const missingAgentUpload = () =>
    upload([
      ['agent_id', 'agent_does_not_exist'],
      ['endpoint', 'agents'],
      ['tool_resource', EToolResources.file_search],
      ['file_id', uuidv4()],
    ]);

  it.each([
    ['a $regex that matches the agent', 'agent_id[$regex]', '^agent_'],
    ['a $ne', 'agent_id[$ne]', 'x'],
    ['an $exists', 'agent_id[$exists]', 'true'],
  ])(
    'a multipart upload naming %s answers exactly as a missing agent',
    async (_label, name, value) => {
      const missing = await missingAgentUpload();
      const response = await upload([
        [name, value],
        ['endpoint', 'agents'],
        ['tool_resource', EToolResources.file_search],
        ['file_id', uuidv4()],
      ]);
      expect(missing.status).toBe(404);
      expect(response.status).toBe(missing.status);
      expect(response.text).toBe(missing.text);
      const { processAgentFileUpload } = require('~/server/services/Files/process');
      expect(processAgentFileUpload).not.toHaveBeenCalled();
    },
  );

  it('an images upload naming a $regex agent_id answers exactly as a missing agent', async () => {
    const imageUpload = (name, value) =>
      request(app)
        .post('/images')
        .field('endpoint', 'agents')
        .field(name, value)
        .attach('file', Buffer.from('x'), { filename: 'a.png', contentType: 'image/png' });
    const missing = await imageUpload('agent_id', 'agent_does_not_exist');
    const response = await imageUpload('agent_id[$regex]', `^${otherAgent.id.slice(0, 6)}`);
    expect(missing.status).toBe(404);
    expect(response.status).toBe(missing.status);
    expect(response.text).toBe(missing.text);
    const { processImageFile } = require('~/server/services/Files/process');
    expect(processImageFile).not.toHaveBeenCalled();
  });

  it('a JSON delete naming the agent id as an array answers as a missing agent and removes nothing', async () => {
    const response = await request(app)
      .delete('/files')
      .send({
        agent_id: [otherAgent.id, 'agent_mine'],
        tool_resource: EToolResources.file_search,
        files: [{ file_id: uuidv4(), filepath: '/uploads/x.txt' }],
      });
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ message: 'Agent not found' });
    const after = await mongoose.models.Agent.findOne({ id: otherAgent.id }).lean();
    expect(after.tool_resources[EToolResources.file_search].file_ids).toEqual(['kept-file']);
  });
});
