# DPA P1.8B1.3 — Final independent tenant resolution closure

**Verdict: PASS. Recommend formal P1.8B1 closure.** The membership-only Recruiter profile regression reported in P1.8B1.1 is resolved. Direct and team membership fallback return 200 for both own-profile GET and valid PATCH without changing stored affiliation.

Review date: 2026-12-03 (Asia/Karachi). Review checkout: `fix/architecture` at `e6172c09c22afeacef91bc4df626562e39d136af` plus the existing P1.8B1/P1.8B1.2 working-tree implementation. PR target: not applicable.

## Source and evidence

The earlier failure arose because profile reads and updates searched for an account whose stored affiliation matched the tenant resolved by middleware. P1.8B1.2 replaces that query with a snapshot recheck of the authenticated account, session revision, selected tenant and applicable grants. The outbound profile organization comes from the verified scope. The allowlist still governs edits, and the profile and attributed audit event now commit together. The resolver returns grant evidence needed by that transaction while remaining read-only. See the [original conditional acceptance](../p1.8b1.1/FINAL-INDEPENDENT-ACCEPTANCE.md) and [P1.8B1.2 implementation](../p1.8b1.2/IMPLEMENTATION-REPORT.md).

## Verification

- Fresh independent HTTP probes mounted the production Recruiter Hub router and audit middleware. Stored affiliation, active direct fallback and active team fallback all returned 200/200. GET write tracking was zero and raw snapshots matched. PATCH saved the allowed field to the authenticated account, left protected fields, affiliation and the foreign account unchanged, and generated exactly one audit row with the correct actor, tenant and applicable team.
- Disabled or invited direct grants, suspension, stale sessions and wrong roles were denied. A valid recruiter passed to the profile service with a mismatched tenant was also denied. An independent race moved the selected team grant to a different organization after resolution and before the PATCH fence. The stale PATCH returned 403, changed no profile data and emitted no successful profile update audit. A fresh GET used the newly authorized tenant.
- The two directly affected suites passed all 23 checks on disposable MongoDB. They exercise direct and team revocation, team deactivation, suspension, tenant movement and audit rollback. The earlier 82 checks and 12 probes remain supporting evidence for unchanged behavior and are not included in this run's counts. See [earlier evidence](../p1.8b1.1/test-evidence.json) and [fresh test evidence](test-evidence.json).

The remaining production resolver consumers were traced through Admin, Admin Console and both Recruiter routers. Candidate/Recruiter job access and capability checks use scoped fallback or an independent authority check. Matching and shortlist paths use verified scope. Dashboard/analytics queries that count stored affiliations define reporting cohorts. No additional equivalent caller-affiliation regression was demonstrated in these paths. The Developer public job catalog's separate stored affiliation rule remains outside this scope.

See the [closure matrix](AUTHORIZATION-CLOSURE-MATRIX.md), [exact inventory](file-inventory.json) and [Git preservation report](git-preservation-report.md). P1.8B2 and production readiness verification were outside this closure.
