const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Each selected suite starts and removes its own disposable MongoDB replica set.
// No application server, permanent database, Redis, or external provider is used.
const backend = path.resolve(__dirname, '../..');
const output = path.join(backend, 'verification/admin/p1.7b.2b');
const files = [
  'src/tests/admin/accountMembershipReconciliation.integration.test.js',
  'src/tests/admin/accountSessionLifecycle.integration.test.js',
  'src/tests/admin/superAdminApiSecurity.integration.test.js',
  'src/tests/admin/organizationGovernance.integration.test.js',
  'src/tests/admin/adminScopeAndAnalytics.integration.test.js',
  'src/tests/admin/invitationAuthorityRevocation.integration.test.js'
];
const args = ['--test', '--test-reporter=tap', '--test-concurrency=2', ...files];
fs.mkdirSync(output, { recursive: true });
const log = fs.createWriteStream(path.join(output, 'focused-tests.tap'));
const startedAt = new Date().toISOString();
const child = spawn(process.execPath, args, {
  cwd: backend,
  windowsHide: true,
  env: { ...process.env, REDIS_URL: '', NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let transcript = '';
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => {
    transcript += chunk.toString();
    log.write(chunk);
  });
}
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('close', async (exitCode, signal) => {
  await new Promise((resolve) => log.end(resolve));
  const summary = {};
  for (const key of [
    'tests',
    'suites',
    'pass',
    'fail',
    'cancelled',
    'skipped',
    'todo',
    'duration_ms'
  ]) {
    const match = transcript.match(new RegExp('^# ' + key + ' ([\\d.]+)$', 'm'));
    summary[key] = match ? Number(match[1]) : null;
  }
  const extract = (name) => {
    const line = transcript.split(/\r?\n/).find((entry) => entry.startsWith('# ' + name + ': '));
    return line ? JSON.parse(line.slice(('# ' + name + ': ').length)) : null;
  };
  const evidence = {
    slice: 'P1.7B.2B',
    startedAt,
    completedAt: new Date().toISOString(),
    command: ['node', ...args],
    cwd: backend,
    exitCode,
    signal,
    summary,
    database: { type: 'disposable loopback MongoDB replica sets', permanentMutations: false },
    reconciliation: extract('ACCOUNT_RECONCILIATION_EVIDENCE'),
    acceptedSessionLifecycle: extract('ACCOUNT_SESSION_EVIDENCE'),
    skippedVerification: {
      redis: 'No Redis source or behavior changed.',
      angularBrowserProductionBuild: 'No frontend source changed by this task.'
    },
    rawEvidence: 'focused-tests.tap'
  };
  fs.writeFileSync(
    path.join(output, 'TEST-EVIDENCE.json'),
    JSON.stringify(evidence, null, 2) + '\n'
  );
  console.log(
    JSON.stringify({
      exitCode,
      ...summary,
      rawEvidence: 'verification/admin/p1.7b.2b/focused-tests.tap'
    })
  );
  process.exitCode = exitCode === 0 && summary.fail === 0 && evidence.reconciliation ? 0 : 1;
});
