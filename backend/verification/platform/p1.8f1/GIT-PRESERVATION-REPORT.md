# P1.8F1 Git preservation

| Check                                   | Observation                                |
| --------------------------------------- | ------------------------------------------ |
| Authorized and actual branch            | `fix/architect-1`                          |
| Initial HEAD                            | `a10d14a2687cc41aa5f8ff55a1e4ea95d05c6bc8` |
| PR target                               | Not applicable                             |
| Initial index                           | 17 staged E2.1 paths                       |
| Initial unstaged and untracked paths    | None reported by Git                       |
| Index actions by F1                     | None                                       |
| Repository files moved or deleted by F1 | None                                       |

`backend/src/modules/weekly-reports/services/weeklyReportService.js` carries its accepted E2.1 index blob and a separate F1 worktree diff. The [exact inventory](./FILE-INVENTORY.json) records the original index paths, Git blob IDs, F1 paths and final source SHA-256 hashes.

Disposable verification used fixture-owned MongoDB paths and loopback endpoints. A frontend build is retained in the existing ignored build output for the browser check.
