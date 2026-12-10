const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');
const {
  authWindow,
  initialize
} = require('../../modules/integrations/services/integrationMongoGovernanceService');
const State = require('../../modules/integrations/models/integrationGovernanceState');

test(
  'authentication windows preserve every parallel hit, expiry and fail-closed corruption handling',
  { timeout: 60000 },
  async (t) => {
    const runtime = await startMongo({ replicaSet: 'auth-window-fixture' });
    t.after(async () => {
      await mongoose.disconnect();
      await runtime.stop();
    });
    await mongoose.connect(runtime.uri);
    await initialize();
    const prefix = `auth:v1:rate:test:${'a'.repeat(64)}`;
    const started = Date.now();
    const hits = await Promise.all(Array.from({ length: 24 }, () => authWindow(prefix, 60000)));
    assert.deepEqual(
      hits.map(({ count }) => count).sort((a, b) => a - b),
      Array.from({ length: 24 }, (_, index) => index + 1)
    );
    assert.equal(new Set(hits.map(({ until }) => until)).size, 1);
    assert.ok(hits[0].until >= started + 60000 && hits[0].until <= Date.now() + 60000);
    assert.equal((await authWindow(prefix, 60000)).count, 25);

    await State.collection.updateOne({ _id: prefix }, { $set: { expiresAt: new Date(0) } });
    const reset = await authWindow(prefix, 60000);
    assert.equal(reset.count, 1);
    assert.ok(reset.until >= hits[0].until);

    for (const corrupt of [
      { count: 1.5 },
      { count: Number.MAX_SAFE_INTEGER },
      { expiresAt: 'malformed' },
      { expiresAt: [new Date(reset.until)] }
    ]) {
      await State.collection.updateOne(
        { _id: prefix },
        { $set: { count: 1, expiresAt: new Date(reset.until), ...corrupt } }
      );
      const before = await State.collection.findOne({ _id: prefix });
      await assert.rejects(authWindow(prefix, 60000), { status: 503 });
      assert.deepEqual(await State.collection.findOne({ _id: prefix }), before);
    }
    const previousMaximum = process.env.RATE_LIMIT_AUTH_MAX;
    process.env.RATE_LIMIT_AUTH_MAX = '4';
    const { authRateLimiter } = require('../../core/middleware/securityMiddleware');
    if (previousMaximum === undefined) delete process.env.RATE_LIMIT_AUTH_MAX;
    else process.env.RATE_LIMIT_AUTH_MAX = previousMaximum;
    const app = express();
    app.get('/fixture', authRateLimiter, (_req, res) => res.sendStatus(200));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const url = `http://127.0.0.1:${server.address().port}/fixture`;
      const responses = await Promise.all(Array.from({ length: 10 }, () => fetch(url)));
      assert.deepEqual(
        responses.map(({ status }) => status).sort(),
        [200, 200, 200, 200, 429, 429, 429, 429, 429, 429]
      );
      assert.ok(responses.every((response) => response.headers.get('RateLimit-Limit') === '4'));
      await Promise.all(responses.map((response) => response.arrayBuffer()));
      await mongoose.disconnect();
      const unavailable = await fetch(url);
      assert.equal(unavailable.status, 503);
      assert.deepEqual(await unavailable.json(), {
        message: 'Authentication controls temporarily unavailable.'
      });
      await assert.rejects(authWindow(prefix, 60000), { status: 503 });
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
);
