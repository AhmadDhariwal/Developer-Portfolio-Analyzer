# Skill Gap Trends Root Cause & 16-Organization Accounting

- **Date:** 2026-11-29 (Asia/Karachi)
- **Repository / Branch / HEAD:** `D:\Developer-Portfolio-Analyzer` · `fix/super-admin` · `84139a8d0893cce5d4b8f2ce30890373c188986c`
- **Prior Evidence Reviewed:** [`skill-gap-parity-2026-11-29/SKILL-GAP-TRENDS-ROOT-CAUSE-REPORT.md`](file:///d:/Developer-Portfolio-Analyzer/backend/verification/admin/skill-gap-parity-2026-11-29/SKILL-GAP-TRENDS-ROOT-CAUSE-REPORT.md)
- **Updated Parity Matrix:** [`SKILL-GAP-TRENDS-DATA-PARITY.json`](file:///d:/Developer-Portfolio-Analyzer/backend/verification/admin/p1.7b-final-closure-2026-11-29/SKILL-GAP-TRENDS-DATA-PARITY.json)

---

## 1. Confirmed Defect & Active Revision Verification

- **Source Defect (`174c66ed`) vs Correction (`84139a8d`):** [`matchingService.js`](file:///d:/Developer-Portfolio-Analyzer/backend/src/modules/recruiter/services/matching/matchingService.js) previously dropped candidate `skillGaps` from the sanitized public candidate projection at `174c66ed`. Commit `84139a8d` added `skillGaps` preservation with an array guard, and [`candidateAssessment.test.js`](file:///d:/Developer-Portfolio-Analyzer/backend/src/tests/recruiter/candidateAssessment.test.js) plus [`adminScopeAndAnalytics.integration.test.js`](file:///d:/Developer-Portfolio-Analyzer/backend/src/tests/admin/adminScopeAndAnalytics.integration.test.js) verify non-empty `skillGapTrends` aggregation on Express + disposable MongoDB.
- **Active Checked-Out Revision (`84139a8d`) on Disposable Stack:** Confirmed via isolated Express (`--api-only`, background workers disabled) in [`performance-browser-evidence.json`](file:///d:/Developer-Portfolio-Analyzer/backend/verification/admin/p1.7b-final-closure-2026-11-29/performance-browser-evidence.json):
  - `backend/index.js`: `8c15bfa312d940ee12eb6033c51d7fac6ea46a3b71d2d2b719006e3a8dce61c5`
  - `backend/src/modules/recruiter/services/matching/matchingService.js`: `e8daaddde7729b96eb2c45f3c28d88875b707a5e5e566829126d41443c177cb8`
  - `backend/src/modules/admin/controllers/adminConsoleController.js`: `7cb1ccbe5dfe5fc4bd35ef46f5af684b9407a2a9dabac3397956a56426c1c93f`
  - `backend/src/modules/admin/services/adminConsoleService.js`: `05dbca841cac9e4acbb07a147125d292eca7b2933670a771445db1177a52a4b3`
  - `backend/src/modules/admin/services/teamAnalyticsService.js`: `1b485bc91552d4f5afea0c93e4acb564e35f5e53f1c6354ce3e7539edcdacf6b`
- **External Port `5000` Listener ([`local-listener-evidence.json`](file:///d:/Developer-Portfolio-Analyzer/backend/verification/admin/p1.7b-final-closure-2026-11-29/local-listener-evidence.json)):** `PID 26584` (`node index.js`) started at `2026-11-28T17:07:07.7665090Z`, predating commit `84139a8d` (`2026-11-29T08:27Z`), and was left untouched per user confirmation.

---

## 2. Stage 2 Stop Reason (Snapshot Prerequisite Unavailable)

- `DPA_AIANALYZER_READONLY_URI` is not configured in environment or `backend/.env` (`MONGODB_URI` uses an unauthenticated local host without separate least-privilege read-only credentials).
- [`source-counts.json`](file:///d:/Developer-Portfolio-Analyzer/backend/verification/admin/p1.7b-final-closure-2026-11-29/source-counts.json) (`2026-11-29T12:45:58.799Z`) confirmed `rs0` / `aianalyzer` exposes unauthenticated connections (`authenticatedPrincipals: 0`, `sourceCredentialVerified: false`, `restored: false`) with `16` organizations (`teams: 50`, `memberships: 406`, `users: 263`, `auditlogs: 2,741`, `candidates: 45`, `analyses: 197`, `resumeanalyses: 217`).
- No DBA-provided snapshot dump/archive exists in the workspace, and the user explicitly confirmed neither an authorized read-only credential nor a DBA snapshot is available (`do not create DB users, alter permissions, dump unauthenticated source documents, or fabricate 16-organization data`). Consequently, document restore, cloned 16-organization parity, and cloned 16-organization browser chart verification remain **BLOCKED**.

---

## 3. Accounting of All 16 Organizations

Fresh read-only all-time non-deleted `RECRUITER_CANDIDATE_ANALYZED` counts (`2026-11-29T12:45:58.799Z`) joined against the prior `174c66ed` snapshot (`SKILL-GAP-TRENDS-DATA-PARITY.json`) classify all 16 organizations into four explicit buckets:

| Category                                                          | Count | Organizations                                                                                                                                                                                                                                                             | Status in This Closure Pass                                                                                                                                                                      |
| :---------------------------------------------------------------- | ----: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Historical mismatch (`12` expected vs `0` API at `07:01 UTC`)     |    10 | `AetherWorks Labs` (`24` raw events), `CloudBridge Labs` (`28`), `DataSphere AI` (`18`), `Finora Systems` (`28`), `LaunchStack` (`6`), `MediCore Solutions` (`24`), `Nexora Technologies` (`36`), `PixelForge Studio` (`18`), `Vertex Digital` (`28`), `icommunix` (`18`) | Projection omission confirmed in unit/integration fixture replay; cloned `aianalyzer` API-vs-MongoDB comparison **BLOCKED** pending credentialed snapshot.                                       |
| Genuine empty analytics (`0` expected, `0` API)                   |     2 | `Aurelia Cloud Tech` (`0` raw events), `Kinetix Robotics` (`0` raw events)                                                                                                                                                                                                | Count-only check still confirms `0` candidate-analysis events; empty-state chart UI verified on disposable replica set (`EmptyAnalytics QA` & `Quiet Product Team`). Cloned restore **BLOCKED**. |
| Suspended organization (`isSuspended: true`, expected HTTP `403`) |     1 | `Vanguard Legacy Corp` (`0` raw events)                                                                                                                                                                                                                                   | Genuine authorization denial (`403`) re-verified against `HEAD 84139a8d` on disposable `Suspended QA Org`; permanent clone re-check **BLOCKED**.                                                 |
| No eligible historical Admin principal                            |     3 | `Beer` (`0` raw events), `Mail Org 563254` (`0` raw events), `Team Org 723657` (`0` raw events)                                                                                                                                                                           | All three remain at `0` all-time candidate-analysis events; disposable clone Admin principal verification **BLOCKED** pending DBA snapshot.                                                      |
