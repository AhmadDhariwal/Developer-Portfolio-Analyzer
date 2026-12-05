# P1.8G final acceptance

**Verdict: CONDITIONAL PASS**

The architecture, request-count, bundle and functional gates passed on `fix/architect-1` at `f388b0aa52192e0477f3f7a413f0a1fa74982256` with the working-tree changes listed in [the source inventory](FILE-INVENTORY.json). Cold ready-time performance on Developer Jobs and the Recruiter dashboard remains open.

| Gate | Final evidence |
| --- | --- |
| Initial production bundle and budgets | 4,193,342 → 459,868 bytes raw (−89.03%) and 865,007 → 132,903 bytes gzip (−84.64%). All three budget warnings resolved with the original thresholds. |
| Lazy route transfer | Cold JS/CSS transfer fell 75.07–83.94% across six workloads. Cumulative JS/CSS transfer fell 66.52–77.30% across all four role journeys. |
| Request counts and sequencing | Warm calls fell Developer 11→9, Recruiter 10→9, Admin 29→26 and Super Admin 16→14. The Admin Dashboard API waterfall fell 628.85→491.65 ms. Developer teams dropped from three GETs to one on cold entry. |
| Super Admin cold route | After removing the sequential route-config fetch, ready time was 1,886.90 ms against 1,927.30 ms at baseline. The earlier split candidate took 3,243.15 ms in the controlled capture. |
| Functional and session parity | 35 separate fresh-context Chrome checks passed on the final build, including 17 deep links and new-document refreshes, 15 responsive combinations, Light/Dark/System, cross-role denial, actual same-tab logout and role/tenant changes, and the delayed Admin response race. The targeted tests cover the three stale-response regressions. |
| Git and project boundaries | All 55 pre-existing staged G07 entries and all 28 P1.8F1 paths were preserved. The review changed frontend code, the disposable verification harness and the G07 evidence. Production API contracts, dependencies and budget settings were preserved. |

The final two-sample cold medians rose on Developer Jobs (1,932.95→3,338.45 ms) and Recruiter dashboard (2,443.50→4,213.05 ms). Their API waterfalls were also longer. The byte and request-count wins reproduced across the independent captures. The current evidence supports those wins and the functional fixes, while cold latency parity for these two surfaces remains unverified. The four warm journeys used a single sample each and the test environment was a loopback Windows fixture.

[Bundle analysis](BUNDLE-ANALYSIS.md) · [Performance evidence](PERFORMANCE-EVIDENCE.md) · [Test evidence](TEST-EVIDENCE.md) · [Git preservation](GIT-PRESERVATION-REPORT.md)
