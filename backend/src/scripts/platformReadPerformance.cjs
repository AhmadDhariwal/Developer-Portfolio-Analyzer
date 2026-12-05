const assert = require('node:assert/strict');
const os = require('node:os');
const { createHash, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { BSON } = require('mongodb');
const { startMongo } = require('../tests/fixtures/disposableRequestMongo');

require('dotenv').config = () => ({ parsed: {} });
for (const key of Object.keys(process.env)) {
  if (/^(REDIS_|UPSTASH_|AI_|OPENAI_|GROQ_|GEMINI_|ANTHROPIC_|XAI_|OTEL_)/.test(key)) {
    delete process.env[key];
  }
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: randomBytes(32).toString('hex'),
  RECRUITER_SUMMARY_CACHE_TTL_SECONDS: '0'
});

const User = require('../modules/auth/models/user');
const Org = require('../modules/admin/models/organization');
const Team = require('../modules/admin/models/team');
const Membership = require('../modules/admin/models/membership');
const Job = require('../modules/recruiter/models/Job');
const Match = require('../modules/recruiter/models/RecruiterMatch');
const Shortlist = require('../modules/recruiter/models/RecruiterShortlist');
const Application = require('../modules/jobs/models/jobApplication');
const Analysis = require('../modules/skill-gap/models/analysis');
const Audit = require('../modules/admin/models/auditLog');
const Settings = require('../modules/super-admin/models/platformSettings');
const settings = require('../modules/super-admin/services/platformSettingsService');
const { sign } = require('../modules/auth/utils/authSessionToken');
const metrics = require('../core/observability/metricsService');
const { mountMetricsRouter } = require('../core/observability/metricRoute');

const models = [User, Org, Team, Membership, Job, Match, Shortlist, Application, Analysis, Audit];
const routes = {
  recruiterDashboard: ['recruiter', '/api/recruiter-hub/analytics/dashboard'],
  recruiterAnalytics: ['recruiter', '/api/recruiter-hub/analytics'],
  developer: ['developer', '/api/dashboard/summary'],
  admin: ['admin', '/api/admin-console/overview'],
  superAdmin: ['super_admin', '/api/super-admin/dashboard'],
  adminPerformance: ['admin', '/api/admin-console/performance'],
  superAdminAnalytics: ['super_admin', '/api/super-admin/analytics']
};
const round = (n) => Number(n.toFixed(3));
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stable = (value) =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, stable(value[key])])
        )
      : value;

function loadC1IndexServices() {
  const root = path.resolve(__dirname, '../../..');
  for (const name of [
    'recruiterReportingService',
    'recruiterAnalyticsService',
    'recruiterDashboardService'
  ]) {
    const relative = 'backend/src/modules/recruiter/services/hub/' + name + '.js';
    const filename = path.join(root, relative);
    const source = execFileSync('git', ['show', ':' + relative], { cwd: root, encoding: 'utf8' });
    assert.ok(!source.includes('hubTotals'), 'The baseline requires staged C1 source for ' + name);
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(path.dirname(filename));
    require.cache[filename] = loaded;
    loaded._compile(source, filename);
  }
}

async function seed(label, scale, history, day) {
  let sequence = 0;
  const oid = () =>
    new mongoose.Types.ObjectId((label + (++sequence).toString(16)).padStart(24, '0'));
  const organizationId = oid();
  const foreign = oid();
  const teams = [oid(), oid()];
  const users = Object.keys({ developer: 1, recruiter: 1, admin: 1, super_admin: 1 }).map(
    (role) => ({
      _id: oid(),
      name: label + role,
      role,
      email: label + role + '@fixture.test',
      isActive: true,
      isVerified: true,
      isPublic: role === 'developer',
      activeCareerStack: 'Backend',
      organizationId: role === 'super_admin' ? null : organizationId,
      sessionRevision: 0,
      createdAt: day
    })
  );
  const [developer, recruiter, admin] = users;
  const recruiterId = recruiter._id;
  const outsider = {
    ...recruiter,
    _id: oid(),
    organizationId: foreign,
    email: label + 'other@fixture.test'
  };
  const tenant = { organizationId, recruiterId };
  const candidates = Array.from({ length: scale }, (_, i) => ({
    ...developer,
    _id: oid(),
    name: 'Candidate ' + i,
    email: label + 'c' + i + '@fixture.test',
    organizationId: i % 8 === 0 ? foreign : organizationId
  }));
  await User.collection.insertMany([...users, outsider, ...candidates]);
  await Org.collection.insertMany(
    [organizationId, foreign].map((_id, i) => ({
      _id,
      name: label + ' tenant ' + i,
      slug: label + '-tenant-' + i,
      ownerId: admin._id,
      status: 'active',
      createdAt: day
    }))
  );
  await Team.collection.insertMany(
    teams.map((_id, i) => ({
      _id,
      organizationId,
      name: 'Team ' + i,
      slug: 'team-' + i,
      isActive: true,
      createdAt: day
    }))
  );
  await Membership.collection.insertMany([
    { organizationId, userId: admin._id, role: 'admin', status: 'active', teamId: null },
    ...teams.map((teamId) => ({
      organizationId,
      userId: recruiterId,
      teamId,
      role: 'member',
      status: 'active'
    })),
    {
      organizationId: foreign,
      userId: outsider._id,
      role: 'member',
      status: 'active',
      teamId: null
    }
  ]);
  const time = (i) => new Date(+day - i * 321111);
  const payload = 'synthetic fixture '.repeat(100);
  const jobs = Array.from({ length: scale / 4 }, (_, i) => ({
    ...tenant,
    _id: oid(),
    teamId: i % 4 === 3 ? null : teams[i % 2],
    title: 'Engineering role ' + i,
    stack: 'Backend',
    status: ['closed', 'open', 'draft', 'open'][i % 4],
    published: true,
    archivedAt: i % 4 === 0 ? time(i) : null,
    description: payload,
    requiredSkills: ['JavaScript', 'Node.js'],
    preferredSkills: ['MongoDB'],
    createdAt: time(i),
    updatedAt: time(i)
  }));
  await Job.collection.insertMany([
    ...jobs,
    {
      ...jobs[0],
      _id: oid(),
      organizationId: foreign,
      recruiterId: outsider._id,
      teamId: null
    }
  ]);
  const matches = Array.from({ length: history }, (_, i) => ({
    ...tenant,
    _id: oid(),
    jobId: jobs[i % jobs.length]._id,
    teamId: jobs[i % jobs.length].teamId,
    candidateId: candidates[(i + Math.floor(i / jobs.length)) % scale]._id,
    matchScore: 70 + (i % 20),
    confidenceScore: 82,
    status: i % 4 === 0 ? 'shortlisted' : 'generated',
    breakdown: { matchedSkills: ['Node.js', 'JavaScript'], evidence: payload },
    createdAt: time(i),
    ...(i % 13 === 0 ? {} : { updatedAt: time(i) })
  }));
  const shortlisted = matches
    .filter((_, i) => i % 3 === 0)
    .map((match, i) => ({
      ...tenant,
      _id: oid(),
      jobId: match.jobId,
      teamId: match.teamId,
      candidateId: match.candidateId,
      status: i % 5 === 0 ? 'archived' : 'shortlisted',
      notes: payload,
      createdAt: match.createdAt,
      ...(i % 7 === 0 ? {} : { updatedAt: match.createdAt })
    }));
  await Match.collection.insertMany(matches);
  await Shortlist.collection.insertMany(shortlisted);
  await Application.collection.insertMany(
    candidates.slice(0, scale / 2).map((candidate, i) => ({
      ...tenant,
      _id: oid(),
      jobId: jobs[i % jobs.length]._id,
      applicantId: candidate._id,
      status: ['submitted', 'reviewing', 'rejected', 'withdrawn'][i % 4],
      createdAt: time(i)
    }))
  );
  await Analysis.collection.insertMany(
    [developer, ...candidates].map((candidate, i) => ({
      userId: candidate._id,
      githubScore: 40 + (i % 55),
      readinessScore: 50 + (i % 40),
      createdAt: day,
      updatedAt: day
    }))
  );
  await Audit.collection.insertMany(
    Array.from({ length: Math.max(scale, 600) }, (_, i) => ({
      _id: oid(),
      organizationId,
      actor: recruiterId,
      teamId: i % 3 === 0 ? teams[i % 2] : null,
      action: i % 3 ? 'RECRUITER_CANDIDATE_VIEWED' : 'RECRUITER_CANDIDATE_ANALYZED',
      statusCode: i % 11 === 0 ? 403 : 200,
      deleted: i % 17 === 0,
      route: i % 3 ? '/api/recruiter-hub/candidates/:id' : '/api/recruiter-hub/analytics/example',
      method: 'GET',
      timestamp: time(i),
      after: { candidateId: candidates[i % scale]._id, jobId: jobs[i % jobs.length]._id }
    }))
  );
  return {
    identities: Object.fromEntries(
      [...users, { ...outsider, role: 'outsider' }].map((actor) => [actor.role, sign(actor)])
    ),
    orgId: organizationId,
    teams,
    recruiterId,
    matchToUpdate: matches[1]._id,
    cardinality: {
      candidates: scale,
      jobs: jobs.length,
      matches: history,
      shortlists: shortlisted.length,
      applications: scale / 2,
      analyses: scale + 1,
      audits: Math.max(scale, 600),
      teams: teams.length
    },
    expected: {
      closureRate: Math.round((jobs.filter((_, i) => i % 4 === 0).length / jobs.length) * 100),
      conversions: matches.filter((_, i) => i % 4 === 0).length,
      shortlistRows: shortlisted.length,
      analysisEvents: Array.from({ length: Math.max(scale, 600) }, (_, i) => i).filter(
        (i) => i % 3 === 0 && i % 11 !== 0 && i % 17 !== 0
      ).length
    }
  };
}

function monitor(client) {
  let current;
  const commandNames = new Set([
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
  client.on('commandStarted', ({ requestId, commandName, command }) => {
    if (!current || !commandNames.has(commandName)) return;
    const key =
      commandName +
      ':' +
      (command[commandName] === 1 ? '' : command.collection || command[commandName]);
    current.commands[key] = (current.commands[key] || 0) + 1;
    if (command.startTransaction) current.transactionStarts++;
    if (!current.capture) return;
    current.pending.set(requestId, key);
    if (!['find', 'aggregate'].includes(commandName)) return;
    const shape = Object.fromEntries(
      [
        'find',
        'aggregate',
        'filter',
        'sort',
        'projection',
        'limit',
        'skip',
        'hint',
        'collation',
        'pipeline',
        'allowDiskUse',
        'cursor'
      ]
        .filter((field) => Object.hasOwn(command, field))
        .map((field) => [field, command[field]])
    );
    current.shapes.set(digest(shape), { key, shape });
  });
  client.on('commandSucceeded', ({ requestId, reply }) => {
    if (!current?.capture) return;
    const key = current.pending.get(requestId);
    current.pending.delete(requestId);
    if (!key || !reply.cursor) return;
    const rows = reply.cursor.firstBatch || reply.cursor.nextBatch || [];
    const entry = (current.materialized[key] ||= { records: 0, bsonBytes: 0 });
    entry.records += rows.length;
    entry.bsonBytes += rows.reduce((sum, row) => sum + BSON.calculateObjectSize(row), 0);
  });
  client.on('commandFailed', ({ commandName }) => {
    if (current && commandNames.has(commandName)) current.failures++;
  });
  return {
    start(capture = false) {
      current = {
        commands: {},
        failures: 0,
        transactionStarts: 0,
        capture,
        shapes: new Map(),
        pending: new Map(),
        materialized: {}
      };
    },
    stop() {
      const result = current;
      current = null;
      return result;
    }
  };
}

async function plans(shapes) {
  const samples = [];
  for (const { key, shape } of shapes.values()) {
    const stages = new Set();
    const indexes = new Set();
    const execution = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.stage) stages.add(node.stage);
      if (node.indexName) indexes.add(node.indexName);
      if (node.executionStats) {
        const { totalDocsExamined, totalKeysExamined, nReturned, executionTimeMillis } =
          node.executionStats;
        execution.push({ totalDocsExamined, totalKeysExamined, nReturned, executionTimeMillis });
      }
      if (node.$lookup && node.totalDocsExamined != null) {
        execution.push({
          lookup: node.$lookup.from,
          totalDocsExamined: Number(node.totalDocsExamined),
          totalKeysExamined: Number(node.totalKeysExamined),
          nReturned: Number(node.nReturned)
        });
      }
      for (const [name, value] of Object.entries(node)) {
        if (['rejectedPlans', 'allPlansExecution', 'command', 'parsedQuery'].includes(name))
          continue;
        if (name.startsWith('$') && typeof value === 'object') stages.add(name);
        walk(value);
      }
    };
    try {
      walk(
        await mongoose.connection.db.command({
          explain: shape,
          verbosity: 'executionStats',
          maxTimeMS: 12000
        })
      );
      samples.push({ key, stages: [...stages].sort(), indexes: [...indexes].sort(), execution });
    } catch (error) {
      samples.push({ key, unavailable: error.codeName || error.name });
    }
  }
  return samples;
}

async function sample(send, requests, concurrency, recorder) {
  let next = 0;
  const times = [];
  const statuses = {};
  const startMemory = process.memoryUsage();
  let peakRss = startMemory.rss;
  let peakHeapUsed = startMemory.heapUsed;
  recorder.start();
  const start = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next++ < requests) {
        const at = performance.now();
        const response = await send();
        await response.arrayBuffer();
        times.push(performance.now() - at);
        statuses[response.status] = (statuses[response.status] || 0) + 1;
        const memory = process.memoryUsage();
        peakRss = Math.max(peakRss, memory.rss);
        peakHeapUsed = Math.max(peakHeapUsed, memory.heapUsed);
      }
    })
  );
  const elapsed = performance.now() - start;
  const { commands, failures, transactionStarts } = recorder.stop();
  times.sort((a, b) => a - b);
  return {
    requests,
    concurrency,
    statuses,
    errorRate: (requests - (statuses[200] || 0)) / requests,
    p50Ms: round(times[Math.ceil(requests * 0.5) - 1]),
    p95Ms: round(times[Math.ceil(requests * 0.95) - 1]),
    requestsPerSecond: round((requests * 1000) / elapsed),
    commands,
    transactionStarts,
    processMemory: {
      startRss: startMemory.rss,
      startHeapUsed: startMemory.heapUsed,
      peakRss,
      peakHeapUsed
    },
    commandFailures: failures,
    commandsPerRequest: round(Object.values(commands).reduce((a, b) => a + b, 0) / requests)
  };
}

async function verifyFresh(send, fixture) {
  const body = async (role, path, expected = 200, init) => {
    const response = await send(role, path, init);
    const dto = await response.json();
    assert.equal(response.status, expected, path + ': ' + JSON.stringify(dto).slice(0, 260));
    return dto;
  };
  const dashboard = routes.recruiterDashboard[1];
  const fetchDashboard = () => body('recruiter', dashboard);
  const snapshot = async () =>
    Promise.all(
      [Job, Match, Shortlist, Application].map((Model) =>
        Model.collection.find({ organizationId: fixture.orgId }).sort({ _id: 1 }).toArray()
      )
    ).then(digest);
  const before = await snapshot();
  const [home, details, empty] = await Promise.all([
    fetchDashboard(),
    body('recruiter', routes.recruiterAnalytics[1]),
    body('outsider', dashboard)
  ]);
  for (const key of ['reporting', 'metrics', 'charts']) assert.deepEqual(home[key], details[key]);
  for (const key of ['topCandidates', 'recentJobs', 'recentMatches', 'pendingFollowUps']) {
    assert.deepEqual(home.widgets[key], details.widgets[key]);
  }
  assert.equal(
    home.charts.matchGenerationTrend.reduce((sum, row) => sum + row.count, 0),
    960
  );
  assert.equal(home.reporting.jobs.closureRate, 25);
  assert.equal(home.reporting.matches.shortlisted, 240);
  assert.equal(home.reporting.shortlists.candidate, 320);
  assert.equal(home.reporting.applications.total, 48);
  assert.equal(empty.reporting.matches.total, 0);
  assert.equal(empty.reporting.matches.shortlistConversion, null);
  assert.equal(empty.reporting.applications.total, 0);
  assert.deepEqual(empty.widgets.recentMatches, []);
  assert.deepEqual(empty.widgets.pendingFollowUps, []);
  await body('recruiter', routes.superAdmin[1], 403);
  await body('outsider', '/api/recruiter-hub/matches/' + fixture.matchToUpdate, 404);
  const firstPage = await body('recruiter', '/api/recruiter-hub/candidates?limit=5&page=1');
  const secondPage = await body('recruiter', '/api/recruiter-hub/candidates?limit=5&page=2');
  assert.equal(firstPage.candidates.length, 5);
  assert.equal(secondPage.candidates.length, 5);
  const ids = [...firstPage.candidates, ...secondPage.candidates].map((candidate) => candidate.id);
  assert.equal(new Set(ids).size, 10);
  assert.equal(await snapshot(), before);

  const resource = '/api/recruiter-hub/matches/' + fixture.matchToUpdate + '/status';
  const patch = () => ({
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'shortlisted', expectedVersion: 0 })
  });
  const [updated, ...overlapping] = await Promise.all([
    body('recruiter', resource, 200, patch()),
    ...Array.from({ length: 6 }, fetchDashboard)
  ]);
  assert.equal(updated.match.status, 'shortlisted');
  assert.equal(updated.match.version, 1);
  for (const read of overlapping) {
    assert.ok([240, 241].includes(read.reporting.matches.shortlisted));
    assert.equal(read.reporting.matches.total, 960);
    assert.equal(read.metrics.matchesGenerated, 960);
  }
  const after = await fetchDashboard();
  assert.equal(after.reporting.matches.shortlisted, 241);
  assert.equal((await Match.collection.findOne({ _id: fixture.matchToUpdate })).__v, 1);
  await body('recruiter', resource, 409, patch());
  assert.equal((await Match.collection.findOne({ _id: fixture.matchToUpdate })).__v, 1);
  return {
    dashboardAnalyticsParity: true,
    crossTenantAndWrongRoleDenied: true,
    emptyMatchAndApplicationCohorts: true,
    distinctCandidatesAcrossTwoPages: ids.length,
    unchangedFactsOnRead: true,
    concurrentReads: overlapping.map((read) => read.reporting.matches.shortlisted),
    committedShortlisted: after.reporting.matches.shortlisted,
    staleWriteStatus: 409
  };
}

async function main() {
  const label = process.argv[2] || 'measurement';
  const fresh = process.argv.includes('--fresh');
  const c1Index = process.argv.includes('--c1-index');
  if (c1Index) loadC1IndexServices();
  const day = new Date(
    (process.env.DPA_READ_FIXTURE_DAY || new Date().toISOString().slice(0, 10)) + 'T12:00:00Z'
  );
  const mongo = await startMongo({ replicaSet: 'platform-c2' });
  let server;
  const result = {
    label,
    fresh,
    c1Index,
    fixtureDay: day,
    node: process.version,
    os: process.platform,
    cpus: os.cpus().length,
    totalMemory: os.totalmem(),
    fixtures: {}
  };
  try {
    await mongoose.connect(mongo.uri, { monitorCommands: true });
    result.mongo = (await mongoose.connection.db.admin().serverInfo()).version;
    for (const model of [...models, Settings]) await model.init();
    await Settings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'organization' }
    });
    await settings.startSettingsSynchronization();
    const app = express();
    app.use(metrics.metricsMiddleware);
    app.use(express.json());
    for (const [mount, moduleName] of [
      ['/api/dashboard', '../modules/dashboard/dashboard.routes'],
      ['/api/recruiter-hub', '../modules/recruiter/routes/hub/recruiterHubRoutes'],
      ['/api/admin-console', '../modules/admin/routes/adminConsole.routes'],
      ['/api/super-admin', '../modules/super-admin/routes/super-admin.routes']
    ])
      mountMetricsRouter(app, mount, require(moduleName));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const recorder = monitor(mongoose.connection.getClient());
    const suites = fresh
      ? [['fresh', 'b', 96, 960, 12, 6]]
      : [
          ['normal', 'a', 80, 480, 32, 4],
          ['high', 'b', 240, 3840, 60, 12]
        ];
    for (const [name, fixtureId, scale, history, requests, concurrency] of suites) {
      const fixture = await seed(fixtureId, scale, history, day);
      const send = (role, path, init) =>
        fetch('http://127.0.0.1:' + server.address().port + path, {
          ...init,
          headers: { ...init?.headers, Authorization: 'Bearer ' + fixture.identities[role] },
          signal: AbortSignal.timeout(45000)
        });
      const operations = {};
      for (const [operation, [role, path]] of Object.entries(routes)) {
        for (let i = 0; i < 3; i++)
          assert.equal((await (await send(role, path)).text()).length > 0, true);
        recorder.start(true);
        const response = await send(role, path);
        const dto = await response.json();
        const { shapes, materialized, failures } = recorder.stop();
        assert.equal(response.status, 200, JSON.stringify(dto).slice(0, 260));
        if (operation.startsWith('recruiter')) {
          const { expected } = fixture;
          assert.equal(dto.reporting.jobs.total, scale / 4);
          assert.equal(dto.reporting.jobs.closureRate, expected.closureRate);
          assert.equal(dto.reporting.matches.total, history);
          assert.equal(dto.reporting.matches.shortlisted, expected.conversions);
          assert.equal(dto.reporting.shortlists.candidate, expected.shortlistRows);
          assert.equal(dto.reporting.applications.total, scale / 2);
          assert.equal(dto.reporting.analysisEvents, expected.analysisEvents);
        }
        const timed = [];
        for (let n = 0; n < (fresh ? 1 : 3); n++)
          timed.push(await sample(() => send(role, path), requests, concurrency, recorder));
        const inspect = name === 'high' || fresh;
        operations[operation] = {
          dtoHash: digest(stable(dto)),
          comparableDtoHash: digest(
            stable(
              operation === 'superAdmin' || operation === 'superAdminAnalytics'
                ? Object.fromEntries(Object.entries(dto).filter(([key]) => key !== 'generatedAt'))
                : dto
            )
          ),
          reporting: dto.reporting,
          responseBytes: Buffer.byteLength(JSON.stringify(dto)),
          materialized,
          diagnosticFailures: failures,
          trials: timed,
          ...(inspect && { plans: await plans(shapes) })
        };
      }
      result.fixtures[name] = {
        cardinality: fixture.cardinality,
        expected: fixture.expected,
        operations
      };
      if (fresh) result.verification = await verifyFresh(send, fixture);
    }
    result.indexes = Object.fromEntries(
      await Promise.all(
        [Job, Match, Shortlist, Audit, Application].map(async (Model) => [
          Model.collection.name,
          {
            declared: Model.schema.indexes().map(([keys]) => keys),
            actual: (await Model.collection.indexes()).map(({ name, key }) => ({ name, key }))
          }
        ])
      )
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    settings.stopSettingsSynchronization();
    await mongoose.disconnect();
    result.cleanup = await mongo.stop();
  }
  console.log('C2_PERFORMANCE ' + JSON.stringify(result));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
