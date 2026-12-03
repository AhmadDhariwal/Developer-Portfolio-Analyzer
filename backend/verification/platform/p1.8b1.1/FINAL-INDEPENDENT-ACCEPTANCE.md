# DPA P1.8B1.1 — Final independent tenant resolution acceptance

**Verdict: CONDITIONAL PASS.** Read-only tenant resolution and the tested security boundaries pass. Full Recruiter parity remains open. A membership-only Recruiter can still enter the intended tenant, but the Recruiter Hub profile read and update still require the old persisted affiliation and return 404. Close this gap before unconditional P1.8B1 acceptance.

Review date: 2026-12-03 (Asia/Karachi). Branch `fix/architecture` at `e6172c09c22afeacef91bc4df626562e39d136af`. The reviewed P1.8B1 implementation was in the working tree on that revision. PR target: not applicable.

## Independent security and data checks

The fresh probes used the real Express routers, session middleware and Mongoose models on a disposable MongoDB replica set. Across 12 resolver and representative read probes, model write tracking recorded zero writes and the raw User, Organization, Membership, Team, PlatformSettings and AuditLog snapshots matched. A separate, valid governance PATCH from an affiliation-only Admin returned 403 with raw document equality after rollback. Disabled and invited direct grants did not fall through to another tenant. A malformed latest grant stayed denied on a second request instead of disappearing, and a competing valid grant resolved to the tenant already selected by the existing latest-membership rule. Diagnostic messages contained fixed reason codes, with at most one in each independent probe.

Existing reconciliation, governance, Recruiter authorization and shortlist suites were rerun on fresh fixtures. All 82 checks passed. Those suites preserve the accepted authorization and transaction behavior tested at those seams. They did not exercise the membership-only profile regression.

## Acceptance condition · Profile compatibility

In `backend/src/modules/recruiter/controllers/hub/recruiterProfileController.js`, both handlers derive scope from the authorized request, then call `backend/src/modules/recruiter/services/hub/recruiterProfileService.js`. The service still requires equality between the account document's stored `organizationId` and the resolved tenant for both its lookup and update. The old middleware populated that field for an authorized membership fallback. The new middleware deliberately leaves it unset.

The control loaded only the HEAD version of organization context middleware into an isolated route with the same guards and production profile handlers. Both the control and current probes used new Recruiter accounts with the same active direct grant and no stored affiliation. The HEAD control returned **200 GET / 200 PATCH** and returned the intended tenant. Current production routes returned **404 GET / 404 PATCH** and left the account unchanged. This isolates the dependency on the removed writeback. No authorization expansion was observed in the probes.

Recommended follow-up: make own-profile reads and writes honor the same verified Recruiter tenant scope without persisting it. Recheck the live account, session and selected grant in the appropriate storage boundary, and retain the profile audit and tenant attribution. Add direct and team fallback cases, an explicit revocation case and a wrong-tenant case for GET and PATCH. Do not restore resolver writes or remove tenant authorization from profile operations.

## Scope

The review follows the [approved architecture](../p1.8a.1/APPROVED-IMPLEMENTATION-ROADMAP.md) and reconciles the [P1.8B1 matrix](../p1.8b1/AUTHORIZATION-MATRIX.md). Evidence on accepted, unchanged production-independent behavior was reused where appropriate. The Developer job catalog's separate stored affiliation rule remains as documented by P1.8B1 and was outside this focused rerun. Diagnostic boundedness here means fixed messages and one per resolver call, not a fleet log-rate limit.

See the [closure matrix](AUTHORIZATION-CLOSURE-MATRIX.md), [test evidence](test-evidence.json), [exact inventory](file-inventory.json), and [Git preservation report](git-preservation-report.md).
