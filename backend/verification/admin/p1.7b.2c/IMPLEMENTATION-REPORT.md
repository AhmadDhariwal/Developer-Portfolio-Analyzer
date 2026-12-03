# P1.7B.2C — Transactional Account Deletion & Ownership Continuity

## Scope and plan

Authorized/current source branch: `fix/superadmin`. Actual preflight HEAD: `db145fa470bd17cb78893a6bf4b2d07e814ec027`. PR target: not applicable; no branch integration requested. Existing staged and unstaged work is inventoried before implementation in [git-preflight.json](git-preflight.json).

1. Inspect instructions, branch/index/working tree, `deleteUser`, integration deletion transactions, self-service deletion, dependent records, canonical ownership and accepted organization/account/membership fences.
2. Preserve the distinct existing deletion inventories while placing required platform cleanup inside one transaction and sharing ownership/continuity checks with self-service deletion and Super Admin deactivation.
3. Exercise rollback, ownership, administrative continuity, assignment/acceptance races, repeated deletion, stale sessions and historical/private retention on disposable replica sets.
4. Finalize: format explicit changed paths in write/check modes, check syntax and Git whitespace, remove only obsolete task-owned development logs, rerun focused verification after cleanup, hash the final inventory and verify pre-existing work/index preservation.

## Implementation

- `super-admin/services/accountDeletionService.js` reuses `integrationPersistenceService.deleteAccount`, including its snapshot/majority transaction, target account write fence, transaction retry and post-commit cache invalidation. The transaction revalidates the account snapshot used by the controller, checks authority continuity, removes memberships, revokes the existing pending recruiter-recipient invitation set and deletes the account. Required cleanup is sequential within the same session; the former post-transaction `Promise.all` is removed.
- `admin/services/accountContinuityService.js` gathers current affiliation, all account memberships, canonical ownership and pending recruiter-recipient invitation organizations. It acquires the existing organization capacity fences in deterministic order, including unavailable source-tenant cleanup, and uses the established raw membership authority fence when deleting.
- Canonical `Organization.ownerId` references are checked across every organization, independently of account affiliation, direct membership or suspension. Deletion or deactivation that would break ownership returns 409. No owner assignment or transfer is performed.
- Removing the last eligible active direct organization Admin is rejected with 409. Continuity requires another active direct Admin membership backed by an active Admin account; inactive accounts and team-only grants are insufficient. The surviving account and direct grant are fenced inside the transaction. Stale memberships for missing organizations do not invent an ownership/continuity obligation.
- Super Admin `updateUser` and toggle-active reuse their accepted reconciliation/session transaction and call the continuity guard only on actual deactivation. The target's membership records remain byte-identical during unrelated deactivation/reactivation. Existing account CAS, revision-zero compatibility, session revision changes, recruiter capacity and role/affiliation reconciliation remain intact.
- The existing self-service deletion callback reuses the ownership/continuity fences. Its broader ownership inventory, job closure, storage tombstones, durable cleanup receipt and post-commit physical-file cleanup remain unchanged. Its established owner-conflict response message is retained.
- Super Admin self/peer protection remains 403; repeated missing-account deletion remains 404; successful platform deletion still returns `{ "message": "User deleted successfully." }`. Unexpected cleanup errors return the existing sanitized 500 envelope. Successful deletion makes old sessions return 401; failed transactions preserve the original account/session state.

## Retention contract and approval boundary

The two existing deletion paths are intentionally kept distinct:

| Record class                                                                     | Super Admin deletion                                                       | Existing self-service deletion                                                         |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| User and integration connection/insight/log/linked-profile records               | Removed atomically                                                         | Removed atomically                                                                     |
| Memberships of the deleted account                                               | Removed atomically, including inactive rows                                | Existing owned-model cleanup remains transactional                                     |
| Pending recruiter invitations addressed to the deleted account email             | Existing selector revoked atomically                                       | Existing self-service invitation lifecycle unchanged                                   |
| Accepted invitations, non-recruiter invitations and outbound inviter attribution | Preserved under established platform contract                              | Existing retention unchanged                                                           |
| Historical organization audit records                                            | Preserved                                                                  | Preserved                                                                              |
| Private job/application ownership and immutable application/resume evidence      | Raw records preserved byte for byte; no reassignment or new closure policy | Existing job closure retained; ownership IDs and private application evidence retained |
| Other personally owned profile/analysis/domain data                              | Existing platform inventory remains unchanged                              | Existing explicit owned-data inventory removed                                         |
| Physical files and object-storage cleanup                                        | No new cascade                                                             | Existing post-commit cleanup/receipt workflow retained                                 |

Accepted invitations/grants created while an inviter was authorized remain historical evidence; deletion does not retroactively erase accepted recipient grants. Existing acceptance validates the inviter through its account and direct-membership fences, so a deleted inviter cannot authorize a later acceptance. Pending generic invitations and email reuse retain their established lifecycle semantics; no invitation redesign is introduced.

Changing Super Admin deletion to the full self-service cascade, changing retained job/application policy, introducing ownership transfer or extending invitation revocation semantics would require explicit approval. None is silently implemented in this slice. No schemas, indexes, dependencies, migrations or structured platform auditing changes are introduced.

## Transaction and concurrency evidence

The target account's existing integration write fence serializes deletion with account mutations, integration commits and authenticated invitation acceptance. The accepted organization fence serializes membership assignment, invitation decisions, continuity changes and ownership updates to the affected organizations. Surviving Admin account/membership witnesses are also fenced. Transaction retries reread all decision inputs; stale account snapshots fail with 409 rather than deleting a newer authority state.

The focused suite includes injected membership and invitation cleanup failures after integration removal; all raw account, integration, invitation, membership and organization/team snapshots are restored and the original session remains usable. It also tests competing Admin deletions/deactivations, assignment after a stale membership read, recipient acceptance, inviter-authority acceptance, ownership changes during deletion/deactivation, stale account decisions and concurrent repeated deletion.

Only existing ownership-writing workflows are covered: organization creation also writes the owner account; there is no ownership-transfer workflow in this slice. Any future transfer must use the shared target-account and organization fences. Arbitrary out-of-band database writes are not an authorized ownership-transfer API.

## Verification and finalization

Final focused result: **105 passed, 0 failed, 0 skipped**. All six changed source files pass syntax and explicit-path formatter write/check. Staged and unstaged Git whitespace checks pass. Final tests and static checks were performed after task-owned development-log cleanup. All 17 pre-existing staged files, the complete index diff and actual HEAD are preserved.

- [TEST-EVIDENCE.json](TEST-EVIDENCE.json): final command, counts, structured deletion/reconciliation/session evidence and disposable cleanup results.
- [TRANSACTION-ROLLBACK-EVIDENCE.json](TRANSACTION-ROLLBACK-EVIDENCE.json): extracted transaction, rollback and concurrency outcomes.
- [focused-tests.tap](focused-tests.tap): full final focused output.
- [CHECKS.json](CHECKS.json): changed-source formatter write/check, syntax and Git whitespace results.
- [file-inventory.json](file-inventory.json): exact task-owned changed/added/retained/deleted paths and SHA-256 hashes.
- [cleanup-evidence.json](cleanup-evidence.json): ownership, hash and retained result of the removed development log.
- [git-preservation-report.md](git-preservation-report.md), [git-preflight.json](git-preflight.json), [git-final.json](git-final.json): actual HEAD, existing work/index preservation and exact source scope.

The initial development run found that a deactivation guard incremented the target membership fence counter. The guard was corrected to preserve target membership bytes, and the accepted reconciliation/session suites passed on the subsequent run. The later review adds missing-organization cleanup coverage; final results are recorded separately.

Selected suites cover deletion/ownership, accepted membership reconciliation, account session lifecycle, invitation authority, Admin scope/continuity and profile account security. Redis, Angular, browser, production build and application-wide regressions are skipped because they are unaffected. All database fixtures are disposable loopback replica sets. Tests do not invoke physical/object cleanup against user storage.

No permanent database mutations, commits, pushes or deployments. Work stops after P1.7B.2C; P1.7B.2D is not started.
