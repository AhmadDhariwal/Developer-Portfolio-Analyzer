# Git preservation report

| Item                         | Before and after                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Branch and ref               | `fix/architecture`, `refs/heads/fix/architecture`                                                                   |
| HEAD                         | `e6172c09c22afeacef91bc4df626562e39d136af`                                                                          |
| HEAD tree                    | `129f9aa0e14c78cd3ff71b9abae355191b43c5f8`                                                                          |
| Git index SHA-256            | `82DCAA0B5D5BC9FFE30160806AEF9B7387431D58757B473DAC43FFFA18A14E3C`                                                  |
| PR target                    | Not applicable                                                                                                      |
| Tracked status               | Clean, including staged entries                                                                                     |
| Pre-existing untracked state | Six P1.8A deliverables. Their exact paths and verified SHA-256 digests are in the [inventory](file-inventory.json). |
| Review additions             | Five P1.8A.1 artifacts. The destination did not exist at preflight. No modifications, moves or deletions.           |

Checks passed for the unchanged branch/HEAD/tree, index identity, exact untracked set, six P1.8A file digests, JSON and local references, and formatting and whitespace of added artifacts. No application test, build, startup, database operation, deployment, staging, commit or push was performed. The review used repository reads and report validation.
