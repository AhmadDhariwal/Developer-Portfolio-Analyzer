# P1.8E2 Git preservation report

| Check                               | Result                                                           |
| ----------------------------------- | ---------------------------------------------------------------- |
| Initial and final branch            | `fix/architect-1`, confirmed by the user                         |
| Initial and final HEAD              | `2b14c9815b3460ac3641c79775c1b03f8288c072`                       |
| Initially requested ref             | `fix/architecture` at `ab8c0feb7626fdaf3ff62cd46ac16b1bcfa010bd` |
| PR target                           | Not applicable                                                   |
| Initial worktree and index          | Clean                                                            |
| Branch, index and remote operations | No switch, merge, staging, commit, push or deployment            |
| Repository files moved or deleted   | None                                                             |

The existing Notifications retention test rewrote `backend/verification/notifications/retention-results.json` during a regression run. The initial worktree was clean and the file was restored byte-for-byte from HEAD after the test. The E2 evidence lives in this directory. Disposable test processes and their data were scoped to fixture-owned paths and loopback endpoints.

The [file inventory](./FILE-INVENTORY.json) lists base-commit files, the final working changes and SHA-256 hashes of the tested G08 source files as stored in the working tree.
