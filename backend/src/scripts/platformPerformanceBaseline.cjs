const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const mongoose = require('mongoose');
const { createClient } = require('redis');
const { startMongo } = require('../tests/fixtures/disposableRequestMongo');
const { compiledAssets, collectBrowserBaseline } = require('./platformBaselineBrowser.cjs');

require('dotenv').config = () => ({ parsed: {} });
for (const key of Object.keys(process.env))
  if (
    /^(?:REDIS_|UPSTASH_|GEMINI_|OPENAI_|GROQ_|ANTHROPIC_|XAI_|OTEL_|AI_|NEWS_|GNEWS_|GITHUB_TOKEN|EMAIL_|SMTP_|SENDGRID_|TWILIO_)/.test(
      key
    )
  )
    delete process.env[key];
Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: randomBytes(32).toString('hex'),
  OPENAI_API_KEY: 'sk-' + randomBytes(24).toString('hex'),
  OPENAI_MODEL: 'fixture-model',
  RECRUITER_SUMMARY_CACHE_TTL_SECONDS: '180'
});
const axios = require('axios');
let providerCalls = 0;
axios.post = async (url) => {
  assert.equal(url, 'https://api.openai.com/v1/chat/completions');
  providerCalls++;
  await delay(5);
  return {
    data: { choices: [{ finish_reason: 'stop', message: { content: '{"fixture":true}' } }] }
  };
};

const User = require('../modules/auth/models/user');
const Organization = require('../modules/admin/models/organization');
const Membership = require('../modules/admin/models/membership');
const Team = require('../modules/admin/models/team');
const Job = require('../modules/recruiter/models/Job');
const Audit = require('../modules/admin/models/auditLog');
const Analysis = require('../modules/skill-gap/models/analysis');
const Match = require('../modules/recruiter/models/RecruiterMatch');
const Notification = require('../modules/notifications/models/notification');
const EmailDeliveryJob = require('../core/messaging/models/emailDeliveryJob');
const Settings = require('../modules/super-admin/models/platformSettings');
const settings = require('../modules/super-admin/services/platformSettingsService');
const redisCache = require('../core/cache/redisCacheService');
const retention = require('../modules/notifications/services/notificationRetentionService');
const emailWorker = require('../core/messaging/emailRetryQueueService');
const ai = require('../core/ai/aiProviderManager');
const metrics = require('../core/observability/metricsService');
const { mountMetricsRouter } = require('../core/observability/metricRoute');
const { sign } = require('../modules/auth/utils/authSessionToken');

const scenarios = [
  ['developer-summary', 'developer', '/api/dashboard/summary'],
  ['recruiter-candidates', 'recruiter', '/api/recruiter-hub/candidates?limit=20'],
  ['recruiter-dashboard', 'recruiter', '/api/recruiter-hub/analytics/dashboard'],
  ['admin-overview', 'admin', '/api/admin-console/overview'],
  ['super-admin-dashboard', 'super_admin', '/api/super-admin/dashboard']
];
const modelList = [
  User,
  Organization,
  Membership,
  Team,
  Job,
  Audit,
  Analysis,
  Match,
  Notification,
  EmailDeliveryJob,
  Settings
];

const round = (value) => Number(value.toFixed(3));
function distribution(times) {
  const sorted = times.toSorted((a, b) => a - b);
  return Object.fromEntries(
    [50, 95, 99].map((p) => [
      'p' + p + 'Ms',
      round(sorted[Math.ceil((sorted.length * p) / 100) - 1])
    ])
  );
}

async function startRedis() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const password = randomBytes(24).toString('hex');
  const windows = process.platform === 'win32';
  const child = spawn(
    windows ? 'wsl.exe' : 'redis-server',
    windows ? ['--exec', 'redis-server', '-'] : ['-'],
    {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    }
  );
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(
    'bind 127.0.0.1\nport ' +
      port +
      '\nprotected-mode yes\nsave ""\nappendonly no\nrequirepass ' +
      password +
      '\n'
  );
  const url = 'redis://default:' + password + '@127.0.0.1:' + port;
  let control;
  const stop = async () => {
    if (control?.isReady) await control.sendCommand(['SHUTDOWN', 'NOSAVE']).catch(() => {});
    if (control?.isOpen) control.destroy();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit').catch(() => {});
      const timer = setTimeout(() => child.kill(), 1500);
      try {
        await exit;
      } finally {
        clearTimeout(timer);
      }
    }
  };
  try {
    for (let attempt = 0; attempt < 35; attempt++) {
      control = createClient({ url, socket: { reconnectStrategy: false, connectTimeout: 250 } });
      control.on('error', () => {});
      try {
        await control.connect();
        assert.equal(await control.ping(), 'PONG');
        return { url, control, stop };
      } catch {
        if (control.isOpen) control.destroy();
        await delay(150);
      }
    }
    throw new Error('Disposable authenticated Redis did not start.');
  } catch (error) {
    await stop();
    throw error;
  }
}

async function seed(tag, scale) {
  const id = () => new mongoose.Types.ObjectId();
  const orgId = id();
  const otherOrg = id();
  const teamId = id();
  const roles = ['developer', 'recruiter', 'admin', 'super_admin'];
  const actors = roles.map((role) => ({
    _id: id(),
    name: tag + ' ' + role,
    email: tag + '-' + role + '@fixture.test',
    role,
    organizationId: role === 'super_admin' ? null : orgId,
    isActive: true,
    isVerified: true,
    isPublic: role === 'developer',
    activeCareerStack: 'Backend',
    sessionRevision: 0
  }));
  const [developer, recruiter, admin] = actors;
  const at = new Date();
  await Organization.create([
    {
      _id: orgId,
      name: tag + ' tenant',
      slug: tag + '-tenant',
      ownerId: admin._id,
      createdBy: admin._id
    },
    {
      _id: otherOrg,
      name: tag + ' comparison',
      slug: tag + '-comparison',
      ownerId: admin._id,
      createdBy: admin._id
    }
  ]);
  await Team.create({
    _id: teamId,
    organizationId: orgId,
    name: 'Platform',
    slug: 'platform',
    createdBy: admin._id
  });
  await User.collection.insertMany(actors);
  await Membership.create([
    { userId: admin._id, organizationId: orgId, role: 'admin', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, role: 'member', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, teamId, role: 'manager', status: 'active' }
  ]);
  const candidates = Array.from({ length: scale }, (_, index) => ({
    _id: id(),
    email: tag + '-candidate-' + index + '@fixture.test',
    name: 'Candidate ' + index,
    role: 'developer',
    organizationId: index % 5 ? orgId : otherOrg,
    isActive: true,
    isPublic: true,
    activeCareerStack: 'Backend',
    activeExperienceLevel: '1-2 years',
    createdAt: at
  }));
  const jobs = Array.from({ length: scale / 4 }, (_, index) => ({
    _id: id(),
    title: 'Engineering role ' + index,
    role: 'Engineer',
    stack: 'Backend',
    organizationId: orgId,
    recruiterId: recruiter._id,
    teamId,
    requiredSkills: ['JavaScript'],
    status: index % 4 ? 'open' : 'closed',
    published: true,
    archivedAt: null,
    createdAt: at,
    updatedAt: at
  }));
  await User.collection.insertMany(candidates);
  await Job.collection.insertMany(jobs);
  await Analysis.collection.insertMany(
    [developer, ...candidates].map((user, index) => ({
      userId: user._id,
      githubScore: 40 + (index % 55),
      readinessScore: 50 + (index % 40),
      createdAt: at,
      updatedAt: at
    }))
  );
  await Audit.collection.insertMany(
    candidates.map((user, index) => ({
      organizationId: orgId,
      teamId,
      actor: recruiter._id,
      action: 'RECRUITER_CANDIDATE_VIEWED',
      method: 'GET',
      route: '/api/recruiter-hub/candidates/:id',
      statusCode: 200,
      timestamp: new Date(+at - index * 1000),
      targetId: user._id
    }))
  );
  return {
    orgId,
    developerId: developer._id,
    inserted: {
      organizations: 2,
      users: actors.length + scale,
      candidates: scale,
      jobs: jobs.length,
      analyses: scale + 1,
      auditRows: scale,
      teams: 1,
      memberships: 3
    },
    identities: Object.fromEntries(
      actors.map(({ _id, name, role, organizationId, ...auth }) => [
        role,
        { token: sign({ _id, ...auth }), user: { _id, name, role, organizationId } }
      ])
    )
  };
}

function fixtureApp(assetRoot) {
  const app = express();
  app.get('/metrics', metrics.metricsHandler);
  app.use(metrics.metricsMiddleware);
  app.use(express.json());
  for (const [mount, moduleName] of [
    ['/api/dashboard', '../modules/dashboard/dashboard.routes'],
    ['/api/profile', '../modules/profile/profile.routes'],
    ['/api/recruiter-hub', '../modules/recruiter/routes/hub/recruiterHubRoutes'],
    ['/api/recruiter', '../modules/recruiter/routes/recruiter.routes'],
    ['/api/admin', '../modules/admin/routes/admin.routes'],
    ['/api/admin-console', '../modules/admin/routes/adminConsole.routes'],
    ['/api/tenant', '../modules/admin/routes/tenant.routes'],
    ['/api/super-admin', '../modules/super-admin/routes/super-admin.routes'],
    ['/api/notifications', '../modules/notifications/notification.routes'],
    ['/api/integrations', '../modules/integrations/integrations.routes']
  ])
    mountMetricsRouter(app, mount, require(moduleName));
  app.use('/api', (_req, res) => res.sendStatus(404));
  if (assetRoot) {
    app.use(express.static(assetRoot));
    app.get('/{*route}', (_req, res) => res.sendFile(path.join(assetRoot, 'index.html')));
  }
  return app;
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

async function sample(count, concurrency, send) {
  const samples = [];
  const statuses = {};
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next++ < count) {
        const at = performance.now();
        const response = await send();
        await response.arrayBuffer();
        samples.push(performance.now() - at);
        statuses[response.status] = (statuses[response.status] || 0) + 1;
      }
    })
  );
  const elapsedMs = performance.now() - started;
  return {
    samples: count,
    concurrency,
    elapsedMs: round(elapsedMs),
    requestsPerSecond: round((count * 1000) / elapsedMs),
    errorRate: round(
      Object.entries(statuses).reduce((sum, [code, n]) => sum + (Number(code) >= 400 ? n : 0), 0) /
        count
    ),
    statuses,
    ...distribution(samples)
  };
}

const measuredCommands = new Set([
  'find',
  'aggregate',
  'count',
  'distinct',
  'getMore',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'commitTransaction',
  'abortTransaction'
]);
const collectionsOfInterest = new Set([
  User.collection.name,
  Job.collection.name,
  Audit.collection.name,
  Analysis.collection.name
]);
function recorder(client) {
  let current;
  client.on('commandStarted', ({ commandName, command }) => {
    if (!current || !measuredCommands.has(commandName)) return;
    current.counts[commandName] = (current.counts[commandName] || 0) + 1;
    const collection = command[commandName];
    const key = commandName + ':' + collection;
    if (
      collection &&
      collectionsOfInterest.has(collection) &&
      !current.shapes.has(key) &&
      ['find', 'aggregate'].includes(commandName)
    ) {
      current.shapes.set(
        key,
        commandName === 'find'
          ? Object.fromEntries(
              ['find', 'filter', 'sort', 'projection', 'skip', 'limit', 'hint', 'collation']
                .filter((field) => Object.hasOwn(command, field))
                .map((field) => [field, command[field]])
            )
          : { aggregate: collection, pipeline: command.pipeline, cursor: {} }
      );
    }
  });
  return {
    start() {
      current = { counts: {}, shapes: new Map() };
    },
    stop() {
      const value = current;
      current = null;
      return value;
    }
  };
}

function planSummary(explain) {
  const stages = new Set();
  const indexes = new Set();
  const execution = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.stage) stages.add(value.stage);
    if (value.indexName) indexes.add(value.indexName);
    if (value.executionStats) execution.add(value.executionStats);
    for (const [key, item] of Object.entries(value)) {
      if (key.startsWith('$') && typeof item === 'object') stages.add(key);
      if (!['rejectedPlans', 'allPlansExecution', 'command', 'parsedQuery'].includes(key))
        visit(item);
    }
  }
  visit(explain);
  return {
    stages: [...stages].sort(),
    indexes: [...indexes].sort(),
    executions: [...execution].map((row) => ({
      docsExamined: row.totalDocsExamined,
      keysExamined: row.totalKeysExamined,
      returned: row.nReturned,
      executionTimeMs: row.executionTimeMillis
    }))
  };
}

async function explainCaptured(shapes) {
  const result = {};
  for (const [key, command] of shapes) {
    try {
      result[key] = planSummary(
        await mongoose.connection.db.command({
          explain: command,
          verbosity: 'executionStats',
          maxTimeMS: 10000
        })
      );
    } catch (error) {
      result[key] = { unavailable: error.codeName || error.name };
    }
  }
  return result;
}

async function runApi(server, fixture, count, concurrency, commands) {
  const results = {};
  for (const [name, role, route] of scenarios) {
    const send = () =>
      fetch(server.url + route, {
        headers: { Authorization: 'Bearer ' + fixture.identities[role].token },
        signal: AbortSignal.timeout(15000)
      });
    for (let i = 0; i < 3; i++) await (await send()).arrayBuffer();
    commands.start();
    const workload = await sample(count, concurrency, send);
    const { counts, shapes } = commands.stop();
    results[name] = {
      ...workload,
      mongoCommands: counts,
      mongoCommandsPerRequest: round(Object.values(counts).reduce((a, b) => a + b, 0) / count),
      observedQueryPlans: await explainCaptured(shapes)
    };
  }
  return results;
}

async function indexInventory() {
  return Object.fromEntries(
    await Promise.all(
      modelList.map(async (model) => [
        model.collection.name,
        {
          declared: model.schema.indexes().map(([key, options]) => ({
            key,
            name: options.name || null,
            unique: Boolean(options.unique),
            partial: options.partialFilterExpression || null
          })),
          actual: (await model.collection.listIndexes().toArray()).map(
            ({ name, key, unique, partialFilterExpression }) => ({
              name,
              key,
              unique: Boolean(unique),
              partial: partialFilterExpression || null
            })
          )
        }
      ])
    )
  );
}

async function redisPhases(server, fixture, redis) {
  const endpoint = server.url + '/api/recruiter-hub/analytics/dashboard';
  const send = () =>
    fetch(endpoint, { headers: { Authorization: 'Bearer ' + fixture.identities.recruiter.token } });
  const before = await sample(16, 1, send);
  const disabled = { ...before, redisEnabled: redisCache.isRedisCacheEnabled() };
  if (!redis) return { disabled, available: false };
  process.env.REDIS_URL = redis.url;
  await redisCache.initRedisCache();
  assert.equal(redisCache.isRedisCacheEnabled(), true);
  // Cold / warm are per-request trials. Reset only this fixture's summary keys.
  async function inspect() {
    const stats = await redis.control.info('stats');
    return Object.fromEntries(
      [...stats.matchAll(/^(keyspace_hits|keyspace_misses):(\d+)/gm)].map((value) => [
        value[1],
        +value[2]
      ])
    );
  }
  const keyPattern = 'recruiter:analytics:v1:' + fixture.orgId + ':*';
  const keys = () => redis.control.keys(keyPattern);
  const coldTimes = [],
    warmTimes = [];
  const counters = { cold: { hits: 0, misses: 0 }, warm: { hits: 0, misses: 0 } };
  for (let i = 0; i < 16; i++) {
    const scoped = await keys();
    if (scoped.length) await redis.control.del(scoped);
    for (const phase of ['cold', 'warm']) {
      const a = await inspect();
      const start = performance.now();
      const response = await send();
      await response.arrayBuffer();
      assert.equal(response.status, 200);
      (phase === 'cold' ? coldTimes : warmTimes).push(performance.now() - start);
      const b = await inspect();
      counters[phase].hits += b.keyspace_hits - a.keyspace_hits;
      counters[phase].misses += b.keyspace_misses - a.keyspace_misses;
    }
  }
  const summaryKeyCount = (await keys()).length;
  assert.ok(summaryKeyCount > 0);
  return {
    available: true,
    isolatedAuthenticatedRedis: true,
    disabled,
    cold: { samples: coldTimes.length, ...distribution(coldTimes), ...counters.cold },
    warm: { samples: warmTimes.length, ...distribution(warmTimes), ...counters.warm },
    summaryKeyCount
  };
}

async function workerAndAi(fixture) {
  Object.assign(process.env, {
    NOTIFICATION_RETENTION_ENABLED: 'true',
    NOTIFICATION_RETENTION_POLICY_APPROVED: 'true',
    NOTIFICATION_RETENTION_WORKER_ENABLED: 'true'
  });
  const expiredAt = new Date(Date.now() - 200 * 86400000);
  await Notification.collection.insertMany(
    Array.from({ length: 24 }, () => ({
      userId: fixture.developerId,
      type: 'info',
      title: 'Fixture',
      message: 'Fixture',
      isRead: true,
      security: false,
      createdAt: expiredAt
    }))
  );
  const backlog = () => Notification.countDocuments(retention.expiredFilter());
  const before = await backlog();
  const start = performance.now();
  const outcome = await retention.runOnce();
  const worker = {
    executionMs: round(performance.now() - start),
    retentionBefore: before,
    retentionAfter: await backlog(),
    outcome,
    retentionScheduledStatus: retention.getStatus(),
    emailWorkerStatus: emailWorker.getEmailRetryWorkerStatus(),
    emailDueBacklog: await EmailDeliveryJob.countDocuments({
      status: { $in: ['pending', 'retrying'] },
      nextAttemptAt: { $lte: new Date() }
    })
  };
  const timings = [];
  let successes = 0;
  for (let i = 0; i < 12; i++) {
    const at = performance.now();
    const result = await ai.execute('Fixture only', {
      requestPolicy: {
        operation: 'platform-baseline',
        allowedProviders: ['openai'],
        maxAttempts: 1
      }
    });
    if (result?.ok) successes++;
    timings.push(performance.now() - at);
  }
  assert.equal(
    successes,
    timings.length,
    'Fixture provider must complete through the shared manager.'
  );
  assert.equal(
    providerCalls,
    timings.length,
    'Every fixture AI request must reach the transport stub.'
  );
  return {
    worker,
    ai: {
      requests: timings.length,
      successes,
      stubTransportCalls: providerCalls,
      ...distribution(timings),
      providerAttemptMetrics: ai
        .getStatus()
        .providers.map(({ provider, health }) => ({ provider, health }))
    }
  };
}

async function overhead() {
  const make = (enabled) => {
    const app = express();
    if (enabled) app.use(metrics.metricsMiddleware);
    app.get('/probe', (_req, res) => res.sendStatus(204));
    return listen(app);
  };
  const disabled = await make(false);
  const enabled = await make(true);
  try {
    const results = [];
    for (const [mode, endpoint] of [
      ['off', disabled],
      ['on', enabled],
      ['on', enabled],
      ['off', disabled]
    ]) {
      const send = () => fetch(endpoint.url + '/probe');
      await sample(25, 8, send);
      results.push({ mode, ...(await sample(400, 8, send)) });
    }
    return results;
  } finally {
    for (const { server } of [disabled, enabled]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

async function main() {
  const target = process.argv[2] ? compiledAssets(process.argv[2]) : null;
  const mongo = await startMongo({ replicaSet: 'platform-p18b2' });
  let redis, http;
  const results = {
    environment: {
      node: process.version,
      os: process.platform,
      arch: process.arch,
      logicalCpus: os.cpus().length,
      memoryBytes: os.totalmem(),
      database: 'disposable local MongoDB replica set',
      topology:
        'real route modules on fixture Express; no external load balancer, scheduler fleet, or TLS',
      measuredAt: new Date().toISOString()
    }
  };
  try {
    await mongoose.connect(mongo.uri, { monitorCommands: true });
    const commands = recorder(mongoose.connection.getClient());
    for (const model of modelList) await model.init();
    await Settings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'organization' }
    });
    await settings.startSettingsSynchronization();
    http = await listen(fixtureApp(target?.browserRoot));
    results.environment.mongoVersion = (await mongoose.connection.db.admin().serverInfo()).version;
    results.api = {};
    let normal;
    for (const [tag, scale, samples, concurrency] of [
      ['normal', 80, 32, 4],
      ['high', 800, 60, 12]
    ]) {
      const fixture = await seed(tag, scale);
      if (!normal) normal = fixture;
      const cardinality = Object.fromEntries(
        await Promise.all(
          modelList.map(async (model) => [
            model.collection.name,
            await model.estimatedDocumentCount()
          ])
        )
      );
      results.api[tag] = {
        inserted: fixture.inserted,
        totalCollectionsBeforeLoad: cardinality,
        byOperation: await runApi(http, fixture, samples, concurrency, commands)
      };
    }
    results.mongoIndexes = await indexInventory();
    if (!process.argv.includes('--skip-redis')) {
      try {
        redis = await startRedis();
      } catch (error) {
        results.redisSetup = { status: 'unavailable', reason: error.message };
      }
    }
    results.redis = await redisPhases(http, normal, redis);
    results.workersAndAi = await workerAndAi(normal);
    results.instrumentationOverhead = await overhead();
    results.angular = target
      ? {
          initialRawBytes: target.initialRawBytes,
          chunks: target.chunks,
          ...(await collectBrowserBaseline(http.url, normal.identities))
        }
      : { unavailable: 'No Angular output path supplied.' };
    const scrape = await fetch(http.url + '/metrics');
    results.prometheus = {
      status: scrape.status,
      metricFamilies: [
        ...new Set([...(await scrape.text()).matchAll(/^# TYPE (\S+)/gm)].map((m) => m[1]))
      ].sort()
    };
  } finally {
    if (http) {
      http.server.closeAllConnections();
      await new Promise((resolve) => http.server.close(resolve));
    }
    settings.stopSettingsSynchronization();
    await redisCache.closeRedisCache();
    if (redis) await redis.stop();
    await mongoose.disconnect();
    results.cleanup = await mongo.stop();
  }
  console.log('PLATFORM_BASELINE_JSON ' + JSON.stringify(results));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
