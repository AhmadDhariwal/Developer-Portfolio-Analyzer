# Workload and SLO proposal

[Performance baseline](PERFORMANCE-BASELINE.json) contains measurements, not production SLOs.

## Reproduce

The reusable [backend workload](../../../src/scripts/platformPerformanceBaseline.cjs) and [browser capture helper](../../../src/scripts/platformBaselineBrowser.cjs) are kept with the repository's benchmark scripts.

From the repository root run the production Angular build into a new disposable directory, then pass its output root to the baseline script:

```powershell
$buildPath = Join-Path ([IO.Path]::GetTempPath()) ('dpa-p18b2-' + [Guid]::NewGuid().ToString('N'))
Push-Location frontend
try { npm run build -- --stats-json --output-path $buildPath } finally { Pop-Location }
node backend/src/scripts/platformPerformanceBaseline.cjs $buildPath
```

The script needs the installed MongoDB binary used by the repository fixture and Edge (or the existing fixture overrides). It spawns its own temporary authenticated Redis on a free loopback port, via WSL on Windows or a local Redis executable on Linux. It uses no persisted Redis data. If unavailable it records setup failure and the disabled phase. The script can also run without browser output, or with `--skip-redis` after the output path. It ignores dotenv, clears provider environment settings relevant to the fixture, and replaces the AI transport with an in-process stub. No production data, upstream latency, real spend, or provider billing is measured.

## Workload

| Slice            | Normal                                                                                                   | High                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Synthetic tenant | 80 candidate accounts, 20 recruiter jobs                                                                 | 800 candidate accounts, 200 recruiter jobs                                            |
| Role paths       | Developer summary, Recruiter candidate page and dashboard, Admin Console overview, Super Admin dashboard | Same operations with the high tenant. Platform counts also include the normal tenant. |
| Measurement      | 3 untimed warmups then 32 requests per operation at concurrency 4                                        | 3 untimed warmups then 60 at concurrency 12                                           |

The data generator uses the same distributions per scale. Both populations have two organizations each, isolated role actors and one team, and include candidate visibility across organization boundaries. The high stage shares the same disposable database after the normal stage. Endpoint batches run sequentially with concurrent requests inside each batch, keeping command attribution interpretable. Time covers loopback response headers and body read. Percentiles use nearest rank, and throughput is completions divided by elapsed wall time. At 32–60 samples, p99 is effectively the observed maximum. Add longer runs before making decisions from tail latency.

Mongo command events count operations observed during each timed batch, including transaction completion and any coincident settings activity. Explain replays the first observed find or aggregate for selected model collections outside the timed interval. Plans contain summaries and index names, never raw command inputs. Plans are observations on this fixture only. Schema-declared and actual indexes are recorded separately. The fixture uses normal Mongoose index initialization.

For Redis, compare disabled summary requests with 16 alternating cold and warm requests. Per-pair cold reset touches only the isolated recruiter's summary keys. Redis command statistics reflect that private server's keyspace hits and misses. Browser measurement opens a fresh Edge context per role and uses the real Angular build plus selected real API mounts. The waterfall records same-origin paths, status, transfer and timings within the capture window. Unmounted API calls and unfinished streams are coverage limitations. App-wide middleware and external link/network effects are outside the timing model.

Fixture worker evidence covers a retention run, expired backlog and email worker local status. AI samples measure the real manager with a fixed-delay provider transport stub. A minimal no-op HTTP probe alternates metrics off/on/on/off to show instrumentation cost without MongoDB or rendering noise. No hard gate is asserted from that microbenchmark.

## Proposed review gates

| Scope                | Proposal for C-phase review                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Critical API p95/p99 | Freeze per-route budgets after three repeats on the same host and fixture. Consider at most 5% p95 regression on an unaffected normal path, and require an improvement on the targeted high-volume path that clears measured run variance. |
| API errors           | Zero unexpected failures in disposable acceptance, plus a separately owned production 5xx objective and load envelope.                                                                                                                     |
| Mongo                | Compare documents and keys examined, driver commands per request, retry count and exact response parity per verified target route before accepting an optimization.                                                                        |
| Cache                | Working, expired and unavailable states retain freshness and isolation. Adopt an optimization only once it demonstrably removes work from the measured hit path.                                                                           |
| Workers and AI       | Determine worker lag objectives from actual schedule intervals. Separate provider outcome, fallback and worker state. Sample in the target environment before setting availability or spend budgets.                                       |
| Angular              | Use the existing 4 MB initial warning as a build goal. Compare cold role load, transfer, API request count and route latency on identical browser profiles before approving bundle changes.                                                |

The local baseline cannot establish production SLOs, capacity limits, scrape network exposure, or vendor costs. Obtain repeatable environment evidence before changing resource limits or thresholds.
