# Recovery alerts and retention

The accounting ledger attempts a bounded majority write before dispatch. Exhausted intent, terminal and trusted replay writes emit a sanitized event and increment the bounded phase counter. All phases now start at zero so a scraper with a pre-failure sample can observe the first increment. The replay helper preserves prior scope internally and excludes it from errors. It has no production scheduler or retained-stream consumer in the repository.

Promtool 3.5.0 checked all four rules and ran the retained synthetic series in backend/observability/prometheus-alerts.test.yml. With two workers incrementing recovery, the expression produced one alert for the deployment, environment and phase. A zero-count environment produced no alert. Two intent failures produced one warning while a single outcome failure did not in the fixture. The rules use per-series increase before aggregation, so independent process resets are evaluated before combining counts. The time-window increase is extrapolated and is not an exact invoice or incident count. A Node test also showed three failed replay writes produced one emitted recovery event and one counter increase without the synthetic tenant or provider error.

The app emits recovery evidence to stderr. No retained collector, log retention, deployed Prometheus targets, Alertmanager receiver, paging destination or receipt was identified in the repository or provided for inspection. The Mongo accounting TTL is 30 days and does not configure log retention. Dedicated worker mode and the compatibility Weekly Reports process do not bind the app metrics endpoint.

## Operations handoff

1. Identify the existing log collector and route the sanitized event stream from all roles. Approve a retention duration and demonstrate query and replay access; retention and replay windows must align with the 30-day ledger horizon. Keep attempt IDs out of metric labels.
2. Supply an authenticated internal scrape or approved equivalent export for every AI-capable process. Configure a unique instance target per process, stable environment and deployment labels, and scrape before controlled fault injection. Avoid duplicate scraping through multiple paths.
3. Load the repository rules into the approved Prometheus ruleset. Configure alert routing, group by alertname, environment, deployment and phase, and document the on-call receiver. Where Prometheus replicas evaluate the same rules, normalize replica labels before routing to the same Alertmanager group.
4. Trigger a synthetic repeat write failure in the approved environment, record log timestamps, firing/resolved alerts and receiver acknowledgment, and check there is one incident notification for the two-worker case. The local run did not perform this delivery test.

Do not infer dispatch from a pending intent alone. Work whose intent and terminal evidence were both lost cannot be recovered from application logs.
