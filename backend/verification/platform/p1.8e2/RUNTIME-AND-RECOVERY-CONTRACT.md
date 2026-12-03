# P1.8E2 runtime and recovery contract

| Configuration | Behavior |
| --- | --- |
| `APP_PROCESS_ROLE=api` | HTTP API, read-side settings synchronization and Redis lifecycle. Starts no domain scheduler. |
| `APP_PROCESS_ROLE=worker` | Scheduler supervisor and local dependencies. No HTTP listener. |
| `APP_PROCESS_ROLE=combined` or unset | HTTP plus the shared worker runtime, preserving the default entry point. |
| `node backend/index.js --api-only` | Existing development-only loopback mode. |
| `WORKER_TASKS` | Optional comma-separated scheduler keys from the ownership matrix. Invalid keys fail startup for worker-capable modes. Existing feature gates still apply. |

The supervisor uses namespaced records in the existing MongoDB coordination collection. The existing unique document ID enforces one scheduling owner per key. Heartbeats publish every five seconds with a 45-second lease. Claims, renewals and cycle writes check MongoDB server time and an opaque ownership token. Successful cron and profile cycles record the completed slot. A takeover can restart an interrupted slot. During graceful shutdown, the process stops accepting new cycles, waits for existing drains, and releases only its own claims. A forced or timed-out stop leaves the lease to expire. Existing queue and domain leases guard writes inside a cycle.

Idle means a current lease with no active cycle. Running requires an active cycle on a current lease. Degraded records an unsuccessful owned cycle. Stale means the previous lease expired without a graceful stop. An absent or explicitly stopped owner is unavailable, and explicitly gated workers appear disabled when no current owner is verified. Authorization guards for System Health are unchanged.

A cycle success reports completion of the scheduler pass. It does not prove that every queued email arrived or that an upstream integration is healthy. Oldest due data uses existing predicates for supported durable queues. Unsupported or unverified backlog evidence is shown as unavailable. Durably recorded schedule slots and existing weekly checkpoints can be recovered. A cron window missed while all processes were offline may have no recorded slot, and E2 does not synthesize those historical runs.

The scheduler uses the existing coordination collection contract, including its TTL. Progress is retained for seven days after the latest claim or heartbeat. TTL is cleanup only. Availability and takeover depend on explicit lease comparison. There are no schema, index or dependency changes. External provider effects and existing refresh operations retain their domain-specific guarantees. E1 does not automatically retry uncertain delivery.
