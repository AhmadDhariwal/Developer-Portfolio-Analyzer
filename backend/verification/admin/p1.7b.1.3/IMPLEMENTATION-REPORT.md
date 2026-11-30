# P1.7B.1.3 — Membership accuracy remediation and local verification

Implemented on the requested `fix/super-admin` branch at `9fde4fa51cb17d8cce1ad90e0e14ae7928411da7`. No PR target applies. This report records implementation and local verification; it does **not** claim independent acceptance. P1.7B.2 was not started. No dependencies, schemas, migrations, commits, pushes, or deployments were introduced.

## Membership display and API

Organization Details now displays **Account** and **Direct organization membership** as separate definition terms and descriptions. Account Active/Inactive comes from `User.isActive`. Membership status comes from the persisted `Membership` for the displayed organization and user with `teamId: null`. Team records never supply the direct organization status. The existing Admin directory continues to represent account affiliation and account role; it does not become an authority directory.

The additive Admin response fields are `hasDirectOrganizationMembership` and `directOrganizationMembershipStatus`. Existing memberships retain the schema's exact `active`, `invited`, or `disabled` value. Absence is represented by `false` and `null`, and the UI explicitly says “No direct membership record (account affiliation only)”. The existing `isActive` field remains the account flag. No new membership state or permission is inferred. An unbound account is excluded from an organization's affiliated Admin directory.

Backend and Angular cases cover active/active, active/disabled, inactive/existing, affiliation without membership, account without membership, and team membership without direct membership. Additional cases cover `invited` and disabled direct membership alongside active team membership. Negative authorization checks remain in place. API evidence records seven distinct Admin cases; the browser fixture verifies six visible cases and exclusion of an unbound account.

- [API evidence](membership-status-api-evidence.json)
- [Real-stack API evidence](browser/membership-api-evidence.json)
- [UI labels, accessibility tree, layouts, and actions](browser/membership-ui-evidence.json)

## Invitation consumption race

The existing acceptance/revocation test now deterministically exercises both winners. Both requests reach the real pending-state compare-and-set queries before either is released. A test-only query-execution barrier releases the selected winner, waits for its committed response, then releases the loser. Real transactions, session fencing, authorization, and database updates remain intact.

Acceptance wins with HTTP 200 versus revocation 409, persisted `accepted`, and exactly one active direct `member` membership in the intended organization. Revocation wins with HTTP 200 versus acceptance 400, persisted `revoked`, no membership, and no account affiliation change. Each run has exactly one successful request audit and one denied request audit. These handlers emit no consumption notifications, and the notification count remains unchanged. The broader suite also retains repeated-acceptance and transaction rollback coverage.

[Machine-readable invitation concurrency evidence](invitation-concurrency-evidence.json)

## Redis cold-start diagnosis

The original failure was reproduced on an owned disposable WSL Redis and disposable MongoDB. The unchanged 100-attempt poll expired after 14,181 ms and 100 connection errors, before any HTTP response. The original source snapshot and failure remain in [original-platformSettingsWorkers.test.js.txt](original-platformSettingsWorkers.test.js.txt) and [redis-original.log](redis-original.log). The prior P1.7B.1.2 original failure and its 20,194 ms observation were preserved unchanged.

Two diagnostic observations also exposed the fixture's separate 15-second deadline: it started the operation timer while a newly forked worker was still importing modules. That failure occurred before the API cold-start assertion; it was not treated as a successful cold-start retry. [Retained observation failure](redis-observe.log)

The application awaits synchronous route imports, MongoDB connection, bounded Redis initialization, and verified settings warmup before listening. Existing limits are Mongo selection 30 seconds, Redis startup 4 seconds, and settings reads 5 seconds. The existing real-stack browser harness already uses a 60-second startup budget. There is no newly asserted production startup SLO.

The test correction separates worker readiness from the unchanged 15-second operation deadline using an IPC readiness acknowledgement. API startup now uses a measured wall-clock 60-second budget consistent with the existing real-stack harness, checks process survival, and bounds each HTTP attempt to one second. It still requires stored maintenance mode to return 503, Super Admin settings to reject unauthenticated access with 401, normal authentication enforcement after maintenance is lifted, Redis propagation, missed-notification Mongo fallback, restart persistence, and fail-closed expired settings. Redis and readiness were not bypassed.

Three fresh disposable runs passed:

| Run                        | Imports complete | Mongo connected | Redis connected | Listening | Maintenance response |
| -------------------------- | ---------------: | --------------: | --------------: | --------: | -------------------: |
| 1, full dedicated suite    |        26,458 ms |       26,558 ms |       27,698 ms | 28,584 ms |       31,628 ms, 503 |
| 2, clean worker repetition |        14,685 ms |       14,759 ms |       16,043 ms | 16,900 ms |       18,745 ms, 503 |
| 3, clean worker repetition |        10,382 ms |       10,414 ms |       10,724 ms | 10,817 ms |       12,646 ms, 503 |

Phase times start in the opt-in preload; response times start in the parent after forking. They are separate clocks. Imports dominate the measured delay; Mongo connection, Redis synchronization, and settings warmup do not account for the original polling expiry. No application readiness defect was confirmed, so application startup and authorization were left intact.

The first corrected dedicated suite passed all six tests. Reusing its fixed infrastructure port immediately afterward hit Windows/WSL port-release lag. The two subsequent worker repetitions allocate different free ports and each start a new Redis process; neither reuses shared Redis. The disposable infrastructure suite alone retains its required fixed port, with an occupied-port refusal.

[Run 1](redis-clean-1.log) · [Run 2](redis-clean-2.log) · [Run 3](redis-clean-3.log)

## Real-stack browser verification

Chrome used compiled Angular production output, real Express in API-only mode, real login, and a disposable MongoDB replica set. The harness verified independent statuses, missing membership, team-only membership, `invited`, unbound-account exclusion, and persisted suspension/reactivation. Desktop 1440 px and mobile 390 px were verified in Light and Dark themes. All four layout probes found zero clipped elements and no horizontal overflow. The accessibility tree retains explicit terms and definitions; status meaning does not depend on color. No page errors were observed. This is scoped accessibility regression evidence, not a comprehensive WCAG certification.

- [Desktop Light](browser/screenshots/membership-1440-light.png)
- [Desktop Dark](browser/screenshots/membership-1440-dark.png)
- [Mobile Light](browser/screenshots/membership-390-light.png)
- [Mobile Dark](browser/screenshots/membership-390-dark.png)

## Regression and finalization

| Check                                                                                                                | Result                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Super Admin, Admin/tenant authorization, invitation/governance, recruiter, audit and notification backend regression | 202 passed; zero failed, cancelled, or skipped             |
| Final changed backend suites after cleanup/formatting                                                                | 37 passed; zero failed, cancelled, or skipped              |
| Dedicated Redis suite                                                                                                | 6 passed; zero failed or skipped                           |
| Fresh Redis worker repetitions                                                                                       | 1 passed in each of two additional runs                    |
| Full Angular, controlled concurrency                                                                                 | 937 passed across 153 files                                |
| Final Angular rerun after cleanup                                                                                    | 937 passed across 153 files; zero failed                   |
| Final TypeScript, backend Node syntax, source Prettier write/check                                                   | Passed                                                     |
| Production build                                                                                                     | Both builds passed, including the final post-cleanup build |
| Git worktree and index whitespace                                                                                    | Passed                                                     |

The initial backend attempt failed because the sandbox denied loopback MongoDB connections (`EACCES`); the disposable-infrastructure run with loopback access passed. The first focused API run exposed an expected fixture-count/allowlist assertion that needed the new Admin fixtures and additive fields; the corrected broad suite and final focused suite both passed. These original results remain retained.

The initial full Angular run had 935 passes and two existing five-second timeouts in Career Sprint and Integrations Marketplace. Two subsequent full runs preserved the deadlines and disabled file parallelism; all 937 tests passed in each. In the first controlled run, cumulative jsdom environment time dropped from 4,142.65 seconds to 16.00 seconds and imports from 215.03 seconds to 28.36 seconds. The final run took 58.77 seconds overall with 2.12 seconds of cumulative environment setup. This supports workstation worker contention as the cause. Neither unrelated test nor its timeout was changed. The original failed full run remains in `angular.log`; this is not a pass claimed from isolated retries. Existing jsdom canvas notices, Mongoose deprecation warnings, and production stylesheet budget warnings remain outside this task's scope.

Source formatting used the installed Prettier executable with explicit paths, frontend configuration, and the same backend write/check options (`singleQuote`, no trailing commas, 100-column width, automatic line endings). Reusable verification tools are in existing script folders. Two verified task-owned temporary logs were deleted; no source, screenshot, historical evidence, or unrelated work was deleted or moved. [Cleanup record](cleanup.json)

## Preservation and deliverables

The initial Git branch and working-tree/index state were inspected before edits. Before-edit hashes of changed sources are retained separately. The initial whole-tree sandbox PowerShell hash scan was too slow and was superseded by an explicit broad snapshot during verification; it is not represented as a before-edit whole-tree snapshot. Prior acceptance preflight comparisons verify untouched pre-existing user changes, and the full index is checked byte-for-byte against that retained preflight.

Legacy backend tests rewrote six tracked historical reports using their default output paths. Three were detected during execution and three by the final whole-snapshot hash check. Those exact files were clean at initial preflight. This run's outputs were copied into the new task evidence directory, and the historical bytes were recovered from HEAD against recorded SHA-256 values. The runner now selects task-specific destinations for future runs. The application concurrency test gained an optional evidence-file environment variable because it previously hardcoded its historical destination; its lifecycle assertions are unchanged, and its separate final rerun passed all seven tests. No pre-existing user edit was recovered or overwritten. [Recovery provenance](legacy-test-evidence-recovery.json)

Historical manifests are checked against current files with exact differences retained. Older manifests already contain superseded source versions and missing historical paths; those are not reconstructed or silently called matches. The P1.7B.1.2 evidence inventory remains 51/51 matching. Current task source changes intentionally supersede five entries of the P1.7B.1.1 inventory. Final preservation results and the exact changed/added/deleted path inventory accompany this report.

- [Full regression evidence](regression-results.json)
- [Historical SHA-256 comparisons](historical-inventory-verification.json)
- [Git preservation report](git-preservation-report.md)
- [Exact file inventory and SHA-256 values](file-inventory.json)

The only remaining acceptance step is independent review of the retained implementation and local evidence. No independent acceptance verdict is asserted here.
