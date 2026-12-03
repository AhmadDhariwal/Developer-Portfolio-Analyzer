# DPA P1.7B.1.2 independent Super Admin acceptance

**Verdict: BLOCKED**

The 22-operation authorization boundary passed. Organization Details fails the requirement to distinguish account affiliation from current Admin membership. The disposable browser fixture had an active user account whose direct membership in the displayed organization was disabled. Chrome showed that user as `Active` under `Admins` with no status qualifier. Server authorization continued to reject the disabled Admin category. The closure blocker is operator-facing accuracy. [Browser report and screenshot](BROWSER-ACCEPTANCE-REPORT.md)

Worktree audited on `fix/super-admin` at `9fde4fa51cb17d8cce1ad90e0e14ae7928411da7`, including the existing unstaged and untracked P1.7B.1.1 implementation. The Git preflight records the exact checkout. No PR target applies.

The P1.7A architecture and roadmap, the P1.7B.1 implementation and independent QA reports, and the P1.7B.1.1 implementation report informed the scope. Application behavior was examined in the current checkout and tested with new disposable fixtures.

## Platform boundary

The router applies authentication and the Super Admin role perimeter before looking up explicit operation grants and request validation. The 22 operations are enumerated in the security matrix. The current platform suite exercises nine denied actor categories, checks 401 or 403, checks cookie absence and message-only denial responses, and compares persisted domain snapshots. The fixture also checks client authority rejection, existing tenant authority, response projections and sanitized faults. The settings suite exercises independent writes and a forced compare-and-swap conflict.

The two new read APIs have explicit grants. Organization detail takes its scope from the persisted organization ID, applies distinct page parameters, limits projections and counts open jobs by organization. The API exposes account affiliation and the account active flag. The activity API scopes rows to recognized, non-archived platform mutations with no tenant or team assignment. It emits static labels and an event ID, method, HTTP status, and UTC timestamp. Stored routes are used for classification and excluded from the response along with bodies, credentials, IP addresses, actor identifiers and scope identifiers.

The canonical activity route and its legacy redirect share Super Admin authorization. Tenant activity retains its own routes and existing scoped API authorization. Legacy directory requests use the shared 100-item page reader. The component's team and actor subscriptions are canceled on new filter loads. The independent helper tested 205 ordered results, retained filter parameters, no duplicate loads over three pages, and cancellation while page two was pending. The Angular component fixture covers the four directory callers and tenant audit compatibility.

## Historical evidence and regression diagnosis

Current P1.7B.1.1 inventory entries matched 60 of 60. The older independent inventory matched 112 of 113, with the extended platform integration test accounting for the changed hash. P1.7A and P1.7B.1 inventories include superseded source/evidence entries and missing historical files. Their exact results are retained without reconstructing missing artifacts. [Historical inventory verification](historical-inventory-verification.json)

The earlier invitation race failure was an assertion mismatch in the accepted tenant test. It expects a removed document when revocation wins. The current revoke handler uses a pending-state compare-and-set and retains `status: revoked`. The test's earlier assertions already require exclusive success and membership creation only when acceptance wins. A green race run can select the acceptance branch, so it does not establish that the revocation assertion is fixed. [Tenant suite](tenant.log)

The same two historical formatter failures remain in `backend/index.js` and `adminScopeAndAnalytics.integration.test.js`. The recruiter files in the baseline probe passed with automatic end-of-line handling. [Baseline comparison](format-baseline.log)

## Independent execution results

| Suite                                                                      | Result                                                                                                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Platform API and settings session                                          | 11 passed, 0 failed, 0 skipped                                                                                                  |
| Organization Admin and tenant                                              | 42 passed, 0 failed, 0 skipped                                                                                                  |
| Relevant recruiter                                                         | 26 passed, 0 failed, 0 skipped                                                                                                  |
| Audit and notifications                                                    | 35 passed, 0 failed, 0 skipped                                                                                                  |
| Invitation authority and governance                                        | 26 passed, 0 failed, 0 skipped                                                                                                  |
| Dedicated Redis suite                                                      | 4 passed, 1 failed, 0 skipped. The existing maintenance cold-start check received no response within its poll window.           |
| Independent legacy pagination probes                                       | 2 passed, 0 failed                                                                                                              |
| Full Angular                                                               | 930 passed across 153 test files                                                                                                |
| TypeScript, production build, JavaScript syntax and current-scope Prettier | Passed. Existing build budget warnings remained.                                                                                |
| Git whitespace                                                             | Worktree and index passed                                                                                                       |
| Chrome                                                                     | Nine automated workflows completed, six layout checks passed, 16 screenshots. The manual membership semantics criterion failed. |

All positive platform operation responses matched expectations in the disposable Express stack, including actual organization and account mutations, recruiter team assignment/removal, encrypted setting writes, and no cookies on platform operation responses. Scoped cross-organization assignment returned 404. The independently counted open job total matched exactly. Browser record order and independent directory counts matched MongoDB. The Activity Logs projection and timestamps matched the seeded platform records, and the browser also displayed actual mutation events generated by the fixture. [API evidence](API-ACCEPTANCE-EVIDENCE.json) · [Security matrix](SECURITY-ACCEPTANCE-MATRIX.json)

A direct tenant revocation in the disposable Chrome stack confirmed HTTP 200 and persisted status `revoked`. The prior test assertion remains incorrect for that winner branch even though the new sequential suite passed. Both the prior failing and the current passing outcomes are accounted for by the test oracle and race scheduling.

## Scope and preservation

This audit added verification and evidence only. No application or existing test sources were modified. MongoDB and Redis used owned disposable infrastructure. The Git baseline and new evidence hashes are recorded separately. P1.7B.2 remains out of scope.

[Git preservation](git-preservation-report.md) · [SHA-256 inventory](file-inventory.json)

## Maintenance cold-start diagnostic

The unchanged Redis suite retained its failing result. A separate in-memory diagnostic of the same fixture widened only the polling observation window. It measured the first response at 20,194 ms after polling started, after 153 connection errors. That first response was the expected HTTP 503. The original loop waits 100 times with a 100 ms delay. The diagnostic demonstrates that the normal assertion can expire before the API listens in this environment. It does not establish that the original suite now passes or that the startup timing requirement is satisfied. [Original Redis run](redis.log) · [Timing diagnostic](redis-cold-start-diagnostic.log)
