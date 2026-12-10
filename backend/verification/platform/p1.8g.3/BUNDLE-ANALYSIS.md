# DPA P1.8G.3 — Production Bundle Analysis

**Build Command:** `npx ng build --configuration production --stats-json`  
**Budget Policy (`frontend/angular.json`):** Unchanged (`4.00 MB` error / `2.00 MB` warning initial budget; component style budgets unchanged).  
**Budget Warnings:** `0` (`overBudgetStylesheets: []`).

## Baseline vs. Candidate Comparison

| Metric | Baseline (`f388b0aa`) | P1.8G.2 | P1.8G.3 Final | Delta vs. Baseline |
|---|---:|---:|---:|---:|
| Initial Raw Bytes | `4,193,342 B` (`4.19 MB`) | `467,212 B` | **`467,212 B`** (`0.47 MB`) | `-3,726,130 B` (`-88.86%`) |
| Initial Gzip Bytes | `865,010 B` | `135,199 B` | **`135,187 B`** | `-729,823 B` (`-84.37%`) |
| Initial Asset Count | `7` | `13` | **`13`** | `+6` split chunks |
| Lazy Asset Count | `4` | — | **`141`** | `+137` lazy chunks |
| Lazy Total Raw / Gzip | `2,168,326 / 402,523 B` | — | `5,807,184 / 1,239,470 B` | On-demand code splitting preserved |
| Stylesheet Budget Warnings | `3` CLI warnings (`2` over-budget assets) | `0` | **`0`** | `100%` resolved |

## Initial Chunk Inventory (Exact Sum = `467,212 B` Raw / `135,187 B` Gzip)

1. `chunk-P5ACDXU7.js` (`modulepreload` runtime/framework chunk): `240,587 B` raw / `78,807 B` gzip
2. `chunk-D3GZOC6E.js`: `97,432 B` raw / `27,423 B` gzip
3. `styles-B4WAFHNB.css`: `68,482 B` raw / `9,897 B` gzip
4. `main-N46MEEDM.js`: `14,528 B` raw / `4,366 B` gzip
5. `chunk-VLXPDSN6.js`: `11,695 B` raw / `3,429 B` gzip
6. `chunk-SIYH47WU.js`: `9,591 B` raw / `2,929 B` gzip
7. `chunk-2SNG3OPU.js`: `7,984 B` raw / `2,167 B` gzip
8. `chunk-WDXRZX5Z.js`: `5,427 B` raw / `1,851 B` gzip
9. `chunk-3N36DQVP.js`: `5,191 B` raw / `1,685 B` gzip
10. `chunk-F53AW3XA.js`: `4,482 B` raw / `1,666 B` gzip
11. `chunk-5P3OC6MW.js`: `1,346 B` raw / `576 B` gzip
12. `chunk-4GJFS2GO.js`: `255 B` raw / `207 B` gzip
13. `chunk-M76ETIZI.js`: `212 B` raw / `184 B` gzip

**Verification:** `240,587 + 226,625 = 467,212 B` raw; `78,807 + 56,380 = 135,187 B` gzip. `WorkspaceRoutePreloaderService` was placed cleanly in a shared lazy chunk across the four lazy role dashboards, contributing `0 B` to the initial bundle.
