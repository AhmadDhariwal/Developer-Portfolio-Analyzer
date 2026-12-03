# DPA P1.8B2.1 — Final independent telemetry and baseline acceptance

**Verdict: PASS for local telemetry and fixture baseline acceptance.** The security and metric checks passed. Two equivalent workload reruns reproduced the exercised requests, data shapes and dependency paths, with 920 timed requests returning 200. Latency varied enough that the result supports prioritizing and measuring subsequent work, while production latency objectives still need deployment evidence.

Review date: 2026-12-03 (Asia/Karachi). Verified `fix/architecture` at `e6172c09c22afeacef91bc4df626562e39d136af` plus the existing B2 working-tree implementation. PR target: not applicable.

## Telemetry and security

Source review verified that labels derive from registered literal mounts and supported Express route declarations. The actual request path is used only to confirm a registered mount, with `unmatched` for unknown or unsupported cases. Request paths, payloads and headers cannot supply label values through these paths. An independent real-HTTP probe sent 40 unique identifier variants, including sensitive-value canaries in query, path, body and headers. It observed four route keys, 122 counter and histogram observations, exactly 40 HTTP errors, and no canary labels. A timed delay independently checked the histogram's millisecond units.

Authorized bearer scrapes returned Prometheus text with `Cache-Control: no-store`. Missing, incorrect, invalid configuration and query-only credentials were denied under production settings. The documented direct-local development exception and forwarded-request denial were verified. The deployed collector, ingress, TLS and secret distribution remain release checks.

The paired local benchmark showed no material regression under its stated limits. It measured a median +7.1 µs of server CPU per request and did not show a median p95 or throughput loss. See [measurement comparison](MEASUREMENT-COMPARISON.md) for the design, repeat spread and dependency scope.

## Evidence and scope

Nine focused telemetry and rules checks passed. MongoDB and Redis run against actual disposable stores, worker evidence comes from a bounded fixture run, and AI results use a provider transport stub. The fresh Angular compile matched the recorded initial bundle size and all four browser journeys reached the intended dashboard. [Test evidence](test-evidence.json) records these categories separately. [Recommended SLOs](RECOMMENDED-SLOS.md) are traceable fixture watch thresholds with staging prerequisites, not production commitments.

Accepted [P1.8B1 closure evidence](../p1.8b1.3/FINAL-INDEPENDENT-ACCEPTANCE.md) was reused for unchanged functionality. No unrelated application suites were repeated. No code or existing test changed. See the [exact inventory](file-inventory.json) and [Git preservation report](git-preservation-report.md). P1.8C1 was not started.
