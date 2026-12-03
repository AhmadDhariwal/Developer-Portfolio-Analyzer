# DPA P1.7B.2A.1 — Final Independent Account Lifecycle Acceptance

**Verdict: PASS**

All eight P1.7B.2A account lifecycle and session security requirements independently pass on the verified `fix/superadmin` checkout (`18fd8f32ba03781aa7bab3ba39f7bc9ebe56a54b`, whose Git tree `2abf5d05e691003193811054efd838f31d66d7ea` is byte-for-byte identical to `origin/fix/super-admin` at `10fb6e96d5d445fadb82ff86a2f676c76e7b76a5`). Zero application source files or existing tests were altered, zero permanent database writes occurred, and P1.7B.2B was not started.

---

## 1. Independent Verification Summary (8 / 8 Passed)

Evidence is backed by [run-independent-lifecycle-acceptance.cjs](run-independent-lifecycle-acceptance.cjs) ([independent-api-evidence.json](independent-api-evidence.json)) against real Express route stacks (`/api/auth`, `/api/super-admin`, `/api/admin`, `/api/admin-console`, `/api/recruiter`, `/api/recruiter-hub`, `/api/dashboard`, `/api/profile`, `/api/tenant`, plus `attachOptionalUser` and `optionalProtect`) and disposable MongoDB replica sets, alongside the existing backend suites in [TEST-EVIDENCE.json](TEST-EVIDENCE.json).

1. **Existing JWT before deactivation (`PASS`):**
   - Verified across Admin, Recruiter, and Developer accounts via real `POST /api/auth/login` (initial JWT claim `sessionRevision: 0`, response payload omits `sessionRevision` and `password`).
   - Pre-deactivation tokens returned HTTP `200` on their authorized role endpoints, `/api/profile/me`, `/api/dashboard/summary`, `/api/optional-auth-probe` (`authenticated: true`), and `/api/optional-protect-probe` (`200`).
2. **Access denial after deactivation (`PASS`):**
   - Verified for both `PATCH /api/super-admin/users/:id/toggle-active` (`toggleUserActive`) and `PATCH /api/super-admin/users/:id` with `{ isActive: false }` (`updateUser`).
   - Pre-deactivation JWTs (`sessionRevision: 0`) returned HTTP `401` across protected role routes, `/api/profile/me`, `/api/dashboard/summary`, and `optionalProtect`, while `attachOptionalUser` returned `authenticated: false`.
   - Current-revision JWTs (`sessionRevision: 1`) issued for an inactive user returned HTTP `403` (`req.user.isActive === false`).
   - Inactive password login returned HTTP `403` for valid credentials and `401` for invalid credentials (no status leakage).
3. **Old JWT remains invalid after reactivation (`PASS`):**
   - Reactivation via both `toggle-active` and `PATCH /api/super-admin/users/:id` (`{ isActive: true }`) retained `sessionRevision: 1` in MongoDB without resetting or incrementing it.
   - Pre-deactivation JWTs (`sessionRevision: 0`) remained rejected with HTTP `401` across all protected and optional-auth routes after reactivation and after subsequent fresh login.
   - Multi-cycle deactivation/reactivation (`0 -> 1 -> 2`) confirmed both `rev 0` and `rev 1` JWTs stayed rejected (`401`).
4. **New login succeeds after reactivation (`PASS`):**
   - Fresh `POST /api/auth/login` after reactivation succeeded with HTTP `200` and issued a new JWT carrying `sessionRevision: 1` (or `2` on second cycle), restoring full authorized access (`200`).
5. **Session revision changes correctly (`PASS`):**
   - Deactivation increments `sessionRevision` by `+1`; reactivation leaves it unchanged; idempotent `{ isActive: false }` (already inactive) and `{ isActive: true }` (already active) updates do not increment it.
   - Single-field sensitive mutations (`role`, `organizationId` assign/clear, `email`, `password`) each increment `sessionRevision` by `+1` and immediately invalidate prior JWTs (`401`).
   - Combined multi-field updates (`isActive: false` + `role` + `organizationId` + `email` + `password` in one `PATCH /users/:id`) increment `sessionRevision` once (`+1`).
   - Profile-only and identical authority/status updates (including whitespace/uppercase equivalent email and unchanged `role`/`organizationId`/`isActive`) leave `sessionRevision` unchanged (`200` preserved on existing JWT).
   - Legacy accounts with missing `sessionRevision`/`isActive` fields (`$unset`) accept legacy revision-zero JWTs (`200`), increment cleanly to `sessionRevision: 1` upon deactivation, and reject legacy JWTs (`401`) through reactivation.
   - Concurrent authority changes between read and `findOneAndUpdate` fence cleanly on `accountSessionFilter`, returning HTTP `409` for both `toggleUserActive` and `updateUser` without overwriting the winning state.
   - DTO privacy verified: `sessionRevision` and `password` are never exposed across `/api/auth/login`, `/api/profile/me`, `/api/super-admin/users/:id`, directories, or mutation responses.
6. **Account state persists in MongoDB (`PASS`):**
   - Direct Mongoose/MongoDB `User` queries after every deactivation, reactivation, sensitive update, legacy upgrade, and `409` concurrency check confirmed persisted `isActive` and `sessionRevision` values (`productionDatabaseUsed: false`).
7. **Admin, Recruiter, Developer and Super Admin permissions remain correct (`PASS`):**
   - **Admin:** `200` on `/api/admin/overview`, `/api/admin-console/overview`, `/api/dashboard/summary`, `/api/profile/me`; `403` on `/api/recruiter/dashboard`, `/api/recruiter-hub/jobs`, `/api/super-admin/metrics`.
   - **Recruiter:** `200` on `/api/recruiter/dashboard`, `/api/recruiter-hub/jobs`, `/api/dashboard/summary`, `/api/profile/me`; `403` on `/api/admin/overview`, `/api/admin-console/overview`, `/api/super-admin/metrics`.
   - **Developer:** `200` on `/api/dashboard/summary`, `/api/profile/me`; `403` on `/api/admin/overview`, `/api/admin-console/overview`, `/api/recruiter/dashboard`, `/api/recruiter-hub/jobs`, `/api/super-admin/metrics`.
   - **Super Admin:** `200` on `/api/super-admin/metrics` (for both `super_admin` and normalized `super-admin` alias) and `authorizeRoles` probes; `403` on tenant-exclusive `/api/admin/overview` (`requireAdminAccountRole`) and `/api/recruiter/dashboard` (`requireRecruiterTenant`); `403` on self/peer Super Admin `toggle-active`, `PATCH`, and `DELETE`; `403` for inactive Super Admin on login and protected routes; `401` on stale Super Admin `sessionRevision` JWTs.
8. **No unintended membership or organization changes (`PASS`):**
   - `Organization` documents remained 100% identical across all deactivation and reactivation flows.
   - `Membership` documents remained 100% identical (including `updatedAt`) during `toggleUserActive` across active, affiliation-only, and disabled direct membership accounts (`disabled` direct admins remain denied `403` on `/api/admin/overview`).
   - During `updateUser` deactivation/reactivation on org-affiliated accounts with existing direct memberships, `Membership` authority fields (`organizationId`, `teamId`, `userId`, `role`, `status`, `invitedBy`, `joinedAt`, `createdAt`) remained 100% unchanged; only `updatedAt` updated on the matching direct row when `organizationId` is non-null due to Mongoose `timestamps: true` in the pre-existing `$setOnInsert` upsert block (explicitly outside P1.7B.2A scope).

---

## 2. Test & Check Matrix

| Check                                                               | Scope / Command                                                                                                                                                                                                | Result                                                                     | Evidence                                                                                                    |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Account lifecycle, auth middleware & Super Admin security (Batch 1) | `node --test --test-concurrency=1` (`accountSessionLifecycle`, `profileAccountSecurity`, `platformSettingsSession`, `superAdminApiSecurity`)                                                                   | `30 / 30` passed, `0` failed, `0` skipped (`50.98 s`)                      | [focused-lifecycle-auth.log](focused-lifecycle-auth.log)                                                    |
| Super Admin & tenant authorization regressions (Batch 2)            | `node --test --test-concurrency=1` (`adminSecurityRemediation`, `adminScopeAndAnalytics`, `invitationAuthorityRevocation`, `organizationGovernance`, `adminRegressionClosure`, `tenantAudit`, `recruiterHttp`) | `74 / 74` passed, `0` failed, `0` skipped (`191.85 s`)                     | [affected-regressions.log](affected-regressions.log)                                                        |
| Independent API lifecycle acceptance (disposable MongoDB)           | `node --test --test-reporter=spec run-independent-lifecycle-acceptance.cjs` (post-Prettier)                                                                                                                    | `1 / 1` passed, `0` failed, `0` skipped (`39.08 s` test / `45.69 s` total) | [independent-api.log](independent-api.log) · [independent-api-evidence.json](independent-api-evidence.json) |
| Node syntax checks                                                  | `node --check` on `superAdminController.js`, `accountSessionLifecycle.integration.test.js`, `run-independent-lifecycle-acceptance.cjs`                                                                         | `3 / 3` exit `0`                                                           | [TEST-EVIDENCE.json](TEST-EVIDENCE.json)                                                                    |
| Prettier formatting checks                                          | `prettier.cjs --check` (read-only on P1.7B.2A JS files); `--write` + `--check` on task-owned files                                                                                                             | Exit `0`                                                                   | [TEST-EVIDENCE.json](TEST-EVIDENCE.json)                                                                    |
| Git whitespace checks                                               | `git diff --check -- backend`, `git diff --check`, `git diff --cached --check`                                                                                                                                 | Exit `0`                                                                   | [git-preservation-report.md](git-preservation-report.md)                                                    |
| Frontend & Browser E2E / Redis                                      | Omitted (`git diff --stat 80a50d53..18fd8f32 -- frontend` empty; no Redis dependency in P1.7B.2A)                                                                                                              | Omitted per scope                                                          | [TEST-EVIDENCE.json](TEST-EVIDENCE.json)                                                                    |

_Note on diagnostic runs prior to final pass:_ Initial independent test run `task-135` failed on a script assertion assuming a `developer` promoted to `recruiter` without an `organizationId` could access `/api/recruiter/dashboard` (which correctly returned `403`). Subsequent run `task-155` hit a transient `503` on login after `120.62 s` when host contention triggered the `2000 ms` Mongo transaction timeout in `integrationMongoGovernanceService` (`authRateLimiter` / `authCoordinationService` failed closed with `503`). Clean runs `task-171` (`30.86 s`) and post-Prettier `task-181` (`39.08 s`) passed without errors.

---

## 3. Preservation & Scope Notes

- **Branch Confirmation:** Local branch is `fix/superadmin` (`18fd8f32`) with identical tree `2abf5d05e691003193811054efd838f31d66d7ea` to `origin/fix/super-admin` (`10fb6e96`), explicitly confirmed by the user before writing deliverables.
- **External Mid-Audit Frontend Edits:** `4` unrelated files under `frontend/src/app/features/admin/` were modified externally at `15:39:45–46 +05:00` during Batch 2 execution and left completely untouched (`external-worktree-snapshot.json`).
- **Artifacts & Preservation:** All `37 / 37` baseline files and `4 / 4` external frontend edits match their baseline SHA-256 digests in [git-final.json](git-final.json); all deliverables under `backend/verification/admin/p1.7b.2a.1/` are indexed in [file-inventory.json](file-inventory.json).
- **Next Gate:** P1.7B.2B was not started.
