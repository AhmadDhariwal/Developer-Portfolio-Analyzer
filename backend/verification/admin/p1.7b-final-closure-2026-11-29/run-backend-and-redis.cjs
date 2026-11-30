'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '../../../../');
const backendDir = path.join(rootDir, 'backend');
const outDir = __dirname;
const preflightPath = path.join(
  rootDir,
  'backend/verification/admin/skill-gap-parity-2026-11-29/git-preflight.json'
);
const additionalBaselinesPath = path.join(
  rootDir,
  'backend/verification/admin/skill-gap-parity-2026-11-29/additional-evidence-baselines.json'
);

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
}

function parseNodeTestCounts(text) {
  const getNum = (key) => {
    const matches = [...text.matchAll(new RegExp(`^[ℹ#]\\s+${key}\\s+(\\d+)`, 'gm'))];
    return matches.length ? Number(matches[matches.length - 1][1]) : 0;
  };
  return {
    tests: getNum('tests'),
    pass: getNum('pass'),
    fail: getNum('fail'),
    cancelled: getNum('cancelled'),
    skipped: getNum('skipped'),
    todo: getNum('todo')
  };
}

function captureBaselineSnapshots() {
  const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8'));
  const additional = JSON.parse(fs.readFileSync(additionalBaselinesPath, 'utf8'));
  const watched = new Map();
  for (const item of [...(preflight.originalFiles || []), ...additional]) {
    const abs = path.join(rootDir, item.path);
    if (!fs.existsSync(abs)) continue;
    const raw = fs.readFileSync(abs);
    watched.set(item.path, { abs, bytes: raw, preRunSha256: sha256Buffer(raw) });
  }
  return watched;
}

function restoreMutatedBaselines(watched) {
  const recovered = [];
  for (const [relPath, entry] of watched.entries()) {
    const existsNow = fs.existsSync(entry.abs);
    const currentBuf = existsNow ? fs.readFileSync(entry.abs) : null;
    const currentSha = currentBuf ? sha256Buffer(currentBuf) : null;
    if (currentSha !== entry.preRunSha256) {
      fs.mkdirSync(path.dirname(entry.abs), { recursive: true });
      fs.writeFileSync(entry.abs, entry.bytes);
      recovered.push({
        path: relPath,
        runGeneratedSha256: currentSha,
        restoredOriginalSha256: entry.preRunSha256
      });
    }
  }
  return recovered;
}

function baseSanitizedEnv(extra = {}) {
  const env = {
    ...process.env,
    REDIS_URL: '',
    UPSTASH_REDIS_HOST: '',
    UPSTASH_REDIS_TOKEN: '',
    RECRUITER_TEST_REDIS_URL: '',
    RECRUITER_TEST_REDIS_DISPOSABLE: '',
    SETTINGS_TEST_REDIS_URL: '',
    JOBS_TEST_REDIS_URL: '',
    ...extra
  };
  delete env.UPSTASH_REDIS_PORT;
  return env;
}

function runNodeTestBatch(name, files, logFileName, env) {
  const logPath = path.join(outDir, logFileName);
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], {
    cwd: backendDir,
    encoding: 'utf8',
    env,
    maxBuffer: 64 * 1024 * 1024
  });
  const combined = (res.stdout || '') + (res.stderr || '');
  fs.writeFileSync(logPath, combined);
  const summary = parseNodeTestCounts(combined);
  console.log(`=== ${name} EXIT=${res.status} ===`, JSON.stringify(summary));
  return {
    name,
    exitCode: res.status,
    fileCount: files.length,
    files,
    logFile: `backend/verification/admin/p1.7b-final-closure-2026-11-29/${logFileName}`,
    ...summary
  };
}

function pingRedis(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 1500);
    socket.on('connect', () => {
      socket.write('*1\r\n$4\r\nPING\r\n');
    });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('+PONG')) {
        clearTimeout(timer);
        socket.end();
        resolve(true);
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

async function startWslDisposableRedis(port) {
  const alreadyOpen = await pingRedis('127.0.0.1', port);
  if (alreadyOpen) {
    throw new Error(`Port ${port} already has a Redis listener; refusing to collide.`);
  }
  const child = spawn(
    'wsl.exe',
    ['--', 'redis-server', '--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`WSL redis-server exited early with code ${child.exitCode}`);
    }
    if (await pingRedis('127.0.0.1', port)) return child;
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error('Timed out waiting for disposable WSL redis-server.');
}

function stopWslDisposableRedis(child, port) {
  spawnSync('wsl.exe', ['--', 'redis-cli', '-h', '127.0.0.1', '-p', String(port), 'SHUTDOWN', 'NOSAVE'], {
    windowsHide: true,
    stdio: 'ignore'
  });
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
  }
}

async function main() {
  const watched = captureBaselineSnapshots();

  const batch1Files = [
    'src/tests/admin/adminJobErrors.test.js',
    'src/tests/admin/adminRegressionClosure.integration.test.js',
    'src/tests/admin/adminScopeAndAnalytics.integration.test.js',
    'src/tests/admin/adminSecurityRemediation.integration.test.js',
    'src/tests/admin/invitationAuthorityRevocation.integration.test.js',
    'src/tests/admin/organizationGovernance.integration.test.js',
    'src/tests/admin/superAdminApiSecurity.integration.test.js',
    'src/tests/dashboard/dashboardConsistency.test.js',
    'src/tests/dashboard/dashboardEndpoints.test.js',
    'src/tests/dashboard/dashboardMetrics.test.js',
    'src/tests/dashboard/dashboardPortfolioScope.test.js',
    'src/tests/dashboard/dashboardProvenance.test.js',
    'src/tests/core/tenantAudit.integration.test.js',
    'src/tests/core/auditLogSerialization.test.js',
    'src/tests/core/requestFlowGovernance.test.js',
    'src/tests/core/platformSettingsSession.integration.test.js',
    'src/tests/core/boundedCaches.test.js',
    'src/tests/core/cacheFreshness.test.js',
    'src/tests/core/redisConnectionProbe.test.js',
    'src/tests/notifications/notificationsProduction.test.js',
    'src/tests/notifications/notificationsRequestLogging.test.js',
    'src/tests/notifications/notificationsRetention.test.js'
  ];

  const batch2Files = [
    'src/tests/recruiter/aiCompatibilityPaths.test.js',
    'src/tests/recruiter/applicationConcurrency.integration.test.js',
    'src/tests/recruiter/applicationIntegrity.integration.test.js',
    'src/tests/recruiter/applicationShortlists.integration.test.js',
    'src/tests/recruiter/applicationWorkflow.integration.test.js',
    'src/tests/recruiter/candidateAnalytics.integration.test.js',
    'src/tests/recruiter/candidateAssessment.test.js',
    'src/tests/recruiter/candidateDiscovery.integration.test.js',
    'src/tests/recruiter/candidateDiscoveryQuery.test.js',
    'src/tests/recruiter/recruiterHttp.integration.test.js',
    'src/tests/recruiter/recruiterRankingEngine.test.js',
    'src/tests/recruiter/recruiterSummaryCache.test.js',
    'src/tests/recruiter/teamEvaluations.integration.test.js',
    'src/tests/recruiter/teamSharedJobs.integration.test.js'
  ];

  const batch3RedisFiles = [
    'src/tests/recruiter/recruiterAcceptance.integration.test.js',
    'src/tests/recruiter/recruiterSummaryRedis.integration.test.js',
    'src/tests/core/platformSettingsWorkers.test.js',
    'src/tests/core/infrastructureWorkers.test.js'
  ];

  const results = [];
  results.push(runNodeTestBatch('admin-dashboard-audit-core-notifications', batch1Files, 'backend-admin-audit-core.log', baseSanitizedEnv()));
  results.push(runNodeTestBatch('recruiter-regressions', batch2Files, 'backend-recruiter.log', baseSanitizedEnv()));

  const redisPort = 27392;
  const redisChild = await startWslDisposableRedis(redisPort);
  try {
    const redisUrl = `redis://127.0.0.1:${redisPort}`;
    results.push(
      runNodeTestBatch(
        'disposable-redis-suites',
        batch3RedisFiles,
        'backend-disposable-redis.log',
        baseSanitizedEnv({
          REDIS_URL: redisUrl,
          RECRUITER_TEST_REDIS_URL: redisUrl,
          RECRUITER_TEST_REDIS_DISPOSABLE: 'true',
          SETTINGS_TEST_REDIS_URL: redisUrl
        })
      )
    );
  } finally {
    stopWslDisposableRedis(redisChild, redisPort);
  }

  const recoveredFiles = restoreMutatedBaselines(watched);
  fs.writeFileSync(
    path.join(outDir, 'legacy-evidence-recovery.json'),
    JSON.stringify({ verifiedAt: new Date().toISOString(), recoveredCount: recoveredFiles.length, recoveredFiles }, null, 2) + '\n'
  );

  const totals = results.reduce(
    (acc, r) => ({
      fileCount: acc.fileCount + r.fileCount,
      tests: acc.tests + r.tests,
      pass: acc.pass + r.pass,
      fail: acc.fail + r.fail,
      skipped: acc.skipped + r.skipped,
      cancelled: acc.cancelled + r.cancelled
    }),
    { fileCount: 0, tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0 }
  );

  const summary = {
    executedAt: new Date().toISOString(),
    disposableRedisPort: redisPort,
    sharedRedis6379Untouched: true,
    legacyBaselinesRestoredCount: recoveredFiles.length,
    totals,
    batches: results
  };
  fs.writeFileSync(path.join(outDir, 'backend-regression-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
  if (results.some((r) => r.exitCode !== 0 || r.fail > 0)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
