# P1.7B.2A — Account lifecycle and session security

Implemented on the requested `fix/super-admin` branch at `80a50d53d438d68c93aba0efb6fa0facf53261c1`. PR target is not applicable. The initial working tree and index were clean. No commits, pushes, deployments, schema changes, dependencies, or permanent database writes were performed. P1.7B.2B was not started.

## Change

`toggleUserActive` and `updateUser` now increment `User.sessionRevision` atomically with deactivation. Reactivation retains the incremented revision. Existing JWTs therefore remain invalid after reactivation; actual password login issues a token with the current stored revision and works normally.

`updateUser` also increments the revision when role, organization affiliation, email, or password changes. Profile-only edits and identical authority/status values do not increment it. Multiple sensitive changes in one update increment once. Conditional account updates match the observed role, active state, and revision; a concurrent authority change returns 409 rather than allowing a stale write. Missing legacy revisions retain the established revision-zero semantics. The internal revision is not exposed in account DTOs.

Authentication already verifies stored revisions for protected and optional sessions, rejects inactive accounts, and signs newly authenticated sessions with the stored revision. Those authentication functions and all existing role checks remain unchanged. The existing Super Admin self/peer account modification restrictions remain in place.

The existing membership synchronization block is unchanged, including its timestamp behavior. Deletion, invitation handling, auditing, frontend source, and tenant authorization were not modified. Organization-change reconciliation and ownership continuity are outside this task.

## Focused verification

The new real Express / disposable MongoDB replica-set test verifies both account handlers for Admin, Recruiter, and Developer accounts. For every case it checks persisted active state and revision, stale JWT denial while disabled and after reactivation, denial of a current-revision JWT while inactive, inactive password-login denial, successful fresh password login and role access after reactivation, and denial of platform access to non-platform actors. It also verifies email/password/role/organization changes, profile-only edits, legacy JWTs without a revision claim, concurrent authority changes, protected Super Admin accounts, and inactive Super Admin login/session denial.

Affected regression files only:

- `backend/src/tests/admin/accountSessionLifecycle.integration.test.js`
- `backend/src/tests/admin/superAdminApiSecurity.integration.test.js`
- `backend/src/tests/core/platformSettingsSession.integration.test.js`
- `backend/src/tests/profile/profileAccountSecurity.test.js`
- `backend/src/tests/admin/adminSecurityRemediation.integration.test.js`

The original run is retained in `focused-tests.log`. Its failures were a new assertion comparing unchanged membership authority together with the existing changing `updatedAt` timestamp, and an absolute evidence path supplied to a legacy test that joins its configured path to the repository root. The assertion now excludes only that timestamp, and the runner uses a relative task-owned evidence destination. No application change or authorization assertion was weakened to resolve these failures. The complete focused rerun is retained in `focused-tests-final.log`; exact results and sanitized lifecycle observations are in [TEST-EVIDENCE.json](TEST-EVIDENCE.json).

Redis tests were not run because the implementation uses MongoDB account updates and existing JWT checks. Angular tests and production build were not run because no frontend source changed. No browser workflow was required by this scoped request.

## Finalization and preservation

Both changed JavaScript files were formatted in write mode and checked with the installed repository Prettier executable, using identical explicit backend options: single quotes, no trailing commas, 100-column width, and automatic line endings. Both pass Node syntax checks. Worktree and staged whitespace results are retained in the evidence. Existing Mongoose deprecation warnings remain outside this change.

One task-created intermediate formatter log was removed after retaining its replacement; its exact path and original digest are recorded in `cleanup.json`. Original test failure evidence is retained. No source or historical evidence was deleted or moved. The Git index and HEAD are compared with the initial snapshot, and tracked edits are restricted to the account controller. Exact added/changed/deleted paths and SHA-256 values are recorded in [file-inventory.json](file-inventory.json).

[Git preservation report](git-preservation-report.md)
