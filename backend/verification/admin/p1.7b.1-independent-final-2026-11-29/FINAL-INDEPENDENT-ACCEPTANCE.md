# DPA P1.7B.1 final independent Super Admin security acceptance

**Verdict: BLOCKED**

The installed Super Admin API boundary passed the tested P1.7B.1 requirements. The requested end-to-end journey remains incomplete because the Organizations directory has no detail route or row entry point, the legacy Activity Logs URL redirects the platform operator to the Dashboard, and the Activity Logs filter code requests 200 directory rows against a cap of 100. Both issues were reproduced in Chrome or real Express. The organization router supports list, suspend, and reactivate. Organization detail, create, edit, and delete operations are absent from this platform surface.

The audit used `fix/super-admin` at `9fde4fa51cb17d8cce1ad90e0e14ae7928411da7`. The opening Git inspection briefly showed the parent `84139a8d` and 74 staged paths. By the saved preflight, commit `9fde4fa5` had appeared and those paths were committed by an external workspace action. The saved preflight and final HEAD and index match. See [Git preservation](git-preservation-report.md).

## Platform authorization and API

- The current router exposes 20 registered operations. Nine non-platform fixture categories were each exercised against all 20 operations. Missing authentication returned 401. Authenticated non-platform and inactive accounts received 403. The suite also checks rejection of client-supplied authority in its existing fixtures, sanitized denial envelopes, no platform cookies, and unchanged domain snapshots. Audit checks assert records do not contain supplied request/response bodies or unverified tenant IDs.
- The active Super Admin exercised all 11 registered reads and all nine writes on the real Express server. Evidence confirms account create/read/edit/deactivate/reactivate/delete, organization suspension/reactivation, recruiter team assignment/removal, and settings updates. Writes were checked against disposable MongoDB. Unknown authenticated operation returned 404. Fresh account creation and team assignment correctly return 201.
- A synthetic setting credential was encrypted at rest, masked in the API response, and preserved when a blank value was submitted. Concurrent disjoint settings patches both committed. Fault injection forced five unsuccessful compare-and-swap attempts and verified a sanitized 409 with unchanged persisted state. The storage fault test returned the sanitized organization API 500.
- The Redis worker rerun verified concurrent settings synchronization, maintenance cold start, and recruiter cache behavior with fresh dedicated Redis. Pending P1.7B.2 lifecycle semantics remain outside this acceptance.
- The current API contract tests verified limit boundaries, malformed and duplicate filters, literal search, sort validation, response allowlists, contradictory tenant filters, and unrelated recruiter/team rejection. Global ordering for derived recruiter metrics remains a documented reporting limitation.

[Security matrix](SECURITY-ACCEPTANCE-MATRIX.json) · [API evidence](API-ACCEPTANCE-EVIDENCE.json) · [Platform test log](platform-api-tests.log)

## Historical evidence and quality

The P1.7A architecture and roadmap, P1.7B.1 implementation report, and prior QA reports were used as the scope and historical baseline. The historical `platform-api-tests.log`, `tenant-regressions.log`, and `affected-regression-rerun.log` remain absent. The historical inventory identifies `2a49e431` and describes an earlier staged tree. Fresh logs and a new checksum inventory are kept under this acceptance directory.

The changed test and browser paths pass Prettier. With Git line endings handled appropriately, `backend/index.js` and `adminScopeAndAnalytics.integration.test.js` fail the same formatter check at both the prior and current revisions. The two previously flagged recruiter files pass with automatic end-of-line detection. These baseline files were left as found.

[Browser acceptance](BROWSER-ACCEPTANCE-REPORT.md) · [File inventory](file-inventory.json)

## Regression results

| Run                                                               | Result                                                          |
| ----------------------------------------------------------------- | --------------------------------------------------------------- |
| Focused platform API, settings session, and contention            | 9 passed, 0 failed, 0 skipped                                   |
| Corrected sequential tenant authorization and notifications rerun | 27 passed, 0 failed, 0 skipped                                  |
| Admin compatibility and audit rerun                               | 10 passed, 0 failed, 0 skipped                                  |
| Dedicated Redis settings and recruiter workers                    | 2 passed, 0 failed, 0 skipped                                   |
| Super Admin component specs                                       | 5 passed                                                        |
| Full Angular, isolated worker rerun                               | 923 passed across 152 files                                     |
| TypeScript and production build                                   | Passed. Existing bundle and stylesheet budget warnings remained |
| JavaScript syntax                                                 | Passed                                                          |
| Git whitespace                                                    | Working tree and index checks passed                            |

The broad first backend run had 105 passes and six failures. Two were caused by a Windows path construction error in the evidence redirect. Four came from notification fixture startup and Mongoose worker deadlines. The targeted sequential rerun passed. The initial Redis worker run encountered deadlines and passed on a fresh dedicated Redis instance. The first full Angular run encountered a worker exit. The second had two five-second timeouts outside the new Super Admin spec. The isolated worker rerun passed. No skips were reported in the retained final suites.

The added checks modify only test and verification paths. The Super Admin implementation and Organization Admin implementation were not edited by this acceptance. No P1.7B.2 work, commits, pushes, deployments or production data access occurred.
