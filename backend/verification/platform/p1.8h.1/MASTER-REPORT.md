# P1.8H.1 master report — AI production gate closure

## A. Executive Summary

**CONDITIONAL PASS.** P1.8H.1 verified the existing AI accounting design and closed two local gaps. The offline reconciliation tool now validates duplicate invoice rows across the full export before applying filters, and emits the same report for equivalent inputs in different orders. Recovery failure counters now start at zero. Two rules in the existing Prometheus configuration cover exhausted recovery writes and repeated accounting write failures.

Eight targeted Node tests, one fresh disposable MongoDB integration test, and Prometheus syntax and synthetic alert tests passed. Production model configuration, approved pricing, retained recovery logging, worker metric collection, alert receipt, and real invoice reconciliation remain unverified. The phase gives Operations and Finance concrete acceptance checks while preserving the provider manager, accounting architecture, and tenant access rules.

## B. Previous Project Position

P1.8H ended at **CONDITIONAL PASS**. It added exact observed-model pricing, recorded applied rate evidence for historical reproduction, made failed replay observable, introduced offline invoice comparison, and exposed retries, fallbacks, recovered attempts, and unknown costs in Super Admin Analytics. All 19 P1.8H inventory hashes matched at the start of P1.8H.1.

The branch is `fix/architect-1`. P1.8H.1 engineering ran at `342ded55e287734136a723c3233a0b44c7d928c4`, with `99eb89c6` in its history. This reporting pass found HEAD at `01d629b04448b934f5bfc370c43d3d29b480ccb0` and verified all 15 P1.8H.1 inventory hashes. The invoice validation and local alert rule gaps are resolved. External configuration, delivery, and approval gaps remain.

## C. Implementation Details

| File                                                     | Change and reason                                                                                                                                                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/core/ai/aiUsageLedger.js`                   | Initialized counters for `intent`, `outcome`, and `recovery` at zero so a scrape taken before the first failure can provide a baseline.                                                   |
| `backend/src/core/ai/aiUsageReconciliation.js`           | Validates full billing evidence before applying selected filters. A duplicate provider/exact-model row can no longer hide outside a filter. Group ordering is deterministic.              |
| `backend/observability/prometheus-alerts.yml`            | Added distinct alerts for recovery exhaustion and repeated intent/outcome failures. Rules apply a 15-minute increase per series before aggregating by environment, deployment, and phase. |
| `backend/observability/prometheus-alerts.test.yml`       | Added synthetic series to check an idle period, two failing workers, an isolated environment, and repeated versus single failures.                                                        |
| `backend/src/tests/core/aiProductionGates.test.js`       | Added CLI reproducibility, exact-window/model, filtered duplicate, counter initialization, and sanitized exhaustion tests.                                                                |
| `backend/src/tests/fixtures/p18h1Reconciliation.json`    | Added a synthetic billing window with exact model versions, a period-end attempt, a known amount, unknown usage, and an unmatched invoice entry.                                          |
| `AGENTS.md`                                              | This reporting pass records the mandatory master report standard for future DPA work.                                                                                                     |
| `backend/verification/platform/p1.8h.1/MASTER-REPORT.md` | This reporting pass adds the consolidated report while retaining the evidence files.                                                                                                      |

The six engineering files, created or modified as indicated, are hashed in the [engineering file inventory](FILE-INVENTORY.json). P1.8H.1 changed no application UI, API, schema, index, dependency, retry policy, provider order, or fallback behavior. Existing pricing, provider dispatch, replay, and authorization paths were reused. No files were moved or removed.

## D. Technical Results

| Measurement or control                     | Result                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic reconciliation, October 2026 UTC | Exact match for `gpt-fixture-2026-10-01`. Application known totals were 100 input tokens, 30 output tokens, and 500 USD nanodollars. Billing fixture totals were 115, 34, and 900. The differences were **+15 input, +4 output, and +400 nanodollars**.                                                                                                                                             |
| Unknown and unmatched billing              | Two observed attempts for the matched model included one ambiguous attempt with unknown cost and missing tokens. The invoice-only `gpt-fixture-2026-10-02` had 20 input tokens, 2 output tokens, and 250 nanodollars. An attempt exactly at the period end was excluded. Output stayed `comparison_requires_review`.                                                                                |
| Reproducibility and validation             | Two CLI runs emitted byte-identical output. Reversing fixture row order left the result equivalent. Mismatched billing windows and duplicates outside a selected model were rejected. The synthetic report SHA-256 was `fd1cee9402532ac30660f5f77d62b3019156d028d0d4e2f238c76cb1ec42b843`.                                                                                                          |
| Fresh provider accounting                  | **14 attempts, 12 executions, 7 priced**, and **6,205,500 synthetic USD nanodollars**. The fixture recorded 2,387 input and 471 output tokens and zero cache-hit dispatches. The two scoped fixture views returned 6 and 8 attempts.                                                                                                                                                                |
| Recovery and alert aggregation             | One pending intent remained after a process kill. Concurrent replay kept a single terminal outcome. Three mocked failed recovery writes emitted one sanitized event and incremented the recovery counter once. Two synthetic worker instances produced one recovery alert for the environment, deployment, and phase. One outcome failure did not trigger the repeated-failure rule in the fixture. |
| Database cleanup                           | The fresh disposable MongoDB fixture removed 207 temporary files. It used no production data.                                                                                                                                                                                                                                                                                                       |

The local `backend/.env` probe showed the five settings below, all matching repository defaults. Optional model lists were empty and local `AI_USAGE_PRICING_JSON` was unset. For **every row**, deployed requested and returned model IDs remain unverified and no approved rate schedule was supplied.

| Provider  | Local requested model | Representable dimensions and known exclusions                                                                                                                  |
| --------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gemini    | `gemini-2.5-flash`    | Input, output, cached input, reported thought tokens. Separate cache storage, tools, and non-text charges are outside the schedule.                            |
| OpenAI    | `gpt-6-luna`          | Input, output, cached input, reported reasoning. Cache writes and separate modality charges remain unsupported.                                                |
| Groq      | `openai/gpt-oss-120b` | Input, output, reported cached input, explicit separately reported reasoning rates. Unsupported tiers remain unknown.                                          |
| Anthropic | `claude-haiku-5-5`    | Input, output, cache reads, separate five-minute and one-hour cache creation. Unsplit creation, tools, and nonstandard tiers remain unknown.                   |
| xAI       | `grok-4.7`            | Input, output, cached input, explicit reasoning where reported totals disambiguate it. Separately billed tools, sources, and unsupported tiers remain unknown. |

Pricing uses the exact observed provider and model and the applicable effective date. Priced attempts retain applied units, rates, and schedule version. Missing rates and unsupported charges stay unknown. An operator must verify the billed version behind any mutable alias and approve the schedule.

Finance still needs to approve source-to-model normalization. Candidate evidence includes AI Studio usage with Cloud Billing exports for Gemini, organization usage and cost data for OpenAI, workspace or account usage/cost data for Anthropic, usage plus invoice from Groq Console, and team-level usage plus invoice for xAI. The offline CLI requires normalized USD data and a source digest reference. Finance must independently verify that digest, account, period, currency, and model mapping before signing off. [Pricing coverage](PRICING-COVERAGE.md) · [Reconciliation readiness](INVOICE-RECONCILIATION-READINESS.md)

## E. Testing and Verification

The commands below ran from the repository root during engineering. The MongoDB invocation used a disposable loopback fixture and fresh fixture data. The Promtool binary came from a checksum-verified official release and was removed afterward.

```powershell
node --test --test-reporter=tap backend/src/tests/core/aiProductionGates.test.js backend/src/tests/core/aiUsageReadiness.test.js
$env:F1_FRESH='1'
node --test --test-reporter=tap backend/src/tests/core/aiUsage.integration.test.js
node backend/src/scripts/reconcileAiUsage.js backend/src/tests/fixtures/p18h1Reconciliation.json
promtool check rules backend/observability/prometheus-alerts.yml
promtool test rules backend/observability/prometheus-alerts.test.yml
git diff --check
git diff --cached --check
```

| Verification                                                                        |                       Passed | Failed | Skipped or applicability                                                                         |
| ----------------------------------------------------------------------------------- | ---------------------------: | -----: | ------------------------------------------------------------------------------------------------ |
| Targeted Node tests                                                                 |                            8 |      0 | 0                                                                                                |
| Fresh MongoDB integration                                                           |                            1 |      0 | 0. Covers tenant scoping, worker termination, and concurrent replay.                             |
| Promtool 3.5.0                                                                      |                2 invocations |      0 | Syntax loaded 4 rules. Synthetic rule suite passed. Production delivery was outside the fixture. |
| Reconciliation CLI                                                                  | 2 reproducibility executions |      0 | Both used the same synthetic fixture.                                                            |
| Node syntax, Prettier, staged and unstaged whitespace                               |                       Passed |      0 | Only changed source and fixture paths were formatted and checked.                                |
| Frontend, browser, app TypeScript, production build                                 |                            — |      — | Not rerun for P1.8H.1 or the reporting consolidation. These tasks changed no frontend source.    |
| Production alert receiver, model settings, retained log destination, actual invoice |                            — |      — | Not exercised. No approved environment, exports, or receiver evidence supplied.                  |

The reporting pass checked source and evidence hashes and documentation formatting. It did not rerun application tests. [Machine-readable evidence](TEST-EVIDENCE.json)

## F. Performance and Quality Analysis

The improvement is functional. Validation catches previously hidden duplicates, and equivalent input order no longer changes the CLI report. The monitoring improvement is a predictable alert identity for simultaneous worker failures. No P1.8H.1 latency benchmark or production load measurement ran. The synthetic alert series demonstrates rule behavior without establishing statistical production reliability.

For context, P1.8H measured a 5,000-row query in a 10,000-row disposable dataset. It examined 5,000 keys, with **113.03 ms p50** and **163.38 ms p95** over 12 samples. Those results describe that fixture. P1.8H's last built frontend measured **467,212 B raw / 135,188 B gzip**, with zero budget warnings. P1.8H.1 intentionally left frontend assets alone. [Prior capacity and bundle evidence](../p1.8h/PERFORMANCE-AND-CAPACITY.md)

## G. Security and Reliability

The existing Super Admin authorization, session handling, and tenant scope rules were preserved. Tenant-filtered fixture totals passed and recovery output excluded the supplied synthetic tenant and provider error. The offline CLI neither connects to a provider nor writes a database. It can report a discrepancy without identifying which local dispatch caused it.

| Runtime entry                 | AI accounting coverage                                                                                     | Monitoring and recovery                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `backend/index.js`, API       | HTTP AI features and asynchronous workflow stages use the shared manager. The ledger is on by default.     | Protected metrics listener and optional tracing. Emits structured failures.                  |
| `backend/index.js`, combined  | API and eligible scheduler work including Weekly Reports and Interview Prep maintenance share the manager. | Same metrics listener for the process, with Mongo worker ownership.                          |
| `backend/index.js`, worker    | Eligible tasks selected by `WORKER_TASKS` use the manager.                                                 | Registry and optional tracing initialize. The entry point returns before listening for HTTP. |
| Legacy Weekly Reports process | Generation can use the manager. Email delivery is outside AI generation.                                   | Process logs. No app scrape listener or startup tracing call at this entry point.            |
| External scheduled jobs       | Deployment inventory was not provided.                                                                     | Verify deployed scheduling and metric coverage with Operations.                              |

Gemini uses the SDK adapter, Anthropic the Messages adapter, and OpenAI, Groq, and xAI the compatible adapter in `backend/src/core/ai/aiProviderManager.js`. No audited application path bypasses the manager. The existing accounting flag can disable recording, and bounded intent writes can fail open. A pending intent cannot prove dispatch. Work is unrecoverable when both intent and terminal evidence are lost.

There is no automatic production replay consumer in the repository. Recovery events go to stderr. The MongoDB accounting TTL is 30 days and does not set retained log duration. Worker metric transport, distinct scrape targets, alert routing, and incident receiver acknowledgments must be verified separately. [Provider and worker coverage](PROVIDER-WORKER-COVERAGE.md) · [Recovery runbook and alert evidence](RECOVERY-ALERT-VERIFICATION.md)

## H. Production Readiness

| Requirement                 | Status     | Evidence                                                                                 | Responsible owner              | Remaining action                                                                                                                     |
| --------------------------- | ---------- | ---------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Local implementation        | PASS       | Full invoice validation, stable report order, seeded counters, and two alert rules.      | Application team               | Preserve existing contracts and isolation during qualification.                                                                      |
| Local verification          | PASS       | 8 Node tests, 1 fresh MongoDB test, and 2 Promtool invocations passed.                   | QA                             | Keep fixture checks in the release evidence.                                                                                         |
| Operational infrastructure  | Open       | Stderr and metrics instrumentation exist. Dedicated workers have no app scrape listener. | SRE / Operations               | Approve retention and replay ownership, collect worker metrics, and verify retained log delivery and alert receipt.                  |
| Production configured       | Unverified | Local settings only.                                                                     | Deployment owner               | Supply redacted process roles, revisions, task selection, exact observed models, pricing/accounting settings, and collector mapping. |
| Finance / operator approved | Missing    | Synthetic billing only.                                                                  | Finance and provider operators | Approve exact rates and model-to-invoice normalization, then sign off a shared billing period.                                       |
| Production verified         | Open       | No controlled event was tested against a deployed receiver.                              | Release QA and SRE             | Qualify implemented roles, visibility, and recovery with approved nonbillable fixtures and capture receipts.                         |

Super Admin already distinguishes known and unknown costs, observed provider counts, pending/unresolved/recovered attempts, and saved-artifact estimates. Deployed coverage and reconciliation remain operations and finance concerns. No new UI was needed. [Readiness matrix](PRODUCTION-READINESS-MATRIX.md)

## I. Git and Repository Preservation

| Checkpoint                    | Branch / HEAD                                                  | Staged paths | Modified unstaged | Untracked |
| ----------------------------- | -------------------------------------------------------------- | -----------: | ----------------: | --------: |
| P1.8H.1 engineering preflight | `fix/architect-1` / `342ded55e287734136a723c3233a0b44c7d928c4` |           20 |                 0 |         0 |
| P1.8H.1 engineering delivery  | Same                                                           |           20 |                 3 |        13 |
| Reporting pass preflight      | `fix/architect-1` / `01d629b04448b934f5bfc370c43d3d29b480ccb0` |           16 |                 0 |         0 |
| Reporting pass delivery       | Same                                                           |           16 |                 1 |         1 |

Engineering preserved index fingerprint `8e5f08661427d1887b62339f7c6f0fff995724f6`. The reporting pass preserved its separate preflight fingerprint `346fa315344bc382881c3cd6e852c64f935b8ac1`. It verified all 15 entries in the P1.8H.1 source/evidence inventory and added only this master report plus the unstaged `AGENTS.md` change. The engineering phase verified all 19 P1.8H inventory hashes before its edits. No user files were deleted, moved, or replaced. Neither pass staged, committed, pushed, or deployed changes. No permanent production writes or billable provider calls occurred. [Git preservation](GIT-PRESERVATION-REPORT.md) · [File hashes](FILE-INVENTORY.json)

## J. Remaining Work

| Priority | Issue and root cause                                                                                                       | Owner                          | Required action and dependency                                                                                                   | Acceptance criterion                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Deployed provider, model, and process configuration unknown. Only local settings were available.                           | Deployment owner               | Supply redacted revision, role, tasks/schedules, accounting switch, exact returned model and monitoring inventory.               | Reconcile every AI-capable process to a verified ledger and collector path.                                                                    |
| P0       | No demonstrated retained recovery log or end-to-end alert delivery. Worker-only entry points lack the app scrape listener. | SRE / Operations               | Approve collector retention and replay ownership, provide worker metrics transport, and arrange a permitted receiver exercise.   | Locate the sanitized synthetic event in retained storage, replay idempotently, and obtain evidence of one grouped incident and its resolution. |
| P0       | Rates and invoice coverage lack approval. No authentic billing evidence was supplied.                                      | Finance and provider operators | Approve exact provider/model/tier rates and produce a matched-window export with independently verified digest and unit mapping. | Sign off a real report, including unexplained, unknown, and unmatched differences.                                                             |
| P1       | Production-role and capacity qualification incomplete. Fixtures exercise a limited topology.                               | Release QA and SRE             | Use approved environment and nonbillable fixtures. Record backlog, process coverage, and realistic retention/query load.         | Verify intended runtime coverage and agreed thresholds, or retain a clear conditional gate.                                                    |

The impossibility of reconstructing provider work after loss of all observable application evidence remains a design limitation. [Remaining limitations](REMAINING-LIMITATIONS.md)

## K. Next Implementation Phase

**Recommended next milestone: P1.8H.2 — Operator and Finance qualification.** The remaining gates depend on deployment evidence and authorized owners. More application changes alone cannot establish those results.

### Copy-ready implementation prompt

> Continue DPA on `fix/architect-1` with **P1.8H.2 — Operator and Finance qualification**. Start from the P1.8H.1 `MASTER-REPORT.md`. Verify current branch, HEAD, Git index, working tree, and source hashes. Preserve all pre-existing work.
>
> Obtain a redacted deployed inventory from the deployment owner. Record each revision, runtime role, worker task or schedule, accounting flag, exact provider-returned model, and monitoring path. Verify shared accounting coverage for each AI-capable process. Avoid live billable provider calls.
>
> With SRE approval, use an approved environment and synthetic failures to prove retained sanitized recovery events, retention duration, authorized idempotent replay, worker-only metric coverage, and one grouped incident reaching the intended receiver and resolving. Record receipts and explicitly identify coverage gaps.
>
> Obtain Finance-approved exact-model schedules and a real authorized billing export for one matched period, or record them as missing. Verify export provenance and digest, currency, account, interval, model mapping, unknown usage and unmatched charges. Run the existing offline reconciliation CLI and require sign-off on the result. Keep sensitive provider, actor, tenant, and billing identifiers out of shareable reports.
>
> Keep current provider priorities, fallback behavior, tenant isolation, sessions, and pricing behavior. Make only justified, authorized changes. Do not commit, push, deploy, write permanent production data, add unapproved infrastructure, start P1.8I, or implement F2. Return PASS only when deployed configuration, retained recovery, end-to-end alert delivery, operational coverage, and Finance reconciliation are evidenced. Otherwise report the missing owner and acceptance condition. Deliver `backend/verification/platform/p1.8h.2/MASTER-REPORT.md` with all material evidence, exact commands and results, and Git preservation details.

## L. Final Verdict

**CONDITIONAL PASS.** P1.8H.1 implementation, local reconciliation controls, recovery instrumentation, and synthetic alert evaluation are complete. Retained production logging, worker metric transport, alert receipt, deployed model and role verification, pricing approval, and Finance sign-off are open. Production rollout is not qualified by this evidence. The operator and Finance qualification milestone is the appropriate next step once the responsible owners and environment are available. P1.8I and F2 have not started in this scope.
