'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const mongoose = require('../../../node_modules/mongoose');
const bcrypt = require('../../../node_modules/bcryptjs');
const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

const User = require('../../../src/modules/auth/models/user');
const Organization = require('../../../src/modules/admin/models/organization');
const Membership = require('../../../src/modules/admin/models/membership');
const Team = require('../../../src/modules/admin/models/team');
const Job = require('../../../src/modules/recruiter/models/Job');
const Analysis = require('../../../src/modules/skill-gap/models/analysis');
const ResumeAnalysis = require('../../../src/modules/resume/models/resumeAnalysis');
const AuditLog = require('../../../src/modules/admin/models/auditLog');
const Invitation = require('../../../src/modules/admin/models/invitation');
const PlatformSettings = require('../../../src/modules/super-admin/models/platformSettings');

const rootDir = path.resolve(__dirname, '../../../../');
const backendDir = path.join(rootDir, 'backend');
const distDir = path.join(rootDir, 'frontend', 'dist', 'frontend', 'browser');
const outDir = __dirname;
const shotsDir = path.join(outDir, 'screenshots');
const evidencePath = path.join(outDir, 'performance-browser-evidence.json');
const fixturePassword = 'QaOnly!Dpa2026';

function sha256File(relPath) {
  const buf = fs.readFileSync(path.join(rootDir, relPath));
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function resolvePlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean);
  const npxCache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx');
  if (fs.existsSync(npxCache)) {
    for (const entry of fs.readdirSync(npxCache)) {
      candidates.push(path.join(npxCache, entry, 'node_modules', 'playwright'));
      candidates.push(path.join(npxCache, entry, 'node_modules', 'playwright-core'));
    }
  }
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod?.chromium) return { mod, resolvedFrom: candidate };
    } catch {
      // Try next candidate.
    }
  }
  throw new Error('Playwright runtime not found.');
}

function resolveBrowserExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Chrome or Edge executable not found.');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2'
    }[ext] || 'application/octet-stream'
  );
}

function startProxyServer(apiPort, apiLog) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      if (urlObj.pathname.startsWith('/api/')) {
        const proxyReq = http.request(
          {
            hostname: 'localhost',
            port: apiPort,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: `localhost:${apiPort}` }
          },
          (proxyRes) => {
            apiLog.push({
              method: req.method,
              path: urlObj.pathname,
              query: urlObj.search,
              status: proxyRes.statusCode || 0
            });
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          }
        );
        proxyReq.on('error', (err) => {
          apiLog.push({ method: req.method, path: urlObj.pathname, status: 502, error: err.message });
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Proxy failed.' }));
        });
        req.on('close', () => {
          if (!req.complete) proxyReq.destroy();
        });
        res.on('close', () => {
          if (!res.writableEnded) proxyReq.destroy();
        });
        req.pipe(proxyReq);
        return;
      }

      const rel = decodeURIComponent(urlObj.pathname).replace(/^\/+/, '');
      const target = path.resolve(distDir, rel || 'index.html');
      const safe = target.startsWith(`${distDir}${path.sep}`) && fs.existsSync(target) && fs.statSync(target).isFile();
      const fileToSend = safe ? target : path.join(distDir, 'index.html');
      res.writeHead(200, { 'Content-Type': contentType(fileToSend), 'Cache-Control': 'no-store' });
      fs.createReadStream(fileToSend).pipe(res);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function waitForApiReady(port, child) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Express exited early with code ${child.exitCode}`);
    }
    try {
      await new Promise((resolve, reject) => {
        const req = http.get({ hostname: 'localhost', port, path: '/' }, (res) => {
          res.resume();
          res.statusCode === 200 ? resolve() : reject(new Error(`Status ${res.statusCode}`));
        });
        req.once('error', reject);
        req.setTimeout(15000, () => req.destroy(new Error('timeout')));
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error('Timed out waiting for Express API.');
}

async function seedFixture() {
  const passwordHash = await bcrypt.hash(fixturePassword, 10);
  const idKeys = [
    'orgA',
    'orgB',
    'orgC',
    'orgD',
    'orgE',
    'adminA',
    'adminB',
    'adminC',
    'adminD',
    'adminE',
    'recruiterA1',
    'recruiterA2',
    'recruiterC1',
    'recruiterD1',
    'developerA1',
    'developerA2',
    'developerB1',
    'teamA1',
    'teamA2',
    'teamB1',
    'teamC1',
    'teamD1',
    'jobA1',
    'jobA2',
    'jobB1',
    'jobC1'
  ];
  const ids = Object.fromEntries(idKeys.map((k) => [k, new mongoose.Types.ObjectId()]));
  const now = Date.now();

  await Organization.create([
    {
      _id: ids.orgA,
      name: 'Northwind Closure QA',
      slug: 'northwind-closure-qa',
      description: 'Multi-team disposable QA organization with populated + empty teams.',
      industry: 'Technology',
      isSuspended: false,
      ownerId: ids.adminA,
      createdBy: ids.adminA,
      dashboardConfig: {
        preferredDateRangeDays: 30,
        defaultTeamId: ids.teamA1,
        showKpiCards: true,
        showTeamAnalytics: true,
        showRecruiterPerformance: true,
        showJobTrends: true,
        showActivityFeed: true
      }
    },
    {
      _id: ids.orgB,
      name: 'Contoso Isolation QA',
      slug: 'contoso-isolation-qa',
      description: 'Isolated foreign tenant.',
      industry: 'Finance',
      isSuspended: false,
      ownerId: ids.adminB,
      createdBy: ids.adminB
    },
    {
      _id: ids.orgC,
      name: 'SoloOrg Closure QA',
      slug: 'soloorg-closure-qa',
      description: 'Single-team active organization.',
      industry: 'Software',
      isSuspended: false,
      ownerId: ids.adminC,
      createdBy: ids.adminC
    },
    {
      _id: ids.orgD,
      name: 'EmptyAnalytics QA',
      slug: 'emptyanalytics-qa',
      description: 'Active organization with zero candidate analyses.',
      industry: 'Software',
      isSuspended: false,
      ownerId: ids.adminD,
      createdBy: ids.adminD
    },
    {
      _id: ids.orgE,
      name: 'Suspended QA Org',
      slug: 'suspended-qa-org',
      description: 'Suspended organization for middleware authorization check.',
      industry: 'Healthcare',
      isSuspended: true,
      ownerId: ids.adminE,
      createdBy: ids.adminE
    }
  ]);

  const makeUser = (id, name, email, role, orgId, isPublic = false) => ({
    _id: id,
    name,
    email,
    role,
    organizationId: orgId,
    password: passwordHash,
    authProvider: 'local',
    providers: ['local'],
    isVerified: true,
    emailVerified: true,
    isActive: true,
    isPublic,
    jobTitle: role === 'developer' ? 'Full Stack Engineer' : role === 'recruiter' ? 'Tech Recruiter' : 'Org Admin',
    score: role === 'developer' ? 84 : 0,
    careerStack: role === 'developer' ? 'Full Stack' : 'Backend',
    activeCareerStack: role === 'developer' ? 'Full Stack' : 'Backend',
    experienceLevel: '3-5 years',
    activeExperienceLevel: '3-5 years',
    location: 'Remote',
    skills: role === 'developer' ? ['TypeScript', 'Node.js', 'Angular', 'MongoDB'] : [],
    onboardingCompleted: true
  });

  await User.create([
    makeUser(ids.adminA, 'Northwind QA Admin', 'admin@northwind-closure.example.test', 'admin', ids.orgA),
    makeUser(ids.adminB, 'Contoso QA Admin', 'admin@contoso-closure.example.test', 'admin', ids.orgB),
    makeUser(ids.adminC, 'Solo QA Admin', 'admin@solo-closure.example.test', 'admin', ids.orgC),
    makeUser(ids.adminD, 'Empty QA Admin', 'admin@empty-closure.example.test', 'admin', ids.orgD),
    makeUser(ids.adminE, 'Suspended QA Admin', 'admin@suspended-closure.example.test', 'admin', ids.orgE),
    makeUser(ids.recruiterA1, 'Avery Recruiter', 'avery@northwind-closure.example.test', 'recruiter', ids.orgA),
    makeUser(ids.recruiterA2, 'Morgan Recruiter', 'morgan@northwind-closure.example.test', 'recruiter', ids.orgA),
    makeUser(ids.recruiterC1, 'Solo Recruiter', 'solo-rec@solo-closure.example.test', 'recruiter', ids.orgC),
    makeUser(ids.recruiterD1, 'Empty Recruiter', 'empty-rec@empty-closure.example.test', 'recruiter', ids.orgD),
    makeUser(ids.developerA1, 'Jordan Developer', 'jordan@northwind-closure.example.test', 'developer', ids.orgA, true),
    makeUser(ids.developerA2, 'Casey Developer', 'casey@northwind-closure.example.test', 'developer', ids.orgA, true),
    makeUser(ids.developerB1, 'Taylor Developer', 'taylor@contoso-closure.example.test', 'developer', ids.orgB, true)
  ]);

  await Team.create([
    {
      _id: ids.teamA1,
      organizationId: ids.orgA,
      name: 'Platform Team',
      slug: 'platform-team',
      description: 'Core platform team with candidate analysis events.',
      createdBy: ids.adminA
    },
    {
      _id: ids.teamA2,
      organizationId: ids.orgA,
      name: 'Quiet Product Team',
      slug: 'quiet-product-team',
      description: 'Product team with zero candidate analyses (genuine empty chart test).',
      createdBy: ids.adminA
    },
    {
      _id: ids.teamB1,
      organizationId: ids.orgB,
      name: 'Contoso Team',
      slug: 'contoso-team',
      createdBy: ids.adminB
    },
    {
      _id: ids.teamC1,
      organizationId: ids.orgC,
      name: 'Core Solo Team',
      slug: 'core-solo-team',
      createdBy: ids.adminC
    },
    {
      _id: ids.teamD1,
      organizationId: ids.orgD,
      name: 'Empty Team',
      slug: 'empty-team',
      createdBy: ids.adminD
    }
  ]);

  await Membership.create([
    { organizationId: ids.orgA, userId: ids.adminA, role: 'admin', status: 'active' },
    { organizationId: ids.orgA, userId: ids.recruiterA1, teamId: ids.teamA1, role: 'member', status: 'active' },
    { organizationId: ids.orgA, userId: ids.recruiterA2, teamId: ids.teamA2, role: 'member', status: 'active' },
    { organizationId: ids.orgB, userId: ids.adminB, role: 'admin', status: 'active' },
    { organizationId: ids.orgC, userId: ids.adminC, role: 'admin', status: 'active' },
    { organizationId: ids.orgC, userId: ids.recruiterC1, teamId: ids.teamC1, role: 'member', status: 'active' },
    { organizationId: ids.orgD, userId: ids.adminD, role: 'admin', status: 'active' },
    { organizationId: ids.orgD, userId: ids.recruiterD1, teamId: ids.teamD1, role: 'member', status: 'active' },
    { organizationId: ids.orgE, userId: ids.adminE, role: 'admin', status: 'active' }
  ]);

  await Job.create([
    {
      _id: ids.jobA1,
      organizationId: ids.orgA,
      recruiterId: ids.recruiterA1,
      teamId: ids.teamA1,
      title: 'QA Platform Engineer',
      role: 'Platform Engineer',
      description: 'Open platform requisition.',
      stack: 'Backend',
      requiredSkills: ['Node.js', 'MongoDB'],
      status: 'open',
      published: true,
      createdAt: new Date(now - 2 * 86400000),
      updatedAt: new Date(now - 2 * 86400000)
    },
    {
      _id: ids.jobA2,
      organizationId: ids.orgA,
      recruiterId: ids.recruiterA2,
      teamId: ids.teamA2,
      title: 'QA Product Engineer',
      role: 'Full Stack Engineer',
      description: 'Draft product requisition.',
      stack: 'Full Stack',
      requiredSkills: ['Angular', 'TypeScript'],
      status: 'draft',
      published: false,
      createdAt: new Date(now - 35 * 86400000),
      updatedAt: new Date(now - 35 * 86400000)
    },
    {
      _id: ids.jobB1,
      organizationId: ids.orgB,
      recruiterId: ids.adminB,
      teamId: ids.teamB1,
      title: 'Contoso Secret Architect',
      role: 'Architect',
      description: 'Must never leak across organizations.',
      stack: 'AI/ML',
      requiredSkills: ['Python'],
      status: 'open',
      published: true
    },
    {
      _id: ids.jobC1,
      organizationId: ids.orgC,
      recruiterId: ids.recruiterC1,
      teamId: ids.teamC1,
      title: 'Solo Frontend Engineer',
      role: 'Frontend Engineer',
      description: 'Solo org role.',
      stack: 'Frontend',
      requiredSkills: ['Angular'],
      status: 'open',
      published: true
    }
  ]);

  await Analysis.create([
    {
      userId: ids.developerA1,
      githubScore: 81,
      skillScore: 79,
      readinessScore: 76,
      missingSkills: ['Kubernetes', 'System Design'],
      createdAt: new Date(now - 2 * 86400000),
      updatedAt: new Date(now - 2 * 86400000)
    },
    {
      userId: ids.developerA2,
      githubScore: 75,
      skillScore: 83,
      readinessScore: 82,
      missingSkills: ['Kubernetes', 'GraphQL'],
      createdAt: new Date(now - 86400000),
      updatedAt: new Date(now - 86400000)
    }
  ]);

  await ResumeAnalysis.create([
    {
      userId: ids.developerA1,
      fileId: new mongoose.Types.ObjectId(),
      fileName: 'jordan-qa-resume.pdf',
      fileSize: 24576,
      atsScore: 84,
      keywordDensity: 80,
      contentQuality: 85,
      formatScore: 88,
      analyzedAt: new Date(now - 2 * 86400000)
    },
    {
      userId: ids.developerA2,
      fileId: new mongoose.Types.ObjectId(),
      fileName: 'casey-qa-resume.pdf',
      fileSize: 22100,
      atsScore: 78,
      keywordDensity: 75,
      contentQuality: 79,
      formatScore: 82,
      analyzedAt: new Date(now - 86400000)
    }
  ]);

  await Invitation.create([
    {
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      name: 'Pending Platform Recruiter',
      email: 'pending-platform@northwind-closure.example.test',
      role: 'recruiter',
      token: 'qa-closure-pending-platform-token',
      status: 'pending',
      invitedBy: ids.adminA,
      expiresAt: new Date(now + 7 * 86400000),
      createdAt: new Date(now - 86400000)
    }
  ]);

  await AuditLog.create([
    {
      actor: ids.recruiterA1,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'RECRUITER_CANDIDATE_ANALYZED',
      method: 'POST',
      route: '/api/recruiter-hub/candidates/analyze',
      statusCode: 200,
      timestamp: new Date(now - 3600000),
      after: { candidateId: String(ids.developerA1) }
    },
    {
      actor: ids.recruiterA1,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'RECRUITER_CANDIDATE_ANALYZED',
      method: 'POST',
      route: '/api/recruiter-hub/candidates/analyze',
      statusCode: 200,
      timestamp: new Date(now - 3500000),
      after: { candidateId: String(ids.developerA2) }
    },
    {
      actor: ids.adminB,
      organizationId: ids.orgB,
      teamId: ids.teamB1,
      action: 'CONTOSO_ISOLATION_SENTINEL',
      method: 'POST',
      route: '/api/admin/qa-fixture',
      statusCode: 201,
      timestamp: new Date(now - 600000),
      after: { secret: 'contoso-only' }
    }
  ]);

  await PlatformSettings.create({ scope: 'global' });
  await require('../../../src/modules/integrations/services/integrationMongoGovernanceService').initialize();

  return { ids };
}

async function waitForSettled(page) {
  await page.waitForFunction(
    () => !document.querySelector('.loading-strip, .dash-skeleton-stack, .oc-loading-bar, .ps-loading-bar, .shared-loader'),
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(250);
}

async function loginViaUi(page, origin, email, password, expectedPathPart) {
  await page.goto(`${origin}/auth/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').waitFor();
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  const [loginRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST'),
    page.click('button[type="submit"]')
  ]);
  if (loginRes.status() !== 200) {
    const body = await loginRes.text().catch(() => '');
    assert.equal(loginRes.status(), 200, `Login failed for ${email}: status=${loginRes.status()} body=${body}`);
  }
  await page.waitForURL((url) => url.pathname.includes(expectedPathPart), { timeout: 15000 });
  await waitForSettled(page);
}

async function navigateSpa(page, origin, targetPath) {
  const clicked = await page.evaluate((href) => {
    const toggles = document.querySelectorAll('app-sidebar button.group-toggle[aria-expanded="false"]');
    for (const btn of toggles) btn.click();
    const link = document.querySelector(`a[href="${href}"]`);
    if (!link) return false;
    link.click();
    return true;
  }, targetPath);
  if (!clicked) {
    await page.goto(`${origin}${targetPath}`, { waitUntil: 'domcontentloaded' });
  } else {
    await page.waitForURL((u) => u.pathname === targetPath, { timeout: 10000 });
  }
}

async function measureLayout(page, label) {
  const metrics = await page.evaluate(() => {
    const docEl = document.documentElement;
    const vw = window.innerWidth;
    const clipped = [];
    for (const el of document.querySelectorAll('.ps-card, .ps-kpi-grid > *, .panel, .card, table')) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right > vw + 2) {
        clipped.push({ tag: el.tagName, cls: el.className, right: Math.round(rect.right), vw });
      }
    }
    return {
      theme: docEl.getAttribute('data-theme') || 'light',
      docClientWidth: docEl.clientWidth,
      docScrollWidth: docEl.scrollWidth,
      innerWidth: vw,
      horizontalOverflow: docEl.scrollWidth > vw + 1,
      clippedCount: clipped.length,
      clippedSample: clipped.slice(0, 5)
    };
  });
  return { label, ...metrics };
}

async function setUiTheme(page, targetTheme) {
  const current = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (current === targetTheme) return;
  const trigger = page.locator('button.theme-menu-trigger').first();
  if (await trigger.isVisible().catch(() => false)) {
    await trigger.click();
    const label = targetTheme === 'dark' ? 'Switch to Dark theme' : 'Switch to Light theme';
    await page.locator(`button[aria-label="${label}"]`).first().click();
    await page.waitForFunction((expected) => document.documentElement.getAttribute('data-theme') === expected, targetTheme, {
      timeout: 5000
    });
    await page.waitForTimeout(250);
  } else {
    await page.evaluate((mode) => {
      localStorage.setItem('devinsight_theme', mode);
      document.documentElement.setAttribute('data-theme', mode);
    }, targetTheme);
  }
}

async function main() {
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'Production bundle missing.');
  fs.mkdirSync(shotsDir, { recursive: true });

  const { mod: playwright, resolvedFrom } = resolvePlaywright();
  const executablePath = resolveBrowserExecutable();

  const gitRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  const checkedModules = {
    'backend/index.js': sha256File('backend/index.js'),
    'backend/src/modules/recruiter/services/matching/matchingService.js': sha256File(
      'backend/src/modules/recruiter/services/matching/matchingService.js'
    ),
    'backend/src/modules/admin/controllers/adminConsoleController.js': sha256File(
      'backend/src/modules/admin/controllers/adminConsoleController.js'
    ),
    'backend/src/modules/admin/services/adminConsoleService.js': sha256File(
      'backend/src/modules/admin/services/adminConsoleService.js'
    ),
    'backend/src/modules/admin/services/teamAnalyticsService.js': sha256File(
      'backend/src/modules/admin/services/teamAnalyticsService.js'
    )
  };

  const mongo = await startMongo({ replicaSet: 'dpa-p17b-final-closure' });
  const apiLog = [];
  const startupLogs = [];
  let apiChild = null;
  let proxy = null;
  let browser = null;

  try {
    const uri = new URL(mongo.uri);
    uri.pathname = '/dpa_p17b_final_closure';
    await mongoose.connect(uri.toString(), { serverSelectionTimeoutMS: 10000 });
    for (const Model of Object.values(mongoose.models)) {
      await Model.init();
    }
    const { ids } = await seedFixture();
    await mongoose.disconnect();

    const apiPort = await getFreePort();
    const childEnv = {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(apiPort),
      MONGODB_URI: uri.toString(),
      MONGO_URI: uri.toString(),
      JWT_SECRET: 'disposable-qa-p17b-closure-jwt-secret',
      JWT_ISSUER: 'devinsight-api',
      JWT_AUDIENCE: 'devinsight-web',
      REDIS_URL: '',
      UPSTASH_REDIS_HOST: '',
      UPSTASH_REDIS_TOKEN: '',
      WEEKLY_REPORT_PROCESS_ROLE: 'api',
      OTEL_TRACES_EXPORTER: 'none',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none'
    };
    delete childEnv.UPSTASH_REDIS_PORT;

    apiChild = spawn(process.execPath, [path.join(backendDir, 'index.js'), '--api-only'], {
      cwd: backendDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv
    });
    apiChild.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      startupLogs.push(s.trim());
    });
    apiChild.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      startupLogs.push(s.trim());
      process.stderr.write(`[express] ${s}`);
    });
    await waitForApiReady(apiPort, apiChild);
    proxy = await startProxyServer(apiPort, apiLog);
    const origin = `http://127.0.0.1:${proxy.port}`;

    browser = await playwright.chromium.launch({ headless: true, executablePath });

    const consoleErrors = [];
    const runtimeErrors = [];
    const unexpectedApiErrors = [];
    const expectedNegativeProbes = [];
    const layoutChecks = [];
    const screenshots = [];
    let allowExpectedFault = false;

    const attachMonitors = (page) => {
      page.route('**/*', (route) => {
        const reqUrl = new URL(route.request().url());
        if (reqUrl.origin === origin) return route.continue();
        return route.fulfill({
          status: 200,
          contentType: route.request().resourceType() === 'stylesheet' ? 'text/css' : 'text/plain',
          body: ''
        });
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          if (allowExpectedFault) expectedNegativeProbes.push({ console: msg.text() });
          else consoleErrors.push(msg.text());
        }
      });
      page.on('pageerror', (err) => runtimeErrors.push(err.message));
      page.on('response', (res) => {
        if (res.url().includes('/api/') && res.status() >= 400) {
          const rec = { url: new URL(res.url()).pathname, status: res.status() };
          if (allowExpectedFault) expectedNegativeProbes.push(rec);
          else unexpectedApiErrors.push(rec);
        }
      });
    };

    const shot = async (page, fileName) => {
      const target = path.join(shotsDir, fileName);
      await page.screenshot({ path: target, fullPage: true });
      screenshots.push(`backend/verification/admin/p1.7b-final-closure-2026-11-29/screenshots/${fileName}`);
    };

    // ── Context 1: Northwind Closure QA Admin ──────────────────────────
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await ctxA.addInitScript(() => {
      localStorage.setItem('devinsight_resume_prompt_permanent_dismiss', 'true');
      localStorage.setItem('devinsight_theme', 'light');
    });
    const page = await ctxA.newPage();
    page.setDefaultTimeout(15000);
    attachMonitors(page);

    await loginViaUi(page, origin, 'admin@northwind-closure.example.test', fixturePassword, '/app/admin/dashboard');

    // Verify All Teams on Dashboard as well even with saved defaultTeamId
    const dashTeamSelect = page.locator('app-admin-dashboard-page .panel--filters select').nth(1);
    assert.equal(await dashTeamSelect.inputValue(), '', 'Dashboard must initialize on All teams');

    // Navigate to /app/admin/performance (Populated Skill Gap Trends on All teams)
    const [initPerfRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/admin-console/performance') && r.request().method() === 'GET'),
      navigateSpa(page, origin, '/app/admin/performance')
    ]);
    assert.equal(initPerfRes.status(), 200);
    const initPerfJson = await initPerfRes.json();
    await page.locator('app-admin-performance').waitFor();
    await waitForSettled(page);

    const perfTeamSelect = page.locator('app-admin-performance select[title="Team filter"]');
    assert.equal(await perfTeamSelect.inputValue(), '', 'Performance page must default to All teams');
    const bodyTextAll = await page.locator('app-admin-performance').innerText();
    assert.ok(
      bodyTextAll.includes('Missing skills recorded in candidate analyses'),
      'Corrected Skill Gap Trends subtitle missing'
    );
    assert.ok(!bodyTextAll.includes('Contoso Secret Architect'), 'Tenant leakage detected');
    assert.deepEqual(
      initPerfJson.skillGapTrends,
      [
        { skill: 'Kubernetes', count: 2 },
        { skill: 'GraphQL', count: 1 },
        { skill: 'System Design', count: 1 }
      ],
      `Unexpected initial skillGapTrends: ${JSON.stringify(initPerfJson.skillGapTrends)}`
    );
    const skillCanvas = page.locator('canvas[aria-label="Skill Gap Trends"]');
    await skillCanvas.waitFor();
    const skillBox = await skillCanvas.boundingBox();
    assert.ok(skillBox && skillBox.width > 100 && skillBox.height > 100, 'Skill Gap Trends canvas missing dimensions');

    // Typography + 1-row filter check at 1440 & 1280
    const inspectUi = () =>
      page.evaluate(() => {
        const h1 = document.querySelector('app-admin-performance .ps-header__title');
        const selects = Array.from(document.querySelectorAll('app-admin-performance .ps-filters-grid select'));
        const tops = selects.map((s) => Math.round(s.getBoundingClientRect().top));
        const cs = h1 ? getComputedStyle(h1) : null;
        return {
          titleFontWeight: cs?.fontWeight,
          titleFontSize: cs?.fontSize,
          selectCount: selects.length,
          selectRowSpreadPx: tops.length ? Math.max(...tops) - Math.min(...tops) : null
        };
      });
    const ui1440 = await inspectUi();
    assert.equal(ui1440.titleFontWeight, '600');
    assert.equal(ui1440.selectCount, 5);
    assert.ok(ui1440.selectRowSpreadPx <= 2, '1440 filter bar wrapped');
    layoutChecks.push(await measureLayout(page, 'performance-populated-1440-light'));
    await shot(page, 'performance-populated-1440-light.png');

    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForSettled(page);
    const ui1280 = await inspectUi();
    assert.ok(ui1280.selectRowSpreadPx <= 2, '1280 filter bar wrapped');
    layoutChecks.push(await measureLayout(page, 'performance-populated-1280-light'));
    await shot(page, 'performance-populated-1280-light.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForSettled(page);

    // Individual-team selection (Platform Team -> populated)
    const [teamPopRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/admin-console/performance') &&
          r.url().includes(`teamId=${String(ids.teamA1)}`) &&
          r.request().method() === 'GET'
      ),
      perfTeamSelect.selectOption(String(ids.teamA1))
    ]);
    assert.equal(teamPopRes.status(), 200);
    const teamPopJson = await teamPopRes.json();
    assert.deepEqual(teamPopJson.skillGapTrends, [
      { skill: 'Kubernetes', count: 2 },
      { skill: 'GraphQL', count: 1 },
      { skill: 'System Design', count: 1 }
    ]);
    await waitForSettled(page);
    await skillCanvas.waitFor();
    await shot(page, 'performance-team-populated-1440-light.png');

    // Individual-team selection (Quiet Product Team -> genuine empty state from real API)
    const [teamEmptyRes] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/admin-console/performance') &&
          r.url().includes(`teamId=${String(ids.teamA2)}`) &&
          r.request().method() === 'GET'
      ),
      perfTeamSelect.selectOption(String(ids.teamA2))
    ]);
    assert.equal(teamEmptyRes.status(), 200);
    const teamEmptyJson = await teamEmptyRes.json();
    assert.deepEqual(teamEmptyJson.skillGapTrends, []);
    await waitForSettled(page);
    assert.ok(
      (await page.locator('app-admin-performance').innerText()).includes('No skill gap data in this period.'),
      'Genuine empty team state text missing'
    );
    assert.equal(await skillCanvas.count(), 0, 'Empty state must not render Skill Gap Trends canvas');
    await shot(page, 'performance-team-empty-1440-light.png');

    // Stale-response protection (switchMap cancels slow teamA1 when quickly switching to All teams '')
    let slowTeamResolved = false;
    const staleRoutePattern = `**/api/admin-console/performance*`;
    const staleHandler = async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.includes(`teamId=${String(ids.teamA1)}`)) {
        await new Promise((r) => setTimeout(r, 1100));
        slowTeamResolved = true;
      }
      await route.continue();
    };
    await page.route(staleRoutePattern, staleHandler);
    await perfTeamSelect.selectOption(String(ids.teamA1));
    await page.waitForTimeout(120);
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/admin-console/performance') &&
          !r.url().includes('teamId=') &&
          r.request().method() === 'GET'
      ),
      perfTeamSelect.selectOption('')
    ]);
    await waitForSettled(page);
    // Allow sufficient time for any uncanceled delayed network request to finish
    await page.waitForTimeout(1300);
    await page.unroute(staleRoutePattern, staleHandler);
    assert.equal(await perfTeamSelect.inputValue(), '', 'Stale response overwrote All teams selection');
    assert.equal(await skillCanvas.count(), 1, 'Populated canvas disappeared after stale window');
    await shot(page, 'performance-stale-protected-1440-light.png');

    // Loading state verification (skeleton during navigation + progressbar during refresh)
    const loadDelayHandler = async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    };
    await page.route(staleRoutePattern, loadDelayHandler);
    await page.locator('app-admin-performance button:has-text("Refresh")').click();
    await page.locator('app-admin-performance .ps-loading-bar[role="progressbar"]').waitFor({ state: 'visible' });
    await shot(page, 'performance-loading-1440-light.png');
    await page.waitForResponse((r) => r.url().includes('/api/admin-console/performance'));
    await waitForSettled(page);
    await page.unroute(staleRoutePattern, loadDelayHandler);

    // Error state + Retry and Recovery verification
    allowExpectedFault = true;
    const errHandler = async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Simulated Performance API outage' })
      });
    };
    await page.route(staleRoutePattern, errHandler);
    await page.locator('app-admin-performance button:has-text("Refresh")').click();
    const errAlert = page.locator('app-admin-performance .ps-alert--error[role="alert"]');
    await errAlert.waitFor({ state: 'visible' });
    const errText = await errAlert.innerText();
    assert.ok(errText.includes('Simulated Performance API outage'), `Unexpected error banner: ${errText}`);
    await shot(page, 'performance-error-1440-light.png');

    await page.unroute(staleRoutePattern, errHandler);
    allowExpectedFault = false;
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/admin-console/performance') && r.status() === 200),
      page.locator('app-admin-performance button:has-text("Refresh")').click()
    ]);
    await waitForSettled(page);
    assert.equal(await errAlert.count(), 0, 'Error alert did not clear on recovery');
    await skillCanvas.waitFor();
    await shot(page, 'performance-recovered-1440-light.png');

    // Desktop Dark + Mobile Light/Dark on /app/admin/performance
    await setUiTheme(page, 'dark');
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'performance-1440-dark'));
    await shot(page, 'performance-1440-dark.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'performance-390-dark'));
    await shot(page, 'performance-390-dark.png');

    await setUiTheme(page, 'light');
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'performance-390-light'));
    await shot(page, 'performance-390-light.png');
    await ctxA.close();

    // ── Context 2: Organization Switch -> EmptyAnalytics QA (Genuine Org-Wide Empty State) ─
    const ctxD = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await ctxD.addInitScript(() => {
      localStorage.setItem('devinsight_resume_prompt_permanent_dismiss', 'true');
      localStorage.setItem('devinsight_theme', 'light');
    });
    const pageD = await ctxD.newPage();
    pageD.setDefaultTimeout(15000);
    attachMonitors(pageD);
    await loginViaUi(pageD, origin, 'admin@empty-closure.example.test', fixturePassword, '/app/admin/dashboard');
    const [emptyOrgPerfRes] = await Promise.all([
      pageD.waitForResponse((r) => r.url().includes('/api/admin-console/performance') && r.request().method() === 'GET'),
      navigateSpa(pageD, origin, '/app/admin/performance')
    ]);
    assert.equal(emptyOrgPerfRes.status(), 200);
    const emptyOrgPerfJson = await emptyOrgPerfRes.json();
    assert.deepEqual(emptyOrgPerfJson.skillGapTrends, []);
    await waitForSettled(pageD);
    assert.ok(
      (await pageD.locator('app-admin-performance').innerText()).includes('No skill gap data in this period.'),
      'Org-wide empty state text missing for EmptyAnalytics QA'
    );
    layoutChecks.push(await measureLayout(pageD, 'performance-org-empty-1440-light'));
    await shot(pageD, 'performance-org-empty-1440-light.png');
    await ctxD.close();

    // ── Context 3: Single-team Org Switch -> SoloOrg Closure QA ────────
    const ctxC = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await ctxC.addInitScript(() => {
      localStorage.setItem('devinsight_resume_prompt_permanent_dismiss', 'true');
      localStorage.setItem('devinsight_theme', 'light');
    });
    const pageC = await ctxC.newPage();
    pageC.setDefaultTimeout(15000);
    attachMonitors(pageC);
    await loginViaUi(pageC, origin, 'admin@solo-closure.example.test', fixturePassword, '/app/admin/dashboard');
    await navigateSpa(pageC, origin, '/app/admin/performance');
    await pageC.locator('app-admin-performance').waitFor();
    await waitForSettled(pageC);
    assert.equal(
      await pageC.locator('app-admin-performance select[title="Team filter"]').inputValue(),
      '',
      'Single-team org must start on All teams on Performance'
    );
    assert.ok(
      (await pageC.locator('app-admin-performance').innerText()).includes('Core Solo Team'),
      'Single-team org team missing on Performance page'
    );
    layoutChecks.push(await measureLayout(pageC, 'performance-single-team-1440-light'));
    await shot(pageC, 'performance-single-team-1440-light.png');
    await ctxC.close();

    // ── Context 4: Suspended Organization Genuine Auth Denial Probe ──────
    allowExpectedFault = true;
    const suspendedProbe = await new Promise((resolve, reject) => {
      const loginBody = JSON.stringify({
        email: 'admin@suspended-closure.example.test',
        password: fixturePassword
      });
      const req = http.request(
        {
          hostname: 'localhost',
          port: apiPort,
          path: '/api/auth/login',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(loginBody) }
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ loginStatus: res.statusCode, loginBody: JSON.parse(data || '{}') }));
        }
      );
      req.on('error', reject);
      req.write(loginBody);
      req.end();
    });

    let suspendedPerfStatus = null;
    if (suspendedProbe.loginStatus === 200 && suspendedProbe.loginBody?.token) {
      suspendedPerfStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: 'localhost',
            port: apiPort,
            path: '/api/admin-console/performance?days=30',
            method: 'GET',
            headers: { Authorization: `Bearer ${suspendedProbe.loginBody.token}` }
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(suspendedPerfStatus, 403, `Expected 403 for suspended org performance request, got ${suspendedPerfStatus}`);
    } else {
      assert.equal(suspendedProbe.loginStatus, 403, `Expected 403 on suspended org login, got ${suspendedProbe.loginStatus}`);
    }
    allowExpectedFault = false;

    const overflowFailures = layoutChecks.filter((c) => c.horizontalOverflow || c.clippedCount > 0);
    assert.equal(overflowFailures.length, 0, `Layout overflow detected: ${JSON.stringify(overflowFailures)}`);
    assert.equal(unexpectedApiErrors.length, 0, `Unexpected API >=400 errors: ${JSON.stringify(unexpectedApiErrors)}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert.equal(runtimeErrors.length, 0, `Runtime errors: ${JSON.stringify(runtimeErrors)}`);

    const summary = {
      verifiedAt: new Date().toISOString(),
      gitRevision,
      checkedModules,
      startupConfiguration: {
        mode: '--api-only',
        nodeEnv: childEnv.NODE_ENV,
        redisEnabled: false,
        workersDisabledConfirmed: startupLogs.some((l) => l.includes('background workers disabled')),
        rateLimitsWeakened: false
      },
      productionDatabaseUsed: false,
      disposableDatabaseName: 'dpa_p17b_final_closure',
      playwrightResolvedFrom: resolvedFrom,
      browserExecutablePath: executablePath,
      performanceMatrixVerified: {
        populatedSkillGapTrends: initPerfJson.skillGapTrends,
        allTeamsInitialDefault: true,
        individualTeamPopulatedAndEmpty: {
          populatedTeam: 'Platform Team',
          emptyTeam: 'Quiet Product Team'
        },
        orgSwitchEmptyStateVerified: true,
        orgSwitchSingleTeamVerified: true,
        suspendedOrgStatus: suspendedPerfStatus ?? suspendedProbe.loginStatus,
        staleResponseProtected: true,
        slowTeamRequestTriggered: slowTeamResolved,
        loadingStateVerified: true,
        errorAndRetryRecoveryVerified: true,
        ui1440,
        ui1280
      },
      layoutChecksCount: layoutChecks.length,
      overflowFailureCount: overflowFailures.length,
      layoutChecks,
      screenshots,
      consoleErrorCount: consoleErrors.length,
      runtimeErrorCount: runtimeErrors.length,
      unexpectedApiErrorCount: unexpectedApiErrors.length,
      expectedNegativeProbeCount: expectedNegativeProbes.length,
      apiTotalRequests: apiLog.length
    };
    fs.writeFileSync(evidencePath, JSON.stringify(summary, null, 2) + '\n');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (proxy?.server) {
      proxy.server.closeAllConnections?.();
      await new Promise((r) => proxy.server.close(r));
    }
    if (apiChild && apiChild.exitCode === null) {
      apiChild.kill('SIGTERM');
      await Promise.race([
        new Promise((r) => apiChild.once('exit', r)),
        new Promise((r) => setTimeout(r, 8000))
      ]);
    }
    await mongoose.disconnect().catch(() => {});
    await mongo.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
