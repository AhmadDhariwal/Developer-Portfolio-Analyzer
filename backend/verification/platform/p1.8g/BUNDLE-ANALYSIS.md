# P1.8G Bundle & Budget Analysis

## Final reviewed build

Clean production builds used `f388b0aa52192e0477f3f7a413f0a1fa74982256` as the baseline and the working-tree sources in `FILE-INVENTORY.json` as the candidate. The initial totals were independently recomputed by following emitted static imports from `index.html` and summing the compiled files. Gzip is the sum of individually compressed files.

| Asset group | Baseline | Final candidate |
| --- | ---: | ---: |
| Initial JS/CSS files | 7 | 13 |
| Initial bytes | 4,193,342 | 459,868 |
| Initial gzip bytes | 865,007 | 132,903 |
| Lazy JS/CSS files | 4 | 140 |
| Lazy bytes | 2,168,326 | 5,802,759 |
| Lazy gzip bytes | 402,526 | 1,237,627 |
| Build budget warnings | 3 | 0 |

The initial bundle is 89.03% smaller raw and 84.64% smaller gzip. Across all chunks, raw JS/CSS fell by 99,041 bytes and the sum of gzip sizes grew by 102,997 bytes. Moving Super Admin route metadata into the initial bundle added 1,416 raw bytes to the first review candidate and removed a sequential route-config request on Super Admin entry. Each route downloads its own subset of the lazy files. Browser journey transfer is reported separately in `PERFORMANCE-EVIDENCE.md`.

## Original build analysis

- **Build command:** `ng build --configuration production --stats-json` (no budget threshold edits in `frontend/angular.json`).
- **Configured Budgets:**
  - `initial`: warning `4.00 MB` (`4,000,000` B), error `5.00 MB`
  - `anyComponentStyle`: warning `48.00 kB` (`48,000` B), error `64.00 kB`

---

## 1. Before vs. After Production Bundle Summary

| Metric | Baseline | Candidate (P1.8G) | Delta | % Change |
| --- | ---: | ---: | ---: | ---: |
| Initial Chunks (Raw Bytes) | `4,193,342` B (`4.19 MB`) | `458,452` B (`458.45 kB`) | `-3,734,890` B | **-89.07%** |
| Initial Chunks (Gzip Bytes) | `865,006` B (`865.01 kB`) | `132,632` B (`132.63 kB`) | `-732,374` B | **-84.67%** |
| Initial Asset Count | `7` | `13` | `+6` | — |
| Lazy Chunks (Raw Bytes) | `2,168,326` B (`2.17 MB`) | `5,803,115` B (`5.80 MB`) | `+3,634,789` B | Split from eager |
| Lazy Chunks (Gzip Bytes) | `402,528` B (`402.53 kB`) | `1,237,721` B (`1.24 MB`) | `+835,193` B | Split from eager |
| Lazy Asset Count | `4` | `140` | `+136` | Granular per route |
| Total Build Warnings | **3** (`initial`, 2x CSS) | **0** | **-3** | **100% resolved** |

> [!NOTE]
> Sum of raw bundle JS+CSS decreased from `6,361,668` B (`4,193,342 + 2,168,326`) to `6,261,567` B (`458,452 + 5,803,115`, net **`-100,101` B** total code/CSS despite adding route wrappers & caches), proving no code bloat and demonstrating both aggressive initial route splitting and Chart.js / SCSS reduction.

---

## 2. Initial Chunk Breakdown

### Baseline Initial Chunks (`7` files, `4,193,342` B raw / `865,006` B gzip)

| File | Raw Bytes | Gzip Bytes |
| --- | ---: | ---: |
| `main-PUL7ZK7D.js` | `3,301,887` | `622,306` |
| `chunk-M5JW4VCF.js` | `616,611` | `191,061` |
| `chunk-Y3JHKQWT.js` | `155,842` | `29,826` |
| `styles-B4WAFHNB.css` | `68,482` | `9,897` |
| `chunk-IP33JMKH.js` | `40,957` | `8,676` |
| `chunk-FWVEA4GB.js` | `7,590` | `2,425` |
| `chunk-UFE2PCW6.js` | `1,973` | `815` |

### Candidate Initial Chunks (`13` files, `458,452` B raw / `132,632` B gzip)

| File | Raw Bytes | Gzip Bytes |
| --- | ---: | ---: |
| `chunk-TLXHGHZ3.js` | `234,454` | `76,703` |
| `chunk-VMNCCTAZ.js` | `97,432` | `27,422` |
| `styles-B4WAFHNB.css` | `68,482` | `9,897` |
| `main-SLPTTAQN.js` | `11,901` | `3,917` |
| `chunk-3SMTTH2D.js` | `11,695` | `3,429` |
| `chunk-FPPFZCZO.js` | `9,591` | `2,930` |
| `chunk-XEIUA7CL.js` | `7,984` | `2,167` |
| `chunk-K7E2WB4Y.js` | `5,427` | `1,849` |
| `chunk-I7KRSI2N.js` | `5,191` | `1,687` |
| `chunk-4PUURMAQ.js` | `4,482` | `1,664` |
| `chunk-3UKB4E7D.js` | `1,346` | `576` |
| `chunk-4GJFS2GO.js` | `255` | `207` |
| `chunk-CDTGVJ6X.js` | `212` | `184` |

---

## 3. Lazy Chunk Split Confirmation (Route-Level Leaves + Chart.js Shared Lazy Chunk)

Baseline had only `4` lazy chunks (`chunk-QRTC7W5L.js` `987,720` B, `chunk-HWCCZ4UZ.js` `689,612` B, `chunk-4OGCCJ2C.js` `480,723` B, `chunk-46SLRMIU.js` `10,271` B) because `MainLayoutComponent` and almost all feature pages were eagerly imported into `main`.

Candidate produced **`140` lazy assets**, keeping initial boot lightweight (`458.45 kB`) while scoping heavy feature UIs and Chart.js (`chunk-L4KVMEVV.js`, `193,028` B raw / `67,365` B gzip — down from registering all `registerables` in the eager bundle):
- `scenario-simulator-component` (`259,634` B raw / `48,886` B gzip)
- `profile-component` (`239,621` B raw / `35,279` B gzip)
- `jobs-component` (`210,172` B raw / `33,221` B gzip)
- Shared lazy Chart.js bundle (`chunk-L4KVMEVV.js`, `193,028` B raw / `67,365` B gzip — loaded only on analytics/chart routes, NOT on `/app/jobs`, `/app/notifications`, `/p/:slug`, `/auth/login`, or `/` landing)
- `career-sprint-component` (`188,549` B raw), `interview-prep-component` (`181,563` B raw), `github-analyzer-component` (`167,179` B raw), `courses-component` (`163,965` B raw), `main-layout-component` (`147,129` B raw), `public-portfolio-component` (`129,434` B raw), `dashboard-component` (`130,604` B raw).

---

## 4. Component Stylesheet Budget Resolution

| Stylesheet Source | Baseline Output (Raw B) | Candidate Output (Raw B) | Budget Limit | Status | Delta |
| --- | ---: | ---: | ---: | --- | --- |
| `src/app/features/developer/pages/jobs/jobs.component.scss` | `54,398` (`54.40 kB`) — **OVER +6.40 kB** | `34,036` (`34.04 kB`) | `48,000` B (`48.00 kB`) | **PASS** | **`-20,362` B (-37.43%)** |
| `src/app/features/public/pages/public-portfolio/public-portfolio.component.scss` | `49,968` (`49.97 kB`) — **OVER +1.97 kB** | `47,969` (`47.97 kB`) | `48,000` B (`48.00 kB`) | **PASS** | **`-1,999` B (-4.00%)** |
| Remaining component stylesheets (`skill-gap`, `profile`, `interview-prep`, `admin-console`, `career-sprint`, `admin-teams`) | All `< 46.10 kB` | Unchanged (`<= 46,075` B) | `48,000` B (`48.00 kB`) | **PASS** | — |
