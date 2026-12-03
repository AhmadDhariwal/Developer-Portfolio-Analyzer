# P1.7B.2B.1 Membership and Authorization Matrix

This matrix documents the observed runtime behavior from the independent API acceptance suite
(`backend/verification/admin/p1.7b.2b.1/run-independent-reconciliation-acceptance.cjs`, output in
`backend/verification/admin/p1.7b.2b.1/independent-reconciliation-evidence.json`) alongside the
`P1.7B.2B` integration and regression suites (`168 / 168` total passing checks on a disposable
loopback MongoDB replica set, `productionDatabaseUsed: false`).

## 1. Organization Affiliation Moves (12 Independent Matrix Cases)

Each scenario moves a user (`admin`, `recruiter`, or `developer`) from a source organization (with
active direct and team memberships, holding a valid pre-move JWT) into a destination organization
under four pre-existing destination direct membership (`teamId: null`) states: `missing`,
`active`, `disabled`, or `invited`.

Common outcomes observed across **all 12** move scenarios:

- `oldJwtStatus`: `401` (pre-move JWT invalidated immediately via `sessionRevision` increment)
- `sourceOrgAccess`: `403` (source direct membership reconciled/disabled)
- `sourceTeamAccess`: `403` (source team memberships reconciled/disabled)
- `foreignOrgAccess`: `403` (cross-tenant isolation preserved)
- `destTeamAccess`: `200` when destination direct membership is `missing` or `active`; `403` when
  `disabled` or `invited` (destination team memberships disabled when destination direct membership
  is non-active)
- `destOrgMemberStatus` (`/api/probe/org-member/:id`): `200` only when destination direct
  membership is `active`; `403` for `missing`, `disabled`, and `invited`

| Moved Role  | Dest Direct State | Old JWT | Source Org / Team | Foreign Org | Dest Org Member | Dest Team Access | Admin Overview | Admin Governance | Recruiter Hub (Jobs/Cand/Analyt/Cap) | Legacy `/api/recruiter/dashboard` |
| ----------- | ----------------- | ------- | ----------------- | ----------- | --------------- | ---------------- | -------------- | ---------------- | ------------------------------------ | --------------------------------- |
| `admin`     | `missing`         | `401`   | `403` / `403`     | `403`       | `403`           | `200`            | `200`          | `403`            | `403`                                | `403`                             |
| `admin`     | `active`          | `401`   | `403` / `403`     | `403`       | `200`           | `200`            | `200`          | `200`            | `403`                                | `403`                             |
| `admin`     | `disabled`        | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `403`                             |
| `admin`     | `invited`         | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `403`                             |
| `recruiter` | `missing`         | `401`   | `403` / `403`     | `403`       | `403`           | `200`            | `403`          | `403`            | `200`                                | `200`                             |
| `recruiter` | `active`          | `401`   | `403` / `403`     | `403`       | `200`           | `200`            | `403`          | `403`            | `200`                                | `200`                             |
| `recruiter` | `disabled`        | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `200` (Condition)                 |
| `recruiter` | `invited`         | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `200` (Condition)                 |
| `developer` | `missing`         | `401`   | `403` / `403`     | `403`       | `403`           | `200`            | `403`          | `403`            | `403`                                | `403`                             |
| `developer` | `active`          | `401`   | `403` / `403`     | `403`       | `200`           | `200`            | `403`          | `403`            | `403`                                | `403`                             |
| `developer` | `disabled`        | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `403`                             |
| `developer` | `invited`         | `401`   | `403` / `403`     | `403`       | `403`           | `403`            | `403`          | `403`            | `403`                                | `403`                             |

### Condition Note: Pre-Existing `orgMiddleware.js` Legacy Recruiter Gap

- In `backend/src/core/middleware/orgMiddleware.js` lines 9-20, `organizationContext` inspects
  direct `Membership` (`teamId: null`, rejecting when `direct && direct.status !== 'active'`) **only**
  inside `if (role === 'admin')`.
- Consequently, when a moved `recruiter` lands in a destination organization with a pre-existing
  `disabled` or `invited` direct membership, `P1.7B.2B` correctly preserves that non-active direct
  membership and disables destination team memberships (`destTeamAccess: 403`,
  `destOrgMemberStatus: 403`, and all Recruiter Hub endpoints return `403`), whereas the legacy
  `GET /api/recruiter/dashboard` endpoint (which relies solely on `orgMiddleware`) returns `200`.
- This middleware gap pre-dated `P1.7B.2B` and lies outside `P1.7B.2B`'s modified files; it is the
  sole reason the overall acceptance verdict is **CONDITIONAL PASS**.

## 2. Organization Affiliation Removal (`organizationId: null`)

Verified across all 3 organization roles (`admin`, `recruiter`, `developer`):

| Role        | Active Memberships Remaining | Old JWT Status | Org Access After Removal | Team Access After Removal |
| ----------- | ---------------------------- | -------------- | ------------------------ | ------------------------- |
| `admin`     | `0`                          | `401`          | `403`                    | `403`                     |
| `recruiter` | `0`                          | `401`          | `403`                    | `403`                     |
| `developer` | `0`                          | `401`          | `403`                    | `403`                     |

## 3. Same-Organization Role Transitions (All 6 Role Pairs)

Every directed pair across `admin`, `recruiter`, and `developer` (`admin -> recruiter`,
`admin -> developer`, `recruiter -> admin`, `recruiter -> developer`, `developer -> admin`,
`developer -> recruiter`) was verified:

- Elevated authority attenuation:
  - `directRoleAfter`: `'member'`
  - `teamRoleAfter`: `'member'`
  - `teamManagerDeniedStatus`: `403`
  - `governanceDeniedStatus`: `403`
  - Elevated `admin`/`manager` authority is never preserved or newly minted by a role transition.
- Non-reactivation and non-synthesis (`disabledAndMissingPreservation`):
  - `disabledRowPreserved`: `true` across all 6 transitions (disabled direct/team rows remain
    `disabled`)
  - `missingDirectSynthesizedCount`: `0` across all 6 transitions

## 4. Affiliation-Only Admin Compatibility

Verified for legacy/affiliation-only `admin` accounts without a direct `Membership` row:

- `createdMembershipsCount`: `0`
- `legacyAdminOverviewStatus`: `200`
- `governanceDeniedStatus`: `403` (governance requires explicit active membership)
- `orgMemberDeniedStatus`: `403`
- `unrelatedUpdatePreservedRawMemberships`: `true` (unrelated profile updates such as name do not
  synthesize or mutate raw membership rows)

## 5. Ownership Protection, Capacity, Policy & Team Assignment

| Control Area                                                             | Verified Behavior                                                                                                                                                      | Observed Evidence                                                                                    |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Ownership-breaking mutations                                             | Organization owner cannot be deactivated, moved to another organization, stripped of organization affiliation, demoted via role change, or broken via ownership update | `rejectedMutations: 5`, `status: 409`, `statePreserved: true`                                        |
| Capacity enforcement                                                     | Organization `maxMembers` / team capacity limits enforced across account creation, move, reactivation, team assignment, and concurrent entry                           | `rejectedEntryPaths: 6`, `concurrentStatuses: [200, 400]`                                            |
| Platform recruiter policy                                                | Organization policy disallowing recruiters rejects recruiter assignment/activation paths                                                                               | `policyDisabledStatus: 403`                                                                          |
| Recruiter team assignment (`POST /api/super-admin/recruiters/:id/teams`) | Concurrent assignment requests serialize without duplicate memberships; disabled target teams are rejected safely                                                      | `concurrentAssignStatuses: [200, 201]`, `duplicateMemberships: 0`, `disabledTeamRejectedStatus: 409` |

## 6. Atomicity, Rollback, Concurrency, Private Isolation & DTO Privacy

| Control Area                                     | Verified Behavior                                                                                                                                                                                                                      | Observed Evidence                                                                                                                                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transaction failure / rollback                   | Injected failure mid-transaction leaves `User`, `Membership`, `Organization`, `Team`, capacity fences, and `sessionRevision` untouched                                                                                                 | `status: 500`, `userRestored: true`, `membershipsRestored: true`, `organizationsRestored: true`, `teamRestored: true`, `originalTokenStillValid: 200`                                                  |
| Concurrent updates                               | Concurrent promotion vs. role transition (`status: 200`) and concurrent account updates (`status: 409`) cannot produce duplicate memberships or split authority                                                                        | `concurrent_promotion_vs_role_transition: 200`, `concurrent_account_conflict: 409`                                                                                                                     |
| Private application ownership & tenant isolation | Candidate-submitted private `Job` and `Application` records remain byte-identical; moved/peer recruiters cannot access private application (`404`); applicant retains access (`200`); moved recruiter loses old-org governance (`403`) | `jobAndApplicationByteIdentical: true`, `movedRecruiterPrivateAppStatus: 404`, `peerRecruiterPrivateAppStatus: 404`, `applicantMyApplicationsStatus: 200`, `movedRecruiterOldOrgGovernanceStatus: 403` |
| DTO privacy                                      | Internal revision fields (`sessionRevision`, `governanceAccessRevision`) omitted from Super Admin API responses                                                                                                                        | `patchResponseClean: true`, `assignResponseClean: true`, `userDetailsResponseClean: true`                                                                                                              |
