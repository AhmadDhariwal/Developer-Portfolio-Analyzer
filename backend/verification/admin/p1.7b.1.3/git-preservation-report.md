# Git and historical-evidence preservation

Requested and actual branch: `fix/super-admin`. HEAD: `9fde4fa51cb17d8cce1ad90e0e14ae7928411da7`. PR target: not applicable; local verification only.

Git branch, HEAD, staged and unstaged changes were inspected before editing. The existing staged entries were not staged, unstaged, committed, reset, or otherwise changed by this task. Task edits overlay the existing work only in the explicitly inventoried source files. Before-edit source digests are in `source-preflight.json` and `fixture-preflight.json`.

The broad preservation snapshot contains 19,674 files outside the approved source edits and new verification scripts. It was captured during verification after a slow initial sandbox scan was superseded. It is supplemented by a zero-difference comparison of untouched pre-existing changes with the prior P1.7B.1.2 preflight. The entire index is compared directly with that prior preflight. This timing limitation is disclosed rather than treating the broad snapshot as a before-edit snapshot.

Six legacy test-default report overwrites were recovered using verified original Git bytes after retaining the new test results. `legacy-test-evidence-recovery.json` lists the exact paths, generated-result hashes, retained destinations, and recovered hashes. The final snapshot check detected the last three; the runner now selects task-specific destinations, including a newly configurable application concurrency evidence path. A brief Windows write-sharing failure and its successful retry are retained in the recovery logs. No unrelated source or user edit was recovered.

Historical SHA-256 comparisons retain all differences, including old superseded sources and missing historical files. The previous P1.7B.1.2 evidence inventory still matches 51/51. No historical artifacts were removed or reconstructed. The initial staged/unstaged work is preserved, with task-owned source changes enumerated separately in `file-inventory.json`.

Final whole-snapshot preservation and index comparison results are recorded in `git-final.json`; success requires every one of the 19,674 snapshot files and the entire index to match. No Git mutations, commits, pushes, branch changes, PR actions, or deployments were performed. Only the two task-owned temporary log paths in `cleanup.json` were deleted; no directories were recursively deleted by this task.
