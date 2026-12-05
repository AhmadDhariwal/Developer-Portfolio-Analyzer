const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');
const { installProviders } = require('../fixtures/aiUsageFixture.cjs');

async function eventually(label, probe) {
  const deadline = Date.now() + 14000;
  do {
    const result = await probe();
    if (result) return result;
    await delay(80);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + label);
}

test(
  'F1 accounts for observed provider work with scoped reporting and recoverable evidence',
  { timeout: 180000 },
  async (t) => {
    const fresh = process.env.F1_FRESH === '1';
    const input = fresh ? 217 : 100;
    const output = fresh ? 43 : 20;
    const mongo = await startMongo({ replicaSet: fresh ? 'f1-fresh-usage' : 'f1-usage' });
    const evidence = { fresh, input, output };
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.AI_USAGE_SCOPE_KEY = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    process.env.AI_CIRCUIT_FAILURE_THRESHOLD = '20';
    process.env.AI_USAGE_PRICING_JSON = JSON.stringify([
      {
        provider: 'openai',
        model: 'gpt-fixture',
        version: 'fixture-old',
        effectiveAt: '2020-01-01T00:00:00Z',
        inputUsdMicrosPerMillion: 1,
        outputUsdMicrosPerMillion: 1
      },
      {
        provider: 'openai',
        model: 'gpt-fixture',
        version: 'fixture-verified',
        effectiveAt: '2025-01-01T00:00:00Z',
        inputUsdMicrosPerMillion: 2500000,
        outputUsdMicrosPerMillion: 8000000
      },
      {
        provider: 'openai',
        model: 'gpt-fixture',
        version: 'fixture-future',
        effectiveAt: '2099-01-01T00:00:00Z',
        inputUsdMicrosPerMillion: 1,
        outputUsdMicrosPerMillion: 1
      },
      {
        provider: 'xai',
        model: 'grok-fixture',
        version: 'fixture-xai',
        effectiveAt: '2025-01-01T00:00:00Z',
        inputUsdMicrosPerMillion: 1,
        outputUsdMicrosPerMillion: 1
      }
    ]);
    const children = new Set();
    let server;
    t.after(async () => {
      for (const child of children) {
        if (child.exitCode !== null || child.signalCode !== null) continue;
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
      if (server) {
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
      }
      await mongoose.disconnect();
      evidence.cleanup = await mongo.stop();
      console.log('F1_EVIDENCE ' + JSON.stringify(evidence));
    });
    await mongoose.connect(mongo.uri);
    const { calls, manager } = installProviders({ input, output });
    const ai = require('../../core/ai/aiservice');
    const State = require('../../modules/interview-prep/models/interviewCoordination');
    const { startAttempt, reconcileOutcomeEvidence } = require('../../core/ai/aiUsageLedger');
    const { authorizedAiScope } = require('../../core/ai/aiUsageScope');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const { protect } = require('../../core/middleware/authmiddleware');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const AdmissionState = require('../../core/ai/models/aiProviderAdmission');
    await Settings.create({ scope: 'global' });
    await Promise.all([User.init(), Organization.init(), State.init(), AdmissionState.init()]);
    const actor = (name, role, organizationId) =>
      User.create({
        role,
        name,
        email: name + '@fixture.invalid',
        isVerified: true,
        providers: ['github'],
        organizationId
      });
    const root = await actor('root', 'super_admin');
    const org = (name) =>
      Organization.create({ name, slug: name, ownerId: root._id, createdBy: root._id });
    const alpha = await org('alpha');
    const beta = await org('beta');
    const alice = await actor('alice', 'developer', alpha._id);
    const bob = await actor('bob', 'developer', beta._id);
    const collection = () => State.find({ _id: /^ai-usage:v1:/ }).lean();
    const recorded = (count) =>
      eventually('terminal evidence for ' + count + ' attempts', async () => {
        const rows = await collection();
        return rows.filter((row) => row.value.outcome !== 'pending').length === count && rows;
      });
    const app = express();
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    // Importing the platform router registers models and starts their index
    // initialization. Finish that setup before measuring bounded admission.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    const admission = require('../../core/ai/aiProviderAdmissionService');
    await eventually('existing global admission to become ready', async () => {
      try {
        const lease = await admission.enter('global', Date.now() + 2000, 3000);
        await admission.release(lease);
        return true;
      } catch (error) {
        if (error.aiReason !== 'coordination_unavailable') throw error;
        return false;
      }
    });
    app.get('/fixture-ai/:case', protect, async (req, res) => {
      const name = req.params.case;
      const provider = ['gemini', 'groq', 'xai'].includes(name) ? name : 'openai';
      const priority = name === 'fallback' ? ['openai', 'anthropic'] : [provider];
      const result = await ai.runAIAnalysis(
        name + '-fixture-private-resume',
        { baseline: true },
        name === 'retry' ? 1 : 0,
        {
          feature: 'resume-analysis',
          returnMeta: true,
          requestPolicy: {
            providerPriority: priority,
            allowedProviders: priority,
            cacheResponse: name === 'success'
          }
        }
      );
      res.json(result);
    });
    if (process.env.F1_BROWSER_BUILD) {
      const assets = resolve(process.env.F1_BROWSER_BUILD, 'browser');
      app.use(express.static(assets));
      app.use((_req, res) => {
        res.set(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
        );
        res.sendFile(resolve(assets, 'index.html'));
      });
    }
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const request = (path, account) =>
      fetch(origin + path, {
        headers: account
          ? { Authorization: 'Bearer ' + sign(account), 'x-request-id': 'fixture-private-header' }
          : {},
        signal: AbortSignal.timeout(15000)
      });
    const call = async (name, account = alice) => {
      const res = await request('/fixture-ai/' + name, account);
      assert.equal(res.status, 200);
      return res.json();
    };
    assert.deepEqual((await call('success')).value, { real: true });
    assert.equal((await call('success')).reason, 'cache_hit');
    ai.recordDeterministicSkip('fixture');
    assert.equal(calls.length, 1);
    assert.equal((await call('retry')).ok, true);
    assert.equal((await call('fallback')).provider, 'anthropic');
    assert.equal((await call('missing')).ok, true);
    for (const provider of ['gemini', 'groq', 'xai'])
      assert.equal((await call(provider, bob)).provider, provider);
    assert.deepEqual((await call('ambiguous', bob)).value, { baseline: true });
    await Promise.all(Array.from({ length: 4 }, (_, index) => call('concurrent' + index, bob)));
    const rows = await recorded(14);
    assert.equal(calls.length, 14);
    const val = rows.map(({ value }) => value);
    assert.deepEqual(
      Object.fromEntries(
        ['initial', 'retry', 'fallback'].map((relation) => [
          relation,
          val.filter((row) => row.relation === relation).length
        ])
      ),
      { initial: 12, retry: 1, fallback: 1 }
    );
    assert.equal(val.filter((entry) => entry.outcome === 'succeeded').length, 11);
    assert.equal(val.filter((entry) => entry.outcome === 'failed').length, 2);
    assert.equal(val.filter((entry) => entry.outcome === 'ambiguous').length, 1);
    // Independent fixture formula uses USD per million tokens and converts once to nanodollars.
    const perOpenai = Math.round((input * 2.5 + output * 8) * 1000);
    const priced = val.filter((row) => row.priceVersion);
    assert.equal(priced.length, 7);
    assert.ok(
      priced.every(
        (row) => row.priceVersion === 'fixture-verified' && row.costUsdNanos === perOpenai
      )
    );
    assert.equal(val.find((row) => row.provider === 'gemini').outputTokens, output);
    assert.equal(val.find((row) => row.provider === 'anthropic').inputTokens, input);
    assert.equal(val.find((row) => row.provider === 'xai').costUsdNanos, null);
    assert.ok(val.every((row) => row.feature === 'resume-analysis'));
    const scopeA = authorizedAiScope(alice);
    const scopeB = authorizedAiScope(bob);
    assert.notEqual(scopeA.tenant, scopeB.tenant);
    assert.equal(val.filter((row) => row.scope.tenant === scopeA.tenant).length, 6);
    assert.equal(val.filter((row) => row.scope.tenant === scopeB.tenant).length, 8);
    const assertSafe = (object) => {
      const serialized = JSON.stringify(object);
      for (const secret of [
        'fixture-private',
        'fixture-secret-key',
        String(alice._id),
        String(alpha._id),
        String(beta._id),
        'alice@fixture.invalid'
      ])
        assert.ok(!serialized.includes(secret));
    };
    assertSafe(rows);

    const report = async (suffix = '') => {
      const res = await request('/api/super-admin/analytics' + suffix, root);
      assert.equal(res.status, 200);
      return (await res.json()).summary;
    };
    assert.equal((await request('/api/super-admin/analytics')).status, 401);
    assert.equal((await request('/api/super-admin/analytics', alice)).status, 403);
    const summary = await report();
    assert.ok(summary.aiUsage);
    assert.equal(summary.observedAiUsage.executions, 12);
    assert.ok(summary.observedAiUsage.retries > 0);
    assert.ok(summary.observedAiUsage.fallbacks > 0);
    assert.equal(summary.observedAiUsage.recovered, 0);
    assert.equal(
      summary.observedAiUsage.unknownCostAttempts,
      summary.observedAiUsage.attempts - summary.observedAiUsage.pricedAttempts
    );
    assert.equal(summary.observedAiUsage.costUsdNanos, perOpenai * 7);
    assert.equal(summary.observedAiUsage.inputTokens, input * 11);
    assert.equal(summary.observedAiUsage.outputTokens, output * 11 - 2);
    const orgUsage = await report('?organizationId=' + alpha._id);
    assert.equal(orgUsage.observedAiUsage.attempts, 6);
    assertSafe(orgUsage.observedAiUsage);
    assert.ok(!JSON.stringify(orgUsage.observedAiUsage).includes(scopeA.tenant));
    assert.equal((await report('?role=developer')).observedAiUsage.status, 'unsupported_scope');
    evidence.accounting = {
      attempts: 14,
      executions: 12,
      priced: 7,
      costUsdNanos: perOpenai * 7,
      tokenInput: input * 11,
      tokenOutput: output * 11 - 2,
      cacheHitDispatches: 0,
      tenantAttempts: [6, 8]
    };

    const worker = (mode) => {
      const child = fork(resolve(__dirname, '../fixtures/aiUsageFixture.cjs'), [mode], {
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          JWT_SECRET: process.env.JWT_SECRET,
          AI_USAGE_SCOPE_KEY: process.env.AI_USAGE_SCOPE_KEY,
          AI_USAGE_PRICING_JSON: process.env.AI_USAGE_PRICING_JSON,
          F1_TEST_MONGO: mongo.uri,
          F1_TEST_INPUT: String(input),
          F1_TEST_OUTPUT: String(output),
          F1_TEST_ACTOR: String(alice._id)
        },
        silent: true
      });
      children.add(child);
      child.stdout.resume();
      child.stderr.resume();
      return child;
    };
    const interrupted = worker('held');
    const interruptedExit = once(interrupted, 'exit');
    assert.deepEqual((await once(interrupted, 'message'))[0], { type: 'dispatched' });
    interrupted.kill('SIGKILL');
    await interruptedExit;
    const restarted = worker('success');
    assert.equal((await once(restarted, 'exit'))[0], 0);
    await recorded(15);
    const recovered = await eventually('old pending intent reported as unresolved', async () => {
      const report = await require('../../core/ai/aiUsageLedger').summarizeUsage(
        new Date(0),
        new Date(Date.now() + 1000)
      );
      return report.unresolved === 1 && report;
    });
    assert.equal(recovered.attempts, 15);
    const workerRows = (await collection()).filter((row) => row.value.scope.source === 'worker');
    assert.equal(workerRows.length, 2);
    assert.ok(workerRows.every((row) => row.value.scope.tenant === scopeA.tenant));

    const execution = {
      id: randomUUID(),
      startedAt: Date.now(),
      feature: 'weekly-report',
      scope: scopeA
    };
    const first = startAttempt(execution, 'openai', 'gpt-fixture', 1, 1000);
    const repeated = startAttempt(execution, 'openai', 'gpt-fixture', 1, 1000);
    await Promise.all([first.prepare(), repeated.prepare()]);
    first.dispatch();
    first.observe({ prompt_tokens: input, completion_tokens: output }, 'gpt-fixture');
    await first.finish(true);
    repeated.dispatch();
    await repeated.finish(false);
    const filtered = (await recorded(16)).filter(({ value }) => value.execution === execution.id);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].value.costUsdNanos, perOpenai);

    const write = State.updateOne;
    let rejected = 0;
    const transient = t.mock.method(State, 'updateOne', function (filter, update, options) {
      if (Array.isArray(update) && rejected++ < 2)
        return Promise.reject(Error('fixture-private-write'));
      return write.call(this, filter, update, options);
    });
    assert.equal((await call('transient-write')).ok, true);
    await recorded(17);
    transient.mock.restore();
    assert.equal(rejected, 3);
    const log = t.mock.method(console, 'error', () => {});
    const failed = t.mock.method(State, 'updateOne', function (filter, update, options) {
      if (Array.isArray(update)) return Promise.reject(Error('fixture-private-write'));
      return write.call(this, filter, update, options);
    });
    assert.equal((await call('terminal-write')).ok, true);
    const fallback = await eventually('sanitized terminal write evidence', () =>
      log.mock.calls
        .map(({ arguments: args }) => args[0])
        .find((line) => String(line).includes('ai_usage_write_failed'))
    );
    failed.mock.restore();
    log.mock.restore();
    const event = JSON.parse(fallback);
    assert.equal(event.phase, 'outcome');
    assert.equal(event.costUsdNanos, perOpenai);
    assertSafe(event);
    assert.equal(
      (await collection()).find((row) => row._id === event.attemptId).value.outcome,
      'pending'
    );
    const recoveryLog = t.mock.method(console, 'error', () => {});
    const outage = t.mock.method(State, 'updateOne', async () => {
      throw Error('fixture-private-recovery-outage');
    });
    let retryEvidence;
    try {
      assert.equal(await reconcileOutcomeEvidence(event), false);
      assert.equal(outage.mock.callCount(), 3);
      retryEvidence = JSON.parse(recoveryLog.mock.calls[0].arguments[0]);
      assert.equal(retryEvidence.phase, 'recovery');
      assertSafe(retryEvidence);
    } finally {
      outage.mock.restore();
      recoveryLog.mock.restore();
    }
    assert.deepEqual(
      await Promise.all([reconcileOutcomeEvidence(event), reconcileOutcomeEvidence(retryEvidence)]),
      [true, true]
    );
    const replayed = (await recorded(18)).find((row) => row._id === event.attemptId);
    assert.equal(replayed.value.costUsdNanos, perOpenai);
    assert.equal(replayed.value.scope.tenant, scopeA.tenant);
    assert.ok(replayed.value.recoveredAt instanceof Date);
    assert.deepEqual(replayed.value.pricing, event.pricing);
    assert.equal((await report()).observedAiUsage.recovered, 1);
    evidence.recovery = {
      pendingAfterKill: 1,
      duplicateWritesCollapsed: true,
      recoveredWriteRetries: 2,
      replayExhaustionObservable: true,
      exhaustedWriteReconciled: true
    };

    const perf = {};
    for (const mode of fresh ? ['accounted', 'baseline'] : ['baseline', 'accounted']) {
      process.env.AI_USAGE_ACCOUNTING_ENABLED = mode === 'accounted' ? 'true' : 'false';
      const times = [];
      for (let index = 0; index < 10; index++) {
        const started = performance.now();
        assert.equal(
          (
            await manager.execute('timed-' + mode + index, {
              retries: 0,
              timeoutMs: 2000,
              requestPolicy: { allowedProviders: ['openai'] }
            })
          ).ok,
          true
        );
        times.push(performance.now() - started);
      }
      perf[mode] = Number(times.sort((a, b) => a - b)[4].toFixed(2));
    }
    process.env.AI_USAGE_ACCOUNTING_ENABLED = 'true';
    await recorded(28);
    evidence.p50Ms = perf;

    if (process.env.F1_BROWSER_BUILD) {
      const { startBrowser } = require('../fixtures/disposableBrowser');
      const browser = await startBrowser();
      try {
        const page = await browser.page({
          init: `if (location.origin === ${JSON.stringify(origin)}) {
          localStorage.setItem('token', ${JSON.stringify(sign(root))});
          localStorage.setItem('user', ${JSON.stringify(JSON.stringify({ role: root.role, name: root.name, _id: root.id }))});
        }`
        });
        try {
          await page.navigate(origin + '/super-admin/analytics');
          await page.wait(
            `(() => { const body = document.body.textContent.replace(/\\s+/g, ' ');
          return body.includes('Observed AI provider usage') &&
          body.includes('Estimated AI activity by saved artifact') &&
          body.includes('1 recovered attempts') &&
          body.includes('with unknown cost') &&
          body.includes('of 28 attempts priced'); })()`,
            'observed and estimated AI views in the built Analytics page'
          );
        } finally {
          await page.close();
        }
      } finally {
        await browser.stop();
      }
      evidence.browser = true;
    }
  }
);
