# P1.8E2.1 implementation report

The accepted worker architecture remains the entry point for each scheduler. E2.1 addresses cases where its existing claims or checkpoints were insufficient to close a demonstrated recovery gap.

- The local continuation guard expires with a conservative monotonic lease deadline. A delayed heartbeat or resumed event loop cannot extend the saved permission to admit more work. MongoDB still fences scheduler progress using the server clock and ownership token.
- Invitation polling stops admitting jobs when the scheduler loses authority. An already-issued attempt retains E1's delivery lease, bounded retry and uncertainty quarantine. Interview ingestion now rechecks continuation after a scraper returns.
- Course maintenance checks the existing domain lease in the same transaction as each URL audit. An expired owner cannot apply its observation after a replacement has taken over. A denied lease produces a deferred cycle so System Health does not record a successful sweep.
- Weekly generation can catch up the current reporting week when all processes miss its cron trigger. It uses the installed cron matcher and the existing weekly checkpoint and delivery intent. The page loop and report commit recheck the scheduler's continuation and domain claim. An interrupted page stays eligible for retry.

The unchanged scheduler assignments and compatibility entry point are covered by [E2 acceptance](../p1.8e2/FINAL-ACCEPTANCE.md). This follow-up uses disposable fixtures and the existing runtime roles. It requires no schema, index, API or dependency change.

Weekly catch-up uses the repository's installed node-cron 3 matcher. It searches only the open reporting period, uses the configured time zone, and selects one eligible slot. A dependency upgrade should validate the matcher contract against the due-slot regression.
