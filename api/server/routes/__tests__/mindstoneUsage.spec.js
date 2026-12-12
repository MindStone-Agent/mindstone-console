/**
 * The usage and cost report route (routes/mindstoneUsage.js, MindStone-Agent #323). What it must
 * hold: the gateway is told `admin` only for a user who passes the MindStone admin pages' read check
 * (access:admin, and read:configs at platform level); everyone else, and anyone whose check throws,
 * is told `user` with their own id. A non-admin can't name another user. Only the report's filters
 * reach the gateway. A stub gateway records what it was sent.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  SystemCapabilities: { ACCESS_ADMIN: 'access:admin', READ_CONFIGS: 'read:configs' },
}));

// The per-user limit (MindStone-Agent #394) has its own spec (mindstoneSigning.spec.js); here it would
// count this file's many requests as one user's.
jest.mock('~/server/middleware/limiters/mindstoneUserLimiter', () => ({
  mindStoneUserLimiter: (req, res, next) => next(),
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

/**
 * The stand-in check looks a user's grants up by id, as the real one does (the route passes only
 * id, role, tenantId and idOnTheSource): the capability must be held, and platformOnly refuses a
 * tenant user. `u-throws` makes it throw.
 */
const GRANTS = {
  'u-admin-only': ['access:admin'],
  'u-read-only': ['read:configs'],
  'u-admin': ['access:admin', 'read:configs'],
  'u-tenant': ['access:admin', 'read:configs'],
  'u-throws': ['access:admin', 'read:configs'],
  'u-user-caps': ['access:admin', 'read:configs'],
  'u-custom': ['access:admin', 'read:configs'],
};
jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: jest.fn(async (user, capability, options = {}) => {
    if (user.id === 'u-throws') throw new Error('database down');
    if (options.platformOnly && user.tenantId) return false;
    return (GRANTS[user.id] ?? []).includes(capability);
  }),
}));

const capabilities = require('~/server/middleware/roles/capabilities');
const router = require('../mindstoneUsage');

/**
 * The Admin callers have the Admin role and differ in capabilities. `userWithAdminCaps` and
 * `customRoleWithAdminCaps` hold both capabilities without the Admin role (#391, C-1): each sees only
 * its own usage.
 */
const CALLERS = {
  user: { id: 'u-user', role: 'USER' },
  adminOnly: { id: 'u-admin-only', role: 'ADMIN' },
  readOnly: { id: 'u-read-only', role: 'ADMIN' },
  admin: { id: 'u-admin', role: 'ADMIN' },
  tenantAdmin: { id: 'u-tenant', role: 'ADMIN', tenantId: 't1' },
  userWithAdminCaps: { id: 'u-user-caps', role: 'USER' },
  customRoleWithAdminCaps: { id: 'u-custom', role: 'OPERATORS' },
};

let gateway;
let gatewayUrl;
let seen;
let answer;

beforeAll(async () => {
  gateway = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    const {
      status = 200,
      type = 'application/json',
      body = '{"ok":true}',
      headers = {},
    } = answer(req);
    res.writeHead(status, { 'content-type': type, ...headers });
    res.end(body);
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
});

afterAll(() => new Promise((resolve) => gateway.close(resolve)));

beforeEach(() => {
  seen = [];
  answer = () => ({});
  process.env.MINDSTONE_GATEWAY_URL = gatewayUrl;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'gw-token';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token';
});

function app(caller) {
  const a = express();
  a.use((req, res, next) => {
    req.user = caller ? { role: 'USER', ...caller } : undefined;
    next();
  });
  a.use('/api/mindstone-usage', router);
  return a;
}

describe('who the gateway is told the caller is', () => {
  it.each([
    ['user', 'user'],
    ['adminOnly', 'user'],
    ['readOnly', 'user'],
    ['tenantAdmin', 'user'],
    ['userWithAdminCaps', 'user'],
    ['customRoleWithAdminCaps', 'user'],
    ['admin', 'admin'],
  ])('%s is forwarded as %s, with their own id', async (name, role) => {
    const res = await request(app(CALLERS[name])).get('/api/mindstone-usage/summary');
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('/admin/usage/summary');
    expect(seen[0].headers['x-mindstone-user-role']).toBe(role);
    expect(seen[0].headers['x-mindstone-user-id']).toBe(CALLERS[name].id);
    expect(seen[0].headers.authorization).toBe('Bearer gw-token');
    expect(seen[0].headers['x-mindstone-admin-token']).toBe('admin-token');
  });

  it('a check that throws gives the user’s own usage, never everyone’s', async () => {
    const res = await request(app({ id: 'u-throws', role: 'ADMIN' })).get(
      '/api/mindstone-usage/summary',
    );
    expect(res.status).toBe(200);
    expect(seen[0].headers['x-mindstone-user-role']).toBe('user');
    expect(capabilities.hasCapability).toHaveBeenCalled();
  });

  it('the scope route says which the page may offer', async () => {
    expect((await request(app(CALLERS.admin)).get('/api/mindstone-usage/scope')).body).toEqual({
      scope: 'all',
    });
    expect((await request(app(CALLERS.user)).get('/api/mindstone-usage/scope')).body).toEqual({
      scope: 'own',
    });
    // Both capabilities without the Admin role: own usage only (#391, C-1).
    for (const name of ['userWithAdminCaps', 'customRoleWithAdminCaps']) {
      expect((await request(app(CALLERS[name])).get('/api/mindstone-usage/scope')).body).toEqual({
        scope: 'own',
      });
    }
    expect(seen).toHaveLength(0);
  });

  it('no signed-in user is 401, and the gateway is not asked', async () => {
    const res = await request(app(undefined)).get('/api/mindstone-usage/summary');
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });
});

describe('what reaches the gateway', () => {
  it('only the report’s filters, encoded', async () => {
    await request(app(CALLERS.admin)).get(
      '/api/mindstone-usage/summary?from=2026-12-01&to=2026-12-06&groupBy=day&sort=cost&limit=50&model=openai/gpt-5&evil=1&user=u-other',
    );
    const url = new URL(seen[0].url, 'http://x');
    expect(url.pathname).toBe('/admin/usage/summary');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      from: '2026-12-01',
      to: '2026-12-06',
      groupBy: 'day',
      sort: 'cost',
      limit: '50',
      model: 'openai/gpt-5',
      user: 'u-other',
    });
  });

  it('a non-admin naming a user is 403, and the gateway is not asked', async () => {
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/summary?user=u-other');
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it.each(['userWithAdminCaps', 'customRoleWithAdminCaps'])(
    '%s (both capabilities, not the Admin role) naming another user is 403, and the gateway is not asked',
    async (name) => {
      const res = await request(app(CALLERS[name])).get(
        '/api/mindstone-usage/summary?user=u-other',
      );
      expect(res.status).toBe(403);
      expect(seen).toHaveLength(0);
    },
  );

  it('a non-admin naming themselves is still refused: the gateway holds them to their id anyway', async () => {
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/summary?user=u-user');
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it.each([
    ['a repeated filter', '?from=a&from=b'],
    ['a control character', '?agent=a%0Ab'],
    ['an empty filter', '?agent='],
    ['an over-long filter', `?agent=${'a'.repeat(257)}`],
  ])('%s is 400', async (_name, query) => {
    const res = await request(app(CALLERS.admin)).get(`/api/mindstone-usage/summary${query}`);
    expect(res.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('a conversation id is one encoded segment', async () => {
    await request(app(CALLERS.user)).get(
      '/api/mindstone-usage/conversations/session%3Aab%2F..%2Fx',
    );
    expect(seen[0].url).toBe('/admin/usage/conversations/session%3Aab%2F..%2Fx');
  });

  it('only GET', async () => {
    const res = await request(app(CALLERS.admin)).post('/api/mindstone-usage/summary');
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('a gateway that is not configured is 503', async () => {
    delete process.env.MINDSTONE_ADMIN_TOKEN;
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/summary');
    expect(res.status).toBe(503);
  });
});

describe('what the browser gets back', () => {
  it('the gateway’s status and JSON, never cached', async () => {
    answer = () => ({ status: 404, body: '{"ok":false,"error":"no such conversation"}' });
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/conversations/c1');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ ok: false, error: 'no such conversation' });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('the CSV export as CSV, with its download and count headers', async () => {
    answer = () => ({
      type: 'text/csv; charset=utf-8',
      body: 'at,model\n2026-12-01,openai/gpt-5\n',
      headers: {
        'content-disposition': 'attachment; filename="usage.csv"',
        'x-mindstone-usage-rows': '1',
        'x-mindstone-usage-truncated': 'false',
        'x-other': 'dropped',
      },
    });
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/export.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="usage.csv"');
    expect(res.headers['x-mindstone-usage-rows']).toBe('1');
    expect(res.headers['x-other']).toBeUndefined();
    expect(res.text).toBe('at,model\n2026-12-01,openai/gpt-5\n');
  });

  it.each([
    ['export.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['export.pdf', 'application/pdf'],
  ])(
    'the report as %s: the gateway’s bytes exactly, with its download and count headers',
    async (path, type) => {
      // Bytes that are not UTF-8 (a zip or PDF holds plenty): a text read would change them.
      const bytes = Buffer.from([
        0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x25, 0x50,
      ]);
      answer = () => ({
        type,
        body: bytes,
        headers: {
          'content-disposition': `attachment; filename="usage-report-by-week.${path.split('.')[1]}"`,
          'x-mindstone-usage-rows': '12',
          'x-other': 'dropped',
        },
      });
      const res = await request(app(CALLERS.admin))
        .get(`/api/mindstone-usage/${path}?groupBy=week&from=2026-11-01`)
        .buffer(true)
        .parse((r, done) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => done(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(seen[0].url).toBe(`/admin/usage/${path}?from=2026-11-01&groupBy=week`);
      expect(res.headers['content-type']).toBe(type);
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="usage-report-by-week\./,
      );
      expect(res.headers['x-mindstone-usage-rows']).toBe('12');
      expect(res.headers['x-other']).toBeUndefined();
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(res.body, bytes)).toBe(0);
    },
  );

  it('a document route passes through only its own type when 200; anything else is JSON or 502', async () => {
    answer = () => ({ type: 'application/pdf', body: '%PDF-1.4' });
    expect((await request(app(CALLERS.admin)).get('/api/mindstone-usage/export.docx')).status).toBe(
      502,
    );
    answer = () => ({ type: 'application/pdf', body: '%PDF-1.4' });
    expect((await request(app(CALLERS.admin)).get('/api/mindstone-usage/summary')).status).toBe(
      502,
    );
    answer = () => ({ status: 400, body: '{"ok":false,"error":"groupBy is one of day, week"}' });
    const refused = await request(app(CALLERS.admin)).get(
      '/api/mindstone-usage/export.pdf?groupBy=team',
    );
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ ok: false, error: 'groupBy is one of day, week' });
  });

  it('a gateway error carrying a document type is never passed through as a document', async () => {
    answer = () => ({ status: 500, type: 'application/pdf', body: '%PDF-1.4 broken' });
    const res = await request(app(CALLERS.admin)).get('/api/mindstone-usage/export.pdf');
    expect(res.status).toBe(502);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
  });

  it.each([
    ['user', 'user'],
    ['readOnly', 'user'],
    ['admin', 'admin'],
  ])('a document export by %s is forwarded as %s, with their own id', async (name, role) => {
    answer = () => ({ type: 'application/pdf', body: Buffer.from('%PDF-1.4') });
    await request(app(CALLERS[name])).get('/api/mindstone-usage/export.pdf');
    expect(seen[0].url).toBe('/admin/usage/export.pdf');
    expect(seen[0].headers['x-mindstone-user-role']).toBe(role);
    expect(seen[0].headers['x-mindstone-user-id']).toBe(CALLERS[name].id);
  });

  it('a non-admin’s document of another user is 403, and the gateway is not asked', async () => {
    const res = await request(app(CALLERS.user)).get(
      '/api/mindstone-usage/export.pdf?user=u-admin',
    );
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it('an answer that is neither JSON nor CSV is 502', async () => {
    answer = () => ({ status: 500, type: 'text/html', body: '<html>' });
    const res = await request(app(CALLERS.user)).get('/api/mindstone-usage/summary');
    expect(res.status).toBe(502);
  });
});
