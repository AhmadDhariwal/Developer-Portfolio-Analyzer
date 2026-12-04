const { setTimeout: delay } = require('node:timers/promises');
const { Counter } = require('prom-client');
const State = require('../../modules/interview-prep/models/interviewCoordination');
const { registry } = require('../observability/metricsService');
const { modelLabel, normalizeUsage, estimateCost } = require('./aiUsagePricing');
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
const enabled = () => process.env.AI_USAGE_ACCOUNTING_ENABLED !== 'false';
const timestampKey = (date) => prefix + String(+date).padStart(13, '0') + ':';

function reportWriteFailure(phase, id, record) {
  writeFailures.inc({ phase });
  const { scope, ...safeEvidence } = record;
  console.error(
    JSON.stringify({ event: 'ai_usage_write_failed', phase, attemptId: id, ...safeEvidence })
  );
}

async function persistOutcome(id, expiresAt, record) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // The first terminal observation wins even if a retry, a late intent,
      // or a write with unknown acknowledgement is applied more than once.
      await State.updateOne(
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
        { ...writeOptions, upsert: true, updatePipeline: true }
      );
      return true;
    } catch {
      if (attempt < 2) await delay(50 * (attempt + 1), undefined, { ref: false });
    }
  }
  reportWriteFailure('outcome', id, record);
  return false;
}

// Internal reconciliation of records from the trusted application log sink.
// No caller can use a log record to specify an actor or tenant.
async function reconcileOutcomeEvidence(event) {
  const id = typeof event?.attemptId === 'string' ? event.attemptId : '';
  const parts = /^ai-usage:v1:(\d{13}):([\da-f-]{36}):([1-5])$/.exec(id);
  if (
    event?.event !== 'ai_usage_write_failed' ||
    event.phase !== 'outcome' ||
    !parts ||
    !Object.hasOwn(PROVIDERS, event.provider) ||
    !['succeeded', 'failed', 'ambiguous', 'not_dispatched'].includes(event.outcome) ||
    !['initial', 'retry', 'fallback'].includes(event.relation)
  )
    return false;
  const time = Number(parts[1]);
  if (time + retentionMs <= Date.now() || time > Date.now()) return false;
  const knownInt = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
  const priceVersion = modelLabel(event.priceVersion);
  return persistOutcome(id, new Date(time + retentionMs), {
    execution: parts[2],
    ordinal: Number(parts[3]),
    startedAt: new Date(time),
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
    costUsdNanos: priceVersion ? knownInt(event.costUsdNanos) : null,
    priceVersion
  });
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
    observe(rawUsage, rawModel) {
      responseObserved = true;
      observedModel = modelLabel(rawModel);
      usage = normalizeUsage(provider, rawUsage);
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
        ...estimateCost(provider, observedModel, usage, startedAt)
      });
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
      pending: totals.pending || 0,
      unresolved: totals.unresolved || 0,
      attemptsWithUsage: totals.measured || 0,
      tenantAttributedAttempts: totals.attributed || 0,
      pricedAttempts: totals.priced || 0,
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
