const assert = require('node:assert/strict');
const test = require('node:test');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const mongoose = require('mongoose');
const { createClient } = require('redis');
const { startMongo } = require('../fixtures/disposableRequestMongo');

async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolveClose) => listener.close(resolveClose));
  return port;
}

async function eventually(probe, label, timeout = 25000) {
  const until = Date.now() + timeout;
  let last;
  do {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error.code || error.name;
    }
    await delay(150);
  } while (Date.now() < until);
  throw Error('Timed out: ' + label + (last ? ' (' + last + ')' : ''));
}

function redisFixture(port) {
  const password = randomBytes(24).toString('hex');
  const url = 'redis://default:' + password + '@127.0.0.1:' + port;
  let child;
  return {
    url,
    async start() {
      const windows = process.platform === 'win32';
      child = spawn(
        windows ? 'wsl.exe' : 'redis-server',
        windows ? ['--exec', 'redis-server', '-'] : ['-'],
        { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] }
      );
      let startupError;
      child.once('error', (error) => {
        startupError = error;
      });
      child.stdin.on('error', () => {});
      child.stdin.end(
        'bind 127.0.0.1\nport ' + port + '\nsave ""\nappendonly no\nrequirepass ' + password + '\n'
      );
      await eventually(
        async () => {
          if (startupError || child.exitCode != null) return false;
          const client = createClient({
            url,
            socket: { reconnectStrategy: false, connectTimeout: 500 }
          });
          client.on('error', () => {});
          try {
            await client.connect();
            return (await client.ping()) === 'PONG';
          } finally {
            if (client.isOpen) await client.disconnect();
          }
        },
        'disposable Redis ready',
        10000
      );
    },
    async stop() {
      if (!child?.pid || child.exitCode != null) return;
      const exited = once(child, 'exit');
      const client = createClient({
        url,
        socket: { reconnectStrategy: false, connectTimeout: 500 }
      });
      client.on('error', () => {});
      try {
        await client.connect();
        await client.sendCommand(['SHUTDOWN', 'NOSAVE']).catch(() => {});
      } catch {
        child.kill();
      } finally {
        if (client.isOpen) await client.disconnect();
      }
      await exited;
    }
  };
}

async function verifyHealthBrowser(build, apiOrigin, operator, sign) {
  const express = require('express');
  const assets = resolve(build, 'browser');
  const app = express();
  app.use('/api', async (req, res) => {
    const upstream = await fetch(apiOrigin + req.originalUrl, {
      headers: req.headers.authorization ? { Authorization: req.headers.authorization } : {},
      signal: AbortSignal.timeout(12000)
    });
    res
      .status(upstream.status)
      .type('application/json')
      .send(await upstream.text());
  });
  app.use(express.static(assets));
  app.use((_req, res) => {
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
    );
    res.sendFile(resolve(assets, 'index.html'));
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { startBrowser } = require('../fixtures/disposableBrowser');
  let browser;
  try {
    browser = await startBrowser();
    const session = { _id: operator._id, name: operator.name, role: operator.role };
    const page = await browser.page({
      init: `if (location.origin === ${JSON.stringify(origin)}) {
        globalThis.__DEVINSIGHT_API_ORIGIN__ = location.origin;
        localStorage.setItem('token', ${JSON.stringify(sign(operator))});
        localStorage.setItem('user', ${JSON.stringify(JSON.stringify(session))});
        localStorage.setItem('loginExpiry', String(Date.now() + 600000));
      }`
    });
    try {
      await page.navigate(origin + '/super-admin/health');
      await page.wait(
        `[...document.querySelectorAll('app-sa-system-health tr')].some(row =>
        row.textContent.includes('Email Retry Queue Worker') && row.textContent.includes('Idle') &&
        row.textContent.includes('No due work')) &&
        [...document.querySelectorAll('app-sa-system-health th')].some(th =>
          th.textContent.trim() === 'Last Success')`,
        'live remote worker health at the Angular route'
      );
    } catch (error) {
      const state = await page.evaluate(`({
        route: location.pathname,
        loaded: Boolean(document.querySelector('app-sa-system-health')),
        hasHealthTable: document.body.textContent.includes('Oldest Due Work'),
        emailRow: [...document.querySelectorAll('tr')].some(row =>
          row.textContent.includes('Email Retry Queue Worker'))
      })`);
      throw Error(error.message + ': ' + JSON.stringify(state), { cause: error });
    } finally {
      await page.close();
    }
  } finally {
    await browser?.stop();
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

test('graceful drain retains its lease and releases it after the active cycle', async (t) => {
  const mongo = await startMongo({ replicaSet: 'e2-drain' });
  t.after(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });
  await mongoose.connect(mongo.uri);
  const { readWorkerProgress, startWorkerRuntime } = require('../../core/workers/workerRuntime');
  const key = 'fixtureDrain';
  const options = { heartbeatMs: 350, leaseMs: 6000 };
  const read = async () => (await readWorkerProgress([key])).get(key);
  const gate = Promise.withResolvers();
  let standbyStarts = 0;
  const owner = startWorkerRuntime(
    [{ key, enabled: () => true, start: ({ run }) => void run(() => gate.promise), stop() {} }],
    options
  );
  let standby;
  try {
    const active = await eventually(async () => {
      const row = await read();
      return row?.active && row.current && row;
    }, 'active cycle owns a current lease');
    const drained = owner.stop();
    standby = startWorkerRuntime(
      [{ key, enabled: () => true, start: () => standbyStarts++, stop() {} }],
      options
    );
    await eventually(async () => {
      const row = await read();
      return row?.current && row.active && +row.heartbeatAt > +active.leaseUntil;
    }, 'owner renewed past the initial lease while draining');
    assert.equal(standbyStarts, 0);
    gate.resolve();
    await drained;
    await eventually(() => standbyStarts === 1, 'standby acquired the released lease');
    assert.equal((await read()).active, false);
    assert.ok((await read()).lastSuccessAt);
  } finally {
    gate.resolve();
    await Promise.allSettled([owner.stop(), standby?.stop()]);
  }
});

test(
  'runtime ownership, live remote worker health and durable recovery',
  { timeout: 240000 },
  async (t) => {
    const fresh = process.env.DPA_E2_FRESH === '1';
    const mongo = await startMongo({ replicaSet: fresh ? 'e2-runtime-fresh' : 'e2-runtime' });
    const redis = redisFixture(await freePort());
    const children = new Set();
    const evidence = { fresh };
    const root = resolve(__dirname, '../../..');
    const secret = randomBytes(32).toString('hex');
    const events = [];
    const env = {
      ...Object.fromEntries(
        ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR']
          .filter((key) => process.env[key])
          .map((key) => [key, process.env[key]])
      ),
      DPA_E2_FIXTURE: '1',
      ...(fresh && { DPA_E2_DEFAULT_LEASE: '1' }),
      NODE_ENV: 'development',
      OTEL_SDK_DISABLED: 'true',
      MONGODB_URI: mongo.uri,
      REDIS_URL: redis.url,
      JWT_SECRET: secret,
      SENDGRID_API_KEY: 'SG.fixture-only',
      SENDGRID_FROM_EMAIL: 'sender@fixture.invalid',
      EMAIL_RETRY_INTERVAL_MS: '5000',
      NOTIFICATION_RETENTION_ENABLED: 'true',
      NOTIFICATION_RETENTION_POLICY_APPROVED: 'true',
      NOTIFICATION_RETENTION_WORKER_ENABLED: 'true',
      NOTIFICATION_RETENTION_READ_DAYS: '1',
      NOTIFICATION_RETENTION_UNREAD_DAYS: '1',
      COURSES_MAINTENANCE_ENABLED: 'false',
      NEWS_INGESTION_ENABLED: 'false',
      WEEKLY_REPORT_SCHEDULER_ENABLED: 'true',
      WEEKLY_REPORT_DRY_RUN: 'true',
      WEEKLY_REPORT_CRON: '*/2 * * * * *',
      INTERVIEW_QUESTION_INGEST_CRON: fresh ? '*/12 * * * * *' : '*/2 * * * * *',
      INTERVIEW_QUESTION_MAINTENANCE_CRON: fresh
        ? '6,18,30,42,54 * * * * *'
        : '1,5,9,13,17,21,25,29,33,37,41,45,49,53,57 * * * * *',
      INTERVIEW_QUESTION_INGEST_TOPICS: 'javascript'
    };
    process.env.JWT_SECRET = secret;
    require('dotenv').config = () => ({ parsed: {} });
    const { isRedisConfigured } = require('../../core/cache/redisCacheService');
    const previousRedis = process.env.REDIS_URL;
    const previousToken = process.env.UPSTASH_REDIS_TOKEN;
    delete process.env.REDIS_URL;
    process.env.UPSTASH_REDIS_TOKEN = 'fixture-check-no-connect';
    assert.equal(isRedisConfigured(), true);
    if (previousRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedis;
    if (previousToken === undefined) delete process.env.UPSTASH_REDIS_TOKEN;
    else process.env.UPSTASH_REDIS_TOKEN = previousToken;

    function launch(mode, port, tasks, entry = 'index.js', overrides = {}) {
      const child = spawn(
        process.execPath,
        [
          '--require',
          resolve(__dirname, '../fixtures/platformWorkerRuntimePreload.cjs'),
          resolve(root, entry)
        ],
        {
          env: {
            ...env,
            APP_PROCESS_ROLE: mode,
            PORT: String(port),
            ...(tasks && { WORKER_TASKS: tasks }),
            ...overrides
          },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc']
        }
      );
      children.add(child);
      child.on('message', (event) => events.push({ ...event, pid: child.pid }));
      let tail = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
          tail = (tail + chunk.toString()).slice(-1600);
        });
      }
      child.diagnostic = () => tail;
      return child;
    }
    async function stopChild(child, graceful = true) {
      if (child.exitCode != null || child.signalCode != null) return;
      const exited = once(child, 'exit');
      if (graceful && child.connected) child.send('drain');
      else child.kill('SIGKILL');
      const limit = setTimeout(() => child.kill('SIGKILL'), 17000);
      try {
        const [status] = await exited;
        if (graceful) assert.equal(status, 0);
      } finally {
        clearTimeout(limit);
      }
    }
    t.after(async () => {
      await Promise.allSettled([...children].map((child) => stopChild(child, false)));
      await redis.stop();
      await mongoose.disconnect();
      evidence.cleanup = await mongo.stop();
      console.log('E2_EVIDENCE ' + JSON.stringify(evidence));
    });
    await redis.start();
    await mongoose.connect(mongo.uri);
    const Coordination = require('../../modules/interview-prep/models/interviewCoordination');
    const User = require('../../modules/auth/models/user');
    const Org = require('../../modules/admin/models/organization');
    const Notification = require('../../modules/notifications/models/notification');
    const Invitation = require('../../modules/admin/models/invitation');
    const Job = require('../../core/messaging/models/emailDeliveryJob');
    const Integration = require('../../modules/integrations/models/integrationConnection');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { readWorkerProgress } = require('../../core/workers/workerRuntime');
    for (const Model of [User, Org, Invitation, Notification, Job, Integration, Settings])
      await Model.init();
    await Settings.create({ scope: 'global' });
    await require('../../modules/integrations/services/integrationMongoGovernanceService').initialize();
    const actor = (name, role) =>
      User.create({
        name,
        role,
        email: name + '@fixture.invalid',
        providers: ['github'],
        isVerified: true
      });
    const ops = await actor('operator', 'super_admin');
    const owner = await actor('owner', 'admin');
    const developer = await actor('developer', 'developer');
    const org = await Org.create({
      name: 'Runtime fixture',
      slug: 'runtime-fixture',
      ownerId: owner._id,
      createdBy: owner._id
    });
    const notification = (title, security) =>
      Notification.create({
        userId: developer._id,
        type: 'info',
        title,
        message: title,
        security,
        isRead: true,
        createdAt: new Date(Date.now() - 3 * 86400000)
      });
    const expired = await notification('expired', false);
    const retained = await notification('kept-security', true);
    const connection = await Integration.create({
      userId: developer._id,
      provider: 'github',
      status: 'connected',
      externalUsername: 'fixture',
      nextSyncAt: new Date(Date.now() - 60000)
    });
    const invite = async (kind, maxAttempts = 5) => {
      const email = kind + '@fixture.invalid';
      const row = await Invitation.create({
        organizationId: org._id,
        role: 'member',
        email,
        token: randomBytes(24).toString('hex'),
        invitedBy: owner._id,
        expiresAt: new Date(Date.now() + 86400000)
      });
      await Job.create({
        invitationId: row._id,
        to: email,
        maxAttempts,
        payload: { organizationId: org._id, actorId: owner._id, role: 'member' },
        nextAttemptAt: new Date(Date.now() - 120000)
      });
      return row._id;
    };
    const initial = await invite('initial');
    const exhausted = await invite('exhausted', 1);
    const findJob = (id) => Job.findOne({ invitationId: id }).lean();
    const apiPort = await freePort();
    const workerPort = await freePort();
    const api = launch('api', apiPort);
    const origin = 'http://127.0.0.1:' + apiPort;
    const request = (route, actor) =>
      fetch(origin + route, {
        headers: actor ? { Authorization: 'Bearer ' + sign(actor) } : {},
        signal: AbortSignal.timeout(12000)
      });
    async function health() {
      const res = await request('/api/super-admin/health', ops);
      assert.equal(res.status, 200);
      return res.json();
    }
    const workerHealth = async (key) => (await health()).workers.find((item) => item.key === key);
    const sampleApi = async () => {
      const samples = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const start = performance.now();
          const res = await request('/api/notifications?limit=1', developer);
          assert.equal(res.status, 200);
          await res.json();
          return Math.round(performance.now() - start);
        })
      );
      return samples.sort((a, b) => a - b);
    };

    try {
      await eventually(async () => (await request('/')).ok, 'API-only listener', 55000);
      await eventually(
        async () => (await request('/api/super-admin/health', ops)).ok,
        'API controls ready',
        30000
      );
      assert.equal((await request('/api/super-admin/health')).status, 401);
      const initialHealth = await workerHealth('emailRetryQueue');
      assert.equal(initialHealth.status, 'unavailable');
      assert.equal((await workerHealth('courseCatalogMaintenance')).status, 'disabled');
      assert.equal(
        await Coordination.countDocuments({ _id: /^platform-worker:/ }),
        0,
        'API process must not create scheduler ownership records'
      );
      assert.ok(initialHealth.oldestDueAgeMs >= 120000);
      assert.equal((await health()).cache.status, 'healthy');
      assert.equal((await findJob(initial)).status, 'pending');
      assert.equal((await Notification.exists({ _id: expired._id })) != null, true);
      for (let i = 0; i < 2; i++) {
        const warm = await request('/api/notifications?limit=1', developer);
        assert.equal(warm.status, 200);
        await warm.arrayBuffer();
      }
      evidence.apiOnly = {
        workerStatus: initialHealth.status,
        oldestDueAgeMs: initialHealth.oldestDueAgeMs,
        beforeApiMs: await sampleApi()
      };

      const tasks = [
        'emailRetryQueue',
        'notificationRetention',
        'integrationSync',
        'jobSourceSync',
        'weeklyReport',
        'weeklyReportDelivery',
        'interviewQuestionIngestion',
        'interviewQuestionMaintenance'
      ].join(',');
      const primary = launch('worker', workerPort, tasks);
      const standby = launch('worker', await freePort(), tasks);
      evidence.apiOnly.duringWorkerStartupApiMs = await sampleApi();
      if (fresh) {
        await eventually(
          async () => (await workerHealth('interviewQuestionIngestion')).status === 'degraded',
          'remote health shows the controlled failed interview cycle',
          50000
        );
        evidence.observedDegraded = true;
      }
      await eventually(
        async () => (await findJob(initial)).status === 'sent',
        'committed invitation delivery'
      );
      await eventually(
        async () => (await findJob(exhausted)).status === 'failed',
        'bounded retry exhaustion'
      );
      await eventually(
        async () => !(await Notification.exists({ _id: expired._id })),
        'retention catch-up'
      );
      await eventually(
        async () => (await Integration.findById(connection._id)).lastSyncedAt,
        'integration catch-up'
      );
      assert.ok(await Notification.exists({ _id: retained._id }));
      await eventually(
        async () => {
          const rows = await readWorkerProgress(tasks.split(','));
          return tasks.split(',').every((key) => rows.get(key)?.lastSuccessAt);
        },
        'assigned worker progress',
        fresh ? 55000 : 25000
      );
      await assert.rejects(
        fetch('http://127.0.0.1:' + workerPort, { signal: AbortSignal.timeout(1500) })
      );
      assert.equal(events.filter(({ kind }) => kind === 'initial').length, 1);
      assert.equal(events.filter(({ kind }) => kind === 'exhausted').length, 1);
      assert.equal(events.filter(({ type }) => type === 'integrationProvider').length, 1);
      assert.equal(events.filter(({ type }) => type === 'jobSourceProvider').length, 1);
      const verified = await workerHealth('emailRetryQueue');
      assert.equal(verified.status, 'idle');
      assert.equal(verified.backlogVerified, true);
      assert.equal(verified.oldestDueAt, null);
      evidence.assigned = tasks.split(',');
      evidence.remoteHeartbeat = {
        status: verified.status,
        source: verified.source,
        lastSuccess: Boolean(verified.lastSuccessAt)
      };
      const browserBuild = process.env.DPA_E2_BROWSER_BUILD;
      if (browserBuild) {
        await t.test('built System Health page renders shared worker state', async () => {
          await verifyHealthBrowser(browserBuild, origin, ops, sign);
          evidence.browser = true;
        });
      }

      const courseSlot = Math.floor(Date.now() / 3600000) * 3600000;
      await Coordination.create({
        _id: 'platform-worker:v1:courseCatalogMaintenance',
        expiresAt: new Date(Date.now() + 86400000),
        value: {
          active: true,
          activeSlot: courseSlot,
          leaseUntil: new Date(0)
        }
      });
      const scheduled = 'newsIngestion,courseCatalogMaintenance,courseGapDiscovery';
      const auxiliary = launch('worker', await freePort(), scheduled, 'index.js', {
        NEWS_INGESTION_ENABLED: 'true',
        COURSES_MAINTENANCE_ENABLED: 'true'
      });
      await eventually(async () => {
        const rows = await readWorkerProgress(scheduled.split(','));
        return scheduled.split(',').every((key) => rows.get(key)?.lastSuccessAt);
      }, 'news and course schedules complete in a remote worker');
      assert.ok(events.some(({ type }) => type === 'newsPoolRefresh'));
      assert.ok(events.some(({ type }) => type === 'courseHead'));
      assert.ok(events.some(({ type }) => type === 'courseAcquisition'));
      assert.equal((await workerHealth('courseCatalogMaintenance')).status, 'idle');
      const courseRun = await Coordination.findById('platform-worker:v1:courseCatalogMaintenance');
      assert.equal(courseRun.value.lastCompletedSlot, courseSlot);
      evidence.additionalAssigned = scheduled.split(',');
      await stopChild(auxiliary);

      // Identify the actual lease owner using the provider acknowledgement observed
      // over IPC. Stop the non-owner so the API can observe the stale state first.
      const ownerPid = events.find(({ kind }) => kind === 'initial').pid;
      const leader = [primary, standby].find((child) => child.pid === ownerPid);
      const other = leader === primary ? standby : primary;
      await stopChild(other);
      const held = await invite('held');
      await eventually(
        () => events.some(({ kind }) => kind === 'held'),
        'provider handoff before crash'
      );
      const running = await workerHealth('emailRetryQueue');
      assert.equal(running.status, 'running');
      const killedAt = Date.now();
      await stopChild(leader, false);
      await eventually(
        async () => (await workerHealth('emailRetryQueue')).status === 'stale',
        'stale remote heartbeat',
        fresh ? 55000 : 25000
      );
      const staleAfterMs = Date.now() - killedAt;
      // Advance the existing E1 delivery lease in this disposable fixture only.
      await Job.updateOne({ invitationId: held }, { $set: { nextAttemptAt: new Date(0) } });
      const queued = await invite('takeover');
      const replacement = launch('worker', await freePort(), 'emailRetryQueue');
      await eventually(
        async () => (await findJob(queued)).status === 'sent',
        'replacement consumed due backlog'
      );
      await eventually(
        async () => (await findJob(held)).status === 'failed',
        'E1 post-handoff quarantine'
      );
      const recoveredAfterMs = Date.now() - killedAt;
      assert.match((await findJob(held)).lastError, /outcome unknown/);
      assert.equal(events.filter(({ kind }) => kind === 'held').length, 1);
      const draining = await invite('draining');
      await eventually(
        () => events.some(({ kind }) => kind === 'draining'),
        'active provider call before drain'
      );
      const drainedAt = Date.now();
      await stopChild(replacement);
      assert.equal((await findJob(draining)).status, 'sent');
      const stopped = await workerHealth('emailRetryQueue');
      assert.equal(stopped.status, 'unavailable');
      evidence.recovery = {
        staleAfterMs,
        recoveredAfterMs,
        heldProviderCalls: 1,
        activeDeliveryDrainMs: Date.now() - drainedAt,
        afterGracefulStop: stopped.status,
        leaseFixtureMs: fresh ? 45000 : 3500
      };

      await redis.stop();
      await eventually(
        async () => ['unavailable', 'degraded'].includes((await health()).cache.status),
        'Redis outage visible'
      );
      await redis.start();
      await eventually(
        async () => (await health()).cache.status === 'healthy',
        'Redis reconnect visible',
        30000
      );
      evidence.redis = { healthy: true, outage: true, recovery: true };

      const combinedPort = await freePort();
      const combined = launch('combined', combinedPort, 'emailRetryQueue');
      const combinedId = await invite('combined');
      await eventually(
        async () => (await fetch('http://127.0.0.1:' + combinedPort)).ok,
        'combined listener'
      );
      await eventually(
        async () => (await findJob(combinedId)).status === 'sent',
        'combined scheduler'
      );
      await stopChild(combined);
      evidence.combined = true;

      const legacy = launch(
        'worker',
        await freePort(),
        undefined,
        'src/modules/weekly-reports/workers/weeklyReports.js'
      );
      await eventually(async () => {
        const rows = await readWorkerProgress(['weeklyReport', 'weeklyReportDelivery']);
        return (
          [...rows.values()].length === 2 &&
          [...rows.values()].every((row) => !row.stopped && row.lastSuccessAt)
        );
      }, 'compatibility entry owns weekly workers');
      await stopChild(legacy);
      evidence.legacyWeekly = true;

      await stopChild(api);
    } catch (error) {
      const states = [...children].map((child) => child.diagnostic());
      throw Error(error.message + '\n' + states.join('\n'), { cause: error });
    }
  }
);
