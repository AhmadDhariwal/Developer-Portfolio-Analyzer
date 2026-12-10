# DPA P1.8G.1 — Test & Verification Evidence

## Directly Executed Checks (Post-Final Edit)

| Check | Command | Outcome | Scope & Notes |
| --- | --- | --- | --- |
| Directly affected Angular unit tests (4 spec files, 41 tests) | `npx ng test --watch=false --include src/app/core/layouts/main-layout/navbar/navbar.component.spec.ts --include src/app/features/recruiter/services/recruiter-hub.service.spec.ts --include src/app/features/admin/admin-routing.module.spec.ts --include src/app/shared/components/direct-applications/direct-applications-ui.spec.ts` | **Passed (`41/41`)** | `recruiter-hub.service.spec.ts` (4), `admin-routing.module.spec.ts` (20), `direct-applications-ui.spec.ts` (6), `navbar.component.spec.ts` (11, including new test for deferred GitHub repo search prefetch and user-switch reset). |
| TypeScript compilation | `frontend/node_modules/.bin/tsc --noEmit -p frontend/tsconfig.app.json` | **Passed (exit 0)** | Full Angular application typecheck across all modified and unchanged TS files. |
| Production bundle build | `npx ng build --configuration production --stats-json` | **Passed (exit 0)** | `467,212 B` initial raw (`135,198 B` gzip), `0` budget warnings, `0` stylesheet warnings. Matches final `src/index.html` and app TypeScript/HTML sources. |
| Prettier formatting check | `node frontend/node_modules/prettier/bin/prettier.cjs --config frontend/.prettierrc --check <12 changed/created frontend files>` | **Passed (exit 0)** | All 12 touched frontend files verified formatted with Prettier. |
| Verification script syntax | `node --check backend/src/scripts/verifyFrontendPerformanceP18G1.cjs` | **Passed (exit 0)** | Valid Node.js syntax. |
| Git whitespace check | `git diff --check` & `git diff --cached --check` | **Passed (exit 0)** | Zero whitespace errors. |
| Targeted real-stack browser functional suite | `node backend/src/scripts/verifyFrontendPerformanceP18G1.cjs --mode verify --candidate-dist frontend/dist/frontend --out backend/verification/platform/p1.8g.1/browser-verification.json` | **Passed (`18/18`)** | Disposable MongoDB + Express + Edge CDP: 9 deep link & reload checks (`/app/jobs`, `/app/jobs?view=internal`, `/app/dashboard`, `/app/recruiter`, `/app/recruiter/dashboard`, `/app/recruiter/jobs`, `/app/recruiter/profile`, `/app/admin/dashboard`, `/super-admin/dashboard`), `@defer` Internal Jobs tab + Navbar search focus/input, role/anonymous isolation, same-tab logout/role/tenant transition, desktop/tablet/mobile (`<= -6px` overflow), Light/Dark/System themes, `0` uncaught page errors. |
| Paired alternating cold & warm benchmark | `node backend/src/scripts/verifyFrontendPerformanceP18G1.cjs --mode compare` | **Passed (exit 0)** | 34 paired cold runs (6 pairs priority, 4 pairs remaining) + 12 paired warm journeys (3 pairs per role); `0` page errors, `0` duplicate GET API calls, `0` external stalls. |

## Fresh-Context Independent Final Verification

Executed by an independent subagent (`035e4e9f-ffc7-4887-923c-1535734e90aa`) on the final workspace state with zero file edits:
- Re-verified Git branch (`fix/architect-1`), HEAD (`a692f4cfbf8ecbeb05561d673b05a6e9a0e98e77`), unmodified `frontend/angular.json` and `verifyFrontendPerformanceP18G.cjs`, empty index, and clean `git diff --check`.
- Computed exact SHA-256 hashes of all 13 changed/created source/script files and verified compiled `frontend/dist/frontend/stats.json` & `browser/index.html` (`467,212 B` initial, `0` over-budget stylesheets, no `api.github.com` in initial bundles).
- Independently re-ran Prettier `--check`, `tsc --noEmit`, `node --check`, the 4 Angular specs (`41/41` passing), and a fresh `verifyFrontendPerformanceP18G1.cjs --mode verify` browser pass (`18/18` passing, `0` page errors).

## Reused Accepted Evidence (Unchanged Functionality)

For unrelated modules whose source remained untouched since P1.8G (`a692f4cf`):
- Reused P1.8G accepted baseline of **64 Angular unit tests** (`backend/verification/platform/p1.8g/TEST-EVIDENCE.md`) and **35 full-stack browser checks** covering unchanged admin settings race/unsaved-guard flows, delayed 7d/90d response ordering on Admin Dashboard, Super Admin tenant directory checks, and public portfolio sub-components.
