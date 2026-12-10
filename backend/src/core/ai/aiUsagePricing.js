const { PROVIDERS } = require('../config/aiProviders');

const tokenCount = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const modelLabel = (value) =>
  typeof value === 'string' &&
  /^[a-z\d][a-z\d._:/-]{0,119}$/i.test(value) &&
  !/sk-|AIza|bearer/i.test(value)
    ? value
    : null;
const rateFields = {
  input: 'inputUsdMicrosPerMillion',
  output: 'outputUsdMicrosPerMillion',
  cachedInput: 'cachedInputUsdMicrosPerMillion',
  cacheCreation5m: 'cacheCreation5mUsdMicrosPerMillion',
  cacheCreation1h: 'cacheCreation1hUsdMicrosPerMillion',
  reasoning: 'reasoningUsdMicrosPerMillion'
};

function normalizeUsage(provider, data) {
  let adjusted = false;
  const optional = (value) => {
    if (value === undefined) return 0;
    const count = tokenCount(value);
    if (count === null) adjusted = true;
    return count ?? 0;
  };

  let input;
  let output;
  let cachedInput = 0;
  let reasoning = 0;
  let cacheCreation5m = 0;
  let cacheCreation1h = 0;
  let cacheCreation = 0;

  if (provider === 'gemini') {
    input = tokenCount(data?.promptTokenCount);
    output = tokenCount(data?.candidatesTokenCount);
    reasoning = optional(data?.thoughtsTokenCount);
    if (output !== null) output = tokenCount(output + reasoning);
    cachedInput = optional(data?.cachedContentTokenCount);
    if (optional(data?.toolUsePromptTokenCount)) adjusted = true;
    for (const key of ['promptTokensDetails', 'cacheTokensDetails', 'candidatesTokensDetails']) {
      const details = data?.[key];
      if (
        details !== undefined &&
        (!Array.isArray(details) || details.some((item) => item?.modality !== 'TEXT'))
      )
        adjusted = true;
    }
  } else if (provider === 'anthropic') {
    input = tokenCount(data?.input_tokens);
    output = tokenCount(data?.output_tokens);
    cachedInput = optional(data?.cache_read_input_tokens);
    cacheCreation = optional(data?.cache_creation_input_tokens);
    cacheCreation5m = optional(data?.cache_creation?.ephemeral_5m_input_tokens);
    cacheCreation1h = optional(data?.cache_creation?.ephemeral_1h_input_tokens);
    if (cacheCreation !== cacheCreation5m + cacheCreation1h) adjusted = true;
    if (input !== null) input = tokenCount(input + cachedInput + cacheCreation);
    if (Object.values(data?.server_tool_use ?? {}).some((count) => count !== 0)) adjusted = true;
    if (data?.service_tier && data.service_tier !== 'standard') adjusted = true;
  } else {
    input = tokenCount(data?.prompt_tokens);
    output = tokenCount(data?.completion_tokens);
    const prompt = data?.prompt_tokens_details;
    const completion = data?.completion_tokens_details;
    cachedInput = optional(prompt?.cached_tokens);
    reasoning = optional(completion?.reasoning_tokens);
    if (provider === 'xai' && reasoning && input !== null && output !== null) {
      const total = tokenCount(data?.total_tokens);
      if (total === input + output + reasoning) output = tokenCount(output + reasoning);
      else if (total !== input + output) adjusted = true;
    }
    // Cache writes, non-text modalities and server tools are outside this text pricing schedule.
    if (
      [
        prompt?.cache_write_tokens,
        prompt?.audio_tokens,
        prompt?.image_tokens,
        completion?.audio_tokens,
        completion?.image_tokens,
        data?.num_sources_used,
        data?.num_server_side_tools_used
      ].some((value) => value !== undefined && value !== 0)
    )
      adjusted = true;
    if (data?.service_tier && !['default', 'standard'].includes(data.service_tier)) adjusted = true;
  }
  if (input !== null && cachedInput + cacheCreation > input) adjusted = true;
  if (output !== null && reasoning > output) adjusted = true;

  return {
    input,
    output,
    adjusted,
    dimensions: {
      input: input === null ? null : tokenCount(input - cachedInput - cacheCreation),
      output: output === null ? null : tokenCount(output - reasoning),
      cachedInput,
      cacheCreation5m,
      cacheCreation1h,
      reasoning
    }
  };
}

let cachedSource;
let cachedRates = [];
function rates() {
  const source = process.env.AI_USAGE_PRICING_JSON;
  if (source === cachedSource) return cachedRates;
  cachedSource = source;
  cachedRates = [];
  if (!source || source.length > 32000) return cachedRates;
  try {
    const rows = JSON.parse(source);
    if (!Array.isArray(rows) || rows.length > 100) return cachedRates;
    const validRow = (row) =>
      Object.hasOwn(PROVIDERS, row?.provider) &&
      modelLabel(row.model) &&
      modelLabel(row.version) &&
      /^[a-z0-9][a-z0-9._-]{0,39}$/i.test(row.version) &&
      validEffectiveDate(row.effectiveAt) &&
      tokenCount(row[rateFields.input]) !== null &&
      tokenCount(row[rateFields.output]) !== null &&
      Object.values(rateFields).every(
        (field) => !Object.hasOwn(row, field) || tokenCount(row[field]) !== null
      );
    // An invalid newer row must not silently expose an older rate.
    if (rows.every(validRow))
      cachedRates = rows.sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt));
  } catch {
    // Invalid configuration must never turn unknown usage into a cost estimate.
  }
  return cachedRates;
}

function validEffectiveDate(value) {
  const time = Date.parse(value);
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
    Number.isFinite(time) &&
    new Date(time).toISOString().replace('.000Z', 'Z') === value
  );
}

function costOf(lines) {
  const micros = lines.reduce(
    (sum, { units, usdMicrosPerMillion }) => sum + BigInt(units) * BigInt(usdMicrosPerMillion),
    0n
  );
  const nanos = (micros + 500n) / 1000n;
  return nanos <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(nanos) : null;
}

function estimateCost(provider, model, usage, startedAt) {
  const unknown = { costUsdNanos: null, priceVersion: null };
  if (!model || !usage || usage.input === null || usage.output === null || usage.adjusted)
    return unknown;
  const matches = rates().filter(
    (rate) =>
      rate.provider === provider &&
      rate.model === model &&
      Date.parse(rate.effectiveAt) <= startedAt
  );
  const rate = matches[0];
  if (!rate || rate.effectiveAt === matches[1]?.effectiveAt) return unknown;
  const lines = [];
  for (const [dimension, field] of Object.entries(rateFields)) {
    const units = usage.dimensions[dimension];
    if (tokenCount(units) === null) return unknown;
    if (!units) continue;
    // Standard reported reasoning forms part of billed output unless the operator sets a separate rate.
    const bundledReasoning = dimension === 'reasoning' && ['openai', 'gemini'].includes(provider);
    const rateValue = rate[field] ?? (bundledReasoning ? rate[rateFields.output] : null);
    if (rateValue === null) return unknown;
    lines.push({ dimension, units, usdMicrosPerMillion: rateValue });
  }
  const costUsdNanos = costOf(lines);
  return costUsdNanos === null
    ? unknown
    : {
        costUsdNanos,
        priceVersion: rate.version,
        pricing: { effectiveAt: rate.effectiveAt, lines }
      };
}

function validatePricingEvidence(evidence, startedAt, expectedCost) {
  if (tokenCount(expectedCost) === null) return null;
  if (!validEffectiveDate(evidence?.effectiveAt) || Date.parse(evidence.effectiveAt) > startedAt)
    return null;
  if (!Array.isArray(evidence.lines) || evidence.lines.length > Object.keys(rateFields).length)
    return null;
  const seen = new Set();
  const lines = [];
  for (const line of evidence.lines) {
    const { dimension, units, usdMicrosPerMillion } = line ?? {};
    if (
      !Object.hasOwn(rateFields, dimension) ||
      seen.has(dimension) ||
      tokenCount(units) === null ||
      tokenCount(usdMicrosPerMillion) === null
    )
      return null;
    seen.add(dimension);
    lines.push({ dimension, units, usdMicrosPerMillion });
  }
  return costOf(lines) === expectedCost ? { effectiveAt: evidence.effectiveAt, lines } : null;
}

function sanitizeUsageDimensions(value) {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(Object.keys(rateFields).map((key) => [key, tokenCount(value[key])]));
}

module.exports = {
  modelLabel,
  normalizeUsage,
  estimateCost,
  validatePricingEvidence,
  sanitizeUsageDimensions
};
