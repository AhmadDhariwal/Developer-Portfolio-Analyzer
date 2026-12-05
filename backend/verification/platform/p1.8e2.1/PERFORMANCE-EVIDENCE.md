# P1.8E2.1 local performance evidence

Each placement received 96 measured authenticated notification reads. The fixture issued 16 waves of six concurrent requests with a 550 ms pause after each wave. Four warm-up reads were excluded. Each placement used an equivalent reader and one-notification feed, preserving the real per-owner rate limit. Each run also queued five identical invitation intents with the same controlled provider delay and checked that each was handled once.

The load generator measured client wall latency and counted errors by HTTP status or transport failure. CPU is the process CPU delta over the complete sample, including backlog creation and interval pacing. Peak RSS is sampled before the run and every fourth wave. For separated mode the two process values are listed in API, worker order. MongoDB CPU and memory are outside these process figures. The fresh fixture exercises the default scheduler lease and reverses the placement order.

The initial benchmark setup attempted more than the route's per-owner limit and was corrected to stay within it. A subsequent pilot observed an HTTP 503 in combined mode. The final benchmark counts 503 responses in the comparison instead of excluding them from latency or aborting the other placement's sample.

## Baseline result

| Placement | Requests | Errors | p50 ms | p95 ms | CPU ms                   | Peak RSS MiB           | Overlapping handoffs |
| --------- | -------: | -----: | -----: | -----: | ------------------------ | ---------------------- | -------------------: |
| Combined  |       96 |      0 |  172.2 |  250.6 | 3,750                    | 262                    |                    5 |
| Separated |       96 |      0 |  160.7 |  262.7 | API 3,391 and worker 781 | API 266 and worker 259 |                    5 |

## Fresh fixture result

| Placement | Requests | Errors | p50 ms | p95 ms | CPU ms                   | Peak RSS MiB           | Overlapping handoffs |
| --------- | -------: | -----: | -----: | -----: | ------------------------ | ---------------------- | -------------------: |
| Separated |       96 |      0 |  153.7 |  221.0 | API 3,280 and worker 610 | API 264 and worker 246 |                    5 |
| Combined  |       96 |      0 |  191.6 |  981.4 | 3,594                    | 264                    |                    5 |

API CPU was lower with separation in both samples, while the extra process increased total CPU and resident memory. The change in tail latency varied between samples. Combined p95 was slightly lower in the baseline and higher in the reversed-order fresh run. These two loopback samples establish the comparison and do not establish production sizing or a stable latency advantage.
