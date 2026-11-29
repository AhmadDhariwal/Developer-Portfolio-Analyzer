const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const backendRoot = path.resolve(__dirname, '../../..');
const repoRoot = path.resolve(backendRoot, '..');
const { createClient } = require(path.join(backendRoot, 'node_modules/redis'));

const OUT_DIR = __dirname;
const LOG_DIR = path.join(OUT_DIR, 'regression-logs');
const RECOVERED_DIR = path.join(OUT_DIR, 'recovered-legacy-outputs');
const PREFLIGHT_FILE = path.join(OUT_DIR, 'git-preflight.json');
const REPORT_FILE = path.join(OUT_DIR, 'regression-summary.json');
const SHARED_REDIS_URL = 'redis://127.0.0.1:6379';

const GROUPS = [
  {
    name: 'admin_and_super_admin',
    logFile: 'admin-and-super-admin.log',
    files: [
      'backend/src/tests/admin/superAdminApiSecurity.integration.test.js',
      'backend/src/tests/admin/adminRegressionClosure.integration.test.js',
      'backend/src/tests/admin/adminScopeAndAnalytics.integration.test.js',
      'backend/src/tests/admin/adminSecurityRemediation.integration.test.js',
      'backend/src/tests/admin/adminJobErrors.test.js',
      'backend/src/tests/admin/invitationAuthorityRevocation.integration.test.js',
      'backend/src/tests/admin/organizationGovernance.integration.test.js'
    ]
  },
  {
    name: 'core_platform_audit_cache',
    logFile: 'core-platform-audit-cache.log',
    needsDisposableRedis: true,
    files: [
      'backend/src/tests/core/platformSettingsSession.integration.test.js',
      'backend/src/tests/core/tenantAudit.integration.test.js',
      'backend/src/tests/core/auditLogSerialization.test.js',
      'backend/src/tests/core/requestFlowGovernance.test.js',
      'backend/src/tests/core/applicationEvaluationRequestLogging.test.js',
      'backend/src/tests/core/boundedCaches.test.js',
      'backend/src/tests/core/cacheFreshness.test.js',
      'backend/src/tests/core/redisConnectionProbe.test.js'
    ]
  },
  {
    name: 'support',
    logFile: 'support.log',
    needsDisposableRedis: true,
    files: [
      'backend/src/tests/support/supportAdminAuthority.test.js',
      'backend/src/tests/support/supportAdmission.test.js',
      'backend/src/tests/support/supportRedisFallback.test.js'
    ]
  },
  {
    name: 'notifications',
    logFile: 'notifications.log',
    files: [
      'backend/src/tests/notifications/notificationsProduction.test.js',
      'backend/src/tests/notifications/notificationsRequestLogging.test.js',
      'backend/src/tests/notifications/notificationsRetention.test.js'
    ]
  },
  {
    name: 'recruiter',
    logFile: 'recruiter.log',
    needsDisposableRedis: true,
    files: [
      'backend/src/tests/recruiter/aiCompatibilityPaths.test.js',
      'backend/src/tests/recruiter/applicationConcurrency.integration.test.js',
      'backend/src/tests/recruiter/applicationIntegrity.integration.test.js',
      'backend/src/tests/recruiter/applicationShortlists.integration.test.js',
      'backend/src/tests/recruiter/applicationWorkflow.integration.test.js',
      'backend/src/tests/recruiter/candidateAnalytics.integration.test.js',
      'backend/src/tests/recruiter/candidateAssessment.test.js',
      'backend/src/tests/recruiter/candidateDiscovery.integration.test.js',
      'backend/src/tests/recruiter/candidateDiscoveryQuery.test.js',
      'backend/src/tests/recruiter/recruiterAcceptance.integration.test.js',
      'backend/src/tests/recruiter/recruiterHttp.integration.test.js',
      'backend/src/tests/recruiter/recruiterRankingEngine.test.js',
      'backend/src/tests/recruiter/recruiterSummaryCache.test.js',
      'backend/src/tests/recruiter/recruiterSummaryRedis.integration.test.js',
      'backend/src/tests/recruiter/teamEvaluations.integration.test.js',
      'backend/src/tests/recruiter/teamSharedJobs.integration.test.js'
    ]
  }
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function readRedisStats(url) {
  const client = createClient({
    url,
    socket: { reconnectStrategy: false, connectTimeout: 2000 }
  });
  client.on('error', () => {});
  try {
    await client.connect();
    return { reachable: true, ping: await client.ping(), dbSize: await client.dbSize() };
  } catch (error) {
    return { reachable: false, error: error.message };
  } finally {
    await client.disconnect().catch(() => {});
  }
}

async function startDisposableWslRedis(port) {
  const launch = spawnSync(
    'wsl.exe',
    [
      '--',
      'bash',
      '-c',
      `redis-server --port ${port} --bind 127.0.0.1 ::1 --save '' --appendonly no --daemonize yes`
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }
  );
  if (launch.status !== 0) {
    throw new Error(`WSL redis start failed: ${launch.stderr || launch.stdout}`);
  }
  const url = `redis://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const stats = await readRedisStats(url);
    if (stats.reachable && stats.ping === 'PONG') {
      return {
        url,
        stop: async () => {
          spawnSync(
            'wsl.exe',
            ['--', 'redis-cli', '-h', '127.0.0.1', '-p', String(port), 'SHUTDOWN', 'NOSAVE'],
            { windowsHide: true, timeout: 5000 }
          );
          spawnSync('wsl.exe', ['--', 'pkill', '-f', `redis-server .*:${port}`], {
            windowsHide: true,
            timeout: 5000
          });
        }
      };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Disposable WSL Redis did not respond');
}

function captureWatchedBytes() {
  const preflight = JSON.parse(fs.readFileSync(PREFLIGHT_FILE, 'utf8'));
  const snapshotMap = new Map();
  for (const [rel, meta] of Object.entries(preflight.baselineSnapshot || {})) {
    const abs = path.join(repoRoot, rel);
    if (meta && meta.sha256 && fs.existsSync(abs)) {
      const buf = fs.readFileSync(abs);
      const sha256 = createHash('sha256').update(buf).digest('hex').toUpperCase();
      if (meta.sha256.toUpperCase() !== sha256) {
        throw new Error(`Watched baseline drifted before regressions ran: ${rel}`);
      }
      snapshotMap.set(rel, { exists: true, buf, sha256 });
    }
  }
  return snapshotMap;
}

function recoverAndRestoreWatchedBytes(snapshotMap) {
  const changed = [];
  for (const [rel, baseline] of snapshotMap.entries()) {
    const abs = path.join(repoRoot, rel);
    const existsNow = fs.existsSync(abs);
    if (baseline.exists && existsNow) {
      const currentBuf = fs.readFileSync(abs);
      const currentHash = createHash('sha256').update(currentBuf).digest('hex').toUpperCase();
      if (currentHash !== baseline.sha256) {
        const dest = path.join(RECOVERED_DIR, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, currentBuf);
        fs.writeFileSync(abs, baseline.buf);
        changed.push({
          rel,
          baselineHash: baseline.sha256,
          producedHash: currentHash,
          restored: true
        });
      }
    } else if (baseline.exists && !existsNow) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, baseline.buf);
      changed.push({ rel, baselineHash: baseline.sha256, producedHash: null, restored: true });
    }
  }
  return changed;
}

function runTestFile(relFile, extraEnv = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const absFile = path.join(repoRoot, relFile);
    const child = spawn(process.execPath, ['--test', absFile], {
      cwd: repoRoot,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('close', (code) => {
      resolve({
        file: relFile,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        output
      });
    });
  });
}

async function run() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(RECOVERED_DIR, { recursive: true });

  const baselineBytes = captureWatchedBytes();
  const sharedBefore = await readRedisStats(SHARED_REDIS_URL);

  const summary = {
    startedAt: new Date().toISOString(),
    branch: 'fix/super-admin',
    head: 'ffbf683779ebab33e96a58a9ffd719d7d16716f0',
    sharedRedisBefore: sharedBefore,
    sharedRedisAfter: null,
    sharedRedisUntouched: false,
    groups: {},
    recoveredLegacyFiles: []
  };

  for (const group of GROUPS) {
    let redis = null;
    let redisPort = null;
    if (group.needsDisposableRedis) {
      redisPort = await getFreePort();
      redis = await startDisposableWslRedis(redisPort);
    }

    const groupResults = [];
    let combinedLog = '';
    try {
      for (const relFile of group.files) {
        assert.equal(
          fs.existsSync(path.join(repoRoot, relFile)),
          true,
          `Missing test file: ${relFile}`
        );
        console.log(`[regression] ${group.name} -> ${relFile}`);
        const res = await runTestFile(relFile, redis ? { REDIS_URL: redis.url } : {});
        combinedLog += `\n===== ${relFile} (exit=${res.exitCode}, ${res.durationMs}ms) =====\n${res.output}\n`;
        groupResults.push({
          file: relFile,
          exitCode: res.exitCode,
          durationMs: res.durationMs
        });
      }
    } finally {
      if (redis) await redis.stop().catch(() => {});
    }

    fs.writeFileSync(path.join(LOG_DIR, group.logFile), combinedLog);
    const recoveredInGroup = recoverAndRestoreWatchedBytes(baselineBytes);
    summary.recoveredLegacyFiles.push(...recoveredInGroup);
    summary.groups[group.name] = {
      disposableRedisPort: redisPort,
      logFile: `regression-logs/${group.logFile}`,
      totalFiles: group.files.length,
      passedFiles: groupResults.filter((r) => r.exitCode === 0).length,
      failedFiles: groupResults.filter((r) => r.exitCode !== 0),
      results: groupResults
    };
  }

  summary.sharedRedisAfter = await readRedisStats(SHARED_REDIS_URL);
  summary.sharedRedisUntouched =
    summary.sharedRedisBefore?.dbSize === summary.sharedRedisAfter?.dbSize;
  summary.finishedAt = new Date().toISOString();

  fs.writeFileSync(REPORT_FILE, JSON.stringify(summary, null, 2) + '\n');
  console.log(
    'REGRESSION_SUMMARY:',
    JSON.stringify(
      Object.fromEntries(
        Object.entries(summary.groups).map(([k, v]) => [
          k,
          `${v.passedFiles}/${v.totalFiles} (failed=${v.failedFiles.length})`
        ])
      )
    )
  );
  console.log('RECOVERED_LEGACY_COUNT:', summary.recoveredLegacyFiles.length);
  console.log('SHARED_REDIS_UNTOUCHED:', summary.sharedRedisUntouched);
}

run().catch((err) => {
  console.error('REGRESSION_RUNNER_FAILED:', err);
  process.exitCode = 1;
});
