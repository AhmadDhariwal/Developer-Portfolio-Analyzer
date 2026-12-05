# F1 remaining limitations

- Load a verified production price schedule before interpreting priced subtotals. Vendor statements can still differ because of discount tiers, cache pricing, tool charges and ambiguous transport outcomes.
- Keep the scope key stable across processes. Rotated keys and pre-F1 artifacts lack historical organization matching unless an approved reconciliation process supplies it. Audit event scope reflects the authorized account at execution time.
- Ship recovery events to a retained operational log sink and alert on the write-failure metric across process roles. If the coordination database is unavailable and the process exits before recording a terminal event, unknown or missing usage cannot be reconstructed locally. A second durable sink or write-ahead journal would require a separate architecture and operational decision.
- Keep the 30-day existing-store load and query bounds under review before rollout. Older history and additional indexes or retention infrastructure require approval.

## Evidence for F2

F1 measures retry and fallback amplification separately from user execution counts and keeps cached and deterministic work outside provider counts. It tests idempotency of accounting writes independently of user-request deduplication. These observations support collecting production coverage and evaluating a specific high-cost path. They do not establish that repeated user requests share equivalent tenant, evidence, prompt and policy inputs.

Budget enforcement requires representative measured and priced coverage, reconciliation of ambiguous dispatch and provider invoice evidence over an agreed window. F1 makes no enforcement or provider routing changes.
