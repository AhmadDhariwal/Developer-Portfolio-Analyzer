# DPA P1.7D — Gap Assessment vs P1.7A Architecture & Roadmap

- **Branch:** `fix/superadmin`
- **Baseline HEAD:** `34849cc388d6c174dff82087e28f4b2cd4d790ca`
- **Scope:** Super Admin Dashboard, Platform Analytics, Operational Capacity, Security Monitoring, System Health, and Query/UI Performance.

---

## Classification Summary

| P1.7A Area | Requirement | Classification | Verified Finding in Codebase |
| --- | --- | --- | --- |
| **Platform Analytics** | Account, org, team, recruiter, developer totals | **Defective / Incomplete** | `getPlatformMetrics` & `getDashboard` count `role: 'admin'`, while `getPlatformAnalyticsData` counts `['admin', 'super_admin']`, causing Dashboard/Directory vs Analytics `totalAdmins` mismatch. Active/inactive/suspended entity breakdowns are missing from `/metrics` and `/analytics`. |
| **Platform Analytics** | Job, candidate & recruitment activity metrics | **Defective** | `superAdminAnalyticsService.js:658-662, 757` fabricates `matchesGenerated` via `Math.max(candidateCount, recommendationCount, jobCount)` instead of querying `RecruiterMatch`. `recommendationAllTimeCount` sums `$size: '$recommendations'` inside `Analysis` while trends query `Recommendation` docs. `hiringSuccessPct` ignores window/recruiter scope. |
| **Platform Analytics** | Historical trends & date-range filtering | **Defective** | `buildAnalyticsWindow` treats `YYYY-MM-DD` `dateTo` as `00:00:00.000Z`, excluding events on the end date. `buildMetricTrend` returns `+100%` whenever `previous === 0 && current > 0`, and line 626 passes hardcoded `0` as prior active recruiters (`buildMetricTrend(activeRecruiterCount, 0)`). Analytics mixes windowed trends with all-time summary totals. |
| **Platform Analytics** | Dashboard / Analytics / Directory consistency | **Defective** | Dashboard `Active organizations` displays `platform.totalOrganizations`; `Stack popularity` compares `topOrgCounts[0]` vs `topOrgCounts[1]`; `Hiring trends` mixes recommendation counts with `recruiter.deltaPct`; Analytics passes `0`, `hiringSuccessPct`, and `profileCompletionPct` into `+X% vs prior period` UI trend labels. |
| **Platform Analytics** | Derived metrics global sorting (`recruiters.read`) | **Defective** | `platformRequest.js:55` accepts `sort=activityScore` and `sort=hiringRate`, but `superAdminController.js:454` executes `User.find().sort({ [sortField]: sortOrder })` on non-existent MongoDB fields and then runs `1 + 7*N` N+1 queries via `getRecruiterReportingSnapshot`. |
| **Platform Analytics** | Real metrics vs unavailable/empty distinction | **Defective** | `getMetricRegistrySnapshot` uses `totalRequests` instead of `duration._count` for P95, returns `0 ms` / `0%` without flagging `no_samples`, and DB `.catch(() => [])` / `.catch(() => 0)` masks failures as zeros. Duplicate `{ careerStack: { $ne: null, $ne: '' } }` key in `getDashboard:239` drops `$ne: null`. |
| **Operational Capacity** | Org & platform limit utilization from persisted limits | **Missing** | `PlatformSettings` (`organization.maxTeamsPerOrganization`, `organization.recruiterLimitPerOrg`, `ai.usageLimitPerDay`) and enforcement services (`teamCapacityService.js`, `organizationGovernanceService.js`) exist, but no Super Admin API or UI surfaces consumed vs remaining capacity, utilization %, or exceeded indicators. |
| **Security Monitoring** | Platform-scoped audit/security summary | **Incomplete** | `GET /api/super-admin/activity-logs` (`platformReadController.js:87-139`) renders paginated event rows only; no security summary of denials (`401`/`403`), conflicts (`409`), `5xx` failures, privileged lifecycle breakdown, actor counts, or daily trends exists. |
| **System Health** | Read-only infra, integration & worker health | **Missing / Defective** | `GET /api/super-admin/health` and `/super-admin/health` route planned in `P1.7A` do not exist. Dashboard fabricates `100%` System Health and a mixed-unit sparkline without probing MongoDB, Redis, AI providers, external integrations, storage, email queue, or background workers. |
| **Performance** | Bounded queries & aggregation efficiency | **Incomplete / Defective** | `getDashboard` executes `5 x 12 = 60` sequential `countDocuments()` queries (`countMonthly`). `collectUserIds` loads unbounded `User` arrays into Node memory for `$in` fan-out. `getAllRecruiters` runs N+1 reporting queries per page. |
| **UI & Themes** | Light/Dark/System themes, responsive layout, retry/empty states | **Implemented (with gaps)** | `SaShellComponent` and `platform-read.scss` provide accessible themed layouts; Dashboard error/partial banner exists; Analytics lacks a retry action button on error and displays misleading trend subtitles; new Health/Capacity/Security UI blocks must preserve accepted theme contrast and `390x844` responsiveness. |

---

## Reuse Plan

- **Reused as-is (no behavioral redesign):** `platformOperation.js`, `platformRequest.js`, `platformResponses.js`, `platformAuditEvents.js`, `platformSettingsService.js`, `teamCapacityService.js`, `organizationGovernanceService.js`, `recruiterReportingService.js`, `metricsService.js`, `redisCacheService.js`, `aiProviderManager.js`, `b2ObjectStorageService.js`, `jobService.js` (`getCacheHealth`).
- **New modular additions only for demonstrated gaps:**
  - `backend/src/modules/super-admin/services/recruiterDirectoryMetricsService.js` (batched recruiter metrics + true global sort)
  - `backend/src/modules/super-admin/services/platformCapacityService.js` (`GET /api/super-admin/capacity`)
  - `backend/src/modules/super-admin/services/platformSecuritySummaryService.js` (`GET /api/super-admin/security-summary`)
  - `backend/src/modules/super-admin/services/platformHealthService.js` (`GET /api/super-admin/health`)
  - Minimal non-intrusive read-only status getters on existing workers started in `backend/index.js`
  - `frontend/src/app/features/super-admin/health/` (`SaSystemHealthComponent`) plus targeted updates to Dashboard, Analytics, Organization Detail, and Activity Logs.
