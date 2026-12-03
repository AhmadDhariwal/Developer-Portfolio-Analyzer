# DPA P1.7E — Remaining Limitations & Non-Blocking Boundaries

This document preserves all explicitly accepted architectural boundaries, deferred workflows, and production infrastructure prerequisites across `P1.7A`–`P1.7E`. None of these items represent unaddressed P1.7E consolidation regressions; all must remain visible during independent acceptance and pre-release planning.

---

## 1. Settings Audit Non-Atomicity (`L1`)

- `PUT /api/super-admin/settings` ([platformSettingsService.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/modules/super-admin/services/platformSettingsService.js)) performs single-document optimistic concurrency control (compare-and-swap), bounded retry, and settings cache publication, paired with asynchronous best-effort request auditing via `auditLogMiddleware`.
- If best-effort request audit persistence fails after the settings write commits (`200`), the committed settings update is **not** rolled back. Extending multi-document transactional auditing to settings updates remains an explicit architectural deferral from `P1.7B.2E.1`.

## 2. Organization Ownership Transfer & Non-Deletion Continuity Scope (`L2a`)

- Canonical `Organization.ownerId` invariants block ownership-breaking deletion and role/org transitions (`409 Conflict`).
- No dedicated Super Admin organization ownership-transfer workflow exists in the current implementation; adding one requires an approved transfer contract, confirmation flow, and audit schema.
- The shared last-active-direct-Admin continuity guard ([accountContinuityService.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/modules/admin/services/accountContinuityService.js)) protects continuity across account deletion and deactivation; broader tenant-level peer-role demotion flows outside `P1.7B.2` remain unchanged.

## 3. Legacy Admin Recruiter Deletion & Distinct Deletion Contracts (`L2b`)

- Platform deletion (`DELETE /api/super-admin/users/:id`) and self-service deletion (`DELETE /api/profile/me`) intentionally implement separate retention and cleanup contracts.
- Legacy org-admin `DELETE /api/admin/recruiters/:id` and historical invitation email reuse sit outside Super Admin `P1.7B.2`–`P1.7E` scope and were intentionally left unaltered.

## 4. Production Infrastructure & Live-Environment Prerequisites (`L3`)

- **Local Verification Boundary:** All P1.7B–P1.7E automated integration tests, parity checks, and Chrome browser verifications ran against an offline disposable loopback `MongoMemoryReplSet` (`productionDatabaseUsed: false`), in-process Express (`--api-only`), and locally compiled Angular assets (`frontend/dist/frontend/browser`).
- **Required Production / Staging Validations Prior to Deployment:**
  - MongoDB **must** run as a transaction-capable replica set supporting `readConcern: snapshot` and `writeConcern: majority` (no standalone fallback for `P1.7B.2` transactions).
  - Collection indexes (including `AuditLog`'s indexes) must be provisioned before concurrent transactional load (e.g., via [provisionStorageCollections.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/scripts/provisionStorageCollections.js)).
  - Managed Redis (`REDIS_URL`) settings pub/sub synchronization, Backblaze B2 object storage buckets, SMTP/SendGrid mail transports, live third-party AI/GitHub/News/Job provider credentials, multi-instance Prometheus scraping, and production background worker processes require live staging/production verification outside local scope.

## 5. Minor Pre-Existing Non-Blocking UI / Build Notes

- **Mobile Resize Auto-Collapse (`P1.7D.1` note):** `SaShellComponent` initializes mobile collapsed drawer state inside `ngOnInit()`. Resizing an already-open desktop viewport down to mobile width retains the open state until toggled or closed via `Escape`, while page width remains bounded at `0 px` horizontal overflow.
- **Pre-Existing Angular Build Budget Warnings:** Production `ng build` exits `0` with zero Super Admin budget warnings; three pre-existing non-Super-Admin budget warnings remain (`bundle initial` `4.19 MB` vs `4.00 MB`, `public-portfolio.component.scss` `49.97 kB` vs `48.00 kB`, and `jobs.component.scss` `54.40 kB` vs `48.00 kB`).
- **Pre-Existing Backend Lint/Style Notes (`P1.7B.2E.1`):** Unused `param` import in [adminConsoleController.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/modules/admin/controllers/adminConsoleController.js#L7) and pre-existing formatting in [authmiddleware.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/core/middleware/authmiddleware.js) remain intentionally untouched per zero-unrelated-change rules.
- **Historical Staged Log Whitespace:** `backend/verification/admin/p1.7d.2/build.log` (flagged in P1.7D.3 when staged) was committed in `4a05a7f8`; current working-tree and index whitespace checks (`git diff --check` and `git diff --cached --check`) exit `0`.
