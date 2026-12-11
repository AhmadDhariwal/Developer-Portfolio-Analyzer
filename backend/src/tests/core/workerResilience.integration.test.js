const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const os = require('node:os');
const { resolve } = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');
const { latestDueSlot } = require('../../modules/weekly-reports/services/weeklyReportDueSlot');

const fresh = process.env.DPA_E21_FRESH === '1';
const preload = resolve(__dirname, '../fixtures/platformWorkerResilienceProcess.cjs');
const entry = resolve(__dirname, '../../../index.js');

test('weekly catch-up selects the latest eligible slot within the configured period', () => {
  const week = new Date('2026-01-04T19:00:00Z');
  const zone = 'Asia/Karachi';
  const monday = '0 8 * * 1';
  assert.equal(latestDueSlot(monday, zone, week, new Date('2026-01-05T02:59:59Z')), null);
  assert.equal(
    latestDueSlot(monday, zone, week, new Date('2026-01-06T17:32:00Z')),
    Date.parse('2026-01-05T03:00:00Z')
  );
  assert.equal(
    latestDueSlot('5,10 * * * * *', zone, week, new Date('2026-01-05T03:27:08Z')),
    Date.parse('2026-01-05T03:27:05Z')
  );
});
const waitFor = async (label, probe, timeout = 30000) => {
  const until = performance.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(150);
  } while (performance.now() < until);
  throw Error('Timed out waiting for ' + label);
};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

async function fixture(t, label) {
  const mongo = await startMongo({ replicaSet: 'e21-' + label + (fresh ? '-fresh' : '') });
  const children = new Set();
  const env = {
    ...Object.fromEntries(
      ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR'].map((key) => [key, process.env[key] || ''])
    ),
    NODE_ENV: 'development',
    OTEL_SDK_DISABLED: 'true',
    DPA_E21_FIXTURE: '1',
    DPA_E2_FIXTURE: '1',
    ...(fresh && { DPA_E2_DEFAULT_LEASE: '1' }),
    JWT_SECRET: randomBytes(32).toString('hex'),
    MONGODB_URI: mongo.uri,
    EMAIL_RETRY_INTERVAL_MS: '5000',
    WEEKLY_REPORT_SCHEDULER_ENABLED: 'true',
    WEEKLY_REPORT_TIMEZONE: 'UTC',
    WEEKLY_REPORT_CRON: '0 0 * * 1',
    WEEKLY_REPORT_BATCH_LIMIT: '1',
    FRONTEND_BASE_URL: 'http://127.0.0.1',
    SENDGRID_API_KEY: 'SG.fixture-only',
    SENDGRID_FROM_EMAIL: 'sender@fixture.invalid'
  };
  const evidence = { label, fresh };
  t.after(async () => {
    await Promise.all(
      [...children].map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      })
    );
    await mongoose.disconnect();
    evidence.cleanup = await mongo.stop();
    console.log('E21_EVIDENCE ' + JSON.stringify(evidence));
  });
  await mongoose.connect(mongo.uri);
  function launch(args, overrides) {
    const child = require('node:child_process').spawn(process.execPath, args, {
      env: { ...env, ...overrides },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });
    children.add(child);
    child.events = [];
    let tail = '';
    child.on('message', (event) => child.events.push(event));
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        tail = (tail + chunk).slice(-1600);
      });
    }
    child.event = (type, where = () => true) => {
      assert.equal(child.exitCode, null, tail);
      return child.events.find((event) => event.type === type && where(event));
    };
    return child;
  }
  async function app(mode, tasks, measure = false) {
    const port = await freePort();
    const process = launch(['--require', preload, entry], {
      APP_PROCESS_ROLE: mode,
      WORKER_TASKS: tasks,
      PORT: String(port),
      ...(measure && { DPA_E21_MEASURE: '1' })
    });
    return { process, origin: 'http://127.0.0.1:' + port };
  }
  return { app, env, evidence, launch };
}

async function drain(child, expected = 0) {
  const exited = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  try {
    child.send('drain');
    const [code] = await exited;
    assert.equal(code, expected);
  } finally {
    clearTimeout(timer);
  }
}

async function mongoProxy(targetPort) {
  const connections = new Set();
  let interrupted = false;
  const server = net.createServer((client) => {
    if (interrupted) return client.destroy();
    const upstream = net.connect(targetPort, '127.0.0.1');
    connections.add(client);
    client.on('error', () => {});
    upstream.on('error', () => client.destroy());
    client.on('close', () => {
      connections.delete(client);
      upstream.destroy();
    });
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  const port = await listen(server);
  return {
    port,
    interrupt() {
      interrupted = true;
      for (const connection of connections) connection.destroy();
    },
    restore() {
      interrupted = false;
    },
    close() {
      interrupted = true;
      for (const connection of connections) connection.destroy();
      return new Promise((done) => server.close(done));
    }
  };
}

test(
  'paused owner cannot continue or overwrite a successor after Mongo socket loss',
  { timeout: 90000 },
  async (t) => {
    const { env, launch, evidence } = await fixture(t, 'pause');
    const target = new URL(env.MONGODB_URI);
    const proxy = await mongoProxy(Number(target.port));
    t.after(() => proxy.close());
    target.port = proxy.port;
    target.searchParams.set('directConnection', 'true');
    const old = launch([preload, 'paused'], { MONGODB_URI: target.href });
    const { readWorkerProgress } = require('../../core/workers/workerRuntime');
    const key = 'fixtureResilience';
    const read = async () => (await readWorkerProgress([key])).get(key);
    await waitFor('old process paused inside a cycle', () => old.event('paused'));
    assert.equal((await read()).active, true);
    proxy.interrupt();
    const standby = launch([preload, 'standby']);
    await waitFor('successor taking over expired lease', () => standby.event('successor'));
    assert.equal(standby.event('successor').allowed, true);
    await waitFor('successor writes progress', () => standby.event('settled'));
    const winner = await read();
    proxy.restore();
    const resumed = await waitFor('old process resumes', () => old.event('resumed'));
    assert.equal(resumed.allowed, false);
    await waitFor('stale Mongo progress attempt', () => old.event('settled'));
    const current = await read();
    assert.equal(+current.lastSuccessAt, +winner.lastSuccessAt);
    const Coordination = require('../../modules/interview-prep/models/interviewCoordination');
    assert.equal(
      (await Coordination.findById('platform-worker:v1:' + key)).value.lastCompletedSlot,
      2
    );
    await drain(old);
    await drain(standby);
    Object.assign(evidence, {
      suspendedMs: 14000,
      socketInterrupted: true,
      staleContinuation: false,
      successorSlotPreserved: 2
    });
  }
);

test(
  'expired Course maintenance claim cannot overwrite a replacement audit',
  { timeout: 90000 },
  async (t) => {
    const { launch, evidence } = await fixture(t, 'courses');
    const held = launch([preload, 'course-held']);
    await waitFor('first course audit held after claim', () => held.event('courseProbe'));
    const catalog = mongoose.connection.db.collection('shared_course_catalog');
    const fixtureRow = await catalog.findOne({ _id: 'curated' });
    assert.ok(fixtureRow.courses.length > 0);
    const maintenanceKey = createHash('sha256').update('catalog-maintenance').digest('hex');
    const Governance = require('../../modules/integrations/models/integrationGovernanceState');
    const result = await Governance.collection.updateOne(
      {
        _id: 'courses:v1:lease:' + maintenanceKey,
        'leases.0.token': { $exists: true }
      },
      { $set: { 'leases.0.until': new Date(0) } }
    );
    assert.equal(result.matchedCount, 1);
    const replacement = launch([preload, 'course-replacement']);
    const [replacementExit] = await once(replacement, 'exit');
    assert.equal(replacementExit, 0);
    assert.ok(replacement.events.some((event) => event.type === 'courseResult' && !event.degraded));
    const winner = await catalog.findOne({ _id: 'curated' });
    const audits = Object.values(winner.audits);
    assert.equal(audits.length, 4);
    assert.ok(audits.every(({ status }) => status === 200));
    const exited = once(held, 'exit');
    held.send('release');
    assert.equal((await exited)[0], 0);
    assert.ok(held.events.some((event) => event.type === 'courseResult' && event.degraded));
    assert.deepEqual((await catalog.findOne({ _id: 'curated' })).audits, winner.audits);
    Object.assign(evidence, {
      forcedFixtureDomainExpiry: true,
      successorAuditCount: audits.length,
      staleAuditRejected: true
    });
  }
);

const percentile = (samples, p) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1));
};

const failureReasons = new Map([
  ['Notification controls temporarily unavailable.', 'notification-admission-unavailable'],
  ['Notifications temporarily unavailable.', 'notification-read-unavailable'],
  ['Authentication is temporarily unavailable. Please retry.', 'authentication-unavailable'],
  ['Authentication controls temporarily unavailable.', 'authentication-admission-unavailable'],
  ['Notification request limit reached.', 'notification-rate-limit']
]);

function processStats(child) {
  const index = child.events.length;
  child.send('stats');
  return waitFor(
    'process resource sample',
    () => child.events.slice(index).find((event) => event.type === 'stats'),
    10000
  );
}

async function measure(api, processes, request, backlog) {
  const stats = () => Promise.all(processes.map(processStats));
  const start = await stats();
  const rssPeak = start.map(({ rss }) => rss);
  const samples = [];
  await backlog();
  for (let round = 0; round < 16; round++) {
    await Promise.all(
      Array.from({ length: 6 }, async (_, requestIndex) => {
        const start = performance.now();
        let status = null;
        let reason = null;
        try {
          const res = await request(api, '/api/notifications?limit=1');
          status = res.status;
          if (res.ok) await res.arrayBuffer();
          else {
            const payload = await res.json().catch(() => null);
            reason = failureReasons.get(payload?.message) || 'other-http-error';
          }
        } catch {
          reason = 'request-or-response-transport-error';
        }
        samples[round * 6 + requestIndex] = {
          status,
          reason,
          durationMs: Number((performance.now() - start).toFixed(1))
        };
      })
    );
    if (round % 4 === 0)
      (await stats()).forEach(({ rss }, i) => {
        rssPeak[i] = Math.max(rss, rssPeak[i]);
      });
    await delay(550);
  }
  const end = await stats();
  const cpuMs = end.map(({ cpu }, i) =>
    Math.round((cpu.user + cpu.system - start[i].cpu.user - start[i].cpu.system) / 1000)
  );
  const failures = samples.filter(({ reason }) => reason);
  const latencies = samples.map(({ durationMs }) => durationMs);
  const countChanges = (before, after) =>
    Object.fromEntries(
      Object.entries(after)
        .filter(([key, value]) => value > (before[key] || 0))
        .map(([key, value]) => [key, value - (before[key] || 0)])
    );
  return {
    requests: samples.length,
    errors: failures.length,
    errorStatuses: Object.fromEntries(
      Object.entries(Object.groupBy(failures, ({ status }) => status ?? 'transport')).map(
        ([status, rows]) => [status, rows.length]
      )
    ),
    errorReasons: Object.fromEntries(
      Object.entries(Object.groupBy(failures, ({ reason }) => reason)).map(([reason, rows]) => [
        reason,
        rows.length
      ])
    ),
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    cpuMs,
    activeLoopMs: end.map((row, i) => Math.round(row.activeLoopMs - start[i].activeLoopMs)),
    mongoCommandFailures: end.map((row, i) =>
      countChanges(start[i].mongoFailures, row.mongoFailures)
    ),
    mongoPoolFailures: end.map((row, i) => countChanges(start[i].poolFailures, row.poolFailures)),
    peakRssMiB: rssPeak.map((bytes) => Math.round(bytes / 1048576)),
    samples
  };
}

test(
  'total downtime, forced drain and equivalent HTTP load in both placements',
  { timeout: 240000 },
  async (t) => {
    const { app, env, evidence } = await fixture(t, 'runtime');
    process.env.JWT_SECRET = env.JWT_SECRET;
    require('dotenv').config = () => ({ parsed: {} });
    const User = require('../../modules/auth/models/user');
    const Org = require('../../modules/admin/models/organization');
    const Invitation = require('../../modules/admin/models/invitation');
    const Job = require('../../core/messaging/models/emailDeliveryJob');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const Report = require('../../modules/weekly-reports/models/weeklyReport');
    const WeeklyState = require('../../modules/weekly-reports/models/weeklyReportCoordination');
    const Notification = require('../../modules/notifications/models/notification');
    const Coordination = require('../../modules/interview-prep/models/interviewCoordination');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    for (const Model of [User, Org, Invitation, Job, Settings, Report, WeeklyState, Notification])
      await Model.init();
    await Settings.create({ scope: 'global' });
    const actor = (name, role, weeklyScoreReport = false) =>
      User.create({
        name,
        role,
        email: name + '@fixture.invalid',
        isVerified: true,
        providers: ['github'],
        notifications: { weeklyScoreReport }
      });
    const operator = await actor('operator', 'super_admin');
    const owner = await actor('owner', 'admin');
    const developer = await actor('developer', 'developer', true);
    const org = await Org.create({
      name: 'Fixture',
      slug: 'fixture',
      ownerId: owner._id,
      createdBy: owner._id
    });
    const invitation = async (name) => {
      const to = name + '@fixture.invalid';
      const invite = await Invitation.create({
        email: to,
        token: randomBytes(24).toString('hex'),
        invitedBy: owner._id,
        organizationId: org._id,
        role: 'member',
        expiresAt: new Date(Date.now() + 86400000)
      });
      return Job.create({
        invitationId: invite._id,
        to,
        nextAttemptAt: new Date(Date.now() - 120000),
        payload: { organizationId: org._id, actorId: owner._id, role: 'member' }
      });
    };
    const request = (api, path, user = developer) =>
      fetch(api.origin + path, {
        headers: { Authorization: 'Bearer ' + sign(user) },
        signal: AbortSignal.timeout(12000)
      });
    const listen = (api) =>
      waitFor(
        'API listener',
        async () => {
          try {
            return (await request(api, '/')).ok;
          } catch {
            return false;
          }
        },
        50000
      );
    const health = async (api, key) => {
      const result = await request(api, '/api/super-admin/health', operator);
      assert.equal(result.status, 200);
      return (await result.json()).workers.find((item) => item.key === key);
    };
    const job = (id) => Job.findById(id).lean();
    const tasks = 'emailRetryQueue,weeklyReport,weeklyReportDelivery';
    const queueBeforeStartup = await invitation('before');
    const weeklyCheckpoint = () =>
      WeeklyState.findOne({ _id: /^scheduler-week:/, completed: true });
    assert.equal(await Coordination.countDocuments(), 0);
    const original = await app('worker', tasks);
    await waitFor(
      'committed invitation processed at startup',
      async () => (await job(queueBeforeStartup._id)).status === 'sent'
    );
    await waitFor(
      'weekly checkpoint created without its Monday cron timer firing',
      weeklyCheckpoint,
      45000
    );
    assert.equal(await Report.countDocuments({ userId: developer._id }), 1);
    assert.equal(await Notification.countDocuments({ userId: developer._id }), 1);
    const firstRevision = await Report.findOne({ userId: developer._id });
    const held = await invitation('held');
    await waitFor('invitation handed off before shutdown', () =>
      original.process.event('invitationProvider', ({ kind }) => kind === 'held')
    );
    const stoppingAt = performance.now();
    await drain(original.process, 1);
    const forcedMs = Math.round(performance.now() - stoppingAt);
    assert.ok(forcedMs >= 14500, 'the application shutdown deadline must expire');
    assert.equal((await job(held._id)).status, 'processing');
    const downtimeJob = await invitation('downtime');
    const oldApi = await app('api', '');
    await listen(oldApi);
    await waitFor(
      'remote stale worker after forced exit',
      async () => (await health(oldApi, 'emailRetryQueue')).status === 'stale',
      fresh ? 60000 : 25000
    );
    assert.equal((await job(downtimeJob._id)).status, 'pending');
    // Simulate the passage of the 120-second attempt lease after the real
    // scheduler lease elapsed. Only the disposable invitation is adjusted.
    await Job.updateOne({ _id: held._id }, { $set: { nextAttemptAt: new Date(0) } });
    const recoveryAt = performance.now();
    const next = await app('worker', tasks);
    await waitFor(
      'downtime backlog recovery',
      async () => (await job(downtimeJob._id)).status === 'sent'
    );
    await waitFor(
      'uncertain invitation quarantined',
      async () => (await job(held._id)).status === 'failed'
    );
    assert.match((await job(held._id)).lastError, /outcome unknown/);
    assert.equal(next.process.events.filter(({ kind }) => kind === 'held').length, 0);
    assert.equal(original.process.events.filter(({ kind }) => kind === 'held').length, 1);
    const remote = await waitFor('remote idle worker with progress', async () => {
      const row = await health(oldApi, 'emailRetryQueue');
      return row.status === 'idle' && row.lastSuccessAt && row;
    });
    const afterTakeoverMs = Math.round(performance.now() - recoveryAt);
    assert.equal(remote.source, 'shared');
    assert.equal(remote.oldestDueAt, null);
    assert.equal(await Report.countDocuments({ userId: developer._id }), 1);
    assert.equal(
      (await Report.findById(firstRevision._id)).meta.version,
      firstRevision.meta.version
    );
    const draining = await invitation('draining');
    await waitFor('active graceful-delivery stub', () =>
      next.process.event('invitationProvider', ({ kind }) => kind === 'draining')
    );
    await drain(next.process);
    assert.equal((await job(draining._id)).status, 'sent');
    await drain(oldApi.process);
    evidence.recovery = {
      forcedMs,
      afterTakeoverMs,
      staleObserved: true,
      gracefulDrain: true,
      weeklyCheckpoint: true,
      heldHandoffs: 1,
      remoteStatus: remote.status
    };

    const results = {};
    const order =
      process.env.DPA_E21_SEPARATED_FIRST === '1' || fresh
        ? ['separated', 'combined']
        : ['combined', 'separated'];
    evidence.performanceConfiguration = {
      order,
      redis: 'unconfigured',
      rounds: 16,
      concurrency: 6,
      intervalMs: 550,
      logicalParallelism: os.availableParallelism(),
      totalMemoryMiB: Math.round(os.totalmem() / 1048576)
    };
    evidence.performance = results;
    for (const mode of order) {
      // Each placement gets an equivalent principal and feed, within the
      // Notifications route's real per-owner 120-read limit.
      const reader = await actor('benchmark-' + mode, 'developer');
      await Notification.create({
        userId: reader._id,
        title: 'Fixture notification',
        message: 'Fixture notification',
        type: 'info'
      });
      const readRequest = (api, path) => request(api, path, reader);
      const api = await app(mode === 'combined' ? 'combined' : 'api', 'emailRetryQueue', true);
      const worker = mode === 'separated' ? await app('worker', 'emailRetryQueue', true) : api;
      await listen(api);
      await waitFor(
        'worker idle before the ' + mode + ' sample',
        async () => (await health(api, 'emailRetryQueue')).status === 'idle'
      );
      const warmupStatuses = [];
      for (let i = 0; i < 4; i++) {
        const response = await readRequest(api, '/api/notifications?limit=1');
        warmupStatuses.push(response.status);
        await response.arrayBuffer();
      }
      let queued;
      const startEvent = worker.process.events.length;
      results[mode] = await measure(
        api,
        mode === 'combined' ? [api.process] : [api.process, worker.process],
        readRequest,
        async () => {
          queued = await Promise.all(
            ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((suffix) =>
              invitation('load-' + mode + '-' + suffix)
            )
          );
        }
      );
      results[mode].warmupStatuses = warmupStatuses;
      results[mode].handoffsDuringSample = worker.process.events
        .slice(startEvent)
        .filter(({ kind }) => kind?.startsWith('load-')).length;
      assert.ok(results[mode].handoffsDuringSample > 0);
      await waitFor(
        'benchmark invitation backlog completes',
        async () =>
          (await Job.countDocuments({
            _id: { $in: queued.map(({ _id }) => _id) },
            status: 'sent'
          })) === queued.length
      );
      for (const invite of queued)
        assert.equal(
          worker.process.events.filter(({ kind }) => kind === invite.to.split('@')[0]).length,
          1
        );
      if (mode === 'separated') await drain(worker.process);
      await drain(api.process);
    }
    for (const [mode, result] of Object.entries(results)) {
      assert.deepEqual(result.warmupStatuses, [200, 200, 200, 200], `${mode} warm-up`);
      assert.equal(result.requests, 96, `${mode} sample count`);
      assert.equal(
        result.errors,
        0,
        `${mode} HTTP acceptance: ${JSON.stringify(result.errorReasons)}`
      );
    }
  }
);
