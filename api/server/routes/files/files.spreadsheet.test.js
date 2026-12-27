const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const fs = require('fs').promises;
const { v4: uuidv4 } = require('uuid');
const { utils, write } = require('xlsx');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createMethods, createModels } = require('@librechat/data-schemas');
const { SystemRoles, EToolResources } = require('librechat-data-provider');

/**
 * A spreadsheet over a bound, attached to a message as text, is refused with the limit answer
 * through the real upload route, the real upload processing and the real document parser: only
 * the database is in memory. The uploaded file is removed either way.
 */

jest.mock('~/cache', () => ({
  getLogStores: jest.fn(() => ({ get: jest.fn(), set: jest.fn() })),
}));

const router = require('~/server/routes/files/files');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

jest.setTimeout(120_000);

describe('a spreadsheet over a bound, through the real upload route', () => {
  let mongoServer;
  let directory;
  let userId;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    await createMethods(mongoose).seedDefaultRoles();
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'files-spreadsheet-'));
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    userId = new mongoose.Types.ObjectId();
    await mongoose.models.User.create({ _id: userId, username: 'u', email: 'u@test.com' });
  });

  const upload = async (rows, accept) => {
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Data');
    const buffer = write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
    const filePath = path.join(directory, `${uuidv4()}.xlsx`);
    await fs.writeFile(filePath, buffer);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.file = {
        originalname: 'export.xlsx',
        mimetype: XLSX_MIME,
        size: buffer.length,
        path: filePath,
      };
      req.file_id = uuidv4();
      req.user = { id: userId.toString(), role: SystemRoles.USER };
      req.app = { locals: {} };
      req.config = { fileStrategy: 'local' };
      next();
    });
    app.use('/files', router);
    const response = await request(app).post('/files').set('Accept', accept).send({
      endpoint: 'agents',
      file_id: uuidv4(),
      message_file: true,
      tool_resource: EToolResources.context,
    });
    return { response, filePath };
  };

  const overCells = () => Array.from({ length: 12_501 }, () => Array.from({ length: 20 }, () => 1));

  it('answers 413 SPREADSHEET_LIMIT as JSON and removes the upload', async () => {
    const { response, filePath } = await upload(overCells(), 'application/json');
    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      error: 'SPREADSHEET_LIMIT',
      message: 'Spreadsheet exceeds the safe processing limits.',
      retryable: false,
    });
    expect(response.headers['retry-after']).toBeUndefined();
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('sends the same answer as the error event of a streamed upload', async () => {
    const previous = process.env.FILE_UPLOAD_SSE_ENABLED;
    process.env.FILE_UPLOAD_SSE_ENABLED = 'true';
    let result;
    try {
      result = await upload(overCells(), 'text/event-stream');
    } finally {
      if (previous === undefined) delete process.env.FILE_UPLOAD_SSE_ENABLED;
      else process.env.FILE_UPLOAD_SSE_ENABLED = previous;
    }
    const { response, filePath } = result;
    expect(response.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(response.text).toMatch(/event: ?error/);
    const data = response.text
      .split('\n')
      .find((line) => line.startsWith('data:') && line.includes('SPREADSHEET_LIMIT'));
    expect(JSON.parse(data.slice('data:'.length))).toMatchObject({
      error: 'SPREADSHEET_LIMIT',
      message: 'Spreadsheet exceeds the safe processing limits.',
      retryable: false,
      code: 413,
      display_to_user: true,
    });
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
