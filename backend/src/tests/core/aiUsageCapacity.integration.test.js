const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'selects bounded usage windows by index and measures a synthetic backlog',
  { timeout: 120000 },
  async (t) => {
    process.env.AI_USAGE_ACCOUNTING_ENABLED = 'true';
    const mongo = await startMongo({ replicaSet: 'p18h-capacity' });
    t.after(async () => {
      await mongoose.disconnect();
      const cleanup = await mongo.stop();
      assert.equal(cleanup.productionDataUsed, false);
    });
    await mongoose.connect(mongo.uri);
    const State = require('../../modules/interview-prep/models/interviewCoordination');
    const { summarizeUsage } = require('../../core/ai/aiUsageLedger');
    await State.init();
    const now = Date.now();
    const minute = 60000;
    const count = 10000;
    const from = new Date(now - 5000 * minute);
    const to = new Date(now);
    const prefix = 'ai-usage:v1:';
    const rows = Array.from({ length: count }, (_, i) => {
      const execution = randomUUID();
      const startedAt = new Date(now - (i + 1) * minute);
      return {
        _id: prefix + +startedAt + ':' + execution + ':1',
        expiresAt: new Date(+startedAt + 30 * 86400000),
        value:
          i % 10 === 0
            ? {
                execution,
                provider: 'openai',
                startedAt,
                outcome: 'pending',
                unresolvedAfter: new Date(+startedAt + 1000)
              }
            : {
                execution,
                provider: 'openai',
                startedAt,
                outcome: 'succeeded',
                inputTokens: 100,
                outputTokens: 20
              }
      };
    });
    await State.insertMany(rows);
    const query = await State.find({ _id: { $gte: prefix + +from + ':', $lt: prefix + +to + ':' } })
      .select({ _id: 1 })
      .explain('executionStats');
    assert.equal(query.executionStats.nReturned, 5000);
    assert.ok(query.executionStats.totalKeysExamined <= 5001);
    const indexes = await State.collection.indexes();
    assert.ok(indexes.some((idx) => idx.key.expiresAt === 1 && idx.expireAfterSeconds === 0));
    const times = [];
    for (let run = 0; run < 12; run++) {
      const start = performance.now();
      const summary = await summarizeUsage(from, to);
      times.push(performance.now() - start);
      assert.equal(summary.status, 'available');
      assert.equal(summary.attempts, 4500);
      assert.equal(summary.unresolved, 500);
      assert.equal(summary.unknownCostAttempts, 4500);
    }
    times.sort((a, b) => a - b);
    const ms = (p) => Number(times[Math.ceil(times.length * p) - 1].toFixed(2));
    console.log(
      'P18H_CAPACITY ' +
        JSON.stringify({
          records: count,
          selected: 5000,
          keysExamined: query.executionStats.totalKeysExamined,
          sampleCount: times.length,
          p50Ms: ms(0.5),
          p95Ms: ms(0.95)
        })
    );
  }
);
