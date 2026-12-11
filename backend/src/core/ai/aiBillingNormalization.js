const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PROVIDERS } = require('../config/aiProviders');
const { parseUtcWindow } = require('./aiUsageExport');
const { modelLabel } = require('./aiUsagePricing');
const { reconcileUsage } = require('./aiUsageReconciliation');

const INTAKE_JSON_FORMAT = 'dpa-billing-intake:v1';
const INTAKE_CSV_FORMAT = 'dpa-billing-intake-csv:v1';
const NORMALIZATION_VERSION = 'dpa-billing-normalization:v1';
const MAX_FILES = 16;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 10000;

const ALLOWED_ROOT_KEYS = new Set([
  'format',
  'from',
  'to',
  'provider',
  'currency',
  'sourceLabel',
  'sourceSha256',
  'entries'
]);

const ALLOWED_ENTRY_KEYS = new Set([
  'provider',
  'model',
  'from',
  'to',
  'currency',
  'inputTokens',
  'outputTokens',
  'uncachedInputTokens',
  'cachedInputTokens',
  'cacheCreation5mTokens',
  'cacheCreation1hTokens',
  'nonReasoningOutputTokens',
  'reasoningTokens',
  'costUsd',
  'costUsdNanos',
  'serviceTier'
]);

const REQUIRED_CSV_COLUMNS = [
  'period_from',
  'period_to',
  'provider',
  'model',
  'currency',
  'input_tokens',
  'output_tokens',
  'cost_usd'
];

const OPTIONAL_CSV_COLUMNS = new Set([
  'uncached_input_tokens',
  'cached_input_tokens',
  'cache_creation_5m_tokens',
  'cache_creation_1h_tokens',
  'non_reasoning_output_tokens',
  'reasoning_tokens',
  'cost_usd_nanos',
  'service_tier'
]);

const ALLOWED_CSV_COLUMNS = new Set([...REQUIRED_CSV_COLUMNS, ...OPTIONAL_CSV_COLUMNS]);

const isPlainObject = (value) =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

function sha256Hex(bufferOrString) {
  return createHash('sha256').update(bufferOrString).digest('hex');
}

function parseNonNegBigIntString(value, fieldName) {
  if (typeof value === 'number') {
    throw Object.assign(
      new Error(
        `Numeric precision error: ${fieldName} must be encoded as a decimal integer string.`
      ),
      { code: 'BILLING_PRECISION_ERROR' }
    );
  }
  if (typeof value !== 'string' || !/^\d{1,30}$/.test(value)) {
    throw Object.assign(new Error(`Invalid integer token/cost field: ${fieldName}`), {
      code: 'BILLING_INVALID_DIMENSION'
    });
  }
  return BigInt(value);
}

function parseUsdStringToNanos(value) {
  if (typeof value === 'number') {
    throw Object.assign(
      new Error('Numeric precision error: costUsd must be encoded as a decimal string.'),
      { code: 'BILLING_PRECISION_ERROR' }
    );
  }
  if (typeof value !== 'string') {
    throw Object.assign(new Error('Invalid costUsd value; expected decimal string or null.'), {
      code: 'BILLING_INVALID_MONETARY'
    });
  }
  const trimmed = value.trim();
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(trimmed)) {
    throw Object.assign(
      new Error('costUsd must be a non-negative USD decimal string with at most 9 decimal places.'),
      { code: 'BILLING_INVALID_MONETARY' }
    );
  }
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const nanos = BigInt(wholePart) * 1000000000n + BigInt(fracPart.padEnd(9, '0'));
  const asString = nanos.toString();
  if (!/^\d{1,30}$/.test(asString)) {
    throw Object.assign(new Error('Normalized costUsdNanos exceeds supported range.'), {
      code: 'BILLING_INVALID_MONETARY'
    });
  }
  return nanos;
}

function parseCsvStrict(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    if (ch === '"') {
      throw Object.assign(new Error('Malformed CSV quote placement.'), {
        code: 'BILLING_INVALID_CSV'
      });
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
      fieldStarted = false;
      continue;
    }
    field += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw Object.assign(new Error('Unterminated quoted field in CSV billing input.'), {
      code: 'BILLING_INVALID_CSV'
    });
  }
  if (fieldStarted || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return rows;
}

function resolveOptionalDimensionSums(entry, provider) {
  const dimFields = [
    ['uncachedInputTokens', 'uncachedInputTokens'],
    ['cachedInputTokens', 'cachedInputTokens'],
    ['cacheCreation5mTokens', 'cacheCreation5mTokens'],
    ['cacheCreation1hTokens', 'cacheCreation1hTokens'],
    ['nonReasoningOutputTokens', 'nonReasoningOutputTokens'],
    ['reasoningTokens', 'reasoningTokens']
  ];
  const parsedDims = {};
  let hasInputDims = false;
  let hasOutputDims = false;

  for (const [key] of dimFields) {
    const raw = entry[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const val = parseNonNegBigIntString(raw, key);
    if (
      (key === 'cacheCreation5mTokens' || key === 'cacheCreation1hTokens') &&
      provider !== 'anthropic' &&
      val > 0n
    ) {
      throw Object.assign(
        new Error(`Unsupported cache-creation dimension for provider ${provider}.`),
        { code: 'BILLING_AMBIGUOUS_DIMENSION' }
      );
    }
    parsedDims[key] = val;
    if (key.includes('Input') || key.includes('Creation')) hasInputDims = true;
    else hasOutputDims = true;
  }

  let inputTokens =
    entry.inputTokens !== undefined && entry.inputTokens !== null && entry.inputTokens !== ''
      ? parseNonNegBigIntString(entry.inputTokens, 'inputTokens')
      : null;
  let outputTokens =
    entry.outputTokens !== undefined && entry.outputTokens !== null && entry.outputTokens !== ''
      ? parseNonNegBigIntString(entry.outputTokens, 'outputTokens')
      : null;

  if (hasInputDims) {
    const derivedInput =
      (parsedDims.uncachedInputTokens || 0n) +
      (parsedDims.cachedInputTokens || 0n) +
      (parsedDims.cacheCreation5mTokens || 0n) +
      (parsedDims.cacheCreation1hTokens || 0n);
    if (inputTokens !== null && inputTokens !== derivedInput) {
      throw Object.assign(
        new Error(
          'Ambiguous billing input token dimensions: inputTokens disagrees with component breakdown.'
        ),
        { code: 'BILLING_AMBIGUOUS_DIMENSION' }
      );
    }
    inputTokens = derivedInput;
  }

  if (hasOutputDims) {
    const derivedOutput =
      (parsedDims.nonReasoningOutputTokens || 0n) + (parsedDims.reasoningTokens || 0n);
    if (outputTokens !== null && outputTokens !== derivedOutput) {
      throw Object.assign(
        new Error(
          'Ambiguous billing output token dimensions: outputTokens disagrees with component breakdown.'
        ),
        { code: 'BILLING_AMBIGUOUS_DIMENSION' }
      );
    }
    outputTokens = derivedOutput;
  }

  if (inputTokens === null || outputTokens === null) {
    throw Object.assign(
      new Error('Billing entry must provide non-negative integer inputTokens and outputTokens.'),
      { code: 'BILLING_INVALID_DIMENSION' }
    );
  }

  return { inputTokens: inputTokens.toString(), outputTokens: outputTokens.toString() };
}

function normalizeBillingEntry(entry, context) {
  if (!isPlainObject(entry)) {
    throw Object.assign(new Error('Billing entry must be a JSON object.'), {
      code: 'BILLING_INVALID_SCHEMA'
    });
  }
  for (const key of Object.keys(entry)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) {
      throw Object.assign(new Error(`Unsupported billing dimension or field: ${key}`), {
        code: 'BILLING_AMBIGUOUS_DIMENSION'
      });
    }
  }

  const provider = entry.provider ?? context.rootProvider;
  if (
    typeof provider !== 'string' ||
    !Object.hasOwn(PROVIDERS, provider) ||
    (context.rootProvider && entry.provider && entry.provider !== context.rootProvider)
  ) {
    throw Object.assign(new Error('Invalid or mismatched AI provider in billing entry.'), {
      code: 'BILLING_INVALID_PROVIDER'
    });
  }

  const model = entry.model;
  if (!modelLabel(model)) {
    throw Object.assign(new Error('Invalid exact model identifier in billing entry.'), {
      code: 'BILLING_INVALID_MODEL'
    });
  }

  const currency = entry.currency ?? context.rootCurrency;
  if (currency !== 'USD') {
    throw Object.assign(new Error('Unsupported billing currency. Only exact USD is accepted.'), {
      code: 'BILLING_UNSUPPORTED_CURRENCY'
    });
  }

  const entryFrom = entry.from ?? context.fileFrom ?? context.targetFrom;
  const entryTo = entry.to ?? context.fileTo ?? context.targetTo;
  const entryWindow = parseUtcWindow(entryFrom, entryTo);
  if (entryWindow.startMs !== context.targetStartMs || entryWindow.endMs !== context.targetEndMs) {
    throw Object.assign(
      new Error('Billing entry UTC period does not match the target reconciliation window.'),
      { code: 'BILLING_WINDOW_MISMATCH' }
    );
  }

  if (
    entry.serviceTier !== undefined &&
    entry.serviceTier !== null &&
    entry.serviceTier !== '' &&
    !['default', 'standard'].includes(entry.serviceTier)
  ) {
    throw Object.assign(new Error('Unsupported non-standard serviceTier billing dimension.'), {
      code: 'BILLING_AMBIGUOUS_DIMENSION'
    });
  }

  const { inputTokens, outputTokens } = resolveOptionalDimensionSums(entry, provider);

  const hasUsd =
    entry.costUsd !== undefined &&
    entry.costUsd !== null &&
    entry.costUsd !== '' &&
    entry.costUsd !== 'unknown';
  const hasNanos =
    entry.costUsdNanos !== undefined && entry.costUsdNanos !== null && entry.costUsdNanos !== '';

  if (!hasUsd && !hasNanos) {
    return {
      unknownCost: true,
      record: {
        provider,
        model,
        inputTokens,
        outputTokens,
        sourceLabel: context.sourceLabel
      }
    };
  }

  const usdNanos = hasUsd ? parseUsdStringToNanos(entry.costUsd) : null;
  const directNanos = hasNanos ? parseNonNegBigIntString(entry.costUsdNanos, 'costUsdNanos') : null;
  if (usdNanos !== null && directNanos !== null && usdNanos !== directNanos) {
    throw Object.assign(
      new Error('Ambiguous monetary values: costUsd and costUsdNanos do not match.'),
      { code: 'BILLING_INVALID_MONETARY' }
    );
  }

  const costUsdNanos = (usdNanos ?? directNanos).toString();
  if (!/^\d{1,30}$/.test(costUsdNanos)) {
    throw Object.assign(new Error('Normalized costUsdNanos exceeds supported range.'), {
      code: 'BILLING_INVALID_MONETARY'
    });
  }

  return {
    unknownCost: false,
    record: {
      provider,
      model,
      inputTokens,
      outputTokens,
      costUsdNanos
    }
  };
}

function parseJsonSource(buffer, targetWindow, defaultLabel) {
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Object.assign(new Error('Malformed JSON billing intake file.'), {
      code: 'BILLING_INVALID_JSON'
    });
  }
  if (!isPlainObject(parsed)) {
    throw Object.assign(new Error('Billing JSON root must be an object.'), {
      code: 'BILLING_INVALID_SCHEMA'
    });
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_ROOT_KEYS.has(key)) {
      throw Object.assign(new Error(`Unsupported billing intake root field: ${key}`), {
        code: 'BILLING_INVALID_SCHEMA'
      });
    }
  }
  if (parsed.format !== INTAKE_JSON_FORMAT) {
    throw Object.assign(
      new Error(`Unsupported billing JSON format. Expected ${INTAKE_JSON_FORMAT}.`),
      { code: 'BILLING_UNSUPPORTED_FORMAT' }
    );
  }
  if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) {
    throw Object.assign(new Error('Billing intake JSON must contain a non-empty entries array.'), {
      code: 'BILLING_INVALID_SCHEMA'
    });
  }

  const rawSha256 = sha256Hex(buffer);
  if (parsed.sourceSha256 !== undefined) {
    if (
      typeof parsed.sourceSha256 !== 'string' ||
      parsed.sourceSha256.toLowerCase() !== rawSha256
    ) {
      throw Object.assign(new Error('Declared sourceSha256 does not match input file bytes.'), {
        code: 'BILLING_CHECKSUM_MISMATCH'
      });
    }
  }

  if (parsed.currency !== undefined && parsed.currency !== 'USD') {
    throw Object.assign(new Error('Unsupported billing currency. Only exact USD is accepted.'), {
      code: 'BILLING_UNSUPPORTED_CURRENCY'
    });
  }

  let fileFrom = null;
  let fileTo = null;
  if (parsed.from !== undefined || parsed.to !== undefined) {
    const win = parseUtcWindow(parsed.from, parsed.to);
    if (win.startMs !== targetWindow.startMs || win.endMs !== targetWindow.endMs) {
      throw Object.assign(
        new Error('Billing file UTC period does not match the target reconciliation window.'),
        { code: 'BILLING_WINDOW_MISMATCH' }
      );
    }
    fileFrom = win.fromIso;
    fileTo = win.toIso;
  }

  const sourceLabel =
    typeof parsed.sourceLabel === 'string' && parsed.sourceLabel.trim()
      ? parsed.sourceLabel.trim().slice(0, 120)
      : defaultLabel;

  const entries = parsed.entries.map((entry) =>
    normalizeBillingEntry(entry, {
      rootProvider: parsed.provider,
      rootCurrency: parsed.currency,
      fileFrom,
      fileTo,
      targetFrom: targetWindow.fromIso,
      targetTo: targetWindow.toIso,
      targetStartMs: targetWindow.startMs,
      targetEndMs: targetWindow.endMs,
      sourceLabel
    })
  );

  return {
    provenance: {
      sourceLabel,
      format: INTAKE_JSON_FORMAT,
      rawSha256,
      entryCount: entries.length
    },
    entries
  };
}

function parseCsvSource(buffer, targetWindow, defaultLabel) {
  const table = parseCsvStrict(buffer.toString('utf8'));
  if (table.length < 2) {
    throw Object.assign(
      new Error('Billing CSV must include header row and at least one data row.'),
      {
        code: 'BILLING_INVALID_CSV'
      }
    );
  }
  const headers = table[0].map((col) => col.trim());
  const seenHeaders = new Set();
  for (const col of headers) {
    if (!ALLOWED_CSV_COLUMNS.has(col) || seenHeaders.has(col)) {
      throw Object.assign(new Error(`Unsupported or duplicate CSV billing column: ${col}`), {
        code: 'BILLING_AMBIGUOUS_DIMENSION'
      });
    }
    seenHeaders.add(col);
  }
  for (const requiredCol of REQUIRED_CSV_COLUMNS) {
    if (!seenHeaders.has(requiredCol)) {
      throw Object.assign(new Error(`Missing required CSV billing column: ${requiredCol}`), {
        code: 'BILLING_INVALID_SCHEMA'
      });
    }
  }

  const rawSha256 = sha256Hex(buffer);
  const entries = [];
  for (let rowIndex = 1; rowIndex < table.length; rowIndex++) {
    const cells = table[rowIndex];
    if (cells.length !== headers.length) {
      throw Object.assign(new Error('CSV billing row column count does not match header.'), {
        code: 'BILLING_INVALID_CSV'
      });
    }
    const raw = Object.fromEntries(headers.map((col, idx) => [col, cells[idx].trim()]));
    const entry = {
      from: raw.period_from,
      to: raw.period_to,
      provider: raw.provider,
      model: raw.model,
      currency: raw.currency,
      ...(raw.input_tokens !== '' && { inputTokens: raw.input_tokens }),
      ...(raw.output_tokens !== '' && { outputTokens: raw.output_tokens }),
      ...(raw.uncached_input_tokens !== undefined &&
        raw.uncached_input_tokens !== '' && { uncachedInputTokens: raw.uncached_input_tokens }),
      ...(raw.cached_input_tokens !== undefined &&
        raw.cached_input_tokens !== '' && { cachedInputTokens: raw.cached_input_tokens }),
      ...(raw.cache_creation_5m_tokens !== undefined &&
        raw.cache_creation_5m_tokens !== '' && {
          cacheCreation5mTokens: raw.cache_creation_5m_tokens
        }),
      ...(raw.cache_creation_1h_tokens !== undefined &&
        raw.cache_creation_1h_tokens !== '' && {
          cacheCreation1hTokens: raw.cache_creation_1h_tokens
        }),
      ...(raw.non_reasoning_output_tokens !== undefined &&
        raw.non_reasoning_output_tokens !== '' && {
          nonReasoningOutputTokens: raw.non_reasoning_output_tokens
        }),
      ...(raw.reasoning_tokens !== undefined &&
        raw.reasoning_tokens !== '' && { reasoningTokens: raw.reasoning_tokens }),
      costUsd: raw.cost_usd === '' || raw.cost_usd === 'unknown' ? null : raw.cost_usd,
      ...(raw.cost_usd_nanos !== undefined &&
        raw.cost_usd_nanos !== '' && { costUsdNanos: raw.cost_usd_nanos }),
      ...(raw.service_tier !== undefined &&
        raw.service_tier !== '' && { serviceTier: raw.service_tier })
    };
    entries.push(
      normalizeBillingEntry(entry, {
        targetFrom: targetWindow.fromIso,
        targetTo: targetWindow.toIso,
        targetStartMs: targetWindow.startMs,
        targetEndMs: targetWindow.endMs,
        sourceLabel: defaultLabel
      })
    );
  }

  return {
    provenance: {
      sourceLabel: defaultLabel,
      format: INTAKE_CSV_FORMAT,
      rawSha256,
      entryCount: entries.length
    },
    entries
  };
}

function parseAttemptsInput(attemptsInput, targetWindow) {
  if (attemptsInput == null) return null;
  let attempts;
  if (Array.isArray(attemptsInput)) {
    attempts = attemptsInput;
  } else if (isPlainObject(attemptsInput) && Array.isArray(attemptsInput.attempts)) {
    if (attemptsInput.from !== undefined || attemptsInput.to !== undefined) {
      const win = parseUtcWindow(attemptsInput.from, attemptsInput.to);
      if (win.startMs !== targetWindow.startMs || win.endMs !== targetWindow.endMs) {
        throw Object.assign(
          new Error('Supplied accounting export UTC period does not match target window.'),
          { code: 'BILLING_WINDOW_MISMATCH' }
        );
      }
    }
    attempts = attemptsInput.attempts;
  } else {
    throw Object.assign(new Error('Invalid attempts export structure.'), {
      code: 'BILLING_INVALID_ATTEMPTS'
    });
  }
  return attempts;
}

function normalizeBillingEvidence({ from, to, files, attempts = null, allowUnknownCost = false }) {
  if (!Array.isArray(files) || files.length === 0) {
    throw Object.assign(new Error('At least one billing intake file is required.'), {
      code: 'BILLING_INPUT_REQUIRED'
    });
  }
  if (files.length > MAX_FILES) {
    throw Object.assign(new Error(`Too many billing input files (max ${MAX_FILES}).`), {
      code: 'BILLING_INPUT_LIMIT'
    });
  }

  const targetWindow = parseUtcWindow(from, to);
  const parsedAttempts = parseAttemptsInput(attempts, targetWindow);
  const seenFiles = new Set();
  const seenModelKeys = new Set();
  const provenance = [];
  const rows = [];
  const unknownCostBillingRecords = [];
  let totalBytes = 0;
  let totalEntries = 0;

  for (const filePath of files) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw Object.assign(new Error('Invalid billing input file path.'), {
        code: 'BILLING_INPUT_INVALID'
      });
    }
    const resolved = path.resolve(filePath);
    if (seenFiles.has(resolved)) {
      throw Object.assign(new Error('Duplicate billing input file path supplied.'), {
        code: 'BILLING_DUPLICATE_INPUT_FILE'
      });
    }
    seenFiles.add(resolved);

    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw Object.assign(new Error('Billing input file does not exist or is unreadable.'), {
        code: 'BILLING_INPUT_NOT_FOUND'
      });
    }
    if (!stat.isFile()) {
      throw Object.assign(new Error('Billing input path must be a regular file.'), {
        code: 'BILLING_INPUT_INVALID'
      });
    }
    if (stat.size > MAX_FILE_BYTES) {
      throw Object.assign(new Error(`Billing input file exceeds ${MAX_FILE_BYTES} bytes.`), {
        code: 'BILLING_INPUT_LIMIT'
      });
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw Object.assign(new Error(`Total billing input size exceeds ${MAX_TOTAL_BYTES} bytes.`), {
        code: 'BILLING_INPUT_LIMIT'
      });
    }

    const buffer = fs.readFileSync(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const defaultLabel = path.basename(resolved);
    const parsedSource =
      ext === '.csv'
        ? parseCsvSource(buffer, targetWindow, defaultLabel)
        : ext === '.json'
          ? parseJsonSource(buffer, targetWindow, defaultLabel)
          : (() => {
              throw Object.assign(
                new Error('Unsupported billing intake file extension. Use .json or .csv.'),
                { code: 'BILLING_UNSUPPORTED_FORMAT' }
              );
            })();

    totalEntries += parsedSource.entries.length;
    if (totalEntries > MAX_ENTRIES) {
      throw Object.assign(new Error(`Total billing entries exceed ${MAX_ENTRIES}.`), {
        code: 'BILLING_INPUT_LIMIT'
      });
    }

    for (const item of parsedSource.entries) {
      const modelKey = JSON.stringify([item.record.provider, item.record.model]);
      if (seenModelKeys.has(modelKey)) {
        throw Object.assign(
          new Error('Duplicate billing record for the same provider and exact model.'),
          { code: 'BILLING_DUPLICATE_MODEL_ROW' }
        );
      }
      seenModelKeys.add(modelKey);
      if (item.unknownCost) {
        unknownCostBillingRecords.push(item.record);
      } else {
        rows.push(item.record);
      }
    }
    provenance.push(parsedSource.provenance);
  }

  provenance.sort(
    (left, right) =>
      (left.rawSha256 < right.rawSha256 ? -1 : left.rawSha256 > right.rawSha256 ? 1 : 0) ||
      left.sourceLabel.localeCompare(right.sourceLabel)
  );
  rows.sort(
    (left, right) =>
      left.provider.localeCompare(right.provider) ||
      (left.model < right.model ? -1 : left.model > right.model ? 1 : 0)
  );
  unknownCostBillingRecords.sort(
    (left, right) =>
      left.provider.localeCompare(right.provider) ||
      (left.model < right.model ? -1 : left.model > right.model ? 1 : 0)
  );

  if (unknownCostBillingRecords.length > 0 && !allowUnknownCost) {
    throw Object.assign(
      new Error(
        'Billing input contains records with unknown vendor cost; refusing to coerce unknown cost to zero.'
      ),
      {
        code: 'BILLING_UNKNOWN_COST',
        unknownCostBillingRecords
      }
    );
  }

  const evidenceDigest =
    provenance.length === 1
      ? provenance[0].rawSha256
      : sha256Hex(provenance.map((item) => item.rawSha256).join('\n'));

  const billingEvidence =
    unknownCostBillingRecords.length === 0
      ? {
          from: targetWindow.fromIso,
          to: targetWindow.toIso,
          currency: 'USD',
          sha256: evidenceDigest,
          rows
        }
      : null;

  let unmatchedBillingModels = [];
  let unbilledApplicationModels = [];
  let unknownCostAttemptsSummary = null;

  if (parsedAttempts !== null) {
    const preview = reconcileUsage({
      from: targetWindow.fromIso,
      to: targetWindow.toIso,
      attempts: parsedAttempts,
      ...(billingEvidence && { billingEvidence })
    });
    unmatchedBillingModels = preview.groups
      .filter((group) => group.unmatchedBilling)
      .map(({ provider, model, billed }) => ({ provider, model, billed }));
    unbilledApplicationModels = preview.groups
      .filter((group) => group.confirmedAttempts > 0 && group.billed === null)
      .map(({ provider, model, confirmedAttempts }) => ({ provider, model, confirmedAttempts }));
    unknownCostAttemptsSummary = {
      totalUnknownCostAttempts: preview.groups.reduce((sum, group) => sum + group.unknownCost, 0),
      groupsWithUnknownCost: preview.groups
        .filter((group) => group.unknownCost > 0)
        .map(({ provider, model, unknownCost }) => ({ provider, model, unknownCost }))
    };
  } else if (billingEvidence) {
    // Self-verify compatibility with reconcileUsage even without attempts.
    reconcileUsage({
      from: targetWindow.fromIso,
      to: targetWindow.toIso,
      attempts: [],
      billingEvidence
    });
  }

  return {
    from: targetWindow.fromIso,
    to: targetWindow.toIso,
    ...(parsedAttempts !== null && { attempts: parsedAttempts }),
    ...(billingEvidence && { billingEvidence }),
    normalizationMetadata: {
      version: NORMALIZATION_VERSION,
      status:
        unknownCostBillingRecords.length > 0
          ? 'incomplete_unknown_billing_cost'
          : 'normalized_unreconciled',
      reconciled: false,
      currency: 'USD',
      sourceCount: provenance.length,
      normalizedRows: rows.length,
      unknownCostBillingRecordsCount: unknownCostBillingRecords.length,
      provenance,
      unknownCostBillingRecords,
      unmatchedBillingModels,
      unbilledApplicationModels,
      unknownCostAttemptsSummary
    }
  };
}

module.exports = {
  INTAKE_JSON_FORMAT,
  INTAKE_CSV_FORMAT,
  NORMALIZATION_VERSION,
  parseUsdStringToNanos,
  parseCsvStrict,
  normalizeBillingEvidence
};
