# P1.8F1 usage and cost contract

## Observation boundaries

A logical execution is one provider-manager chain with an internally generated ID. Its confirmed adapter dispatches share that ID and use an attempt ordinal and initial, retry or fallback lineage. Repeated provider invocations within the same chain are distinct attempts. An application-level flow can run multiple chains. Cache hits, deterministic branches and rejected admissions produce zero observed attempts.

The ledger stores feature, safe provider/model labels, dispatch-to-outcome duration and classified outcome. Success reflects a usable adapter result. A response rejected by validation can still supply token usage. A transport ending without an observed provider response can have an ambiguous outcome and unknown cost. An expired intent where dispatch itself could not be durably confirmed is reported separately as unresolved.

## Verified prices and measured usage

Supply operator-verified rates in `AI_USAGE_PRICING_JSON`. Each versioned row identifies `provider`, the exact provider-returned `model`, `version`, UTC `effectiveAt`, `inputUsdMicrosPerMillion` and `outputUsdMicrosPerMillion`. The newest applicable row wins. Conflicting rows with the same effective timestamp, missing tokens, unknown model revisions and unsupported cache or tool tiers return unknown cost. The ledger never substitutes prompt-length estimates for provider usage.

Cost is computed in integer USD nanodollars and rounded per attempt. Super Admin shows the subtotal for priced attempts and the coverage count. Mixed known/unknown usage is never presented as a provider invoice. No production price schedule ships with F1.

## Persistence and recovery

The ledger uses a versioned namespace in the existing TTL coordination collection. The existing unique `_id` is derived from the execution start, random execution ID and ordinal. No new collection, index or schema declaration was required. The 30-day evidence horizon is enforced at read time. Each write uses the existing MongoDB connection with a short majority-acknowledged budget.

The intent is written before dispatch. Terminal writes are asynchronous and retried twice on failure. A duplicate terminal write, unknown Mongo acknowledgement or replay cannot overwrite the first terminal observation. If recovery retries exhaust, the app emits a sanitized event and increments a bounded failure counter. An authorized operational reconciliation may feed trusted terminal log events into `reconcileOutcomeEvidence`. It preserves scope from an existing intent and records a terminal row as unattributed if there is no intent. The helper has no application route.

## Data access

Actor and tenant scope use HMAC digests of verified account identifiers. The key is `AI_USAGE_SCOPE_KEY` when supplied and otherwise the standard JWT secret. Keep the key consistent across participating processes. Tenant scope uses the stored account organization; a request-supplied organization ID, request header, resume, prompt, private evidence, raw provider error or API key is excluded from durable evidence and recovery logs.

The existing Super Admin Analytics operation exposes grouped observations for either the platform or the selected organization. Role and stack filters are explicitly unsupported for provider accounting because the rows lack reliable historical role and stack data. The existing saved-artifact estimate remains separate. Responses omit actor and tenant digests and per-attempt records.
