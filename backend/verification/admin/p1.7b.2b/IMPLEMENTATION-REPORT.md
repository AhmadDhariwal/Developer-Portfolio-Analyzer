# P1.7B.2B — Organization Membership & Account Reconciliation

Implemented on the authorized existing `fix/superadmin` branch. PR target: not applicable; no branch integration requested. No commits, pushes, deployments, permanent database mutations, dependencies, schemas, endpoint shapes, invitation lifecycle, account deletion, ownership-transfer workflow, or structured platform auditing changes were made.

## Plan and completion criteria

1. Verify branch, applicable instructions, Git/index state and existing user work; inspect account creation/update, team assignment, models and tenant/session authority paths.
2. Implement a focused transaction service using the existing organization capacity fence and raw account/membership authority fences.
3. Exercise account moves/removal, role transitions, direct/team membership states, capacity, session invalidation, deterministic concurrency and rollback on disposable replica sets.
4. Finalize: format explicit changed source paths in write/check modes; remove only verified task-owned obsolete temporary logs; rerun affected tests, syntax, formatting and Git whitespace checks; retain evidence and verify Git preservation before reporting completion.

## Resulting behavior

- Super Admin account updates reconcile memberships only when the effective account role or organization affiliation changes. Unrelated and identical updates preserve membership documents byte for byte.
- Creation and affiliation changes do not synthesize direct organization or team grants. Missing direct memberships remain missing, retaining the established affiliation-only Admin compatibility on legacy Admin endpoints. Governance endpoints continue to require their established exact ownership/direct Admin authority.
- Organization moves/removal disable obsolete active/invited membership records. Records, IDs, invitation attribution and joined timestamps remain available as historical evidence. Already-disabled rows retain their status and membership role.
- Surviving direct/team `admin` and `manager` grants become `member` on an actual account-role transition. A role promotion does not manufacture organization Admin or Team Manager authority. Explicit grants remain independent when the account role is unchanged.
- Valid teams in the destination survive when the destination direct membership is active or absent. Missing, inactive, mismatched or foreign team assignments are disabled. A disabled/invited direct destination membership does not allow old active teams to bypass that restriction.
- Exact organization ownership blocks organization removal/moves or role changes that would leave the owner ineligible. The request returns 409; it never transfers ownership. Ownership is reread on transaction retry.
- Destination admission checks organization existence/suspension. Cleanup can revoke grants in suspended or deleted source tenants without admitting access there. Recruiter creation, moves, role entry and reactivation enforce the persisted platform recruiter policy and active recruiter capacity under the shared organization fence.
- Team assignment is transaction protected, scoped to an active Recruiter and team in the same available organization, creates only member authority, preserves the existing read-only idempotent response, and rejects disabled/invited grants instead of reactivating them. The existing unique membership index remains the duplicate backstop.
- Account fields, membership reconciliation, organization/team/membership fences and session revision changes commit or roll back together. The accepted P1.7B.2A deactivation, reactivation, revision-zero, password/email/role/organization invalidation and stale-update conflict behavior is retained. Toggle-active retains its string organization ID response contract.
- Private jobs, immutable applications/resume bytes, invitation records and historical audit records are not reassigned, rewritten or deleted. Tests compare their raw documents before and after a move.

## Concurrency and transaction boundaries

The service compares the original account role, affiliation, email, active state and session revision. It uses deterministic organization ordering and the existing timestamp capacity fence; membership and team authority are fenced in the same session. Conflicts retry the transaction with fresh membership/ownership reads. An account change after the initial decision returns 409 instead of overwriting the newer authority state.

The organization fence helper adds an internal, default-off cleanup option. Existing callers retain strict organization admission behavior. No permission fields or indexes are added to schemas. Raw internal `governanceAccessRevision` writes follow the existing authority-fence convention.

Evidence covers a grant created after a stale membership read, direct revocation during reconciliation, explicit tenant promotion racing a role transition, competing recruiter capacity entrants, concurrent duplicate assignments, account authority conflicts and an ownership change committed during the transaction. A later explicit promotion may survive as a separately authorized operation; an earlier elevated grant is attenuated by the account transition.

## Verification and retained evidence

Final focused run: **112 passed, 0 failed, 0 skipped** across the six selected test files. All five changed source files pass `node --check` and the explicit-path Prettier check after formatting in write mode. Staged and unstaged Git whitespace checks pass. The final focused run and static checks were performed after the task-owned temporary log cleanup.

- [TEST-EVIDENCE.json](TEST-EVIDENCE.json): exact command, final counts, cleanup and structured reconciliation/session outcomes.
- [focused-tests.tap](focused-tests.tap): complete final focused test output.
- [MEMBERSHIP-RECONCILIATION-MATRIX.md](MEMBERSHIP-RECONCILIATION-MATRIX.md): decisions by affiliation, role and membership state.
- [TRANSACTION-ROLLBACK-EVIDENCE.json](TRANSACTION-ROLLBACK-EVIDENCE.json): rollback and concurrency outcomes extracted from the final run.
- [CHECKS.json](CHECKS.json): changed-file syntax, formatter and staged/unstaged whitespace results.
- [file-inventory.json](file-inventory.json): exact changed, added, retained, moved and deleted paths with hashes.
- [git-preservation-report.md](git-preservation-report.md), [git-preflight.json](git-preflight.json) and [git-final.json](git-final.json): index/working-file preservation and its explicit limitation.

Run from `backend`: `node src/scripts/verifyAccountMembershipReconciliation.cjs`. Each selected suite uses its own disposable loopback MongoDB replica set. Redis checks are skipped because Redis behavior is unaffected. Angular, browser and production build verification are skipped because this task changes no frontend source; pre-existing staged frontend work is preserved.

The first sandboxed attempt failed before assertions with loopback `EACCES`; the authorized local test run succeeded. One development attempt exposed a missing synthetic fixture password; the fixture was corrected before the passing run. Superseded task-owned development logs are summarized in the final evidence and removed during finalization.

## Scope and limitations

No migration scans or repairs unrelated existing accounts. Reconciliation applies to the requested account when its effective role/affiliation changes. Ordinary profile updates deliberately do not normalize historical grants. Separate explicit membership-authority operations retain their established semantics. Standalone MongoDB is not a supported fallback for these multi-document writes: a transaction-capable replica set is required and failures do not permit best-effort writes.

The first read-only Git status listed three pre-existing untracked P1.7B.2A.1 logs. They were absent by the later preflight hash capture, before implementation edits. This task did not delete or modify those paths, and their original contents were unavailable for preservation verification. The preservation report lists the exact paths. All baseline-hashed staged files and the index are checked separately.

Work stops at P1.7B.2B; P1.7B.2C is not started.
