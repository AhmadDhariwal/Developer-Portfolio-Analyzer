# Git preservation report

| Check                    | Verified result                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| Branch and source ref    | `fix/architecture` and `refs/heads/fix/architecture`                                       |
| HEAD and tree            | `e6172c09c22afeacef91bc4df626562e39d136af` and `129f9aa0e14c78cd3ff71b9abae355191b43c5f8`  |
| Index SHA-256            | `82DCAA0B5D5BC9FFE30160806AEF9B7387431D58757B473DAC43FFFA18A14E3C` before and after        |
| PR or integration target | Not applicable                                                                             |
| Pre-existing work        | 44 changed/untracked paths preserved byte for byte.                                        |
| P1.8B2 inventory         | Three tracked paths modified and twelve paths added. No repository paths moved or deleted. |

The destination was absent at preflight. The [inventory](file-inventory.json) lists exact paths and pre-existing hashes. Syntax, Prettier and whitespace checks passed. Runtime fixtures used their own MongoDB, Redis and browser processes. No staging, commits, pushes, deployments or permanent database writes occurred.

The retained baseline includes bundle sizes and browser measurements. The corresponding temporary Angular build was then removed after verifying its exact root and 37 owned entries. The earlier sandbox build was already absent.
