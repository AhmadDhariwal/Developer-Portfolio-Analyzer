# DPA P1.8G.3 — Implementation Report

## Architectural Constraints Preserved

- **Initial Bundle Unchanged:** `467,212 B` raw (`0.47 MB`) / `135,187 B` gzip (`0` over-budget stylesheets, `0` CLI budget warnings, unchanged `frontend/angular.json`).
- **Lazy-Loading Boundaries Intact:** `WorkspaceRoutePreloaderService` uses `@Injectable({ providedIn: 'root' })` and is imported exclusively from the four lazy role dashboard components, adding `0 B` to the initial bundle.
- **Role & Tenant Isolation:** Only static ES-module chunks belonging to the authenticated user's normalized role (`admin`, `super_admin`, `recruiter`, `developer`) are ever eligible for preloading; zero API data is pre-fetched, zero cross-role imports execute, and pending schedules cancel immediately on teardown, logout, or role transition.

## Code Changes

1. **Created `frontend/src/app/core/services/workspace-route-preloader.service.ts`**
   - Defines explicit role-to-chunk-loader `ReadonlyMap<WorkspaceRole, readonly ChunkLoader[]>` mapping only core sibling components:
     - `admin`: `OrganizationOverviewComponent`, `OrganizationSettingsComponent`, `AdminRecruitersPageComponent`, `AdminPerformanceComponent`
     - `super_admin`: `SaOrganizationsComponent`, `SaAdminsComponent`, `SaRecruitersComponent`, `SaAnalyticsComponent`, `SaSystemHealthComponent`
     - `recruiter`: `JobsComponent`, `RecruiterProfileComponent`, `RecruiterAnalyticsComponent`
     - `developer`: `JobsComponent`, `NotificationsComponent`
   - Normalizes legacy aliases via `normalizeWorkspaceRole` (`user`/`guest` -> `developer`, `super-admin`/`superadmin` -> `super_admin`).
   - Enforces `AuthService.isLoggedIn()` and exact normalized role match before scheduling and again before executing module imports.
   - Schedules via `requestAnimationFrame` + `setTimeout(..., 0)` so initial dashboard paint (`meaningfulReady`, `FCP`, `LCP`) completes uncontended before background `import()` settles modules cleanly (`Promise.allSettled(...catch(() => undefined))`).
   - Subscribes to `AuthService.currentUser$` (via `takeUntilDestroyed`) to cancel active timers and clear role state on logout or role switch, and returns an idempotent teardown callback.

2. **Created `frontend/src/app/core/services/workspace-route-preloader.service.spec.ts`**
   - Added 6 Vitest unit tests covering role normalization, strict role isolation, idempotency, teardown cancellation, logout/role-switch cancellation, error resilience, and unauthenticated/missing `AuthService` safety.

3. **Removed Unused External Font Stylesheet (`frontend/src/index.html`)**
   - Removed the unused `https://cdn.jsdelivr.net/npm/@mdi/font@7.2.96/css/materialdesignicons.min.css` `<link>` and `<noscript>` block (verified `0` rendered `.mdi` font consumers in `frontend/src`).

4. **Wired Role-Scoped Post-Ready Scheduling into All Four Lazy Role Dashboards**
   - `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.ts`: triggers `scheduleForRole('admin')` after initial dashboard load (`next`), cancels on `resetDashboardContext()` and `ngOnDestroy()`.
   - `frontend/src/app/features/super-admin/dashboard/super-admin-dashboard.component.ts`: triggers `scheduleForRole('super_admin')` after `dataReady = true`, cancels on `ngOnDestroy()`.
   - `frontend/src/app/features/recruiter/pages/recruiter-dashboard/recruiter-dashboard.component.ts`: triggers `scheduleForRole('recruiter')` after dashboard flags settle, registers cleanup on `DestroyRef.onDestroy`.
   - `frontend/src/app/features/developer/pages/dashboard/dashboard.component.ts`: triggers `scheduleForRole('developer')` after `applyDashboardSummary`, cancels on `ngOnDestroy()`.

5. **Extended Performance Harness (`backend/src/scripts/verifyFrontendPerformanceP18G1.cjs`)**
   - Added `p50`/`p95` quantile statistics, `--control-third-party` (CDP `Network.setBlockedURLs`), `--warm-only`, `--warm-details`, `--role-pairs`, `--roles`, asset `cacheStatus`, LCP/longtask observers, CDP renderer counters (`diffRendererCounters`), and entry/first-lap/repeat-lap/step summaries.
