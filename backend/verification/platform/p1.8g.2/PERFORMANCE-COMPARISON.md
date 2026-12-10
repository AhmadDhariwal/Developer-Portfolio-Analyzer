# P1.8G.2 performance comparison

The baseline production build came from an isolated Git archive of f388b0aa52192e0477f3f7a413f0a1fa74982256 with the installed Angular dependencies. Both builds used the same disposable API fixture, loopback conditions and Chrome desktop profile. Each role ran 10 alternating pairs. Each sample started in a fresh browser context and repeated the same routes in a second lap within the same document. Third-party resources remained live.

Browser frame timing runs from the link click to a frame after the readiness predicate succeeds. This approximates when content could be painted. The separate document paint entries describe the initial navigation only. The host metric includes CDP round trips and polling. Renderer counters include browser script and style/layout through the measurement window. The network waterfall records client-observed API timing and cannot split server processing from transport. Angular guard and service initialization time is included in renderer work without separate phase attribution.

## Readiness and dispersion

Cells report p50 / p95 / IQR in milliseconds. The paired delta is the median candidate minus baseline interval per pair. The p95 is descriptive for ten samples per side.

| Role        | Lap    | Baseline browser frame | Candidate browser frame | Paired frame delta | Baseline host readiness | Candidate host readiness |
| ----------- | ------ | ---------------------: | ----------------------: | -----------------: | ----------------------: | -----------------------: |
| developer   | first  |   696.7 / 830.2 / 79.6 |  784.6 / 1002.8 / 112.5 |               89.2 |  731.6 / 1029.8 / 208.2 |   783.3 / 1219.1 / 205.7 |
| developer   | repeat |   257.2 / 323.1 / 50.1 |    255.7 / 326.5 / 35.2 |               16.7 |   261.4 / 647.6 / 164.4 |    275.3 / 615.4 / 144.6 |
| recruiter   | first  |  778.6 / 1030.6 / 51.8 |   986.9 / 1113.1 / 80.6 |              202.8 |   817.9 / 1122.5 / 57.8 |  1062.5 / 1203.7 / 102.6 |
| recruiter   | repeat |   668.0 / 770.4 / 29.6 |    698.8 / 778.8 / 41.9 |               16.8 |    717.0 / 808.1 / 40.7 |     731.4 / 803.9 / 30.2 |
| admin       | first  |  777.4 / 949.2 / 195.0 |  850.4 / 1358.2 / 117.3 |               92.8 |  944.2 / 1263.1 / 226.9 |  1044.9 / 2011.1 / 184.7 |
| admin       | repeat |  649.3 / 882.8 / 149.7 |    579.9 / 684.9 / 61.1 |              -58.0 |  872.5 / 1207.2 / 262.1 |    785.7 / 1042.3 / 70.5 |
| super_admin | first  |   578.6 / 638.3 / 36.9 |    745.7 / 862.0 / 94.1 |              190.7 |  785.9 / 1042.0 / 109.0 |   966.5 / 1739.2 / 106.7 |
| super_admin | repeat |   359.2 / 414.7 / 51.5 |    309.2 / 438.8 / 56.3 |              -34.0 |    621.9 / 694.3 / 57.9 |    540.7 / 1269.2 / 71.6 |

## Work and transfer

Values are baseline → candidate p50 sums across the steps of one lap. The zero-byte column counts candidate transitions with zero internal JS/CSS bytes.

| Role        | Lap    |     Script ms | Style/layout ms | API waterfall ms |   API calls | Internal bytes | Zero-byte steps |
| ----------- | ------ | ------------: | --------------: | ---------------: | ----------: | -------------: | --------------: |
| developer   | first  | 167.8 → 174.3 |   418.4 → 462.4 |    188.3 → 142.8 |   3.0 → 3.0 | 0.0 → 270876.0 |           10/30 |
| developer   | repeat |   87.9 → 82.1 |   100.4 → 113.6 |    187.2 → 129.3 |   3.0 → 3.0 |      0.0 → 0.0 |           30/30 |
| recruiter   | first  | 279.2 → 286.4 |   310.9 → 348.3 |    618.9 → 590.4 |   4.0 → 3.0 | 0.0 → 123496.0 |           10/40 |
| recruiter   | repeat | 201.4 → 198.5 |   197.1 → 201.4 |    642.0 → 525.0 |   4.0 → 3.0 |      0.0 → 0.0 |           40/40 |
| admin       | first  | 366.7 → 308.5 |   375.7 → 420.6 |   1078.3 → 977.2 | 21.0 → 18.0 | 0.0 → 344324.0 |           10/50 |
| admin       | repeat | 256.1 → 226.8 |   253.3 → 260.7 |   1037.1 → 861.9 | 20.0 → 17.0 |      0.0 → 0.0 |           50/50 |
| super_admin | first  | 378.5 → 415.3 |   352.4 → 372.0 |    413.4 → 371.9 | 13.0 → 11.0 | 0.0 → 299146.0 |           10/60 |
| super_admin | repeat | 246.3 → 218.9 |   181.2 → 199.9 |    400.9 → 339.5 |  13.0 → 9.0 |      0.0 → 0.0 |           60/60 |

The candidate recorded 180 of 180 zero-byte repeated steps. The run recorded 0 page exceptions and 0 recorded CDN retry events. Full observations, document timings, frame timings, renderer counters and waterfalls are retained in WARM-SAMPLES.json.

The initial bundle rebuilt at 467,212 B raw and 135,199 B gzip with zero budget warnings. The prior 34/34 cold improvement measurements remain in P1.8G.1. This run measured warm navigation on the updated source.

## Interpretation

The first lap reproduces a paired browser-frame cost of 89 to 203 ms per journey. The candidate transfers 123 to 344 kB of additional internal assets per first lap. On repeat laps every route transfers zero additional internal assets and the median paired costs narrow to +16.7 ms Developer and +16.8 ms Recruiter, with improvements of 58.0 ms Admin and 34.0 ms Super Admin. This supports lazy first visits as a substantial contributor. The small repeat increases sit within the observed sample dispersion.

Recruiter Profile is the largest Recruiter first-lap contributor at +111.3 ms paired frame time and 34,160 B of added assets. Its API waterfall shortened by 83.0 ms and script and style/layout counters fell, so an API regression is unsupported. Super Admin Organizations accounts for +101.1 ms paired frame time, with 64,143 B of assets and +33.9 ms script and +47.5 ms style/layout. Its API waterfall changed by +2.9 ms. Admin Dashboard records +26.6 ms host time while its browser frame improves 3.7 ms, showing why the host proxy alone can overstate a visible delay.

The first-visit Admin frame p95 rose from 949.2 to 1,358.2 ms and the Super Admin repeat p95 rose from 414.7 to 438.8 ms while the repeat median improved. These are descriptive tails from ten samples. This run did not isolate all guard, service initialization, renderer scheduling and third-party font contributions. The remaining material first-visit tail is the reason for conditional acceptance. No speculative preloading or other optimization was introduced.

Production qualification remains separate. This loopback comparison does not cover WAN latency, CDN caching and font behavior, TLS and compression, production data scale or live Redis and AI providers.
