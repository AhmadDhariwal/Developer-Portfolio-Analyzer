# P1.8G Request Optimization Matrix

## In-flight requests across scope changes

| Surface | Scope boundary | Request behavior |
| --- | --- | --- |
| Recruiter profile and navbar | Account, role, session revision, organization and cache invalidation | Current readers still share one GET. A pending GET cannot repopulate the cache after a save. Account changes fence both GET and PATCH results. |
| Admin organization | Authenticated session and current tenant epoch | The current guard response can save one governance fetch. Delayed responses from a prior epoch cannot authorize navigation or seed the store. Equal versions across tenants cannot produce a mixed snapshot. |
| Super Admin directory | Authenticated session and directory invalidation | Concurrent option requests still coalesce. Pre-mutation and previous-account results are discarded. |
| Super Admin route entry | Authentication and Super Admin guards | Route metadata is available at bootstrap. The shell and selected page can load in parallel, while unrelated Super Admin pages stay lazy. |

All optimizations reuse existing services, `AuthService`/`TenantContextService` state boundaries, RxJS cancellation, and `FrontendCacheInvalidationService`. No API endpoints, payloads, permissions, or security guards were weakened.

---

## 1. Eliminated Duplicate & Unnecessary Requests

| Role / Surface | Endpoint / Call | Baseline Pattern | Optimized Pattern | Verification & Isolation Preserved |
| --- | --- | --- | --- | --- |
| **Developer** (`/app/dashboard`, `/app/jobs`, warm switches) | `GET /api/tenant/organizations/:id/teams` | Called **3x** per cold boot (`ngOnInit` `tenantContext.state$`, `loadOrganizations()` `syncOrganization`, and trailing `loadTeams`) | Called **1x** per organization (`loadedTeamsOrgId` + `teamsRequest` cancellation in `Navbar`) | Cleared on logout, org deselection, and `error`; `navbar.component.spec.ts` asserts `getTeams` called once |
| **Recruiter** (`Navbar` + `/app/recruiter/profile`) | `GET /api/recruiter-hub/profile` | Called **2x** across `Navbar.loadRecruiterTeams()` and `RecruiterProfileComponent` (`2x` across warm journey) | Shared via identity-scoped 60s TTL + in-flight `RecruiterProfileCacheService`; `updateProfile()` primes cache (`1 -> 0` extra API on warm `/app/recruiter/profile`) | Registered with `FrontendCacheInvalidationService` (`'recruiter-profile'`), cleared on `AuthService.currentUser$` identity change; verified in `navbar.component.spec.ts` & `recruiter-hub.service.spec.ts` |
| **Admin** (`/app/admin/organization`, `/app/admin/organization/settings`) | `GET /api/admin-console/governance` | Called **2x per route load** (`organizationAdminGuard` check + `OrganizationConfigurationStore.load()`) | Guard still enforces server `getGovernance()`, seeds verified payload (`'version' in result`, max age 5s, same epoch, single-consume) into `OrganizationConfigurationStore`, and `load()` coalesces concurrent subscribers | Guard authority never weakened (always verifies live server in guard; 403 still redirects); epoch bump + `save()`/`saveDashboard()` invalidate seed; verified in `admin-routing.module.spec.ts` |
| **Admin** (`/app/admin/recruiters`) | `GET /api/admin/overview` | Called on entry just to discover `organizationId` before `loadTeams()` | Skipped when `organizationId` is already present in `TenantContextService` or `AuthService`; `loadTeams()` starts immediately alongside `loadAll()` | Falls back to `getOverview()` when `organizationId` is not yet hydrated; adds `DestroyRef` & subscription cancellation |
| **Super Admin** (`/super-admin/admins`, `/recruiters`, `/analytics`) | `GET /api/super-admin/organizations` | Called **3x** across `admins -> recruiters -> analytics` (`getOrganizationOptions()` in Admins/Recruiters + uncached `getOrganizations({page:'1',limit:'100'})` in `SaAnalyticsComponent`) | `SuperAdminService.getOrganizationOptions()` & `getTeamOptions()` share identity-scoped 60s + in-flight cache; `SaAnalyticsComponent` uses `getOrganizationOptions()` (`16 -> 14` warm Super Admin API calls) | Bounded directory table pagination `getOrganizations(params)` / `getTeams(params)` remain uncached; invalidated on `suspendOrganization`, `activateOrganization`, `assignTeamToRecruiter`, `removeRecruiterTeam`, and auth change; verified in `super-admin-performance.spec.ts` |

---

## 2. Waterfall & Request Sequencing Improvements

| Surface | Baseline Sequencing | Optimized Sequencing | Measured Improvement |
| --- | --- | --- | --- |
| **Admin Dashboard** (`/app/admin/dashboard`) | `forkJoin({ overview, preferences, recruiters, developers })` waited on slower `/developers` before calling `loadPerformance()` (`apiWaterfallSpanMs: 1250.85 ms`) | `getDevelopers` runs independently; `preferences -> fetchPerformance()` starts immediately alongside `overview` + `recruiters` (and all 4 run concurrently once `configApplied` is `true`) | Cold waterfall span `-21.19%` (`1250.85 -> 985.85 ms`); cold ready `-18.40%` (`4573.45 -> 3731.95 ms`); delayed 7d vs 90d race test passed |
| **Developer Dashboard** (`/app/dashboard`) | `getDashboardSummary` completed before calling `getDashboardIntegrationAnalytics(7)` (`apiWaterfallSpanMs: 2247.15 ms`) | `loadIntegrationAnalytics(cycle, true)` launches immediately in parallel with `getDashboardSummary` without touching `frontendCache.set()` on `forceRefresh=true` cycles | Cold waterfall span `-74.73%` (`2247.15 -> 567.95 ms`); cold ready `-16.37%`; `dashboard-request-lifecycle.spec.ts` 13/13 pass |
| **Recruiter / Direct Applications / Super Admin** | Multiple components subscribed without unsubscribing superseded requests (`RecruiterDashboard`, `RecruiterProfile`, `JobApplicantsComponent`, `SaAnalytics`, `SuperAdminDashboard`) | Active `Subscription` cancellation + `takeUntilDestroyed(DestroyRef)`; `JobApplicantsComponent.ngOnChanges` ignores unrelated input changes | Stale responses discarded across fast navigation and input churn |

---

## 3. Change Detection & Derived State Efficiency

| Component | Baseline Overhead | Optimization | Verification |
| --- | --- | --- | --- |
| `JobsComponent` (`/app/jobs`) | Unconditional 1s `setInterval` called `this.cdr.markForCheck()` continuously even when no rate-limit cooldown existed | Guards `markForCheck()` behind `active \|\| this.wasCoolingDown` using `Math.max(retryAt, hiddenRetryAt, actions.retryAt)` | Eliminates idle 1 Hz CD cycles while preserving `Retry-After` countdown parity (`jobs.component.spec.ts` 7/7 pass) |
| `AdminDashboardPageComponent` | Template getters recomputed `.sort()`, `.slice()`, `.map()`, `.reduce()` on every change-detection pass | Backed `performance` / `developers` setters trigger `rebuildPerformanceDerived()`; getters return stable cached arrays | Reference equality verified in `admin-dashboard.component.spec.ts` |
| `SuperAdminDashboardComponent` | `metricCards`, `performanceCards`, `comparisonCards`, `activityGroups` getters allocated fresh arrays & SVG sparkline strings per CD pass | Computed once in `rebuildDerivedCards()` on init and load completion; getters return memoized arrays | Reference equality & synchronous update verified in `super-admin-performance.spec.ts` & `super-admin.components.spec.ts` |
