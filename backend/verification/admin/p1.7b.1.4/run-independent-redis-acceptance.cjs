const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const mongoose = require('mongoose');

const backendRoot = path.resolve(__dirname, '../../..');
const repoRoot = path.resolve(backendRoot, '..');
const { createClient } = require(path.join(backendRoot, 'node_modules/redis'));
const { startMongo } = require(path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo'));
const PlatformSettings = require(
  path.join(backendRoot, 'src/modules/super-admin/models/platformSettings')
);

const OUT_DIR = __dirname;
const REPORT_FILE = path.join(OUT_DIR, 'redis-diagnostics.json');
const SHARED_REDIS_URL = 'redis://127.0.0.1:6379';

const WATCHED_EVIDENCE_FILES = [
  'backend/verification/admin/p1.7b.1.3/redis-settings-results.json',
  'backend/verification/admin/p1.7b.1.3/platform-settings-workers.log'
];

function snapshotWatchedFiles() {
  const map = new Map();
  for (const rel of WATCHED_EVIDENCE_FILES) {
    const abs = path.join(repoRoot, rel);
    if (fs.existsSync(abs)) {
      const buf = fs.readFileSync(abs);
      map.set(rel, {
        exists: true,
        buf,
        sha256: createHash('sha256').update(buf).digest('hex')
      });
    } else {
      map.set(rel, { exists: false, buf: null, sha256: null });
    }
  }
  return map;
}

function captureAndRestoreWatchedFiles(beforeMap, runLabel) {
  const recovered = [];
  for (const [rel, prev] of beforeMap.entries()) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const afterBuf = fs.readFileSync(abs);
    const afterHash = createHash('sha256').update(afterBuf).digest('hex');
    if (!prev.exists || afterHash !== prev.sha256) {
      const recoveryName = `${runLabel}-${path.basename(rel)}`;
      fs.writeFileSync(path.join(OUT_DIR, recoveryName), afterBuf);
      recovered.push({ rel, recoveryName, previousHash: prev.sha256, producedHash: afterHash });
      if (prev.exists) {
        fs.writeFileSync(abs, prev.buf);
      } else {
        fs.unlinkSync(abs);
      }
    }
  }
  return recovered;
}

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
    socket: {
      reconnectStrategy: false,
      connectTimeout: 2000
    }
  });
  client.on('error', () => {});
  try {
    await client.connect();
    const ping = await client.ping();
    const dbSize = await client.dbSize();
    return { reachable: true, ping, dbSize };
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
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000
    }
  );
  if (launch.status !== 0) {
    throw new Error(
      `WSL redis-server start failed (${launch.status}): ${launch.stderr || launch.stdout}`
    );
  }

  const url = `redis://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const stats = await readRedisStats(url);
    if (stats.reachable && stats.ping === 'PONG') {
      assert.equal(stats.dbSize, 0, `Disposable Redis on port ${port} was not empty!`);
      return {
        port,
        url,
        stop: async () => {
          const afterStats = await readRedisStats(url);
          spawnSync(
            'wsl.exe',
            ['--', 'redis-cli', '-h', '127.0.0.1', '-p', String(port), 'SHUTDOWN', 'NOSAVE'],
            {
              windowsHide: true,
              timeout: 5000
            }
          );
          spawnSync('wsl.exe', ['--', 'pkill', '-f', `redis-server .*:${port}`], {
            windowsHide: true,
            timeout: 5000
          });
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { afterStats };
        }
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  spawnSync(
    'wsl.exe',
    ['--', 'redis-cli', '-h', '127.0.0.1', '-p', String(port), 'SHUTDOWN', 'NOSAVE'],
    {
      windowsHide: true,
      timeout: 5000
    }
  );
  throw new Error(`Timed out waiting for disposable WSL redis-server on port ${port}`);
}

function runNodeTest({ args, env = {}, logFile, useTestRunner = true }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, [...(useTestRunner ? ['--test'] : []), ...args], {
      cwd: repoRoot,
      env: {
        ...process.env,
        ...env
      },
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
      fs.writeFileSync(path.join(OUT_DIR, logFile), output);
      resolve({
        exitCode: code,
        durationMs: Date.now() - startedAt,
        output
      });
    });
  });
}

function parseJsonMarker(output, marker) {
  const lines = output.split(/\r?\n/);
  const matches = [];
  for (const line of lines) {
    const idx = line.indexOf(marker);
    if (idx !== -1) {
      const jsonText = line.slice(idx + marker.length).trim();
      try {
        matches.push(JSON.parse(jsonText));
      } catch {
        // ignore non-JSON line
      }
    }
  }
  return matches;
}

async function runOriginal100x100PollReproduction(redisUrl) {
  const mongo = await startMongo({ replicaSet: 'p17b14-coldstart-repro' });
  const apiPort = await getFreePort();
  let apiChild = null;
  let output = '';
  try {
    await mongoose.connect(mongo.uri);
    await PlatformSettings.create({
      scope: 'global',
      general: { maintenanceMode: true }
    });
    await mongoose.disconnect();

    const spawnAt = Date.now();
    apiChild = spawn(process.execPath, [path.join(backendRoot, 'index.js'), '--api-only'], {
      cwd: backendRoot,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(apiPort),
        MONGODB_URI: mongo.uri,
        MONGO_URI: mongo.uri,
        REDIS_URL: redisUrl,
        JWT_SECRET: randomBytes(32).toString('hex')
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    apiChild.stdout.on('data', (d) => {
      output += d.toString();
    });
    apiChild.stderr.on('data', (d) => {
      output += d.toString();
    });

    // Phase A: Reproduce exact pre-remediation 100 attempts x 100ms polling budget (~10s)
    let hitBefore100 = null;
    for (let i = 0; i < 100; i += 1) {
      if (apiChild.exitCode !== null) {
        throw new Error(`API child exited early (${apiChild.exitCode}): ${output}`);
      }
      try {
        const res = await fetch(`http://localhost:${apiPort}/api/recruiter/dashboard`, {
          signal: AbortSignal.timeout(2000)
        });
        hitBefore100 = { attempt: i + 1, status: res.status, elapsedMs: Date.now() - spawnAt };
        break;
      } catch {
        // Still binding / booting synchronously
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const poll100ElapsedMs = Date.now() - spawnAt;

    // Phase B: Keep observing up to 60s budget to capture actual cold-start arrival & 503 maintenance
    let firstObserved = hitBefore100;
    const deadline = spawnAt + 60000;
    let attempt = 100;
    while (!firstObserved && Date.now() < deadline) {
      if (apiChild.exitCode !== null) {
        throw new Error(`API child exited early (${apiChild.exitCode}): ${output}`);
      }
      attempt += 1;
      try {
        const res = await fetch(`http://localhost:${apiPort}/api/recruiter/dashboard`, {
          signal: AbortSignal.timeout(2000)
        });
        firstObserved = { attempt, status: res.status, elapsedMs: Date.now() - spawnAt };
        break;
      } catch {
        // Continue polling
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    return {
      apiPort,
      reproduced100x100Failure: hitBefore100 === null,
      poll100Attempts: 100,
      poll100ElapsedMs,
      firstObservedResponse: firstObserved
    };
  } finally {
    if (apiChild && apiChild.exitCode === null) {
      apiChild.kill();
    }
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

async function run() {
  const report = {
    startedAt: new Date().toISOString(),
    branch: 'fix/super-admin',
    head: 'ffbf683779ebab33e96a58a9ffd719d7d16716f0',
    sharedRedisUrl: SHARED_REDIS_URL,
    sharedRedisBefore: null,
    sharedRedisAfter: null,
    sharedRedisUntouched: false,
    repoDiagnoseScriptAttempt: null,
    original100x100Reproduction: null,
    workerRepetitions: [],
    infrastructureWorkers: null
  };

  report.sharedRedisBefore = await readRedisStats(SHARED_REDIS_URL);
  console.log('[redis-acceptance] shared before:', JSON.stringify(report.sharedRedisBefore));
  const watchedBaseline = snapshotWatchedFiles();

  // 1a. Run repo diagnosePlatformColdStart.cjs (documents missing original-platformSettingsWorkers.test.js.txt)
  const diagPort = await getFreePort();
  const diagRedis = await startDisposableWslRedis(diagPort);
  try {
    const reproRes = await runNodeTest({
      args: [path.join(backendRoot, 'src/scripts/diagnosePlatformColdStart.cjs')],
      env: { REDIS_URL: diagRedis.url },
      logFile: 'redis-original-repro.log',
      useTestRunner: false
    });
    const diagStop = await diagRedis.stop();
    report.repoDiagnoseScriptAttempt = {
      disposablePort: diagPort,
      exitCode: reproRes.exitCode,
      durationMs: reproRes.durationMs,
      outputFirstLines: reproRes.output.split(/\r?\n/).slice(0, 6),
      disposableRedisAfter: diagStop.afterStats
    };
  } catch (err) {
    await diagRedis.stop().catch(() => {});
    throw err;
  }

  // 1b. Independent reproduction of original 100x100ms failure + measured arrival within 60s
  const reproPort = await getFreePort();
  console.log(
    '[redis-acceptance] running independent 100x100ms cold-start reproduction on disposable port',
    reproPort
  );
  const reproRedis = await startDisposableWslRedis(reproPort);
  try {
    const reproDetail = await runOriginal100x100PollReproduction(reproRedis.url);
    const reproStop = await reproRedis.stop();
    report.original100x100Reproduction = {
      disposablePort: reproPort,
      ...reproDetail,
      disposableRedisAfter: reproStop.afterStats
    };
    console.log(
      '[redis-acceptance] 100x100 repro result:',
      JSON.stringify(report.original100x100Reproduction)
    );
  } catch (err) {
    await reproRedis.stop().catch(() => {});
    throw err;
  }

  // 3. Three fresh independent repetitions of platformSettingsWorkers.test.js
  for (let rep = 1; rep <= 3; rep += 1) {
    const port = await getFreePort();
    console.log(`[redis-acceptance] starting rep ${rep} on disposable port ${port}`);
    const redis = await startDisposableWslRedis(port);
    const repResultsFile = path.join(OUT_DIR, `redis-rep${rep}-settings-results.json`);
    try {
      const res = await runNodeTest({
        args: [path.join(backendRoot, 'src/tests/core/platformSettingsWorkers.test.js')],
        env: {
          REDIS_URL: redis.url,
          PLATFORM_SETTINGS_RESULTS_FILE: repResultsFile
        },
        logFile: `redis-rep${rep}.log`
      });
      const stopMeta = await redis.stop();
      const recoveredRep = captureAndRestoreWatchedFiles(watchedBaseline, `rep${rep}`);
      const evidenceMarkers = parseJsonMarker(res.output, 'COLD_START_EVIDENCE ');
      const persistedResults = fs.existsSync(repResultsFile)
        ? JSON.parse(fs.readFileSync(repResultsFile, 'utf8'))
        : null;
      report.workerRepetitions.push({
        repetition: rep,
        disposablePort: port,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        coldStartEvidence: evidenceMarkers,
        resultsArtifact: persistedResults,
        disposableRedisAfter: stopMeta.afterStats,
        recoveredBaselineFiles: recoveredRep
      });
      console.log(
        `[redis-acceptance] rep ${rep} done exitCode=${res.exitCode} ms=${res.durationMs}`
      );
    } catch (err) {
      await redis.stop().catch(() => {});
      throw err;
    }
  }

  // 4. Verify core infrastructureWorkers.test.js against persistence-free disposable WSL Redis on 27392
  console.log('[redis-acceptance] starting infrastructureWorkers on disposable port 27392');
  const infraRedis = await startDisposableWslRedis(27392);
  try {
    const infraRes = await runNodeTest({
      args: [path.join(backendRoot, 'src/tests/core/infrastructureWorkers.test.js')],
      env: { REDIS_URL: infraRedis.url },
      logFile: 'redis-infrastructure-workers.log'
    });
    const infraStop = await infraRedis.stop();
    const recoveredInfra = captureAndRestoreWatchedFiles(watchedBaseline, 'infra');
    report.infrastructureWorkers = {
      disposablePort: 27392,
      exitCode: infraRes.exitCode,
      durationMs: infraRes.durationMs,
      disposableRedisAfter: infraStop.afterStats,
      recoveredBaselineFiles: recoveredInfra
    };
  } catch (err) {
    await infraRedis.stop().catch(() => {});
    throw err;
  }

  report.sharedRedisAfter = await readRedisStats(SHARED_REDIS_URL);
  report.sharedRedisUntouched =
    report.sharedRedisBefore?.reachable === true &&
    report.sharedRedisAfter?.reachable === true &&
    report.sharedRedisBefore.dbSize === report.sharedRedisAfter.dbSize;
  report.finishedAt = new Date().toISOString();

  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n');
  console.log(
    'REDIS_ACCEPTANCE_SUMMARY:',
    JSON.stringify(
      {
        sharedRedisBefore: report.sharedRedisBefore,
        sharedRedisAfter: report.sharedRedisAfter,
        sharedRedisUntouched: report.sharedRedisUntouched,
        repoDiagnoseScriptExitCode: report.repoDiagnoseScriptAttempt?.exitCode,
        original100x100Reproduction: report.original100x100Reproduction,
        reps: report.workerRepetitions.map((r) => ({
          rep: r.repetition,
          port: r.disposablePort,
          exitCode: r.exitCode,
          durationMs: r.durationMs,
          coldStart: r.coldStartEvidence,
          resultsStatus: r.resultsArtifact?.status,
          redisDbSizeAfter: r.disposableRedisAfter?.dbSize
        })),
        infraExitCode: report.infrastructureWorkers.exitCode
      },
      null,
      2
    )
  );
}

async function runProbeAndOptionalSubtests() {
  const probeReport = {
    startedAt: new Date().toISOString(),
    branch: 'fix/super-admin',
    head: 'ffbf683779ebab33e96a58a9ffd719d7d16716f0',
    sharedRedisBefore: await readRedisStats(SHARED_REDIS_URL),
    sharedRedisAfter: null,
    sharedRedisUntouched: false,
    localhost100x100Reproduction: null,
    optionalRedisSubtests: []
  };
  const watchedBaseline = snapshotWatchedFiles();

  // 1. Localhost + MONGODB_URI cold-start 100x100ms failure + 60s arrival probe
  const reproPort = await getFreePort();
  const reproRedis = await startDisposableWslRedis(reproPort);
  try {
    const reproDetail = await runOriginal100x100PollReproduction(reproRedis.url);
    const reproStop = await reproRedis.stop();
    probeReport.localhost100x100Reproduction = {
      disposablePort: reproPort,
      ...reproDetail,
      disposableRedisAfter: reproStop.afterStats
    };
  } catch (err) {
    await reproRedis.stop().catch(() => {});
    throw err;
  }

  // 2. Run the 3 Redis-optional backend subtests against fresh disposable WSL Redis
  const optionalSuites = [
    {
      name: 'cacheFreshness',
      file: 'backend/src/tests/core/cacheFreshness.test.js',
      buildEnv: (redisUrl) => ({
        DPA_TEST_REDIS_URL: redisUrl,
        DPA_TEST_REDIS_DISPOSABLE: 'true'
      })
    },
    {
      name: 'recruiterSummaryRedis',
      file: 'backend/src/tests/recruiter/recruiterSummaryRedis.integration.test.js',
      buildEnv: (redisUrl) => ({
        RECRUITER_TEST_REDIS_URL: redisUrl,
        RECRUITER_TEST_REDIS_DISPOSABLE: 'true'
      })
    },
    {
      name: 'recruiterAcceptanceWithRedis',
      file: 'backend/src/tests/recruiter/recruiterAcceptance.integration.test.js',
      buildEnv: (redisUrl) => ({
        RECRUITER_TEST_REDIS_URL: redisUrl,
        RECRUITER_TEST_REDIS_DISPOSABLE: 'true'
      })
    }
  ];

  let combinedLog = '';
  for (const suite of optionalSuites) {
    const port = await getFreePort();
    const redis = await startDisposableWslRedis(port);
    try {
      const res = await runNodeTest({
        args: [path.join(repoRoot, suite.file)],
        env: suite.buildEnv(redis.url),
        logFile: path.join('regression-logs', `optional-${suite.name}.log`)
      });
      const stopMeta = await redis.stop();
      const recovered = captureAndRestoreWatchedFiles(watchedBaseline, `probe-${suite.name}`);
      combinedLog += `\n===== ${suite.file} (redisPort=${port}, exit=${res.exitCode}, ${res.durationMs}ms) =====\n${res.output}\n`;
      probeReport.optionalRedisSubtests.push({
        name: suite.name,
        file: suite.file,
        disposablePort: port,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        disposableRedisAfter: stopMeta.afterStats,
        recoveredBaselineFiles: recovered
      });
    } catch (err) {
      await redis.stop().catch(() => {});
      throw err;
    }
  }

  fs.mkdirSync(path.join(OUT_DIR, 'regression-logs'), { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, 'regression-logs', 'redis-optional-subtests.log'),
    combinedLog
  );
  probeReport.sharedRedisAfter = await readRedisStats(SHARED_REDIS_URL);
  probeReport.sharedRedisUntouched =
    probeReport.sharedRedisBefore?.reachable === true &&
    probeReport.sharedRedisAfter?.reachable === true &&
    probeReport.sharedRedisBefore.dbSize === probeReport.sharedRedisAfter.dbSize;
  probeReport.finishedAt = new Date().toISOString();

  fs.writeFileSync(
    path.join(OUT_DIR, 'redis-probe-and-optional-subtests.json'),
    JSON.stringify(probeReport, null, 2) + '\n'
  );
  console.log('REDIS_PROBE_SUMMARY:', JSON.stringify(probeReport, null, 2));
}

const entry = process.argv.includes('--probe-only') ? runProbeAndOptionalSubtests : run;
entry().catch((err) => {
  console.error('INDEPENDENT_REDIS_ACCEPTANCE_FAILED:', err);
  process.exitCode = 1;
});
