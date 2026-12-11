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
const { verifyNavbarSearch } = require('./p18g2SearchVerification.cjs');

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

// Keep Jobs using the cached fixture listings and real endpoint while isolating optional courses.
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
  return sorted.length % 2 ? round(sorted[mid]) : round((sorted[mid - 1] + sorted[mid]) / 2);
}

function mean(values) {
  if (!values.length) return 0;
  return round(values.reduce((s, v) => s + v, 0) / values.length);
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function summarizeStats(values) {
  if (!values.length) {
    return { count: 0, p50: 0, median: 0, p95: 0, mean: 0, min: 0, max: 0, p25: 0, p75: 0, iqr: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const p25 = round(quantile(sorted, 0.25));
  const p50 = round(quantile(sorted, 0.5));
  const p75 = round(quantile(sorted, 0.75));
  const p95 = round(quantile(sorted, 0.95));
  return {
    count: values.length,
    p50,
    median: p50,
    p95,
    mean: mean(values),
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
    p25,
    p75,
    iqr: round(p75 - p25)
  };
}

const CONTROLLED_THIRD_PARTY_URLS = [
  'https://fonts.googleapis.com/*',
  'https://fonts.gstatic.com/*',
  'https://cdn.jsdelivr.net/*'
];

function parseRolePairsArg(spec) {
  if (!spec || typeof spec !== 'string') return {};
  const map = {};
  for (const part of spec.split(',')) {
    const [k, v] = part.trim().split('=');
    const num = Number(v);
    if (k && Number.isFinite(num) && num > 0) map[k.trim()] = Math.floor(num);
  }
  return map;
}

function pctDelta(before, after) {
  if (!before) return 0;
  return round(((after - before) / before) * 100, 2);
}

function analyzeCompiledDist(distPath) {
  const root = path.resolve(distPath);
  const browserRoot = path.join(root, 'browser');
  assert.ok(
    fs.existsSync(path.join(browserRoot, 'index.html')),
    'Missing browser/index.html in ' + root
  );
  const indexHtml = fs.readFileSync(path.join(browserRoot, 'index.html'), 'utf8');
  const initialNames = new Set(
    [...indexHtml.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => m[1])
  );
  const statsPath = path.join(root, 'stats.json');
  const stats = fs.existsSync(statsPath)
    ? JSON.parse(fs.readFileSync(statsPath, 'utf8'))
    : { outputs: {} };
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
      const outputMatch = Object.entries(stats.outputs || {}).find(
        ([file]) => path.basename(file) === name
      );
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
    topComponentStylesheets: componentStylesheets.slice(0, 10)
  };
}

async function seedFixture(searchVariant) {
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
    {
      _id: teamId,
      organizationId: orgId,
      name: 'Platform Core',
      slug: 'platform-core',
      createdBy: admin._id
    },
    {
      _id: teamTwoId,
      organizationId: orgId,
      name: 'Applied AI',
      slug: 'applied-ai',
      createdBy: admin._id
    }
  ]);

  await User.collection.insertMany([...actors, otherAdmin].map((user) => ({ ...user, password })));
  const otherDeveloperEmail = 'p18g-search-other@fixture.test';
  if (searchVariant) {
    const otherDeveloperId = id();
    await User.collection.insertOne({
      ...developer,
      _id: otherDeveloperId,
      email: otherDeveloperEmail,
      name: 'P18G Search Developer',
      organizationId: otherOrgId,
      githubUsername: 'p18g-search-other',
      activeGithubUsername: 'p18g-search-other',
      isPublic: false,
      password
    });
    await Membership.create({
      userId: otherDeveloperId,
      organizationId: otherOrgId,
      role: 'member',
      status: 'active'
    });
  }

  await Membership.create([
    { userId: admin._id, organizationId: orgId, role: 'admin', status: 'active' },
    { userId: otherAdmin._id, organizationId: otherOrgId, role: 'admin', status: 'active' },
    { userId: developer._id, organizationId: orgId, role: 'member', status: 'active' },
    { userId: developer._id, organizationId: orgId, teamId, role: 'member', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, role: 'member', status: 'active' },
    { userId: recruiter._id, organizationId: orgId, teamId, role: 'manager', status: 'active' },
    {
      userId: recruiter._id,
      organizationId: orgId,
      teamId: teamTwoId,
      role: 'member',
      status: 'active'
    }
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
    actors.map(
      ({
        _id,
        name,
        email,
        role,
        organizationId,
        githubUsername,
        activeCareerStack,
        activeExperienceLevel,
        sessionRevision
      }) => [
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
      ]
    )
  );

  return {
    orgId: String(orgId),
    otherOrgId: String(otherOrgId),
    teamId: String(teamId),
    identities,
    fixturePassword,
    otherDeveloperEmail,
    searchVariant,
    otherAdminEmail: otherAdmin.email
  };
}

function createFixtureServer(browserRoot) {
  const oneTimeDelays = [];
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const idx = oneTimeDelays.findIndex(
      (rule) =>
        req.path.includes(rule.pathMatch) &&
        (!rule.queryMatch || req.originalUrl.includes(rule.queryMatch))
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

const SHELL_OPTIONAL_API_PATTERNS = [
  '/api/tenant/organizations',
  '/api/notifications',
  '/api/recruiter-hub/profile'
];

function classifyApiPath(pathname) {
  return SHELL_OPTIONAL_API_PATTERNS.some((p) => pathname.startsWith(p))
    ? 'optional_shell'
    : 'route_critical';
}

function attachPageMetrics(browser, allowedOrigins) {
  const requestsBySession = new Map();
  const externalBySession = new Map();
  const errorsBySession = new Map();

  const matchesOrigin = (url) => allowedOrigins.some((origin) => url.startsWith(origin + '/'));

  browser.on('Network.requestWillBeSent', (params, sessionId) => {
    const rawUrl = params?.request?.url || '';
    if (!sessionId || !rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return;

    if (!matchesOrigin(rawUrl)) {
      let ext = externalBySession.get(sessionId);
      if (!ext) {
        ext = new Map();
        externalBySession.set(sessionId, ext);
      }
      ext.set(params.requestId, {
        url: rawUrl,
        method: params.request.method,
        startPerfMs: params.timestamp * 1000,
        endPerfMs: null,
        failed: false,
        status: null
      });
      return;
    }

    let list = requestsBySession.get(sessionId);
    if (!list) {
      list = new Map();
      requestsBySession.set(sessionId, list);
    }
    const urlObj = new URL(rawUrl);
    const normalizedPath = urlObj.pathname.replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id');
    list.set(params.requestId, {
      requestId: params.requestId,
      method: params.request.method,
      pathname: normalizedPath,
      search: urlObj.search,
      fullPath: normalizedPath + urlObj.search,
      isApi: urlObj.pathname.startsWith('/api/'),
      apiRole: urlObj.pathname.startsWith('/api/') ? classifyApiPath(normalizedPath) : null,
      isAsset: /\.(?:js|css)$/.test(urlObj.pathname),
      initiatorType: params?.initiator?.type || 'other',
      initiatorUrl: params?.initiator?.url ? new URL(params.initiator.url).pathname : null,
      startPerfMs: params.timestamp * 1000,
      responsePerfMs: null,
      endPerfMs: null,
      status: null,
      cacheStatus: 'network',
      encodedBytes: 0,
      failed: false
    });
  });

  browser.on('Network.responseReceived', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (rec) {
      rec.status = params.response.status;
      rec.responsePerfMs = params.timestamp * 1000;
      if (params.response.fromDiskCache) rec.cacheStatus = 'disk_cache';
      else if (params.response.fromPrefetchCache) rec.cacheStatus = 'prefetch_cache';
      else if (params.response.fromServiceWorker) rec.cacheStatus = 'service_worker';
      return;
    }
    const ext = externalBySession.get(sessionId)?.get(params?.requestId);
    if (ext) {
      ext.status = params.response.status;
    }
  });

  browser.on('Network.loadingFinished', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (rec) {
      rec.endPerfMs = params.timestamp * 1000;
      rec.encodedBytes = params.encodedDataLength || 0;
      if (rec.cacheStatus === 'network' && rec.encodedBytes === 0 && rec.status === 200) {
        rec.cacheStatus = 'memory_cache';
      }
      return;
    }
    const ext = externalBySession.get(sessionId)?.get(params?.requestId);
    if (ext) {
      ext.endPerfMs = params.timestamp * 1000;
    }
  });

  browser.on('Network.loadingFailed', (params, sessionId) => {
    const rec = requestsBySession.get(sessionId)?.get(params?.requestId);
    if (rec) {
      rec.failed = true;
      return;
    }
    const ext = externalBySession.get(sessionId)?.get(params?.requestId);
    if (ext) {
      ext.failed = true;
    }
  });

  browser.on('Runtime.exceptionThrown', (params, sessionId) => {
    let errs = errorsBySession.get(sessionId);
    if (!errs) {
      errs = [];
      errorsBySession.set(sessionId, errs);
    }
    errs.push(
      params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        'Runtime error'
    );
  });

  return {
    reset(sessionId) {
      requestsBySession.set(sessionId, new Map());
      externalBySession.set(sessionId, new Map());
      errorsBySession.set(sessionId, []);
    },
    hasPendingApi(sessionId) {
      return [...(requestsBySession.get(sessionId)?.values() || [])].some(
        (rec) =>
          rec.isApi && !rec.pathname.endsWith('/stream') && rec.endPerfMs === null && !rec.failed
      );
    },
    hasPendingCriticalApi(sessionId) {
      return [...(requestsBySession.get(sessionId)?.values() || [])].some(
        (rec) =>
          rec.isApi &&
          rec.apiRole === 'route_critical' &&
          !rec.pathname.endsWith('/stream') &&
          rec.endPerfMs === null &&
          !rec.failed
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
        apiRole: x.apiRole,
        initiatorType: x.initiatorType,
        initiatorUrl: x.initiatorUrl,
        startMs: round(x.startPerfMs - baseTime, 1),
        endMs: x.endPerfMs ? round(x.endPerfMs - baseTime, 1) : null,
        durationMs: x.endPerfMs ? round(x.endPerfMs - x.startPerfMs, 1) : null,
        status: x.status,
        cacheStatus: x.cacheStatus,
        encodedBytes: x.encodedBytes,
        failed: x.failed
      });
      const api = items.filter((x) => x.isApi).map(normalize);
      const assets = items.filter((x) => x.isAsset).map(normalize);
      const external = [...(externalBySession.get(sessionId)?.values() || [])].map((e) => ({
        url: e.url,
        method: e.method,
        startMs: baseTime ? round(e.startPerfMs - baseTime, 1) : 0,
        endMs: e.endPerfMs && baseTime ? round(e.endPerfMs - baseTime, 1) : null,
        durationMs: e.endPerfMs ? round(e.endPerfMs - e.startPerfMs, 1) : null,
        status: e.status,
        failed: e.failed
      }));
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
        external,
        apiCount: api.length,
        criticalApiCount: api.filter((a) => a.apiRole === 'route_critical').length,
        optionalApiCount: api.filter((a) => a.apiRole === 'optional_shell').length,
        assetCount: assets.length,
        assetTransferBytes: assets.reduce((s, a) => s + (a.encodedBytes || 0), 0),
        apiTransferBytes: api.reduce((s, a) => s + (a.encodedBytes || 0), 0),
        duplicateGetApiCalls,
        pageErrors: [...(errorsBySession.get(sessionId) || [])]
      };
    }
  };
}

async function waitForInPageCondition(page, collector, readyExpr, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const done = await page.evaluate(readyExpr);
      if (done) return;
    } catch {
      /* Page navigating */
    }
    await delay(20);
  }
  const diag = await page
    .evaluate(
      `JSON.stringify({ href: location.href, readyState: document.readyState, text: (document.body?.innerText || '').slice(0, 350), html: (document.body?.innerHTML || '').slice(0, 400) })`
    )
    .catch(() => 'unavailable');
  const snap = collector ? collector.snapshot(page.sessionId) : null;
  const externalStalled = Boolean(
    snap && snap.apiCount === 0 && snap.external.some((e) => e.endMs === null && !e.failed)
  );
  const extra = snap
    ? JSON.stringify({
        assets: snap.assets.map((a) => ({ path: a.pathname, status: a.status, failed: a.failed })),
        api: snap.api.map((a) => ({ path: a.fullPath, status: a.status, failed: a.failed })),
        external: snap.external,
        pageErrors: snap.pageErrors
      })
    : '';
  const err = Error(`Browser state timeout: ${label} (${diag}) ${extra}`);
  err.externalStalled = externalStalled;
  err.external = snap?.external || [];
  throw err;
}

async function waitForApiIdle(page, collector, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs;
  while (collector.hasPendingApi(page.sessionId) && performance.now() < deadline) await delay(20);
  assert.equal(
    collector.hasPendingApi(page.sessionId),
    false,
    'Timed out waiting for fixture API responses'
  );
}

async function waitForSettledUi(page, readyExpr, label) {
  await waitForInPageCondition(page, null, readyExpr, label);
  await delay(500);
}

function summarizeRun(metrics, navPerf, timings, finalPath) {
  const apiCompleted = metrics.api.filter(
    (a) => a.endMs !== null && !a.pathname.includes('/api/notifications/stream')
  );
  const criticalCompleted = apiCompleted.filter((a) => a.apiRole === 'route_critical');
  const firstCriticalStart = criticalCompleted.length
    ? Math.min(...criticalCompleted.map((a) => a.startMs))
    : null;
  const lastCriticalEnd = criticalCompleted.length
    ? Math.max(...criticalCompleted.map((a) => a.endMs))
    : null;
  const firstApiStart = apiCompleted.length
    ? Math.min(...apiCompleted.map((a) => a.startMs))
    : null;
  const lastApiEnd = apiCompleted.length ? Math.max(...apiCompleted.map((a) => a.endMs)) : null;
  const apiWaterfallSpanMs = apiCompleted.length ? round(lastApiEnd - firstApiStart, 1) : 0;
  const criticalApiSpanMs = criticalCompleted.length
    ? round(lastCriticalEnd - firstCriticalStart, 1)
    : 0;

  return {
    finalPath,
    meaningfulReadyMs: round(timings.meaningfulReadyMs, 1),
    settledNoPadReadyMs: round(timings.settledNoPadReadyMs, 1),
    domContentLoadedMs: navPerf?.domContentLoadedMs ?? null,
    loadEventMs: navPerf?.loadEventMs ?? null,
    firstPaintMs: navPerf?.firstPaintMs ?? null,
    firstContentfulPaintMs: navPerf?.firstContentfulPaintMs ?? null,
    apiCount: metrics.apiCount,
    criticalApiCount: metrics.criticalApiCount,
    optionalApiCount: metrics.optionalApiCount,
    assetCount: metrics.assetCount,
    assetTransferBytes: metrics.assetTransferBytes,
    apiTransferBytes: metrics.apiTransferBytes,
    firstApiStartMs: firstApiStart,
    firstCriticalApiStartMs: firstCriticalStart,
    apiWaterfallSpanMs,
    criticalApiSpanMs,
    duplicateGetApiCalls: metrics.duplicateGetApiCalls,
    externalRequestCount: metrics.external.length,
    externalRequests: metrics.external,
    pageErrors: metrics.pageErrors,
    api: metrics.api,
    assets: metrics.assets
  };
}

const COLD_ROUTE_DEFS = [
  {
    key: 'developer_jobs',
    role: 'developer',
    path: '/app/jobs',
    iterations: 6,
    readyExpr:
      "document.readyState !== 'loading' && !!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')"
  },
  {
    key: 'recruiter_dashboard',
    role: 'recruiter',
    path: '/app/recruiter',
    iterations: 6,
    readyExpr:
      "document.readyState !== 'loading' && location.pathname.includes('/app/recruiter/dashboard') && !!document.querySelector('app-recruiter-dashboard .metric-grid') && !document.querySelector('app-recruiter-dashboard .dashboard-loading')"
  },
  {
    key: 'recruiter_dashboard_direct',
    role: 'recruiter',
    path: '/app/recruiter/dashboard',
    iterations: 6,
    readyExpr:
      "document.readyState !== 'loading' && location.pathname.includes('/app/recruiter/dashboard') && !!document.querySelector('app-recruiter-dashboard .metric-grid') && !document.querySelector('app-recruiter-dashboard .dashboard-loading')"
  },
  {
    key: 'developer_dashboard',
    role: 'developer',
    path: '/app/dashboard',
    iterations: 4,
    readyExpr:
      "document.readyState !== 'loading' && !!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')"
  },
  {
    key: 'admin_dashboard',
    role: 'admin',
    path: '/app/admin/dashboard',
    iterations: 4,
    readyExpr:
      "document.readyState !== 'loading' && !!document.querySelector('app-admin-dashboard-page') && !document.querySelector('.dash-skeleton-stack')"
  },
  {
    key: 'super_admin_dashboard',
    role: 'super_admin',
    path: '/super-admin/dashboard',
    iterations: 4,
    readyExpr:
      "document.readyState !== 'loading' && !!document.querySelector('app-super-admin-dashboard') && !document.querySelector('.sa-loading-panel') && document.body.innerText.includes('Organizations')"
  },
  {
    key: 'public_portfolio',
    role: null,
    path: '/p/p18g-dev',
    iterations: 4,
    readyExpr:
      "document.readyState !== 'loading' && !!document.querySelector('app-public-portfolio') && document.body.innerText.includes('Distributed Systems')"
  }
];

const PERF_OBSERVER_INIT = `
  window.__p18gLcpMs = null;
  window.__p18gLongTasks = [];
  window.__p18gDrainLongTasks = () => {
    const items = window.__p18gLongTasks.slice();
    window.__p18gLongTasks.length = 0;
    return {
      count: items.length,
      totalMs: Math.round(items.reduce((s, x) => s + x.d, 0) * 10) / 10,
      maxMs: items.length ? Math.round(Math.max(...items.map((x) => x.d)) * 10) / 10 : 0
    };
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__p18gLcpMs = Math.round(entry.startTime * 10) / 10;
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__p18gLongTasks.push({
          s: Math.round(entry.startTime),
          d: Math.round(entry.duration * 10) / 10
        });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
`;

function diffRendererCounters(beforeMetrics, afterMetrics) {
  if (!beforeMetrics?.metrics || !afterMetrics?.metrics) return undefined;
  return Object.fromEntries(
    ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map((name) => [
      name,
      round(
        1000 *
          ((afterMetrics.metrics.find((m) => m.name === name)?.value || 0) -
            (beforeMetrics.metrics.find((m) => m.name === name)?.value || 0))
      )
    ])
  );
}

async function runSingleColdSample(
  browser,
  collector,
  baseUrl,
  identities,
  def,
  stallLog,
  controlThirdParty = false
) {
  const actor = def.role ? identities[def.role] : null;
  const initScript =
    PERF_OBSERVER_INIT +
    (actor
      ? `localStorage.setItem('token', ${JSON.stringify(actor.token)});
         localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
      : '');
  for (let attempt = 0; attempt < 2; attempt++) {
    const page = await browser.page({ init: initScript });
    if (controlThirdParty) {
      await page.command('Network.setBlockedURLs', { urls: CONTROLLED_THIRD_PARTY_URLS });
    }
    collector.reset(page.sessionId);
    try {
      await page.command('Performance.enable');
      const beforeMetrics = await page.command('Performance.getMetrics');
      const startedAt = performance.now();
      await page.navigate(baseUrl + def.path);
      await waitForInPageCondition(page, collector, def.readyExpr, def.key);
      const meaningfulReadyMs = performance.now() - startedAt;

      await waitForApiIdle(page, collector);
      const settledNoPadReadyMs = performance.now() - startedAt;
      const afterMetrics = await page.command('Performance.getMetrics');

      const navPerf = await page.evaluate(`(() => {
        const e = performance.getEntriesByType('navigation')[0];
        const paints = performance.getEntriesByType('paint');
        const fp = paints.find((p) => p.name === 'first-paint');
        const fcp = paints.find((p) => p.name === 'first-contentful-paint');
        return {
          finalPath: location.pathname,
          domContentLoadedMs: e ? Math.round(e.domContentLoadedEventEnd) : null,
          loadEventMs: e ? Math.round(e.loadEventEnd) : null,
          firstPaintMs: fp ? Math.round(fp.startTime) : null,
          firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : null,
          lcpMs: window.__p18gLcpMs ?? null,
          longTasks: window.__p18gDrainLongTasks ? window.__p18gDrainLongTasks() : null
        };
      })()`);
      const snap = collector.snapshot(page.sessionId);
      return {
        lcpMs: navPerf.lcpMs,
        longTasks: navPerf.longTasks,
        rendererWorkMs: diffRendererCounters(beforeMetrics, afterMetrics),
        ...summarizeRun(
          snap,
          navPerf,
          { meaningfulReadyMs, settledNoPadReadyMs },
          navPerf.finalPath
        )
      };
    } catch (err) {
      if (err.externalStalled && attempt === 0) {
        console.error(`[p18g.1] External CDN stall detected on ${def.key}, retrying once...`);
        stallLog?.push({ route: def.key, url: baseUrl + def.path, external: err.external });
        continue;
      }
      throw err;
    } finally {
      await page.close();
    }
  }
}

async function clickSpaLink(page, targetHref, readyExpression) {
  const clicked = await page.evaluate(`(() => {
    const links = Array.from(document.querySelectorAll('a[href]'));
    const match = links.find((a) => {
      try {
        return new URL(a.href, location.origin).pathname === ${JSON.stringify(targetHref)};
      } catch { return false; }
    });
    if (!match) return false;
    const ready = ${readyExpression ? `() => (${readyExpression})` : 'null'};
    if (ready) {
      const start = performance.now();
      window.__p18gWarmFrame = new Promise((resolve) => {
        function observe() {
          if (!ready()) {
            requestAnimationFrame(observe);
            return;
          }
          const domReadyMs = performance.now() - start;
          requestAnimationFrame(() => resolve({
            domReadyMs,
            nextFrameMs: performance.now() - start,
            documentNavigation: performance.getEntriesByType('navigation').map(entry => ({
              type: entry.type, domContentLoadedMs: entry.domContentLoadedEventEnd, loadEventMs: entry.loadEventEnd
            })),
            documentPaints: performance.getEntriesByType('paint').map(entry => ({
              name: entry.name, startMs: entry.startTime
            }))
          }));
        }
        requestAnimationFrame(observe);
      });
    }
    match.click();
    return true;
  })()`);
  assert.ok(clicked, 'Expected SPA link for ' + targetHref);
}

const WARM_JOURNEYS = [
  {
    role: 'developer',
    entry: '/app/dashboard',
    entryReady:
      "!!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')",
    steps: [
      {
        path: '/app/jobs',
        ready:
          "location.pathname === '/app/jobs' && !!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')"
      },
      {
        path: '/app/notifications',
        ready:
          "location.pathname === '/app/notifications' && !!document.querySelector('app-notifications')"
      },
      {
        path: '/app/dashboard',
        ready:
          "location.pathname === '/app/dashboard' && !!document.querySelector('app-dashboard') && !document.querySelector('app-dashboard .skeleton-card')"
      }
    ]
  },
  {
    role: 'recruiter',
    entry: '/app/recruiter/dashboard',
    entryReady:
      "!!document.querySelector('app-recruiter-dashboard .metric-grid') && !document.querySelector('.dashboard-loading')",
    steps: [
      {
        path: '/app/recruiter/jobs',
        ready:
          "location.pathname === '/app/recruiter/jobs' && document.body.innerText.includes('Senior Engineer')"
      },
      {
        path: '/app/recruiter/profile',
        ready:
          "location.pathname === '/app/recruiter/profile' && !!document.querySelector('app-recruiter-profile') && !document.querySelector('app-recruiter-profile .skeleton')"
      },
      {
        path: '/app/recruiter/analytics',
        ready:
          "location.pathname === '/app/recruiter/analytics' && !!document.querySelector('app-recruiter-analytics')"
      },
      {
        path: '/app/recruiter/dashboard',
        ready:
          "location.pathname === '/app/recruiter/dashboard' && !!document.querySelector('app-recruiter-dashboard .metric-grid')"
      }
    ]
  },
  {
    role: 'admin',
    entry: '/app/admin/dashboard',
    entryReady:
      "!!document.querySelector('app-admin-dashboard-page') && !document.querySelector('.dash-skeleton-stack')",
    steps: [
      {
        path: '/app/admin/organization',
        ready:
          "location.pathname === '/app/admin/organization' && document.body.innerText.includes('Nexora Systems')"
      },
      {
        path: '/app/admin/organization/settings',
        ready:
          "location.pathname === '/app/admin/organization/settings' && !!document.querySelector('#name')"
      },
      {
        path: '/app/admin/recruiters',
        ready:
          "location.pathname === '/app/admin/recruiters' && document.body.innerText.includes('P18G Recruiter')"
      },
      {
        path: '/app/admin/performance',
        ready:
          "location.pathname === '/app/admin/performance' && !!document.querySelector('app-admin-performance')"
      },
      {
        path: '/app/admin/dashboard',
        ready:
          "location.pathname === '/app/admin/dashboard' && !!document.querySelector('app-admin-dashboard-page')"
      }
    ]
  },
  {
    role: 'super_admin',
    entry: '/super-admin/dashboard',
    entryReady:
      "!!document.querySelector('app-super-admin-dashboard') && !document.querySelector('.sa-loading-panel') && document.body.innerText.includes('Organizations')",
    steps: [
      {
        path: '/super-admin/organizations',
        ready:
          "location.pathname === '/super-admin/organizations' && document.body.innerText.includes('Nexora Systems')"
      },
      {
        path: '/super-admin/admins',
        ready:
          "location.pathname === '/super-admin/admins' && document.body.innerText.includes('P18G Admin')"
      },
      {
        path: '/super-admin/recruiters',
        ready:
          "location.pathname === '/super-admin/recruiters' && document.body.innerText.includes('P18G Recruiter')"
      },
      {
        path: '/super-admin/analytics',
        ready:
          "location.pathname === '/super-admin/analytics' && !!document.querySelector('app-sa-analytics')"
      },
      {
        path: '/super-admin/health',
        ready:
          "location.pathname === '/super-admin/health' && !!document.querySelector('app-sa-system-health')"
      },
      {
        path: '/super-admin/dashboard',
        ready:
          "location.pathname === '/super-admin/dashboard' && !!document.querySelector('app-super-admin-dashboard')"
      }
    ]
  }
];

async function runSingleWarmJourney(
  browser,
  collector,
  baseUrl,
  identities,
  journey,
  stallLog,
  details = false,
  controlThirdParty = false
) {
  const actor = identities[journey.role];
  for (let attempt = 0; attempt < 2; attempt++) {
    const page = await browser.page({
      init:
        (details ? PERF_OBSERVER_INIT : '') +
        `localStorage.setItem('token', ${JSON.stringify(actor.token)});
         localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
    });
    if (controlThirdParty) {
      await page.command('Network.setBlockedURLs', { urls: CONTROLLED_THIRD_PARTY_URLS });
    }
    const stepResults = [];
    try {
      if (details) await page.command('Performance.enable');
      const beforeEntryMetrics = details ? await page.command('Performance.getMetrics') : null;
      collector.reset(page.sessionId);
      const entryStart = performance.now();
      await page.navigate(baseUrl + journey.entry);
      await waitForInPageCondition(page, collector, journey.entryReady, journey.role + ':entry');
      const entryMeaningfulMs = performance.now() - entryStart;
      await waitForApiIdle(page, collector);
      const entrySettledMs = performance.now() - entryStart;
      const afterEntryMetrics = details ? await page.command('Performance.getMetrics') : null;
      const entryDomPerf = details
        ? await page.evaluate(`(() => {
            const e = performance.getEntriesByType('navigation')[0];
            const paints = performance.getEntriesByType('paint');
            const fp = paints.find((p) => p.name === 'first-paint');
            const fcp = paints.find((p) => p.name === 'first-contentful-paint');
            return {
              domContentLoadedMs: e ? Math.round(e.domContentLoadedEventEnd) : null,
              loadEventMs: e ? Math.round(e.loadEventEnd) : null,
              firstPaintMs: fp ? Math.round(fp.startTime) : null,
              firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : null,
              lcpMs: window.__p18gLcpMs ?? null,
              longTasks: window.__p18gDrainLongTasks ? window.__p18gDrainLongTasks() : null
            };
          })()`)
        : null;
      const entrySnap = collector.snapshot(page.sessionId);
      stepResults.push({
        step: 'entry',
        rendererWorkMs: diffRendererCounters(beforeEntryMetrics, afterEntryMetrics),
        lcpMs: entryDomPerf?.lcpMs ?? null,
        longTasks: entryDomPerf?.longTasks ?? null,
        path: journey.entry,
        ...summarizeRun(
          entrySnap,
          entryDomPerf,
          { meaningfulReadyMs: entryMeaningfulMs, settledNoPadReadyMs: entrySettledMs },
          journey.entry
        )
      });

      const documentStart = await page.evaluate('performance.timeOrigin');
      const steps = details ? [...journey.steps, ...journey.steps] : journey.steps;
      for (const [index, step] of steps.entries()) {
        if (details) {
          await page.evaluate('window.__p18gDrainLongTasks && window.__p18gDrainLongTasks()');
        }
        const beforeMetrics = details ? await page.command('Performance.getMetrics') : null;
        collector.reset(page.sessionId);
        const start = performance.now();
        await clickSpaLink(page, step.path, details ? step.ready : undefined);
        await waitForInPageCondition(page, collector, step.ready, journey.role + ':' + step.path);
        const meaningfulReadyMs = performance.now() - start;
        await waitForApiIdle(page, collector);
        const settledNoPadReadyMs = performance.now() - start;
        const navCount = await page.evaluate(`performance.getEntriesByType('navigation').length`);
        assert.equal(await page.evaluate('performance.timeOrigin'), documentStart);
        assert.equal(
          navCount,
          1,
          'Warm navigation must be client-side SPA routing without reload: ' + step.path
        );
        const snap = collector.snapshot(page.sessionId);
        const browserTiming = details ? await page.evaluate('window.__p18gWarmFrame') : undefined;
        const longTasks = details ? await page.evaluate('window.__p18gDrainLongTasks()') : null;
        const afterMetrics = details ? await page.command('Performance.getMetrics') : null;
        const rendererWorkMs = diffRendererCounters(beforeMetrics, afterMetrics);
        stepResults.push({
          step: index < journey.steps.length ? 'spa_nav' : 'cached_spa_nav',
          browserTiming,
          rendererWorkMs,
          longTasks,
          path: step.path,
          ...summarizeRun(snap, null, { meaningfulReadyMs, settledNoPadReadyMs }, step.path)
        });
      }

      const warmSteps = stepResults.filter((s) => s.step === 'spa_nav');
      return {
        totalApiCalls: stepResults.reduce((s, r) => s + r.apiCount, 0),
        totalAssetTransferBytes: stepResults.reduce((s, r) => s + r.assetTransferBytes, 0),
        totalWarmMeaningfulMs: round(warmSteps.reduce((s, r) => s + r.meaningfulReadyMs, 0)),
        totalWarmSettledNoPadMs: round(warmSteps.reduce((s, r) => s + r.settledNoPadReadyMs, 0)),
        pageErrors: stepResults.flatMap((r) => r.pageErrors),
        steps: stepResults
      };
    } catch (err) {
      if (err.externalStalled && attempt === 0) {
        console.error(
          `[p18g.1] External CDN stall detected on warm ${journey.role}, retrying once...`
        );
        stallLog?.push({
          route: `warm:${journey.role}`,
          url: baseUrl + journey.entry,
          external: err.external
        });
        continue;
      }
      throw err;
    } finally {
      await page.close();
    }
  }
}

async function capturePairedComparison(
  browser,
  collector,
  baselineUrl,
  candidateUrl,
  identities,
  options = {}
) {
  const coldComparison = {};
  const externalStalls = [];
  for (const def of options.warmOnly ? [] : COLD_ROUTE_DEFS) {
    const pairsCount = options.coldPairsOverride || def.iterations;
    console.error(`[p18g.1] Paired alternating cold route: ${def.key} (${pairsCount} pairs)`);
    const baselineRuns = [];
    const candidateRuns = [];

    for (let i = 0; i < pairsCount; i++) {
      // ABBA alternating order eliminates directional drift and warm-up bias.
      const order = i % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
      for (const side of order) {
        const url = side === 'baseline' ? baselineUrl : candidateUrl;
        const run = await runSingleColdSample(
          browser,
          collector,
          url,
          identities,
          def,
          externalStalls,
          Boolean(options.controlThirdParty)
        );
        if (side === 'baseline') baselineRuns.push(run);
        else candidateRuns.push(run);
      }
    }

    const pairedMeaningfulDeltasMs = candidateRuns.map((c, idx) =>
      round(c.meaningfulReadyMs - baselineRuns[idx].meaningfulReadyMs, 1)
    );
    const pairedSettledDeltasMs = candidateRuns.map((c, idx) =>
      round(c.settledNoPadReadyMs - baselineRuns[idx].settledNoPadReadyMs, 1)
    );

    const bMeaningful = summarizeStats(baselineRuns.map((r) => r.meaningfulReadyMs));
    const cMeaningful = summarizeStats(candidateRuns.map((r) => r.meaningfulReadyMs));
    const bSettled = summarizeStats(baselineRuns.map((r) => r.settledNoPadReadyMs));
    const cSettled = summarizeStats(candidateRuns.map((r) => r.settledNoPadReadyMs));
    const bRep = baselineRuns[baselineRuns.length - 1];
    const cRep = candidateRuns[candidateRuns.length - 1];

    coldComparison[def.key] = {
      path: def.path,
      pairsCount,
      pattern: 'ABBA',
      before: {
        meaningfulReady: bMeaningful,
        settledNoPadReady: bSettled,
        medianDclMs: median(baselineRuns.map((r) => r.domContentLoadedMs || 0)),
        medianLoadMs: median(baselineRuns.map((r) => r.loadEventMs || 0)),
        medianFcpMs: median(baselineRuns.map((r) => r.firstContentfulPaintMs || 0)),
        medianFirstApiStartMs: median(baselineRuns.map((r) => r.firstApiStartMs || 0)),
        medianFirstCriticalApiStartMs: median(
          baselineRuns.map((r) => r.firstCriticalApiStartMs || 0)
        ),
        medianApiWaterfallSpanMs: median(baselineRuns.map((r) => r.apiWaterfallSpanMs)),
        medianCriticalApiSpanMs: median(baselineRuns.map((r) => r.criticalApiSpanMs)),
        apiCount: bRep.apiCount,
        criticalApiCount: bRep.criticalApiCount,
        optionalApiCount: bRep.optionalApiCount,
        assetCount: bRep.assetCount,
        assetTransferBytes: bRep.assetTransferBytes,
        duplicateGetApiCalls: bRep.duplicateGetApiCalls,
        externalRequestCount: bRep.externalRequestCount,
        externalRequests: bRep.externalRequests,
        pageErrors: baselineRuns.flatMap((r) => r.pageErrors),
        samples: baselineRuns.map((r) => ({
          meaningfulReadyMs: r.meaningfulReadyMs,
          settledNoPadReadyMs: r.settledNoPadReadyMs,
          firstApiStartMs: r.firstApiStartMs,
          firstCriticalApiStartMs: r.firstCriticalApiStartMs,
          apiWaterfallSpanMs: r.apiWaterfallSpanMs,
          criticalApiSpanMs: r.criticalApiSpanMs,
          assetCount: r.assetCount,
          apiCount: r.apiCount,
          externalRequestCount: r.externalRequestCount
        })),
        representativeApiWaterfall: bRep.api,
        representativeAssetWaterfall: bRep.assets
      },
      after: {
        meaningfulReady: cMeaningful,
        settledNoPadReady: cSettled,
        medianDclMs: median(candidateRuns.map((r) => r.domContentLoadedMs || 0)),
        medianLoadMs: median(candidateRuns.map((r) => r.loadEventMs || 0)),
        medianFcpMs: median(candidateRuns.map((r) => r.firstContentfulPaintMs || 0)),
        medianFirstApiStartMs: median(candidateRuns.map((r) => r.firstApiStartMs || 0)),
        medianFirstCriticalApiStartMs: median(
          candidateRuns.map((r) => r.firstCriticalApiStartMs || 0)
        ),
        medianApiWaterfallSpanMs: median(candidateRuns.map((r) => r.apiWaterfallSpanMs)),
        medianCriticalApiSpanMs: median(candidateRuns.map((r) => r.criticalApiSpanMs)),
        apiCount: cRep.apiCount,
        criticalApiCount: cRep.criticalApiCount,
        optionalApiCount: cRep.optionalApiCount,
        assetCount: cRep.assetCount,
        assetTransferBytes: cRep.assetTransferBytes,
        duplicateGetApiCalls: cRep.duplicateGetApiCalls,
        externalRequestCount: cRep.externalRequestCount,
        externalRequests: cRep.externalRequests,
        pageErrors: candidateRuns.flatMap((r) => r.pageErrors),
        samples: candidateRuns.map((r) => ({
          meaningfulReadyMs: r.meaningfulReadyMs,
          settledNoPadReadyMs: r.settledNoPadReadyMs,
          firstApiStartMs: r.firstApiStartMs,
          firstCriticalApiStartMs: r.firstCriticalApiStartMs,
          apiWaterfallSpanMs: r.apiWaterfallSpanMs,
          criticalApiSpanMs: r.criticalApiSpanMs,
          assetCount: r.assetCount,
          apiCount: r.apiCount,
          externalRequestCount: r.externalRequestCount
        })),
        representativeApiWaterfall: cRep.api,
        representativeAssetWaterfall: cRep.assets
      },
      deltas: {
        meaningfulMedianDeltaMs: round(cMeaningful.median - bMeaningful.median, 1),
        meaningfulMedianPct: pctDelta(bMeaningful.median, cMeaningful.median),
        pairedMeaningfulDeltasMs,
        medianPairedMeaningfulDeltaMs: median(pairedMeaningfulDeltasMs),
        settledNoPadMedianDeltaMs: round(cSettled.median - bSettled.median, 1),
        settledNoPadMedianPct: pctDelta(bSettled.median, cSettled.median),
        pairedSettledDeltasMs,
        medianPairedSettledDeltaMs: median(pairedSettledDeltasMs),
        assetCountDelta: cRep.assetCount - bRep.assetCount,
        assetTransferPct: pctDelta(bRep.assetTransferBytes, cRep.assetTransferBytes),
        apiCountDelta: cRep.apiCount - bRep.apiCount,
        externalRequestDelta: cRep.externalRequestCount - bRep.externalRequestCount
      }
    };
  }

  const warmComparison = {};
  const defaultWarmPairs = options.warmPairsCount !== undefined ? options.warmPairsCount : 3;
  const rolePairsMap = options.rolePairs || {};
  const rolesFilter = options.rolesFilter || null;
  const selectedJourneys = WARM_JOURNEYS.filter((j) => !rolesFilter || rolesFilter.has(j.role));
  const useWarmDetails = Boolean(options.warmDetails || options.warmOnly);

  for (const journey of selectedJourneys) {
    const warmPairsCount =
      rolePairsMap[journey.role] !== undefined ? rolePairsMap[journey.role] : defaultWarmPairs;
    if (warmPairsCount <= 0) continue;
    console.error(
      `[p18g.1] Paired alternating warm journey: ${journey.role} (${warmPairsCount} pairs)`
    );
    const baselineJourneys = [];
    const candidateJourneys = [];
    for (let i = 0; i < warmPairsCount; i++) {
      const order = i % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
      for (const side of order) {
        const url = side === 'baseline' ? baselineUrl : candidateUrl;
        const j = await runSingleWarmJourney(
          browser,
          collector,
          url,
          identities,
          journey,
          externalStalls,
          useWarmDetails,
          Boolean(options.controlThirdParty)
        );
        if (side === 'baseline') baselineJourneys.push(j);
        else candidateJourneys.push(j);
      }
    }

    const stepPaths = journey.steps.map((s) => s.path);
    const stepComparison = stepPaths.map((stepPath, idx) => {
      const bVals = baselineJourneys.map(
        (j) => j.steps.filter((s) => s.step === 'spa_nav')[idx].meaningfulReadyMs
      );
      const cVals = candidateJourneys.map(
        (j) => j.steps.filter((s) => s.step === 'spa_nav')[idx].meaningfulReadyMs
      );
      const bSettledVals = baselineJourneys.map(
        (j) => j.steps.filter((s) => s.step === 'spa_nav')[idx].settledNoPadReadyMs
      );
      const cSettledVals = candidateJourneys.map(
        (j) => j.steps.filter((s) => s.step === 'spa_nav')[idx].settledNoPadReadyMs
      );
      const bMed = median(bVals);
      const cMed = median(cVals);
      const bSettledMed = median(bSettledVals);
      const cSettledMed = median(cSettledVals);
      const repStep = candidateJourneys[candidateJourneys.length - 1].steps.filter(
        (s) => s.step === 'spa_nav'
      )[idx];
      const baseStep = baselineJourneys[baselineJourneys.length - 1].steps.filter(
        (s) => s.step === 'spa_nav'
      )[idx];
      return {
        path: stepPath,
        beforeMeaningfulMs: bMed,
        afterMeaningfulMs: cMed,
        meaningfulDeltaMs: round(cMed - bMed, 1),
        meaningfulDeltaPct: pctDelta(bMed, cMed),
        beforeSettledMs: bSettledMed,
        afterSettledMs: cSettledMed,
        settledDeltaMs: round(cSettledMed - bSettledMed, 1),
        beforeApiCount: baseStep.apiCount,
        afterApiCount: repStep.apiCount,
        beforeAssets: baseStep.assetCount,
        afterAssets: repStep.assetCount,
        afterAssetTransferBytes: repStep.assetTransferBytes
      };
    });

    const bTotalMed = median(baselineJourneys.map((j) => j.totalWarmMeaningfulMs));
    const cTotalMed = median(candidateJourneys.map((j) => j.totalWarmMeaningfulMs));
    const bSettledTotalMed = median(baselineJourneys.map((j) => j.totalWarmSettledNoPadMs));
    const cSettledTotalMed = median(candidateJourneys.map((j) => j.totalWarmSettledNoPadMs));

    const summarizeLap = (stepTag) => {
      const bSums = (fn) =>
        baselineJourneys.map((j) =>
          round(j.steps.filter((s) => s.step === stepTag).reduce((acc, s) => acc + (fn(s) || 0), 0))
        );
      const cSums = (fn) =>
        candidateJourneys.map((j) =>
          round(j.steps.filter((s) => s.step === stepTag).reduce((acc, s) => acc + (fn(s) || 0), 0))
        );
      const bFrames = bSums((s) => s.browserTiming?.nextFrameMs);
      const cFrames = cSums((s) => s.browserTiming?.nextFrameMs);
      const bHost = bSums((s) => s.meaningfulReadyMs);
      const cHost = cSums((s) => s.meaningfulReadyMs);
      const pairedFrameDeltas = cFrames.map((v, i) => round(v - bFrames[i]));
      const zeroByteCount = candidateJourneys.reduce(
        (acc, j) =>
          acc + j.steps.filter((s) => s.step === stepTag && s.assetTransferBytes === 0).length,
        0
      );
      const totalStepsCount = candidateJourneys.reduce(
        (acc, j) => acc + j.steps.filter((s) => s.step === stepTag).length,
        0
      );
      return {
        pairsCount: warmPairsCount,
        baselineFrame: summarizeStats(bFrames),
        candidateFrame: summarizeStats(cFrames),
        pairedFrameDelta: summarizeStats(pairedFrameDeltas),
        baselineHost: summarizeStats(bHost),
        candidateHost: summarizeStats(cHost),
        baselineScriptMs: summarizeStats(bSums((s) => s.rendererWorkMs?.ScriptDuration)),
        candidateScriptMs: summarizeStats(cSums((s) => s.rendererWorkMs?.ScriptDuration)),
        baselineStyleLayoutMs: summarizeStats(
          bSums(
            (s) =>
              (s.rendererWorkMs?.LayoutDuration || 0) + (s.rendererWorkMs?.RecalcStyleDuration || 0)
          )
        ),
        candidateStyleLayoutMs: summarizeStats(
          cSums(
            (s) =>
              (s.rendererWorkMs?.LayoutDuration || 0) + (s.rendererWorkMs?.RecalcStyleDuration || 0)
          )
        ),
        baselineLongTaskMs: summarizeStats(bSums((s) => s.longTasks?.totalMs)),
        candidateLongTaskMs: summarizeStats(cSums((s) => s.longTasks?.totalMs)),
        baselineApiWaterfallMs: summarizeStats(bSums((s) => s.apiWaterfallSpanMs)),
        candidateApiWaterfallMs: summarizeStats(cSums((s) => s.apiWaterfallSpanMs)),
        baselineApiCallsP50: median(bSums((s) => s.apiCount)),
        candidateApiCallsP50: median(cSums((s) => s.apiCount)),
        baselineInternalBytesP50: median(bSums((s) => s.assetTransferBytes)),
        candidateInternalBytesP50: median(cSums((s) => s.assetTransferBytes)),
        zeroByteSteps: zeroByteCount,
        totalSteps: totalStepsCount
      };
    };

    const summarizeStepByTag = (stepTag) =>
      stepPaths.map((stepPath, idx) => {
        const pick = (js, fn) => js.map((j) => fn(j.steps.filter((s) => s.step === stepTag)[idx]));
        const bFrames = pick(baselineJourneys, (s) => s.browserTiming?.nextFrameMs || 0);
        const cFrames = pick(candidateJourneys, (s) => s.browserTiming?.nextFrameMs || 0);
        const paired = cFrames.map((v, i) => round(v - bFrames[i]));
        return {
          path: stepPath,
          baselineFrame: summarizeStats(bFrames),
          candidateFrame: summarizeStats(cFrames),
          pairedFrameDelta: summarizeStats(paired),
          baselineScriptP50: median(
            pick(baselineJourneys, (s) => s.rendererWorkMs?.ScriptDuration || 0)
          ),
          candidateScriptP50: median(
            pick(candidateJourneys, (s) => s.rendererWorkMs?.ScriptDuration || 0)
          ),
          baselineStyleLayoutP50: median(
            pick(
              baselineJourneys,
              (s) =>
                (s.rendererWorkMs?.LayoutDuration || 0) +
                (s.rendererWorkMs?.RecalcStyleDuration || 0)
            )
          ),
          candidateStyleLayoutP50: median(
            pick(
              candidateJourneys,
              (s) =>
                (s.rendererWorkMs?.LayoutDuration || 0) +
                (s.rendererWorkMs?.RecalcStyleDuration || 0)
            )
          ),
          candidateAssetsP50: median(pick(candidateJourneys, (s) => s.assetCount || 0)),
          candidateInternalBytesP50: median(
            pick(candidateJourneys, (s) => s.assetTransferBytes || 0)
          )
        };
      });

    const entrySummary = useWarmDetails
      ? {
          path: journey.entry,
          baselineMeaningfulReady: summarizeStats(
            baselineJourneys.map((j) => j.steps[0].meaningfulReadyMs)
          ),
          candidateMeaningfulReady: summarizeStats(
            candidateJourneys.map((j) => j.steps[0].meaningfulReadyMs)
          ),
          baselineFcp: summarizeStats(
            baselineJourneys.map((j) => j.steps[0].firstContentfulPaintMs || 0)
          ),
          candidateFcp: summarizeStats(
            candidateJourneys.map((j) => j.steps[0].firstContentfulPaintMs || 0)
          ),
          baselineLcp: summarizeStats(baselineJourneys.map((j) => j.steps[0].lcpMs || 0)),
          candidateLcp: summarizeStats(candidateJourneys.map((j) => j.steps[0].lcpMs || 0)),
          baselineLongTaskMs: summarizeStats(
            baselineJourneys.map((j) => j.steps[0].longTasks?.totalMs || 0)
          ),
          candidateLongTaskMs: summarizeStats(
            candidateJourneys.map((j) => j.steps[0].longTasks?.totalMs || 0)
          )
        }
      : undefined;

    warmComparison[journey.role] = {
      ...(useWarmDetails ? { baselineJourneys, candidateJourneys } : {}),
      pairsCount: warmPairsCount,
      beforeTotalMeaningfulMs: bTotalMed,
      afterTotalMeaningfulMs: cTotalMed,
      totalMeaningfulDeltaMs: round(cTotalMed - bTotalMed, 1),
      totalMeaningfulDeltaPct: pctDelta(bTotalMed, cTotalMed),
      beforeTotalSettledMs: bSettledTotalMed,
      afterTotalSettledMs: cSettledTotalMed,
      beforeTotalApiCalls: baselineJourneys[baselineJourneys.length - 1].totalApiCalls,
      afterTotalApiCalls: candidateJourneys[candidateJourneys.length - 1].totalApiCalls,
      beforeAssetTransferBytes:
        baselineJourneys[baselineJourneys.length - 1].totalAssetTransferBytes,
      afterAssetTransferBytes:
        candidateJourneys[candidateJourneys.length - 1].totalAssetTransferBytes,
      pageErrors: [
        ...baselineJourneys.flatMap((j) => j.pageErrors),
        ...candidateJourneys.flatMap((j) => j.pageErrors)
      ],
      ...(useWarmDetails
        ? {
            entrySummary,
            lapSummary: {
              first: summarizeLap('spa_nav'),
              repeat: summarizeLap('cached_spa_nav')
            },
            stepSummary: {
              first: summarizeStepByTag('spa_nav'),
              repeat: summarizeStepByTag('cached_spa_nav')
            }
          }
        : {}),
      stepComparison
    };
  }

  return { coldComparison, warmComparison, externalStalls };
}

async function verifySessionTransitions(browser, collector, baseUrl, fixture, search = false) {
  const page = await browser.page({});
  collector.reset(page.sessionId);
  const signIn = async (email, target) => {
    if ((await page.evaluate('location.pathname')) !== '/auth/login') {
      await page.wait(
        '!!document.querySelector(\'a[href="/auth/login"]\')',
        'landing_sign_in_link'
      );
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

  try {
    if (search) {
      return await verifyNavbarSearch({
        browser,
        page,
        signIn,
        logout,
        snapshot: () => collector.snapshot(page.sessionId),
        navigateToLogin: () => page.navigate(baseUrl + '/auth/login'),
        emails: [fixture.identities.developer.user.email, fixture.otherDeveloperEmail],
        variant: fixture.searchVariant
      });
    }
    await page.navigate(baseUrl + '/auth/login');
    const documentStart = await page.evaluate('performance.timeOrigin');
    await signIn(fixture.identities.developer.user.email, '/app/dashboard');
    await logout();
    await signIn(fixture.identities.recruiter.user.email, '/app/recruiter/dashboard');
    await waitForSettledUi(
      page,
      "!!document.querySelector('app-recruiter-dashboard .metric-grid') && document.body.innerText.includes('Nexora Systems')",
      'recruiter_org_visible'
    );
    await logout();
    await signIn(fixture.identities.admin.user.email, '/app/admin/dashboard');
    await logout();
    assert.equal(await page.evaluate('performance.timeOrigin'), documentStart);
    await page.navigate(baseUrl + '/app/recruiter/dashboard');
    await page.wait("location.pathname.startsWith('/auth/login')", 'protected_link_after_logout');
    assert.deepEqual(collector.snapshot(page.sessionId).pageErrors, []);
    return { type: 'same_tab_logout_role_and_tenant_switch', passed: true };
  } finally {
    await page.close();
  }
}

async function runTargetedVerificationSuite(browser, collector, baseUrl, fixture) {
  const checks = [];

  // 1. Deep links & full refresh across affected routes and @defer tabs
  const deepLinks = [
    {
      role: 'developer',
      path: '/app/jobs',
      ready:
        "!!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')"
    },
    {
      role: 'developer',
      path: '/app/jobs?view=internal',
      ready:
        "!!document.querySelector('app-internal-jobs') && document.body.innerText.includes('Direct applications')"
    },
    {
      role: 'developer',
      path: '/app/dashboard',
      ready: "!!document.querySelector('app-dashboard')"
    },
    {
      role: 'recruiter',
      path: '/app/recruiter',
      ready:
        "location.pathname === '/app/recruiter/dashboard' && !!document.querySelector('app-recruiter-dashboard .metric-grid')"
    },
    {
      role: 'recruiter',
      path: '/app/recruiter/dashboard',
      ready: "!!document.querySelector('app-recruiter-dashboard .metric-grid')"
    },
    {
      role: 'recruiter',
      path: '/app/recruiter/jobs',
      ready: "document.body.innerText.includes('Senior Engineer')"
    },
    {
      role: 'recruiter',
      path: '/app/recruiter/profile',
      ready: "!!document.querySelector('app-recruiter-profile')"
    },
    {
      role: 'admin',
      path: '/app/admin/dashboard',
      ready: "!!document.querySelector('app-admin-dashboard-page')"
    },
    {
      role: 'super_admin',
      path: '/super-admin/dashboard',
      ready: "!!document.querySelector('app-super-admin-dashboard')"
    }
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
      assert.equal(
        snap.pageErrors.length,
        0,
        'Uncaught page error on ' + dl.path + ': ' + snap.pageErrors.join('; ')
      );
      checks.push({
        type: 'deep_link_and_refresh',
        path: dl.path,
        role: dl.role || 'public',
        passed: true
      });
    } finally {
      await page.close();
    }
  }

  // 2. Interactive Jobs view switch + deferred Navbar search check
  {
    const dev = fixture.identities.developer;
    const page = await browser.page({
      init: `localStorage.setItem('token', ${JSON.stringify(dev.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(dev.user))});`
    });
    collector.reset(page.sessionId);
    try {
      await page.navigate(baseUrl + '/app/jobs');
      await waitForSettledUi(
        page,
        "!!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')",
        'jobs_discover_initial'
      );
      await page.evaluate(
        `Array.from(document.querySelectorAll('button.tab-btn')).find(b => b.textContent.includes('Internal jobs')).click()`
      );
      await waitForSettledUi(
        page,
        "!!document.querySelector('app-internal-jobs') && document.body.innerText.includes('Direct applications')",
        'jobs_defer_internal_tab'
      );
      await page.evaluate(`(() => {
        const input = document.querySelector('[aria-label="Search workspace"]');
        if (!input?.checkVisibility()) throw Error('Expected a visible workspace search input');
        input.focus();
        input.value = 'Dash';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.wait(
        "Array.from(document.querySelectorAll('#workspace-search-results [role=option]')).some(option => option.innerText.includes('Dashboard') && option.checkVisibility())",
        'visible Dashboard search suggestion'
      );
      const snap = collector.snapshot(page.sessionId);
      assert.equal(snap.pageErrors.length, 0);
      checks.push({ type: 'jobs_defer_internal_and_navbar_search', passed: true });
    } finally {
      await page.close();
    }
  }

  // 3. Role & anonymous isolation
  {
    const dev = fixture.identities.developer;
    const page = await browser.page({
      init: `localStorage.setItem('token', ${JSON.stringify(dev.token)});
             localStorage.setItem('user', ${JSON.stringify(JSON.stringify(dev.user))});`
    });
    try {
      await page.navigate(baseUrl + '/app/recruiter/dashboard');
      await page.wait("location.pathname === '/app/dashboard'", 'dev_blocked_from_recruiter');
      await page.navigate(baseUrl + '/app/admin/dashboard');
      await page.wait("location.pathname === '/app/dashboard'", 'dev_blocked_from_admin');
    } finally {
      await page.close();
    }

    const loggedOutPage = await browser.page({});
    try {
      await loggedOutPage.navigate(baseUrl + '/app/recruiter/dashboard');
      await loggedOutPage.wait(
        "location.pathname.startsWith('/auth/login')",
        'logout_redirects_to_login'
      );
      checks.push({ type: 'role_guard_and_anonymous_redirect', passed: true });
    } finally {
      await loggedOutPage.close();
    }
  }

  checks.push(await verifySessionTransitions(browser, collector, baseUrl, fixture));
  checks.push(await verifySessionTransitions(browser, collector, baseUrl, fixture, true));

  // 4. Responsive & Light/Dark/System themes on affected routes
  const viewports = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 }
  ];
  const themes = ['light', 'dark', 'system'];
  const routes = [
    {
      role: 'developer',
      path: '/app/jobs',
      ready:
        "!!document.querySelector('app-jobs') && document.body.innerText.includes('Staff Frontend Architect')"
    },
    {
      role: 'recruiter',
      path: '/app/recruiter/dashboard',
      ready: "!!document.querySelector('app-recruiter-dashboard .metric-grid')"
    }
  ];
  for (const vp of viewports) {
    for (const r of routes) {
      const actor = fixture.identities[r.role];
      const page = await browser.page({
        width: vp.width,
        height: vp.height,
        init: `localStorage.setItem('token', ${JSON.stringify(actor.token)});
               localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
      });
      collector.reset(page.sessionId);
      try {
        await page.navigate(baseUrl + r.path);
        await waitForSettledUi(page, r.ready, `${vp.name}:${r.path}`);
        const overflow = await page.evaluate(
          'document.documentElement.scrollWidth - window.innerWidth'
        );
        assert.ok(
          overflow <= 1,
          `Horizontal overflow ${overflow}px on ${r.path} at ${vp.width}x${vp.height}`
        );
        if (vp.name === 'desktop') {
          for (const themePref of themes) {
            await page.evaluate(
              `localStorage.setItem('devinsight_theme', ${JSON.stringify(themePref)})`
            );
            await page.navigate(baseUrl + r.path);
            await waitForSettledUi(page, r.ready, `theme:${themePref}:${r.path}`);
            const attr = await page.evaluate(`document.documentElement.getAttribute('data-theme')`);
            const systemIsDark = await page.evaluate(
              `Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)`
            );
            const expected = themePref === 'system' ? (systemIsDark ? 'dark' : 'light') : themePref;
            assert.equal(attr, expected, `Theme mismatch on ${r.path}`);
          }
        }
        assert.deepEqual(collector.snapshot(page.sessionId).pageErrors, []);
        checks.push({
          type: 'responsive_and_themes',
          viewport: vp.name,
          path: r.path,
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode || 'compare';
  assert.ok(['diagnose', 'compare', 'verify', 'warm'].includes(mode), 'Unsupported --mode');
  const candidateDist = args['candidate-dist'] || args.dist;
  assert.ok(candidateDist, '--candidate-dist (or --dist) is required');
  const outPath = args.out;
  assert.ok(outPath, '--out is required');

  const candidateBundle = analyzeCompiledDist(candidateDist);
  let baselineBundle = null;
  if (mode !== 'verify') {
    assert.ok(args['baseline-dist'], '--baseline-dist is required for diagnose/compare');
    baselineBundle = analyzeCompiledDist(args['baseline-dist']);
  }

  console.error('[p18g.1] Starting disposable Mongo...');
  const mongo = await startMongo({ replicaSet: 'platform-p18g1' });
  let baselineServerInfo;
  let candidateServerInfo;
  let browser;
  try {
    await mongoose.connect(mongo.uri);
    for (const model of MODEL_LIST) await model.init();
    await governance.requestWindow(
      `notifications:v1:rate:fixture:${randomBytes(32).toString('hex')}`,
      1,
      60000
    );
    await Settings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'organization' }
    });
    await settings.startSettingsSynchronization();

    console.error('[p18g.1] Seeding fixture...');
    const fixture = await seedFixture(
      mode === 'verify' ? args['search-variant'] || 'primary' : null
    );

    const candidateFixture = createFixtureServer(candidateBundle.browserRoot);
    candidateServerInfo = await listen(candidateFixture.app);

    const allowedOrigins = [candidateServerInfo.url];
    if (baselineBundle) {
      const baselineFixture = createFixtureServer(baselineBundle.browserRoot);
      baselineServerInfo = await listen(baselineFixture.app);
      allowedOrigins.push(baselineServerInfo.url);
    }

    console.error('[p18g.1] Launching headless Edge/CDP browser...');
    browser = await startBrowser();
    const collector = attachPageMetrics(browser, allowedOrigins);

    let output;
    if (mode !== 'verify') {
      const rolesArg =
        typeof args.roles === 'string'
          ? new Set(
              args.roles
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            )
          : null;
      const rolePairs = parseRolePairsArg(args['role-pairs']);
      const paired = await capturePairedComparison(
        browser,
        collector,
        baselineServerInfo.url,
        candidateServerInfo.url,
        fixture.identities,
        {
          warmOnly: mode === 'warm' || Boolean(args['warm-only']),
          warmDetails: Boolean(args['warm-details']),
          controlThirdParty: Boolean(args['control-third-party']),
          coldPairsOverride: args.pairs ? Number(args.pairs) : undefined,
          warmPairsCount: args['warm-pairs'] !== undefined ? Number(args['warm-pairs']) : 3,
          rolePairs,
          rolesFilter: rolesArg
        }
      );

      output = {
        mode,
        measuredAt: new Date().toISOString(),
        controls: {
          controlThirdParty: Boolean(args['control-third-party']),
          blockedThirdPartyPatterns: args['control-third-party'] ? CONTROLLED_THIRD_PARTY_URLS : []
        },
        environment: {
          node: process.version,
          os: process.platform,
          arch: process.arch,
          logicalCpus: os.cpus().length,
          memoryBytes: os.totalmem()
        },
        bundleComparison: {
          before: {
            initialRawBytes: baselineBundle.initialRawBytes,
            initialMegabytesSI: baselineBundle.initialMegabytesSI,
            initialGzipBytes: baselineBundle.initialGzipBytes,
            initialAssetCount: baselineBundle.initialAssetCount,
            lazyAssetCount: baselineBundle.lazyAssetCount,
            lazyRawBytes: baselineBundle.lazyRawBytes,
            lazyGzipBytes: baselineBundle.lazyGzipBytes,
            overBudgetStylesheets: baselineBundle.overBudgetStylesheets
          },
          after: {
            initialRawBytes: candidateBundle.initialRawBytes,
            initialMegabytesSI: candidateBundle.initialMegabytesSI,
            initialGzipBytes: candidateBundle.initialGzipBytes,
            initialAssetCount: candidateBundle.initialAssetCount,
            lazyAssetCount: candidateBundle.lazyAssetCount,
            lazyRawBytes: candidateBundle.lazyRawBytes,
            lazyGzipBytes: candidateBundle.lazyGzipBytes,
            overBudgetStylesheets: candidateBundle.overBudgetStylesheets
          },
          deltas: {
            initialRawBytes: candidateBundle.initialRawBytes - baselineBundle.initialRawBytes,
            initialRawPct: pctDelta(
              baselineBundle.initialRawBytes,
              candidateBundle.initialRawBytes
            ),
            initialGzipBytes: candidateBundle.initialGzipBytes - baselineBundle.initialGzipBytes,
            initialGzipPct: pctDelta(
              baselineBundle.initialGzipBytes,
              candidateBundle.initialGzipBytes
            ),
            belowFourMbBudget: candidateBundle.initialRawBytes < 4_000_000,
            zeroStylesheetBudgetWarnings: candidateBundle.overBudgetStylesheets.length === 0
          }
        },
        ...paired
      };
    } else {
      const verify = args.p184
        ? require('./p184BrowserVerification.cjs').verifyP184
        : runTargetedVerificationSuite;
      const checks = await verify(browser, collector, candidateServerInfo.url, fixture);
      output = {
        mode: 'verify',
        measuredAt: new Date().toISOString(),
        bundle: {
          initialRawBytes: candidateBundle.initialRawBytes,
          initialGzipBytes: candidateBundle.initialGzipBytes,
          initialAssetCount: candidateBundle.initialAssetCount,
          lazyAssetCount: candidateBundle.lazyAssetCount,
          overBudgetStylesheets: candidateBundle.overBudgetStylesheets
        },
        checks,
        passedCount: checks.filter((c) => c.passed).length,
        totalChecks: checks.length
      };
    }

    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
    if (args.p184) assert.equal(output.passedCount, output.totalChecks, 'P1.8.4 browser checks');
    console.log(
      JSON.stringify({ mode, outPath, ok: true, initialRawBytes: candidateBundle.initialRawBytes })
    );
  } finally {
    if (browser) await browser.stop().catch(() => {});
    for (const s of [baselineServerInfo, candidateServerInfo]) {
      if (s?.server) {
        s.server.closeAllConnections();
        await new Promise((resolve) => s.server.close(resolve));
      }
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
