# Telemetry contract

## HTTP labels and measurement

The established Prometheus families and labels are unchanged: `dpa_http_requests_total`, `dpa_http_errors_total` and the millisecond `dpa_http_request_duration_ms` histogram all retain `method`, `route` and `status_code`. The error counter measures HTTP 5xx responses. Histogram buckets remain in milliseconds.

- A route label is assembled from explicitly registered literal Express mounts and the matched route declaration. For example, `/api/admin/overview` and `/api/admin-console/overview` are distinct. A nested example is `/api/recruiter-hub/jobs/:id/applications/:applicationId`.
- A pre-routing rejection, registration mismatch, unsupported declaration (for example, regex, array, or wildcard route), static upload, or unmatched URL produces `unmatched`. A business 404 from a matched declared route keeps its route template. New nested routers should register literal instrumentation mounts. User pathname, params, headers, request bodies and query strings are never used as labels. Method values are a fixed allowlist plus `OTHER`, and status values are 100–599 plus `other`.
- Monitoring starts earlier so it includes CORS, rate-limit, body-parser and maintenance responses that complete before route dispatch. Authorized and denied scrape traffic is outside the application counters. Aborted connections that never reach response finish do not enter these series. Compare pre/post deployment totals with this boundary change in mind.
- The existing fleet alert rules aggregate over route labels and continue to apply. Queries that match the old relative values should migrate to the new templates and treat `unmatched` as a separate bucket. The application logger's local alert state uses a fixed 60-second ring of second buckets and emits at most one warning of each kind per minute per process. The fleet rules remain the authoritative alerts.

## Scrape boundary and rollout

`GET /metrics` requires the dedicated `METRICS_SCRAPE_TOKEN` on production processes. Unconfigured production, wrong authorization, malformed configuration and query-only credentials return 404. With a token configured, even direct loopback scrapes authenticate. An unconfigured non-production process accepts direct loopback scrapes without forwarding headers for fixture compatibility. If a development listener is reachable through a local proxy, configure a token on that process as well. The handler ignores forwarded IP values when making access decisions. Scrapes are marked no-store and can run when platform settings are unavailable.

Provision one generated secret via the environment and the scraper secret mount before rolling out the change. The token accepts 32–256 bearer characters with optional padding. A scrape job can use the following shape with the filesystem path and target set by the deployment owner. Use TLS or an approved private connection and restrict network access to the scraper. [Prometheus HTTP configuration](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#http_config).

```yaml
scrape_configs:
  - job_name: dpa-api
    scheme: https
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /run/secrets/dpa-metrics-token
    static_configs:
      - targets: ["dpa-api.internal:443"]
```

Verify an authorized target scrape, an unauthorized ingress request, loaded rules and collector health before rollout. Remove the legacy scrape header only after all targets use the new configuration. The separate authenticated `/api/super-admin/metrics` consumer does not use this token. Repository rules and local HTTP behavior were verified. No deployed ingress, target, TLS, or Prometheus collector was inspected or changed.

## Other sources

The baseline reuses the Prometheus registry, existing settings/worker status functions, Redis cache and server counters, provider health, and MongoDB command events on the fixture. No new always-on MongoDB, Redis, worker or provider labels were added. Existing OpenTelemetry hooks and request-path log redaction remain in place. They are separate channels from HTTP metric labels, and production trace export and log retention require their own environment validation.
