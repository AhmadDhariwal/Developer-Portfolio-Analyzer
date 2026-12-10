# P1.8C2 Git preservation

| Check             | Preflight                                                          | Final checkout                                                     |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Branch            | `fix/architecture`                                                 | `fix/architecture`                                                 |
| HEAD              | `e6172c09c22afeacef91bc4df626562e39d136af`                         | `506afa9b7783fb2ddf73b274326d9f0e0deb1ef9`                         |
| HEAD tree         | `129f9aa0e14c78cd3ff71b9abae355191b43c5f8`                         | `5e9aab0e669190f57baa247c488c69bde7000141`                         |
| Git index SHA-256 | `CE2F7CEE98AD024D52D952C085E7905C2CDE5ADEC56358E569EAFFFB43CF3CE9` | `14AA49405046E9CC4520576B24AADB51BFF46CF41BAFB4BD0B63D1FE06C518A2` |
| Staged paths      | 65                                                                 | 29                                                                 |

The branch advanced outside the C2 task. The new commit contains the previously staged architecture work, and the C1 changes and evidence are now staged. The 94 paths recorded at entry are still present. The 91 paths outside the three C2 service edits matched their preflight content hashes. All three C1 service blobs staged in the current index match their preflight content after applying the repository's optional line-ending normalization.

C2 made no Git index, branch, commit, remote or deployment changes. Its three service edits, benchmark runner and verification artifacts are unstaged. No repository files moved or were deleted. All database data was confined to disposable fixture instances. See [file inventory](./file-inventory.json) for the exact tested paths and hashes.
