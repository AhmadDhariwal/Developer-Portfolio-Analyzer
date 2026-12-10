# DPA P1.8G.1 — Performance Evidence

## Methodology & Controls

- **Equivalent Builds Compared:**
  - **Before (`f388b0aa`):** Extracted cleanly via `git archive` into a temporary directory outside tracked repo files, linked read-only to the same `node_modules`, built with `ng build --configuration production --stats-json`.
  - **After (final P1.8G.1 candidate on `fix/architect-1`):** Built in `frontend/dist/frontend` with `ng build --configuration production --stats-json`.
- **Execution Protocol:** Both static bundles served on loopback (`127.0.0.1`) against the **same disposable MongoDB instance and Express API backend** seeded once per run ([verifyFrontendPerformanceP18G1.cjs](file:///d:/Developer-Portfolio-Analyzer/backend/src/scripts/verifyFrontendPerformanceP18G1.cjs)). Every cold sample uses a fresh isolated Edge/CDP browser context (`Target.createBrowserContext`) with empty HTTP cache and `1440x900` viewport. Iterations alternate in `ABBA` order (`6` pairs for priority routes `/app/jobs`, `/app/recruiter`, `/app/recruiter/dashboard`; `4` pairs for `/app/dashboard`, `/app/admin/dashboard`, `/super-admin/dashboard`, `/p/p18g-dev`; `3` pairs per role for warm journeys).
- **Primary Metric (`meaningfulReadyMs`):** Elapsed ms from `navigationStart` to primary route content DOM visibility without artificial `500 ms` settle delays or blocking on optional navbar APIs. `settledNoPadReadyMs` additionally waits for all non-stream API requests to settle (0 ms padding).
- Raw machine-readable outputs: [diagnose-comparison.json](file:///d:/Developer-Portfolio-Analyzer/backend/verification/platform/p1.8g.1/diagnose-comparison.json) (before optimizations) and [performance-comparison.json](file:///d:/Developer-Portfolio-Analyzer/backend/verification/platform/p1.8g.1/performance-comparison.json) (after optimizations).

## Bundle Comparison (`f388b0aa` Baseline vs Final P1.8G.1 Candidate)

| Metric | Baseline (`f388b0aa`) | P1.8G (`a692f4cf`) | P1.8G.1 Final | Final vs Baseline Delta |
| --- | ---: | ---: | ---: | ---: |
| Initial Raw Bytes | 4,193,342 B (4.19 MB) | 459,868 B (0.46 MB) | 467,212 B (0.47 MB) | -3,726,130 B (-88.86%) |
| Initial Gzip Bytes | 865,010 B | 132,903 B | 135,198 B | -729,812 B (-84.37%) |
| Initial / Lazy Assets | 7 / 4 | 13 / 140 | 13 / 140 | +6 initial / +136 lazy |
| `jobs-component` Lazy Chunk | Monolithic (`main`) | 210.17 kB | 158.32 kB | -51.85 kB vs P1.8G |
| Stylesheet Warnings (> 48 kB) | 2 (`jobs` 54.4 kB, `public-portfolio` 49.97 kB) | 0 | 0 | Resolved (max 47.97 kB) |
| Initial Budget (< 4.00 MB) | Exceeded (+193.34 kB) | Compliant | Compliant | Compliant (`0` warnings) |

## Cold-Load Alternating Comparison (`ABBA`, 34 Paired Runs Total)

| Route | Pairs | Before Median (IQR) | After Median (IQR) | Delta (After - Before) | Median Paired Delta | Settled No-Pad Delta | First API Start (B -> A) | Assets / Transfer (B -> A) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `/app/jobs` (`developer_jobs`) | 6 | 1,427.6 ms (429.9) | 717.8 ms (342.9) | **-709.8 ms (-49.72%)** | -627.2 ms | -731.3 ms (-50.47%) | 892.5 -> 256.4 ms | 7 (4.20 MB) -> 25 (900.8 kB) |
| `/app/recruiter` (`recruiter_dashboard`) | 6 | 1,224.0 ms (111.9) | 702.5 ms (28.6) | **-521.5 ms (-42.61%)** | -491.3 ms | -521.5 ms (-42.61%) | 834.3 -> 254.7 ms | 9 (4.69 MB) -> 33 (1.01 MB) |
| `/app/recruiter/dashboard` (`recruiter_dashboard_direct`) | 6 | 1,212.1 ms (60.3) | 679.7 ms (28.0) | **-532.3 ms (-43.92%)** | -531.1 ms | -532.5 ms (-43.93%) | 820.0 -> 264.2 ms | 9 (4.69 MB) -> 33 (1.01 MB) |
| `/app/dashboard` (`developer_dashboard`) | 4 | 848.2 ms (12.2) | 515.9 ms (73.6) | **-332.3 ms (-39.17%)** | -332.9 ms | -310.9 ms (-32.88%) | 641.5 -> 279.5 ms | 7 (4.20 MB) -> 27 (1.05 MB) |
| `/app/admin/dashboard` (`admin_dashboard`) | 4 | 1,098.0 ms (38.8) | 806.9 ms (58.5) | **-291.1 ms (-26.51%)** | -333.9 ms | -291.1 ms (-26.51%) | 665.6 -> 288.4 ms | 9 (5.19 MB) -> 34 (1.05 MB) |
| `/super-admin/dashboard` (`super_admin_dashboard`) | 4 | 1,002.5 ms (59.7) | 571.1 ms (119.6) | **-431.5 ms (-43.04%)** | -404.7 ms | -431.4 ms (-43.03%) | 680.7 -> 242.1 ms | 8 (4.89 MB) -> 22 (817.2 kB) |
| `/p/p18g-dev` (`public_portfolio`) | 4 | 1,014.8 ms (96.7) | 517.7 ms (14.5) | **-497.1 ms (-48.99%)** | -482.8 ms | -497.2 ms (-48.99%) | 669.4 -> 209.6 ms | 7 (4.20 MB) -> 18 (681.2 kB) |

- **Consistency:** **34 of 34** individual alternating pairs completed faster on P1.8G.1 than on the baseline (`all paired deltas strictly negative`), with `0` uncaught `pageErrors`, `0` duplicate `GET` API calls (down from baseline's 3x duplicate `/api/tenant/organizations/:id/teams` on Developer routes), `0` `externalStalls`, and `0` unsolicited `api.github.com` cold requests.

## Warm Multi-Route Journey Comparison (`ABBA`, 3 Pairs Each)

| Role Journey | Steps | Before Meaningful Total | After Meaningful Total | Delta (After - Before) | Total API Calls (B -> A) | Total Transfer Bytes (B -> A) | Page Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `developer` (`/app/jobs`, `/app/notifications`, `/app/dashboard`) | 3 | 348.5 ms | 516.0 ms | +167.5 ms (+48.06%) | 11 -> 9 | 4.20 MB -> 1.32 MB | 0 |
| `recruiter` (`/app/recruiter/jobs`, `profile`, `analytics`, `dashboard`) | 4 | 510.7 ms | 681.6 ms | +170.9 ms (+33.46%) | 10 -> 9 | 4.69 MB -> 1.13 MB | 0 |
| `admin` (`organization`, `settings`, `recruiters`, `performance`, `dashboard`) | 5 | 500.7 ms | 704.5 ms | +203.8 ms (+40.70%) | 29 -> 26 | 5.19 MB -> 1.39 MB | 0 |
| `super_admin` (`organizations`, `admins`, `recruiters`, `analytics`, `health`, `dashboard`) | 6 | 668.7 ms | 761.9 ms | +93.2 ms (+13.94%) | 16 -> 14 | 4.89 MB -> 1.12 MB | 0 |

- Warm journey deltas reflect one-time on-demand lazy chunk fetches (`22–177 kB` per first visit to a sub-route, vs. baseline pre-bundling everything into the 4.19 MB cold initial bundle / monolithic feature chunks) plus minor overlap with asynchronous background font downloads. Every warm journey reduced total backend API calls and cut total asset bytes transferred by `68%–77%` with zero errors.
