'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const express = require('express');
const mongoose = require('mongoose');

const { startMongo } = require('../tests/fixtures/disposableRequestMongo');
const { startBrowser } = require('../tests/fixtures/disposableBrowser');

// Isolate fixture process from local .env and external providers.
require('dotenv').config = () => ({ parsed: {} });
for (const key of Object.keys(process.env)) {
  if (
    /^(?:REDIS_|UPSTASH_|GEMINI_|OPENAI_|GROQ_|ANTHROPIC_|XAI_|OTEL_|AI_|NEWS_|GNEWS_|GITHUB_TOKEN|EMAIL_|SMTP_|SENDGRID_|TWILIO_|YOUTUBE_|RAPIDAPI_|JOOBLE_|ADZUNA_|JOB_REMOTIVE_)/.test(
      key
    )
  ) {
    delete process.env[key];
  }
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: randomBytes(32).toString('hex'),
  RECRUITER_SUMMARY_CACHE_TTL_SECONDS: '180'
});

const User = require('../modules/auth/models/user');
const Organization = require('../modules/admin/models/organization');
const Membership = require('../modules/admin/models/membership');
const Team = require('../modules/admin/models/team');
const Job = require('../modules/recruiter/models/Job');
const Audit = require('../modules/admin/models/auditLog');
const Analysis = require('../modules/skill-gap/models/analysis');
const Match = require('../modules/recruiter/models/RecruiterMatch');
const Notification = require('../modules/notifications/models/notification');
const PublicProfile = require('../modules/public-portfolio/models/publicProfile');
const JobCache = require('../modules/jobs/models/jobCache');
const Invitation = require('../modules/admin/models/invitation');
const Settings = require('../modules/super-admin/models/platformSettings');
const settings = require('../modules/super-admin/services/platformSettingsService');
const governance = require('../modules/integrations/services/integrationMongoGovernanceService');
const { sign } = require('../modules/auth/utils/authSessionToken');

// Jobs still uses the real cached listings and endpoint. Isolate the optional course signal.
require('../modules/courses/services/courseService').buildCoursePool = async () => [];

const MODEL_LIST = [
  User,
  Organization,
  Membership,
  Team,
  Job,
  Audit,
  Analysis,
  Match,
  Notification,
  PublicProfile,
  JobCache,
  Invitation,
  Settings
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function round(value, digits = 2) {
  return Number(Number(value).toFixed(digits));
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : round((sorted[mid - 1] + sorted[mid]) / 2);
}

function pctDelta(before, after) {
  if (!before) return 0;
  return round(((after - before) / before) * 100, 2);
}

function analyzeCompiledDist(distPath) {
  const root = path.resolve(distPath);
  const browserRoot = path.join(root, 'browser');
  assert.ok(fs.existsSync(path.join(browserRoot, 'index.html')), 'Missing browser/index.html in ' + root);
  const indexHtml = fs.readFileSync(path.join(browserRoot, 'index.html'), 'utf8');
  const initialNames = new Set(
    [...indexHtml.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => m[1])
  );
  const statsPath = path.join(root, 'stats.json');
  const stats = fs.existsSync(statsPath) ? JSON.parse(fs.readFileSync(statsPath, 'utf8')) : { outputs: {} };
  const outputByBasename = new Map(
    Object.entries(stats.outputs || {}).map(([file, meta]) => [path.basename(file), meta])
  );
  const queue = [...initialNames];
  while (queue.length > 0) {
    const name = queue.shift();
    const meta = outputByBasename.get(name);
    for (const imp of meta?.imports || []) {
      if (imp?.kind === 'import-statement' && imp.path) {
        const dep = path.basename(imp.path);
        if (!initialNames.has(dep)) {
          initialNames.add(dep);
          queue.push(dep);
        }
      }
    }
  }

  const files = fs
    .readdirSync(browserRoot)
    .filter((name) => /\.(?:js|css)$/.test(name))
    .map((name) => {
      const fullPath = path.join(browserRoot, name);
      const buf = fs.readFileSync(fullPath);
      const outputMatch = Object.entries(stats.outputs || {}).find(([file]) => path.basename(file) === name);
      return {
        name,
        type: name.endsWith('.css') ? 'css' : 'js',
        initial: initialNames.has(name),
        rawBytes: buf.length,
        gzipBytes: zlib.gzipSync(buf).length,
        entryPoint: outputMatch?.[1]?.entryPoint?.replace(/\\/g, '/') || null
      };
    })
    .sort((a, b) => b.rawBytes - a.rawBytes);

  const componentStylesheets = Object.entries(stats.outputs || {})
    .filter(([file]) => file.endsWith('.css') && !initialNames.has(path.basename(file)))
    .map(([file, meta]) => {
      const inputs = Object.keys(meta.inputs || {}).map((k) => k.replace(/\\/g, '/'));
      return {
        output: path.basename(file),
        rawBytes: meta.bytes || 0,
        kilobytesSI: round((meta.bytes || 0) / 1000, 2),
        sources: inputs
      };
    })
    .sort((a, b) => b.rawBytes - a.rawBytes);

  const initialRawBytes = files.filter((f) => f.initial).reduce((s, f) => s + f.rawBytes, 0);
  const initialGzipBytes = files.filter((f) => f.initial).reduce((s, f) => s + f.gzipBytes, 0);
  const lazyRawBytes = files.filter((f) => !f.initial).reduce((s, f) => s + f.rawBytes, 0);
  const lazyGzipBytes = files.filter((f) => !f.initial).reduce((s, f) => s + f.gzipBytes, 0);
  const overBudgetStylesheets = componentStylesheets.filter((s) => s.rawBytes > 48000);

  return {
    distRoot: root,
    browserRoot,
    initialRawBytes,
    initialMegabytesSI: round(initialRawBytes / 1_000_000, 2),
    initialGzipBytes,
    lazyRawBytes,
    lazyGzipBytes,
    totalAssetCount: files.length,
    initialAssetCount: files.filter((f) => f.initial).length,
    lazyAssetCount: files.filter((f) => !f.initial).length,
    initialBudgetExceededByBytes: Math.max(0, initialRawBytes - 4_000_000),
    overBudgetStylesheets,
    topComponentStylesheets: componentStylesheets.slice(0, 10),
    files
  };
}

async function seedFixture() {
  const id = () => new mongoose.Types.ObjectId();
  const orgId = id();
  const otherOrgId = id();
  const teamId = id();
  const teamTwoId = id();
  const at = new Date();

  const actors = [
    {
      _id: id(),
      name: 'P18G Developer',
      email: 'p18g-dev@fixture.test',
      role: 'developer',
      organizationId: orgId,
      isActive: true,
      isVerified: true,
      isPublic: true,
      githubUsername: 'p18g-dev',
      activeGithubUsername: 'p18g-dev',
      activeCareerStack: 'Backend',
      activeExperienceLevel: '1-2 years',
      sessionRevision: 0
    },
    {
      _id: id(),
      name: 'P18G Recruiter',
      email: 'p18g-recruiter@fixture.test',
      role: 'recruiter',
      organizationId: orgId,
      isActive: true,
      isVerified: true,
      isPublic: false,
      activeCareerStack: 'Backend',
      sessionRevision: 0
    },
    {
      _id: id(),
      name: 'P18G Admin',
      email: 'p18g-admin@fixture.test',
      role: 'admin',
      organizationId: orgId,
      isActive: true,
      isVerified: true,
      isPublic: false,
      activeCareerStack: 'Backend',
      sessionRevision: 0
    },
    {
      _id: id(),
      name: 'P18G Super Admin',
      email: 'p18g-sa@fixture.test',
      role: 'super_admin',
      organizationId: null,
      isActive: true,
      isVerified: true,
      isPublic: false,
      sessionRevision: 0
    }
  ];

  const [developer, recruiter, admin] = actors;
  const otherAdmin = {
    ...admin,
    _id: id(),
    name: 'P18G Helios Admin',
    email: 'p18g-helios-admin@fixture.test',
    organizationId: otherOrgId
  };
  const fixturePassword = `P18g!${randomBytes(16).toString('hex')}`;
  const password = await bcrypt.hash(fixturePassword, 4);

  await Organization.create([
    {
      _id: orgId,
      name: 'Nexora Systems',
      slug: 'nexora-systems',
      description: 'Primary engineering organization',
      industry: 'Software',
      website: 'https://nexora.example.test',
      timezone: 'UTC',
      ownerId: admin._id,
      createdBy: admin._id,
      governance: { version: 2 }
    },
    {
      _id: otherOrgId,
      name: 'Helios Labs',
      slug: 'helios-labs',
      description: 'Secondary organization',
      industry: 'Cloud',
      website: 'https://helios.example.test',
      timezone: 'UTC',
      ownerId: otherAdmin._id,
      createdBy: otherAdmin._id,
      governance: { version: 2 }
    }
  ]);

  await Team.create([
    { _id: teamId, organizationId: orgId, name: 'Platform Core', slug: 'platform-core', createdBy: admin._id },
    { _id: teamTwoId, organizationId: orgId, name: 'Applied AI', slug: 'applied-ai', createdBy: admin._id }
  ]);

  await User.collection.insertMany([...actors, otherAdmin].map((user) => ({ ...user, password })));

  await Membership.create([
    { userId: admin._id, organizationId: orgId, role: 'admin', status: 'active' },
    { userId: otherAdmin._id, organizationId: otherOrgId, role: 'admin', status: 'active' },
    { userId: developer._id, organizationId: orgId, role: 'member', status: 'active' },
    { userId: developer._id, organizationId: orgId, teamId, role: 'member', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, role: 'member', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, teamId, role: 'manager', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, teamId: teamTwoId, role: 'member', status: 'active' }
  ]);

  const candidates = Array.from({ length: 40 }, (_, i) => ({
    _id: id(),
    email: `p18g-cand-${i}@fixture.test`,
    name: `Candidate ${i}`,
    role: 'developer',
    organizationId: i % 5 === 0 ? otherOrgId : orgId,
    isActive: true,
    isPublic: true,
    activeCareerStack: i % 2 === 0 ? 'Backend' : 'Full Stack',
    activeExperienceLevel: '1-2 years',
    createdAt: at
  }));
  await User.collection.insertMany(candidates);

  const jobs = Array.from({ length: 12 }, (_, i) => ({
    _id: id(),
    title: `Senior Engineer ${i + 1}`,
    role: 'Engineer',
    stack: i % 2 === 0 ? 'Backend' : 'Full Stack',
    organizationId: orgId,
    recruiterId: recruiter._id,
    teamId: i % 2 === 0 ? teamId : teamTwoId,
    requiredSkills: ['TypeScript', 'Node.js'],
    status: i % 4 === 0 ? 'closed' : 'open',
    published: true,
    archivedAt: null,
    createdAt: at,
    updatedAt: at
  }));
  await Job.collection.insertMany(jobs);

  await Analysis.collection.insertMany(
    [developer, ...candidates.slice(0, 12)].map((u, idx) => ({
      userId: u._id,
      githubScore: 60 + (idx % 35),
      readinessScore: 55 + (idx % 40),
      githubUsername: u.githubUsername || `cand-${idx}`,
      repositories: 14 + idx,
      stars: 42 + idx * 3,
      forks: 8 + idx,
      followers: 25 + idx,
      languages: { TypeScript: 62, JavaScript: 25, Python: 13 },
      activity: [
        { month: '2026-09', count: 14 },
        { month: '2026-10', count: 22 },
        { month: '2026-11', count: 19 }
      ],
      createdAt: at,
      updatedAt: at
    }))
  );

  await Audit.collection.insertMany(
    Array.from({ length: 24 }, (_, idx) => ({
      organizationId: orgId,
      teamId,
      actor: idx % 2 === 0 ? admin._id : recruiter._id,
      action: idx % 2 === 0 ? 'ADMIN_OVERVIEW_VIEWED' : 'RECRUITER_CANDIDATE_VIEWED',
      method: 'GET',
      route: '/api/recruiter-hub/candidates/:id',
      statusCode: 200,
      timestamp: new Date(+at - idx * 60_000)
    }))
  );

  await Notification.create([
    {
      userId: developer._id,
      type: 'info',
      title: 'Portfolio ready',
      message: 'Public portfolio signals are up to date.',
      isRead: false
    },
    {
      userId: admin._id,
      type: 'info',
      title: 'Team activity',
      message: 'Platform Core updated hiring targets.',
      isRead: false
    }
  ]);

  await Invitation.create([
    {
      name: 'Pending Recruiter',
      organizationId: orgId,
      teamId,
      email: 'pending-rec@fixture.test',
      role: 'recruiter',
      token: randomBytes(16).toString('hex'),
      status: 'pending',
      invitedBy: admin._id,
      expiresAt: new Date(Date.now() + 7 * 86400 * 1000)
    }
  ]);

  await PublicProfile.create({
    userId: developer._id,
    slug: 'p18g-dev',
    isPublic: true,
    headline: 'Distributed Systems & Angular Architect',
    summary: 'Builds resilient backend services and fast web applications.',
    skills: [
      { name: 'TypeScript', score: 92 },
      { name: 'Node.js', score: 89 },
      { name: 'Angular', score: 86 }
    ],
    projects: [
      {
        title: 'Portfolio Intelligence Engine',
        description: 'End-to-end telemetry and candidate evaluation pipeline.',
        url: 'https://example.test/project',
        repoUrl: 'https://github.com/example/engine',
        tech: ['TypeScript', 'MongoDB', 'Angular'],
        status: 'completed'
      }
    ],
    upcomingProjects: [
      {
        title: 'Realtime Query Profiler',
        description: 'Streaming MongoDB plan analyzer.',
        expectedDate: 'Q1 2027',
        techStack: ['Node.js', 'Redis'],
        status: 'in-progress'
      }
    ],
    testimonials: [
      {
        quote: 'Delivers high-leverage architectural simplifications under tight constraints.',
        name: 'Elena Vance',
        role: 'Principal Engineer'
      }
    ],
    completedCourses: [
      {
        title: 'High Performance Web Architectures',
        provider: 'Frontend Masters',
        category: 'Frontend',
        isVisible: true
      }
    ]
  });

  await JobCache.create([
    {
      jobId: 'p18g-ext-job-1',
      source: 'remotive',
      platform: 'Remotive',
      title: 'Staff Frontend Architect',
      company: 'Acme Cloud',
      description: 'Lead Angular performance and micro-frontend architecture.',
      requirements: ['Angular', 'TypeScript', 'RxJS'],
      skills: ['Angular', 'TypeScript', 'RxJS'],
      location: 'Remote',
      jobType: 'Full-time',
      experienceLevel: 'Senior',
      applyUrl: 'https://example.test/apply/1',
      postedAt: at,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000)
    },
    {
      jobId: 'p18g-ext-job-2',
      source: 'arbeitnow',
      platform: 'Arbeitnow',
      title: 'Backend Platform Engineer',
      company: 'Vertex Systems',
      description: 'Build scalable Node.js and MongoDB services.',
      requirements: ['Node.js', 'MongoDB', 'Redis'],
      skills: ['Node.js', 'MongoDB'],
      location: 'Remote',
      jobType: 'Full-time',
      experienceLevel: 'Mid',
      applyUrl: 'https://example.test/apply/2',
      postedAt: at,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000)
    }
  ]);

  const identities = Object.fromEntries(
    actors.map(({ _id, name, email, role, organizationId, githubUsername, activeCareerStack, activeExperienceLevel, sessionRevision }) => [
      role,
      {
        token: sign({ _id, role, sessionRevision }),
        user: {
          _id: String(_id),
          name,
          email,
          role,
          organizationId: organizationId ? String(organizationId) : null,
          githubUsername,
          activeCareerStack,
          activeExperienceLevel,
          sessionRevision
        }
      }
    ])
  );

  return {
    orgId: String(orgId),
    otherOrgId: String(otherOrgId),
    teamId: String(teamId),
    identities,
    fixturePassword,
    otherAdminEmail: otherAdmin.email
  };
}

function createFixtureServer(browserRoot) {
  const oneTimeDelays = [];
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const idx = oneTimeDelays.findIndex(
      (rule) => req.path.includes(rule.pathMatch) && (!rule.queryMatch || req.originalUrl.includes(rule.queryMatch))
    );
    if (idx !== -1) {
      const [rule] = oneTimeDelays.splice(idx, 1);
      rule.entered();
      await delay(rule.ms);
    }
    next();
  });

  const mounts = [
    ['/api/auth', '../modules/auth/auth.routes'],
    ['/api/dashboard', '../modules/dashboard/dashboard.routes'],
    ['/api/profile', '../modules/profile/profile.routes'],
    ['/api/jobs', '../modules/jobs/jobRoutes'],
    ['/api/recruiter-hub', '../modules/recruiter/routes/hub/recruiterHubRoutes'],
    ['/api/recruiter', '../modules/recruiter/routes/recruiter.routes'],
    ['/api/admin', '../modules/admin/routes/admin.routes'],
    ['/api/admin-console', '../modules/admin/routes/adminConsole.routes'],
    ['/api/tenant', '../modules/admin/routes/tenant.routes'],
    ['/api/super-admin', '../modules/super-admin/routes/super-admin.routes'],
    ['/api/notifications', '../modules/notifications/notification.routes'],
    ['/api/integrations', '../modules/integrations/integrations.routes'],
    ['/api/public-profiles', '../modules/public-portfolio/publicProfile.routes'],
    ['/api/support', '../modules/support/support.routes'],
    ['/api/audit-logs', '../modules/admin/routes/audit.routes']
  ];
  for (const [mount, mod] of mounts) {
    app.use(mount, require(mod));
  }
  app.use('/api', (_req, res) => res.status(404).json({ message: 'Not found in fixture' }));
  app.use(express.static(browserRoot));
  app.get('/{*route}', (_req, res) => res.sendFile('index.html', { root: browserRoot }));

  return {
    app,
    scheduleDelay(pathMatch, ms, queryMatch = null) {
      return new Promise((entered) => oneTimeDelays.push({ pathMatch, ms, queryMatch, entered }));
    }
  };
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

function attachPageMetrics(browser, baseUrl) {
  const requestsBySession = new Map();
  const errorsBySession = new Map();

  browser.on('Network.requestWillBeSent', (params, sessionId) => {
    if (!sessionId || !params?.request?.url?.startsWith(baseUrl + '/')) return;
    let list = requestsBySession.get(sessionId);
    if (!list) {
      list = new Map();
      requestsBySession.set(sessionId, list);
    }
    const urlObj = new URL(params.request.url);
    list.set(params.requestId, {
      requestId: params.requestId,
      method: params.request.method,
      pathname: urlObj.pathname.replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id'),
      search: urlObj.search,
      fullPath: urlObj.pathname.replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id') + urlObj.search,
      isApi: urlObj.pathname.startsWith('/api/'),
      isAsset: /\.(?:js|css)$/.test(urlObj.pathname),
      startWallMs: Date.now(),
      startPerfMs: params.timestamp * 1000,
      endPerfMs: null,
      status: null,
      encodedBytes: 0
    });
  });

  browser.on('Network.responseReceived', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (!rec) return;
    rec.status = params.response.status;
  });

  browser.on('Network.loadingFinished', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (!rec) return;
    rec.endPerfMs = params.timestamp * 1000;
    rec.encodedBytes = params.encodedDataLength || 0;
  });

  browser.on('Network.loadingFailed', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (rec) rec.failed = true;
  });

  browser.on('Runtime.exceptionThrown', (params, sessionId) => {
    let errs = errorsBySession.get(sessionId);
    if (!errs) {
      errs = [];
      errorsBySession.set(sessionId, errs);
    }
    errs.push(params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Runtime error');
  });

  return {
    reset(sessionId) {
      requestsBySession.set(sessionId, new Map());
      errorsBySession.set(sessionId, []);
    },
    hasPendingApi(sessionId) {
      return [...(requestsBySession.get(sessionId)?.values() || [])].some(
        (rec) => rec.isApi && !rec.pathname.endsWith('/stream') && rec.endPerfMs === null && !rec.failed
      );
    },
    snapshot(sessionId) {
      const items = [...(requestsBySession.get(sessionId)?.values() || [])];
      const baseTime = items.length ? Math.min(...items.map((x) => x.startPerfMs)) : 0;
      const normalize = (x) => ({
        method: x.method,
        pathname: x.pathname,
        search: x.search,
        fullPath: x.fullPath,
        startMs: round(x.startPerfMs - baseTime, 1),
        endMs: x.endPerfMs ? round(x.endPerfMs - baseTime, 1) : null,
        durationMs: x.endPerfMs ? round(x.endPerfMs - x.startPerfMs, 1) : null,
        status: x.status,
        encodedBytes: x.encodedBytes
      });
      const api = items.filter((x) => x.isApi).map(normalize);
      const assets = items.filter((x) => x.isAsset).map(normalize);
      const apiCounts = {};
      for (const req of api) {
        if (req.method === 'GET') {
          apiCounts[req.fullPath] = (apiCounts[req.fullPath] || 0) + 1;
        }
      }
      const duplicateGetApiCalls = Object.entries(apiCounts)
        .filter(([, count]) => count > 1)
        .map(([pathWithQuery, count]) => ({ path: pathWithQuery, count }));

      return {
        api,
        assets,
        apiCount: api.length,
        assetCount: assets.length,
        assetTransferBytes: assets.reduce((s, a) => s + (a.encodedBytes || 0), 0),
        apiTransferBytes: api.reduce((s, a) => s + (a.encodedBytes || 0), 0),
        duplicateGetApiCalls,
        pageErrors: [...(errorsBySession.get(sessionId) || [])]
      };
    }
  };
}

async function waitForSettledUi(page, readyExpr, label) {
  try {
    await page.wait(readyExpr, label);
  } catch (err) {
    const diag = await page
      .evaluate(
        `JSON.stringify({ href: location.href, text: (document.body?.innerText || '').slice(0, 400) })`
      )
      .catch(() => 'unavailable');
    throw Error(`${err.message} (${diag})`);
  }
  await delay(500);
}

async function waitForApiIdle(page, collector) {
  const deadline = performance.now() + 5000;
  while (collector.hasPendingApi(page.sessionId) && performance.now() < deadline) await delay(50);
  assert.equal(collector.hasPendingApi(page.sessionId), false, 'Timed out waiting for fixture API responses');
}

function summarizeRun(metrics, navPerf, readyMs, finalPath) {
  const apiCompleted = metrics.api.filter((a) => a.endMs !== null && !a.pathname.includes('/api/notifications/stream'));
  const apiWaterfallSpanMs = apiCompleted.length
    ? round(Math.max(...apiCompleted.map((a) => a.endMs)) - Math.min(...apiCompleted.map((a) => a.startMs)), 1)
    : 0;
  return {
    finalPath,
    readyMs: round(readyMs, 1),
    domContentLoadedMs: navPerf?.domContentLoadedMs ?? null,
    loadEventMs: navPerf?.loadEventMs ?? null,
    apiCount: metrics.apiCount,
    assetCount: metrics.assetCount,
    assetTransferBytes: metrics.assetTransferBytes,
    apiTransferBytes: metrics.apiTransferBytes,
    apiWaterfallSpanMs,
    duplicateGetApiCalls: metrics.duplicateGetApiCalls,
    pageErrors: metrics.pageErrors,
    api: metrics.api,
    assets: metrics.assets
  };
}

async function captureColdRoutes(browser, collector, baseUrl, identities, iterations = 2) {
  const routeDefs = [
    {
      key: 'developer_dashboard',
      role: 'developer',
      path: '/app/dashboard',
      readyExpr: "document.readyState === 'complete' && !!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')"
    },
    {
      key: 'developer_jobs',
      role: 'developer',
      path: '/app/jobs',
      readyExpr: "document.readyState === 'complete' && !!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')"
    },
    {
      key: 'recruiter_dashboard',
      role: 'recruiter',
      path: '/app/recruiter',
      readyExpr: "document.readyState === 'complete' && location.pathname.includes('/app/recruiter/dashboard') && !!document.querySelector('app-recruiter-dashboard .section-shell') && !document.querySelector('app-recruiter-dashboard .dashboard-loading')"
    },
    {
      key: 'admin_dashboard',
      role: 'admin',
      path: '/app/admin/dashboard',
      readyExpr: "document.readyState === 'complete' && !!document.querySelector('app-admin-dashboard-page') && !document.querySelector('.dash-skeleton-stack')"
    },
    {
      key: 'super_admin_dashboard',
      role: 'super_admin',
      path: '/super-admin/dashboard',
      readyExpr: "document.readyState === 'complete' && !!document.querySelector('app-super-admin-dashboard') && !document.querySelector('.sa-loading-panel') && document.body.innerText.includes('Organizations')"
    },
    {
      key: 'public_portfolio',
      role: null,
      path: '/p/p18g-dev',
      readyExpr: "document.readyState === 'complete' && !!document.querySelector('app-public-portfolio') && document.body.innerText.includes('Distributed Systems')"
    }
  ];

  const results = {};
  for (const def of routeDefs) {
    console.error('[p18g] Cold route:', def.key);
    const runs = [];
    for (let iter = 0; iter < iterations; iter++) {
      const actor = def.role ? identities[def.role] : null;
      const initScript = actor
        ? `localStorage.setItem('token', ${JSON.stringify(actor.token)});
           localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
        : '';
      const page = await browser.page({ init: initScript });
      collector.reset(page.sessionId);
      try {
        const startedAt = performance.now();
        await page.navigate(baseUrl + def.path);
        await waitForSettledUi(page, def.readyExpr, def.key);
        await waitForApiIdle(page, collector);
        const readyMs = performance.now() - startedAt;
        const navPerf = await page.evaluate(`(() => {
          const e = performance.getEntriesByType('navigation')[0];
          return {
            finalPath: location.pathname,
            domContentLoadedMs: e ? Math.round(e.domContentLoadedEventEnd) : null,
            loadEventMs: e ? Math.round(e.loadEventEnd) : null
          };
        })()`);
        const snap = collector.snapshot(page.sessionId);
        runs.push(summarizeRun(snap, navPerf, readyMs, navPerf.finalPath));
      } finally {
        await page.close();
      }
    }
    const lastRun = runs[runs.length - 1];
    results[def.key] = {
      requestedPath: def.path,
      iterations,
      medianReadyMs: median(runs.map((r) => r.readyMs)),
      medianDclMs: median(runs.map((r) => r.domContentLoadedMs || 0)),
      medianLoadMs: median(runs.map((r) => r.loadEventMs || 0)),
      apiCount: lastRun.apiCount,
      assetCount: lastRun.assetCount,
      assetTransferBytes: lastRun.assetTransferBytes,
      apiTransferBytes: lastRun.apiTransferBytes,
      apiWaterfallSpanMs: median(runs.map((r) => r.apiWaterfallSpanMs)),
      duplicateGetApiCalls: lastRun.duplicateGetApiCalls,
      pageErrors: runs.flatMap((r) => r.pageErrors),
      representativeRun: lastRun
    };
  }
  return results;
}

async function clickSpaLink(page, targetHref) {
  const clicked = await page.evaluate(`(() => {
    const links = Array.from(document.querySelectorAll('a[href]'));
    const match = links.find((a) => {
      try {
        return new URL(a.href, location.origin).pathname === ${JSON.stringify(targetHref)};
      } catch { return false; }
    });
    if (!match) return false;
    match.click();
    return true;
  })()`);
  assert.ok(clicked, 'Expected SPA link for ' + targetHref);
}

async function captureWarmJourneys(browser, collector, baseUrl, identities) {
  const journeys = [
    {
      role: 'developer',
      entry: '/app/dashboard',
      entryReady: "!!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')",
      steps: [
        { path: '/app/jobs', ready: "location.pathname === '/app/jobs' && !!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')" },
        { path: '/app/notifications', ready: "location.pathname === '/app/notifications' && !!document.querySelector('app-notifications')" },
        { path: '/app/dashboard', ready: "location.pathname === '/app/dashboard' && !!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')" }
      ]
    },
    {
      role: 'recruiter',
      entry: '/app/recruiter/dashboard',
      entryReady: "!!document.querySelector('app-recruiter-dashboard .section-shell') && !document.querySelector('.dashboard-loading')",
      steps: [
        { path: '/app/recruiter/jobs', ready: "location.pathname === '/app/recruiter/jobs' && document.body.innerText.includes('Senior Engineer')" },
        { path: '/app/recruiter/profile', ready: "location.pathname === '/app/recruiter/profile' && !!document.querySelector('app-recruiter-profile') && !document.querySelector('app-recruiter-profile .skeleton')" },
        { path: '/app/recruiter/analytics', ready: "location.pathname === '/app/recruiter/analytics' && !!document.querySelector('app-recruiter-analytics')" },
        { path: '/app/recruiter/dashboard', ready: "location.pathname === '/app/recruiter/dashboard' && !!document.querySelector('app-recruiter-dashboard')" }
      ]
    },
    {
      role: 'admin',
      entry: '/app/admin/dashboard',
      entryReady: "!!document.querySelector('app-admin-dashboard-page') && !document.querySelector('.dash-skeleton-stack')",
      steps: [
        { path: '/app/admin/organization', ready: "location.pathname === '/app/admin/organization' && document.body.innerText.includes('Nexora Systems')" },
        { path: '/app/admin/organization/settings', ready: "location.pathname === '/app/admin/organization/settings' && !!document.querySelector('#name')" },
        { path: '/app/admin/recruiters', ready: "location.pathname === '/app/admin/recruiters' && document.body.innerText.includes('P18G Recruiter')" },
        { path: '/app/admin/performance', ready: "location.pathname === '/app/admin/performance' && !!document.querySelector('app-admin-performance')" },
        { path: '/app/admin/dashboard', ready: "location.pathname === '/app/admin/dashboard' && !!document.querySelector('app-admin-dashboard-page')" }
      ]
    },
    {
      role: 'super_admin',
      entry: '/super-admin/dashboard',
      entryReady: "!!document.querySelector('app-super-admin-dashboard') && !document.querySelector('.sa-loading-panel') && document.body.innerText.includes('Organizations')",
      steps: [
        { path: '/super-admin/organizations', ready: "location.pathname === '/super-admin/organizations' && document.body.innerText.includes('Nexora Systems')" },
        { path: '/super-admin/admins', ready: "location.pathname === '/super-admin/admins' && document.body.innerText.includes('P18G Admin')" },
        { path: '/super-admin/recruiters', ready: "location.pathname === '/super-admin/recruiters' && document.body.innerText.includes('P18G Recruiter')" },
        { path: '/super-admin/analytics', ready: "location.pathname === '/super-admin/analytics' && !!document.querySelector('app-sa-analytics')" },
        { path: '/super-admin/health', ready: "location.pathname === '/super-admin/health' && !!document.querySelector('app-sa-system-health')" },
        { path: '/super-admin/dashboard', ready: "location.pathname === '/super-admin/dashboard' && !!document.querySelector('app-super-admin-dashboard')" }
      ]
    }
  ];

  const output = {};
  for (const journey of journeys) {
    const actor = identities[journey.role];
    const page = await browser.page({
      init: `localStorage.setItem('token', ${JSON.stringify(actor.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
    });
    const stepResults = [];
    try {
      collector.reset(page.sessionId);
      const entryStart = performance.now();
      await page.navigate(baseUrl + journey.entry);
      await waitForSettledUi(page, journey.entryReady, journey.role + ':entry');
      await waitForApiIdle(page, collector);
      const entryReadyMs = performance.now() - entryStart;
      const entrySnap = collector.snapshot(page.sessionId);
      stepResults.push({
        step: 'entry',
        path: journey.entry,
        ...summarizeRun(entrySnap, null, entryReadyMs, journey.entry)
      });

      for (const step of journey.steps) {
        collector.reset(page.sessionId);
        const start = performance.now();
        await clickSpaLink(page, step.path);
        await waitForSettledUi(page, step.ready, journey.role + ':' + step.path);
        await waitForApiIdle(page, collector);
        const readyMs = performance.now() - start;
        const navCount = await page.evaluate(`performance.getEntriesByType('navigation').length`);
        assert.equal(navCount, 1, 'Warm navigation must be client-side SPA routing without reload: ' + step.path);
        const snap = collector.snapshot(page.sessionId);
        stepResults.push({
          step: 'spa_nav',
          path: step.path,
          ...summarizeRun(snap, null, readyMs, step.path)
        });
      }

      const allGetApi = {};
      for (const s of stepResults) {
        for (const req of s.api) {
          if (req.method === 'GET') {
            allGetApi[req.fullPath] = (allGetApi[req.fullPath] || 0) + 1;
          }
        }
      }

      output[journey.role] = {
        totalSteps: stepResults.length,
        totalApiCalls: stepResults.reduce((s, r) => s + r.apiCount, 0),
        totalAssetTransferBytes: stepResults.reduce((s, r) => s + r.assetTransferBytes, 0),
        warmNavigationSteps: stepResults.filter((s) => s.step === 'spa_nav').map((s) => ({
          path: s.path,
          readyMs: s.readyMs,
          apiCount: s.apiCount,
          assetCount: s.assetCount,
          assetTransferBytes: s.assetTransferBytes
        })),
        apiFrequencyAcrossJourney: allGetApi,
        pageErrors: stepResults.flatMap((r) => r.pageErrors),
        steps: stepResults
      };
    } finally {
      await page.close();
    }
  }
  return output;
}

async function verifySessionTransitions(browser, collector, baseUrl, fixture) {
  const page = await browser.page({});
  collector.reset(page.sessionId);
  const signIn = async (email, target) => {
    if ((await page.evaluate('location.pathname')) !== '/auth/login') {
      await page.wait("!!document.querySelector('a[href=\"/auth/login\"]')", 'landing_sign_in_link');
      await clickSpaLink(page, '/auth/login');
    }
    await page.wait("!!document.querySelector('#login-password')", 'login_form');
    await page.evaluate(`(() => {
      for (const [id, value] of ${JSON.stringify([
        ['login-email', email],
        ['login-password', fixture.fixturePassword]
      ])}) {
        const input = document.getElementById(id);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('.auth-form button[type="submit"]').click();
    })()`);
    await waitForSettledUi(
      page,
      `location.pathname === ${JSON.stringify(target)} && !!localStorage.getItem('token')`,
      'signed_in:' + target
    );
  };
  const logout = async () => {
    await page.wait("!!document.querySelector('.avatar-button')", 'account_menu');
    await page.evaluate("document.querySelector('.avatar-button').click()");
    await page.wait("!!document.querySelector('.dropdown-item.logout')", 'logout_action');
    await page.evaluate("document.querySelector('.dropdown-item.logout').click()");
    await waitForSettledUi(
      page,
      "['/', '/auth/login'].includes(location.pathname) && !localStorage.getItem('token') && !localStorage.getItem('user') && " +
        "!JSON.parse(localStorage.getItem('devinsight_tenant_context') || '{}').organizationId",
      'logged_out_and_session_cleared'
    );
  };
  const checkOrganization = async (name, id) => {
    if ((await page.evaluate('location.pathname')) !== '/app/admin/organization') {
      await page.wait("!!document.querySelector('a[href=\"/app/admin/organization\"]')", 'organization_link');
      await clickSpaLink(page, '/app/admin/organization');
    }
    await waitForSettledUi(
      page,
      `location.pathname === '/app/admin/organization' && ` +
        `document.querySelector('app-organization-overview')?.innerText.includes(${JSON.stringify(name)}) && ` +
        `JSON.parse(localStorage.getItem('user')).organizationId === ${JSON.stringify(id)}`,
      'organization_data_for_current_session'
    );
  };

  try {
    await page.navigate(baseUrl + '/auth/login');
    const documentStart = await page.evaluate('performance.timeOrigin');
    await signIn(fixture.identities.developer.user.email, '/app/dashboard');
    await logout();
    await signIn(fixture.identities.admin.user.email, '/app/admin/dashboard');
    await checkOrganization('Nexora Systems', fixture.orgId);
    await logout();
    await signIn(fixture.otherAdminEmail, '/app/admin/dashboard');
    await checkOrganization('Helios Labs', fixture.otherOrgId);
    assert.equal(await page.evaluate("document.body.innerText.includes('Nexora Systems')"), false);
    await logout();
    assert.equal(await page.evaluate('performance.timeOrigin'), documentStart);
    await page.navigate(baseUrl + '/app/admin/organization');
    await page.wait("location.pathname === '/auth/login'", 'protected_link_after_logout');
    assert.deepEqual(collector.snapshot(page.sessionId).pageErrors, []);
    return { type: 'same_tab_logout_role_and_tenant_switch', passed: true };
  } finally {
    await page.close();
  }
}

async function runVerificationSuite(browser, collector, baseUrl, fixture) {
  const checks = [];

  // 1. Deep links & full refresh across affected routes
  const deepLinks = [
    { role: 'developer', path: '/app/dashboard', ready: "!!document.querySelector('app-dashboard')" },
    { role: 'developer', path: '/app/jobs', ready: "!!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')" },
    { role: 'developer', path: '/app/notifications', ready: "!!document.querySelector('app-notifications')" },
    { role: 'recruiter', path: '/app/recruiter/dashboard', ready: "!!document.querySelector('app-recruiter-dashboard')" },
    { role: 'recruiter', path: '/app/recruiter/jobs', ready: "document.body.innerText.includes('Senior Engineer')" },
    { role: 'recruiter', path: '/app/recruiter/profile', ready: "!!document.querySelector('app-recruiter-profile')" },
    { role: 'admin', path: '/app/admin/dashboard', ready: "!!document.querySelector('app-admin-dashboard-page')" },
    { role: 'admin', path: '/app/admin/organization', ready: "document.body.innerText.includes('Nexora Systems')" },
    { role: 'admin', path: '/app/admin/organization/settings', ready: "!!document.querySelector('#name')" },
    { role: 'admin', path: '/app/admin/recruiters', ready: "document.body.innerText.includes('P18G Recruiter')" },
    { role: 'admin', path: '/app/admin/performance', ready: "!!document.querySelector('app-admin-performance')" },
    { role: 'super_admin', path: '/super-admin/dashboard', ready: "!!document.querySelector('app-super-admin-dashboard')" },
    { role: 'super_admin', path: '/super-admin/organizations', ready: "document.body.innerText.includes('Nexora Systems')" },
    { role: 'super_admin', path: '/super-admin/admins', ready: "document.body.innerText.includes('P18G Admin')" },
    { role: 'super_admin', path: '/super-admin/analytics', ready: "!!document.querySelector('app-sa-analytics')" },
    { role: 'super_admin', path: '/super-admin/health', ready: "!!document.querySelector('app-sa-system-health')" },
    { role: null, path: '/p/p18g-dev', ready: "!!document.querySelector('app-public-portfolio')" }
  ];

  for (const dl of deepLinks) {
    const actor = dl.role ? fixture.identities[dl.role] : null;
    const page = await browser.page({
      init: actor
        ? `localStorage.setItem('token', ${JSON.stringify(actor.token)});
           localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
        : ''
    });
    collector.reset(page.sessionId);
    try {
      await page.navigate(baseUrl + dl.path);
      await waitForSettledUi(page, dl.ready, 'deepLink:' + dl.path);
      const beforeRefresh = await page.evaluate('performance.timeOrigin');
      await page.evaluate('location.reload()');
      await page.wait(`performance.timeOrigin !== ${beforeRefresh}`, 'new_document:' + dl.path);
      await waitForSettledUi(page, dl.ready, 'refresh:' + dl.path);
      const snap = collector.snapshot(page.sessionId);
      assert.equal(snap.pageErrors.length, 0, 'Uncaught page error on ' + dl.path + ': ' + snap.pageErrors.join('; '));
      checks.push({ type: 'deep_link_and_refresh', path: dl.path, role: dl.role || 'public', passed: true });
    } finally {
      await page.close();
    }
  }

  // 2. Role isolation and anonymous access checks
  {
    const dev = fixture.identities.developer;
    const page = await browser.page({
      init: `localStorage.setItem('token', ${JSON.stringify(dev.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(dev.user))});`
    });
    try {
      await page.navigate(baseUrl + '/app/admin/dashboard');
      await page.wait("location.pathname === '/app/dashboard'", 'dev_blocked_from_admin');
      await page.navigate(baseUrl + '/super-admin/dashboard');
      await page.wait("location.pathname === '/app/dashboard'", 'dev_blocked_from_super_admin');
    } finally {
      await page.close();
    }

    // Confirm a fresh, unauthenticated context is redirected to sign-in.
    const loggedOutPage = await browser.page({});
    try {
      await loggedOutPage.navigate(baseUrl + '/app/dashboard');
      await loggedOutPage.wait("location.pathname.startsWith('/auth/login')", 'logout_redirects_to_login');
      assert.deepEqual(collector.snapshot(loggedOutPage.sessionId).pageErrors, []);
      checks.push({ type: 'role_guard_and_anonymous_redirect', passed: true });
    } finally {
      await loggedOutPage.close();
    }
  }
  checks.push(await verifySessionTransitions(browser, collector, baseUrl, fixture));

  // 3. Delayed response race test on Admin Dashboard (stale 7d response must not overwrite 90d)
  {
    const admin = fixture.identities.admin;
    const page = await browser.page({
      init: `localStorage.setItem('token', ${JSON.stringify(admin.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(admin.user))});`
    });
    try {
      await page.navigate(baseUrl + '/app/admin/dashboard');
      await waitForSettledUi(
        page,
        "!!document.querySelector('app-admin-dashboard-page') && !document.querySelector('app-admin-dashboard-page app-admin-loader')",
        'race_admin_init'
      );
      const delayedRequestStarted = fixture.scheduleDelay('/performance', 1400, 'days=7');
      await page.evaluate(`(() => {
        const selects = Array.from(document.querySelectorAll('app-admin-dashboard-page select'));
        const daysSelect = selects[0];
        const opt7 = Array.from(daysSelect.options).find((o) => o.textContent.includes('7'));
        daysSelect.value = opt7.value;
        daysSelect.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await Promise.race([
        delayedRequestStarted,
        delay(6000, undefined, { ref: false }).then(() => assert.fail('The 7d request did not reach the delay fixture'))
      ]);
      await page.evaluate(`(() => {
        const selects = Array.from(document.querySelectorAll('app-admin-dashboard-page select'));
        const daysSelect = selects[0];
        const opt90 = Array.from(daysSelect.options).find((o) => o.textContent.includes('90'));
        daysSelect.value = opt90.value;
        daysSelect.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.wait("document.body.innerText.includes('90d')", 'race_admin_90d_rendered');
      await delay(1600);
      const scopeText = await page.evaluate(
        "Array.from(document.querySelectorAll('.overview-band__value')).map(e => e.textContent.trim()).join(' | ')"
      );
      assert.ok(scopeText.includes('90d') && !scopeText.includes('7d'), 'Stale 7d response overwrote 90d: ' + scopeText);
      assert.deepEqual(collector.snapshot(page.sessionId).pageErrors, []);
      checks.push({ type: 'delayed_response_race_safety', route: '/app/admin/dashboard', scopeText, passed: true });
    } finally {
      await page.close();
    }
  }

  // 4. Responsive & Light/Dark/System theme matrix
  const viewports = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 }
  ];
  const themes = ['light', 'dark', 'system'];
  const themeRoutes = [
    { role: 'developer', path: '/app/jobs', ready: "!!document.querySelector('app-jobs')" },
    { role: null, path: '/p/p18g-dev', ready: "!!document.querySelector('app-public-portfolio')" },
    { role: 'admin', path: '/app/admin/dashboard', ready: "!!document.querySelector('app-admin-dashboard-page')" },
    { role: 'recruiter', path: '/app/recruiter/dashboard', ready: "!!document.querySelector('app-recruiter-dashboard')" },
    { role: 'super_admin', path: '/super-admin/dashboard', ready: "!!document.querySelector('app-super-admin-dashboard')" }
  ];

  for (const vp of viewports) {
    for (const tr of themeRoutes) {
      const actor = tr.role ? fixture.identities[tr.role] : null;
      const page = await browser.page({
        width: vp.width,
        height: vp.height,
        init: actor
          ? `localStorage.setItem('token', ${JSON.stringify(actor.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
          : ''
      });
      collector.reset(page.sessionId);
      try {
        await page.navigate(baseUrl + tr.path);
        await waitForSettledUi(page, tr.ready, `${vp.name}:${tr.path}`);
        const overflow = await page.evaluate(
          `document.documentElement.scrollWidth - window.innerWidth`
        );
        assert.ok(overflow <= 1, `Horizontal overflow ${overflow}px on ${tr.path} at ${vp.width}x${vp.height}`);

        if (vp.name === 'desktop') {
          for (const themePref of themes) {
            await page.evaluate(`(() => {
              localStorage.setItem('devinsight_theme', ${JSON.stringify(themePref)});
            })()`);
            await page.navigate(baseUrl + tr.path);
            await waitForSettledUi(page, tr.ready, `theme:${themePref}:${tr.path}`);
            const attr = await page.evaluate(`document.documentElement.getAttribute('data-theme')`);
            const systemIsDark = await page.evaluate(
              `Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)`
            );
            const expectedResolved =
              themePref === 'system' ? (systemIsDark ? 'dark' : 'light') : themePref;
            assert.equal(attr, expectedResolved, `Expected data-theme=${expectedResolved} for pref=${themePref} on ${tr.path}`);
          }
        }
        const snap = collector.snapshot(page.sessionId);
        assert.equal(snap.pageErrors.length, 0, 'Page errors during responsive/theme check on ' + tr.path);
        assert.deepEqual(collector.snapshot(page.sessionId).pageErrors, []);
        checks.push({
          type: 'responsive_and_themes',
          viewport: vp.name,
          path: tr.path,
          overflowPx: overflow,
          passed: true
        });
      } finally {
        await page.close();
      }
    }
  }

  return checks;
}

function buildComparison(baseline, candidate, verificationChecks) {
  const bundleDeltaBytes = candidate.bundle.initialRawBytes - baseline.bundle.initialRawBytes;
  const bundleDeltaPct = pctDelta(baseline.bundle.initialRawBytes, candidate.bundle.initialRawBytes);
  const transferDeltaBytes = candidate.bundle.initialGzipBytes - baseline.bundle.initialGzipBytes;
  const transferDeltaPct = pctDelta(baseline.bundle.initialGzipBytes, candidate.bundle.initialGzipBytes);
  const waterfall = (run) =>
    run.api.map(({ method, pathname, startMs, endMs, status }) => ({ method, pathname, startMs, endMs, status }));

  const coldComparison = {};
  for (const key of Object.keys(baseline.coldRoutes)) {
    const b = baseline.coldRoutes[key];
    const c = candidate.coldRoutes[key];
    coldComparison[key] = {
      path: b.requestedPath,
      before: {
        readyMs: b.medianReadyMs,
        domContentLoadedMs: b.medianDclMs,
        loadEventMs: b.medianLoadMs,
        apiCount: b.apiCount,
        assetCount: b.assetCount,
        assetTransferBytes: b.assetTransferBytes,
        apiWaterfallSpanMs: b.apiWaterfallSpanMs,
        duplicateGetApiCalls: b.duplicateGetApiCalls,
        representativeApiWaterfall: waterfall(b.representativeRun),
        pageErrors: b.pageErrors.length
      },
      after: {
        readyMs: c.medianReadyMs,
        domContentLoadedMs: c.medianDclMs,
        loadEventMs: c.medianLoadMs,
        apiCount: c.apiCount,
        assetCount: c.assetCount,
        assetTransferBytes: c.assetTransferBytes,
        apiWaterfallSpanMs: c.apiWaterfallSpanMs,
        duplicateGetApiCalls: c.duplicateGetApiCalls,
        representativeApiWaterfall: waterfall(c.representativeRun),
        pageErrors: c.pageErrors.length
      },
      deltas: {
        readyMsPct: pctDelta(b.medianReadyMs, c.medianReadyMs),
        assetTransferPct: pctDelta(b.assetTransferBytes, c.assetTransferBytes),
        apiCountDelta: c.apiCount - b.apiCount,
        apiWaterfallSpanPct: pctDelta(b.apiWaterfallSpanMs, c.apiWaterfallSpanMs)
      }
    };
  }

  const warmComparison = {};
  for (const role of Object.keys(baseline.warmJourneys)) {
    const b = baseline.warmJourneys[role];
    const c = candidate.warmJourneys[role];
    warmComparison[role] = {
      before: {
        totalApiCalls: b.totalApiCalls,
        totalAssetTransferBytes: b.totalAssetTransferBytes,
        steps: b.warmNavigationSteps
      },
      after: {
        totalApiCalls: c.totalApiCalls,
        totalAssetTransferBytes: c.totalAssetTransferBytes,
        steps: c.warmNavigationSteps
      },
      deltas: {
        totalApiCallsDelta: c.totalApiCalls - b.totalApiCalls,
        totalAssetTransferPct: pctDelta(b.totalAssetTransferBytes, c.totalAssetTransferBytes),
        stepReadyDeltasPct: c.warmNavigationSteps.map((cs, idx) => ({
          path: cs.path,
          beforeMs: b.warmNavigationSteps[idx]?.readyMs ?? null,
          afterMs: cs.readyMs,
          deltaPct: pctDelta(b.warmNavigationSteps[idx]?.readyMs ?? 0, cs.readyMs)
        }))
      }
    };
  }

  return {
    measuredAt: new Date().toISOString(),
    environment: {
      node: process.version,
      os: process.platform,
      arch: process.arch,
      logicalCpus: os.cpus().length,
      memoryBytes: os.totalmem()
    },
    bundleComparison: {
      before: {
        initialRawBytes: baseline.bundle.initialRawBytes,
        initialMegabytesSI: baseline.bundle.initialMegabytesSI,
        initialGzipBytes: baseline.bundle.initialGzipBytes,
        initialAssetCount: baseline.bundle.initialAssetCount,
        lazyAssetCount: baseline.bundle.lazyAssetCount,
        lazyRawBytes: baseline.bundle.lazyRawBytes,
        lazyGzipBytes: baseline.bundle.lazyGzipBytes,
        overBudgetStylesheets: baseline.bundle.overBudgetStylesheets
      },
      after: {
        initialRawBytes: candidate.bundle.initialRawBytes,
        initialMegabytesSI: candidate.bundle.initialMegabytesSI,
        initialGzipBytes: candidate.bundle.initialGzipBytes,
        initialAssetCount: candidate.bundle.initialAssetCount,
        lazyAssetCount: candidate.bundle.lazyAssetCount,
        lazyRawBytes: candidate.bundle.lazyRawBytes,
        lazyGzipBytes: candidate.bundle.lazyGzipBytes,
        overBudgetStylesheets: candidate.bundle.overBudgetStylesheets
      },
      deltas: {
        initialRawBytes: bundleDeltaBytes,
        initialRawPct: bundleDeltaPct,
        initialGzipBytes: transferDeltaBytes,
        initialGzipPct: transferDeltaPct,
        belowFourMbBudget: candidate.bundle.initialRawBytes < 4_000_000,
        zeroStylesheetBudgetWarnings: candidate.bundle.overBudgetStylesheets.length === 0
      }
    },
    coldComparison,
    warmComparison,
    verificationChecks
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode || 'baseline';
  const distPath = args.dist;
  const outPath = args.out;
  assert.ok(['baseline', 'candidate', 'verify'].includes(mode), 'Unsupported --mode');
  assert.ok(distPath, '--dist is required');
  assert.ok(outPath, '--out is required');

  const bundle = analyzeCompiledDist(distPath);
  console.error('[p18g] Starting disposable Mongo...');
  const mongo = await startMongo({ replicaSet: 'platform-p18g' });
  console.error('[p18g] Mongo started, connecting mongoose...');
  let serverInfo;
  let browser;
  try {
    await mongoose.connect(mongo.uri);
    for (const model of MODEL_LIST) await model.init();
    await governance.requestWindow(`notifications:v1:rate:fixture:${randomBytes(32).toString('hex')}`, 1, 60000);
    await Settings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'organization' }
    });
    await settings.startSettingsSynchronization();

    console.error('[p18g] Seeding fixture...');
    const fixture = await seedFixture();
    console.error('[p18g] Creating fixture server...');
    const { app, scheduleDelay } = createFixtureServer(bundle.browserRoot);
    fixture.scheduleDelay = scheduleDelay;
    serverInfo = await listen(app);

    console.error('[p18g] Launching browser...');
    browser = await startBrowser();
    console.error('[p18g] Browser and Mongo ready at', serverInfo.url);
    const collector = attachPageMetrics(browser, serverInfo.url);

    let output;
    if (mode === 'baseline' || mode === 'candidate') {
      console.error('[p18g] Capturing cold routes...');
      const coldRoutes = await captureColdRoutes(browser, collector, serverInfo.url, fixture.identities, 2);
      console.error('[p18g] Cold routes done. Capturing warm journeys...');
      const warmJourneys = await captureWarmJourneys(browser, collector, serverInfo.url, fixture.identities);
      console.error('[p18g] Warm journeys done.');
      output = {
        mode,
        measuredAt: new Date().toISOString(),
        bundle,
        coldRoutes,
        warmJourneys
      };
    } else {
      assert.ok(args.baseline && args.candidate, '--baseline and --candidate are required in verify mode');
      const baseline = JSON.parse(fs.readFileSync(args.baseline, 'utf8'));
      const candidate = JSON.parse(fs.readFileSync(args.candidate, 'utf8'));
      const baselineBundle = args['baseline-dist']
        ? analyzeCompiledDist(args['baseline-dist'])
        : baseline.bundle;
      console.error('[p18g] Running verify suite...');
      const verificationChecks = await runVerificationSuite(browser, collector, serverInfo.url, fixture);
      output = {
        mode: 'verify',
        ...buildComparison({ ...baseline, bundle: baselineBundle }, { ...candidate, bundle }, verificationChecks)
      };
    }

    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
    console.log(JSON.stringify({ mode, outPath, ok: true, initialRawBytes: bundle.initialRawBytes }));
  } finally {
    if (browser) await browser.stop().catch(() => {});
    if (serverInfo?.server) {
      serverInfo.server.closeAllConnections();
      await new Promise((resolve) => serverInfo.server.close(resolve));
    }
    settings.stopSettingsSynchronization();
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
