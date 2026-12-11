const { setTimeout: delay } = require('node:timers/promises');
const { Counter } = require('prom-client');
const State = require('../../modules/interview-prep/models/interviewCoordination');
const { registry } = require('../observability/metricsService');
const {
  modelLabel,
  normalizeUsage,
  estimateCost,
  validatePricingEvidence,
  sanitizeUsageDimensions
} = require('./aiUsagePricing');
const { authorizedAiScope, featureLabel, scopeLabel } = require('./aiUsageScope');
const { PROVIDERS } = require('../config/aiProviders');

const prefix = 'ai-usage:v1:';
const retentionMs = 30 * 86400000;
const writeOptions = { timeoutMS: 80, maxTimeMS: 80, writeConcern: { w: 'majority' } };
const writeFailures = new Counter({
  name: 'dpa_ai_usage_write_failures_total',
  help: 'AI usage evidence writes that failed after their bounded write budget',
  labelNames: ['phase'],
  registers: [registry]
});
// Expose a zero sample before the first failure so a later scrape can see the increase.
for (const phase of ['intent', 'outcome', 'recovery']) writeFailures.inc({ phase }, 0);
const enabled = () => process.env.AI_USAGE_ACCOUNTING_ENABLED !== 'false';
const timestampKey = (date) => prefix + String(+date).padStart(13, '0') + ':';

function reportWriteFailure(phase, id, record) {
  writeFailures.inc({ phase });
  const { scope, ...safeEvidence } = record;
  console.error(
    JSON.stringify({ event: 'ai_usage_write_failed', phase, attemptId: id, ...safeEvidence })
  );
}

async function persistOutcome(id, expiresAt, record, phase = 'outcome', options = writeOptions) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // The first terminal observation wins even if a retry, a late intent,
      // or a write with unknown acknowledgement is applied more than once.
      const updateResult = await State.updateOne(
        { _id: id },
        [
          {
            $set: {
              expiresAt: { $ifNull: ['$expiresAt', expiresAt] },
              value: {
                $cond: [
                  { $eq: [{ $ifNull: ['$value.outcome', 'pending'] }, 'pending'] },
                  {
                    $mergeObjects: [
                      { $literal: record },
                      { scope: { $ifNull: ['$value.scope', { $literal: record.scope }] } }
                    ]
                  },
                  '$value'
                ]
              }
            }
          }
        ],
        { ...options, upsert: true, updatePipeline: true }
      );
      const wrote = Boolean(updateResult?.upsertedCount || updateResult?.modifiedCount);
      return { ok: true, status: wrote ? 'recovered' : 'duplicate' };
    } catch {
      if (attempt < 2) await delay(50 * (attempt + 1), undefined, { ref: false });
    }
  }
  reportWriteFailure(phase, id, record);
  return { ok: false, status: 'write_failed' };
}

// Internal reconciliation of records from the trusted application log sink.
// No caller can use a log record to specify an actor or tenant.
async function reconcileOutcomeEvidence(event, { detailed = false, writeTimeoutMs } = {}) {
  const id = typeof event?.attemptId === 'string' ? event.attemptId : '';
  const parts = /^ai-usage:v1:(\d{13}):([\da-f-]{36}):([1-5])$/.exec(id);
  if (
    event?.event !== 'ai_usage_write_failed' ||
    !['outcome', 'recovery'].includes(event.phase) ||
    !parts ||
    !Object.hasOwn(PROVIDERS, event.provider) ||
    !['succeeded', 'failed', 'ambiguous', 'not_dispatched'].includes(event.outcome) ||
    !['initial', 'retry', 'fallback'].includes(event.relation)
  ) {
    return detailed ? { ok: false, status: 'rejected' } : false;
  }
  const time = Number(parts[1]);
  const now = Date.now();
  if (time + retentionMs <= now || time > now) {
    return detailed ? { ok: false, status: 'rejected' } : false;
  }
  const observedStart = Date.parse(event.startedAt);
  const startedAt = observedStart >= time && observedStart <= now ? observedStart : time;
  const knownInt = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
  const claimedCost = knownInt(event.costUsdNanos);
  const pricing = validatePricingEvidence(event.pricing, startedAt, claimedCost);
  const priceVersion = event.pricing && !pricing ? null : modelLabel(event.priceVersion);
  const boundedTimeout =
    Number.isInteger(writeTimeoutMs) && writeTimeoutMs >= 80
      ? Math.min(5000, writeTimeoutMs)
      : writeOptions.timeoutMS;
  const replayWriteOptions =
    boundedTimeout === writeOptions.timeoutMS
      ? writeOptions
      : { timeoutMS: boundedTimeout, maxTimeMS: boundedTimeout, writeConcern: { w: 'majority' } };
  const result = await persistOutcome(
    id,
    new Date(time + retentionMs),
    {
      execution: parts[2],
      ordinal: Number(parts[3]),
      startedAt: new Date(startedAt),
      feature: featureLabel(event.feature),
      scope: scopeLabel(),
      provider: event.provider,
      model: modelLabel(event.model),
      observedModel: modelLabel(event.observedModel),
      relation: event.relation,
      outcome: event.outcome,
      durationMs: knownInt(event.durationMs),
      inputTokens: knownInt(event.inputTokens),
      outputTokens: knownInt(event.outputTokens),
      usageDimensions: sanitizeUsageDimensions(event.usageDimensions),
      costUsdNanos: priceVersion ? claimedCost : null,
      priceVersion,
      ...(priceVersion && pricing && { pricing }),
      recoveredAt: new Date()
    },
    'recovery',
    replayWriteOptions
  );
  return detailed ? result : Boolean(result?.ok);
}

function startAttempt(execution, provider, model, ordinal, attemptTimeoutMs) {
  if (!enabled()) return null;
  const startedAt = Date.now();
  const expiresAt = new Date(startedAt + retentionMs);
  const id = timestampKey(execution.startedAt) + execution.id + ':' + ordinal;
  const attempt = {
    execution: execution.id,
    feature: execution.feature,
    scope: scopeLabel(execution.scope),
    provider,
    model: modelLabel(model),
    ordinal,
    startedAt: new Date(startedAt),
    relation:
      ordinal === 1 ? 'initial' : execution.previousProvider === provider ? 'retry' : 'fallback',
    unresolvedAfter: new Date(startedAt + attemptTimeoutMs + 5000),
    outcome: 'pending'
  };
  execution.previousProvider = provider;
  let dispatchedAt;
  let responseObserved = false;
  let observedModel = null;
  let usage;
  let completion;
  return {
    async prepare() {
      try {
        await State.updateOne(
          { _id: id },
          { $setOnInsert: { expiresAt, value: attempt } },
          { ...writeOptions, upsert: true }
        );
      } catch {
        reportWriteFailure('intent', id, attempt);
      }
    },
    dispatch() {
      dispatchedAt = performance.now();
    },
    observe(rawUsage, rawModel, serviceTier) {
      responseObserved = true;
      observedModel = modelLabel(rawModel);
      usage = normalizeUsage(provider, rawUsage);
      if (serviceTier && !['default', 'standard'].includes(serviceTier)) usage.adjusted = true;
    },
    finish(success, providerResponse = false) {
      if (completion) return completion;
      const outcome =
        dispatchedAt === undefined
          ? 'not_dispatched'
          : success
            ? 'succeeded'
            : responseObserved || providerResponse
              ? 'failed'
              : 'ambiguous';
      completion = persistOutcome(id, expiresAt, {
        ...attempt,
        outcome,
        observedModel,
        durationMs:
          dispatchedAt === undefined ? null : Math.round(performance.now() - dispatchedAt),
        inputTokens: usage?.input ?? null,
        outputTokens: usage?.output ?? null,
        usageDimensions: usage?.dimensions ?? null,
        ...estimateCost(provider, observedModel, usage, startedAt)
      }).then((result) => Boolean(result?.ok));
      return completion;
    }
  };
}

const count = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
const has = (field) => ({ $ne: [{ $ifNull: [field, null] }, null] });
const outcome = (status) => ({ $eq: ['$value.outcome', status] });
const known = (field) => ({ $sum: { $ifNull: [field, 0] } });
const dispatched = { $in: ['$value.outcome', ['succeeded', 'failed', 'ambiguous']] };

async function summarizeUsage(from, to, { organizationId, hasUnsupportedFilters } = {}) {
  const now = new Date();
  const end = new Date(Math.min(+to, +now + 1));
  const start = new Date(Math.min(+end, Math.max(+from, +now - retentionMs)));
  const window = { from: start.toISOString(), to: end.toISOString(), retentionDays: 30 };
  const scope = organizationId ? 'organization' : 'platform';
  const available = { status: 'available', window, scope };
  if (!enabled()) return { status: 'disabled', window };
  const tenant = organizationId ? authorizedAiScope({ organizationId }).tenant : null;
  if (hasUnsupportedFilters || (organizationId && !tenant))
    return { status: 'unsupported_scope', window, scope };
  try {
    const [data] = await State.aggregate([
      {
        $match: {
          _id: { $gte: timestampKey(start), $lt: timestampKey(end) },
          ...(tenant && { 'value.scope.tenant': tenant })
        }
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                attempts: count(dispatched),
                succeeded: count(outcome('succeeded')),
                failed: count(outcome('failed')),
                ambiguous: count(outcome('ambiguous')),
                retries: count({ $and: [dispatched, { $eq: ['$value.relation', 'retry'] }] }),
                fallbacks: count({ $and: [dispatched, { $eq: ['$value.relation', 'fallback'] }] }),
                recovered: count({ $and: [dispatched, has('$value.recoveredAt')] }),
                pending: count({
                  $and: [outcome('pending'), { $gt: ['$value.unresolvedAfter', now] }]
                }),
                unresolved: count({
                  $and: [outcome('pending'), { $lte: ['$value.unresolvedAfter', now] }]
                }),
                measured: count({ $and: [has('$value.inputTokens'), has('$value.outputTokens')] }),
                attributed: count({ $and: [dispatched, has('$value.scope.tenant')] }),
                priced: count(has('$value.costUsdNanos')),
                inputsObserved: count(has('$value.inputTokens')),
                outputsObserved: count(has('$value.outputTokens')),
                inputTokens: known('$value.inputTokens'),
                outputTokens: known('$value.outputTokens'),
                costUsdNanos: known('$value.costUsdNanos')
              }
            }
          ],
          executions: [
            { $match: { $expr: dispatched } },
            { $group: { _id: '$value.execution' } },
            { $count: 'total' }
          ],
          providers: [
            { $match: { $expr: dispatched } },
            { $group: { _id: '$value.provider', attempts: { $sum: 1 } } },
            { $project: { _id: 0, provider: '$_id', attempts: 1 } },
            { $sort: { provider: 1 } }
          ]
        }
      }
    ]).option({ maxTimeMS: 1000, timeoutMS: 1000 });
    const totals = data?.totals?.[0] || {};
    return {
      ...available,
      executions: data?.executions?.[0]?.total || 0,
      attempts: totals.attempts || 0,
      succeeded: totals.succeeded || 0,
      failed: totals.failed || 0,
      ambiguous: totals.ambiguous || 0,
      retries: totals.retries || 0,
      fallbacks: totals.fallbacks || 0,
      recovered: totals.recovered || 0,
      pending: totals.pending || 0,
      unresolved: totals.unresolved || 0,
      attemptsWithUsage: totals.measured || 0,
      tenantAttributedAttempts: totals.attributed || 0,
      pricedAttempts: totals.priced || 0,
      unknownCostAttempts: (totals.attempts || 0) - (totals.priced || 0),
      inputTokens: totals.inputsObserved ? totals.inputTokens : null,
      outputTokens: totals.outputsObserved ? totals.outputTokens : null,
      costUsdNanos: totals.priced ? totals.costUsdNanos : null,
      providers: data?.providers || []
    };
  } catch {
    return { status: 'unavailable', window };
  }
}

module.exports = { startAttempt, summarizeUsage, reconcileOutcomeEvidence };
