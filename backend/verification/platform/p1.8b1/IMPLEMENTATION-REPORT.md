# DPA P1.8B1 — implementation report

Tenant context resolution no longer updates an account or deletes a membership. The resolver reads the current account and preserves the legacy precedence: verified affiliation, Admin ownership, then the existing latest active membership query where applicable. A selected suspended organization or non-active direct membership still denies access without trying another tenant. The [authorization matrix](AUTHORIZATION-MATRIX.md) records the endpoint families and rules established before implementation.

## Changes

- The shared resolver returns valid, absent, invalid, ambiguous or suspended. An ambiguous result carries the existing accepted selection for compatibility and never picks an alternate organization. Middleware emits at most one static reason per resolution for malformed, dangling or competing references. Inputs, account IDs, database errors, and identifiers are excluded from those diagnostics.
- Recruiter candidate snapshots and job authorization previously relied on implicit writeback for legacy fallback. They now recheck the same selection in the caller's transaction. The job path still fences the actual account and its existing affiliation, organization and applicable active grants. Candidate consent stays inside the snapshot. Organization-filtered evaluation and shortlist fencing use the authorized organization rather than rereading a derived account affiliation. Capability reporting retains its existing checks and can recognize verified Recruiter fallback.
- Admin ownership, direct Admin grants and affiliation-only overview access retain distinct outcomes. Governance and business operation fences remain independent of read-only context resolution. The test spies use the resolver and representative overview routes. Existing business transactions may still write legitimate fences or changes.

## Verification

See [test evidence](test-evidence.json) for the disposable replica-set run and [Git preservation](git-preservation-report.md) for finalization. Coverage includes normal Admin and Recruiter routes, membership states, owner fallback, malformed and dangling references, competing active memberships, suspension, stale sessions, cross-tenant and unauthorized-write denial, raw document equality and write spies. The expanded test also verifies a membership-fallback Recruiter can create a job and that a foreign tenant cannot retrieve it.

## Compatibility boundaries

Fallback is evaluated on each request. It no longer becomes a permanent account affiliation and a later grant or ownership change can affect the next resolution. No bulk repair, owner precedence change, schema/index work, caching, application frontend change or P1.8B2 work was included. Developer-facing published-job eligibility still uses its separate stored account-affiliation rule. This change does not convert a membership fallback into stored affiliation for that rule.

Exact paths are listed in the [file inventory](file-inventory.json).
