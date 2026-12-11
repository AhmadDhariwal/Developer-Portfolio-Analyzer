const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

const backendRoot = path.resolve(__dirname, '../../..');
const replayCli = path.join(backendRoot, 'src/scripts/replayAiUsageRecovery.js');

function runReplayCli(args, envOverrides = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [replayCli, ...args], {
      cwd: backendRoot,
      env: {
        ...Object.fromEntries(
          ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR']
            .filter((key) => process.env[key] !== undefined)
            .map((key) => [key, process.env[key]])
        ),
        ...envOverrides
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

test(
  'AI recovery replay CLI enforces dry-run/authorization, validates input, preserves scope, prevents duplicates, and handles concurrent/interrupted/failing writes',
  { timeout: 180000 },
  async (t) => {
    const mongo = await startMongo({ replicaSet: 'p185-recovery-replay' });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-recovery-replay-'));
    const previousEnv = {
      JWT_SECRET: process.env.JWT_SECRET,
      AI_USAGE_SCOPE_KEY: process.env.AI_USAGE_SCOPE_KEY
    };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.AI_USAGE_SCOPE_KEY = randomBytes(32).toString('hex');

    t.after(async () => {
      for (const [key, val] of Object.entries(previousEnv)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
      await mongoose.disconnect();
      fs.rmSync(tempDir, { recursive: true, force: true });
      await mongo.stop();
    });

    await mongoose.connect(mongo.uri);
    const State = require('../../modules/interview-prep/models/interviewCoordination');
    const { registry } = require('../../core/observability/metricsService');
    const { authorizedAiScope } = require('../../core/ai/aiUsageScope');
    const { RECOVERY_ACK, runRecoveryReplay } = require('../../core/ai/aiUsageRecoveryReplay');
    await State.init();

    const now = Date.now();
    const pendingExec = randomUUID();
    const pendingId = `ai-usage:v1:${now - 5000}:${pendingExec}:1`;
    const terminalExec = randomUUID();
    const terminalId = `ai-usage:v1:${now - 4000}:${terminalExec}:1`;
    const missingOutcomeExec = randomUUID();
    const missingOutcomeId = `ai-usage:v1:${now - 3000}:${missingOutcomeExec}:2`;
    const intentOnlyExec = randomUUID();
    const intentOnlyId = `ai-usage:v1:${now - 2000}:${intentOnlyExec}:1`;

    const realScope = authorizedAiScope({
      _id: '507f1f77bcf86cd799439011',
      organizationId: '507f1f77bcf86cd799439022'
    });

    // Seed: (1) pending intent with real tenant/actor scope, (2) already terminal failed record.
    await State.insertMany([
      {
        _id: pendingId,
        expiresAt: new Date(now + 30 * 86400000),
        value: {
          execution: pendingExec,
          ordinal: 1,
          provider: 'openai',
          model: 'gpt-6-luna',
          startedAt: new Date(now - 5000),
          relation: 'initial',
          outcome: 'pending',
          scope: realScope
        }
      },
      {
        _id: terminalId,
        expiresAt: new Date(now + 30 * 86400000),
        value: {
          execution: terminalExec,
          ordinal: 1,
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          observedModel: 'gemini-2.5-flash',
          startedAt: new Date(now - 4000),
          relation: 'initial',
          outcome: 'failed',
          inputTokens: 10,
          outputTokens: 0,
          costUsdNanos: null,
          scope: realScope
        }
      }
    ]);

    const pricingEffectiveAt = new Date(Math.floor((now - 3600000) / 1000) * 1000)
      .toISOString()
      .replace('.000Z', 'Z');
    const validPendingOutcome = {
      event: 'ai_usage_write_failed',
      phase: 'outcome',
      attemptId: pendingId,
      execution: pendingExec,
      ordinal: 1,
      feature: 'resume-analysis',
      provider: 'openai',
      model: 'gpt-6-luna',
      observedModel: 'gpt-6-luna',
      relation: 'initial',
      outcome: 'succeeded',
      startedAt: new Date(now - 4900).toISOString(),
      durationMs: 210,
      inputTokens: 1000,
      outputTokens: 200,
      usageDimensions: {
        input: 1000,
        output: 200,
        cachedInput: 0,
        cacheCreation5m: 0,
        cacheCreation1h: 0,
        reasoning: 0
      },
      costUsdNanos: 5000,
      priceVersion: 'v1-fixture',
      pricing: {
        effectiveAt: pricingEffectiveAt,
        lines: [
          { dimension: 'input', units: 1000, usdMicrosPerMillion: 3000 },
          { dimension: 'output', units: 200, usdMicrosPerMillion: 10000 }
        ]
      }
    };

    const validMissingOutcome = {
      event: 'ai_usage_write_failed',
      phase: 'recovery',
      attemptId: missingOutcomeId,
      execution: missingOutcomeExec,
      ordinal: 2,
      feature: 'skill-gap',
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      observedModel: 'openai/gpt-oss-120b',
      relation: 'fallback',
      outcome: 'succeeded',
      inputTokens: 50,
      outputTokens: 25
    };

    const alreadyTerminalReplay = {
      event: 'ai_usage_write_failed',
      phase: 'outcome',
      attemptId: terminalId,
      provider: 'gemini',
      relation: 'initial',
      outcome: 'succeeded'
    };

    const intentOnlyEvent = {
      event: 'ai_usage_write_failed',
      phase: 'intent',
      attemptId: intentOnlyId,
      provider: 'anthropic',
      relation: 'initial',
      outcome: 'pending'
    };

    const invalidEvents = [
      // Untrusted spoofed tenant/scope/secret payload
      {
        ...validMissingOutcome,
        scope: { tenant: 'spoofed-tenant' },
        providerError: 'secret-provider-key-sk-test123'
      },
      // Unsupported event version
      {
        ...validMissingOutcome,
        attemptId: `ai-usage:v2:${now - 1000}:${randomUUID()}:1`
      },
      // Expired outside 30-day retention window
      {
        ...validMissingOutcome,
        attemptId: `ai-usage:v1:${now - 31 * 86400000}:${randomUUID()}:1`
      },
      // Tampered pricing total
      {
        ...validPendingOutcome,
        attemptId: `ai-usage:v1:${now - 1500}:${randomUUID()}:1`,
        execution: undefined,
        costUsdNanos: 99999999
      }
    ];

    const ndjsonPath = path.join(tempDir, 'recovery.ndjson');
    fs.writeFileSync(
      ndjsonPath,
      [
        JSON.stringify(validPendingOutcome),
        JSON.stringify(validPendingOutcome), // duplicate within file
        JSON.stringify(validMissingOutcome),
        JSON.stringify(alreadyTerminalReplay),
        JSON.stringify(intentOnlyEvent),
        ...invalidEvents.map((e) => JSON.stringify(e)),
        '{malformed-json-line-with-secret-sk-should-never-appear'
      ].join('\n') + '\n'
    );

    // 1. Dry-run by default performs zero DB writes and separates counts accurately.
    const dryRun = await runReplayCli(['--input', ndjsonPath], { MONGODB_URI: mongo.uri });
    assert.equal(dryRun.code, 0, dryRun.stderr);
    const dryReport = JSON.parse(dryRun.stdout);
    assert.equal(dryReport.mode, 'dry-run');
    assert.equal(dryReport.accepted, 4);
    assert.equal(dryReport.rejected, 5);
    assert.equal(dryReport.recovered, 0);
    assert.equal(dryReport.wouldRecover, 2);
    assert.equal(dryReport.duplicate, 2); // 1 within-file duplicate + 1 already terminal in DB
    assert.equal(dryReport.unresolved, 1); // intent-only event never reconstructed
    assert.doesNotMatch(
      dryRun.stdout + dryRun.stderr,
      /secret-provider-key|sk-test123|spoofed-tenant|sk-should-never/
    );
    assert.equal((await State.findById(pendingId).lean()).value.outcome, 'pending');
    assert.equal(await State.findById(missingOutcomeId).lean(), null);
    assert.equal(await State.findById(intentOnlyId).lean(), null);

    // 2. --apply without authorization fails closed with zero DB writes.
    const unauthorized = await runReplayCli(['--input', ndjsonPath, '--apply'], {
      MONGODB_URI: mongo.uri
    });
    assert.equal(unauthorized.code, 1);
    assert.match(unauthorized.stderr, /--ack authorized-ai-recovery-replay/i);
    assert.equal((await State.findById(pendingId).lean()).value.outcome, 'pending');

    // Conflicting --dry-run and --apply fails closed.
    const conflictingFlags = await runReplayCli(
      ['--input', ndjsonPath, '--dry-run', '--apply', '--ack', RECOVERY_ACK],
      { MONGODB_URI: mongo.uri }
    );
    assert.equal(conflictingFlags.code, 1);

    // 3. Authorized --apply persists pending & missing outcomes, preserves scope and first-terminal-record.
    const applied = await runReplayCli(['--input', ndjsonPath, '--apply', '--ack', RECOVERY_ACK], {
      MONGODB_URI: mongo.uri
    });
    assert.equal(applied.code, 0, applied.stderr);
    const applyReport = JSON.parse(applied.stdout);
    assert.equal(applyReport.mode, 'apply');
    assert.equal(applyReport.accepted, 4);
    assert.equal(applyReport.rejected, 5);
    assert.equal(applyReport.recovered, 2);
    assert.equal(applyReport.duplicate, 2);
    assert.equal(applyReport.unresolved, 1);

    const recoveredPending = await State.findById(pendingId).lean();
    assert.equal(recoveredPending.value.outcome, 'succeeded');
    assert.deepEqual(recoveredPending.value.scope, realScope);
    assert.equal(recoveredPending.value.costUsdNanos, 5000);
    assert.ok(recoveredPending.value.recoveredAt instanceof Date);

    // Original terminal record stayed 'failed' (first-terminal-record semantics preserved).
    const existingTerminal = await State.findById(terminalId).lean();
    assert.equal(existingTerminal.value.outcome, 'failed');

    // Unattributed missing outcome has null tenant/actor and cannot be spoofed.
    const recoveredMissing = await State.findById(missingOutcomeId).lean();
    assert.equal(recoveredMissing.value.outcome, 'succeeded');
    assert.equal(recoveredMissing.value.scope.tenant, null);
    assert.equal(recoveredMissing.value.scope.actor, null);
    assert.equal(await State.findById(intentOnlyId).lean(), null);

    // 4. Concurrent two-process replay of overlapping files prevents duplicates.
    const concurrentIds = Array.from({ length: 6 }, (_, i) => {
      const ex = randomUUID();
      return `ai-usage:v1:${now - 1000 - i}:${ex}:1`;
    });
    const makeEnvelope = (ids) => ({
      version: 'ai-usage-recovery:v1',
      events: ids.map((attemptId) => ({
        event: 'ai_usage_write_failed',
        phase: 'outcome',
        attemptId,
        provider: 'xai',
        model: 'grok-4.7',
        observedModel: 'grok-4.7',
        relation: 'initial',
        outcome: 'succeeded',
        inputTokens: 12,
        outputTokens: 4
      }))
    });
    const fileA = path.join(tempDir, 'concurrent-a.json');
    const fileB = path.join(tempDir, 'concurrent-b.json');
    fs.writeFileSync(fileA, JSON.stringify(makeEnvelope(concurrentIds)));
    fs.writeFileSync(fileB, JSON.stringify(makeEnvelope([...concurrentIds].reverse())));

    const [resA, resB] = await Promise.all([
      runReplayCli(['--input', fileA, '--apply', '--ack', RECOVERY_ACK], {
        MONGODB_URI: mongo.uri
      }),
      runReplayCli(['--input', fileB, '--apply', '--ack', RECOVERY_ACK], {
        MONGODB_URI: mongo.uri
      })
    ]);
    assert.equal(resA.code, 0, resA.stderr);
    assert.equal(resB.code, 0, resB.stderr);
    const repA = JSON.parse(resA.stdout);
    const repB = JSON.parse(resB.stdout);
    assert.equal(repA.recovered + repB.recovered, 6);
    assert.equal(repA.duplicate + repB.duplicate, 6);
    assert.equal(await State.countDocuments({ _id: { $in: concurrentIds } }), 6);

    // 5. Interrupted replay stops cleanly and completes idempotently on retry.
    const interruptIds = [0, 1, 2].map((i) => `ai-usage:v1:${now - 500 - i}:${randomUUID()}:1`);
    const interruptFile = path.join(tempDir, 'interrupt.json');
    fs.writeFileSync(interruptFile, JSON.stringify(makeEnvelope(interruptIds)));
    let calls = 0;
    const interruptedReport = await runRecoveryReplay({
      files: [interruptFile],
      apply: true,
      authorized: true,
      shouldStop: () => ++calls > 1
    });
    assert.equal(interruptedReport.interrupted, true);
    assert.equal(interruptedReport.recovered, 1);
    assert.equal(interruptedReport.unprocessed, 2);
    assert.equal(interruptedReport.unresolved, 2);

    const resumeReport = await runRecoveryReplay({
      files: [interruptFile],
      apply: true,
      authorized: true
    });
    assert.equal(resumeReport.interrupted, false);
    assert.equal(resumeReport.duplicate, 1);
    assert.equal(resumeReport.recovered, 2);

    // 6. Write failure handling increments recovery counter and hides secrets/PII.
    const failId = `ai-usage:v1:${now - 100}:${randomUUID()}:1`;
    const failFile = path.join(tempDir, 'write-fail.json');
    fs.writeFileSync(failFile, JSON.stringify(makeEnvelope([failId])));
    const updateMock = t.mock.method(State, 'updateOne', async () => {
      throw new Error('mongodb://user:supersecret@db.internal:27017 write outage');
    });
    const errorLogMock = t.mock.method(console, 'error', () => {});
    try {
      const failReport = await runRecoveryReplay({
        files: [failFile],
        apply: true,
        authorized: true
      });
      assert.equal(failReport.writeFailures, 1);
      assert.equal(failReport.recovered, 0);
      assert.equal(failReport.unresolved, 1);
      assert.equal(updateMock.mock.callCount(), 3);
      const recoveryCounter = registry.getSingleMetric('dpa_ai_usage_write_failures_total');
      const recoveryMetric = (await recoveryCounter.get()).values.find(
        (v) => v.labels.phase === 'recovery'
      );
      assert.ok(recoveryMetric.value >= 1);
      const logged = errorLogMock.mock.calls.map((c) => String(c.arguments[0])).join('\n');
      assert.doesNotMatch(logged, /supersecret/);
    } finally {
      updateMock.mock.restore();
      errorLogMock.mock.restore();
    }
  }
);
