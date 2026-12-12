/**
 * The conversation plan route (routes/mindstonePlan.js, MindStone-Agent #342 item 3). What it must hold:
 * the gateway is told the signed-in user's own id and role, the same two values the chat endpoint's
 * headers carry, so the gateway rebuilds that user's own conversation key; nothing in the request can
 * name another user. GET and DELETE reach the one gateway route. The gateway's single 404 (for someone
 * else's, a missing or an empty conversation) is an empty plan on a read and passes through on a DELETE;
 * every other answer passes through. A stub gateway records what it was sent.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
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

const { logger } = require('@librechat/data-schemas');
const router = require('../mindstonePlan');

let gateway;
let gatewayUrl;
let seen;
let answer;

beforeAll(async () => {
  gateway = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    const {
      status = 200,
      body = '{"ok":true,"items":[],"counts":{}}',
      type = 'application/json',
    } = answer(req);
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
});

afterAll(() => new Promise((resolve) => gateway.close(resolve)));

beforeEach(() => {
  jest.clearAllMocks();
  seen = [];
  answer = () => ({});
  process.env.MINDSTONE_GATEWAY_URL = gatewayUrl;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'gw-token';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token';
});

function app(user) {
  const a = express();
  a.use((req, res, next) => {
    req.user = user;
    next();
  });
  a.use('/api/mindstone-plan', router);
  return a;
}

it('reads the signed-in user’s own conversation plan, forwarding their id and role as chat does', async () => {
  answer = () => ({
    body: JSON.stringify({ ok: true, items: [{ text: 'a', status: 'done' }], counts: { done: 1 } }),
  });
  const res = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(res.status).toBe(200);
  expect(res.body.items).toEqual([{ text: 'a', status: 'done' }]);
  expect(res.headers['cache-control']).toBe('private, no-store');
  expect(seen).toHaveLength(1);
  expect(seen[0].method).toBe('GET');
  expect(seen[0].url).toBe('/admin/conversations/conv-1/plan');
  expect(seen[0].headers['x-mindstone-user-id']).toBe('u-1');
  expect(seen[0].headers['x-mindstone-user-role']).toBe('USER');
  expect(seen[0].headers['x-mindstone-admin-token']).toBe('admin-token');
  expect(seen[0].headers.authorization).toBe('Bearer gw-token');
});

it('an admin’s role is forwarded as it is (the gateway reads it as the chat endpoint does)', async () => {
  await request(app({ id: 'u-admin', role: 'ADMIN' })).get(
    '/api/mindstone-plan/conversations/conv-2',
  );
  expect(seen[0].headers['x-mindstone-user-role']).toBe('ADMIN');
});

it('nothing in the request can name another user', async () => {
  await request(app({ id: 'u-1', role: 'USER' }))
    .get('/api/mindstone-plan/conversations/conv-1?user=u-2&userId=u-2')
    .set('x-mindstone-user-id', 'u-2')
    .set('x-mindstone-user-role', 'ADMIN');
  expect(seen[0].url).toBe('/admin/conversations/conv-1/plan');
  expect(seen[0].headers['x-mindstone-user-id']).toBe('u-1');
  expect(seen[0].headers['x-mindstone-user-role']).toBe('USER');
});

it('DELETE clears through the same route', async () => {
  answer = () => ({ body: '{"ok":true,"cleared":true}' });
  const res = await request(app({ id: 'u-1', role: 'USER' })).delete(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(res.status).toBe(200);
  expect(seen[0].method).toBe('DELETE');
  expect(seen[0].url).toBe('/admin/conversations/conv-1/plan');
});

it('a read the gateway answers 404 is an empty plan, so the browser logs no failed request (#134)', async () => {
  answer = () => ({ status: 404, body: '{"ok":false,"error":"no plan for that conversation"}' });
  const res = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/someone-elses',
  );
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ok: true, items: [] });
  expect(logger.warn).not.toHaveBeenCalled();
  // A 404 that isn't JSON (likely a gateway URL pointing at another server) reads the same, and is logged.
  answer = () => ({ status: 404, body: 'Not Found', type: 'text/plain' });
  const plain = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(plain.status).toBe(200);
  expect(plain.body).toEqual({ ok: true, items: [] });
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('404 without JSON'));
});

it('a DELETE the gateway answers 404 passes through as it is', async () => {
  answer = () => ({ status: 404, body: '{"ok":false,"error":"no plan for that conversation"}' });
  const res = await request(app({ id: 'u-1', role: 'USER' })).delete(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(res.status).toBe(404);
  expect(res.body).toEqual({ ok: false, error: 'no plan for that conversation' });
});

it('another error status from the gateway still passes through on a read', async () => {
  answer = () => ({ status: 500, body: '{"ok":false,"error":"boom"}' });
  const res = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(res.status).toBe(500);
  expect(res.body).toEqual({ ok: false, error: 'boom' });
});

it('an id is encoded into the path, and a control character is refused here', async () => {
  await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/a%2Fb%3Fc',
  );
  expect(seen[0].url).toBe('/admin/conversations/a%2Fb%3Fc/plan');
  const bad = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/a%0Ab',
  );
  expect(bad.status).toBe(400);
  expect(seen).toHaveLength(1);
});

it('signed out is refused before the gateway is asked; no gateway configured is a 503', async () => {
  const out = await request(app(undefined)).get('/api/mindstone-plan/conversations/conv-1');
  expect(out.status).toBe(401);
  delete process.env.MINDSTONE_ADMIN_TOKEN;
  const unconfigured = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(unconfigured.status).toBe(503);
  expect(seen).toHaveLength(0);
});

it('a gateway answer that is not JSON is a 502', async () => {
  answer = () => ({ body: 'oops' });
  const res = await request(app({ id: 'u-1', role: 'USER' })).get(
    '/api/mindstone-plan/conversations/conv-1',
  );
  expect(res.status).toBe(502);
});

it('`.` and `..` are refused here: resolved as path segments they would reach another gateway route', async () => {
  // A raw request, so the path reaches Express exactly as sent (a client library would normalise it first).
  const server = app({ id: 'u-1', role: 'USER' }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const raw = (method, path) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: server.address().port, method, path },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.end();
    });
  try {
    for (const id of ['%2E%2E', '%2e%2E', '%2E', '.%2E']) {
      expect(await raw('GET', `/api/mindstone-plan/conversations/${id}`)).toBe(400);
      expect(await raw('DELETE', `/api/mindstone-plan/conversations/${id}`)).toBe(400);
    }
    // Control: an ordinary id through the same raw request reaches the gateway.
    expect(await raw('GET', '/api/mindstone-plan/conversations/conv-raw')).toBe(200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  expect(seen.map((r) => r.url)).toEqual(['/admin/conversations/conv-raw/plan']);
});
