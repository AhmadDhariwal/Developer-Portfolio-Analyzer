# DPA P1.7D — Metric, Capacity & Health Definitions

## 1. Platform Entity Totals & Breakdowns

Shared by `GET /api/super-admin/metrics`, `GET /api/super-admin/dashboard`, and `GET /api/super-admin/analytics` (`getAuthoritativeEntityCounts`), ensuring strict parity with Super Admin directories:

| Metric | MongoDB Source | Definition & Inclusion Rules |
| --- | --- | --- |
| `totalOrgs` / `totalOrganizations` | `Organization` | Total organization documents (`{ _id }` when filtered by `organizationId`). |
| `activeOrgs` / `activeOrganizations` | `Organization` | `isSuspended: { $ne: true }`. |
| `suspendedOrgs` / `suspendedOrganizations` | `Organization` | `isSuspended: true`. |
| `totalAdmins` | `User` | `role: 'admin'` ONLY (`super_admin` is never included in Admin counts). |
| `activeAdmins` / `inactiveAdmins` | `User` | `role: 'admin'` split by `isActive: { $ne: false }` vs `isActive: false`. |
| `totalRecruiters` / `activeRecruiters` / `inactiveRecruiters` | `User` | `role: 'recruiter'` split by `isActive: { $ne: false }` vs `isActive: false`. |
| `totalDevelopers` / `activeDevelopers` / `inactiveDevelopers` | `User` | `role: 'developer'` split by `isActive: { $ne: false }` vs `isActive: false`. |
| `totalUsers` / `activeUsers` / `inactiveUsers` | `User` | Managed accounts (`admin` + `recruiter` + `developer`), excluding `super_admin`. |
| `totalTeams` / `activeTeams` / `inactiveTeams` | `Team` | `Team` documents split by `isActive: { $ne: false }` vs `isActive: false`. |
| `totalJobs` / `openJobs` / `closedJobs` | `Job` | `Job` documents total and by `status: 'open'` / `status: 'closed'`. |
| `totalMatches` / `matchesGenerated` | `RecruiterMatch` | Persisted `RecruiterMatch` documents (when `dateFrom`/`dateTo` is set on Analytics, scoped to `[start, end]`). |
| `totalAnalyses` / `githubAnalyses` | `Analysis` | Persisted GitHub/Skill-gap `Analysis` documents. |
| `totalResumeAnalyses` / `resumeAnalyses` | `ResumeAnalysis` | Persisted `ResumeAnalysis` documents. |
| `totalRecommendations` / `recommendationsGenerated` | `Recommendation` | Persisted `Recommendation` documents (replaces embedded `Analysis.recommendations` `$size`). |
| `candidatesAnalyzed` | `AuditLog` | `AuditLog` records where `action === 'RECRUITER_CANDIDATE_ANALYZED'` within scope/window. |

---

## 2. Derived Rates, Trends & Empty/Unavailable Distinctions

- **Date-range windowing (`buildAnalyticsWindow`):**
  - Interpreted strictly in UTC.
  - When `dateTo` is `YYYY-MM-DD`, end boundary is `23:59:59.999Z` inclusive on that date.
  - Adjacent prior comparison window has identical millisecond duration immediately preceding `start` (`[start - durationMs, start - 1ms]`).
- **`buildMetricTrend(current, previous)`:**
  - `previous > 0`: `Math.round(((current - previous) / previous) * 1000) / 10` (`deltaStatus: 'comparable'`).
  - `previous === 0 && current === 0`: `0` (`deltaStatus: 'no_activity'`).
  - `previous === 0 && current > 0`: `null` (`deltaStatus: 'no_prior_baseline'`). Never fabricates `+100%` or `0%`.
- **`hiringSuccessPct`:** `totalJobs > 0 ? round1((closedJobs / totalJobs) * 100) : null`. Returns `null` when `totalJobs === 0` (`"No jobs"` in UI).
- **`profileCompletionPct`:** Mean percentage of non-empty profile fields (`name`, `email`, `bio`, `githubUsername`, `linkedin`, `website`, `location`, `jobTitle`, `careerStack`, `experienceLevel`) across scoped `developer` accounts. Returns `null` when developer count is `0` (`"No data"` in UI).
- **Recruiter directory sorting (`GET /api/super-admin/recruiters`):**
  - `hiringRate`: `totalJobs > 0 ? Math.round((closedJobs / totalJobs) * 100) : 0` (matching `recruiterReportingService.js`).
  - `activityScore`: `Math.max(0, Math.min(100, 100 - daysSinceLastActivity * 2))` where `lastActive = max(lastAnalysis, lastJob, createdAt)`.
  - Global sorting evaluates the filtered dataset via batched `$group` queries across `AuditLog`, `Job`, and `RecruiterMatch` before slicing `[skip, skip + limit]`.
- **HTTP metric registry (`getMetricRegistrySnapshot`):**
  - `sampleStatus`: `'sampled'` when `dpa_http_requests_total > 0`, otherwise `'no_samples'`.
  - `p95ResponseTime`: calculated from histogram buckets against `duration._count` (`0.95 * durationCount`), returning `null` when `no_samples`.

---

## 3. Operational Capacity (`GET /api/super-admin/capacity`)

- **Persisted limit sources (`PlatformSettings`):**
  - `organization.maxTeamsPerOrganization` vs total `Team` count per organization (`teamCapacityService.js` rule).
  - `organization.recruiterLimitPerOrg` vs active `User` (`role: 'recruiter'`, `isActive: { $ne: false }`) per organization (`organizationGovernanceService.js` rule).
  - `ai.usageLimitPerDay` vs sum of today's UTC `Analysis`, `ResumeAnalysis`, and `Recommendation` records across the platform.
- **Status thresholds (`classifyCapacity(used, limit)`):**
  - `exceeded`: `limit > 0 && used > limit` (`overage = used - limit`, `remaining = 0`)
  - `at_limit`: `limit > 0 && used === limit` (`remaining = 0`)
  - `near_limit`: `limit > 0 && utilizationPct >= 80 && used < limit`
  - `within_limit`: `utilizationPct < 80` (or `limit <= 0`)

---

## 4. Security Monitoring (`GET /api/super-admin/security-summary`)

- Filter boundary: `AuditLog` with `organizationId: null`, `deleted: { $ne: true }`, and `(route matches /^\/api\/super-admin/ OR action in platformActions)`.
- Tenant audit logs (`organizationId != null`), credentials, IP addresses, and `before`/`after` payloads are strictly excluded.
- `denialsByRoute` normalizes 24-hex ObjectIds in routes to `:id`.

---

## 5. System Health (`GET /api/super-admin/health`)

Status states:
- `healthy`: Live probe (`MongoDB ping`, `Redis PONG`) or active runtime worker/local driver verified.
- `degraded`: Active/configured component experiencing elevated latency (>1000 ms), failed jobs, cooldown, error rate >50%, or maintenance mode.
- `unavailable`: Required dependency unreachable/disconnected or stopped background worker (`running === false` with `enabled !== false`).
- `unconfigured`: Disabled by config/settings or missing required API key / env vars.
- `unverified`: Credentials/configuration present, with no live probe/runtime verification performed on passive read.
