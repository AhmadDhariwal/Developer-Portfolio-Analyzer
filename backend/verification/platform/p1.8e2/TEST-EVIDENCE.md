# P1.8E2 test evidence

## Affected backend suites

- **33 passed** across invitation delivery, platform analytics/capacity/health, notification retention, integration sync, and Weekly Reports scheduler. The E1 fixture exercised atomic intent, in-flight resend ownership, exhaustion, quarantine, invalidation and legacy SMTP through controlled stubs.
- **39 passed** across course worker fencing, News configuration, Jobs hardening, and interview hardening. The course suite used disposable MongoDB and covered a competing claim, a fenced expired owner and recovery after a lost owner.
- **2 passed** in the baseline worker runtime suite. A disposable MongoDB and WSL Redis fixture exercised 11 scheduler assignments, ownership under contention, cron-slot recovery, API-only and combined startup, the Weekly Reports compatibility entry, stale reporting, replacement recovery, retry exhaustion, graceful drain and Redis restart.
- **3 passed** in the separate final fresh fixture with the default 45-second worker lease. It repeated the runtime checks, observed degraded health after the injected interview failure, verified a later successful cycle, and passed the built Chrome check. The interrupted invitation reached quarantine with one provider handoff. The disposable MongoDB fixture stopped and removed 458 fixture files.

## System Health frontend

- **5 passed** in `platform-analytics-health.spec.ts`, including worker status, heartbeat, last success and due-age rendering.
- TypeScript no-emit and Angular production build passed. Angular reported three existing budget warnings for the initial bundle, Jobs stylesheet and Public Portfolio stylesheet.
- The built System Health route passed in headless Chrome against the authenticated live API and remote worker. The harness used a single loopback origin and checked the rendered table's DOM text, including the Last Success column.

## Reproduction

Run from the repository root. The runtime integration test starts fixture-owned MongoDB and Redis and launches API and worker child processes using a provider-stub preload. On Windows, the fixture expects the installed MongoDB 8.2 binary and Redis in WSL. It uses an IPC signal bridge for graceful shutdown on Windows.

```powershell
node --test backend/src/tests/core/workerRuntime.integration.test.js
$env:DPA_E2_FRESH = '1'
$env:DPA_E2_BROWSER_BUILD = (Resolve-Path 'frontend/dist/frontend').Path
$env:DPA_BROWSER_EXECUTABLE = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node --test backend/src/tests/core/workerRuntime.integration.test.js
```

The frontend checks used `npm test -- --watch=false --include '**/platform-analytics-health.spec.ts'` and `npm run build` from `frontend`, and `node frontend/node_modules/typescript/bin/tsc --noEmit -p frontend/tsconfig.app.json` from the repository root.

Prettier write and check passed for the current changes. Frontend Prettier check passed for the existing G08 frontend changes. Node syntax passed for all 17 G08 backend JavaScript files and fixtures. Both Git whitespace checks passed.
