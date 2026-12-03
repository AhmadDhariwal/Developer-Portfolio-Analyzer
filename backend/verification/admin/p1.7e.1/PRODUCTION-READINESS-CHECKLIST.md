# DPA P1.7E.1 — Super Admin Production Readiness & Release Checklist

Local disposable verification confirms functional, security, audit, and UI correctness of the Super Admin module under `P1.7`. The items below are **mandatory staging/production operational prerequisites** prior to any release deployment:

1. **MongoDB Replica Set & Transaction Support (`L3`):**
   - Provision a transaction-capable MongoDB replica set (`readConcern: snapshot`, `writeConcern: majority`). Standalone MongoDB instances cannot execute `P1.7B.2` multi-document account/membership/audit transactions.
2. **Database Indexes & Governance Initialization:**
   - Ensure all schema indexes—especially `AuditLog`'s platform/tenant query indexes and `Membership` / `SupportTicket` indexes—are built cleanly via startup/provisioning scripts ([provisionStorageCollections.js](file:///d:/Developer-Portfolio-Analyzer/backend/src/scripts/provisionStorageCollections.js)) before serving production traffic.
3. **Managed Redis (`REDIS_URL`) & Multi-Instance Settings Cache:**
   - Configure TLS/authenticated `REDIS_URL` and validate cross-instance settings invalidation, cache freshness, and `/api/super-admin/health` dependency reporting (`healthy` vs simulated disconnect recovery).
4. **Secrets, Encryption & Credential Rotation:**
   - Provide high-entropy production values for `JWT_SECRET` and `SETTINGS_ENCRYPTION_KEY`; verify masked/redacted storage via Settings (`Integration` keys never returned plaintext or logged in `AuditLog`).
5. **External Services & Background Workers:**
   - Configure and smoke-test live SMTP/SendGrid delivery (`Email Retry Queue Worker`), Backblaze B2 object storage (`Object Storage`), third-party APIs (`GitHub`, `News`, `Jobs`), AI providers (`Gemini`, `OpenAI`, `Groq`, `Anthropic`, `xAI`), and all scheduled workers so `/super-admin/health` reports live `Verified`/`Healthy` state cleanly.
6. **External Organization Admin Database Parity (`p1.7b-final-closure-2026-11-29`):**
   - Before releasing combined Admin + Super Admin tenant analytics against legacy data, run DBA snapshot/read-only parity checks (`DPA_AIANALYZER_READONLY_URI` or clean `mongodump`) across historical tenant organizations.
7. **Git Hygiene, Final Full CI & Build Budgets:**
   - Review/commit intentional staged/unstaged frontend files on `fix/superadmin`, run the full backend + frontend CI suites on the integrated commit, verify reverse-proxy CSP/HTTPS headers, and track pre-existing Angular bundle size budgets (`initial` `4.19 MB`, `jobs.component.scss`, `public-portfolio.component.scss`).
