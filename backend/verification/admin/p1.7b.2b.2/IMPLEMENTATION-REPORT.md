# P1.7B.2B.2 — Legacy Recruiter Membership Authorization Correction

## Scope and plan

Authorized source/current branch: `fix/superadmin`. PR target: not applicable; no integration requested.

1. Verify repository instructions, branch and staged/unstaged work; hash existing user artifacts before editing.
2. Inspect `organizationContext`, all `requireOrganizationContext` consumers, legacy Recruiter routes, Recruiter Hub and their role/tenant gates.
3. Extend the existing non-active direct-membership check to Recruiters without changing membership grants, accepted reconciliation, other account-role restrictions or context metadata.
4. Verify real legacy/Hub/Admin HTTP behavior and middleware fallback on disposable MongoDB replica sets; run only directly affected regressions.
5. Finalize with explicit-path formatter write/check, syntax and Git whitespace checks, task-owned artifact review, exact inventory and Git preservation evidence.

## Defect and correction

Previously, `organizationContext` rejected a disabled/invited direct organization membership only for account role `admin`. A Recruiter with an affiliated organization could therefore pass the shared middleware and reach legacy `GET /api/recruiter/dashboard` despite an explicit direct membership revocation. Modern services had additional checks, producing inconsistent results.

The production change extends that existing membership-status check to account role `recruiter`. A direct row is queried with `{ userId, organizationId, teamId: null }` without filtering out disabled or invited states. When present, any status other than `active` denies context before downstream handlers run. The same check covers affiliation and membership-fallback resolution, so an active team cannot bypass an explicitly non-active direct row.

Missing direct membership remains compatible with existing affiliation-only access. Active direct membership remains authorized. The existing Recruiter `membershipRole` context metadata is preserved, including team-only fallback; the Admin metadata behavior is unchanged. Developer context behavior, Super Admin generic bypass and the separate Recruiter/Admin account-role gates are unchanged.

No membership writes, new roles, schemas, dependencies, API shapes or authority grants are introduced by this correction. Existing authorization services may still advance their established internal transaction fences on authorized requests. Tests compare membership authority fields before and after allowed requests and raw membership/job documents around denied requests. The pre-existing resolver's unrelated legacy data-repair paths are not redesigned.

## Affected legacy endpoints

All routes below are mounted at `/api/recruiter` and consume the shared organization-context middleware:

| Method | Path             | Middleware placement                                                   |
| ------ | ---------------- | ---------------------------------------------------------------------- |
| GET    | `/dashboard`     | Shared router gate                                                     |
| GET    | `/candidates`    | Shared router gate                                                     |
| GET    | `/candidate/:id` | Shared router gate                                                     |
| POST   | `/job`           | Shared router gate                                                     |
| GET    | `/jobs`          | Shared router gate                                                     |
| PUT    | `/job/:id`       | Shared router gate                                                     |
| DELETE | `/job/:id`       | Shared router gate                                                     |
| POST   | `/match`         | Shared router gate                                                     |
| POST   | `/ai-rank`       | Shared router gate                                                     |
| GET    | `/capabilities`  | Explicit organization-context middleware before the shared router gate |

Both Recruiter route families first require an exact Recruiter account via `requireRecruiterTenant`; they do not inherit the generic Super Admin role bypass. Ordinary routes additionally enforce the existing platform recruiter-access setting. Capabilities keeps its existing placement before that platform gate.

The same resolver is consumed by `/api/recruiter-hub`: candidate, job/application, match, shortlist, analytics, activity, comparison and profile routes, plus its separately registered capabilities route. The correction applies uniformly at their router entry. `/api/admin` and `/api/admin-console` retain their existing exact Admin account gate and direct-membership enforcement.

## Verified behavior

| Recruiter state                                 | Legacy endpoints                                               | Hub compatibility                                  |
| ----------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------- |
| No direct row, valid affiliation                | Authorized read endpoints return 200                           | Authorized read endpoints return 200               |
| Active direct row                               | Authorized read endpoints return 200                           | Authorized read endpoints return 200               |
| Disabled direct row                             | 403 before handlers                                            | 403 before handlers                                |
| Invited direct row                              | 403 before handlers                                            | 403 before handlers                                |
| Disabled/invited direct row plus active team    | 403, including membership fallback without affiliation         | 403; team cannot bypass                            |
| Team-only fallback, no direct row               | Existing access retained                                       | Existing access retained                           |
| Suspended organization plus active direct grant | 403                                                            | 403                                                |
| Account moved A → B                             | Fresh session uses B direct status; A grants remain reconciled | Same destination behavior; old session returns 401 |

The new HTTP suite exercises all ten legacy routes for denial, nine representative Hub reads, positive legacy/Hub reads, fallback behavior, suspension, all four destination direct states after real Super Admin moves, Admin missing/active/disabled/invited behavior, exact role gates and generic Developer/Super Admin compatibility. Existing Recruiter HTTP tests verify authorized legacy job creation/update/deletion/matching and Hub workflows.

## Evidence and finalization

Final focused result: **92 passed, 0 failed, 0 skipped**. Both changed source files pass syntax and Prettier checks, and task-owned Git whitespace checks pass. The whole-index whitespace check reports three pre-existing Markdown hard-break/trailing-space lines (3–5) in staged `backend/verification/admin/p1.7b.2b.1/FINAL-INDEPENDENT-ACCEPTANCE.md`. That historical user artifact and the index are preserved unchanged; it is not reformatted by this correction.

- [TEST-EVIDENCE.json](TEST-EVIDENCE.json): final focused test counts, exact command and structured HTTP outcomes.
- [focused-tests.tap](focused-tests.tap): full retained focused test output.
- [CHECKS.json](CHECKS.json): source syntax, explicit-path formatter write/check, whitespace and finalization review.
- [file-inventory.json](file-inventory.json): exact task-owned paths, hashes and moved/deleted lists.
- [git-preservation-report.md](git-preservation-report.md), [git-preflight.json](git-preflight.json), [git-final.json](git-final.json): existing user-file and complete staged-diff preservation.

Only the new authorization suite and existing Recruiter HTTP, membership reconciliation, Super Admin API tenant authorization and Admin scope/authorization suites are selected. MongoDB is disposable and transaction-capable. Redis, full Angular, browser, production build and application-wide regressions are excluded because those sources/behaviors are unaffected.

No commits, pushes, deployments, permanent database writes or changes to the accepted reconciliation implementation. No P1.7B.2C work is started.
