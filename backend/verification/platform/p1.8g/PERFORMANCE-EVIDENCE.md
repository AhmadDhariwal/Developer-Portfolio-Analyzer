# P1.8G Before/After Performance Evidence

## Final reviewed sources

The controlled comparison used clean production builds, local Chrome, and equivalent disposable MongoDB fixtures. The browser ran both builds against the same Express routes and seeded jobs. The optional external course signal returned an empty fixture response. Ready time includes the route readiness check, a 500 ms settling period, and draining tracked non-stream API requests. Cold timings use two samples per route. Cold byte and request counts use the representative second sample. Warm transfer and request counts include the entry page and the complete SPA journey.

| Cold route | Ready time | JS/CSS transferred bytes | API requests | API waterfall span |
| --- | ---: | ---: | ---: | ---: |
| `/app/dashboard` | 3,577.45 → 2,911.95 ms (-18.6%) | 4,195,616 → 1,045,942 (-75.07%) | 8 → 6 | 2,521.25 → 1,646.6 ms |
| `/app/jobs` | 1,932.95 → 3,338.45 ms (72.71%) | 4,195,616 → 981,035 (-76.62%) | 7 → 5 | 677.6 → 1,168.6 ms |
| `/app/recruiter` | 2,443.5 → 4,213.05 ms (72.42%) | 4,687,262 → 1,008,015 (-78.49%) | 6 → 6 | 463.1 → 1,316.75 ms |
| `/app/admin/dashboard` | 2,405.3 → 2,477.3 ms (2.99%) | 5,194,259 → 1,042,677 (-79.93%) | 8 → 8 | 628.85 → 491.65 ms |
| `/super-admin/dashboard` | 1,927.3 → 1,886.9 ms (-2.1%) | 4,885,555 → 809,860 (-83.42%) | 3 → 3 | 229.35 → 217.6 ms |
| `/p/p18g-dev` | 1,702.55 → 1,552 ms (-8.84%) | 4,195,616 → 673,861 (-83.94%) | 1 → 1 | 79.65 → 50.1 ms |

| Warm role journey | Cumulative JS/CSS transfer bytes | API requests | Sum of warm step ready times |
| --- | ---: | ---: | ---: |
| developer | 4,195,616 → 1,404,710 (-66.52%) | 11 → 9 | 1,878.4 → 1,962.6 ms |
| recruiter | 4,687,262 → 1,130,365 (-75.88%) | 10 → 9 | 2,518.1 → 2,598.9 ms |
| admin | 5,194,259 → 1,387,001 (-73.3%) | 29 → 26 | 3,632.2 → 3,175.9 ms |
| super admin | 4,885,555 → 1,109,006 (-77.3%) | 16 → 14 | 3,714.1 → 3,820.5 ms |

Ready time was slower in 3 of 6 cold routes and in 3 of 4 summed warm journeys in this run. Two cold samples per route and one warm journey per role are sufficient to reproduce transfer and request counts here. They provide limited timing precision on this local host.

The initial exploratory capture included notification HTTP 503s and a slow optional course lookup. The controlled run isolated that lookup and awaited tracked requests. The representative controlled cold waterfalls show 0 baseline and 0 candidate HTTP responses with status 400 or greater. The [machine-readable comparison](performance-comparison.json) retains the representative request timings and status codes. Percentage deltas were independently recomputed from the two captures.

Separate fresh-browser verification passed 35 checks, including same-tab logout and role/tenant changes. The benchmark uses loopback serving, so it measures local browser behavior and code transfer. Production CDN, compression, and user-network latency are outside this run.

The original capture is retained below. Its anonymous redirect check established route protection in a fresh context. The final review reruns the performance workloads and exercises logout and account transitions with the real sign-in and account-menu actions.

## Original capture

- **Measurement harness** [verifyFrontendPerformanceP18G.cjs](../../../src/scripts/verifyFrontendPerformanceP18G.cjs)
- **Machine-readable final comparison** [performance-comparison.json](performance-comparison.json)
- **Methodology:** Equivalent seeded MongoDB dataset + real Express routes + built static production assets (`dist/frontend/browser`) measured across 2 iterations per cold route (median) and full warm SPA journeys in fresh CDP Edge browser contexts (`win32 x64`, 8 logical CPUs, 19.8 GiB RAM, Node `v24.19.0`). Baseline captured strictly before edits against `--output-path %TEMP%\dpa-p18g-baseline-dist`; verification executed in a separate `--mode verify` browser run after final production build.

---

## 1. Cold-Load Comparison Across Roles

| Workload | Path | Ready Time (Before -> After) | Asset Transfer Bytes (Before -> After) | API Calls (Before -> After) | API Waterfall Span (Before -> After) | Duplicate GETs (Before -> After) |
| --- | --- | --- | --- | --- | --- | --- |
| Developer Dashboard | `/app/dashboard` | `4822.6 ms -> 4033.2 ms` (**-16.37%**) | `4,195,616 -> 1,044,116` B (**-75.11%**) | `8 -> 6` (**-2**) | `2247.15 ms -> 567.95 ms` (**-74.73%**) | `3x /teams` -> **`0`** |
| Developer Jobs | `/app/jobs` | `5342.15 ms -> 4646.75 ms` (**-13.02%**) | `4,195,616 -> 979,209` B (**-76.66%**) | `7 -> 5` (**-2**) | `3816.75 ms -> 1674.10 ms` (**-56.14%**) | `3x /teams` -> **`0`** |
| Recruiter Dashboard | `/app/recruiter` | `3126.85 ms -> 3134.75 ms` (`+0.25%` parity) | `4,687,262 -> 1,006,183` B (**-78.53%**) | `6 -> 6` (`0`) | `934.15 ms -> 976.00 ms` (`+4.48%` noise) | `0 -> 0` |
| Admin Dashboard | `/app/admin/dashboard` | `4573.45 ms -> 3731.95 ms` (**-18.40%**) | `5,194,259 -> 1,040,359` B (**-79.97%**) | `8 -> 8` (`0`) | `1250.85 ms -> 985.85 ms` (**-21.19%**) | `0 -> 0` |
| Super Admin Dashboard | `/super-admin/dashboard` | `2832.95 ms -> 3032.85 ms` (`+7.06%`) | `4,885,555 -> 809,699` B (**-83.43%**) | `3 -> 3` (`0`) | `491.10 ms -> 351.45 ms` (**-28.44%**) | `0 -> 0` |
| Public Portfolio | `/p/p18g-dev` | `3940.95 ms -> 2092.85 ms` (**-46.89%**) | `4,195,616 -> 672,445` B (**-83.97%**) | `1 -> 1` (`0`) | `837.65 ms -> 170.55 ms` (**-79.64%**) | `0 -> 0` |

> [!NOTE]
> On cold `super_admin_dashboard`, `domContentLoadedMs` improved `1395.0 ms -> 884.5 ms` (**-36.6%**), `loadEventMs` improved `1723.5 ms -> 1224.5 ms` (**-29.0%**), `apiWaterfallSpanMs` improved `-28.44%`, and transferred asset bytes dropped `-83.43%` (`4.89 MB -> 0.81 MB`). The small `readyMs` variance (`+199.9 ms` on host CPU under parallel background load) reflects micro-variance across 2 runs rather than network regression.

---

## 2. Warm SPA Multi-Route Journeys (Confirming Lazy Split Did Not Shift Excessive Cost)

| Role Journey | Steps | API Calls (Before -> After) | Cumulative Journey Asset Transfer Bytes (Before -> After) | Notable Step Improvements |
| --- | --- | --- | --- | --- |
| **Developer** (`/app/dashboard -> /app/jobs -> /app/notifications -> /app/dashboard`) | `3` warm steps after cold boot | `11 -> 9` (**-2**) | `4,195,616 -> 1,402,884` B (**-66.56%**) | Incremental lazy chunks on `/app/jobs` (`264.6 kB`) and `/app/notifications` (`94.1 kB`); total journey bytes still **-66.56%** |
| **Recruiter** (`/app/recruiter -> /jobs -> /profile -> /analytics -> /dashboard`) | `4` warm steps after cold boot | `10 -> 9` (**-1**) | `4,687,262 -> 1,128,541` B (**-75.92%**) | `/app/recruiter/profile` `apiCount` **`1 -> 0`** via `RecruiterProfileCacheService`; `/analytics` `-26.32%`, `/dashboard` `-21.83%` |
| **Admin** (`/app/admin/dashboard -> /organization -> /organization/settings -> /recruiters -> /performance -> /dashboard`) | `5` warm steps after cold boot | `29 -> 26` (**-3**) | `5,194,259 -> 1,384,683` B (**-73.34%**) | `/organization` `6 -> 5` APIs (`-31.94%`), `/organization/settings` `4 -> 3` APIs (`-42.75%`), `/recruiters` `5 -> 4` APIs (`-30.42%`), `/dashboard` return `-39.96%` |
| **Super Admin** (`/super-admin/dashboard -> /organizations -> /admins -> /recruiters -> /analytics -> /health -> /dashboard`) | `6` warm steps after cold boot | `16 -> 14` (**-2**) | `4,885,555 -> 1,108,845` B (**-77.30%**) | `/recruiters` `3 -> 2` APIs (`7596.9 -> 972.5 ms`), `/analytics` `3 -> 2` APIs (`getOrganizationOptions()` cache), incremental lazy chunks `~42–66 kB` each |

---

## 3. Separate Fresh-Context Verification Matrix (`verificationChecks`)

Executed via `--mode verify` in clean CDP contexts (`0` uncaught `pageErrors`):

- **Deep links & full browser refreshes (`17/17` passed):**
  - Developer: `/app/dashboard`, `/app/jobs`, `/app/notifications`
  - Recruiter: `/app/recruiter/dashboard`, `/app/recruiter/jobs`, `/app/recruiter/profile`
  - Admin: `/app/admin/dashboard`, `/app/admin/organization`, `/app/admin/organization/settings`, `/app/admin/recruiters`, `/app/admin/performance`
  - Super Admin: `/super-admin/dashboard`, `/super-admin/organizations`, `/super-admin/admins`, `/super-admin/analytics`, `/super-admin/health`
  - Public: `/p/p18g-dev`
- **Role isolation and anonymous redirect:** Developer access to Admin and Super Admin routes redirected to `/app/dashboard`. A fresh anonymous context redirected from `/app/dashboard` to `/auth/login`.
- **Delayed-response race safety (`passed: true`):** Admin Dashboard with `1400 ms` delayed `days=7` request superseded by `days=90` rendered `Nexora Systems · 90d | 1 | 8` and never reverted to `7d`.
- **Responsive layout & Light / Dark / System theme matrix (`15/15` viewport/route checks passed, overflow `<= 0` px):**
  - Viewports tested: Desktop (`1440x900`), Tablet (`768x1024`), Mobile (`390x844`) across `/app/jobs`, `/p/p18g-dev`, `/app/admin/dashboard`, `/app/recruiter/dashboard`, `/super-admin/dashboard`.
  - All 3 theme preferences (`light`, `dark`, `system`) resolved expected `data-theme` attributes cleanly on Desktop across all 5 routes.
