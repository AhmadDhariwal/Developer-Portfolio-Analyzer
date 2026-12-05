# P1.8G Test & Validation Evidence

## Post-review Angular checks

The final `npm test -- --watch=false` run passed 64 tests in seven specs covering the Admin guard and dashboard, Recruiter service and pages, navbar, and Super Admin performance and shell. The regressions exercise a delayed Recruiter save after an account change, stale Recruiter reads after invalidation, Admin governance returning after a tenant change at the same version, and Super Admin directory results returning after a mutation or identity change. TypeScript, Prettier on all 45 G07 frontend paths, and the fixture's Node syntax check passed. The final production build passed with zero budget warnings. Vitest's browser simulation reports the existing canvas warnings, and real Chrome covered the affected pages separately.

The fresh Chrome contexts passed 35 checks. That includes 17 deep links with verified new-document refreshes, 15 viewport checks with Light/Dark/System checks on desktop, cross-role denial and anonymous redirect, and a 1,400 ms Admin response superseded by the 90-day view. The same-tab scenario signed in as Developer, logged out, signed in as an Admin, then switched to an Admin in a second organization. It verified that logout cleared token, user and organization state and that the protected deep link redirected after the final logout.

## Original evidence

- **Branch:** `fix/architect-1`
- **Base HEAD:** `a5b69181fb6299c32f2850b4f212917349d27f7b`
- **Backend Changes:** None (`0` backend runtime files modified; accepted P1.8F1 backend suites not re-run since backend API contracts and schemas were untouched).

---

## 1. Formatting, TypeScript & Script Checks

| Check | Command | Result | Scope |
| --- | --- | --- | --- |
| **Prettier** | `node frontend/node_modules/prettier/bin/prettier.cjs --config frontend/.prettierrc --check <45 paths>` | **PASS (exit 0)** | All `45` modified and newly created frontend `.ts`, `.scss`, and `.spec.ts` files |
| **TypeScript** | `.\frontend\node_modules\.bin\tsc.cmd --noEmit -p frontend/tsconfig.app.json` | **PASS (exit 0)** | Full Angular application compilation (`tsconfig.app.json`) |
| **Node Script Syntax** | `node --check backend/src/scripts/verifyFrontendPerformanceP18G.cjs` | **PASS (exit 0)** | Performance capture & independent verify harness |

---

## 2. Production Build Validation

- **Command:** `ng build --configuration production --stats-json` (executed from `frontend`, `NG_BUILD_EXIT=0`, build time `169.786 s`)
- **Initial Bundle:** `458.45 kB` (`458,452` B) raw / `132,632` B gzip (`115.47 kB` CLI estimated transfer) — **-89.07%** vs baseline `4,193,342` B
- **Budget Warnings:** **0** (`jobs.component.scss` reduced to `34,036` B; `public-portfolio.component.scss` reduced to `47,969` B)

---

## 3. Targeted Angular Unit Test Suites (`@angular/build:unit-test` / Vitest v4.0.18)

Executed in 2 batches across all 16 affected specs (`141/141` tests passed, `0` skipped, `0` failures) plus a post-CSS-edit rerun of `public-portfolio.component.spec.ts` (`11/11` passed):

### Batch 1 (`BATCH1_EXIT=0` — `7` files, `70/70` tests passed)
- `src/app/core/layouts/main-layout/navbar/navbar.component.spec.ts` (`10` tests passed — includes new test verifying Developer `getTeams` deduplication (`1x`) and Recruiter `Navbar` + `RecruiterProfileCacheService` sharing + identity-change invalidation)
- `src/app/shared/components/direct-applications/direct-applications-ui.spec.ts` (`6` tests passed — includes new test verifying `JobApplicantsComponent` ignores unrelated `SimpleChanges` and cancels superseded job loads)
- `src/app/features/admin/admin-routing.module.spec.ts` (`19` tests passed — includes updated lazy-route test contract and new test verifying `organizationAdminGuard` seeds `OrganizationConfigurationStore`, coalesces concurrent `store.load()`, and clears on tenant change)
- `src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.spec.ts` (`12` tests passed — includes new test verifying `getPerformance()` starts immediately after `getPreferences()` without waiting on `getDevelopers()`, caches derived array references, and ignores late responses)
- `src/app/features/admin/pages/admin-developers/admin-developers.component.spec.ts` (`4` tests passed)
- `src/app/features/admin/pages/admin-jobs/admin-jobs.component.spec.ts` (`6` tests passed)
- `src/app/features/admin/pages/organization-settings/organization-settings.component.spec.ts` (`13` tests passed)

### Batch 2 (`BATCH2_EXIT=0` — `9` files, `71/71` tests passed)
- `src/app/features/developer/pages/dashboard/dashboard-request-lifecycle.spec.ts` (`13` tests passed)
- `src/app/features/developer/pages/jobs/jobs.component.spec.ts` (`7` tests passed)
- `src/app/features/public/pages/public-portfolio/public-portfolio.component.spec.ts` (`11` tests passed — re-run after final `public-portfolio.component.scss` edit: `PUBLIC_PORTFOLIO_TEST_EXIT=0`, `11` tests passed in `17.93 s`)
- `src/app/features/recruiter/pages/recruiter-pages.spec.ts` (`12` tests passed)
- `src/app/features/recruiter/services/recruiter-hub.service.spec.ts` (`2` tests passed — includes new test verifying `RecruiterProfileCacheService` reuse and `updateProfile()` cache priming)
- `src/app/features/super-admin/platform-analytics-health.spec.ts` (`5` tests passed — staged P1.8F1 spec unmodified & passing)
- `src/app/features/super-admin/platform-read.spec.ts` (`14` tests passed)
- `src/app/features/super-admin/super-admin.components.spec.ts` (`5` tests passed)
- `src/app/features/super-admin/super-admin-performance.spec.ts` (`2` tests passed — verifies `SuperAdminService` directory options cache/coalescing + invalidation on `suspendOrganization` & auth user change, and `SuperAdminDashboardComponent` card memoization + request cancellation)

---

## 4. Separate Fresh-Context Browser Verification (`--mode verify`)

- **Command:** `node backend/src/scripts/verifyFrontendPerformanceP18G.cjs --mode verify --baseline "%TEMP%\dpa-p18g-baseline.json" --baseline-dist "%TEMP%\dpa-p18g-baseline-dist" --candidate "%TEMP%\dpa-p18g-candidate.json" --dist frontend/dist/frontend --out backend/verification/platform/p1.8g/performance-comparison.json`
- **Result:** Exit `0` (`ok: true`, `0` uncaught page errors)
- **Checks Verified:**
  - `17/17` deep links + full browser refreshes across Developer, Recruiter, Admin, Super Admin, and Public Portfolio
  - Cross-role redirect isolation (`/app/admin/dashboard` & `/super-admin/dashboard` blocked for Developer -> `/app/dashboard`) and unauthenticated guard redirect (`/app/dashboard` -> `/auth/login`)
  - Admin Dashboard delayed `1400 ms` `days=7` vs `days=90` stale-response protection
  - `15/15` viewport/route layout checks (`1440x900`, `768x1024`, `390x844`, horizontal overflow `<= 0` px) + `light`, `dark`, `system` `data-theme` verification on Desktop across all 5 representative routes
