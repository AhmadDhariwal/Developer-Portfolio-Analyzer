# DPA P1.7B.3 + P1.7C — Remaining Limitations & Deferred Scope

## 1. Intentional Roadmap & Prompt Scope Deferrals

1. **Platform Analytics Reconciliation & Dedicated System Health Console (`P1.7D`):**
   - Per `backend/verification/admin/p1.7a/SUPER-ADMIN-ARCHITECTURE.md` and `IMPLEMENTATION-ROADMAP.md` (slices `5–6`), reconciling cross-endpoint analytics window definitions and adding a dedicated `/super-admin/health` dependency-observability screen belong to `P1.7D`. Per task instructions, `P1.7D` was not started and existing analytics architecture was not redesigned.

2. **Organization Ownership Transfer & Direct Authority Grant Provisioning UI:**
   - Per `IMPLEMENTATION-ROADMAP.md` (slice `3`) and task boundaries, ownership-breaking account mutations remain blocked with actionable `409` conflict responses (`P1.7B.2B`/`P1.7B.2C`), while dedicated platform UI workflows for ownership transfer and direct organization membership grant provisioning remain deferred until their domain contracts are separately approved.

3. **Commercial Billing, Subscriptions & Entitlements (`P3`):**
   - Per `SUPER-ADMIN-ARCHITECTURE.md` and `PRODUCT-GAPS-AND-IMPROVEMENT-REGISTER.md` (item `9`), operational counts and organization capacity limits are surfaced from governance/platform sources, while commercial plans, invoicing, and payment integrations remain deferred to `P3`.

4. **Legacy Route Compatibility Preservation (`/app/settings/*` & `/app/super-admin*`):**
   - Canonical Super Admin workflows operate inside `/super-admin/*` (`SaShellComponent`), `/app/super-admin` and `/app/super-admin/dashboard` redirect to `/super-admin/dashboard`, and `/app/settings/activity-logs` redirects to `/super-admin/activity-logs`. Legacy `/app/settings`, `/app/settings/ai-versions` (caller-owned analysis snapshots), and `/app/settings/user-management` routes remain preserved in `app.routes.ts` for backward compatibility as specified in `SUPER-ADMIN-ARCHITECTURE.md`.

## 2. Pre-Existing Repository Baseline Warnings (Out of Scope)

- **Angular Production Bundle Budget Warnings (`GAP-09`):**
  - `npm run build` succeeds with exit code `0`, emitting the three pre-existing non-Super-Admin warnings already tracked in `PRODUCT-GAPS-AND-IMPROVEMENT-REGISTER.md` (`GAP-09`): initial bundle size (`4.19 MB` vs `4.00 MB` warning threshold / `5.00 MB` error cap), `frontend/src/app/features/developer/pages/jobs/jobs.component.scss` (`54.40 kB` vs `48.00 kB` warning), and `frontend/src/app/features/public/pages/public-portfolio/public-portfolio.component.scss` (`49.97 kB` vs `48.00 kB` warning). No Super Admin stylesheet or lazy chunk (`super-admin-module`: `342.37 kB` raw / `39.96 kB` transfer) triggers any budget warning.
