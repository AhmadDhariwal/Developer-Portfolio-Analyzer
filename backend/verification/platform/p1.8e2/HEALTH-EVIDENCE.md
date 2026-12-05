# P1.8E2 System Health evidence

| Observation                       | Evidence                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API-only before any worker starts | Authenticated System Health reported the email worker unavailable and Courses maintenance disabled. The shared collection held no scheduler claims. Invitation and retention backlog remained unchanged.    |
| Remote worker active and idle     | A separate worker made the email row show running during the held provider call. After processing, the idle row showed a shared heartbeat, last success and verified empty backlog.                         |
| Stale and stopped                 | Forced termination surfaced stale after lease expiry. The replacement cleared eligible backlog and quarantined the interrupted invitation. Graceful release showed unavailable when there was no successor. |
| Configured Redis                  | The same Redis resolver recognized the explicit fixture URL and the token-based resolver path. A disposable Redis outage changed the cache status and its restart restored healthy.                         |
| Authorization                     | The authenticated Super Admin route returned health from the API-only process. The unauthenticated request received HTTP 401.                                                                               |

Headless Chrome rendered the authenticated System Health route against the live fixture. The remote worker row showed Idle and No due work, and the table displayed Last Success.

## Observed timings

The initial email backlog was 130,116 ms old. In the shortened-lease run, the worker showed stale 3,693 ms after termination and takeover plus backlog recovery was verified after 11,800 ms. The in-flight delivery drained in 1,502 ms.

Six authenticated notification reads before starting workers took 131–280 ms. Six reads while the two workers were starting took 114–234 ms. This was a small loopback sample and does not establish API capacity or production contention.

In the first fresh run to complete the backend checks with the default 45-second lease, the injected interview provider failure surfaced as degraded before a later success. The email worker showed stale after 44,667 ms. Takeover and backlog recovery were verified after 53,068 ms, and the in-flight delivery drained in 1,384 ms. The initial email backlog was 129,636 ms old. The two six-request API samples were 110–229 ms before starting workers and 119–242 ms during startup.

The final fresh run passed both the browser and backend checks. The email backlog started at 128,122 ms. Stale status appeared at 44,675 ms after termination, takeover and backlog recovery were verified by 51,006 ms, and the active delivery drained in 1,336 ms. Notification requests took 113–230 ms before worker startup and 111–236 ms during startup.

## Interpretation

Last success measures completion of the scheduler pass. External delivery outcomes stay with the domain records. Oldest due is verified only where the catalog can query supported durable queues. If a bounded read cannot establish eligibility, the health view presents backlog evidence as unavailable.
