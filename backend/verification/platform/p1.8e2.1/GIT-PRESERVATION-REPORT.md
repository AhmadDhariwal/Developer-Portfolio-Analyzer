# P1.8E2.1 Git preservation report

| Check                                      | Result                                     |
| ------------------------------------------ | ------------------------------------------ |
| Authorized and actual branch               | `fix/architect-1`                          |
| Initial HEAD                               | `2b14c9815b3460ac3641c79775c1b03f8288c072` |
| PR target                                  | Not applicable                             |
| Initial index                              | 13 staged E2 paths                         |
| Initial unstaged and untracked changes     | None reported by Git                       |
| E2.1 changes to the index                  | None                                       |
| Existing repository files moved or deleted | None                                       |

`workerRuntime.js` has an E2 staged version and a separate E2.1 worktree diff. The inventory records the staged Git blob and the tested worktree SHA-256. The existing System Health source, E2 tests and E2 evidence retain their staged content.

The initial sandboxed fixture could not connect to disposable MongoDB over loopback. Verification used the authorized escalation for the same private fixtures. Fixture cleanup stopped disposable MongoDB processes and removed only their own data.

The existing Weekly Reports reliability suite regenerated `backend/verification/weekly-reports/finalization/mongo-results.json`. The file was clean at preflight and was restored byte-for-byte from HEAD. The restoration was checked against its Git blob hash.

[Exact inventory and hashes](./FILE-INVENTORY.json)
