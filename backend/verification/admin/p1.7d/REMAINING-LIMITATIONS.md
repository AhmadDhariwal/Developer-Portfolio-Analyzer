# DPA P1.7D — Remaining Known Limitations

1. **In-process Prometheus HTTP Metrics (`metricsService.js`):**
   - `GET /api/super-admin/analytics` (`summary.systemHealth`) and `GET /api/super-admin/health` (`api.metrics`) read the in-process Prometheus registry (`dpa_http_requests_total`, `dpa_http_errors_total`, `dpa_http_request_duration_ms`).
   - In multi-instance deployments or right after process restart / isolated router mounts where `metricsMiddleware` has not yet observed requests, `sampleStatus` accurately reports `'no_samples'` (`avgResponseTimeMs: null`, `p95ResponseTimeMs: null`, `errorRatePct: null`). Aggregating metrics across multiple Node workers requires an external Prometheus scrape target.

2. **Passive Health Semantics for Unprobed External Integrations (`GET /api/super-admin/health`):**
   - External integrations (GitHub API, News API, Job sources, Backblaze B2, SMTP/SendGrid, and configured AI providers without prior runtime traffic) intentionally report `'unverified'` rather than performing outbound network calls on passive Super Admin page loads or synthesizing `'healthy'` from credential presence.
   - AI providers transition to `'healthy'` (with `lastVerifiedAt`) or `'degraded'` once actual runtime requests succeed or fail in `aiProviderManager`.

3. **Worker & Scheduler Status Scope (`GET /api/super-admin/health`):**
   - Worker/scheduler checks reflect timers and cron tasks started in the current API Node process (`backend/index.js`). In `--api-only` mode or separated worker processes, timers in the API process accurately report `'unavailable'` (`Stopped or not started in this process`) or `'unconfigured'` rather than claiming healthy execution elsewhere.

4. **Billing / Quotas Scope:**
   - Operational capacity (`GET /api/super-admin/capacity`) reports existing persisted `PlatformSettings` limits (`maxTeamsPerOrganization`, `recruiterLimitPerOrg`, `ai.usageLimitPerDay`) vs real MongoDB consumption only; no billing, invoices, pricing plans, or new quota enforcement mechanisms were introduced.
