# P1.7B.2D — Structured Platform Auditing & Transaction Consistency

## Plan and source preflight

Authorized/current branch: `fix/superadmin`. Initial HEAD: `df86ce7a3f40f2ef183e13f9b49dd3aeeb7e4ce6`. No PR/integration target applies. The initial index and working tree were clean.

1. Inspect registered Super Admin mutation operations, request auditing, AuditLog, platform/tenant Activity Logs, settings CAS and accepted lifecycle transaction services.
2. Add server-owned operation identities and allowlisted domain audit state; commit lifecycle success events in the mutation's transaction and suppress only the corresponding middleware success duplicate after commit.
3. Preserve failure/denial auditing, tenant audit authorization and historical/private retention; recognize verified-scope platform events without exposing tenant details.
4. Verify every lifecycle operation with success, injected audit-write rollback and transaction retry tests, plus actor/scope forgery, privacy, idempotence and accepted lifecycle regressions on disposable replica sets.
5. Finalize: explicit changed-file formatter write/check, syntax and staged/unstaged whitespace checks; remove only verified task-owned obsolete logs after retaining results; rerun focused verification; retain exact hashes and Git preservation evidence.

## Implemented behavior

The registered platform router has nine mutation operations. Eight lifecycle operations now write structured domain success events; settings update retains its existing request-audit/CAS contract. See [AUDIT-OPERATION-COVERAGE-MATRIX.md](AUDIT-OPERATION-COVERAGE-MATRIX.md).

- `platformOperation` creates an internal audit context from the registered operation and authenticated persisted account identity/revision. Request headers, bodies and tenant hints do not select an actor, event type or route.
- `platformAuditService` revalidates and fences the persisted active Super Admin actor in the transaction, preserving documented legacy Super Admin aliases and revision-zero compatibility. It emits a server-owned action/method/canonical route and derives applicable organization/team scope through persisted records.
- Existing `AuditLog` fields hold versioned before/after envelopes: `target` contains stable IDs and a fixed target type; `state` contains allowlisted role/status, active/suspended/existence flags, affiliation/membership IDs and boolean change indicators. No names, email/phone/profile content, password hashes, tokens, credentials, request/response bodies, IP/user-agent data or session revisions enter domain events.
- Account create/update/status/delete and Recruiter team assignment append their event inside the accepted transaction services. Account deletion remains inside the integration persistence transaction and retains its established cleanup inventory. Organization suspend/activate and team removal now use a transaction and the existing organization/account fences without changing their business responses or lifecycle rules.
- Audited idempotent assignment uses the existing organization fence so explicit revocations serialize with its decision; the membership itself remains byte-identical. Repeated successful requests each get their own event; transaction retries within one request leave exactly one committed event.
- Controllers mark domain success as recorded only after the transaction resolves. Request middleware suppresses its generic success row at that point. Failed/denied requests retain the existing generic audit with null platform payload/scope and never acquire a false domain success event.
- Platform Activity Logs recognize an explicit action/method/route identity even when the event has verified organization/team scope. Legacy recognized null-scope request events remain visible. The public response keeps its existing static label, ID, method, status and timestamp projection; actor identities, scope IDs, target IDs, raw action strings, before/after state and tenant payloads are not added to that reader.
- Tenant audit listing/options, console activity, overview/performance activity and tenant archival exclude platform records independently of verified tenant scope or actor fallback. Existing tenant records and authorization rules remain in place; a tenant cannot list or archive a scoped platform event. The existing Super Admin generic audit privilege remains unchanged.

## Atomicity and settings boundary

Lifecycle changes and success audit insertion share one MongoDB transaction/session, including account/session/membership/integration changes and concurrency-fence writes. An audit insert failure propagates and rolls back the lifecycle mutation. Audit calls occur inside retry callbacks; aborted attempts leave no audit row and middleware is not marked successful until commit.

Settings still use the existing single-document compare-and-swap and cache publication flow. No settings storage, transaction or cache behavior is changed. Its request audit remains asynchronous and best effort; the focused test demonstrates that an audit outage does **not** roll back committed settings. Extending atomic auditing to settings requires explicit approval to change that storage/transaction boundary. This unsupported case is recorded separately in [UNSUPPORTED-ATOMICITY.md](UNSUPPORTED-ATOMICITY.md) and the coverage/evidence files.

No AuditLog model/schema/index, migration, dependency or retention policy changes are made. The owner-bound `/api/ai-versions` create/rollback routes are inventoried separately: they are not platform-granted operations and remain outside platform lifecycle auditing.

## Preservation and verification scope

Final result: **159 passed, 0 failed, 0 skipped**, with no interrupted audit writes at teardown. All **18 changed source files** pass syntax and explicit-path Prettier write/check. Staged/unstaged Git whitespace checks pass. Verification was repeated after task-owned cleanup.

Accepted session invalidation, membership reconciliation, capacity, transactional deletion and ownership continuity behavior is preserved. Historical preservation tests now compare all pre-existing audit IDs byte for byte while allowing the newly required success event. Failed-request snapshots remain fully byte-exact. The tenant audit fixture awaits asynchronous audit writes before closing disposable MongoDB and asserts that those writes did not fail.

All tests use disposable loopback MongoDB replica sets. Selected tests cover structured platform auditing, Super Admin API security, accepted membership/session/deletion lifecycle, tenant authorization/governance, audit serialization and tenant-audit persistence. No Redis, frontend, browser, production build or application-wide regression is run.

The initial dedicated run hit the MongoDB fixture startup deadline before assertions. The existing configurable readiness allowance was used on subsequent runs. A dedicated 29-check run passed; the expanded affected suite passed 159 checks before final cleanup/fixture stabilization. Final results are retained in [TEST-EVIDENCE.json](TEST-EVIDENCE.json) and [focused-tests.tap](focused-tests.tap).

The index changed outside commands issued by this agent: 18 task paths were staged during implementation. Their observed index entries are captured in [external-index-observation.json](external-index-observation.json) and preserved without staging/unstaging/resetting. Two earlier task-owned development logs were also absent before finalization, without deletion by this agent; the final log and structured results are retained. Actual HEAD, final source paths and preservation comparisons are recorded in [git-preservation-report.md](git-preservation-report.md) and [git-final.json](git-final.json).

Exact changed/added/retained/moved/deleted paths and SHA-256 hashes: [file-inventory.json](file-inventory.json). Formatting, syntax and Git whitespace results: [CHECKS.json](CHECKS.json). Cleanup ownership/results: [cleanup-evidence.json](cleanup-evidence.json). Transaction/rollback details: [ATOMICITY-ROLLBACK-EVIDENCE.json](ATOMICITY-ROLLBACK-EVIDENCE.json).

No permanent database mutations, commits, pushes or deployments. Work stops after P1.7B.2D; P1.7B.2E is not started.
