# P1.8F1 implementation report

G06 shadow accounting attaches observation at the existing shared AI manager and its three adapter implementations, which cover five providers. The manager keeps one execution ID through its current provider chain and assigns each dispatch an attempt ordinal. Transport evidence is captured before response validation, so an invalid result can still contribute measured usage.

- The existing MongoDB TTL coordination store retains majority-acknowledged intents and idempotent terminal records. An interrupted worker leaves unresolved evidence for the reader. Terminal persistence retries are bounded. Exhaustion produces a sanitized recovery event and a process metric.
- Pricing uses exact reported model versions and operator-verified, time-versioned USD rates. Missing or unsupported usage remains visibly unknown.
- Authenticated feature calls carry pseudonymous account and organization scope. Scheduled Weekly Reports uses the stored recipient for scope. The usage response contains aggregates only, through the existing Super Admin authorization and Analytics operation.
- Provider accounting and saved-artifact estimates have separate labels. Shadow accounting preserves the existing provider priority, admission, cache behavior and feature fallbacks.

The [coverage matrix](./AI-COVERAGE-MATRIX.md) lists the application paths and transport adaptations. The [accounting contract](./USAGE-AND-COST-CONTRACT.md) specifies the data, scopes and recovery behavior.
