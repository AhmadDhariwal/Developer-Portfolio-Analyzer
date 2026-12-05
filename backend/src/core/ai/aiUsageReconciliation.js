const { PROVIDERS } = require('../config/aiProviders');
const { modelLabel } = require('./aiUsagePricing');

const statuses = new Set(['succeeded', 'failed', 'ambiguous', 'pending', 'not_dispatched']);
const counts = ['inputTokens', 'outputTokens', 'costUsdNanos'];
const zero = () => Object.fromEntries(counts.map((key) => [key, 0n]));

function reconcileUsage({ from, to, provider, model, attempts, billingEvidence }) {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    !Array.isArray(attempts) ||
    (provider !== undefined && !Object.hasOwn(PROVIDERS, provider)) ||
    (model !== undefined && !modelLabel(model))
  ) {
    throw new TypeError('Invalid reconciliation window, filters or attempts');
  }

  const groups = new Map();
  const getGroup = (name, version) => {
    const key = JSON.stringify([name, version]);
    if (!groups.has(key)) {
      groups.set(key, {
        provider: name,
        model: version,
        executions: new Set(),
        confirmedAttempts: 0,
        ambiguous: 0,
        pending: 0,
        unresolved: 0,
        retries: 0,
        failed: 0,
        recovered: 0,
        notDispatched: 0,
        unknownCost: 0,
        missingInput: 0,
        missingOutput: 0,
        known: zero(),
        billed: null
      });
    }
    return groups.get(key);
  };
  const selected = (name, version) =>
    (!provider || name === provider) && (!model || version === model);
  const ids = new Set();

  for (const row of attempts) {
    const at = Date.parse(row?.startedAt);
    const observedModel = row?.observedModel ?? null;
    if (
      !Number.isFinite(at) ||
      !Object.hasOwn(PROVIDERS, row.provider) ||
      (observedModel !== null && !modelLabel(observedModel)) ||
      !statuses.has(row.outcome) ||
      typeof row.id !== 'string' ||
      !row.id ||
      ids.has(row.id)
    ) {
      throw new TypeError('Invalid or duplicate attempt');
    }
    ids.add(row.id);
    if (at < start || at >= end || !selected(row.provider, observedModel)) continue;
    const group = getGroup(row.provider, observedModel);
    if (row.outcome === 'pending') {
      group.pending++;
      if (Date.parse(row.unresolvedAfter) < end) group.unresolved++;
      continue;
    }
    if (row.outcome === 'not_dispatched') {
      group.notDispatched++;
      continue;
    }
    group.confirmedAttempts++;
    if (typeof row.execution === 'string' && row.execution) group.executions.add(row.execution);
    if (row.outcome === 'ambiguous') group.ambiguous++;
    if (row.outcome === 'failed') group.failed++;
    if (row.relation === 'retry') group.retries++;
    if (Number.isFinite(Date.parse(row.recoveredAt))) group.recovered++;
    for (const key of counts) {
      if (row[key] == null) {
        group[
          {
            inputTokens: 'missingInput',
            outputTokens: 'missingOutput',
            costUsdNanos: 'unknownCost'
          }[key]
        ]++;
      } else {
        if (!Number.isSafeInteger(row[key]) || row[key] < 0)
          throw new TypeError('Invalid counted usage');
        group.known[key] += BigInt(row[key]);
      }
    }
  }

  let evidenceSha256 = null;
  if (billingEvidence != null) {
    if (
      Date.parse(billingEvidence.from) !== start ||
      Date.parse(billingEvidence.to) !== end ||
      !/^[a-f\d]{64}$/i.test(billingEvidence.sha256 ?? '') ||
      billingEvidence.currency !== 'USD' ||
      !Array.isArray(billingEvidence.rows) ||
      !billingEvidence.rows.length
    ) {
      throw new TypeError(
        'Billing evidence must carry a digest, matching window and normalized USD rows'
      );
    }
    evidenceSha256 = billingEvidence.sha256.toLowerCase();
    const keys = new Set();
    for (const row of billingEvidence.rows) {
      if (!Object.hasOwn(PROVIDERS, row?.provider) || !modelLabel(row.model))
        throw new TypeError('Invalid billing row');
      const key = JSON.stringify([row.provider, row.model]);
      if (keys.has(key))
        throw new TypeError('Billing rows must be unique by provider and exact model');
      keys.add(key);
      const billed = Object.fromEntries(
        counts.map((key) => {
          const value = row[key];
          if (typeof value !== 'string' || !/^\d{1,30}$/.test(value))
            throw new TypeError('Invalid billing total');
          return [key, BigInt(value)];
        })
      );
      if (selected(row.provider, row.model)) getGroup(row.provider, row.model).billed = billed;
    }
  }

  const stringify = (values) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.toString()]));
  const invoiceOnly = ({ confirmedAttempts, pending, notDispatched }) =>
    Number(!confirmedAttempts && !pending && !notDispatched);
  return {
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    evidenceSha256,
    status: evidenceSha256 ? 'comparison_requires_review' : 'billing_evidence_missing',
    groups: [...groups.entries()]
      .sort(
        ([a, left], [b, right]) =>
          invoiceOnly(left) - invoiceOnly(right) || (a < b ? -1 : a > b ? 1 : 0)
      )
      .map(([, { known, billed, executions, ...group }]) => ({
        ...group,
        executionsWithId: executions.size,
        known: stringify(known),
        billed: billed ? stringify(billed) : null,
        billedMinusKnown: billed
          ? stringify(Object.fromEntries(counts.map((key) => [key, billed[key] - known[key]])))
          : null,
        unmatchedBilling: Boolean(billed && !group.confirmedAttempts)
      }))
  };
}

module.exports = { reconcileUsage };
