# DPA P1.7B.1.1 Super Admin remediation

This is implementation and local verification evidence for independent re-acceptance.

## Changes

- The Organizations directory links to `/super-admin/organizations/:id`. The detail page shows the organization identity and status, open job count, and separately paginated team, Admin, and recruiter directories. It supports loading, empty, error, and retry states. Suspend and reactivate use the existing lifecycle endpoints.
- `GET /api/super-admin/organizations/:id` has an explicit platform grant. It validates the identifier, resolves canonical organization scope from MongoDB, and selects the minimum fields. Directories expose only ID, name, and active status. Account groups use persisted organization affiliation, consistent with the existing platform directories. They are not presented as current membership authority.
- The Super Admin sidebar links to `/super-admin/activity-logs`. The old settings URL redirects to the same guarded screen. `GET /api/super-admin/activity-logs` reads only recognized, unarchived platform mutation events with no tenant or team scope. It maps stored routes to static labels and returns timestamp, method, HTTP result, and event ID. Request or response bodies, IP addresses, actor identifiers, raw routes, and tenant identifiers are outside the response.
- The legacy Activity Logs component follows directory pagination at 100 items per request for teams, Admins, recruiters, and developers. It keeps the directory search and organization, role, and team filters. A filter change cancels older directory reads. Tenant Activity Logs routing and role-based audit API behavior remain in place. The old platform URL opens the platform-only UI rather than exposing the legacy tenant-aware audit view.

Both new APIs are reads. There are no new organization create, edit, or delete operations, changes to lifecycle authorization or P1.7B.2 behavior, migrations, or changes to backend page limits.

## Evidence

- [API evidence](API-TEST-EVIDENCE.json)
- [Browser evidence](browser-final/browser-evidence.json)
- [Git preservation](git-preservation-report.md)
- [Exact SHA-256 inventory](file-inventory.json)

## Local verification

| Check                                              | Result                                                                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super Admin API on disposable MongoDB              | 10 passed. The fixture checks 22 operations against nine denied actor categories, or 198 route denials.                                                                         |
| Broader Admin, Recruiter, audit, and notifications | 110 passed. Two reported failures correspond to one invitation race assertion and its parent test.                                                                              |
| Isolated Admin scope rerun                         | 25 passed, including the invitation race. No backend tests were skipped.                                                                                                        |
| Focused Angular                                    | 7 passed, including guard, organization navigation, and legacy tenant/filter compatibility.                                                                                     |
| Full Angular                                       | 930 passed across 153 files.                                                                                                                                                    |
| TypeScript and production build                    | Passed. Existing budget warnings remain.                                                                                                                                        |
| Syntax, applicable Prettier, and Git whitespace    | Passed for this work.                                                                                                                                                           |
| Real-stack Chrome                                  | 7 workflow checks passed, 13 screenshots, and no unexpected runtime errors or HTTP failures. Six desktop/mobile layout checks found no clipped controls or horizontal overflow. |

The browser used the actual production Angular output and Express API on disposable MongoDB. The fixture preloaded recognized audit records to exercise a real second page. The test delayed and interrupted real requests to check loading and recovery. It also verified history, refresh, legacy URL redirection, and denial of the platform screen to unauthenticated users and Organization Admins. The initial browser attempt stopped at an incorrect harness selector. The corrected run completed.

- [Platform tests](platform-api.log)
- [Broader backend run](backend-regressions.log) · [Admin scope rerun](admin-scope-rerun.log)
- [Full Angular](angular-full.log) · [Focused Angular](angular-focused.log) · [Production build](build.log)
- [Organization details](browser-final/screenshots/organization-details-desktop-light.png) · [Mobile Activity Logs](browser-final/screenshots/activity-390-dark.png)

Implementation stops at local verification. Independent re-acceptance remains a separate step.
