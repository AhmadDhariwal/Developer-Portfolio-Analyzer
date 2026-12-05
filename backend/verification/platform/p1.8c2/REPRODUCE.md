# Reproduce P1.8C2 measurements

The reusable runner is [platformReadPerformance.cjs](../../../src/scripts/platformReadPerformance.cjs). Run it from the repository root with the installed backend dependencies, Node and a local MongoDB executable supported by the existing disposable fixture. Set `INTEGRATION_TEST_MONGOD` if the fixture default executable path differs. It uses a fresh loopback replica set and shuts down and removes fixture files at the end.

Use the current UTC fixture day for both comparisons and run them sequentially on an otherwise idle machine. The recorded date was 2026-12-03. `--c1-index` requires the three C1 service blobs to be present in the index. It reads those blobs into the benchmark process using `git show`. It does not change files, Git state or the application's normal module loading. A clean C1 checkout can instead run the same script in its default mode for the before result.

```powershell
$env:DPA_READ_FIXTURE_DAY = '2026-12-03'
node backend/src/scripts/platformReadPerformance.cjs post-c1-index --c1-index
node backend/src/scripts/platformReadPerformance.cjs optimized
node backend/src/scripts/platformReadPerformance.cjs fresh-final --fresh
```

The script emits one `C2_PERFORMANCE` JSON record at the end. It times response-body completion after three warmup requests per route. MongoDB command monitoring runs while timing. The BSON size census and `executionStats` explanations use a separate request and execute outside the timed trials. Sampled process memory includes the API, harness and client on the same Node process. The MongoDB process is separate. The final fixture includes independent count assertions, reference endpoint parity, pagination, negative authority checks and overlapping reads during one legitimate versioned status change.
