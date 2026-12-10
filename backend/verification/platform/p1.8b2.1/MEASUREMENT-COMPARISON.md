# Measurement comparison

Two independently executed runs reused the P1.8B2 benchmark and a fresh production Angular build. Each run created separate disposable MongoDB and Redis fixtures and fresh Edge contexts. Normal load used concurrency 4 with 32 timed requests per operation, and high load used concurrency 12 with 60. Each run generated 460 timed requests, and all **920** fresh requests returned 200. The recorded B2 run is a reference only.

## API and MongoDB

Values are **recorded B2 / rerun 1 / rerun 2**. Full p50, p95, p99, throughput, status, query counts and plan summaries are in the [test evidence](test-evidence.json).

| Operation                | Normal p95 (ms) |    High p95 (ms) |
| ------------------------ | --------------: | ---------------: |
| Developer summary        | 154 / 152 / 144 |  419 / 339 / 424 |
| Recruiter candidate page | 843 / 151 / 145 |  749 / 334 / 354 |
| Recruiter dashboard      | 452 / 209 / 147 | 1312 / 878 / 920 |
| Admin Console overview   |   154 / 83 / 57 |  309 / 207 / 179 |
| Super Admin dashboard    |  181 / 120 / 93 |  854 / 250 / 266 |

All runs used the same fixture cardinalities and Node/MongoDB versions. High-load Mongo counts tracked about 20/11/24/13/21 commands per request for the five paths respectively, with minor timing-dependent background work. Normal candidate counts differed between the recorded run and both reruns, so the isolated command counts should be used with their reported scope and repeat observations. Representative plans retained their index-backed query shape where selected. Schema declarations and actual fixture indexes were recorded separately. The actual index definitions matched after sorting across the eleven inventoried collections. This is evidence about these fixtures. It does not describe deployed indexes or exhaustive query coverage.

The workload and response results reproduced, while individual latency readings did not. The high Recruiter dashboard was the slowest operation in each run. Normal candidate p95 moved from 843 ms to 151 and 145 ms, illustrating why the original proposed 5% regression gate is not usable without controlling run variance. With 32–60 timed samples per batch, p99 is effectively a maximum.

## Dependency and browser classification

| Surface    | Classification and verified observations                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis      | Measured on fresh, authenticated local Redis for each rerun. Disabled/cold/warm p95 in the reruns was 126/152/143 and 132/117/119 ms respectively. The isolated keyspace counters and populated summary key confirm the fixture lifecycle. They are Redis server counters, so they do not represent a per-request application hit rate or prove a latency improvement.                                                                                                                 |
| Worker     | Measured one retention cycle over 24 eligible rows in each fixture, with backlog falling to zero. Email state was local and idle, without an external send or evidence of fleet queue lag.                                                                                                                                                                                                                                                                                             |
| AI         | Measured elapsed time and shared manager attempt counters with a fixed-delay, isolated provider transport stub. All 12 requests per run reached the stub and succeeded. Provider network, billed cost and vendor production behavior were unavailable.                                                                                                                                                                                                                                 |
| Angular    | Measured a fresh production build at exactly 4,189,169 initial raw bytes, matching B2. All four route journeys reached their dashboards and each rerun captured 19 completed API requests with 200 responses. The completed same-origin waterfall and asset requests use real fixture routers. Per-path status correlation is representative and cannot distinguish overlapping calls to the same path. Open streams and non-fixture dependencies can fall outside the capture window. |
| Production | Scraper/ingress, TLS, deployed data, real provider service, Redis and worker fleet behavior unavailable in this review.                                                                                                                                                                                                                                                                                                                                                                |

## Telemetry overhead

Eight alternating pairs ran 1,200 requests at concurrency 8 per batch. Each pair used a separately running Express server process and a loopback client. The instrumentation-on route included the production metrics middleware and mount registration. The process kept the registry initialized in both modes so this tests incremental request cost. Median overhead was **7.1 µs of server CPU per request**. The median p95 delta was **-1.24 ms** and median throughput change was **3.4%**. The elapsed-time values are within local run variation and do not imply that instrumentation speeds up the application.

For this local acceptance I used materiality limits of +2 ms median p95, +100 µs median server CPU per request or a 10% median throughput loss. The paired measurements showed no material local regression under those limits. This covers the hot request path, not collector scrape cost or full production traffic.
