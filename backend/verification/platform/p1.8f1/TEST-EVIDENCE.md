# P1.8F1 test evidence

## Baseline

The disposable MongoDB fixture used the existing admissions, the production provider manager and controlled responses in each adapter. It recorded 14 confirmed provider attempts across 12 executions, with six attempts from Alpha and eight from Beta. A cache hit and a deterministic skip each contributed zero dispatches. Seven attempts priced at the fixture rates yielded 2,870,000 USD nanodollars, with 1,100 input and 218 output tokens observed.

The process-termination test left a pre-dispatch intent available after restart and distinct from confirmed dispatch counts. It also verified idempotent writes, successful bounded retry after two write errors, and terminal reconciliation after all retries failed. The sanitized recovery event contained no actor or tenant digest and no provider error text. The existing Super Admin route denied access to anonymous and developer callers and returned correctly filtered organization aggregates to the Super Admin.

With 10 calls per mode, the baseline sample's p50 was 234.68 ms with accounting disabled and 236.03 ms enabled. These timings include the existing admission path and fixture provider delay. A live intent-write timeout was logged during the sample and the terminal record still arrived.

## Separate fresh fixture

The fresh MongoDB fixture used 217 input and 43 output tokens for the standard stub response. The independently calculated totals matched the 14 confirmed attempts across 12 executions. Summed usage was 2,387 input and 471 output tokens. Seven priced attempts totaled 6,205,500 USD nanodollars. The separate worker processes confirmed that the tenant digest matched the API fixture's verified tenant scope. Chrome rendered both the observed provider usage and the separate saved-artifact estimate against the live local analytics route.

With 10 calls per mode and the order reversed, p50 was 140.90 ms without accounting and 171.83 ms with accounting. The two samples measured overhead from 1.35 to 30.93 ms. This range reflects small loopback samples and does not establish production latency or support a decision to enforce budgets.

## Regression and frontend checks

- Provider policy, transport, fallback, cache and audit serialization regressions passed 25 tests.
- The existing Super Admin analytics, capacity, security and System Health fixture passed all eight test entries after the fresh browser run.
- The targeted Angular Analytics, capacity and health spec passed five tests. The Angular production build and application TypeScript check passed. The build reported the existing initial-bundle, Jobs stylesheet and Public Portfolio stylesheet budget warnings.

Initial integration attempts hit the existing 500 ms admission socket limit during concurrent builds and model setup. The passing fixture completes model initialization and warms the existing admission path before issuing the measured requests. Admission limits remain unchanged.

## Reproduction

Run on a host that allows the existing disposable MongoDB harness to bind to loopback. Run the Angular build before the browser check.

```powershell
node --test backend/src/tests/core/aiUsage.integration.test.js
$env:F1_FRESH = '1'
$env:F1_BROWSER_BUILD = (Resolve-Path 'frontend/dist/frontend').Path
$env:DPA_BROWSER_EXECUTABLE = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node --test backend/src/tests/core/aiUsage.integration.test.js
```
