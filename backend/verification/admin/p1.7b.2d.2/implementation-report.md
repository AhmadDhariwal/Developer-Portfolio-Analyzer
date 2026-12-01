# P1.7B.2D.2 — Audit test-harness reliability correction

Result: **PASS**. The remaining P1.7B.2D.1 harness condition is resolved on
`fix/superadmin`, based on HEAD `5cc79ce9f6f35f3d117ff8fb3524546f41420f59`.
Verification date: 2026-12-01 (Asia/Karachi). PR target: not applicable; this task
does not include branch integration.

## Implementation

Only `backend/src/tests/admin/superAdminApiSecurity.integration.test.js` was
changed outside this evidence directory. Production code, APIs, schemas,
dependencies, configuration and the structured platform audit suite are unchanged.

The retained P1.7B.2D.1 `focused-suites.log` and `focused-suites-rerun.log` show
transactional `auditlogs` index/catalog races (`LockTimeout` code 24 and
`WriteConflict` code 112). The transaction retried successfully, but the harness
retained the rejected attempt in its unfiltered middleware audit-write Set.
The retained standalone historical run passed 11 checks, demonstrating the race's
timing sensitivity. All historical evidence remains byte-identical.

The correction:

- Awaits `AuditLog.init()` before the HTTP server accepts transactional requests.
- Returns each original `AuditLog.create()` promise unchanged, while adding only
  writes without a `{ session }` option to the middleware completion Set.
  Session-bound attempts remain owned and awaited by the transaction caller.
- Drains asynchronous middleware writes after HTTP responses and before database
  teardown. A `setImmediate` turn accommodates the response finish listener;
  `Promise.all` preserves rejection propagation, and successful batches are removed.
- Asserts zero pending middleware writes before disconnecting. Nested cleanup
  still disconnects Mongoose and stops the disposable replica set if an assertion fails.

Three added regression cases reproduce the relevant boundaries:

1. The first transactional audit insert succeeds inside the transaction and then
   rejects with `TransientTransactionError`. The driver retries exactly once,
   rolls back the first insert, and commits exactly one event. The rejected
   `AuditLog.create()` attempt never enters the middleware Set.
2. An asynchronous persistent transactional audit failure returns HTTP 500,
   restores the tracked database state byte-for-byte, creates no success event,
   and completes exactly one generic failure audit.
3. An asynchronous non-transactional audit rejection reaches the request helper's
   completion assertion even though production middleware logs the failure. The
   test asserts the exact error identity and retained rejected promise before
   explicitly consuming only that injected failure. A subsequent healthy settings
   request completes and persists exactly one middleware audit.

All **85 original assertion calls** remain unchanged; 18 assertion calls were
added. See `assertion-preservation.json` (AST-based comparison with HEAD).
Existing security, rollback, audit-count and privacy assertions were preserved.

## Affected security suite verification

Command, from `backend`:

```powershell
node --unhandled-rejections=strict --test --test-reporter=tap src/tests/admin/superAdminApiSecurity.integration.test.js
```

`security-standalone-verified.tap.log`: **14/14 passed**, zero failures,
cancellations or skips; exit 0. Teardown records `pendingMiddlewareWrites=0`,
MongoDB stopped, 301 fixture files removed and `productionDataUsed=false`.

The first sandboxed attempt was blocked before fixture setup completed by a
loopback `connect EACCES` restriction. Its retained `security-standalone.tap.log`
reports 1/2 top-level checks passed and is **not** counted as a successful run.
The same command passed with the required local-network execution permission.
No implementation changes were made in response to this environment failure.

## Two clean multi-suite runs

Command, from `backend`, executed twice in separate fresh Node processes:

```powershell
node --unhandled-rejections=strict --test --test-reporter=tap --test-concurrency=2 src/tests/admin/superAdminApiSecurity.integration.test.js src/tests/admin/platformStructuredAudit.integration.test.js
```

| Evidence               | Passed | Failed | Cancelled | Skipped | Exit |
| ---------------------- | -----: | -----: | --------: | ------: | ---: |
| `paired-run-1.tap.log` |     47 |      0 |         0 |       0 |    0 |
| `paired-run-2.tap.log` |     47 |      0 |         0 |       0 |    0 |

Each run starts fresh, isolated, loopback-only replica sets through the existing
`disposableRequestMongo` fixture, with unique temporary storage and ephemeral
ports. Both suites run concurrently. Each structured suite records all eight
lifecycle operations with two retry attempts and one committed event, plus all
eight audit-failure rollback cases and the existing security/privacy checks.

## Asynchronous completion and teardown verification

All three successful invocations use strict unhandled-rejection handling. Their
TAP logs contain no unhandled-rejection or post-test asynchronous activity
diagnostics. Each security teardown explicitly asserts and records zero pending
middleware writes. The unchanged structured audit suite drains its tracked writes
after each request and again after closing its HTTP server, before disconnecting;
settlement handlers remove those writes from its pending Set.

Both paired logs record successful cleanup for both fixtures (301 security and
208 structured fixture files per run), stopped MongoDB processes and no production
data use. Final process inspection finds no remaining `mongod` process.

## Finalization and static checks

The changed JavaScript file and new Markdown/JSON deliverables were formatted
using `frontend/node_modules/prettier/bin/prettier.cjs` in write mode, then checked
with the same explicit paths and options: `--single-quote --print-width 100
--trailing-comma none`. Raw TAP and static-check logs retain their original output.
Changed-file `node --check`, Prettier checks, `git diff --check` and
`git diff --cached --check` passed. See `static-checks.log`.

The source remains in the existing admin test folder; evidence remains in this
requested verification folder. Review found no abandoned imports or debugging
code. No repository files were moved or deleted. All task-created retained files
are required evidence or deliverables; no disposable scratch scripts were created.
The existing fixture removes only its own verified temporary MongoDB files and
empty storage directories. The successful clean runs followed prior fixture cleanup;
no source edits or further cleanup followed the verified source version.

`file-inventory.json` lists every task-owned file. `git-preservation-report.md`,
`git-preflight.json` and `git-final.json` document unchanged HEAD/index, source
scope and SHA-256 preservation of all 14 pre-existing untracked historical files.

Angular, Redis, browser, production builds and unrelated backend suites were not
run. No commits, pushes, deployments or permanent database writes occurred.
No remaining issue was found within this focused task. Work stopped after focused
verification and mandatory finalization.
