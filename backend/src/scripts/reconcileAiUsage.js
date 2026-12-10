const { readFileSync, statSync } = require('node:fs');
const { reconcileUsage } = require('../core/ai/aiUsageReconciliation');

try {
  const [input, ...extra] = process.argv.slice(2);
  if (!input || extra.length || statSync(input).size > 32 * 1024 * 1024) {
    throw new Error('Expected a single JSON input file under 32 MiB');
  }
  const report = reconcileUsage(JSON.parse(readFileSync(input, 'utf8')));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} catch {
  process.stderr.write(
    'Cannot reconcile the supplied file. Check its path, size and evidence schema.\n'
  );
  process.exitCode = 1;
}
