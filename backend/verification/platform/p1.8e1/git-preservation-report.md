# P1.8E1 Git preservation

| Check                 | Preflight and final value                                          |
| --------------------- | ------------------------------------------------------------------ |
| Branch                | `fix/architecture`                                                 |
| HEAD                  | `0c84e69bb1f289124cf53b671f4ac0541b4b4c54`                         |
| HEAD tree             | `475fb8e0c3f9c2e5f3eb9286ac8957256f8b03f2`                         |
| Integration target    | Not applicable                                                     |
| Existing staged paths | 12 P1.8C2 paths                                                    |
| Git index SHA-256     | `5D566D433E2EC76E6F994D3DD32ED1335B002929E2605A52D066FACEFB0EF614` |

All 12 pre-existing staged path contents match their preflight SHA-256. P1.8E1 application changes, focused tests and deliverables are unstaged. No files moved or were deleted from the repository. The legacy regression suite refreshed its historical raw audit fixture during the run. The preflight content of that exact tracked file was restored from the original HEAD blob and its Git diff is empty.

The test database and browser profile were disposable. The task-owned temporary build was removed after verification. The [file inventory](./file-inventory.json) lists exact changed paths and source hashes.
