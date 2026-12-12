import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { dispatchExpress } from '../src/host/express-transport.js';
test('authenticated in-process transport preserves query, body, status and headers', async () => {
  const app = express(); app.use(express.json());
  app.post('/api/multichat/echo', (req, res) => res.status(409).json({value: req.body.value, query: req.query.x}));
  const result = await dispatchExpress(app, {path: '/api/multichat/echo?x=yes', method: 'post', body: {value: '中文'}});
  assert.equal(result.status, 409); assert.deepEqual(await result.json(), {value: '中文', query: 'yes'});
  assert.match(result.headers.get('content-type') || '', /json/);
});
test('in-process transport rejects paths outside its own domain and handles missing routes', async () => {
  const app = express();
  assert.equal((await dispatchExpress(app, {path: '/api/account'})).status, 400);
  assert.equal((await dispatchExpress(app, {path: '/api/multichat/missing'})).status, 404);
});
