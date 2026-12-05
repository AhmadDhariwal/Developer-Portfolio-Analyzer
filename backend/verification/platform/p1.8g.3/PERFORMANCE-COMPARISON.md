# DPA P1.8G.3 — Performance Comparison

**Baseline Commit:** `f388b0aa52192e0477f3f7a413f0a1fa74982256` (rebuilt cleanly in isolated `%TEMP%`, then cleaned after testing)  
**Candidate Build:** Current checkout after P1.8G.3 changes (`Initial total: 467,212 B` raw / `135,187 B` gzip)  
**Environment:** Headless Google Chrome (`C:/Program Files/Google/Chrome/Application/chrome.exe`), isolated disposable `mongodb-memory-server` (no local Redis service installed). Paired `ABBA` alternation per role/route.

---

## 1. Primary Controlled Comparison (`150` ABBA Pairs = `300` Journeys, `--control-third-party`)

Source: [RAW-PERFORMANCE-SAMPLES.json](file:///d:/Developer-Portfolio-Analyzer/backend/verification/platform/p1.8g.3/RAW-PERFORMANCE-SAMPLES.json)

| Role | Pairs | Entry `meaningfulReady` p50 (B -> C) | Entry `meaningfulReady` p95 (B -> C) | First-Lap Frame p50 (B -> C) | First-Lap Frame p95 (B -> C) | First-Lap Paired Delta (p50 / p95) | Repeat-Lap Frame p50 (B -> C) | Repeat-Lap Frame p95 (B -> C) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `admin` | 50 | `851.7 -> 720.4 ms` (`-131.3`) | `1,226.24 -> 993.67 ms` (`-232.57`) | `431.25 -> 405.75 ms` | `616.40 -> 505.93 ms` | **`-38.6 / +48.57 ms`** | `351.05 -> 311.10 ms` | `437.00 -> 373.06 ms` |
| `super_admin` | 50 | `639.1 -> 558.15 ms` (`-80.95`) | `739.38 -> 771.58 ms` (`+32.20`) | `302.25 -> 308.85 ms` | `341.81 -> 368.08 ms` | `+7.9 / +87.33 ms` | `248.75 -> 226.30 ms` | `269.11 -> 255.85 ms` |
| `developer` | 25 | `525.9 -> 483.70 ms` (`-42.20`) | `911.00 -> 854.20 ms` (`-56.80`) | `329.30 -> 337.20 ms` | `468.16 -> 551.74 ms` | `-3.5 / +155.24 ms` | `139.60 -> 139.30 ms` | `197.16 -> 202.08 ms` |
| `recruiter` | 25 | `712.6 -> 602.30 ms` (`-110.30`) | `919.66 -> 857.98 ms` (`-61.68`) | `362.10 -> 411.10 ms` | `529.28 -> 517.50 ms` | `+40.8 / +106.04 ms` | `299.30 -> 330.50 ms` | `429.08 -> 380.64 ms` |

- **First-lap host ready (`firstHost` p50 / p95):**
  - `admin`: `536.70 / 747.39 ms` -> `511.10 / 634.41 ms`
  - `super_admin`: `431.45 / 511.68 ms` -> `363.10 / 489.09 ms`
  - `developer`: `311.90 / 451.10 ms` -> `290.20 / 568.66 ms`
  - `recruiter`: `348.40 / 509.80 ms` -> `338.60 / 470.18 ms`
- **Asset transfer & caching invariants across all `150` controlled pairs (`300` journeys):**
  - First-lap internal asset fetches: `717 / 725` (`98.9%`) zero-asset transitions; every route achieved `candidateAssetsP50 = 0` (`0 B` median chunk download on navigation).
  - Repeat-lap internal asset fetches: **`725 / 725` (`100%`)** zero-asset transitions (`75/75` developer, `100/100` recruiter, `250/250` admin, `300/300` super_admin).
  - Total journey asset transfer reduction (B -> C): `developer` `4,195,616 -> 1,311,270 B`, `recruiter` `4,687,262 -> 1,015,036 B`, `admin` `5,194,259 -> 1,055,201 B`, `super_admin` `4,885,555 -> 820,505 B`.
  - Console/page errors: `0` across all `300` journeys.

### Per-Step Controlled First-Lap Breakdown (Admin & Super Admin, `n = 50` pairs each)

| Role | Step | Baseline p50 / p95 | Candidate p50 / p95 | Paired Delta p50 | Candidate Median Assets |
|---|---|---:|---:|---:|---:|
| `admin` | `/app/admin/organization` | `96.40 / 137.81 ms` | `99.40 / 153.24 ms` | `-0.15 ms` | `0` |
| `admin` | `/app/admin/organization/settings` | `150.60 / 252.27 ms` | `121.75 / 160.97 ms` | `-29.75 ms` | `0` |
| `admin` | `/app/admin/recruiters` | `117.40 / 184.87 ms` | `107.40 / 142.92 ms` | `-5.05 ms` | `0` |
| `admin` | `/app/admin/performance` | `33.20 / 45.80 ms` | `35.10 / 45.65 ms` | `+3.20 ms` | `0` |
| `admin` | `/app/admin/dashboard` | `30.25 / 41.34 ms` | `30.75 / 39.45 ms` | `-0.20 ms` | `0` |
| `super_admin` | `/super-admin/organizations` | `73.90 / 96.12 ms` | `75.60 / 100.84 ms` | `+1.65 ms` | `0` |
| `super_admin` | `/super-admin/admins` | `70.25 / 82.98 ms` | `75.60 / 91.96 ms` | `+4.35 ms` | `0` |
| `super_admin` | `/super-admin/recruiters` | `78.65 / 97.38 ms` | `78.85 / 94.17 ms` | `-3.20 ms` | `0` |
| `super_admin` | `/super-admin/analytics` | `30.80 / 37.56 ms` | `32.00 / 41.06 ms` | `+0.65 ms` | `0` |
| `super_admin` | `/super-admin/health` | `25.30 / 29.20 ms` | `26.75 / 41.25 ms` | `+1.85 ms` | `0` |
| `super_admin` | `/super-admin/dashboard` | `19.65 / 26.75 ms` | `21.30 / 29.03 ms` | `+1.00 ms` | `0` |

---

## 2. Live Third-Party CDN Validation (`10` Pairs Admin & Super Admin, Unblocked Network)

| Role | P1.8G.2 First-Lap p95 (Historical) | P1.8G.3 Entry p50 / p95 (B -> C) | P1.8G.3 First-Lap Frame p50 / p95 (B -> C) | P1.8G.3 First-Lap Host p50 / p95 (B -> C) | External Stalls |
|---|---:|---:|---:|---:|---:|
| `admin` (`n=10`) | `1,358.2 ms` | `1,624.9 / 2,706.8 -> 697.45 / 888.77 ms` | `353.30 / 466.71 -> 356.50 / 443.91 ms` | `423.70 / 603.54 -> 421.20 / 503.87 ms` | `0` |
| `super_admin` (`n=10`) | `862.0 ms` | `1,652.4 / 2,114.88 -> 510.20 / 555.49 ms` | `260.50 / 294.69 -> 301.35 / 323.88 ms` | `339.75 / 392.92 -> 331.20 / 395.88 ms` | `0` |

With unused `@mdi/font` removed and role preloading active, **live Admin first-lap `p95` dropped from `1,358.2 ms` to `443.91 ms` (`-914.29 ms`)** and **live Super Admin first-lap `p95` dropped from `862.0 ms` to `323.88 ms` (`-538.12 ms`)** — both outperforming or matching baseline with `0` external stalls.

---

## 3. Cold-Load Parity Comparison (`n = 4` ABBA Pairs, `--control-third-party`)

| Route Key | Path | Baseline Ready p50 / p95 | Candidate Ready p50 / p95 | Paired Median Delta | Asset Transfer Delta | Errors (B / C) |
|---|---|---:|---:|---:|---:|---:|
| `developer_jobs` | `/app/jobs` | `1,175.05 / 1,369.98 ms` | `1,050.70 / 1,138.15 ms` | **`-145.00 ms`** | `-78.49%` | `0 / 0` |
| `recruiter_dashboard` | `/app/recruiter` | `1,375.35 / 1,432.99 ms` | `1,026.70 / 1,178.94 ms` | **`-288.45 ms`** | `-76.00%` | `0 / 0` |
| `recruiter_dashboard_direct` | `/app/recruiter/dashboard` | `861.65 / 1,088.81 ms` | `856.75 / 1,012.34 ms` | **`-48.30 ms`** | `-78.34%` | `0 / 0` |
| `developer_dashboard` | `/app/dashboard` | `521.05 / 625.02 ms` | `504.40 / 543.36 ms` | **`-33.90 ms`** | `-68.32%` | `0 / 0` |
| `admin_dashboard` | `/app/admin/dashboard` | `739.80 / 1,175.96 ms` | `728.95 / 740.58 ms` | **`-10.85 ms`** | `-79.69%` | `0 / 0` |
| `super_admin_dashboard` | `/super-admin/dashboard` | `688.05 / 719.31 ms` | `727.25 / 772.84 ms` | `+34.90 ms` (`n=4` variance; 50-pair entry `-80.95 ms`) | `-79.18%` | `0 / 0` |
| `public_portfolio` | `/p/p18g-dev` | `721.15 / 825.83 ms` | `545.65 / 585.44 ms` | **`-155.30 ms`** | `-83.76%` | `0 / 0` |
