const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const test = require('node:test');
const { reconcileUsage } = require('../../core/ai/aiUsageReconciliation');
const fixture = require('../fixtures/p18h1Reconciliation.json');

test('reconciliation CLI is reproducible and preserves exact-model discrepancies and unknowns', () => {
  const args = [
    resolve(__dirname, '../../scripts/reconcileAiUsage.js'),
    resolve(__dirname, '../fixtures/p18h1Reconciliation.json')
  ];
  const run = () => execFileSync(process.execPath, args, { encoding: 'utf8' });
  const output = run();
  assert.equal(output, run());
  const report = JSON.parse(output);
  assert.equal(report.status, 'comparison_requires_review');
  const [observed, invoiceOnly] = report.groups;
  assert.equal(observed.confirmedAttempts, 2);
  assert.equal(observed.unknownCost, 1);
  assert.equal(observed.ambiguous, 1);
  assert.deepEqual(observed.billedMinusKnown, {
    inputTokens: '15',
    outputTokens: '4',
    costUsdNanos: '400'
  });
  assert.equal(invoiceOnly.unmatchedBilling, true);
  assert.equal(invoiceOnly.model, 'gpt-fixture-2026-10-02');
  assert.deepEqual(
    reconcileUsage({
      ...fixture,
      attempts: [...fixture.attempts].reverse(),
      billingEvidence: {
        ...fixture.billingEvidence,
        rows: [...fixture.billingEvidence.rows].reverse()
      }
    }),
    report
  );
});

test('rejects billing window mismatches and duplicates outside a selected model', () => {
  const [included, excluded] = fixture.billingEvidence.rows;
  assert.throws(
    () =>
      reconcileUsage({
        ...fixture,
        billingEvidence: { ...fixture.billingEvidence, to: '2026-10-31T00:00:00Z' }
      }),
    /matching window/
  );
  assert.throws(
    () =>
      reconcileUsage({
        ...fixture,
        model: included.model,
        billingEvidence: { ...fixture.billingEvidence, rows: [included, excluded, excluded] }
      }),
    /unique by provider and exact model/
  );
});

test('seeds failure counters and exposes one sanitized exhaustion event per replay', async (t) => {
  const State = require('../../modules/interview-prep/models/interviewCoordination');
  const { registry } = require('../../core/observability/metricsService');
  const { reconcileOutcomeEvidence } = require('../../core/ai/aiUsageLedger');
  const counter = registry.getSingleMetric('dpa_ai_usage_write_failures_total');
  const values = async () =>
    Object.fromEntries(
      (await counter.get()).values.map(({ labels, value }) => [labels.phase, value])
    );
  assert.deepEqual(await values(), { intent: 0, outcome: 0, recovery: 0 });
  const writes = t.mock.method(State, 'updateOne', async () => {
    throw Error('synthetic-provider-private-error');
  });
  const log = t.mock.method(console, 'error', () => {});
  // Keep the isolated unit process running while the bounded, unref'ed retry timers fire.
  const active = setInterval(() => {}, 1000);
  try {
    assert.equal(
      await reconcileOutcomeEvidence({
        event: 'ai_usage_write_failed',
        phase: 'outcome',
        attemptId: 'ai-usage:v1:' + Date.now() + ':' + randomUUID() + ':1',
        provider: 'openai',
        relation: 'initial',
        outcome: 'failed',
        scope: { tenant: 'synthetic-private-tenant' },
        providerError: 'synthetic-provider-private-error'
      }),
      false
    );
    assert.equal(writes.mock.callCount(), 3);
    assert.equal(log.mock.callCount(), 1);
    const line = log.mock.calls[0].arguments[0];
    assert.equal(JSON.parse(line).phase, 'recovery');
    assert.doesNotMatch(
      line,
      /synthetic-private-tenant|synthetic-provider-private-error|providerError|scope/
    );
    assert.deepEqual(await values(), { intent: 0, outcome: 0, recovery: 1 });
  } finally {
    clearInterval(active);
  }
});
