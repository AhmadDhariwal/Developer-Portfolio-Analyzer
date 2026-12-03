# P1.7B.2C.1 Transaction and Concurrency Evidence

This report summarizes the transaction, fault-injection rollback, concurrency serialization, and
continuity checks executed independently against disposable loopback MongoDB replica sets
(`127.0.0.1-disposable-replica-set`, `productionDatabaseUsed: false`). Full machine-readable results
are recorded in [independent-deletion-evidence.json](independent-deletion-evidence.json) alongside
the focused suite run (`137 / 137` pass in [focused-suites.log](focused-suites.log) and `7 / 7` pass
in [independent-deletion.log](independent-deletion.log)).

## 1. Transactional Write Fences & Serialization Paths

- **Target Account Fence (`integrationPersistenceService.deleteAccount` / `ownerFence`):**
  Increments `User.integrationMutationVersion` inside a MongoDB snapshot/majority transaction
  (`maxCommitTimeMS: 5000`) and cleans `IntegrationConnection`, `IntegrationInsight`,
  `IntegrationSyncLog`, and `IntegrationLinkedProfile` before invoking the deletion callback.
  `accountSessionFilter` compares `_id`, `role`, `organizationId`, `email`, `isActive`, and
  `sessionRevision` (supporting legacy `0` / missing `sessionRevision`).
- **Organization & Continuity Fence (`accountContinuityService.fenceAccountAuthority` &
  `assertAccountContinuity`):** Collects current affiliation, all `Membership` rows, canonical
  `Organization.ownerId` rows, and pending recruiter `Invitation` organizations; acquires
  `bumpOrganizationCapacityFence(..., { allowUnavailable: true })` in deterministic sorted order;
  fences existing target `Membership` rows (`fenceMemberships: true` on deletion, `false` on
  deactivation so unrelated deactivations leave target membership bytes untouched); checks canonical
  `ownerId`; and verifies another active direct (`teamId: null`, `role: 'admin'`, `status: 'active'`)
  membership backed by an active `role: 'admin'` account exists, fencing both surviving witnesses.

## 2. Fault-Injection Rollbacks (`3 / 3` Restored Cleanly)

Every mid-transaction fault below ran via `node --test` against real MongoDB snapshot
transactions (`assert.ok(session.inTransaction())`):

| Injected Failure Stage  | HTTP Status | Restored Collections (`16` Models) | Pre-Failure JWT (`GET /probe/session`) | Password Login (`POST /api/auth/login`) |
| ----------------------- | ----------- | ---------------------------------- | -------------------------------------- | --------------------------------------- |
| `Membership.deleteMany` | `500`       | Byte-identical                     | `200`                                  | `200`                                   |
| `Invitation.updateMany` | `500`       | Byte-identical                     | `200`                                  | `200`                                   |
| `User.deleteOne`        | `500`       | Byte-identical                     | `200`                                  | `200`                                   |

## 3. Concurrent Races & Conflict Serialization

| Concurrent Scenario                                                                                                                                      | Observed Outcomes                                                                                                               | Resulting DB & Auth Invariants                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Deletion (`DELETE /api/super-admin/users/:id`) vs. **Admin Console team assignment** (`POST /api/admin-console/teams/:id/recruiters`, `3` trials)        | `[200, 201]` (`assign` committed first; `delete` retried on `Organization.updatedAt` fence and removed the newly created grant) | `0` `Membership` rows remaining for deleted `user._id`; `User` deleted            |
| Deletion vs. **Super Admin team assignment** (`POST /api/super-admin/recruiters/:id/teams`, in `accountDeletionContinuity`)                              | `[200, 404]` (`3` trials + `assignment after stale deletion read` retry)                                                        | `0` orphan `Membership` rows                                                      |
| Deletion vs. **real org creation** (`POST /api/tenant/organizations`, `3` trials)                                                                        | `[200, 409]`                                                                                                                    | `0` created `Organization` docs, `0` `Membership` rows, `User` deleted            |
| Deletion vs. **authenticated invitation acceptance** (`POST /api/tenant/invitations/accept/:token`, recipient `2` independent trials + `3` suite trials) | `[409, 200]` (`accept` won first; `delete` rejected stale snapshot `409`; subsequent `delete` removed fresh account cleanly)    | `0` orphan `Membership` rows, deleted account non-existent, old JWT `401`         |
| Inviter deletion vs. recipient acceptance (in `accountDeletionContinuity`)                                                                               | `deletion: 200`, `acceptance: 403`                                                                                              | Inviter removed; post-deletion acceptance denied; prior accepted grants preserved |
| Competing Admin deletions (`2` active direct Admins)                                                                                                     | `[200, 409]`                                                                                                                    | Exactly `1` surviving active direct organization Admin preserved                  |
| Competing Admin deactivations (`2` active direct Admins, in `accountDeletionContinuity`)                                                                 | `[200, 409]`                                                                                                                    | Exactly `1` surviving active direct organization Admin preserved                  |
| Mid-transaction ownership grant during deletion / deactivation (in `accountDeletionContinuity`)                                                          | `409` on both                                                                                                                   | `ownerId` change preserved, `isActive: true`, `sessionRevision: 0`                |
| Concurrent repeated deletion (`Promise.all` two `DELETE` requests)                                                                                       | `[200, 404]`                                                                                                                    | `0` partial writes; deterministic second `404`                                    |
| Stale `sessionRevision` snapshot passed to `accountDeletionService.deleteAccount`                                                                        | `409`                                                                                                                           | Account and memberships preserved                                                 |
