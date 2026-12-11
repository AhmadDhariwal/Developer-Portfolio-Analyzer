const fs = require('node:fs');
const path = require('node:path');
const State = require('../../modules/interview-prep/models/interviewCoordination');
const { PROVIDERS } = require('../config/aiProviders');
const { reconcileOutcomeEvidence } = require('./aiUsageLedger');
const { modelLabel, validatePricingEvidence } = require('./aiUsagePricing');

const ENVELOPE_VERSION = 'ai-usage-recovery:v1';
const EVENT_VERSION = 'ai-usage:v1';
const RECOVERY_ACK = 'authorized-ai-recovery-replay';
const RETENTION_MS = 30 * 86400000;
const MAX_FILES = 16;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_RECORDS = 10000;
const DB_LOOKUP_CHUNK = 500;

const ATTEMPT_ID_PATTERN =
  /^ai-usage:v1:(\d{13}):([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}):([1-5])$/i;
const TERMINAL_OUTCOMES = new Set(['succeeded', 'failed', 'ambiguous', 'not_dispatched']);
const RELATIONS = new Set(['initial', 'retry', 'fallback']);
const DIMENSION_KEYS = new Set([
  'input',
  'output',
  'cachedInput',
  'cacheCreation5m',
  'cacheCreation1h',
  'reasoning'
]);
const ALLOWED_EVENT_KEYS = new Set([
  'event',
  'version',
  'phase',
  'attemptId',
  'execution',
  'feature',
  'provider',
  'model',
  'observedModel',
  'ordinal',
  'startedAt',
  'relation',
  'unresolvedAfter',
  'outcome',
  'durationMs',
  'inputTokens',
  'outputTokens',
  'usageDimensions',
  'costUsdNanos',
  'priceVersion',
  'pricing',
  'recoveredAt'
]);

const isPlainObject = (value) =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

const isNonNegativeSafeInt = (value) => Number.isSafeInteger(value) && value >= 0;

function parseRecoveryContent(rawText, filePath) {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const ext = path.extname(filePath).toLowerCase();
  const tryWholeJson = ext !== '.ndjson' && ext !== '.jsonl';

  if (tryWholeJson) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.map((record) => ({ ok: true, record }));
      }
      if (isPlainObject(parsed)) {
        if ('events' in parsed || 'version' in parsed) {
          if (parsed.version !== ENVELOPE_VERSION || !Array.isArray(parsed.events)) {
            throw Object.assign(new Error('Unsupported recovery envelope schema or version.'), {
              code: 'RECOVERY_UNSUPPORTED_ENVELOPE'
            });
          }
          return parsed.events.map((record) => ({ ok: true, record }));
        }
        return [{ ok: true, record: parsed }];
      }
      return [{ ok: false, reason: 'invalid_structure' }];
    } catch (error) {
      if (error?.code === 'RECOVERY_UNSUPPORTED_ENVELOPE') throw error;
      if (!text.includes('\n')) {
        return [{ ok: false, reason: 'malformed_json' }];
      }
    }
  }

  const lines = text.split(/\r?\n/);
  const entries = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push({ ok: true, record: JSON.parse(trimmed) });
    } catch {
      entries.push({ ok: false, reason: 'malformed_json' });
    }
  }
  return entries;
}

function loadRecoveryInputs(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw Object.assign(new Error('At least one recovery input file is required.'), {
      code: 'RECOVERY_INPUT_REQUIRED'
    });
  }
  if (files.length > MAX_FILES) {
    throw Object.assign(new Error(`Too many input files (max ${MAX_FILES}).`), {
      code: 'RECOVERY_INPUT_LIMIT'
    });
  }

  let totalBytes = 0;
  const entries = [];
  const seenFiles = new Set();

  for (const filePath of files) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw Object.assign(new Error('Invalid recovery file path.'), {
        code: 'RECOVERY_INPUT_INVALID'
      });
    }
    const resolved = path.resolve(filePath);
    if (seenFiles.has(resolved)) {
      throw Object.assign(new Error('Duplicate recovery input file path supplied.'), {
        code: 'RECOVERY_DUPLICATE_INPUT_FILE'
      });
    }
    seenFiles.add(resolved);

    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw Object.assign(new Error('Recovery input file does not exist or is unreadable.'), {
        code: 'RECOVERY_INPUT_NOT_FOUND'
      });
    }
    if (!stat.isFile()) {
      throw Object.assign(new Error('Recovery input path must be a regular file.'), {
        code: 'RECOVERY_INPUT_INVALID'
      });
    }
    if (stat.size > MAX_FILE_BYTES) {
      throw Object.assign(new Error(`Recovery input file exceeds ${MAX_FILE_BYTES} bytes.`), {
        code: 'RECOVERY_INPUT_LIMIT'
      });
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw Object.assign(
        new Error(`Total recovery input size exceeds ${MAX_TOTAL_BYTES} bytes.`),
        {
          code: 'RECOVERY_INPUT_LIMIT'
        }
      );
    }

    const parsed = parseRecoveryContent(fs.readFileSync(resolved, 'utf8'), resolved);
    for (const item of parsed) {
      entries.push(item);
      if (entries.length > MAX_RECORDS) {
        throw Object.assign(new Error(`Total recovery records exceed ${MAX_RECORDS}.`), {
          code: 'RECOVERY_INPUT_LIMIT'
        });
      }
    }
  }

  return entries;
}

function classifyRecoveryEvent(raw, now = Date.now()) {
  if (!isPlainObject(raw)) {
    return { kind: 'rejected', reason: 'invalid_structure' };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_EVENT_KEYS.has(key)) {
      return { kind: 'rejected', reason: 'untrusted_field' };
    }
  }

  if (raw.version !== undefined && raw.version !== EVENT_VERSION) {
    return { kind: 'rejected', reason: 'unsupported_version' };
  }

  if (raw.event !== 'ai_usage_write_failed') {
    return { kind: 'rejected', reason: 'unsupported_event' };
  }

  const attemptId = typeof raw.attemptId === 'string' ? raw.attemptId : '';
  if (attemptId.startsWith('ai-usage:v') && !attemptId.startsWith('ai-usage:v1:')) {
    return { kind: 'rejected', reason: 'unsupported_version' };
  }
  const parts = ATTEMPT_ID_PATTERN.exec(attemptId);
  if (!parts) {
    return { kind: 'rejected', reason: 'invalid_attempt_id' };
  }

  const time = Number(parts[1]);
  const executionFromId = parts[2].toLowerCase();
  const ordinalFromId = Number(parts[3]);
  if (!Number.isSafeInteger(time) || time + RETENTION_MS <= now || time > now) {
    return { kind: 'rejected', reason: 'outside_retention_window' };
  }

  if (
    raw.execution !== undefined &&
    (typeof raw.execution !== 'string' || raw.execution.toLowerCase() !== executionFromId)
  ) {
    return { kind: 'rejected', reason: 'inconsistent_attempt_identity' };
  }
  if (raw.ordinal !== undefined && raw.ordinal !== ordinalFromId) {
    return { kind: 'rejected', reason: 'inconsistent_attempt_identity' };
  }

  if (!Object.hasOwn(PROVIDERS, raw.provider)) {
    return { kind: 'rejected', reason: 'invalid_provider' };
  }

  if (!RELATIONS.has(raw.relation)) {
    return { kind: 'rejected', reason: 'invalid_relation' };
  }
  if (
    (ordinalFromId === 1 && raw.relation !== 'initial') ||
    (ordinalFromId > 1 && raw.relation === 'initial')
  ) {
    return { kind: 'rejected', reason: 'inconsistent_relation' };
  }

  if (raw.model !== undefined && raw.model !== null && !modelLabel(raw.model)) {
    return { kind: 'rejected', reason: 'invalid_model' };
  }
  if (
    raw.observedModel !== undefined &&
    raw.observedModel !== null &&
    !modelLabel(raw.observedModel)
  ) {
    return { kind: 'rejected', reason: 'invalid_model' };
  }
  if (
    raw.feature !== undefined &&
    raw.feature !== null &&
    (typeof raw.feature !== 'string' ||
      raw.feature.length > 64 ||
      /sk-|AIza|bearer/i.test(raw.feature))
  ) {
    return { kind: 'rejected', reason: 'invalid_feature' };
  }

  let effectiveStartedAt = time;
  if (raw.startedAt !== undefined) {
    const parsedStart = Date.parse(raw.startedAt);
    if (!Number.isFinite(parsedStart) || parsedStart < time || parsedStart > now) {
      return { kind: 'rejected', reason: 'invalid_timestamp' };
    }
    effectiveStartedAt = parsedStart;
  }

  if (raw.phase === 'intent' || raw.outcome === 'pending') {
    if (raw.phase !== 'intent' || raw.outcome !== 'pending') {
      return { kind: 'rejected', reason: 'inconsistent_phase_outcome' };
    }
    return { kind: 'intent_only', attemptId };
  }

  if (!['outcome', 'recovery'].includes(raw.phase) || !TERMINAL_OUTCOMES.has(raw.outcome)) {
    return { kind: 'rejected', reason: 'inconsistent_phase_outcome' };
  }

  for (const field of ['durationMs', 'inputTokens', 'outputTokens', 'costUsdNanos']) {
    const value = raw[field];
    if (value !== undefined && value !== null && !isNonNegativeSafeInt(value)) {
      return { kind: 'rejected', reason: 'invalid_numeric_field' };
    }
  }

  if (raw.outcome === 'not_dispatched') {
    if (
      raw.observedModel != null ||
      (raw.inputTokens != null && raw.inputTokens > 0) ||
      (raw.outputTokens != null && raw.outputTokens > 0) ||
      (raw.costUsdNanos != null && raw.costUsdNanos > 0)
    ) {
      return { kind: 'rejected', reason: 'inconsistent_not_dispatched' };
    }
  }

  if (raw.usageDimensions !== undefined && raw.usageDimensions !== null) {
    if (!isPlainObject(raw.usageDimensions)) {
      return { kind: 'rejected', reason: 'invalid_usage_dimensions' };
    }
    for (const [key, value] of Object.entries(raw.usageDimensions)) {
      if (!DIMENSION_KEYS.has(key)) {
        return { kind: 'rejected', reason: 'invalid_usage_dimensions' };
      }
      if (value !== null && value !== undefined && !isNonNegativeSafeInt(value)) {
        return { kind: 'rejected', reason: 'invalid_usage_dimensions' };
      }
    }
  }

  const hasCost = raw.costUsdNanos !== undefined && raw.costUsdNanos !== null;
  const hasPriceVersion = raw.priceVersion !== undefined && raw.priceVersion !== null;
  const hasPricing = raw.pricing !== undefined && raw.pricing !== null;
  if (hasCost || hasPriceVersion || hasPricing) {
    if (hasPriceVersion && !modelLabel(raw.priceVersion)) {
      return { kind: 'rejected', reason: 'invalid_pricing' };
    }
    if (hasCost && !hasPriceVersion) {
      return { kind: 'rejected', reason: 'invalid_pricing' };
    }
    if (hasPricing) {
      if (
        !hasPriceVersion ||
        !validatePricingEvidence(raw.pricing, effectiveStartedAt, raw.costUsdNanos)
      ) {
        return { kind: 'rejected', reason: 'invalid_pricing' };
      }
    }
  }

  return { kind: 'accepted', attemptId, event: raw };
}

async function fetchTerminalIds(ids) {
  const terminal = new Set();
  for (let offset = 0; offset < ids.length; offset += DB_LOOKUP_CHUNK) {
    const slice = ids.slice(offset, offset + DB_LOOKUP_CHUNK);
    if (!slice.length) continue;
    const rows = await State.find({ _id: { $in: slice } })
      .select({ _id: 1, 'value.outcome': 1 })
      .lean()
      .maxTimeMS(5000);
    for (const row of rows) {
      if (row?.value?.outcome && row.value.outcome !== 'pending') {
        terminal.add(String(row._id));
      }
    }
  }
  return terminal;
}

async function runRecoveryReplay({
  files,
  apply = false,
  authorized = false,
  shouldStop = () => false,
  now = Date.now()
}) {
  if (apply && authorized !== true) {
    throw Object.assign(
      new Error('Explicit operator authorization is required for database-writing replay.'),
      { code: 'RECOVERY_UNAUTHORIZED' }
    );
  }

  const entries = loadRecoveryInputs(files);
  const rejectionReasons = {};
  const addRejection = (reason) => {
    rejectionReasons[reason] = (rejectionReasons[reason] || 0) + 1;
  };

  let accepted = 0;
  let rejected = 0;
  let recovered = 0;
  let duplicate = 0;
  let unresolved = 0;
  let wouldRecover = 0;
  let writeFailures = 0;
  let intentOnly = 0;
  let interrupted = false;
  let unprocessed = 0;

  const acceptedEvents = [];
  const intentOnlyIds = [];
  const seenAcceptedIds = new Set();

  for (const item of entries) {
    if (!item.ok) {
      rejected++;
      addRejection(item.reason);
      continue;
    }
    const classified = classifyRecoveryEvent(item.record, now);
    if (classified.kind === 'rejected') {
      rejected++;
      addRejection(classified.reason);
      continue;
    }
    if (classified.kind === 'intent_only') {
      intentOnly++;
      intentOnlyIds.push(classified.attemptId);
      continue;
    }
    accepted++;
    if (seenAcceptedIds.has(classified.attemptId)) {
      duplicate++;
      continue;
    }
    seenAcceptedIds.add(classified.attemptId);
    acceptedEvents.push({ attemptId: classified.attemptId, event: classified.event });
  }

  const resolvedIds = new Set();

  if (!apply) {
    const lookupIds = [...new Set([...seenAcceptedIds, ...intentOnlyIds])];
    const existingTerminal = await fetchTerminalIds(lookupIds);
    for (const { attemptId } of acceptedEvents) {
      if (existingTerminal.has(attemptId)) {
        duplicate++;
        resolvedIds.add(attemptId);
      } else {
        wouldRecover++;
      }
    }
    for (const attemptId of intentOnlyIds) {
      if (existingTerminal.has(attemptId)) duplicate++;
      else unresolved++;
    }
  } else {
    for (let index = 0; index < acceptedEvents.length; index++) {
      if (shouldStop()) {
        interrupted = true;
        unprocessed = acceptedEvents.length - index;
        unresolved += unprocessed;
        break;
      }
      const { attemptId, event } = acceptedEvents[index];
      const result = await reconcileOutcomeEvidence(event, {
        detailed: true,
        writeTimeoutMs: 2000
      });
      if (result.status === 'recovered') {
        recovered++;
        resolvedIds.add(attemptId);
      } else if (result.status === 'duplicate') {
        duplicate++;
        resolvedIds.add(attemptId);
      } else if (result.status === 'write_failed') {
        writeFailures++;
        unresolved++;
      } else {
        rejected++;
        accepted--;
        addRejection('ledger_validation_rejected');
      }
    }

    const remainingIntentIds = intentOnlyIds.filter((id) => !resolvedIds.has(id));
    if (remainingIntentIds.length) {
      const existingTerminal = await fetchTerminalIds([...new Set(remainingIntentIds)]);
      for (const attemptId of remainingIntentIds) {
        if (existingTerminal.has(attemptId)) duplicate++;
        else unresolved++;
      }
    }
  }

  return {
    version: ENVELOPE_VERSION,
    mode: apply ? 'apply' : 'dry-run',
    authorized: apply ? true : false,
    filesCount: files.length,
    totalRecords: entries.length,
    accepted,
    rejected,
    recovered,
    duplicate,
    unresolved,
    wouldRecover,
    intentOnly,
    writeFailures,
    interrupted,
    unprocessed,
    rejectionReasons
  };
}

module.exports = {
  ENVELOPE_VERSION,
  EVENT_VERSION,
  RECOVERY_ACK,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_RECORDS,
  classifyRecoveryEvent,
  loadRecoveryInputs,
  runRecoveryReplay
};
