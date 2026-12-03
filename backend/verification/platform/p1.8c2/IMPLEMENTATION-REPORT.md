# P1.8C2 database and API optimization

G04 targets the two Recruiter Hub reporting routes. The post-C1 benchmark identified the Dashboard's match and shortlist histories as the dominant transfer and application materialization cost. At high volume the legacy Dashboard fetched 3,840 match rows and 1,280 shortlist rows to produce five recent matches and up to six pending follow-ups. Canonical reporting then scanned the matches again for totals. Job reads included fields unused by these routes.

- Dashboard match aggregation now returns the exact all-history match totals, the complete UTC daily series, and at most five projected recent match rows. The standalone Analytics route still needs exact matched-skill highlights and reads only the fields that its response uses.
- Both routes read at most six complete candidate follow-up rows. They retain the pre-visibility selection window and hydrate candidates through the existing service after selection.
- Both routes project job fields and reuse the same scoped jobs and matches for canonical totals. Existing application, shortlist and analysis reporting keeps its C1 data sources.
- The Dashboard skips computation of Analytics-only highlights. The authenticated candidate population read, tenant checks, activity DTO construction, transaction boundaries and legacy API fields continue to use the existing services.

The first matched comparison used three timed runs at each volume and verified exact DTO equality for both changed routes. A second matched comparison verified the result and measured process memory, MongoDB transaction starts, Admin Performance and Super Admin Analytics. All profiles use loopback Express, disposable MongoDB, current application routers and B2-style warmups, concurrency and percentile calculation. Redis and provider connections are disabled.

| High-volume route   | Median p50 before → after | Median p95 before → after | Requests/s before → after | MongoDB commands/request before → after |
| ------------------- | ------------------------: | ------------------------: | ------------------------: | --------------------------------------: |
| Recruiter Dashboard |            4,039 → 798 ms |            4,432 → 889 ms |              2.97 → 14.72 |                           49.02 → 45.00 |
| Recruiter Analytics |          3,710 → 2,041 ms |          4,306 → 2,295 ms |               3.18 → 5.76 |                           37.02 → 34.00 |

All timed requests on both optimized routes returned 200. The Dashboard diagnostic transferred 10.70 MB before and 0.17 MB after. Standalone Analytics dropped from 10.69 MB to 1.05 MB. Dashboard process-wide sampled peak RSS fell from 664 to 497 MiB in the second comparison. Standalone Analytics sampled peak RSS rose from 698 to 719 MiB and peak heap from 335 to 439 MiB. The harness samples a shared client/API process across sequential trials, so only BSON transfer reductions are attributed directly to query materialization.

High-load Dashboard and Analytics recorded one candidate snapshot transaction per request before and after. One optimized normal Dashboard run recorded seven additional transaction starts and seven aborts. It still returned 32 successful HTTP responses. The remaining optimized runs did not show this pattern, and the fixture does not establish the trigger.

The optimized recency order uses the stored update time with the existing fallback to creation time. Equal recency in the bounded database widgets is explicitly ordered by stored update time and then row ID. Legacy in-memory selection inherited the database's unspecified encounter order for otherwise equal timestamps.

No API, dependency, schema, index or cache-policy changes were made. Developer Summary and the Admin and Super Admin role dashboards retain the same command counts and materialization. Admin Performance and Super Admin Analytics still issue 39 and 46 commands per high-load request, respectively. Their median p95 was approximately 0.79 and 0.74 seconds after the Recruiter changes. The remaining cost is distributed across evidence hydration and deliberately distinct reporting windows and groupings. A future optimization would need isolated command timings, representative production cardinalities and exact cohort comparisons.

The upgraded Dashboard stayed below the B2.1 local 1.6-second watch threshold in all six optimized high-load trials. P1.8D cache optimization is therefore not justified by this evidence. Standalone Analytics still processes the exact candidate population and projected match history. A cache decision would need sustained residual load and an approved freshness model for the measured route. Production tail latency and cache benefit were not measured here.

[Query optimization matrix](./QUERY-OPTIMIZATION-MATRIX.md) · [Reproduction guide](./REPRODUCE.md)
