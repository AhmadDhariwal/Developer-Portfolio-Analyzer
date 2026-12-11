const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');
const {
  parseWorkerMetricsConfig,
  startWorkerMetricsServer
} = require('../../core/observability/workerMetricsServer');

const backendRoot = path.resolve(__dirname, '../../..');
const runtimePreload = path.resolve(__dirname, '../fixtures/platformWorkerRuntimePreload.cjs');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function eventually(probe, label, timeout = 30000) {
  const until = Date.now() + timeout;
  let lastError = '';
  do {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      if (error?.fatal) throw error;
      lastError = error?.message || String(error);
    }
    await delay(100);
  } while (Date.now() < until);
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError}` : ''}`);
}

function metricValue(metricsText, metricName, phase) {
  const pattern = new RegExp(
    `^${metricName}\\{[^}]*phase="${phase}"[^}]*\\}\\s+([0-9]+(?:\\.[0-9]+)?)$`,
    'm'
  );
  const match = pattern.exec(metricsText);
  return match ? Number(match[1]) : null;
}

test('workerMetricsServer validates configuration and guards against non-worker or duplicate listeners', async () => {
  assert.deepEqual(parseWorkerMetricsConfig({}), {
    enabled: false,
    host: '127.0.0.1',
    port: null
  });
  assert.throws(() => parseWorkerMetricsConfig({ WORKER_METRICS_PORT: '70000' }));
  assert.throws(() => parseWorkerMetricsConfig({ WORKER_METRICS_PORT: 'abc' }));
  assert.throws(() => parseWorkerMetricsConfig({ WORKER_METRICS_HOST: 'http://127.0.0.1' }));

  assert.equal(
    await startWorkerMetricsServer({ mode: 'combined', env: { WORKER_METRICS_PORT: '0' } }),
    null
  );
  assert.equal(
    await startWorkerMetricsServer({ mode: 'api', env: { WORKER_METRICS_PORT: '0' } }),
    null
  );

  const first = await startWorkerMetricsServer({
    mode: 'worker',
    env: { WORKER_METRICS_HOST: '127.0.0.1', WORKER_METRICS_PORT: '0' }
  });
  assert.ok(first && first.port > 0);
  try {
    await assert.rejects(
      startWorkerMetricsServer({
        mode: 'worker',
        env: { WORKER_METRICS_HOST: '127.0.0.1', WORKER_METRICS_PORT: '0' }
      }),
      /already active/
    );
  } finally {
    await first.stop();
  }
});

test(
  'all runtime modes expose protected Prometheus metrics without worker API routes or duplicate listeners',
  { timeout: 240000 },
  async (t) => {
    const mongo = await startMongo({ replicaSet: 'p185-worker-metrics' });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-worker-metrics-'));
    const storageRoot = path.join(tempDir, 'public-images');
    fs.mkdirSync(storageRoot, { recursive: true });
    const probePreload = path.join(tempDir, 'probePreload.cjs');
    fs.writeFileSync(
      probePreload,
      [
        `require(${JSON.stringify(runtimePreload)});`,
        `const State = require(${JSON.stringify(path.join(backendRoot, 'src/modules/interview-prep/models/interviewCoordination.js'))});`,
        `const { startAttempt, reconcileOutcomeEvidence } = require(${JSON.stringify(path.join(backendRoot, 'src/core/ai/aiUsageLedger.js'))});`,
        `process.on('message', async (msg) => {`,
        `  if (!msg || msg.op !== 'trigger-ai-write-failures') return;`,
        `  const originalUpdateOne = State.updateOne.bind(State);`,
        `  State.updateOne = async (filter, update, opts) => {`,
        `    if (typeof filter?._id === 'string' && filter._id.startsWith('ai-usage:v1:')) {`,
        `      throw new Error('synthetic-controlled-write-outage');`,
        `    }`,
        `    return originalUpdateOne(filter, update, opts);`,
        `  };`,
        `  try {`,
        `    const execId = ${JSON.stringify(randomUUID())};`,
        `    const startedAt = Date.now();`,
        `    const attempt = startAttempt({ id: execId, startedAt, feature: 'weekly-report', scope: null }, 'openai', 'gpt-fixture', 1, 1000);`,
        `    await attempt.prepare();`,
        `    attempt.dispatch();`,
        `    await attempt.finish(true);`,
        `    if (msg.includeRecovery) {`,
        `      await reconcileOutcomeEvidence({`,
        `        event: 'ai_usage_write_failed',`,
        `        phase: 'outcome',`,
        `        attemptId: 'ai-usage:v1:' + startedAt + ':' + execId + ':1',`,
        `        provider: 'openai',`,
        `        relation: 'initial',`,
        `        outcome: 'succeeded'`,
        `      });`,
        `    }`,
        `    process.send?.({ type: 'ai-failures-triggered' });`,
        `  } finally {`,
        `    State.updateOne = originalUpdateOne;`,
        `  }`,
        `});`
      ].join('\n')
    );

    const children = new Set();
    const scrapeToken = randomBytes(32).toString('hex');
    const jwtSecret = randomBytes(32).toString('hex');

    const baseEnv = {
      ...Object.fromEntries(
        ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR']
          .filter((key) => process.env[key] !== undefined)
          .map((key) => [key, process.env[key]])
      ),
      DPA_E2_FIXTURE: '1',
      NODE_ENV: 'production',
      OTEL_SDK_DISABLED: 'true',
      MONGODB_URI: mongo.uri,
      REDIS_URL: '',
      JWT_SECRET: jwtSecret,
      METRICS_SCRAPE_TOKEN: scrapeToken,
      PUBLIC_IMAGE_STORAGE_ROOT: storageRoot,
      FRONTEND_BASE_URL: 'http://127.0.0.1',
      SENDGRID_API_KEY: 'SG.fixture-only',
      SENDGRID_FROM_EMAIL: 'sender@fixture.invalid',
      EMAIL_RETRY_INTERVAL_MS: '5000',
      NOTIFICATION_RETENTION_WORKER_ENABLED: 'false',
      COURSES_MAINTENANCE_ENABLED: 'false',
      NEWS_INGESTION_ENABLED: 'false',
      WEEKLY_REPORT_SCHEDULER_ENABLED: 'true',
      WEEKLY_REPORT_DRY_RUN: 'true',
      WEEKLY_REPORT_CRON: '0 0 1 1 *',
      INTERVIEW_QUESTION_INGEST_CRON: '0 0 1 1 *',
      INTERVIEW_QUESTION_MAINTENANCE_CRON: '0 0 1 1 *'
    };

    function launch(entry, envOverrides = {}, { ipc = true } = {}) {
      const child = spawn(
        process.execPath,
        ['--require', ipc ? probePreload : runtimePreload, path.join(backendRoot, entry)],
        {
          cwd: backendRoot,
          env: { ...baseEnv, ...envOverrides },
          windowsHide: true,
          stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe']
        }
      );
      children.add(child);
      child.messages = [];
      let output = '';
      child.on('message', (msg) => child.messages.push(msg));
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      child.output = () => output;
      return child;
    }

    async function stopChild(child, graceful = true) {
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        return child?.exitCode ?? null;
      }
      const exited = once(child, 'exit');
      if (graceful && child.connected) child.send('drain');
      else child.kill('SIGKILL');
      const limit = setTimeout(() => child.kill('SIGKILL'), 15000);
      try {
        const [code] = await exited;
        return code;
      } finally {
        clearTimeout(limit);
      }
    }

    t.after(async () => {
      await Promise.allSettled([...children].map((child) => stopChild(child, false)));
      await mongoose.disconnect();
      fs.rmSync(tempDir, { recursive: true, force: true });
      await mongo.stop();
    });

    await mongoose.connect(mongo.uri);
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const Coordination = require('../../modules/interview-prep/models/interviewCoordination');
    const { readWorkerProgress } = require('../../core/workers/workerRuntime');
    await Settings.init();
    await Coordination.init();
    await Settings.create({ scope: 'global' });

    // 1. Combined runtime: preserves existing default behavior and never opens a duplicate WORKER_METRICS_PORT.
    const combinedPort = await freePort();
    const unusedWorkerMetricsPort = await freePort();
    const combined = launch('index.js', {
      APP_PROCESS_ROLE: 'combined',
      PORT: String(combinedPort),
      WORKER_TASKS: 'emailRetryQueue',
      WORKER_METRICS_HOST: '127.0.0.1',
      WORKER_METRICS_PORT: String(unusedWorkerMetricsPort)
    });
    await eventually(
      async () => {
        if (combined.exitCode !== null) {
          throw Object.assign(
            new Error(`combined exited (${combined.exitCode}): ${combined.output()}`),
            { fatal: true }
          );
        }
        return (await fetch(`http://127.0.0.1:${combinedPort}/`)).status === 200;
      },
      'combined HTTP listener',
      60000
    );
    await assert.rejects(
      fetch(`http://127.0.0.1:${unusedWorkerMetricsPort}/metrics`, {
        headers: { Authorization: `Bearer ${scrapeToken}` }
      })
    );
    const combinedAuth = await fetch(`http://127.0.0.1:${combinedPort}/metrics`, {
      headers: { Authorization: `Bearer ${scrapeToken}` }
    });
    assert.equal(combinedAuth.status, 200);
    assert.equal(combinedAuth.headers.get('cache-control'), 'no-store');
    const combinedBody = await combinedAuth.text();
    assert.equal(metricValue(combinedBody, 'dpa_ai_usage_write_failures_total', 'intent'), 0);
    assert.equal(await stopChild(combined, true), 0);

    // 2. Concurrent API-only + Worker-only + Compatibility Weekly Reports processes.
    const apiPort = await freePort();
    const apiIgnoredWorkerPort = await freePort();
    const workerMetricsPort = await freePort();
    const weeklyMetricsPort = await freePort();

    const api = launch('index.js', {
      APP_PROCESS_ROLE: 'api',
      PORT: String(apiPort),
      WORKER_METRICS_PORT: String(apiIgnoredWorkerPort)
    });
    const worker = launch('index.js', {
      APP_PROCESS_ROLE: 'worker',
      PORT: String(await freePort()),
      WORKER_TASKS: 'emailRetryQueue',
      WORKER_METRICS_HOST: '127.0.0.1',
      WORKER_METRICS_PORT: String(workerMetricsPort)
    });
    const weekly = launch('src/modules/weekly-reports/workers/weeklyReports.js', {
      WORKER_METRICS_HOST: '127.0.0.1',
      WORKER_METRICS_PORT: String(weeklyMetricsPort)
    });

    await eventually(
      async () => {
        if (api.exitCode !== null) {
          throw Object.assign(new Error(`api exited (${api.exitCode}): ${api.output()}`), {
            fatal: true
          });
        }
        return (await fetch(`http://127.0.0.1:${apiPort}/`)).status === 200;
      },
      'api-only listener',
      60000
    );
    await assert.rejects(fetch(`http://127.0.0.1:${apiIgnoredWorkerPort}/metrics`));

    await eventually(
      async () => {
        if (worker.exitCode !== null) {
          throw Object.assign(new Error(`worker exited (${worker.exitCode}): ${worker.output()}`), {
            fatal: true
          });
        }
        return (
          (
            await fetch(`http://127.0.0.1:${workerMetricsPort}/metrics`, {
              headers: { Authorization: `Bearer ${scrapeToken}` }
            })
          ).status === 200
        );
      },
      'worker-only metrics listener',
      60000
    );
    await eventually(
      async () => {
        if (weekly.exitCode !== null) {
          throw Object.assign(new Error(`weekly exited (${weekly.exitCode}): ${weekly.output()}`), {
            fatal: true
          });
        }
        return (
          (
            await fetch(`http://127.0.0.1:${weeklyMetricsPort}/metrics`, {
              headers: { Authorization: `Bearer ${scrapeToken}` }
            })
          ).status === 200
        );
      },
      'weeklyReports metrics listener',
      60000
    );

    // Confirm worker leases are active and preserved alongside metrics listeners.
    await eventually(async () => {
      const progress = await readWorkerProgress([
        'emailRetryQueue',
        'weeklyReport',
        'weeklyReportDelivery'
      ]);
      return ['emailRetryQueue', 'weeklyReport', 'weeklyReportDelivery'].every(
        (key) => progress.get(key)?.current
      );
    }, 'worker and weeklyReports leases active');

    // Verify unauthorized scrapes & non-metrics application routes fail closed on worker processes.
    for (const port of [workerMetricsPort, weeklyMetricsPort]) {
      const base = `http://127.0.0.1:${port}`;
      assert.equal((await fetch(`${base}/metrics`)).status, 404);
      assert.equal((await fetch(`${base}/metrics?token=${scrapeToken}`)).status, 404);
      assert.equal(
        (
          await fetch(`${base}/metrics`, {
            headers: { Authorization: `Bearer ${randomBytes(32).toString('hex')}` }
          })
        ).status,
        404
      );
      assert.equal(
        (
          await fetch(`${base}/metrics`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${scrapeToken}` }
          })
        ).status,
        404
      );
      for (const apiPath of ['/', '/api/auth/login', '/api/super-admin/health']) {
        const res = await fetch(`${base}${apiPath}`, {
          headers: { Authorization: `Bearer ${scrapeToken}` }
        });
        assert.equal(res.status, 404, `Worker must not expose ${apiPath}`);
      }
    }

    // Trigger controlled AI write failures inside worker-only and weeklyReports independently.
    worker.send({ op: 'trigger-ai-write-failures', includeRecovery: true });
    weekly.send({ op: 'trigger-ai-write-failures', includeRecovery: false });
    await eventually(
      () => worker.messages.some((msg) => msg.type === 'ai-failures-triggered'),
      'worker AI write failures triggered'
    );
    await eventually(
      () => weekly.messages.some((msg) => msg.type === 'ai-failures-triggered'),
      'weekly AI write failures triggered'
    );

    const scrapeMetrics = async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}/metrics`, {
        headers: { Authorization: `Bearer ${scrapeToken}` }
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      return res.text();
    };

    const apiMetricsText = await scrapeMetrics(apiPort);
    const workerMetricsText = await scrapeMetrics(workerMetricsPort);
    const weeklyMetricsText = await scrapeMetrics(weeklyMetricsPort);

    // Independent process collection: API remains 0, worker has intent=1/outcome=1/recovery=1, weekly has intent=1/outcome=1/recovery=0.
    assert.equal(metricValue(apiMetricsText, 'dpa_ai_usage_write_failures_total', 'intent'), 0);
    assert.equal(metricValue(apiMetricsText, 'dpa_ai_usage_write_failures_total', 'outcome'), 0);
    assert.equal(metricValue(apiMetricsText, 'dpa_ai_usage_write_failures_total', 'recovery'), 0);

    assert.equal(metricValue(workerMetricsText, 'dpa_ai_usage_write_failures_total', 'intent'), 1);
    assert.equal(metricValue(workerMetricsText, 'dpa_ai_usage_write_failures_total', 'outcome'), 1);
    assert.equal(
      metricValue(workerMetricsText, 'dpa_ai_usage_write_failures_total', 'recovery'),
      1
    );

    assert.equal(metricValue(weeklyMetricsText, 'dpa_ai_usage_write_failures_total', 'intent'), 1);
    assert.equal(metricValue(weeklyMetricsText, 'dpa_ai_usage_write_failures_total', 'outcome'), 1);
    assert.equal(
      metricValue(weeklyMetricsText, 'dpa_ai_usage_write_failures_total', 'recovery'),
      0
    );

    // Verify alert rule compatibility against prometheus-alerts.yml.
    const alertsYaml = fs.readFileSync(
      path.join(backendRoot, 'observability/prometheus-alerts.yml'),
      'utf8'
    );
    for (const metricName of [
      'dpa_http_request_duration_ms_bucket',
      'dpa_http_errors_total',
      'dpa_http_requests_total'
    ]) {
      assert.ok(alertsYaml.includes(metricName));
      assert.ok(apiMetricsText.includes(metricName));
    }
    assert.ok(alertsYaml.includes('dpa_ai_usage_write_failures_total'));
    assert.ok(workerMetricsText.includes('dpa_ai_usage_write_failures_total{phase="recovery"} 1'));

    // 3. Port conflict test: worker fails startup cleanly if WORKER_METRICS_PORT is already occupied.
    const blocker = net.createServer().listen(0, '127.0.0.1');
    await once(blocker, 'listening');
    const occupiedPort = blocker.address().port;
    try {
      const conflicted = launch(
        'index.js',
        {
          APP_PROCESS_ROLE: 'worker',
          WORKER_TASKS: 'emailRetryQueue',
          WORKER_METRICS_HOST: '127.0.0.1',
          WORKER_METRICS_PORT: String(occupiedPort)
        },
        { ipc: false }
      );
      const [exitCode] = await once(conflicted, 'exit');
      assert.notEqual(exitCode, 0, 'Worker must exit non-zero on metrics port conflict');
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }

    // 4. Graceful shutdown drains leases, closes metrics listeners, and rejects subsequent scrapes.
    assert.equal(await stopChild(worker, true), 0);
    assert.equal(await stopChild(weekly, true), 0);
    assert.equal(await stopChild(api, true), 0);
    await assert.rejects(fetch(`http://127.0.0.1:${workerMetricsPort}/metrics`));
    await assert.rejects(fetch(`http://127.0.0.1:${weeklyMetricsPort}/metrics`));
    const finalProgress = await readWorkerProgress([
      'emailRetryQueue',
      'weeklyReport',
      'weeklyReportDelivery'
    ]);
    assert.ok(
      ['emailRetryQueue', 'weeklyReport', 'weeklyReportDelivery'].every(
        (key) => finalProgress.get(key)?.stopped === true
      )
    );
  }
);
