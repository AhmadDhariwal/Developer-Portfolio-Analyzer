const { PROVIDERS } = require('../config/aiProviders');

const tokenCount = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const modelLabel = (value) =>
  typeof value === 'string' &&
  /^[a-z\d][a-z\d._:/-]{0,119}$/i.test(value) &&
  !/sk-|AIza|bearer/i.test(value)
    ? value
    : null;

function normalizeUsage(provider, data) {
  let input;
  let output;
  let adjusted = false;
  if (provider === 'gemini') {
    input = tokenCount(data?.promptTokenCount);
    output = tokenCount(data?.candidatesTokenCount);
    if (output !== null) output = tokenCount(output + (tokenCount(data?.thoughtsTokenCount) || 0));
    adjusted = Boolean(data?.cachedContentTokenCount || data?.toolUsePromptTokenCount);
  } else if (provider === 'anthropic') {
    input = tokenCount(data?.input_tokens);
    const cache =
      (tokenCount(data?.cache_creation_input_tokens) || 0) +
      (tokenCount(data?.cache_read_input_tokens) || 0);
    if (input !== null) input = tokenCount(input + cache);
    output = tokenCount(data?.output_tokens);
    adjusted = cache > 0;
  } else {
    input = tokenCount(data?.prompt_tokens);
    output = tokenCount(data?.completion_tokens);
    adjusted = Boolean(data?.prompt_tokens_details?.cached_tokens || data?.num_sources_used);
  }
  return { input, output, adjusted };
}

// Each row represents an operator-verified USD rate for ordinary text tokens.
// The config is absent by default and an invalid config supplies no rates.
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
    cachedRates = rows
      .filter(
        (row) =>
          Object.hasOwn(PROVIDERS, row?.provider) &&
          modelLabel(row.model) &&
          modelLabel(row.version) &&
          /^[a-z0-9][a-z0-9._-]{0,39}$/i.test(row.version) &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(row.effectiveAt || '') &&
          Number.isFinite(Date.parse(row.effectiveAt)) &&
          tokenCount(row.inputUsdMicrosPerMillion) !== null &&
          tokenCount(row.outputUsdMicrosPerMillion) !== null
      )
      .sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt));
  } catch {
    // Invalid configuration must never turn unknown usage into a cost estimate.
  }
  return cachedRates;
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
  const cost =
    (BigInt(usage.input) * BigInt(rate.inputUsdMicrosPerMillion) +
      BigInt(usage.output) * BigInt(rate.outputUsdMicrosPerMillion) +
      500n) /
    1000n;
  return cost <= BigInt(Number.MAX_SAFE_INTEGER)
    ? { costUsdNanos: Number(cost), priceVersion: rate.version }
    : unknown;
}

module.exports = { modelLabel, normalizeUsage, estimateCost };
