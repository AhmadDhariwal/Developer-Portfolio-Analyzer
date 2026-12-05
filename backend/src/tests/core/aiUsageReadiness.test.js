const assert = require('node:assert/strict');
const test = require('node:test');
const {
  estimateCost,
  normalizeUsage,
  validatePricingEvidence
} = require('../../core/ai/aiUsagePricing');
const { reconcileUsage } = require('../../core/ai/aiUsageReconciliation');

const date = '2025-02-01T00:00:00Z';
const from = '2025-01-01T00:00:00Z';
const to = '2025-03-01T00:00:00Z';
const fixtureRate = (provider, model, options = {}) => ({
  provider,
  model,
  version: 'fixture-only',
  effectiveAt: from,
  inputUsdMicrosPerMillion: 1000000,
  outputUsdMicrosPerMillion: 2000000,
  ...options
});

function setRates(t, rows) {
  const previous = process.env.AI_USAGE_PRICING_JSON;
  process.env.AI_USAGE_PRICING_JSON = JSON.stringify(rows);
  t.after(() => {
    if (previous === undefined) delete process.env.AI_USAGE_PRICING_JSON;
    else process.env.AI_USAGE_PRICING_JSON = previous;
  });
}

test('prices cache and reasoning from exact model, provider and effective fixture rates', (t) => {
  const historical = fixtureRate('gemini', 'gemini-fixture-v1', {
    cachedInputUsdMicrosPerMillion: 100000,
    reasoningUsdMicrosPerMillion: 4000000
  });
  setRates(t, [historical, { ...historical, version: 'later', effectiveAt: to }]);
  const usage = normalizeUsage('gemini', {
    promptTokenCount: 20,
    cachedContentTokenCount: 5,
    candidatesTokenCount: 10,
    thoughtsTokenCount: 8
  });
  const estimate = estimateCost('gemini', historical.model, usage, Date.parse(date));
  assert.equal(estimate.priceVersion, 'fixture-only');
  assert.equal(estimate.costUsdNanos, 67500);
  assert.equal(usage.output, 18);
  assert.deepEqual(
    validatePricingEvidence(estimate.pricing, Date.parse(date), 67500),
    estimate.pricing
  );
  assert.equal(validatePricingEvidence(estimate.pricing, Date.parse(date), 67501), null);
  const invalidUsage = normalizeUsage('gemini', {
    promptTokenCount: 20,
    candidatesTokenCount: 10,
    promptTokensDetails: { some: true }
  });
  assert.equal(
    estimateCost('gemini', historical.model, invalidUsage, Date.parse(date)).costUsdNanos,
    null
  );
  for (const [provider, model] of [
    ['gemini', 'gemini-fixture-v2'],
    ['groq', historical.model]
  ]) {
    assert.equal(estimateCost(provider, model, usage, Date.parse(date)).costUsdNanos, null);
  }
});

test('prices Anthropic cache lifetimes independently and rejects aggregate-only cache creation', (t) => {
  const provider = 'anthropic';
  const model = 'claude-fixture-v1';
  setRates(t, [
    fixtureRate(provider, model, {
      cachedInputUsdMicrosPerMillion: 100000,
      cacheCreation5mUsdMicrosPerMillion: 1200000,
      cacheCreation1hUsdMicrosPerMillion: 2000000
    })
  ]);
  const data = {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 4,
    cache_creation_input_tokens: 5
  };
  const detailed = normalizeUsage(provider, {
    ...data,
    cache_creation: { ephemeral_5m_input_tokens: 2, ephemeral_1h_input_tokens: 3 }
  });
  assert.equal(detailed.input, 19);
  assert.equal(estimateCost(provider, model, detailed, Date.parse(date)).costUsdNanos, 28800);
  assert.equal(
    estimateCost(provider, model, normalizeUsage(provider, data), Date.parse(date)).costUsdNanos,
    null
  );
});

test('keeps malformed, unconfigured and separately billed unsupported dimensions unknown', (t) => {
  const providers = ['openai', 'groq', 'xai'];
  setRates(
    t,
    providers.map((provider) =>
      fixtureRate(provider, 'fixture-model', {
        ...(provider !== 'openai' && { reasoningUsdMicrosPerMillion: 2000000 })
      })
    )
  );
  for (const provider of providers) {
    const estimate = (data) =>
      estimateCost(provider, 'fixture-model', normalizeUsage(provider, data), Date.parse(date));
    const ordinary = {
      prompt_tokens: 10,
      completion_tokens: 10,
      total_tokens: 20,
      completion_tokens_details: { reasoning_tokens: 5 }
    };
    assert.equal(estimate(ordinary).costUsdNanos, 30000);
    assert.equal(estimate(undefined).costUsdNanos, null);
    assert.equal(
      estimate({ ...ordinary, prompt_tokens_details: { cached_tokens: 2 } }).costUsdNanos,
      null
    );
    assert.equal(
      estimate({ ...ordinary, prompt_tokens_details: { cached_tokens: -1 } }).costUsdNanos,
      null
    );
    assert.equal(estimate({ ...ordinary, num_sources_used: 1 }).costUsdNanos, null);
    if (provider === 'xai') {
      assert.equal(estimate({ ...ordinary, total_tokens: 25 }).costUsdNanos, 40000);
      assert.equal(estimate({ ...ordinary, total_tokens: undefined }).costUsdNanos, null);
    }
  }
});

test('invalid newer config and ambiguous effective rows never fall back to an older rate', (t) => {
  const rate = fixtureRate('openai', 'fixture-model');
  const usage = normalizeUsage('openai', { prompt_tokens: 1, completion_tokens: 1 });
  setRates(t, [rate, { ...rate, version: 'new', effectiveAt: '2025-02-30T00:00:00Z' }]);
  assert.equal(estimateCost('openai', 'fixture-model', usage, Date.parse(date)).costUsdNanos, null);
  process.env.AI_USAGE_PRICING_JSON = JSON.stringify([rate, { ...rate, version: 'conflicting' }]);
  assert.equal(estimateCost('openai', 'fixture-model', usage, Date.parse(date)).costUsdNanos, null);
});

test('reconciliation separates unknown attempts and exact-model invoice differences', () => {
  const known = {
    id: 'a',
    provider: 'openai',
    observedModel: 'fixture-model',
    startedAt: date,
    outcome: 'succeeded',
    inputTokens: 4,
    outputTokens: 1,
    costUsdNanos: 12
  };
  const attempts = [
    known,
    {
      ...known,
      id: 'b',
      outcome: 'ambiguous',
      observedModel: null,
      inputTokens: null,
      outputTokens: null,
      costUsdNanos: null
    }
  ];
  const report = reconcileUsage({ from, to, attempts });
  assert.equal(report.status, 'billing_evidence_missing');
  assert.equal(report.groups[1].unknownCost, 1);
  assert.equal(report.groups[1].ambiguous, 1);
  const invoice = {
    provider: 'openai',
    model: 'fixture-model',
    inputTokens: '5',
    outputTokens: '2',
    costUsdNanos: '25'
  };
  const billingEvidence = {
    from,
    to,
    currency: 'USD',
    sha256: 'a'.repeat(64),
    rows: [invoice, { ...invoice, model: 'other-fixture' }]
  };
  const compared = reconcileUsage({ from, to, attempts, billingEvidence });
  assert.equal(compared.status, 'comparison_requires_review');
  assert.equal(compared.groups[0].billedMinusKnown.costUsdNanos, '13');
  assert.equal(compared.groups[2].unmatchedBilling, true);
  assert.throws(() => reconcileUsage({ from, to, attempts: [known, known] }), /duplicate attempt/);
  assert.throws(
    () =>
      reconcileUsage({
        from,
        to,
        attempts,
        billingEvidence: { ...billingEvidence, currency: 'EUR' }
      }),
    /Billing evidence/
  );
});
