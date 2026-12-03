# P1.8E2 worker ownership matrix

The main runtime was starting domain schedulers in the HTTP listener callback. The dedicated Weekly Reports command also started a cron and a separate poll loop. E2 gives both entry points the same scheduler ownership mechanism. Existing domain claims continue to govern individual writes and external calls.

| Scheduler key | Work and original trigger | Domain ownership and recovery |
| --- | --- | --- |
| `emailRetryQueue` | Interval sweeps now start immediately on acquisition. Invitation delivery and Support ticket email share the sweep. | Invitation lease and quarantine are unchanged. Support uses its existing ticket lease and unknown-delivery state. Polling remains bounded. |
| `notificationRetention` | Interval and initial catch-up when existing retention approval and worker flags are set. | Existing MongoDB lease, per-owner transaction, security-message exemption and exact retention predicates. |
| `integrationSync` | Interval and initial scan of due connections. | Per-connection lease, persisted next sync, provider admission and transaction fences. Expired leases become eligible per the existing due filter. |
| `jobSourceSync` | Interval, immediate prewarm and one completed cycle per profile time bucket. | Existing Redis refresh gate and per-provider quota. Without quota state, refresh is deferred. |
| `newsIngestion` | Broad ingestion and prewarm interval, plus the existing nested discovery poll and wake callback. | Retains Redis ingestion/discovery leases, queue claims and catalog fencing. Losing the scheduler lease stops both local timers. Due age for the Redis discovery queue is unavailable in the Mongo-based health view. |
| `courseCatalogMaintenance` | Existing hourly cron and recovery of an interrupted recorded slot. | Existing catalog pool lease, bounded URL audits and existing catalog persistence. |
| `courseGapDiscovery` | Existing minute cron and first bounded sweep when enabled. | Existing course queue, leases and claim fencing. Separate scheduler identity permits maintenance and discovery to make progress independently. |
| `weeklyReport` | Existing cron/timezone, current interrupted-batch recovery and one-minute retry of a failed page. Legacy dedicated startup retains its existing generation catch-up. | Existing report-generation and scheduler leases, per-week page checkpoint, report revision and recipient preferences. |
| `weeklyReportDelivery` | Existing delivery sweep takes its own shared scheduler identity, including when generation is disabled. | Existing document claim, bounded retry and uncertain-send quarantine. The main email worker and legacy weekly entry do not schedule a second copy. |
| `interviewQuestionIngestion`, `interviewQuestionMaintenance` | Existing configurable cron schedules and replay of the recorded interrupted slot. | Shared bank lease prevents competing mutations. E2 also checks scheduler and job continuation between topics. |
| `settingsSync` | Local cache refresh on API and unified worker runtimes. | Process-local policy freshness. Its health row is explicitly local. It does not own application jobs. |

Startup entries are `backend/index.js` and the compatibility command `backend/src/modules/weekly-reports/workers/weeklyReports.js`. Interactive notification SSE polling, request-triggered Jobs cache refresh, News queue wakeups, Redis reconnect/revision retry, and request budgets keep their existing request or resource lifecycle. Migration, seed, audit and verification scripts remain operator commands. No deployment definition changed.
