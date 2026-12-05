# DPA P1.8G.3 — Root-Cause Analysis

## Executive Summary

Controlled before-fix forensics on P1.8G.2 (`HEAD 99eb89c65807e9696d7f8f6cf8f4135b65201c7f`) vs. baseline (`f388b0aa52192e0477f3f7a413f0a1fa74982256`) isolated two independent mechanisms behind the remaining first-visit regressions on **Admin** (`949.2 ms -> 1,358.2 ms` p95) and **Super Admin** (`638.3 ms -> 862.0 ms` p95):

1. **External `@mdi/font` and Third-Party Stylesheet Spillover:**
   - The P1.8G.2 production shell completed entry rapidly (`1.07–1.67 s` vs. baseline's blocking `2.8–4.2 s` initial parse/render). Because `<link rel="stylesheet" media="print" onload="this.media = 'all'">` for Google Fonts and `@mdi/font@7.2.96` (`cdn.jsdelivr.net`) remained active in `frontend/src/index.html`, those async stylesheets finished downloading and triggered `this.media = 'all'` style/layout recalculations **during Step 1** (`/super-admin/organizations`, `/app/admin/organization`, `/app/admin/recruiters`) instead of being absorbed inside a slow baseline entry.
   - A full scan of `frontend/src` established that `@mdi/font` CSS has **zero rendered `.mdi` font-icon consumers** (`public-portfolio.component.html` maps icons such as `'mdi-rocket-launch'` to inline SVGs; Material Symbols Outlined serves actual icon fonts).
   - Controlling third-party CDNs via CDP (`--control-third-party` in `verifyFrontendPerformanceP18G1.cjs`) immediately dropped Admin first-lap frame `p95` from `1,358.2 ms` (P1.8G.2 live) to `674.07 ms` (vs. baseline `672.72 ms`) and Super Admin first-lap frame `p95` from `862.0 ms` (P1.8G.2 live) to `469.18 ms` (vs. baseline `488.64 ms`).

2. **On-Demand Lazy Sibling Chunk Fetches (+ Admin Guard Serialization):**
   - Even with third-party requests controlled (`p18g3-before-controlled.json`, `n = 10` pairs per role), candidate first-lap frame medians remained slightly behind baseline (`+28.8 ms` p50 on Admin; `+40.2 ms` p50 on Super Admin) because sibling routes fetched their lazy JS/component chunk graphs on click instead of reusing a warm module cache:
     - `/app/admin/organization`: `+26.1 ms` p50 (`6` assets, `129,947 B`), compounded by `organizationAdminGuard` (`getGovernance()`) serializing guard resolution before child chunk download.
     - `/app/admin/recruiters`: `+7.95 ms` p50 (`4` assets, `91,070 B`).
     - `/app/admin/performance`: `+13.55 ms` p50 (`1` asset, `75,604 B`).
     - `/super-admin/organizations`: `+23.2 ms` p50 (`4` assets, `64,143 B`).
     - `/super-admin/admins`: `+17.35 ms` p50 (`4` assets, `64,715 B`).
     - `/super-admin/analytics`: `+12.4 ms` p50 (`1` asset, `62,450 B`).
     - `/super-admin/health`: `+17.65 ms` p50 (`1` asset, `42,021 B`).

## Resolution Mapping

| Root Cause | Targeted Fix | Measured Outcome |
|---|---|---|
| Dead `@mdi/font@7.2.96` CSS CDN loading and recalculating styles mid-navigation | Removed `cdn.jsdelivr.net/@mdi/font` `<link>` and `<noscript>` block from `frontend/src/index.html` | Eliminated unused external stylesheet fetch (`externalStalls: []`), contributing to `-914.3 ms` live Admin first-lap `p95` (`1,358.2 -> 443.91 ms`) and `-538.1 ms` live Super Admin first-lap `p95` (`862.0 -> 323.88 ms`) |
| Cold sibling chunk graphs fetched on first click after login | Added `WorkspaceRoutePreloaderService` (role-scoped dynamic component chunk preloading after dashboard initial paint/data ready) | Eliminated first-lap asset fetches (`cAssetsP50 = 0` on every first-lap route across all 4 roles; `98.9%` first-lap and `100%` repeat-lap zero-internal-asset rate over `150` controlled pairs) |
| Potential regression on Recruiter `/app/recruiter/profile` (`+32.7 ms` in controlled `n=25`) | Verified `cAssetsP50 = 0` (`0 B` chunk fetch); Recruiter overall `p95` actually improved (`529.28 -> 517.50 ms`), entry improved (`712.6 -> 602.3 ms` p50), and `firstHost` improved (`348.4 -> 338.6 ms` p50) | Confirmed zero chunk-fetch bottleneck on Recruiter |
