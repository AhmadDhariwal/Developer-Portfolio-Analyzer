const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');
const {
  normalizeBillingEvidence,
  parseUsdStringToNanos
} = require('../../core/ai/aiBillingNormalization');
const { exportAiUsageAccounting } = require('../../core/ai/aiUsageExport');
const { reconcileUsage } = require('../../core/ai/aiUsageReconciliation');

const backendRoot = path.resolve(__dirname, '../../..');
const exportCli = path.join(backendRoot, 'src/scripts/exportAiUsageAccounting.js');
const normalizeCli = path.join(backendRoot, 'src/scripts/normalizeAiBillingEvidence.js');
const reconcileCli = path.join(backendRoot, 'src/scripts/reconcileAiUsage.js');
const syntheticDir = path.join(backendRoot, 'src/tests/fixtures/p185SyntheticBilling');

function runCli(scriptPath, args, envOverrides = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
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
  'read-only accounting export preserves boundaries, incomplete/recovered records, known vs unknown cost, determinism and privacy',
  { timeout: 120000 },
  async (t) => {
    const mongo = await startMongo({ replicaSet: 'p185-export-only' });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-ai-export-'));
    t.after(async () => {
      await mongoose.disconnect();
      fs.rmSync(tempDir, { recursive: true, force: true });
      await mongo.stop();
    });

    await mongoose.connect(mongo.uri, { monitorCommands: true });
    const State = require('../../modules/interview-prep/models/interviewCoordination');
    await State.init();

    const from = '2026-10-01T00:00:00Z';
    const to = '2026-11-01T00:00:00Z';
    const startMs = Date.parse(from);
    const endMs = Date.parse(to);
    const expiresAt = new Date(Date.now() + 60 * 86400000);
    const sensitiveTenantDigest = 'a'.repeat(64);
    const sensitiveActorDigest = 'b'.repeat(64);

    const crossBoundaryExec = randomUUID();
    const docs = [
      // Before `from` (excluded)
      {
        _id: `ai-usage:v1:${startMs - 1}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(startMs - 1),
          provider: 'openai',
          model: 'gpt-6-luna-synthetic',
          observedModel: 'gpt-6-luna-synthetic',
          outcome: 'succeeded',
          relation: 'initial',
          inputTokens: 100,
          outputTokens: 10,
          costUsdNanos: 500,
          scope: { tenant: sensitiveTenantDigest, actor: sensitiveActorDigest, source: 'request' }
        }
      },
      // Retry attempt whose execution started 10s before `from`, but attempt startedAt === `from` (included)
      {
        _id: `ai-usage:v1:${startMs - 10000}:${crossBoundaryExec}:2`,
        expiresAt,
        value: {
          execution: crossBoundaryExec,
          ordinal: 2,
          startedAt: new Date(startMs),
          provider: 'gemini',
          model: 'gemini-2.5-flash-synthetic',
          observedModel: 'gemini-2.5-flash-synthetic',
          outcome: 'succeeded',
          relation: 'retry',
          inputTokens: 1200,
          outputTokens: 400,
          usageDimensions: {
            input: 1000,
            output: 300,
            cachedInput: 200,
            cacheCreation5m: 0,
            cacheCreation1h: 0,
            reasoning: 100
          },
          costUsdNanos: 1250000,
          priceVersion: 'v1-synthetic',
          recoveredAt: new Date(startMs + 60000),
          scope: { tenant: sensitiveTenantDigest, actor: sensitiveActorDigest, source: 'worker' }
        }
      },
      // Known zero cost (0 !== null)
      {
        _id: `ai-usage:v1:${startMs + 1000}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(startMs + 1000),
          provider: 'groq',
          model: 'openai/gpt-oss-120b-synthetic',
          observedModel: 'openai/gpt-oss-120b-synthetic',
          outcome: 'succeeded',
          relation: 'initial',
          inputTokens: 1500,
          outputTokens: 350,
          costUsdNanos: 0,
          priceVersion: 'v1-free-tier-synthetic',
          scope: { tenant: sensitiveTenantDigest, actor: sensitiveActorDigest, source: 'request' }
        }
      },
      // Ambiguous attempt with unknown cost (null)
      {
        _id: `ai-usage:v1:${startMs + 2000}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(startMs + 2000),
          provider: 'openai',
          model: 'gpt-6-luna-synthetic',
          observedModel: null,
          outcome: 'ambiguous',
          relation: 'initial',
          inputTokens: null,
          outputTokens: null,
          costUsdNanos: null
        }
      },
      // Unresolved pending intent
      {
        _id: `ai-usage:v1:${startMs + 3000}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(startMs + 3000),
          provider: 'anthropic',
          model: 'claude-haiku-5-5-synthetic',
          outcome: 'pending',
          relation: 'initial',
          unresolvedAfter: new Date(startMs + 10000)
        }
      },
      // Not dispatched
      {
        _id: `ai-usage:v1:${startMs + 4000}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(startMs + 4000),
          provider: 'xai',
          model: 'grok-4.7-synthetic',
          outcome: 'not_dispatched',
          relation: 'initial'
        }
      },
      // Exactly at `to` (half-open interval excludes)
      {
        _id: `ai-usage:v1:${endMs}:${randomUUID()}:1`,
        expiresAt,
        value: {
          execution: randomUUID(),
          ordinal: 1,
          startedAt: new Date(endMs),
          provider: 'openai',
          model: 'gpt-6-luna-synthetic',
          observedModel: 'gpt-6-luna-synthetic',
          outcome: 'succeeded',
          relation: 'initial',
          inputTokens: 999,
          outputTokens: 999,
          costUsdNanos: 999
        }
      }
    ];
    await State.insertMany(docs);
    const snapshotBefore = await State.find({}).sort({ _id: 1 }).lean();

    // Observe MongoDB commands during export to verify strictly read-only operations.
    const commands = [];
    const mongoClient = mongoose.connection.getClient();
    const onCommand = (ev) => commands.push(ev.commandName);
    mongoClient.on('commandStarted', onCommand);
    let firstExport;
    let secondExport;
    try {
      firstExport = await exportAiUsageAccounting({
        from,
        to,
        exportedAt: '2026-11-02T00:00:00.000Z'
      });
      secondExport = await exportAiUsageAccounting({
        from,
        to,
        exportedAt: '2026-11-02T00:00:00.000Z'
      });
    } finally {
      mongoClient.off('commandStarted', onCommand);
    }

    assert.ok(commands.includes('find'));
    assert.ok(
      commands.every((name) => ['find', 'getMore', 'killCursors'].includes(name)),
      `Unexpected DB commands during read-only export: ${commands.join(', ')}`
    );
    assert.deepEqual(await State.find({}).sort({ _id: 1 }).lean(), snapshotBefore);

    assert.equal(firstExport.serialized, secondExport.serialized);
    const exported = firstExport.payload;
    assert.equal(exported.exportMetadata.readOnly, true);
    assert.equal(exported.exportMetadata.counts.total, 5);
    assert.equal(exported.exportMetadata.counts.confirmedDispatched, 3);
    assert.equal(exported.exportMetadata.counts.recovered, 1);
    assert.equal(exported.exportMetadata.counts.unresolved, 1);
    assert.equal(exported.exportMetadata.counts.notDispatched, 1);
    assert.equal(exported.exportMetadata.counts.knownCost, 2); // 1250000 and 0
    assert.equal(exported.exportMetadata.counts.unknownCost, 1); // null

    const serialized = firstExport.serialized;
    assert.ok(!serialized.includes(sensitiveTenantDigest));
    assert.ok(!serialized.includes(sensitiveActorDigest));
    assert.ok(!serialized.includes('"scope"'));

    const groqRow = exported.attempts.find((row) => row.provider === 'groq');
    const ambiguousRow = exported.attempts.find((row) => row.outcome === 'ambiguous');
    assert.equal(groqRow.costUsdNanos, 0);
    assert.equal(ambiguousRow.costUsdNanos, null);

    // Output limits fail closed.
    await assert.rejects(
      exportAiUsageAccounting({ from, to, maxRecords: 4 }),
      (err) => err.code === 'EXPORT_RECORD_LIMIT_EXCEEDED'
    );
    await assert.rejects(
      exportAiUsageAccounting({ from, to, maxBytes: 512 }),
      (err) => err.code === 'EXPORT_BYTE_LIMIT_EXCEEDED'
    );

    // Duplicate (execution, ordinal) fails closed.
    const dupExec = randomUUID();
    await State.insertMany([
      {
        _id: `ai-usage:v1:${startMs + 5000}:${dupExec}:1`,
        expiresAt,
        value: {
          execution: dupExec,
          ordinal: 1,
          startedAt: new Date(startMs + 5000),
          provider: 'openai',
          outcome: 'succeeded'
        }
      },
      {
        _id: `ai-usage:v1:${startMs + 5001}:${dupExec}:1`,
        expiresAt,
        value: {
          execution: dupExec,
          ordinal: 1,
          startedAt: new Date(startMs + 5001),
          provider: 'openai',
          outcome: 'succeeded'
        }
      }
    ]);
    await assert.rejects(
      exportAiUsageAccounting({ from, to }),
      (err) => err.code === 'EXPORT_DUPLICATE_ATTEMPT'
    );

    // Clean up duplicate docs before testing CLI end-to-end pipeline.
    await State.deleteMany({ 'value.execution': dupExec });

    const exportOut = path.join(tempDir, 'accounting-export.json');
    const cliExport = await runCli(exportCli, ['--from', from, '--to', to, '--out', exportOut], {
      MONGODB_URI: mongo.uri
    });
    assert.equal(cliExport.code, 0, cliExport.stderr);

    const bundleOut = path.join(tempDir, 'reconcile-bundle.json');
    const cliNormalize = await runCli(normalizeCli, [
      '--from',
      from,
      '--to',
      to,
      '--input',
      path.join(syntheticDir, 'synthetic-all-providers-intake.json'),
      '--attempts',
      exportOut,
      '--out',
      bundleOut
    ]);
    assert.equal(cliNormalize.code, 0, cliNormalize.stderr);
    const normMeta = JSON.parse(cliNormalize.stdout).normalizationMetadata;
    assert.equal(normMeta.reconciled, false);
    assert.equal(normMeta.status, 'normalized_unreconciled');
    assert.equal(normMeta.unmatchedBillingModels.length, 3); // openai, anthropic, xai have no confirmed attempts for those synthetic models
    assert.equal(normMeta.unknownCostAttemptsSummary.totalUnknownCostAttempts, 1);

    const cliReconcile = await runCli(reconcileCli, [bundleOut]);
    assert.equal(cliReconcile.code, 0, cliReconcile.stderr);
    const reconciled = JSON.parse(cliReconcile.stdout);
    assert.equal(reconciled.status, 'comparison_requires_review');
    const geminiGroup = reconciled.groups.find(
      (g) => g.provider === 'gemini' && g.model === 'gemini-2.5-flash-synthetic'
    );
    assert.equal(geminiGroup.recovered, 1);
    assert.deepEqual(geminiGroup.billedMinusKnown, {
      inputTokens: '0',
      outputTokens: '0',
      costUsdNanos: '0'
    });
    const groqGroup = reconciled.groups.find(
      (g) => g.provider === 'groq' && g.model === 'openai/gpt-oss-120b-synthetic'
    );
    assert.deepEqual(groqGroup.billedMinusKnown, {
      inputTokens: '0',
      outputTokens: '0',
      costUsdNanos: '2100000'
    });
  }
);

test('offline billing normalization converts 5 providers deterministically and rejects invalid currencies, dimensions, duplicates and unknown costs', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-billing-norm-'));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const from = '2026-10-01T00:00:00Z';
  const to = '2026-11-01T00:00:00Z';

  assert.equal(parseUsdStringToNanos('0.001250000'), 1250000n);
  assert.equal(parseUsdStringToNanos('1234.567890123'), 1234567890123n);
  assert.throws(() => parseUsdStringToNanos(0.01), /decimal string/);
  assert.throws(() => parseUsdStringToNanos('0.1234567891'), /9 decimal places/);

  const jsonPath = path.join(syntheticDir, 'synthetic-all-providers-intake.json');
  const csvPath = path.join(syntheticDir, 'synthetic-providers-intake.csv');
  const fromJson = normalizeBillingEvidence({ from, to, files: [jsonPath] });
  const fromCsv = normalizeBillingEvidence({ from, to, files: [csvPath] });

  assert.deepEqual(fromJson.billingEvidence.rows, fromCsv.billingEvidence.rows);
  assert.equal(fromJson.billingEvidence.rows.length, 5);
  assert.equal(
    fromJson.billingEvidence.sha256,
    createHash('sha256').update(fs.readFileSync(jsonPath)).digest('hex')
  );
  assert.equal(fromJson.normalizationMetadata.reconciled, false);
  assert.equal(fromJson.normalizationMetadata.status, 'normalized_unreconciled');

  // Reordered multi-file normalization produces identical sha256 and rows.
  const part1 = path.join(tempDir, 'part-gemini.json');
  const part2 = path.join(tempDir, 'part-openai.json');
  fs.writeFileSync(
    part1,
    JSON.stringify({
      format: 'dpa-billing-intake:v1',
      from,
      to,
      provider: 'gemini',
      currency: 'USD',
      entries: [
        {
          model: 'gemini-2.5-flash-synthetic',
          inputTokens: '10',
          outputTokens: '5',
          costUsd: '0.000001'
        }
      ]
    })
  );
  fs.writeFileSync(
    part2,
    JSON.stringify({
      format: 'dpa-billing-intake:v1',
      from,
      to,
      provider: 'openai',
      currency: 'USD',
      entries: [
        { model: 'gpt-6-luna-synthetic', inputTokens: '20', outputTokens: '8', costUsd: '0.000002' }
      ]
    })
  );
  const orderA = normalizeBillingEvidence({ from, to, files: [part1, part2] });
  const orderB = normalizeBillingEvidence({ from, to, files: [part2, part1] });
  assert.deepEqual(orderA.billingEvidence, orderB.billingEvidence);
  assert.deepEqual(
    orderA.normalizationMetadata.provenance,
    orderB.normalizationMetadata.provenance
  );

  // Duplicate model across files is rejected.
  const dupFile = path.join(tempDir, 'dup.json');
  fs.writeFileSync(
    dupFile,
    JSON.stringify({
      format: 'dpa-billing-intake:v1',
      from,
      to,
      provider: 'gemini',
      currency: 'USD',
      entries: [
        {
          model: 'gemini-2.5-flash-synthetic',
          inputTokens: '1',
          outputTokens: '1',
          costUsd: '0.000001'
        }
      ]
    })
  );
  assert.throws(
    () => normalizeBillingEvidence({ from, to, files: [part1, dupFile] }),
    (err) => err.code === 'BILLING_DUPLICATE_MODEL_ROW'
  );

  // Unsupported currency, ambiguous dimensions, mismatched window, and unknown cost fail closed.
  const writeJson = (name, obj) => {
    const file = path.join(tempDir, name);
    fs.writeFileSync(file, JSON.stringify(obj));
    return file;
  };
  const eurFile = writeJson('eur.json', {
    format: 'dpa-billing-intake:v1',
    from,
    to,
    provider: 'openai',
    currency: 'EUR',
    entries: [
      { model: 'gpt-6-luna-synthetic', inputTokens: '10', outputTokens: '5', costUsd: '1.00' }
    ]
  });
  assert.throws(
    () => normalizeBillingEvidence({ from, to, files: [eurFile] }),
    (err) => err.code === 'BILLING_UNSUPPORTED_CURRENCY'
  );

  const ambiguousFile = writeJson('ambiguous.json', {
    format: 'dpa-billing-intake:v1',
    from,
    to,
    provider: 'openai',
    currency: 'USD',
    entries: [
      {
        model: 'gpt-6-luna-synthetic',
        inputTokens: '10',
        outputTokens: '5',
        audioTokens: '3',
        costUsd: '1.00'
      }
    ]
  });
  assert.throws(
    () => normalizeBillingEvidence({ from, to, files: [ambiguousFile] }),
    (err) => err.code === 'BILLING_AMBIGUOUS_DIMENSION'
  );

  const badWindowFile = writeJson('bad-window.json', {
    format: 'dpa-billing-intake:v1',
    from,
    to: '2026-10-31T00:00:00Z',
    provider: 'openai',
    currency: 'USD',
    entries: [
      { model: 'gpt-6-luna-synthetic', inputTokens: '10', outputTokens: '5', costUsd: '1.00' }
    ]
  });
  assert.throws(
    () => normalizeBillingEvidence({ from, to, files: [badWindowFile] }),
    (err) => err.code === 'BILLING_WINDOW_MISMATCH'
  );

  const unknownCostFile = writeJson('unknown-cost.json', {
    format: 'dpa-billing-intake:v1',
    from,
    to,
    provider: 'xai',
    currency: 'USD',
    entries: [{ model: 'grok-4.7-synthetic', inputTokens: '10', outputTokens: '5', costUsd: null }]
  });
  assert.throws(
    () => normalizeBillingEvidence({ from, to, files: [unknownCostFile] }),
    (err) => err.code === 'BILLING_UNKNOWN_COST'
  );
  const unknownReport = normalizeBillingEvidence({
    from,
    to,
    files: [unknownCostFile],
    allowUnknownCost: true
  });
  assert.equal(unknownReport.billingEvidence, undefined);
  assert.equal(unknownReport.normalizationMetadata.status, 'incomplete_unknown_billing_cost');
  assert.equal(unknownReport.normalizationMetadata.unknownCostBillingRecordsCount, 1);

  // Verify reconcileUsage accepts normalized output directly.
  const reconciled = reconcileUsage({
    from,
    to,
    attempts: [],
    billingEvidence: fromJson.billingEvidence
  });
  assert.equal(reconciled.status, 'comparison_requires_review');
  assert.equal(reconciled.groups.length, 5);
  assert.ok(reconciled.groups.every((group) => group.unmatchedBilling === true));
});
