# P1.8E2 implementation report

G08 uses a shared worker supervisor for the default combined server, explicit API and worker roles, and the existing dedicated Weekly Reports entry point. The catalog routes each scheduler to its existing service. MongoDB coordination controls scheduler ownership and records progress. Per-job claims and checkpoints continue to govern recoverable work within each scheduler.

## Changes verified against the existing implementation

- A graceful drain keeps renewing valid leases until the scheduler and its in-flight cycle settle. An operation whose cycle record is written after shutdown starts is deferred before dispatch. The in-flight cycle can finish and write progress while its lease is still valid.
- The health reader evaluates leases against MongoDB time. It counts a cycle as active only when it belongs to the current claim. Recovery still sees the prior interrupted slot.
- Redis configuration detection shares the runtime's URL resolver. System Health distinguishes missing settings, a configured but disconnected client, and a successful ping.
- The invitation dispatch, lease, and quarantine rules established in E1 apply to every runtime role. The dedicated and combined workers share scheduler ownership with the compatibility entry point.

## Scope

The branch's G08 base commit is `2b14c9815b3460ac3641c79775c1b03f8288c072`. The user confirmed this branch after preflight found it checked out with the existing G08 implementation. The preceding commit, `ab8c0feb7626fdaf3ff62cd46ac16b1bcfa010bd`, is the tip of `fix/architecture`.

[Ownership matrix](./WORKER-OWNERSHIP-MATRIX.md) · [Runtime and recovery contract](./RUNTIME-AND-RECOVERY-CONTRACT.md) · [Deployment and rollback](./DEPLOYMENT-AND-ROLLBACK.md) · [File inventory](./FILE-INVENTORY.json)
