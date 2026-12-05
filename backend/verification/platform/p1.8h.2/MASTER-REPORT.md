# P1.8H.2 MASTER-REPORT — Operator and Finance Qualification

## A. Executive Summary

**BLOCKED for production qualification.** Local accounting, replay, and reconciliation checks passed. Deployment inventory, SRE approval and alert receipts, and Finance-approved pricing and invoices were unavailable. This phase added this report only. It made no application or production changes.

The requester confirmed that no verified, approved deployment or Finance paths or links are available and that SRE authorization for a specific environment is undocumented. Local settings and synthetic fixtures remain local evidence.

## B. Previous Project Position

P1.8H.1 was **CONDITIONAL PASS** after adding full-export validation, stable reconciliation ordering, and two accounting alert rules. All 15 files in its inventory matched their recorded SHA-256 hashes. This phase ran on `fix/architect-1` at `01d629b04448b934f5bfc370c43d3d29b480ccb0`. The production gates carried forward. [P1.8H.1 master report](../p1.8h.1/MASTER-REPORT.md)

## C. Implementation Details

Created `backend/verification/platform/p1.8h.2/MASTER-REPORT.md`. No source, dependencies, APIs, schemas, deployment settings, provider order, retry policies, fallback behavior, authentication, or tenant controls changed.

## D. Technical Results

| Repository runtime                     | Provider and accounting path                                                              | Monitoring and qualification                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| API, `backend/index.js`                | HTTP features and workflow dispatch through the shared manager. Accounting is default-on. | Protected metrics listener. Deployed instances and effective settings unverified.                                       |
| Combined, `backend/index.js`           | API plus eligible scheduler jobs through the same manager.                                | Protected metrics listener. Actual jobs and placements unverified.                                                      |
| Worker-only, `backend/index.js`        | Selected `WORKER_TASKS` can dispatch through the same manager.                            | Registry initializes, but the process returns before starting the HTTP listener. No worker metric export was evidenced. |
| Legacy Weekly Reports worker           | Generation can dispatch through the manager.                                              | No application scrape listener. Deployment and retained logs unverified.                                                |
| External schedules and other processes | No inventory supplied.                                                                    | Coverage unknown.                                                                                                       |

Gemini, OpenAI, Groq, Anthropic, and xAI share the ledger boundary. The prior local requested models were `gemini-2.5-flash`, `gpt-6-luna`, `openai/gpt-oss-120b`, `claude-haiku-5-5`, and `grok-4.7`, respectively. **No deployed requested or returned model IDs, alias resolutions, or approved schedules were verified for any provider.** Effective account/tier rates, including cache, reasoning, tools, modalities, and currency/unit handling, remain unverified.

The synthetic CLI comparison found **+15 input tokens, +4 output tokens, +400 USD nanodollars billed-minus-known**, one unknown-cost ambiguous attempt, and one invoice-only model. The alias probe kept the exact application model separate from the invoice alias, yielding one application-only group and one billing-only group. Duplicate rows and mismatched windows were rejected by the targeted tests. Output remained `comparison_requires_review`. No authentic invoice or Finance reconciliation result exists for this phase. [Synthetic fixture](../../../src/tests/fixtures/p18h1Reconciliation.json)

## E. Testing and Verification

```powershell
node --test --test-reporter=tap backend/src/tests/core/aiProductionGates.test.js backend/src/tests/core/aiUsageReadiness.test.js
$env:F1_FRESH='1'
node --test --test-reporter=tap backend/src/tests/core/aiUsage.integration.test.js
node backend/src/scripts/reconcileAiUsage.js backend/src/tests/fixtures/p18h1Reconciliation.json
node frontend/node_modules/prettier/bin/prettier.cjs --check backend/verification/platform/p1.8h.2/MASTER-REPORT.md
git diff --check
git diff --cached --check
```

| Check                                                               | Result                                                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Targeted Node tests                                                 | 8 passed, 0 failed, 0 skipped.                                                                          |
| Fresh disposable MongoDB integration                                | 1 passed, 0 failed, 0 skipped.                                                                          |
| Synthetic CLI and inline alias probe                                | Both passed. The probe replaced only the invoice model in memory and asserted the two unmatched groups. |
| Formatting, report links, hashes, and Git whitespace                | Passed.                                                                                                 |
| Promtool                                                            | Prior P1.8H.1 synthetic pass verified through the unchanged inventory. Not rerun.                       |
| Frontend, browser, TypeScript, and build                            | Not run. This was a documentation-only change.                                                          |
| Approved-environment recovery and delivery, real invoice comparison | Not run. Approval, access, and evidence were unavailable.                                               |

## F. Performance and Quality Analysis

Fresh local fixture medians were **156.93 ms without accounting and 172.29 ms with accounting**, ten calls per mode. This descriptive fixture result does not establish a production cost. No production backlog, query latency, scrape availability, retention duration, or delivery time could be measured. No bundle was rebuilt.

## G. Security and Reliability

The fresh fixture recorded **14 attempts across 12 executions, 7 priced attempts**, and scoped tenant totals of **6 and 8**. It left one pending intent after a worker kill, collapsed duplicate terminal writes, and exposed replay exhaustion. The synthetic recovery test confirmed sanitized output. These checks used no production data.

An unconfirmed intent cannot prove provider dispatch. Work is unrecoverable locally if both intent and terminal evidence are lost. The 30-day MongoDB ledger window is not a log retention policy. No deployed collector, authorized replay owner, target uniqueness, rule loading, or Alertmanager route was verified. Firing, resolution, and receiver acknowledgment timestamps are **unavailable** because no approved alert exercise ran.

## H. Production Readiness

| Requirement                                | Status  | Evidence                                                                   | Responsible owner         | Remaining action                                                                                               |
| ------------------------------------------ | ------- | -------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Local implementation and verification      | PASS    | Existing ledger, replay, and CLI passed local checks.                      | Application / QA          | Preserve verified behavior during qualification.                                                               |
| Deployed process and provider coverage     | Blocked | Source map only. No redacted deployment inventory.                         | Deployment owner          | Verify revisions, tasks, accounting, exact models, and destinations per process.                               |
| Retained logging and replay                | Blocked | Local idempotency verified. No approved environment or retained retrieval. | SRE                       | Approve test, document retention and replay ownership, and demonstrate retrieval and authorized replay.        |
| Worker metrics and alert delivery          | Blocked | Prior synthetic grouping only. No runtime scrape or receiver receipts.     | SRE / on-call owner       | Verify unique targets and labels, then capture firing, receipt, acknowledgment, and resolution.                |
| Pricing configuration and Finance approval | Blocked | No approved schedules or authentic exports.                                | Finance / provider owners | Approve exact-model rates and sign off one authorized, common-period reconciliation across all five providers. |

## I. Git and Repository Preservation

Preflight and final HEAD were `01d629b04448b934f5bfc370c43d3d29b480ccb0` on `fix/architect-1`. The index fingerprint remained `346fa315344bc382881c3cd6e852c64f935b8ac1`. Preflight had **16 staged, 1 modified unstaged, 1 untracked**. Final had **16 staged, 1 modified unstaged, 2 untracked**, with this report the only addition.

The pre-existing `AGENTS.md` and P1.8H.1 master report were preserved. Their SHA-256 hashes were `05f0c20e2fd750be72284201edada4ab3cc44ec3d87d9bcf4293c2926888b905` and `4d624533d900556b5449bf9902722bd54abcd654432f58b465eea8686e767a0f`, respectively. All 15 prior inventory hashes matched. The Mongo fixture removed its 207 temporary files. No project files were moved or deleted. No staging, commits, pushes, deployments, paid provider calls, or permanent production writes occurred. [Prior inventory](../p1.8h.1/FILE-INVENTORY.json)

## J. Remaining Work

| Priority | Blocker and cause                                                       | Dependency and owner                                                    | Acceptance criterion                                                                                           |
| -------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| P0       | Effective production configuration unavailable.                         | Redacted inventory from deployment owner.                               | Every AI-capable process, scheduled job, and provider mapped to verified accounting and monitoring.            |
| P0       | No SRE-approved environment, retained log access, or receiver evidence. | SRE approval, collector and replay owners, authorized on-call receiver. | Retained event retrieved and replayed, worker metrics visible, one grouped incident acknowledged and resolved. |
| P0       | No Finance-approved rates or authentic common-period invoices.          | Finance and provider owners.                                            | Provenance and digest verified, all discrepancies reviewed, Finance sign-off recorded.                         |
| P1       | Production capacity and backlog unknown.                                | Representative load and authorized operational access.                  | Measure backlog, retrieval, scrape availability, and query latency against agreed thresholds.                  |

## K. Next Implementation Phase

Resume after receiving approved, access-controlled or read-only evidence links. SRE must identify the environment and deployment, approved scenarios and execution window, responsible contact, retained log stream and policy, Prometheus coverage, and the Alertmanager receiver and acknowledgment location. Finance and provider owners must supply an approved exact-model pricing matrix and authentic exports and corresponding invoices for the same UTC period, with account, currency, provenance, and export digest verified. Do not include credentials or sensitive account information in the report.

**Resume P1.8H.2** when the owners provide the evidence and approvals. Do not advance to P1.8I or F2.

> Resume P1.8H.2 from this report. Verify Git preservation first. Obtain the redacted deployment inventory, SRE-approved synthetic test environment and retained evidence locations, and Finance-approved exact-model rates and authentic billing exports for a common period. Verify deployed accounting coverage, authorized replay, and alert firing, acknowledgment, and resolution. Run the offline reconciliation CLI and obtain Finance sign-off. Record evidence and timestamps in this master report. Preserve provider behavior, security boundaries, and existing database contracts. Use no paid provider calls, deployments, or permanent production writes. Keep any unevidenced gate blocked.

## L. Final Verdict

**BLOCKED.** Local verification is complete. Production configuration, operational qualification, and Finance reconciliation remain unverified. Resume this phase when the responsible owners provide the missing inputs. P1.8I and F2 were not started.
