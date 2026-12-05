# DPA P1.8G.1 — Root-Cause Analysis

## Executive Summary

Controlled alternating (`ABBA`) headless Edge/CDP benchmarks comparing the pre-P1.8G baseline (`f388b0aa52192e0477f3f7a413f0a1fa74982256`, initial bundle `4.19 MB`) against the P1.8G candidate (`a692f4cfbf8ecbeb05561d673b05a6e9a0e98e77`, initial bundle `459.87 kB`) decomposed the apparent P1.8G cold-load regressions (`+72.71%` on `/app/jobs` and `+72.42%` on `/app/recruiter`) into **two harness/measurement distortions** and **three concrete frontend bottlenecks**:

1. **Harness Measurement Distortion (`500 ms` artificial pad + optional API drain + 2-sample non-alternating live CDN variance):**
   - `verifyFrontendPerformanceP18G.cjs` added an unconditional `await delay(500)` inside `waitForSettledUi()`, required `document.readyState === 'complete'` (waiting on external font/icon CSS downloads), drained non-critical navbar APIs (`/api/tenant/organizations`, `/api/tenant/organizations/:id/teams`, `/api/notifications`, `/api/recruiter-hub/profile`) before recording `readyMs`, and ran only 2 non-alternating samples per route.
   - Under controlled 4-pair `ABBA` runs measuring `meaningfulReadyMs` (primary user-visible DOM readiness without the `500 ms` artificial pad) in `diagnose-comparison.json`:
     - `/app/dashboard`: `960.35 -> 912.75 ms` (`-4.96%`, faster)
     - `/app/admin/dashboard`: `1,245.0 -> 1,242.45 ms` (`-0.20%`, parity)
     - `/super-admin/dashboard`: `1,259.4 -> 1,128.6 ms` (`-10.39%`, faster)
     - `/p/p18g-dev`: `979.25 -> 902.15 ms` (`-7.87%`, faster)
     - `/app/jobs`: shrank from `+72.71%` (`+1,405.5 ms`) to `+9.24%` (`1,489.25 -> 1,626.8 ms` median, while mean already improved `1,641.6 -> 1,616.78 ms`, paired deltas `[-178.0, +231.7, -338.9, +185.9] ms`).
     - `/app/recruiter`: shrank from `+72.42%` (`+1,769.6 ms`) to `+5.87%` (`1,068.75 -> 1,131.5 ms`, paired deltas `[+91.3, +104.6, +12.1, +56.9] ms` — still consistently slower on 4/4 pairs).

2. **Confirmed Root Cause 1 — Synchronous External Render-Blocking Stylesheets (`frontend/src/index.html`):**
   - Three external `<link rel="stylesheet">` tags (Google Fonts typography family CSS, Google Material Symbols Outlined CSS, and jsDelivr `@mdi/font` CSS) were synchronous in `<head>`, whereas Angular's Beasties CSS inliner only rewrote local `styles-*.css` to `media="print" onload="this.media='all'"`.
   - Under HTML5 module script scheduling rules, Chrome/Edge blocks `<script type="module" src="main-*.js">` execution until all preceding non-media-conditional `<link rel="stylesheet">` requests complete.
   - CDP asset waterfalls on `diagnose-comparison.json` captured external CSS finishing at `530–556 ms` while local `main-*.js` + initial chunks had already completed by `240–273 ms` — stalling lazy chunk fetching until `585–671 ms` (`~300–400 ms` idle gap). Earlier diagnostic probes (`task-978`) also caught `fonts.googleapis.com` taking `4,355–4,464 ms` and `cdn.jsdelivr.net` stalling past `35,030 ms` while `<app-root></app-root>` remained empty at `readyState: "interactive"` with `api: []`.

3. **Confirmed Root Cause 2 — Sequential Route-Config Waterfall on `/app/recruiter` (`app.routes.ts` & `recruiter-hub-routing.module.ts`):**
   - Unlike `SUPER_ADMIN_ROUTES`, `/app/recruiter` used `loadChildren: () => import('./features/recruiter/recruiter-hub-routing.module').then(m => m.RECRUITER_ROUTES)` under `MainLayout`.
   - CDP asset waterfalls (`diagnose-comparison.json`) proved a 4-wave sequential chain before API dispatch:
     1. `t = 604.6 ms`: `chunk-PROINWR4.js` (`recruiter-hub-routing.module.ts`, `1,982 B`).
     2. `t = 611.8–627.4 ms`: 6 statically imported service chunks (`RecruiterHubService`, `CandidateService`, `RecruiterJobService`, `RecruiterMatchService`, `RecruiterProfileCacheService`, `ApiService`).
     3. `t = 640.9–651.5 ms`: `MainLayout` (`chunk-NOULZHVT.js`) + `RecruiterDashboardComponent` (`chunk-63NMPAC5.js`) finally begin fetching (`+36 ms` wasted).
     4. `t = 654.6–689.6 ms`: sub-chunks (`chart.js`, components, forms).
   - This delayed `medianFirstApiStartMs` on `/app/recruiter` from `655.0 ms` (baseline) to `727.8 ms` (`+72.8 ms`), directly accounting for the `+62.8 ms` cold-load gap across all 4 diagnostic pairs.

4. **Confirmed Root Cause 3 — Unsolicited External GitHub Fetch & Eager `InternalJobsComponent` in `/app/jobs` (`navbar.component.ts`, `jobs.component.html`):**
   - `Navbar.syncUserState()` eagerly fired `GET https://api.github.com/users/<handle>/repos?per_page=100&sort=updated` (`~376 ms`, HTTP 404 on fixture user) at `781.4 ms` *before* `/api/jobs` (`834.2 ms`), even though repository/skill suggestions are only consumed inside Navbar search (`runSearch()`).
   - `JobsComponent` (`210.17 kB`) eagerly imported `InternalJobsComponent` and `chunk-F6MSTVSD.js` (`34,077 B` containing `submitted-portfolio.component.ts` and `application-timeline.component.ts`), forcing the default Discover tab on `/app/jobs` to download and parse internal-application UI code upfront.

5. **Backend Latency & Duplicate Requests Ruled Out:**
   - Express/MongoDB endpoint durations on `/app/jobs` (`78.4 ms`) and `/api/recruiter-hub/analytics/dashboard` (`152.8–277.9 ms`) showed no backend regression. P1.8G already eliminated the baseline's 3x duplicate `GET /api/tenant/organizations/:id/teams` call on `/app/jobs` and `/app/dashboard` (`apiCount: 7 -> 5` and `8 -> 6`).

6. **Warm Navigation Trade-Off:**
   - Multi-step warm journeys showed `+93 ms` to `+204 ms` total across 3–6 route transitions exclusively on first-time visits to previously unloaded lazy feature chunks (`22–177 kB` per destination) plus async font settlement, while reducing total API calls (`11 -> 9` Developer, `10 -> 9` Recruiter, `29 -> 26` Admin, `16 -> 14` Super Admin) and cutting total transferred JS/CSS bytes by `68%–77%`. No redundant warm API calls or blocking initialization remained.
