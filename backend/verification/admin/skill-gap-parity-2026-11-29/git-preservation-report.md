# Git preservation

Branch `fix/super-admin` at `84139a8d0893cce5d4b8f2ce30890373c188986c`. No PR target applies.

[Preflight snapshot](git-preflight.json) records every staged index entry, the full file-level worktree status, and SHA-256 of the 234 pre-existing changed or untracked files. [Additional baseline hashes](additional-evidence-baselines.json) cover clean evidence paths that legacy regression fixtures might write.

The two intentional application changes are the Performance chart template and its focused spec. Investigation scripts, logs, screenshots and reports are stored in this new evidence directory.

Legacy backend tests wrote to fixed historical verification output paths. After each writer completed, I compared the indexed bytes with the saved original SHA-256 and put back only byte-identical worktree contents. The test-generated and original digests are recorded in the recovery evidence. No Git operation changed the index. Prior reports and screenshots retain their original bytes.

Verification after the last test writer confirmed all 234 originally changed and untracked files match preflight SHA-256, as do the four additional evidence baselines. All index entries match preflight, with 32 staged paths. Recovery details are in [Admin and core](legacy-admin-core-evidence-recovery.json) and [recruiter](legacy-recruiter-evidence-recovery.json). See [final status](git-final.json).
