# P1.8E2.1 failure evidence

| Fault or condition                           | Verified behavior                                                                                                                                                                                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All application runtimes stopped             | The database retained committed invitation work. A worker generated the open week's report after startup even though no process was running at the Monday cron slot. The existing checkpoint prevented a second report revision.                                                                           |
| Worker pause and Mongo interruption          | The worker's event loop was blocked for 14 seconds while the fixture closed its MongoDB sockets. A second process took over after lease expiry. On resumption the stale continuation guard returned false and the stale attempt left the successor's completion slot intact.                               |
| Course lease replaced during a provider read | The fixture advanced the held domain lease to expiry in the isolated database. A second process saved four successful audits. The original 404 response returned afterward and every replacement audit remained intact.                                                                                    |
| Forced shutdown                              | The production 15-second application deadline exited with code 1 while a provider stub remained held. The invitation remained processing. After the real scheduler lease elapsed, the test advanced only the disposable invitation's 120-second attempt lease to exercise recovery without waiting for it. |
| E1 handoff and graceful drain                | The interrupted invitation reached uncertainty quarantine after a single handoff. Newly committed work sent after takeover. A separate in-flight delivery completed during graceful shutdown.                                                                                                              |
| Remote System Health                         | The separate API observed stale status after forced termination and shared idle status with last success and verified empty backlog after recovery. The authenticated route used the real backend.                                                                                                         |

The standalone Weekly Reports reliability suite also exercised checkpoint pagination, retry of an incomplete page, repeat-run suppression and transactional fencing. The E1 suite retained its atomic intent, concurrency, retry, invalidation and uncertainty tests. The System Health frontend and Redis-specific evidence from [E2](../p1.8e2/TEST-EVIDENCE.md) cover components this change did not edit.

The focused regressions passed eight E1 test entries, one disposable Weekly Reports reliability entry, three Weekly Reports scheduler tests and ten interview hardening tests.

The sandboxed attempt could not connect to its own MongoDB fixture over loopback. Verification used the same disposable fixtures with approved host execution. The benchmark stayed within the real per-owner Notifications limit.

The final baseline run passed all four E2.1 checks. The deadline exit took 15,039 ms and the restarted worker reached verified idle after recovery in 7,403 ms from launch. The three MongoDB fixtures stopped and removed 56, 70 and 444 fixture-owned files, respectively.

The separate fresh fixture passed all four checks with the default application lease. The deadline exit took 15,041 ms. After the expired scheduler claim became eligible, the new worker reached verified idle in 6,666 ms from launch. The fresh fixtures stopped and removed 56, 70 and 444 fixture-owned files, respectively.

Run the local suite from the repository root with loopback access and the installed disposable MongoDB fixture. The second run uses new fixture stores and reverses benchmark order.

```powershell
node --test backend/src/tests/core/workerResilience.integration.test.js
$env:DPA_E21_FRESH = '1'
node --test backend/src/tests/core/workerResilience.integration.test.js
```
