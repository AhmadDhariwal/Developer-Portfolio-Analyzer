# Independent Chrome acceptance

Google Chrome ran against the freshly compiled Angular production build and real Express on a disposable MongoDB replica set. The earlier harness supplied stack startup and cleanup. This acceptance added independent fixture population, direct MongoDB comparisons and lifecycle assertions.

Chrome completed nine automated workflows and six layout checks with 16 screenshots. The recorded page errors, console errors, and unexpected API responses were empty. Each of the three organization page controls issued one request and kept the other directory pages intact. A separate MongoDB query over the fixture established the expected record order. MongoDB independently counted one open job, matching the API and displayed total. The Teams, Admins and Recruiters fixture totals were 14, 13 and 14. An empty organization rendered all three empty states. The browser verified lifecycle state after refresh, navigation history, guarded canonical and legacy audit routes, authorized tenant Activity Logs, filter cancellation, pagination, and controlled loading/error recovery.

## Functional blocker

An active user with a disabled direct Admin membership appears on Organization Details under `Admins` with the unqualified label `Active`. The rendering uses the user account's active flag. The screen gives the operator no indication that the roster comes from affiliation or that the account lacks active direct Admin membership. This fails the acceptance criterion that platform operators must be able to distinguish affiliation or account status from current organization authority. The API authorization matrix continued to deny the disabled Admin. No bypass was demonstrated.

- [Machine-readable evidence](browser/browser-evidence.json)
- [Disabled membership presentation](browser/screenshots/organization-disabled-membership-presentation.png)
- [Independent directory page two](browser/screenshots/organization-independent-directory-page-2.png)
- [Mobile dark Activity Logs](browser/screenshots/activity-390-dark.png)
- [Loading and transport recovery evidence](browser/screenshots/platform-activity-transport-failure.png)
