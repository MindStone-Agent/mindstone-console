const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const fs = require('fs').promises;
const JSZip = require('jszip');
const { v4: uuidv4 } = require('uuid');
const { utils, write } = require('xlsx');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createMethods, createModels } = require('@librechat/data-schemas');
const { SystemRoles, EToolResources } = require('librechat-data-provider');

/**
 * A spreadsheet over a bound, attached to a message as text, is refused with the limit answer
 * through the real upload route, the real upload processing and the real document parser: only
 * the database is in memory. The uploaded file is removed either way. A file at the input bound
 * itself is read, so the 15 MiB pair shows where the bound falls.
 */

jest.mock('~/cache', () => ({
  getLogStores: jest.fn(() => ({ get: jest.fn(), set: jest.fn() })),
}));

const router = require('~/server/routes/files/files');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MIB = 1024 * 1024;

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
    // One account per test: the users collection keeps a unique e-mail index.
    await mongoose.models.User.create({
      _id: userId,
      username: `u-${userId}`,
      email: `u-${userId}@test.com`,
    });
  });

  const workbookOf = (rows) => {
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Data');
    return write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
  };

  /** A readable 2x2 .xlsx padded to exactly `size` bytes with a stored (uncompressed) entry. */
  const workbookOfSize = async (size) => {
    const archive = await JSZip.loadAsync(
      workbookOf([
        ['a', 'b'],
        [1, 2],
      ]),
    );
    let padding = size - 4096;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      archive.file('xl/media/padding.bin', Buffer.alloc(padding), { compression: 'STORE' });
      const buffer = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      if (buffer.length === size) return buffer;
      padding += size - buffer.length;
    }
    throw new Error(`could not pad the workbook to ${size} bytes`);
  };

  const upload = async (rowsOrBuffer, accept) => {
    const buffer = Buffer.isBuffer(rowsOrBuffer) ? rowsOrBuffer : workbookOf(rowsOrBuffer);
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
      req.config = { fileStrategy: 'local', paths: { uploads: path.join(directory, 'uploads') } };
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

  it('answers 413 SPREADSHEET_LIMIT for a file of 15 MiB and one byte, sent with its real size', async () => {
    const { response, filePath } = await upload(
      await workbookOfSize(15 * MIB + 1),
      'application/json',
    );
    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      error: 'SPREADSHEET_LIMIT',
      message: 'Spreadsheet exceeds the safe processing limits.',
      retryable: false,
    });
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads a file of exactly 15 MiB', async () => {
    const { response } = await upload(await workbookOfSize(15 * MIB), 'application/json');
    expect({ status: response.status, body: response.body }).toMatchObject({
      status: 200,
      body: { text: 'Data:\na,b\n1,2\n' },
    });
  });
});
