# DPA P1.8B1.2 — implementation report

Recruiter Hub own-profile GET and PATCH use verified tenant scope for normal affiliation, active direct membership fallback and active same-tenant team fallback. The previous service queried stored affiliation directly, so a recruiter admitted by the read-only resolver could receive 404. This correction does not persist the resolved tenant into the account.

## Implementation

- The profile controller supplies only authenticated account identity, current session revision and the server-selected tenant. The access helper reuses the resolver inside MongoDB, and compares its selected organization to the supplied scope. A team-only fallback also requires the selected team to be available in that organization. An active direct membership in the selected organization does not depend on a team permission. The resolver still performs no writes and no tenant-selection rules were added.
- GET reads identity, tenant, active grants and profile from a single snapshot and writes nothing. The profile response retains its organization fields, sourced from the verified organization rather than the account's affiliation.
- PATCH retains the editable field allowlist. Its transaction fences the selected organization, applicable memberships and the team for team-only fallback. Updating the same User document protects the account and session checked by the transaction. A racing update on an authority document forces a fresh check or denies the operation. The profile update and its audit row commit together. Audit preserves the actor, resolved organization, first applicable team, method, route and allowed before/after display fields.
- Candidate, hiring, published-job eligibility, organization-wide data ownership, cache, schema/index and UI behavior stayed outside this correction. See the [consumer assessment](CONSUMER-ASSESSMENT.md).

## Verification and scope

The focused HTTP and service checks use fresh disposable replica sets. They cover normal affiliation and direct/team fallback, persisted updates, unchanged stored affiliation, protected fields and tenant, zero GET writes, rollback on audit failure, explicit non-active direct grants, suspension, stale sessions and wrong-tenant scope. Controlled writes committed after the profile snapshot test direct/team revocation, team deactivation, suspension and tenant move. See [test evidence](test-evidence.json), [exact file inventory](file-inventory.json) and [Git preservation](git-preservation-report.md).
