# P1.6C.3.1 frontend verification

Implementation verification on `admin/settings`, HEAD `f1ce6c5c6621fa2a52a834bbc399b045af9dd22d`. The browser uses the compiled production Angular app, actual Express routers, real authorization/audit middleware, and a disposable MongoDB replica set. Historical P1.6C.3 QA is preserved.

## Navigation and authorization

Direct navigation and reload pass for `/app/admin-console`, `/app/admin-console/overview`, `/app/admin/console`, `/app/admin/console?tab=preferences`, and `/app/admin-console/performance-statistics`. The first three resolve to `/app/admin/organization`; preferences resolves to organization settings and performance to `/app/admin/performance`. Browser Back and Forward between organization views pass without a redirect loop.

The browser checks the legacy alias plus all six canonical organization routes for five account types (35 combinations). Affiliation-only Admins reach the working legacy dashboard, revoked Admins do not render organization configuration, and Recruiter, Developer, and Super Admin accounts return to their own workspace homes. The affiliation-only dashboard's KPI content is verified, rather than merely checking its URL.

## Notification destinations

Nineteen end-to-end cases verify `createNotification`, the persisted MongoDB record, `GET /api/notifications`, and a real notification bell click:

- Organization Overview, General Settings, Policies, Members, Invitations, and Usage.
- Admin Dashboard, Teams, Recruiters, Developer Discovery, Jobs, Performance, and Activity Logs.
- Legacy Console Preferences.
- External HTTPS URL, protocol-relative URL, unknown organization subroute, unexpected redirect query, and foreign Recruiter Jobs destination.

Invalid targets normalize to the existing safe backend fallback; Admin browser navigation remains inside Activity Logs. An allowed Recruiter path still falls back for an Admin account. Unit coverage additionally rejects script URLs, traversal/encoded traversal, object targets, and unexpected query parameters. Notification rate limits are unchanged.

## Seven-profile Overview matrix

Each profile retains the original long unbroken audit action in full. Checks inspect all activity-card descendant rectangles and scroll width, every main action/link boundary, and containment of all cards. The governance audit link is scrolled into view and clicked successfully in each profile.

| Profile         | Activity card width | Card scroll/client width | Clipped audit descendants / controls | Screenshot                                          |
| --------------- | ------------------- | ------------------------ | ------------------------------------ | --------------------------------------------------- |
| 1440×900 Light  | 555 px              | 553 / 553 px             | 0 / 0                                | [PNG](screenshots/1440x900-light-organization.png)  |
| 1440×900 Dark   | 555 px              | 553 / 553 px             | 0 / 0                                | [PNG](screenshots/1440x900-dark-organization.png)   |
| 1024×768 System | 347 px              | 345 / 345 px             | 0 / 0                                | [PNG](screenshots/1024x768-system-organization.png) |
| 768×1024 Light  | 359 px              | 357 / 357 px             | 0 / 0                                | [PNG](screenshots/768x1024-light-organization.png)  |
| 390×844 Light   | 364 px              | 362 / 362 px             | 0 / 0                                | [PNG](screenshots/390x844-light-organization.png)   |
| 390×844 Dark    | 364 px              | 362 / 362 px             | 0 / 0                                | [PNG](screenshots/390x844-dark-organization.png)    |
| 320×640 Light   | 294 px              | 292 / 292 px             | 0 / 0                                | [PNG](screenshots/320x640-light-organization.png)   |

The original QA measured 1184 px content in these 294–555 px cards. The corrected layout wraps the action and explanatory text inside the cards. No audit content or governance links were removed or hidden. Representative desktop Light and mobile Dark screenshots were also visually inspected.

## Evidence and checks

Final post-cleanup checks: **906 Angular tests passed across 149 files**, TypeScript passed, and the production build passed with three existing bundle/style budget warnings. Prettier write/check passed for all eight changed or added frontend source/script files. The final browser evidence records seven passing profiles, 19 notification cases, 35 authorization routes, and no CSP, audit-write, or rate-limit errors.

- [browser-evidence.json](browser-evidence.json): exact targets, route outcomes, descendant/card/control geometry, telemetry, and fixture cleanup.
- [browser-tests.log](browser-tests.log): local browser run output.
- [angular-tests.log](angular-tests.log): full `npm test -- --watch=false` output.
- [angular-build.log](angular-build.log): `npm run build` output, including existing budget warnings.
- [typescript.log](typescript.log): TypeScript compiler output (empty on success).
- [prettier.log](prettier.log): explicit source-file formatting check after write mode.
- [Backend implementation report](../../../../backend/verification/admin/p1.6c.3.1/IMPLEMENTATION-REPORT.md): exact source inventory, authorization matrix, database side effects, cleanup, and Git preservation.

This is targeted implementation verification. No independent acceptance, commit, push, merge, deployment, or production mutation was performed.
