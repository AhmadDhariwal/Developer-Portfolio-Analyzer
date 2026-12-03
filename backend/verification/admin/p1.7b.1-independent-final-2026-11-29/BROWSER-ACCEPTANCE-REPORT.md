# Super Admin browser acceptance

Installed Google Chrome used the Angular production output and a real Express API on a fresh disposable MongoDB replica set. API payloads came from Express. The dashboard loading probe delayed a real request. The recovery probe interrupted the browser transport and then reloaded to recover. All accounts and settings credentials used in browser actions were fixture data.

The supported journey exercised sign-in, Dashboard, Organizations, organization search and empty results, persistence of suspension and reactivation, refresh, Admin accounts, Recruiters, successful team assignment and removal, Settings save, logout, and unauthenticated and Organization Admin redirects. The desktop and mobile runs covered light and dark colors. The mobile Settings tab rail is horizontally scrollable inside its card, and the last tab was scrolled into view and selected.

## Confirmed journey blockers

- Organizations has no clickable organization detail entry point. The platform router has no detail or full organization CRUD route beyond the supported state operations.
- The platform navigation has no Activity Logs item. Direct navigation to `/app/settings/activity-logs` as an active Super Admin redirects to `/super-admin/dashboard`.
- The actual `/api/audit-logs?page=1&limit=20` endpoint returned 200 with a platform session and 401 without authentication. The separate legacy Activity Logs filter requests at `limit=200` returned 400 for all four directory APIs. Equivalent requests at `limit=100` returned 200.

Chrome screenshots, route checks and layout measurements are linked in the final run evidence. Test helper exit status describes execution, while individual check status determines acceptance.

## Final run

Chrome recorded 11 passing checks, three failed checks, 20 screenshots and zero browser runtime errors or unexpected HTTP failures. Both the mobile Settings tabs and the mobile Organizations action were scrolled into view inside their own containers. Page-level horizontal overflow was absent across the checked sections. A browser reload recovered from the deliberate dashboard transport interruption.

- [Machine-readable browser checks](browser-acceptance/browser-evidence.json)
- [Desktop dashboard](browser-acceptance/screenshots/dashboard-desktop-light.png)
- [Mobile organization actions](browser-acceptance/screenshots/organizations-actions-mobile-light.png)
- [Mobile dark Settings](browser-acceptance/screenshots/settings-mobile-dark.png)
- [Activity Logs redirect](browser-acceptance/screenshots/activity-logs-route-result.png)
