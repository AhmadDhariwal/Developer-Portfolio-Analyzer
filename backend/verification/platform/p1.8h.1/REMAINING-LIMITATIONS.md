# Remaining limitations and owners

- Deployment owner: provide the redacted deployed role, revision, task selection, provider model and accounting configuration for each server/worker and external schedule.
- Operations and SRE: identify retained recovery logging, approve retentions and replay ownership, provide worker-only metric collection, and record a controlled Alertmanager receiver acknowledgment.
- Finance: approve exact returned-model rates and billable dimensions, the normalization for each actual vendor export, and one matching real billing period with sign-off.
- Application and Operations owners: qualify the intended production role assignment using safe fixtures and confirm recovery/backlog behavior under expected process load. MongoDB and unit tests here use disposable synthetic data.
- A process that loses all observable dispatch evidence cannot reconstruct the attempt. Invoices can bound a discrepancy without attributing a lost attempt.
- P1.8I, F2 and production rollout remain separate decisions.
