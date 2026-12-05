# DPA P1.8B2 — telemetry hardening and disposable baseline

Review checkout: `fix/architecture` at `e6172c09c22afeacef91bc4df626562e39d136af`. Reference date: 2026-12-03 (Asia/Karachi). PR target: not applicable.

HTTP metrics now distinguish identical leaf routes on different mounts. Only source-controlled mount segments and supported route templates enter labels. Unmatched or unsupported routes use one sentinel. The metrics endpoint is fail-closed in production unless a dedicated scrape bearer is provisioned. The Super Admin metrics API and Prometheus family names, histogram buckets and aggregate alert expressions remain compatible. The [telemetry contract](TELEMETRY-CONTRACT.md) documents the label transition and deployment checks.

The baseline uses real route modules and the production Angular build on disposable localhost infrastructure. No business query, schema/index, cache policy, worker placement or AI budget changed. The [workload and SLO proposal](WORKLOAD-AND-SLO-PROPOSAL.md) gives reproduction steps and separates proposals from measured results.

## Measured results

| Operation             | Normal p95 | High p95 | High throughput |
| --------------------- | ---------: | -------: | --------------: |
| developer-summary     |     154 ms |   419 ms |      33.9 req/s |
| recruiter-candidates  |     843 ms |   749 ms |      19.6 req/s |
| recruiter-dashboard   |     452 ms |  1312 ms |       9.7 req/s |
| admin-overview        |     154 ms |   309 ms |      43.8 req/s |
| super-admin-dashboard |     181 ms |   854 ms |      20.4 req/s |

- All 460 timed role requests returned 200. Mongo command counts, actual and declared indexes, and execution summaries are retained with the results. The high Recruiter dashboard was the slowest measured high-load endpoint. The normal candidate batch was slower than the high batch at p95 on this run. The concurrency and fixture sizes differ and this comparison does not establish a scaling curve.
- For the Recruiter summary Redis probe, disabled, cold and warm p95 were 168, 170 and 202 ms. Hit/miss counters confirmed that requests exercised the shared cache. This sample does not establish a warm latency improvement.
- A single retention run cleared 24 expired fixture rows. Existing local worker state and email backlog were captured. The AI manager completed 12 requests through an isolated transport stub. Those timings exclude vendor latency and cost.
- The Angular initial bundle was 4,189,169 raw bytes versus the existing 4,000,000 byte warning. The browser reached all four role dashboards, and all 19 completed API requests captured in the final role waterfalls returned 200. Lazy assets and waterfall timings are in the baseline. Open streams may outlast the capture window.
- The no-op HTTP comparison alternated 400-request batches. The two instrumentation-on p95 values were 15.9 and 21.2 ms versus 15.3 and 12.7 ms off. This is a local overhead observation with repeat variation, not a production budget or a causal latency estimate.

## Verification

Nine affected checks passed. Syntax, Prettier and Git whitespace checks passed. The local tests verified label redaction and production scrape HTTP authorization, but no deployed ingress, scraper or exporter was changed or verified. Results, exact paths and preservation evidence are in the [performance baseline](PERFORMANCE-BASELINE.json), [test evidence](test-evidence.json), [file inventory](file-inventory.json) and [Git preservation report](git-preservation-report.md). P1.8C1 was not started.
