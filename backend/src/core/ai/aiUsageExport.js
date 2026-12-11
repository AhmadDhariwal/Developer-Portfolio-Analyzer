const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const State = require('../../modules/interview-prep/models/interviewCoordination');
const { PROVIDERS } = require('../config/aiProviders');
const {
  modelLabel,
  sanitizeUsageDimensions,
  validatePricingEvidence
} = require('./aiUsagePricing');
const { reconcileUsage } = require('./aiUsageReconciliation');
const { featureLabel } = require('./aiUsageScope');

const EXPORT_VERSION = 'ai-usage-export:v1';
const PREFIX = 'ai-usage:v1:';
const EXECUTION_LOOKBACK_MS = 3600000;
const DEFAULT_MAX_RECORDS = 25000;
const MAX_ALLOWED_RECORDS = 50000;
const DEFAULT_MAX_BYTES = 30 * 1024 * 1024;
const MAX_ALLOWED_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_WINDOW_DAYS = 93;

const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const OUTCOMES = new Set(['succeeded', 'failed', 'ambiguous', 'pending', 'not_dispatched']);
const RELATIONS = new Set(['initial', 'retry', 'fallback']);

const timestampKey = (ms) => PREFIX + String(ms).padStart(13, '0') + ':';

function parseUtcTimestamp(raw, label) {
  if (typeof raw !== 'string' || !UTC_ISO_PATTERN.test(raw)) {
    throw Object.assign(
      new Error(`${label} must be a canonical UTC ISO-8601 timestamp ending in Z.`),
      { code: 'EXPORT_INVALID_WINDOW' }
    );
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw Object.assign(new Error(`${label} is not a valid UTC timestamp.`), {
      code: 'EXPORT_INVALID_WINDOW'
    });
  }
  const normalized = new Date(ms).toISOString();
  const expected = raw.includes('.') ? normalized : normalized.replace('.000Z', 'Z');
  if (expected !== raw) {
    throw Object.assign(new Error(`${label} must be a valid calendar UTC timestamp.`), {
      code: 'EXPORT_INVALID_WINDOW'
    });
  }
  return { ms, iso: normalized };
}

function parseUtcWindow(from, to, maxWindowDays = DEFAULT_MAX_WINDOW_DAYS) {
  const start = parseUtcTimestamp(from, 'from');
  const end = parseUtcTimestamp(to, 'to');
  if (end.ms <= start.ms) {
    throw Object.assign(
      new Error('Reporting window end (to) must be strictly after start (from).'),
      {
        code: 'EXPORT_INVALID_WINDOW'
      }
    );
  }
  if (end.ms - start.ms > maxWindowDays * 86400000) {
    throw Object.assign(new Error(`Reporting window exceeds maximum ${maxWindowDays} UTC days.`), {
      code: 'EXPORT_WINDOW_TOO_LARGE'
    });
  }
  return { startMs: start.ms, endMs: end.ms, fromIso: start.iso, toIso: end.iso };
}

function optionalNonNegInt(value, fieldName) {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw Object.assign(new Error(`Corrupted accounting record field: ${fieldName}`), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }
  return value;
}

function optionalIsoDate(value, fieldName) {
  if (value === undefined || value === null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw Object.assign(new Error(`Corrupted accounting timestamp field: ${fieldName}`), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }
  return { ms, iso: new Date(ms).toISOString() };
}

function normalizeStoredAttempt(doc, endMs) {
  const id = typeof doc?._id === 'string' ? doc._id : '';
  const value = doc?.value;
  if (!id.startsWith(PREFIX) || !value || typeof value !== 'object') {
    throw Object.assign(new Error('Corrupted accounting document structure.'), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }

  const started = optionalIsoDate(value.startedAt, 'startedAt');
  if (!started) {
    throw Object.assign(new Error('Accounting record missing startedAt.'), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }

  if (!Object.hasOwn(PROVIDERS, value.provider)) {
    throw Object.assign(new Error('Accounting record has unsupported provider.'), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }
  if (!OUTCOMES.has(value.outcome)) {
    throw Object.assign(new Error('Accounting record has unsupported outcome.'), {
      code: 'EXPORT_CORRUPTED_RECORD'
    });
  }

  let model = null;
  if (value.model !== undefined && value.model !== null) {
    model = modelLabel(value.model);
    if (!model) {
      throw Object.assign(new Error('Accounting record has invalid model identifier.'), {
        code: 'EXPORT_CORRUPTED_RECORD'
      });
    }
  }

  let observedModel = null;
  if (value.observedModel !== undefined && value.observedModel !== null) {
    observedModel = modelLabel(value.observedModel);
    if (!observedModel) {
      throw Object.assign(new Error('Accounting record has invalid observedModel identifier.'), {
        code: 'EXPORT_CORRUPTED_RECORD'
      });
    }
  }

  let priceVersion = null;
  if (value.priceVersion !== undefined && value.priceVersion !== null) {
    priceVersion = modelLabel(value.priceVersion);
    if (!priceVersion) {
      throw Object.assign(new Error('Accounting record has invalid priceVersion identifier.'), {
        code: 'EXPORT_CORRUPTED_RECORD'
      });
    }
  }

  const recovered = optionalIsoDate(value.recoveredAt, 'recoveredAt');
  const unresolvedAfter = optionalIsoDate(value.unresolvedAfter, 'unresolvedAfter');
  const costUsdNanos = optionalNonNegInt(value.costUsdNanos, 'costUsdNanos');
  const pricing =
    value.pricing != null ? validatePricingEvidence(value.pricing, started.ms, costUsdNanos) : null;

  const recoveryStatus = recovered
    ? 'recovered'
    : value.outcome === 'pending'
      ? unresolvedAfter && unresolvedAfter.ms < endMs
        ? 'unresolved'
        : 'pending'
      : 'direct';

  const ordinal =
    Number.isInteger(value.ordinal) && value.ordinal >= 1 && value.ordinal <= 5
      ? value.ordinal
      : null;

  return {
    id,
    execution: typeof value.execution === 'string' && value.execution ? value.execution : null,
    ordinal,
    startedAt: started.iso,
    provider: value.provider,
    model,
    observedModel,
    outcome: value.outcome,
    relation: RELATIONS.has(value.relation) ? value.relation : null,
    recoveryStatus,
    recoveredAt: recovered ? recovered.iso : null,
    unresolvedAfter: unresolvedAfter ? unresolvedAfter.iso : null,
    durationMs: optionalNonNegInt(value.durationMs, 'durationMs'),
    inputTokens: optionalNonNegInt(value.inputTokens, 'inputTokens'),
    outputTokens: optionalNonNegInt(value.outputTokens, 'outputTokens'),
    usageDimensions: sanitizeUsageDimensions(value.usageDimensions),
    costUsdNanos,
    priceVersion,
    pricing,
    feature: featureLabel(value.feature)
  };
}

async function exportAiUsageAccounting({
  from,
  to,
  maxRecords = DEFAULT_MAX_RECORDS,
  maxBytes = DEFAULT_MAX_BYTES,
  maxWindowDays = DEFAULT_MAX_WINDOW_DAYS,
  exportedAt = new Date().toISOString()
}) {
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_ALLOWED_RECORDS) {
    throw Object.assign(
      new Error(`maxRecords must be an integer between 1 and ${MAX_ALLOWED_RECORDS}.`),
      { code: 'EXPORT_INVALID_BOUNDS' }
    );
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 512 || maxBytes > MAX_ALLOWED_BYTES) {
    throw Object.assign(
      new Error(`maxBytes must be an integer between 512 and ${MAX_ALLOWED_BYTES}.`),
      { code: 'EXPORT_INVALID_BOUNDS' }
    );
  }

  const { startMs, endMs, fromIso, toIso } = parseUtcWindow(from, to, maxWindowDays);
  const filter = {
    _id: {
      $gte: timestampKey(Math.max(0, startMs - EXECUTION_LOOKBACK_MS)),
      $lt: timestampKey(endMs)
    }
  };
  const projection = {
    _id: 1,
    'value.execution': 1,
    'value.ordinal': 1,
    'value.startedAt': 1,
    'value.provider': 1,
    'value.model': 1,
    'value.observedModel': 1,
    'value.outcome': 1,
    'value.relation': 1,
    'value.unresolvedAfter': 1,
    'value.recoveredAt': 1,
    'value.inputTokens': 1,
    'value.outputTokens': 1,
    'value.usageDimensions': 1,
    'value.costUsdNanos': 1,
    'value.priceVersion': 1,
    'value.pricing': 1,
    'value.durationMs': 1,
    'value.feature': 1
  };

  const cursor = State.collection.find(filter, {
    projection,
    sort: { _id: 1 },
    batchSize: 500,
    maxTimeMS: 10000
  });

  const attempts = [];
  const seenIds = new Set();
  const seenExecutionOrdinals = new Set();

  try {
    for await (const doc of cursor) {
      const attempt = normalizeStoredAttempt(doc, endMs);
      const startedMs = Date.parse(attempt.startedAt);
      if (startedMs < startMs || startedMs >= endMs) continue;

      if (seenIds.has(attempt.id)) {
        throw Object.assign(new Error('Duplicate attempt identifier detected during export.'), {
          code: 'EXPORT_DUPLICATE_ATTEMPT'
        });
      }
      seenIds.add(attempt.id);

      if (attempt.execution && attempt.ordinal !== null) {
        const execKey = `${attempt.execution}:${attempt.ordinal}`;
        if (seenExecutionOrdinals.has(execKey)) {
          throw Object.assign(
            new Error('Duplicate execution/ordinal accounting record detected during export.'),
            { code: 'EXPORT_DUPLICATE_ATTEMPT' }
          );
        }
        seenExecutionOrdinals.add(execKey);
      }

      if (attempts.length >= maxRecords) {
        throw Object.assign(
          new Error(`Export exceeded maximum record limit (${maxRecords}). Narrow the UTC window.`),
          { code: 'EXPORT_RECORD_LIMIT_EXCEEDED' }
        );
      }
      attempts.push(attempt);
    }
  } finally {
    await cursor.close().catch(() => {});
  }

  attempts.sort(
    (left, right) =>
      Date.parse(left.startedAt) - Date.parse(right.startedAt) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );

  const counts = {
    total: attempts.length,
    confirmedDispatched: 0,
    succeeded: 0,
    failed: 0,
    ambiguous: 0,
    pending: 0,
    unresolved: 0,
    notDispatched: 0,
    recovered: 0,
    knownCost: 0,
    unknownCost: 0
  };

  for (const row of attempts) {
    if (row.outcome === 'succeeded') counts.succeeded++;
    else if (row.outcome === 'failed') counts.failed++;
    else if (row.outcome === 'ambiguous') counts.ambiguous++;
    else if (row.outcome === 'pending') {
      counts.pending++;
      if (row.recoveryStatus === 'unresolved') counts.unresolved++;
    } else if (row.outcome === 'not_dispatched') counts.notDispatched++;

    if (['succeeded', 'failed', 'ambiguous'].includes(row.outcome)) {
      counts.confirmedDispatched++;
      if (row.recoveryStatus === 'recovered') counts.recovered++;
      if (row.costUsdNanos !== null) counts.knownCost++;
      else counts.unknownCost++;
    }
  }

  const evidenceSha256 = createHash('sha256')
    .update(JSON.stringify({ from: fromIso, to: toIso, attempts }))
    .digest('hex');

  const payload = {
    from: fromIso,
    to: toIso,
    exportMetadata: {
      version: EXPORT_VERSION,
      readOnly: true,
      exportedAt,
      maxRecords,
      maxBytes,
      evidenceSha256,
      counts
    },
    attempts
  };

  // Self-verify compatibility with reconcileUsage before emitting output.
  reconcileUsage({ from: payload.from, to: payload.to, attempts: payload.attempts });

  const serialized = JSON.stringify(payload, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw Object.assign(
      new Error(
        `Serialized export exceeds maximum byte limit (${maxBytes}). Narrow the UTC window.`
      ),
      { code: 'EXPORT_BYTE_LIMIT_EXCEEDED' }
    );
  }

  return { payload, serialized };
}

function writeExportFile(outputPath, serialized, { overwrite = false } = {}) {
  const resolved = path.resolve(outputPath);
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) {
    throw new Error('Export output directory does not exist.');
  }
  fs.writeFileSync(resolved, serialized, {
    encoding: 'utf8',
    flag: overwrite ? 'w' : 'wx'
  });
  return resolved;
}

module.exports = {
  EXPORT_VERSION,
  DEFAULT_MAX_RECORDS,
  MAX_ALLOWED_RECORDS,
  DEFAULT_MAX_BYTES,
  MAX_ALLOWED_BYTES,
  parseUtcWindow,
  exportAiUsageAccounting,
  writeExportFile
};
