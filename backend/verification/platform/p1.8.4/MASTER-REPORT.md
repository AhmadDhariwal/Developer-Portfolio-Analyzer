# DPA P1.8.4 — Integration regression closure and local release acceptance

## 1. Executive Summary

**Local release acceptance PASS** on `fix/p1.8-integration`. DEF-01 through DEF-06 are closed. PERF-01 reproduced at global authentication admission and passed all post-fix controlled placements after the single-counter change. Final evidence includes 980 Angular tests, 10 compiled Edge checks, all required targeted backend coverage, and 576 measured post-fix HTTP requests with zero errors. Production qualification remains **BLOCKED** pending Deployment, SRE, and Finance evidence.

## 2. Previous Project Position

The integration audit held local release acceptance at `release3` commit `3da06c691f1bebb210ff1829b25eb5fc87489f24`, against architecture baseline `e6172c09c22afeacef91bc4df626562e39d136af`. It recorded 160 matched source hashes, canonical KPI parity, four-role browser acceptance, Redis recovery, AI accounting, and protected Prometheus metrics. The actual checkout advanced to `9273986197c1ad0347ef7a89e72cec218c4611a3` through the `Reports` commit. Its four changed paths were the two Admin JSON files and the integration report and inventory. The user authorized implementation on `fix/p1.8-integration` from that checkout. PR target was inapplicable. [Integration audit](../p1.8-integration/MASTER-REPORT.md) · [Baseline inventory](../p1.8-integration/SOURCE-INVENTORY.json)

## 3. Implementation Details

- Developer discovery applies the Recruiter tenant decision inside one MongoDB aggregation. An existing stored organization takes precedence. Otherwise the latest active grant selects the tenant, with `_id` breaking `updatedAt` ties in both paths. The decision requires the job's organization, an active Recruiter and organization, and compatible direct or active same-tenant team authority. Explicit invited or disabled direct rows veto access.
- New applications use the Recruiter job authority check in the application transaction, with write fences on the job, Recruiter, organization, and applicable membership and team documents. The transaction retains portfolio and PDF consent, immutable evidence, notification atomicity, and withdrawal behavior. The check leaves the existing Developer scope for published jobs in place.
- The shutdown probe commits an organization, owner, invitation, and durable E1 delivery intent in a disposable replica set before the instrumented provider can receive a handoff. It distinguishes the platform ownership lease from the invitation delivery claim. The weekly stop-hook test now captures the cron callback independently of the retry interval. Weekly execution validates recovered dates and checks the configured report week before running a batch.
- Angular fixes are confined to the test harness for standalone imports, injection context, and asynchronous compilation. Deferred Internal Jobs is exercised using the live Angular trigger and stability checks. The Super Admin shell drops the inaccessible Developer workspace link. Public portfolio experience cards already render inline SVG for saved legacy values.
- Admin and opt-in weekly reliability suites write isolated temporary evidence by default and clean up their exact owned files. An explicit JSON destination supports retained evidence, canonical parent validation, and exclusive file creation. A retained file can be updated through its original descriptor during the same run.
- The global authentication limiter advances its single MongoDB counter atomically. It preserves the first-hit-relative window, denied-hit accounting, majority durability, and the 2-second store budget. The placement test records each request and rejects unexpected 503s in either mode.

## 4. Technical Results

| Finding | Reproduction and cause | Closure decision and verification |
| --- | --- | --- |
| DEF-01 | Original local run passed the API-only case and failed with `Missing worker phase delivery-started`. The synthetic retry row lacked an E1 organization binding and invitation. Follow-up runs exposed a short restart wait relative to the outstanding platform lease and an IPC listener that kept the recovered child alive after `server shutdown completed`. | Seed production-shaped E1 intent, wait for the actual platform lease, and release the test IPC channel after recovery. Exercise production dispatch, graceful drain, forced exit, quarantine, legacy denial, and no duplicate handoff. Production delivery checks are unchanged. |
| DEF-02 | Original scheduler/lifecycle run produced 4 passes and 1 failure. The stop test invoked a retry timer that replaced its captured cron callback. A malformed internal slot could reach the calendar conversion. | Keep node-cron 3 wall-clock callbacks mapped to canonical UTC slots, validate recovered slots, and reject invalid or closed-week work. Tests cover missing callback arguments, timezone-adjusted callback arguments, and stop during owned work. |
| DEF-03 | Six affected specs reproduced 36 failures and 7 passes. Standalone declarations, direct construction outside Angular DI, and deferred metadata setup failed. | 43 of 43 targeted tests and 980 of 980 full-suite tests passed. Existing assertions and live deferral remain in place. |
| DEF-04 | Prior audit recorded Recruiter creation `201`, missing Developer discovery, and application `409` on the same source baseline. A fresh pre-fix probe was blocked by sandbox loopback `EACCES`. The discover/submit paths required a stored affiliation while Recruiter publication accepted membership fallback. | Affiliated, direct-fallback, and team-fallback HTTP flows pass. Browser evidence covers publication, discovery, application, Recruiter inbox, withdrawal, and null stored affiliation. Regressions cover direct vetoes, revoked grants, inactive actors and teams, cross-tenant precedence including a legacy string tenancy reference, suspension, the 50-result cap, and concurrent authority changes. |
| DEF-05 | The footer linked to `/app/dashboard`, which redirects Super Admin to its own dashboard. The MDI concern was a rendering hypothesis based on two source strings. | Removed the footer link and verified the existing guard and authorized organization navigation at 1440 and 390 px. Saved `mdi-rocket-launch` and `mdi-server` values rendered local SVG in Edge with the font CDNs blocked. |
| DEF-06 | The audit left changes in two historical Admin JSONs. Both old suites defaulted to tracked destinations. An opt-in weekly reliability run exposed the same issue in its historical timing file. The checkout config `core.autocrlf=true` accounts for backend CRLF with LF Git blobs. | Default test output and explicit destinations are isolated. The Admin hashes match opening checkout. The weekly timing file was restored to its original Git blob and LF bytes and remained unchanged in retests. Backend Prettier uses `--end-of-line auto` for changed paths. |
| PERF-01 | Historical run had 27 separated 503s. The controlled reverse-order run reproduced five separated 503s from authentication admission, with write conflicts and commit timeouts. The old harness accepted 503 responses. | The authentication counter now uses a single-document update. The strict harness includes every 503 in latency and error results and fails any affected placement. See Section 6 for results and deployment limits. |

DEF-01 through DEF-06 are **closed** for local acceptance. PERF-01 is **closed for the local workload**. The source inventory maps each finding to its exact changed paths and hashes. [Changed files by finding](SOURCE-HASHES.json)

## 5. Testing and Verification

| Check | Result |
| --- | --- |
| Six Angular specs using `npm test -- --watch=false` with per-file `--include` | Before 7 passed, 36 failed. After 43 passed, 0 failed or skipped. jsdom reported its existing canvas limitation. |
| Full Angular gate using `npm test -- --watch=false` from `frontend` | One full run, 158 files and 980 tests passed. Zero failures or skips. |
| `node frontend/node_modules/typescript/bin/tsc --noEmit -p frontend/tsconfig.app.json` | Exit 0. |
| `npm run build` from `frontend` | Exit 0, complete initial bundle 467.21 kB raw and 117.72 kB estimated transfer, within existing budgets. |
| `node backend/src/scripts/verifyFrontendPerformanceP18G1.cjs --mode verify --p184 --dist frontend/dist/frontend --out backend/verification/platform/p1.8.4/browser-evidence.json` | 10 passed, 0 failed or skipped. Four roles, responsive navigation and saved icons, and a real cross-role hiring journey. No uncaught page errors, zero overflow in measured views. Its partial asset tally was 226,625 raw bytes and 56,379 gzip bytes. The Angular build row carries the complete initial total. [Browser evidence](browser-evidence.json) |
| Sequential Admin, invitation and Recruiter run | 62 passed, 0 failed or skipped. This includes both evidence suites, invitation delivery and revocation, shortlist ownership and privacy, and Recruiter organization and profile authority. |
| Sequential core run | 27 passed, 1 failed, 0 skipped. The recovered API had finished shutdown but the fixture IPC listener remained open. System Health in compiled Edge, real Redis outage and recovery, lease ownership, job applications, and weekly checkpoint reliability passed in this run. |
| Weekly scheduler and lifecycle focused run | `node --test backend/src/tests/core/workerLifecycle.test.js backend/src/tests/weekly-reports/weeklyReportScheduler.test.js` passed 6, with 0 failed or skipped. |
| Focused closure rerun | `node --test --test-concurrency=1 backend/src/tests/core/apiShutdown.test.js backend/src/tests/core/authenticationAdmission.integration.test.js backend/src/tests/jobs/jobApplications.integration.test.js` passed 16 and failed one API-only SIGINT deadline with zero skips. Hiring alone passed all 14 and the atomic counter passed concurrent admission, stored corruption, HTTP 429, and fail-closed Mongo outage checks. |
| Final shutdown rerun | `node --test backend/src/tests/core/apiShutdown.test.js` passed 2, with 0 failures or skips. The readiness probe now consumes and closes the HTTP response with a bounded attempt. API-only SIGTERM and SIGINT completed in 1,229 and 879 ms. Invitation drain finished in 414 ms, forced shutdown exited with code 1 in 15,038 ms, and the recovered worker exited with code 0 in 54 ms. |
| Weekly evidence isolation | `WEEKLY_REPORT_TEST_MONGO=1` with `node --test backend/src/tests/weekly-reports/weeklyReportsReliability.integration.test.js` passed with default temporary output and with `WEEKLY_REPORT_RELIABILITY_EVIDENCE_FILE=backend/verification/platform/p1.8.4/weekly-reliability-evidence.json`. A final default run verified stable original LF bytes. Each run passed 1 with zero failures or skips. Retained generation took 2,753.81 ms and forced replay 215.25 ms. [Weekly checkpoint evidence](weekly-reliability-evidence.json) |

An intermediate hiring regression fixture reused a PDF that an earlier scenario had intentionally deleted. A fresh fixture for the added flows corrected that test-only failure. The final hiring cases used that PDF along with 52 newer wrong-tenant listings to verify filtering before the discovery limit. After the startup and IPC fixture corrections, all 28 core cases passed across the sequential and focused runs. An intermediate Edge launch failed before navigation and left a locked disposable profile. After the lock released, cleanup removed 218 verified task-owned files and their empty directories. The final Edge rerun passed all 10 checks.

The Angular targeted command ran from `frontend`, with these exact arguments.

```powershell
npm test -- --watch=false `
  --include=src/app/shared/components/direct-applications/application-shortlist-ui.spec.ts `
  --include=src/app/features/recruiter/pages/recruiter-analytics/recruiter-analytics.component.spec.ts `
  --include=src/app/features/developer/pages/dashboard/dashboard-request-lifecycle.spec.ts `
  --include=src/app/features/developer/pages/dashboard/dashboard-skill-gap-contract.spec.ts `
  --include=src/app/features/developer/pages/jobs/jobs.component.spec.ts `
  --include=src/app/features/developer/pages/jobs/jobs-internal-tab.spec.ts
```

The targeted backend commands use disposable databases. The `WEEKLY_REPORT_TEST_MONGO` opt-in runs the otherwise skipped weekly tests. The build path enables the optional System Health browser test.

```powershell
$env:WEEKLY_REPORT_TEST_MONGO = '1'
$env:DPA_E2_BROWSER_BUILD = (Resolve-Path -LiteralPath 'frontend/dist/frontend').Path
node --test --test-concurrency=1 `
  backend/src/tests/core/apiShutdown.test.js `
  backend/src/tests/core/authenticationAdmission.integration.test.js `
  backend/src/tests/core/verificationEvidence.test.js `
  backend/src/tests/core/workerLifecycle.test.js `
  backend/src/tests/core/workerRuntime.integration.test.js `
  backend/src/tests/jobs/jobApplications.integration.test.js `
  backend/src/tests/weekly-reports/weeklyReportScheduler.test.js `
  backend/src/tests/weekly-reports/weeklyReportsReliability.integration.test.js
node --test --test-concurrency=1 `
  backend/src/tests/admin/adminRegressionClosure.integration.test.js `
  backend/src/tests/admin/adminSecurityRemediation.integration.test.js `
  backend/src/tests/admin/invitationAuthorityRevocation.integration.test.js `
  backend/src/tests/admin/invitationDelivery.integration.test.js `
  backend/src/tests/recruiter/applicationShortlists.integration.test.js `
  backend/src/tests/recruiter/recruiterOrganizationAuthorization.integration.test.js `
  backend/src/tests/recruiter/recruiterProfileTenantAccess.integration.test.js
```

## 6. Performance and Quality Analysis

Discovery performs one aggregate round trip, joining on Recruiter, organization, membership user, and team identifiers. Authorization filters precede the global 50-result limit. The Developer endpoint has a capped list rather than server-side pagination. The UI derives its counts from that list. There are no added indexes, cache changes, or service calls per candidate job. Production-scale execution plans were not measured.

The worker benchmark used 16 rounds of six authenticated notification reads with 550 ms between rounds, four warmups, and five invitation handoffs. It used a disposable MongoDB 8.2 single-node replica set, loopback, unconfigured Redis, and stubbed mail. Both placements used the same fixture and limits. Angular and other heavy checks were idle. The host exposed eight logical execution slots and 20,279 MiB of memory. Metrics record wall-clock latency, RSS, CPU, event-loop active time, sanitized MongoDB command failures, and pool checkout failures. [Reproduction requests and runtime evidence](worker-placement-evidence.json)

| Run | Placement | Requests | HTTP 503 | p50 ms | p95 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Historical audit | Combined | 96 | 0 | Unrecorded here | 763.8 |
| Historical audit | Separated | 96 | 27 | Unrecorded here | 2,298.1 |
| Before, combined first | Combined | 96 | 0 | 187.7 | 271.5 |
| Before, combined first | Separated | 96 | 0 | 143.1 | 221.3 |
| Before, separated first | Separated | 96 | 5 | 1,633.1 | 2,440.9 |
| Before, separated first | Combined | 96 | 0 | 145.3 | 895.2 |
| After, separated first | Separated | 96 | 0 | 185.4 | 756.0 |
| After, separated first | Combined | 96 | 0 | 141.5 | 204.5 |
| After, combined first | Combined | 96 | 0 | 147.4 | 262.5 |
| After, combined first | Separated | 96 | 0 | 143.1 | 236.4 |
| Final confirmation, separated first | Separated | 96 | 0 | 157.4 | 296.7 |
| Final confirmation, separated first | Combined | 96 | 0 | 143.5 | 248.8 |

The failed separated run returned the allowlisted `authentication-admission-unavailable` reason on all five responses. Its API recorded 216 MongoDB update write conflicts (code 112), 216 `abortTransaction` responses with code 251, and three commit timeout events. Connection pool checkout failures were zero. Both modes had write conflicts even in runs with zero HTTP errors. The failing separated API and worker consumed 4,515 and 1,344 CPU ms, with peak RSS of 264 and 230 MiB. The sample cannot assign each aggregate MongoDB event to a specific HTTP failure or prove host saturation. The 100 measured and warmup requests stayed within the notification limit of 120 and returned no 429s. Redis is outside the authentication limiter's authority. These findings locate the observed failure at the shared MongoDB authentication counter and show why the five responses fail the new gate. [Post-fix request samples](worker-placement-after.json)

The post-fix orders and confirmation recorded 576 measured requests, zero HTTP or transport errors, zero command timeout events, and zero pool checkout failures. Each mode dispatched all five invitations. The remaining write conflicts were recovered and no increase in timeouts, pool limits, admission limits, or retries was required. Use the existing `combined` default for local release acceptance. Separated placement passed the controlled local functional workload and still needs topology-specific staging and SRE qualification before production use.

Benchmark commands ran with `DPA_E21_FRESH=0` for equal lease configuration. Combined-first used `DPA_E21_SEPARATED_FIRST=0` and `node --test backend/src/tests/core/workerResilience.integration.test.js`. Separated-first used `DPA_E21_SEPARATED_FIRST=1` and `node --test --test-name-pattern='total downtime, forced drain and equivalent HTTP load in both placements' backend/src/tests/core/workerResilience.integration.test.js`. Before the counter change, the runs finished 4 passed and 1 failed respectively. Both post-fix commands passed, with 4 and 1 tests respectively and zero skips or failures. The final separated-first command also passed its one targeted case. Historical frontend benchmark pairs were outside the fresh matrix.

## 7. Security and Reliability

No runtime privileges, consent fields, invitation validation, application ownership rules, route guards, API contracts, schemas, dependencies, indexes, or production configuration were changed. Disposable MongoDB and local provider stubs were used. Legacy invitation rows lacking sufficient tenant binding failed safely, so operators should reconcile any such retained records through existing authority checks before reissuing. In-flight uncertain handoffs remain quarantined. No permanent data repair was performed.

The invitation integration suite passed and printed an audit-write interruption during disposable client teardown. Existing Mongoose legacy-option deprecation warnings also appeared. The dedicated E1 assertions still verified transactional intent, single authorized dispatch, revocation, and uncertain outcomes. Observed test teardown warnings do not establish production audit delivery reliability.

AI provider ordering, pricing and usage ledger, reconciliation, and Prometheus routes were outside the changed path. Their previous acceptance evidence is retained. Production alerts, vendor billing, and provider checks were not run. [Prior integration and operational gates](../p1.8-integration/MASTER-REPORT.md)

## 8. Production Readiness

| Requirement | Status | Evidence | Owner | Remaining action |
| --- | --- | --- | --- | --- |
| Local role, lifecycle and build acceptance | **PASS** | Sections 4–6 | Engineering and QA | Retain the verified source and evidence for review. |
| Approved deployed topology and configuration | **BLOCKED** | Local `combined` and `api` plus `worker` fixtures only | Deployment | Supply redacted service roles, worker flags, MongoDB and Redis topology, and rollback configuration. |
| Worker scrape, Prometheus rules, Alertmanager and log retention | **BLOCKED** | Existing alert rules and retained fail-closed application metrics evidence | SRE | Validate rules with `promtool`, configure worker scraping and routing, confirm an alert receipt, and document retention. |
| Approved vendor costs and billing reconciliation | **BLOCKED** | Synthetic accounting and reconciliation evidence only | Finance and FinOps | Approve pricing schedules and supply a matched real UTC billing export for active providers. |
| Staging exercise and production sign-off | **BLOCKED** | Production-only, unrun | Release and Operations | Run an approved staging soak with real deployment topology and obtain Deployment, SRE, and Finance sign-off. |

## 9. Git and Repository Preservation

Preflight used `git branch --show-current`, `git rev-parse HEAD`, `git status --short --untracked-files=all`, `git diff --name-status`, `git diff --cached --name-status`, `git ls-files --others --exclude-standard`, and `Get-FileHash -Algorithm SHA256 -LiteralPath (git rev-parse --git-path index)`. The opening index SHA-256 was `4eff1e8fdd95737d6482b89c8849088f25c29b2ec24234a92160002c5c082f65`. Opening staged, unstaged and untracked inventories were empty because the prior evidence updates were already committed. The two historical files remained in place.

The 160 source SHA-256 values in the prior inventory were independently compared with opening HEAD blobs using `git cat-file --batch`. All 160 matched. Formatting was scoped to the changed paths. `node frontend/node_modules/prettier/bin/prettier.cjs --write` and `--check` used the frontend configuration for eight frontend files. The same executable formatted and checked 21 backend files with `--no-config --single-quote --end-of-line auto --print-width 100`, `--trailing-comma all` for weekly reports, and `--trailing-comma none` for the other backend paths. All source formatting checks and `node --check` for each changed backend script passed. An explicit `--end-of-line lf --check` comparison on the CRLF shutdown test returned 1 as expected. The matching `auto` check passed. No Git settings were edited.

Closing branch was `fix/p1.8-integration` at the same `9273986197c1ad0347ef7a89e72cec218c4611a3` HEAD. Closing inventory was 24 tracked source modifications and 11 untracked entries, consisting of five new source files and six phase verification artifacts. There are zero staged changes, repository moves, or repository deletions. The raw index SHA-256 changed to `588a7ea2f3d0b772ddffa137f6877e914259de5f237595c6fbd955615258c09c` after Git refreshed working-copy stat data during the weekly evidence restoration check. `git diff --cached --name-status` remained empty. Both `git diff --check` and `git diff --cached --check` exited 0. Exact changed paths, the mapping by finding, opening Git blob hashes, closing raw and normalized source hashes, and evidence hashes are in the source inventory. Its raw SHA-256 is `791104697e01e42b25186ab702c3ebc9d8519a0a61c6b30f5145c41ad46c8b24`. [Source and evidence hashes](SOURCE-HASHES.json)

| Historical evidence | Opening and closing raw SHA-256 |
| --- | --- |
| `backend/verification/admin/p1.6a.2/raw-audit-inspection.json` | `f0705a97b5c3659e6158b8709b19401a482df46a7bc19bd4cf66f8f75cd2af87` |
| `backend/verification/admin/p1.6c.3.1/backend-evidence.json` | `eb7adbac676aadf86ef94df1af87390c508eacb589c435d7cdcac14b3b15fb31` |
| `backend/verification/weekly-reports/finalization/mongo-results.json` | `0a56db62bd2fefb5aadb744df6241eadf1b9aa68e33c0158b14a81187b55312a` for the restored original LF blob, unchanged by the final run |

The first opt-in weekly test run changed two timing values in its tracked historical evidence. The opening tree was clean, and the observed diff contained only values emitted by the task's test. Those bytes were restored from the original Git blob without Git reset or staging. The retest artifact was written to the phase directory, and the last default run retained the historical SHA-256 above.

## 10. Remaining Work

| Priority | Dependency and owner | Action and acceptance criteria |
| --- | --- | --- |
| P1 | Deployment, SRE and Finance | Deliver the configuration, validated observability, approved pricing, and billing evidence in Section 8. Release verifies it against an approved staging run. |
| P2 | Messaging Operations, if legacy records exist | Inspect sanitized records through approved operators. An authorized reissue requires current inviter and tenant authority and a decision on any uncertain prior handoff. |

## 11. Next Implementation Phase

The next phase requires separate user authorization and owner-provided production evidence.

```text
# DPA — Production qualification after P1.8.4

Read AGENTS.md and backend/verification/platform/p1.8.4/MASTER-REPORT.md.
Confirm the authorized source, destination, and staging access. Preserve repository and data state.
Collect Deployment's redacted worker roles, flags, MongoDB and Redis topology, and rollback configuration.
Have SRE validate Prometheus rules, worker scraping, Alertmanager delivery and log retention.
Have Finance approve model prices and reconcile matched real UTC billing exports for the active providers.
Run the approved staging soak with equivalent request and worker workloads, report all HTTP errors,
and verify invitation lease recovery, hiring authority changes and authenticated admission.
Record evidence, ownership and remaining blockers in the 12-section phase master report.
Deployment, production writes, and merge require separate explicit authorization.
```

## 12. Final Verdict

**Local release acceptance PASS for the combined default. Production qualification BLOCKED.** All six defects are closed. The controlled separated-mode workload passed locally after the admission fix. The next phase is production qualification after the required owner evidence and separate approval.
