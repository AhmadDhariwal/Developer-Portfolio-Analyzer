# P1.7B.2E — Remaining limitations and observations

No demonstrated application integration defect remains from this focused review.
The following boundaries and evidence limitations qualify that result.

## Accepted settings non-atomicity

`settings.update` retains `platformSettingsService.updateSettings`'s existing
single-document compare-and-swap, bounded retry and cache publication contract.
Its generic request audit runs asynchronously after response completion and is
best effort. A settings write can return 200 and remain committed when auditing
fails. The eight structured lifecycle audit operations do not extend an atomicity
guarantee to settings. The accepted D outage/CAS evidence is reused; settings
storage and cache semantics were not redesigned.

## Accepted ownership, continuity and retention scope

Canonical ownership cannot be silently transferred or broken. Any future explicit
ownership transfer must use the shared account/organization fencing conventions.
The accepted last-active-direct-Admin continuity guard applies to deletion and
deactivation. This review does not expand it into a new policy for every explicit
account-role or membership-authority operation. The accepted reconciliation role
attenuation and affiliation-move contracts remain unchanged.

Platform deletion and self-service deletion have different established inventories.
Platform deletion does not adopt the broader profile/analysis/file cleanup
cascade; private jobs/applications and historical records retain their existing
policy. Self-service keeps its existing job closure, durable cleanup receipt and
post-commit physical cleanup flow. Legacy `DELETE /api/admin/recruiters/:id` remains
outside the accepted platform/self-service deletion scope. Invitation email reuse,
generic invitation semantics and historical accepted grants are not redesigned.

Transactions require transaction-capable MongoDB. This task supplies no standalone
fallback or migration/repair of unrelated historical accounts/grants. Missing-direct
legacy affiliation compatibility and the resolver's pre-existing repair behavior
remain intact. No permanent storage or production service was tested or mutated.

## H1 — Pre-phase unused import

`backend/src/modules/admin/controllers/adminConsoleController.js:7` imports
`param` from `express-validator` without a current use. Git blame attributes that
line to `081f8b7c8` dated 2026-11-17, before A–D. It is a non-blocking hygiene
observation, not a demonstrated integration defect introduced by these phases.
The explicit zero-source-change rule is honored; it was not removed.

## E1 — Historical raw-log availability

These exact files appeared in the first directory listing but were already absent
by the retained preflight hash capture and a subsequent attempted read:

- `backend/verification/admin/p1.7b.2d.3/paired-run-1.tap.log`
- `backend/verification/admin/p1.7b.2d.3/paired-run-2.tap.log`

This task issued no deletion, move, staging or cleanup command affecting them.
Their disappearance is external to the operations performed here; its cause is
unknown. Their original digests and byte sizes were not captured in the retained
preflight/final inventory. The original log bytes were not copied and cannot
be reconstructed honestly. They have not been replaced with invented or later-run
output. The D.3 accepted report and structured `TEST-EVIDENCE.json`, plus exact
source fingerprints, remain available and support the reused result. The paired
runs were not repeated because their source did not change and the user explicitly
requested reuse.

Some older report links (for example D.1/D.2 raw test logs) already pointed to files
absent at this task's first inventory. They were not recreated or removed here.
The preservation guarantee covers the 109 files actually captured at preflight:
all 109 remain byte-identical. The two logs above are outside that hashed inventory.

## Verification limits and stop boundary

Fresh verification is limited to 66 session/reconciliation/deletion checks.
Unchanged audit/security behavior reuses D.3's two 47/47 runs; unchanged legacy/Hub
authorization reuses B.3. Historical evidence is distinguished from newly executed
results. Source syntax/format and staged/unstaged whitespace checks add static
validation, not an application-wide regression claim.

No full Angular, Redis, browser, production build, unrelated backend sweep,
P1.7B.3 or P1.7C work was performed. No staging by this task, commits, pushes,
deployments or permanent database mutations occurred.
