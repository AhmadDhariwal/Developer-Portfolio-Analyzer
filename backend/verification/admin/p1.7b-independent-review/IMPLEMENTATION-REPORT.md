# Admin Backend, MongoDB & Analytics Independent Verification

**Review date:** 2026-11-29 (Asia/Karachi)  
**Repository:** `D:\Developer-Portfolio-Analyzer`  
**Branch / HEAD at preflight:** `fix/super-admin` / `174c66edb585ebd5ce61b185043c5d2d5546ead3`  
**Overall result:** **CONDITIONAL PASS**

The disposable-fixture authorization, API, privacy, team-scope and regression checks passed. The named database was unavailable, so live verification of its 16 organizations and production-like Admin analytics remains blocked. One dashboard display edge case and backend formatting-check failures are recorded below. No application source, seed script, or existing database record was changed by this review.

## Scope and limitations

The requested local database was `localhost:27017/aianalyzer`. The environment had no listener on port 27017; a MongoDB driver connection attempt failed with `MongoServerSelectionError`. No connection was established and no live collections were read or written. All database mutation tests and the additional Admin API harness used the repository's disposable MongoDB replica-set helper with isolated temporary dbpaths. The helper stopped each process and removed only its own fixture data.

Accordingly, the report does **not** claim that all 16 existing organizations currently have a null `dashboardConfig.defaultTeamId`, nor that all of their saved analytics reconcile. The read-only live-data checks for missing/duplicate records, empty tenants, inactive accounts, missing evidence and every requested analytics measure could not be performed against that database.

## All Teams behavior

### Verified on source and disposable fixtures

- `Organization.dashboardConfig.defaultTeamId` has a schema default of `null`. Preference normalization maps absent/null to an empty string for the API, and preference writes normalize an empty value back to `null`.
- The Admin dashboard component in the current worktree initializes `selectedTeamId` to `''`, displays an “All teams” option, and sends the initial performance request without `teamId`. Its focused component test supplied a stale saved `defaultTeamId` and verified the initial request still uses All Teams.
- Changing the dropdown calls the performance endpoint again with the selected `teamId`. The endpoint verifies that the team belongs to the request’s authenticated organization; a foreign organization’s team ID returned 404 in the disposable API harness.
- A new disposable API harness created a two-team organization, a one-team organization, active and inactive recruiters, and one job in each status. All Teams returned 3 recruiters (2 active, 1 inactive) and 3 jobs (1 open, 1 draft, 1 closed), matching independent MongoDB aggregation. Selecting either team returned only that team’s recruiter/job totals. The one-team organization returned one team, one recruiter, and its one job under All Teams. Both fixture organizations persisted `defaultTeamId: null`.
- The team selection is component-local; no shared browser-storage selection was found in the inspected dashboard component.

### Finding

**[P2] Pending invitation display can fall back to the organization-wide count.** In `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.html`, the displayed value is `performance.summary.pendingInvitations || overview.pendingInvitationsCount`. When the selected team has zero pending invitations while the organization has some, JavaScript treats the scoped zero as false and displays the organization-wide count. This makes that KPI incorrect for a selected team. No source change was made.

The `Public Developers` KPI and the “active in organization” team hint remain explicitly organization-wide. They should be treated as organization context, rather than team-filtered measures.

## MongoDB and independent analytics comparison

| Measure or behavior                                                                                                                   | Evidence obtained                                                                                                                         | Result                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Recruiter total and active/inactive counts                                                                                            | Disposable `/api/admin-console/performance` response compared with fixture membership/account state                                       | Pass: 3 total, 2 active, 1 inactive for the multi-team fixture; team B preserved its inactive recruiter count          |
| Team filter / team metrics                                                                                                            | Actual Admin HTTP route with team A, team B, All Teams, and a foreign team ID                                                             | Pass: team-scoped totals; foreign team ID returned 404                                                                 |
| Jobs: open, draft, closed                                                                                                             | API totals compared with independent `Job.aggregate()` grouped by status                                                                  | Pass: 1 of each in All Teams; selected-team job counts matched                                                         |
| Organization with one team                                                                                                            | Actual Admin HTTP route and persisted disposable organization state                                                                       | Pass for the one-team fixture; live organizations remain unverified                                                    |
| Invitation funnel                                                                                                                     | Admin scope integration suite asserts exact fixture funnel: accepted 22, pending 1, expired 1, revoked 1, plus a 10-item recent sample    | Pass on fixture                                                                                                        |
| Stack distribution, monthly trends, matches, AI ranking, performance score, portfolio/GitHub/resume quality, heatmap, recent activity | Source and response contracts inspected; subsets exercised by existing synthetic tests                                                    | **Not independently reconciled across the requested 16 live organizations** because the named database was unavailable |
| Skill-gap trends                                                                                                                      | Admin performance HTTP test inserted `Analysis.missingSkills` for two visible developers and asserted `Kubernetes: 2`, `System Design: 1` | Pass on fixture                                                                                                        |
| Missing/zero evidence semantics                                                                                                       | Candidate assessment and analytics fixtures include absent evidence and measured zero                                                     | Pass in the relevant regression suites; live account distributions unavailable                                         |

The Recruiter analytics integration suite separately compared its API calculations with a complete-source reference over 5,200 synthetic candidates. This is useful evidence for Recruiter analytics and query behavior; it is not treated as a substitute for reconciling the Admin API across the 16 existing organizations.

## Skill-gap correction and candidate privacy

The staged change in `matchingService.js` now retains `skillGaps` in `sanitizePublicCandidate()`. The source path maps `Analysis.missingSkills` to `candidate.skillGaps`; merge/normalization retains those values, and `getCandidatesByIds()` returns sanitized candidates containing them. The candidate assessment test verifies the resulting `skillGaps` after `getCandidatesByIds()`. The Admin performance API regression returned the expected populated `skillGapTrends`.

The inspected sanitizer does not include candidate email or avatar in its output. Public developer eligibility is checked against current recruiter visibility settings and account activity; the discovery, analytics and evaluation suites exercised consent changes, private profiles, inactive accounts, and revocation. No raw resume document or private profile evidence was observed in those tested responses. These are synthetic API results, not a scan of live candidate records.

## Security and compatibility findings

- **Tenant isolation:** Admin performance derives `organizationId` from authenticated organization context. The controller checks that supplied team and recruiter filters belong to that organization. Admin activity tests exclude another tenant’s events; forged cross-organization team filter returned 404.
- **Role boundaries:** governance, invitation authority, Recruiter HTTP and Super Admin API tests kept platform `super_admin`, organization Admin, affiliation-only Admin, team manager, Recruiter, Developer and unauthenticated paths separate. Organization Admin APIs rejected Super Admin actors; platform APIs enforced their own grants.
- **P1.6C governance:** invitation creation/revocation and manager-team administration regressions passed. Disabled direct Admin remained denied even with active Team Admin membership; suspended organizations, inactive users, revoked invitations and foreign targets were covered.
- **Platform settings:** the Super Admin API response-contract tests checked allowlisted settings/directory responses and sanitized failures. Governance tests verified platform-level restrictions cannot be overridden by organization settings.
- **Consent and evidence privacy:** candidate visibility, current consent, evidence omission, team sharing, evaluation access and revocation were exercised by disposable Recruiter discovery, analytics, sharing and evaluation suites.
- **Audit and notifications:** Admin audit regression tests verified stored audit records exclude credentials/private query details; organization activity excluded private before/after payloads. Recruiter acceptance and invitation tests exercised notification side effects using isolated/stubbed delivery.
- **Serialization:** Super Admin API tests passed authorization, scope, bounded input, relationship validation, allowlisted summary/directory/detail/settings response, and sanitized 5xx cases.
- No confirmed cross-tenant disclosure or candidate-private-field leak was reproduced in the tests run. The P2 invitation KPI mismatch is a display-scope defect, not a data-access bypass.

## Test results

All backend suites below ran sequentially. MongoDB integration suites used disposable replica sets.

| Suite                                                                        |                                                      Result |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------: |
| `candidateAssessment.test.js`                                                |                                                    2 passed |
| `candidateDiscovery.integration.test.js`                                     |                                                    8 passed |
| `candidateAnalytics.integration.test.js`                                     |                                                    9 passed |
| `adminScopeAndAnalytics.integration.test.js`                                 |                                                   25 passed |
| `recruiterAcceptance.integration.test.js`                                    |                              2 passed, 1 Redis test skipped |
| `organizationGovernance.integration.test.js`                                 |                                                   21 passed |
| `invitationAuthorityRevocation.integration.test.js`                          |                                                    5 passed |
| `adminSecurityRemediation.integration.test.js`                               |                                                    6 passed |
| `adminRegressionClosure.integration.test.js`                                 |                                                   10 passed |
| `teamSharedJobs.integration.test.js`                                         |                                                   10 passed |
| `teamEvaluations.integration.test.js`                                        |                                                    8 passed |
| `recruiterHttp.integration.test.js`                                          |                                                    5 passed |
| `superAdminApiSecurity.integration.test.js`                                  |                                                    6 passed |
| `recruiterSummaryRedis.integration.test.js`                                  |                                        1 Redis test skipped |
| **Backend total**                                                            | **117 passed, 0 assertion failures, 2 Redis tests skipped** |
| Focused Admin dashboard Angular spec                                         |                                                    6 passed |
| Full Angular suite: `npm test -- --watch=false`                              |                                 912 passed across 151 files |
| TypeScript: `tsc --noEmit --incremental false -p frontend/tsconfig.app.json` |                                                      Passed |
| Production Angular build                                                     |                          Passed; 3 existing budget warnings |

Redis was unavailable: port 6379 had no listener, no `RECRUITER_TEST_REDIS_URL` was configured, and the Redis-enabled subtests correctly skipped with their disposable-Redis prerequisite stated. No shared or production Redis endpoint was used.

The first candidate-discovery attempt was denied loopback access by the execution sandbox; it passed when rerun with the approved disposable-fixture loopback access. The Admin security suite’s first attempts had an absent generated-output directory and failed at evidence writing; after directing output to the verified new review folder, all 6 tests passed. No product assertion failed in those setup attempts, and no prior evidence path was selected for output.

## Performance observations

- Candidate discovery returned from a 2,205-candidate fixture; the recorded full discovery request was about 1.84 seconds. The measured candidate cursor reported 5,670 documents examined and 2,207 keys examined, using indexed foreign joins.
- Recruiter analytics exercised 5,200 candidates; the recorded explain plan took about 2.8 seconds and examined 21,769 documents/keys. This is a disposable MongoDB 8.2.2 fixture measurement, not a live or production SLO.
- Recruiter acceptance reported roughly 323 ms pool and 357 ms match timings, with indexed job, match, shortlist and audit queries in its fixture.
- Admin performance was not load-tested across the 16 existing organizations. Mongoose emitted deprecation warnings for `findOneAndUpdate({ new: true })` in several legacy suites.
- The production build completed with warnings: initial JavaScript bundle 4.24 MB exceeded its 4.00 MB warning budget by 236.30 kB; public portfolio stylesheet was 49.97 kB against 48 kB; jobs stylesheet was 54.40 kB against 48 kB.

## Final quality checks

- `node --check` passed for all 15 staged backend JavaScript files.
- Frontend TypeScript no-emit check passed.
- The full Angular suite passed 912 tests in 151 files; the targeted Admin dashboard spec passed 6 tests.
- Production build passed using an isolated temporary output path; the temporary build output was removed after the run.
- Prettier check passed for the three changed Admin/Super Admin TypeScript files and this report. Backend check used `singleQuote`, 100-column width and the repository's no-trailing-comma style; it flagged `backend/src/modules/recruiter/services/matching/matchingService.js`, `backend/src/tests/admin/adminScopeAndAnalytics.integration.test.js`, and `backend/src/tests/recruiter/candidateAssessment.test.js`. With `trailingComma: none`, it also flagged `backend/index.js`. These source paths are existing staged work and were not rewritten under the read-only restriction.
- `git diff --check` and `git diff --cached --check` both exited 0. Git emitted line-ending conversion warnings for several unstaged evidence and dashboard paths; no whitespace error was reported.

## Files inspected

### Admin and organization authorization / analytics

- `backend/src/modules/admin/models/organization.js`
- `backend/src/modules/admin/models/membership.js`
- `backend/src/modules/admin/models/team.js`
- `backend/src/modules/admin/models/invitation.js`
- `backend/src/modules/admin/models/auditLog.js`
- `backend/src/modules/admin/config/organizationPolicies.js`
- `backend/src/modules/admin/middleware/requireAdminAccountRole.js`
- `backend/src/modules/admin/controllers/adminConsoleController.js`
- `backend/src/modules/admin/controllers/organizationGovernanceController.js`
- `backend/src/modules/admin/routes/adminConsole.routes.js`
- `backend/src/modules/admin/services/adminConsoleService.js`
- `backend/src/modules/admin/services/organizationGovernanceService.js`
- `backend/src/modules/admin/services/invitationAcceptanceService.js`
- `backend/src/modules/admin/services/teamCapacityService.js`
- `backend/src/core/middleware/authmiddleware.js`
- `backend/src/core/middleware/orgMiddleware.js`
- `backend/src/core/middleware/auditLogMiddleware.js`

### Recruiter, matching, settings and Super Admin API

- `backend/src/modules/recruiter/models/Job.js`
- `backend/src/modules/recruiter/models/Candidate.js`
- `backend/src/modules/recruiter/services/matching/matchingService.js`
- `backend/src/modules/recruiter/services/hub/candidateService.js`
- `backend/src/modules/recruiter/services/hub/candidateDiscoveryService.js`
- `backend/src/modules/recruiter/services/hub/recruiterReportingService.js`
- `backend/src/modules/recruiter/utils/hub/candidateFormatter.js`
- `backend/src/modules/skill-gap/models/analysis.js`
- `backend/src/modules/super-admin/models/platformSettings.js`
- `backend/src/modules/super-admin/services/platformSettingsService.js`
- `backend/src/modules/super-admin/services/superAdminAnalyticsService.js`
- `backend/src/modules/super-admin/controllers/superAdminController.js`
- `backend/src/modules/super-admin/controllers/superAdminSettingsController.js`
- `backend/src/modules/super-admin/routes/super-admin.routes.js`
- `backend/src/modules/super-admin/middleware/platformOperation.js`
- `backend/src/modules/super-admin/middleware/platformRequest.js`
- `backend/src/modules/super-admin/dto/platformResponses.js`
- `backend/src/modules/auth/utils/authSessionToken.js`
- `backend/index.js`

### Angular dashboard and verification fixtures

- `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.ts`
- `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.html`
- `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.spec.ts`
- `frontend/src/app/features/admin/pages/admin-performance/admin-performance.service.ts`
- `frontend/src/app/features/admin/pages/admin-console/admin-console.service.ts`
- `frontend/src/app/features/admin/services/admin-hiring.service.ts`
- `frontend/src/app/features/super-admin/dashboard/super-admin-dashboard.component.ts`
- `frontend/.prettierrc`
- `backend/src/tests/fixtures/disposableRequestMongo.js`
- `backend/src/tests/recruiter/candidateAssessment.test.js`
- `backend/src/tests/recruiter/candidateDiscovery.integration.test.js`
- `backend/src/tests/recruiter/candidateAnalytics.integration.test.js`
- `backend/src/tests/recruiter/recruiterAcceptance.integration.test.js`
- `backend/src/tests/recruiter/recruiterHttp.integration.test.js`
- `backend/src/tests/recruiter/recruiterSummaryRedis.integration.test.js`
- `backend/src/tests/recruiter/teamSharedJobs.integration.test.js`
- `backend/src/tests/recruiter/teamEvaluations.integration.test.js`
- `backend/src/tests/admin/adminScopeAndAnalytics.integration.test.js`
- `backend/src/tests/admin/adminSecurityRemediation.integration.test.js`
- `backend/src/tests/admin/adminRegressionClosure.integration.test.js`
- `backend/src/tests/admin/organizationGovernance.integration.test.js`
- `backend/src/tests/admin/invitationAuthorityRevocation.integration.test.js`
- `backend/src/tests/admin/superAdminApiSecurity.integration.test.js`
- `backend/verification/admin/p1.7a/SUPER-ADMIN-ARCHITECTURE.md`
- `backend/verification/admin/p1.7a/IMPLEMENTATION-ROADMAP.md`
- `backend/verification/admin/p1.6c.3.2/FINAL-ACCEPTANCE-REPORT.md`
- `backend/verification/admin/p1.7b.1/IMPLEMENTATION-REPORT.md`

## Git preservation evidence

At preflight, the branch was `fix/super-admin`, HEAD was `174c66edb585ebd5ce61b185043c5d2d5546ead3`, and the worktree had 20 staged paths, no unstaged tracked paths, and no untracked paths. The same 20 paths remained staged at the latest status inspection. Final status showed 8 unstaged tracked paths and 4 untracked paths, of which 3 are the report and test outputs created by this review and 1 appeared concurrently as noted below. No reset, restore, clean, stage, commit, push or deploy command was run.

During verification, additional unstaged tracked changes appeared in the shared checkout. They were not present in the initial status and were not written by the test-output paths used here. I left them untouched:

- `backend/verification/admin/p1.6a.2/raw-audit-inspection.json`
- `backend/verification/admin/p1.6c.3.1/backend-evidence.json`
- `backend/verification/jobs-hub/p1.4b-workflow-tests.json`
- `backend/verification/jobs-hub/p1.5b/concurrency-tests.json`
- `backend/verification/notifications/integration-results.json`
- `backend/verification/notifications/retention-results.json`
- `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.spec.ts`
- `frontend/src/app/features/admin/pages/admin-dashboard/admin-dashboard.component.ts`

The two Admin dashboard paths were reviewed and their focused/full Angular tests passed. The changed evidence files were not opened or modified. The QA-created artifacts are this report and the Admin test outputs in this directory (`backend-evidence.json` and `raw-audit-inspection.json`). No existing evidence was used as an output destination. During final checks, another untracked path appeared: `backend/verification/admin/p1.7b.1/INDEPENDENT-QA-ACCEPTANCE.md`. It is not a QA output from this review and was left untouched. Two empty, task-created mislocated output directories from the initial Admin security test setup were verified empty and removed; no files were deleted.

## Remaining blockers

1. Start or otherwise provide read-only access to the intended local MongoDB database before claiming verification of all 16 existing organizations. Do not run a seed or migration as part of that follow-up.
2. Reconcile each requested Admin metric against independent MongoDB calculations over that read-only snapshot, including duplicates, missing evidence, inactive users, empty orgs, one/multiple teams, zero versus unavailable values, and recent activity.
3. Correct and test the selected-team pending-invitation zero fallback before accepting team-filtered dashboard values.
4. Run Redis-dependent integration coverage only when a disposable Redis endpoint is available.

No P1.7B.2 work was started.
