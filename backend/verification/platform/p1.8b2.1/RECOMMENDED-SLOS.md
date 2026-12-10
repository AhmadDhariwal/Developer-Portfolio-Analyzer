# Recommended SLOs and performance gates

Use these for the next controlled fixture run and for planning a monitored staging trial. The evidence does not support production commitments. The [measurement comparison](MEASUREMENT-COMPARISON.md) shows the spread behind the recommendations.

| High-load fixture path   | Highest observed p95 (ms) | Initial p95 watch threshold (ms) |
| ------------------------ | ------------------------: | -------------------------------: |
| Developer summary        |                       424 |                              550 |
| Recruiter candidate page |                       749 |                              900 |
| Recruiter dashboard      |                      1312 |                             1600 |
| Admin Console overview   |                       309 |                              400 |
| Super Admin dashboard    |                       854 |                             1050 |

The watch thresholds round 120% of the highest observed p95 up to the nearest 50 ms. They accommodate the observed host noise for triage. Before imposing a blocking latency gate, compare the same query/UI contracts over at least three quiet, equivalent runs at fixed concurrency, with enough samples for tails (at least 1,000 per path and a sustained capture). Require the improvement of a targeted change to exceed paired-run variance. Keep p99 observational until that sampling condition is met. A blanket 5% gate on the small current batches would reject normal variance.

- **Correctness and errors:** require zero unexpected fixture responses, no route/role drift, and unchanged scoped data for optimized reads. Establish a separate, traffic-weighted production error budget only after collecting monitored production or representative staging traffic. Keep the existing 5xx and millisecond p95 alert units.
- **Mongo and Redis:** pair per-route latency with executed plans, keys/documents examined, command counts and retries. Prefer query improvements that reduce measured work and preserve results. Evaluate Redis warm/cold/outage separately and require scoped freshness. A server keyspace hit ratio alone cannot set a route SLO.
- **Workers and AI:** track due-work age, successful runs and provider outcomes in the target topology before setting queue, provider, or cost SLOs. The 24-row retention fixture and fixed-delay stub are correctness and instrumentation controls.
- **Angular:** keep the existing 4 MB initial warning as a build target and record waterfall and transfer size for the four role routes. Set navigation p95 only after repeated cold/warm samples on comparable network and CPU profiles.
- **Telemetry:** keep bounded route labels and the production scrape bearer requirement. Verify authorized and unauthorized probes through the actual TLS/ingress path plus scraper and rule loading before using production latency data to set commitments.
