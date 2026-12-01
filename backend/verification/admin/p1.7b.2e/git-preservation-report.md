# P1.7B.2E — Git and artifact preservation report

Authorized/current branch: `fix/superadmin`. HEAD:
`5cc79ce9f6f35f3d117ff8fb3524546f41420f59`. PR target: not applicable. The current
working tree already includes the accepted staged D.2 security-test correction.
This task creates only the new E evidence directory and makes zero application
or test source edits.

## Initial observations and snapshot

The first read-only status showed 17 pre-existing staged paths and an untracked
D.3 directory. During read-only review, before creation of task artifacts, six D.3
Markdown/JSON files became staged externally. No staging command was issued here.
The retained preflight snapshot captures the resulting **23 pre-existing staged
paths**, with no unstaged tracked changes. That is the index preserved by the
final comparison; this report does not falsely attribute the earlier staging
transition to this task or claim it never occurred.

`git-preflight.json` records exact status, HEAD, hashes of index entries, staged
binary diff, unstaged binary diff and combined tracked diff. It also records exact
paths, byte sizes and SHA-256 hashes for **109 pre-existing files**, including all
existing A–D phase artifacts and changed source present at hash capture.

## Final comparison

`git-final.json` confirms unchanged HEAD/branch, index-entry digest, staged content,
unstaged tracked diff and combined tracked diff. New task-owned paths are confined
to `backend/verification/admin/p1.7b.2e/` and listed exactly in `file-inventory.json`.
No source file, API, schema, dependency, authorization or retention policy was
changed. There are no task-owned moved or deleted repository paths.

All **109/109 captured files remain byte-identical**. These two raw logs appeared
in the first listing but were already unavailable before hash capture:

- `backend/verification/admin/p1.7b.2d.3/paired-run-1.tap.log`
- `backend/verification/admin/p1.7b.2d.3/paired-run-2.tap.log`

No deletion or move command was issued by this task. Their original SHA-256 hashes
and byte sizes were not captured in the retained snapshot; their bytes are unavailable to restore.
The accepted D.3 report, structured results and exact test fingerprints remain
unchanged. See E1 in `REMAINING-LIMITATIONS.md`. The 109/109 preservation result is
limited to the files actually hashed, not the earlier un-hashed raw-log listing.

## Finalization and controls

Only the new task-owned Markdown/JSON deliverables were formatted in write mode.
Reviewed source syntax/format checks were read-only. Both `git diff --check` and
`git diff --cached --check` passed; detailed output is in `static-checks.log`.

No obsolete task-owned scratch files exist. The fresh test log, structured results,
review evidence and reports are essential retained deliverables. Existing MongoDB
fixtures removed only their own verified disposable files and empty temporary
directories; final process inspection finds no remaining MongoDB child. No
repository files were deleted or moved by this task.

No staging/unstaging, commits, pushes, branch changes, merges, resets, destructive
Git cleanup or deployments were performed. No production service, permanent
database or user file storage was mutated. Work stops after this consolidation.
