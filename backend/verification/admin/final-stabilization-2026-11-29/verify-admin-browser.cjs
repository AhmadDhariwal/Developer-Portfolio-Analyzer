'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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
const Notification = require('../../../src/modules/notifications/models/notification');

const rootDir = path.resolve(__dirname, '../../../../');
const backendDir = path.join(rootDir, 'backend');
const distDir = path.join(rootDir, 'frontend', 'dist', 'frontend', 'browser');
const outDir = process.env.DPA_ADMIN_ACCEPTANCE_OUT_DIR
  ? path.resolve(process.env.DPA_ADMIN_ACCEPTANCE_OUT_DIR)
  : __dirname;
const shotsDir = path.join(outDir, 'screenshots');
const evidencePath = path.join(outDir, 'real-stack-browser-evidence.json');
const fixturePassword = 'QaOnly!Dpa2026';
const databaseName = 'dpa_final_admin_acceptance_2026_11_29_browser';

function resolvePlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(
    Boolean
  );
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
      // Try next installed candidate.
    }
  }
  throw new Error('Playwright runtime not found in local npm cache.');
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
  throw new Error('Installed Chrome or Edge executable not found.');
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
          apiLog.push({
            method: req.method,
            path: urlObj.pathname,
            status: 502,
            error: err.message
          });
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
      const safe =
        target.startsWith(`${distDir}${path.sep}`) &&
        fs.existsSync(target) &&
        fs.statSync(target).isFile();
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
        req.setTimeout(1000, () => req.destroy(new Error('timeout')));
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
    'adminA',
    'adminB',
    'adminC',
    'platformAdmin',
    'recruiterA1',
    'recruiterA2',
    'recruiterC1',
    'developerA1',
    'developerA2',
    'developerB1',
    'teamA1',
    'teamA2',
    'teamB1',
    'teamC1',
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
      name: 'Northwind Final QA',
      slug: 'northwind-final-qa',
      description: 'Multi-team disposable QA organization.',
      industry: 'Technology',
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
      description: 'Isolated second tenant.',
      industry: 'Finance',
      ownerId: ids.adminB,
      createdBy: ids.adminB
    },
    {
      _id: ids.orgC,
      name: 'SoloOrg QA',
      slug: 'soloorg-qa',
      description: 'Single-team organization.',
      industry: 'Software',
      ownerId: ids.adminC,
      createdBy: ids.adminC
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
    jobTitle:
      role === 'developer'
        ? 'Full Stack Engineer'
        : role === 'recruiter'
          ? 'Tech Recruiter'
          : 'Org Admin',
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
    makeUser(
      ids.adminA,
      'Northwind QA Admin',
      'admin@northwind-qa.example.test',
      'admin',
      ids.orgA
    ),
    makeUser(ids.adminB, 'Contoso QA Admin', 'admin@contoso-qa.example.test', 'admin', ids.orgB),
    makeUser(ids.adminC, 'Solo QA Admin', 'admin@solo-qa.example.test', 'admin', ids.orgC),
    makeUser(
      ids.platformAdmin,
      'Platform QA Admin',
      'platform@qa.example.test',
      'super_admin',
      null
    ),
    makeUser(
      ids.recruiterA1,
      'Avery Recruiter',
      'avery@northwind-qa.example.test',
      'recruiter',
      ids.orgA
    ),
    makeUser(
      ids.recruiterA2,
      'Morgan Recruiter',
      'morgan@northwind-qa.example.test',
      'recruiter',
      ids.orgA
    ),
    makeUser(
      ids.recruiterC1,
      'Solo Recruiter',
      'solo-rec@solo-qa.example.test',
      'recruiter',
      ids.orgC
    ),
    makeUser(
      ids.developerA1,
      'Jordan Developer',
      'jordan@northwind-qa.example.test',
      'developer',
      ids.orgA,
      true
    ),
    makeUser(
      ids.developerA2,
      'Casey Developer',
      'casey@northwind-qa.example.test',
      'developer',
      ids.orgA,
      true
    ),
    makeUser(
      ids.developerB1,
      'Taylor Developer',
      'taylor@contoso-qa.example.test',
      'developer',
      ids.orgB,
      true
    )
  ]);

  await Team.create([
    {
      _id: ids.teamA1,
      organizationId: ids.orgA,
      name: 'Platform Team',
      slug: 'platform-team',
      description: 'Core platform team with 1 pending invitation.',
      createdBy: ids.adminA
    },
    {
      _id: ids.teamA2,
      organizationId: ids.orgA,
      name: 'Product Team',
      slug: 'product-team',
      description: 'Product team with 0 pending invitations.',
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
      description: 'Only team in SoloOrg.',
      createdBy: ids.adminC
    }
  ]);

  await Membership.create([
    { organizationId: ids.orgA, userId: ids.adminA, role: 'admin', status: 'active' },
    {
      organizationId: ids.orgA,
      userId: ids.recruiterA1,
      teamId: ids.teamA1,
      role: 'member',
      status: 'active'
    },
    {
      organizationId: ids.orgA,
      userId: ids.recruiterA2,
      teamId: ids.teamA2,
      role: 'member',
      status: 'active'
    },
    { organizationId: ids.orgB, userId: ids.adminB, role: 'admin', status: 'active' },
    { organizationId: ids.orgC, userId: ids.adminC, role: 'admin', status: 'active' },
    {
      organizationId: ids.orgC,
      userId: ids.recruiterC1,
      teamId: ids.teamC1,
      role: 'member',
      status: 'active'
    }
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
      description: 'Must never appear in Northwind.',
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
      description: 'Solo org single-team role.',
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
      email: 'pending-platform@northwind-qa.example.test',
      role: 'recruiter',
      token: 'qa-pending-platform-token',
      status: 'pending',
      invitedBy: ids.adminA,
      expiresAt: new Date(now + 7 * 86400000),
      createdAt: new Date(now - 86400000)
    },
    {
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      name: 'Accepted Platform Member',
      email: 'accepted-platform@northwind-qa.example.test',
      role: 'member',
      token: 'qa-accepted-platform-token',
      status: 'accepted',
      invitedBy: ids.adminA,
      acceptedBy: ids.recruiterA1,
      expiresAt: new Date(now + 7 * 86400000),
      createdAt: new Date(now - 2 * 86400000)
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
      actor: ids.recruiterA2,
      organizationId: ids.orgA,
      teamId: ids.teamA2,
      action: 'RECRUITER_CANDIDATE_ANALYZED',
      method: 'POST',
      route: '/api/recruiter-hub/candidates/analyze',
      statusCode: 200,
      timestamp: new Date(now - 3500000),
      after: { candidateId: String(ids.developerA2) }
    },
    {
      actor: ids.recruiterA1,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'RECRUITER_MATCH_GENERATED',
      method: 'POST',
      route: '/api/recruiter-hub/matches/generate',
      statusCode: 200,
      timestamp: new Date(now - 3000000),
      after: { count: 2 }
    },
    {
      actor: ids.recruiterA1,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'POST /api/recruiter/ai-rank',
      method: 'POST',
      route: '/api/recruiter/ai-rank',
      statusCode: 200,
      timestamp: new Date(now - 2800000)
    },
    {
      actor: ids.adminA,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'ORGANIZATION_CONFIGURATION_UPDATED',
      method: 'PATCH',
      route: '/api/admin-console/preferences',
      statusCode: 200,
      timestamp: new Date(now - 1200000),
      after: { updated: true }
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

  await Notification.create({
    userId: ids.adminA,
    organizationId: ids.orgA,
    teamId: ids.teamA1,
    type: 'info',
    title: 'Admin QA Activity Notice',
    message: 'Check organization activity logs.',
    isRead: false,
    meta: { target: '/app/admin/activity-logs' }
  });

  return { ids };
}

async function waitForSettled(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '.loading-strip, .dash-skeleton-stack, .oc-loading-bar, .ps-loading-bar, .shared-loader, .logs-loading, .skeleton-shell'
      ),
    null,
    { timeout: 15000 }
  );
  await page.waitForTimeout(250);
}

async function navigateSpa(page, origin, targetPath) {
  const sidebarToggle = page.getByRole('button', { name: 'Toggle sidebar' });
  if ((await sidebarToggle.getAttribute('aria-expanded')) !== 'true') await sidebarToggle.click();
  const collapsedGroups = page.locator('app-sidebar button.group-toggle[aria-expanded="false"]');
  for (const toggle of await collapsedGroups.all()) await toggle.click();
  const link = page.locator(`app-sidebar a.nav-sublink[href="${targetPath}"]`).first();
  try {
    await link.waitFor({ state: 'visible', timeout: 5000 });
  } catch (error) {
    const navigationState = await page.evaluate(() => ({
      path: window.location.pathname,
      sidebarCount: document.querySelectorAll('app-sidebar').length,
      sidebarMarkup: document.querySelector('app-sidebar')?.innerHTML.slice(0, 1200),
      allRouterLinks: Array.from(document.querySelectorAll('app-sidebar a.nav-sublink[href]')).map(
        (anchor) => ({
          href: anchor.getAttribute('href'),
          label: anchor.getAttribute('aria-label') || anchor.textContent?.trim(),
          display: getComputedStyle(anchor).display,
          visibility: getComputedStyle(anchor).visibility,
          rect: Math.round(anchor.getBoundingClientRect().width)
        })
      )
    }));
    console.error(`Router-link diagnostic for ${targetPath}: ${JSON.stringify(navigationState)}`);
    throw error;
  }
  await link.click();
  await page.waitForURL((url) => url.pathname === targetPath, { timeout: 10000 });
}

async function loginViaUi(page, origin, email, password, expectedPathPart) {
  await page.goto(`${origin}/auth/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').waitFor();
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  const [loginRes] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST'
    ),
    page.click('button[type="submit"]')
  ]);
  assert.equal(loginRes.status(), 200, `Login failed for ${email}`);
  await page.waitForURL((url) => url.pathname.includes(expectedPathPart), { timeout: 15000 });
  await waitForSettled(page);
}

async function measureLayout(page, label) {
  const metrics = await page.evaluate(() => {
    const docEl = document.documentElement;
    const vw = window.innerWidth;
    const clipped = [];
    for (const el of document.querySelectorAll('.panel, .card, table, .kpi-grid > *')) {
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
  const current = await page.evaluate(() => localStorage.getItem('devinsight_theme'));
  const accountMenu = page.getByRole('button', { name: 'Account menu' });
  if (current !== targetTheme) {
    if ((await accountMenu.getAttribute('aria-expanded')) !== 'true') await accountMenu.click();
    const title = { light: 'Light mode', dark: 'Dark mode', system: 'System auto' }[targetTheme];
    await page.locator(`button.theme-btn-option[title="${title}"]`).click();
    await page.waitForFunction(
      (expected) => localStorage.getItem('devinsight_theme') === expected,
      targetTheme,
      { timeout: 5000 }
    );
  }
  if ((await accountMenu.getAttribute('aria-expanded')) === 'true') await accountMenu.click();
  await page.waitForTimeout(250);
}

async function main() {
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'Production bundle missing.');
  fs.mkdirSync(shotsDir, { recursive: true });
  const { mod: playwright, resolvedFrom } = resolvePlaywright();
  const executablePath = resolveBrowserExecutable();

  const mongo = await startMongo({ replicaSet: 'dpa-final-admin-browser' });
  const apiLog = [];
  const apiRequestLog = [];
  let apiChild = null;
  let proxy = null;
  let browser = null;

  try {
    const uri = new URL(mongo.uri);
    uri.pathname = `/${databaseName}`;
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
      JWT_SECRET: 'disposable-qa-admin-final-acceptance-jwt-secret',
      JWT_ISSUER: 'devinsight-api',
      JWT_AUDIENCE: 'devinsight-web',
      REDIS_URL: '',
      UPSTASH_REDIS_HOST: '',
      UPSTASH_REDIS_TOKEN: '',
      SENDGRID_API_KEY: '',
      SENDGRID_FROM_EMAIL: '',
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USER: '',
      SMTP_PASS: '',
      SMTP_FROM_EMAIL: '',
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
    apiChild.stderr.on('data', (chunk) => process.stderr.write(`[express] ${chunk}`));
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
    const uiWorkflows = {
      notificationNavigation: false,
      teamCreated: false,
      recruiterCreated: false,
      recruiterAssignedAndRemoved: false,
      jobCreatedAndEdited: false,
      realApiEmptyState: false,
      invitationCreatedAndAccepted: false,
      invitationExpired: false,
      invitationRevoked: false,
      invitationPolicyRestrictionAndRestore: false,
      policyConflictHandling: false,
      dashboardErrorRecovery: false,
      dashboardLoadingState: false,
      browserHistory: false,
      staleTeamResponseIgnored: false,
      accountSwitchIsolation: false,
      systemTheme: false,
      organizationSuspendedAndReactivated: false
    };
    let createdTeamId = '';
    let createdRecruiterId = '';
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
      page.on('request', (req) => {
        if (req.url().includes('/api/')) {
          apiRequestLog.push({
            method: req.method(),
            path: new URL(req.url()).pathname
          });
        }
      });
      page.on('response', (res) => {
        if (res.url().includes('/api/') && res.status() >= 400) {
          const rec = { url: new URL(res.url()).pathname, status: res.status() };
          if (allowExpectedFault) expectedNegativeProbes.push(rec);
          else unexpectedApiErrors.push(rec);
        }
      });
    };

    const shot = async (page, fileName) => {
      fs.mkdirSync(shotsDir, { recursive: true });
      const target = path.join(shotsDir, fileName);
      await page.screenshot({ path: target, fullPage: true });
      const screenshotDirectory = path.relative(rootDir, shotsDir).split(path.sep).join('/');
      screenshots.push(`${screenshotDirectory}/${fileName}`);
    };

    // ── Context 1: Multi-team Admin A (Northwind Final QA) ───────────────
    const ctxA = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light'
    });
    await ctxA.addInitScript(() => {
      localStorage.setItem('devinsight_resume_prompt_permanent_dismiss', 'true');
      localStorage.setItem('devinsight_theme', 'light');
    });
    const page = await ctxA.newPage();
    page.setDefaultTimeout(15000);
    attachMonitors(page);
    page.on('close', () => console.error(`Admin acceptance page closed at ${page.url()}`));
    page.on('crash', () => console.error(`Admin acceptance page crashed at ${page.url()}`));

    await loginViaUi(
      page,
      origin,
      'admin@northwind-qa.example.test',
      fixturePassword,
      '/app/admin/dashboard'
    );
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();

    const readPendingKpi = async () =>
      page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('.overview-band__item'));
        const item = items.find(
          (el) =>
            el.querySelector('.overview-band__label')?.textContent?.trim() === 'Pending Invitations'
        );
        return item?.querySelector('.overview-band__value')?.textContent?.trim() || null;
      });

    const readStatCard = async (label) =>
      page.evaluate((targetLabel) => {
        const cards = Array.from(document.querySelectorAll('app-admin-stat-card'));
        const card = cards.find((el) => el.textContent?.includes(targetLabel));
        return (
          card?.querySelector('strong, .stat-value, .metric-value')?.textContent?.trim() ||
          card?.textContent?.trim()
        );
      }, label);

    const teamSelect = page.locator('.panel--filters select').nth(1);
    const initialTeamValue = await teamSelect.inputValue();
    assert.equal(
      initialTeamValue,
      '',
      'Dashboard must initialize to All teams even when defaultTeamId is set'
    );

    const pendingAllTeams = await readPendingKpi();
    assert.equal(
      pendingAllTeams,
      '1',
      `Expected 1 pending invitation on All teams, got ${pendingAllTeams}`
    );
    const teamsKpi = await readStatCard('Teams');
    assert.ok(teamsKpi && teamsKpi.includes('2'), `Expected 2 teams KPI, got ${teamsKpi}`);
    const canvasBoxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('canvas')).map((c) => {
        const r = c.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      })
    );
    assert.ok(
      canvasBoxes.length >= 2 && canvasBoxes.every((b) => b.w > 50 && b.h > 50),
      `Charts not rendered: ${JSON.stringify(canvasBoxes)}`
    );
    layoutChecks.push(await measureLayout(page, 'dashboard-all-teams-1440-light'));
    await shot(page, 'dashboard-all-teams-1440-light.png');

    await page.getByRole('button', { name: 'Notifications' }).focus();
    await page.keyboard.press('Enter');
    await page.locator('.notifications-dropdown').waitFor();
    const activityNotice = page
      .locator('.notif-item')
      .filter({ hasText: 'Admin QA Activity Notice' });
    await activityNotice.waitFor();
    await activityNotice.press('Enter');
    await page.waitForURL((url) => url.pathname === '/app/admin/activity-logs', { timeout: 10000 });
    await waitForSettled(page);
    uiWorkflows.notificationNavigation = true;
    await navigateSpa(page, origin, '/app/admin/dashboard');

    // Hold a real team response, switch filters, and ensure the stale result cannot win.
    let releaseStaleAnalytics;
    let signalStaleAnalyticsIntercepted;
    const staleAnalyticsIntercepted = new Promise((resolve) => {
      signalStaleAnalyticsIntercepted = resolve;
    });
    const staleAnalyticsGate = new Promise((resolve) => {
      releaseStaleAnalytics = resolve;
    });
    let delayFirstTeamAnalytics = true;
    await page.route('**/api/admin-console/performance*', async (route) => {
      const requestUrl = new URL(route.request().url());
      if (delayFirstTeamAnalytics && requestUrl.searchParams.get('teamId') === String(ids.teamA2)) {
        delayFirstTeamAnalytics = false;
        signalStaleAnalyticsIntercepted();
        await staleAnalyticsGate;
      }
      try {
        await route.continue();
      } catch {}
    });
    await teamSelect.selectOption(String(ids.teamA2));
    await staleAnalyticsIntercepted;

    // Switch to Platform Team (1 pending invitation) before the Product response completes.
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/admin-console/performance') &&
          new URL(r.url()).searchParams.get('teamId') === String(ids.teamA1)
      ),
      teamSelect.selectOption(String(ids.teamA1))
    ]);
    await waitForSettled(page);
    releaseStaleAnalytics();
    await page.waitForTimeout(350);
    const pendingPlatform = await readPendingKpi();
    assert.equal(
      pendingPlatform,
      '1',
      'The delayed Product response must not replace Platform Team analytics.'
    );
    assert.equal(
      await teamSelect.inputValue(),
      String(ids.teamA1),
      'The selected team should remain Platform Team after the delayed response completes.'
    );

    // Switch to Product Team (0 pending invitations while org has 1).
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/admin-console/performance') &&
          new URL(r.url()).searchParams.get('teamId') === String(ids.teamA2)
      ),
      teamSelect.selectOption(String(ids.teamA2))
    ]);
    await waitForSettled(page);
    const pendingProduct = await readPendingKpi();
    assert.equal(
      pendingProduct,
      '0',
      `Expected 0 pending invitations on Product Team, got ${pendingProduct}`
    );
    await page.unroute('**/api/admin-console/performance*');
    uiWorkflows.staleTeamResponseIgnored = true;
    layoutChecks.push(await measureLayout(page, 'dashboard-team-zero-pending-1440-light'));
    await shot(page, 'dashboard-team-zero-pending-1440-light.png');

    // Empty filter state check (Product Team + Backend stack)
    const stackSelect = page.locator('.panel--filters select').nth(3);
    await stackSelect.selectOption('Backend');
    await waitForSettled(page);

    // Reset button restores All teams + Pending = 1
    await page.locator('.panel--filters button:has-text("Reset")').click();
    await waitForSettled(page);
    assert.equal(await teamSelect.inputValue(), '', 'Reset must return to All teams');
    assert.equal(await readPendingKpi(), '1', 'Reset must restore All teams pending count');

    // Detail drawer check
    await page.locator('.panel--focus button:has-text("View Details")').click();
    await page.locator('aside.drawer').waitFor();
    await page.locator('button.drawer__close').click();
    await page.locator('aside.drawer').waitFor({ state: 'detached' });

    // Visit every Admin route cleanly in Desktop Light
    const routesToCheck = [
      {
        path: '/app/admin/recruiters',
        selector: 'app-admin-recruiters-page',
        shot: 'recruiters-1440-light.png'
      },
      { path: '/app/admin/teams', selector: 'app-admin-teams-page', shot: 'teams-1440-light.png' },
      { path: '/app/admin/jobs', selector: 'app-admin-jobs-page', shot: 'jobs-1440-light.png' },
      {
        path: '/app/admin/developers',
        selector: 'app-admin-developers-page',
        shot: 'developers-1440-light.png'
      },
      {
        path: '/app/admin/organization',
        selector: 'app-organization-overview',
        shot: 'organization-overview-1440-light.png'
      },
      {
        path: '/app/admin/organization/members',
        selector: 'app-organization-members',
        shot: 'organization-members-1440-light.png'
      },
      {
        path: '/app/admin/organization/invitations',
        selector: 'app-organization-invitations',
        shot: 'organization-invitations-1440-light.png'
      },
      {
        path: '/app/admin/organization/usage',
        selector: 'app-organization-usage',
        shot: 'organization-usage-1440-light.png'
      },
      {
        path: '/app/admin/performance',
        selector: 'app-admin-performance',
        shot: 'performance-1440-light.png'
      },
      {
        path: '/app/admin/activity-logs',
        selector: 'app-admin-activity-logs',
        shot: 'activity-logs-1440-light.png'
      }
    ];

    for (const r of routesToCheck) {
      const perfPromise =
        r.path === '/app/admin/performance'
          ? page.waitForResponse(
              (res) =>
                res.url().includes('/api/admin-console/performance') &&
                res.request().method() === 'GET'
            )
          : null;
      await navigateSpa(page, origin, r.path);
      const perfRes = perfPromise ? await perfPromise : null;
      await page.locator(r.selector).waitFor();
      await waitForSettled(page);
      const bodyText = await page.locator('body').innerText();
      assert.ok(
        !bodyText.includes('Contoso Secret Architect'),
        `Cross-tenant job leaked on ${r.path}`
      );
      assert.ok(
        !bodyText.includes('CONTOSO_ISOLATION_SENTINEL'),
        `Cross-tenant audit leaked on ${r.path}`
      );
      if (r.path === '/app/admin/performance') {
        const perfJson = await perfRes.json();
        assert.ok(
          Array.isArray(perfJson.skillGapTrends) &&
            perfJson.skillGapTrends.some((g) => g.skill === 'Kubernetes' && g.count >= 2),
          `Expected Kubernetes in skillGapTrends API response: ${JSON.stringify(perfJson.skillGapTrends)}`
        );
        assert.ok(
          !bodyText.includes('No skill gap data in this period.'),
          'Skill gap chart fell back to empty state'
        );
        const skillCanvas = page.locator('canvas[aria-label="Skill Gap Trends"]');
        await skillCanvas.waitFor();
        const box = await skillCanvas.boundingBox();
        assert.ok(
          box && box.width > 100 && box.height > 100,
          `Skill Gap Trends canvas missing dimensions: ${JSON.stringify(box)}`
        );
        assert.ok(
          (await page.locator('.ps-heatmap__row').count()) === 7,
          'Engagement heatmap rows missing'
        );
      }
      layoutChecks.push(await measureLayout(page, `${r.path}-1440-light`));
      await shot(page, r.shot);
    }

    // Exercise team, recruiter, and job mutations against this disposable replica set.
    await navigateSpa(page, origin, '/app/admin/teams');
    await page.locator('app-admin-teams-page .team-card').first().waitFor();
    await page.getByRole('button', { name: 'New Team' }).click();
    const teamDialog = page.locator('dialog.modal-overlay[open]').last();
    await teamDialog.locator('input[name="teamName"]').fill('QA Created Team');
    await teamDialog.locator('input[name="teamSlug"]').fill('qa-created-team');
    await teamDialog
      .locator('textarea[name="teamDesc"]')
      .fill('Created through the production UI.');
    const [teamCreateResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/admin-console/teams') && r.request().method() === 'POST'
      ),
      teamDialog.getByRole('button', { name: 'Create Team' }).click()
    ]);
    assert.equal(teamCreateResponse.status(), 201, 'Team creation should return 201.');
    const teamCreateJson = await teamCreateResponse.json();
    createdTeamId = String(teamCreateJson.team?._id || teamCreateJson._id || '');
    assert.ok(
      createdTeamId,
      `Team creation response omitted team id: ${JSON.stringify(teamCreateJson)}`
    );
    const createdTeamCard = page
      .locator('app-admin-teams-page .team-card')
      .filter({ hasText: 'QA Created Team' });
    await createdTeamCard.waitFor();
    uiWorkflows.teamCreated = true;
    await shot(page, 'teams-created-through-ui-1440-light.png');

    await navigateSpa(page, origin, '/app/admin/recruiters');
    await page.locator('#direct-name').fill('QA Recruiter');
    await page.locator('#direct-email').fill('qa-created-recruiter@northwind-qa.example.test');
    await page.locator('#direct-password').fill(fixturePassword);
    await page.locator('#direct-team').selectOption('');
    const [recruiterCreateResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/admin/recruiters/direct') && r.request().method() === 'POST'
      ),
      page.getByRole('button', { name: 'Add Recruiter' }).click()
    ]);
    assert.equal(recruiterCreateResponse.status(), 201, 'Recruiter creation should return 201.');
    const recruiterCreateJson = await recruiterCreateResponse.json();
    createdRecruiterId = String(
      recruiterCreateJson.recruiter?._id || recruiterCreateJson._id || ''
    );
    assert.ok(
      createdRecruiterId,
      `Recruiter creation response omitted recruiter id: ${JSON.stringify(recruiterCreateJson)}`
    );
    await page
      .getByText('qa-created-recruiter@northwind-qa.example.test', { exact: true })
      .first()
      .waitFor();
    uiWorkflows.recruiterCreated = true;

    await navigateSpa(page, origin, '/app/admin/teams');
    const assignTeamCard = page
      .locator('app-admin-teams-page .team-card')
      .filter({ hasText: 'QA Created Team' });
    await assignTeamCard.click();
    const teamDrawer = page.locator('aside[aria-label="Team details: QA Created Team"]');
    await teamDrawer.waitFor();
    await teamDrawer.getByRole('button', { name: 'Recruiters' }).click();
    await teamDrawer
      .locator('select[aria-label="Select recruiter to assign"]')
      .selectOption(createdRecruiterId);
    const [assignResponse] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes(`/api/admin-console/teams/${createdTeamId}/recruiters`) &&
          r.request().method() === 'POST'
      ),
      teamDrawer.getByRole('button', { name: 'Assign' }).click()
    ]);
    assert.ok(
      assignResponse.status() < 300,
      `Recruiter assignment failed with ${assignResponse.status()}.`
    );
    const assignedRecruiterRow = teamDrawer
      .locator('table[aria-label="Team recruiters"] tbody tr')
      .filter({ hasText: 'qa-created-recruiter@northwind-qa.example.test' });
    await assignedRecruiterRow.waitFor();
    const [removeResponse] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r
            .url()
            .includes(
              `/api/admin-console/teams/${createdTeamId}/recruiters/${createdRecruiterId}`
            ) && r.request().method() === 'DELETE'
      ),
      assignedRecruiterRow.getByRole('button', { name: 'Remove recruiter' }).click()
    ]);
    assert.ok(
      removeResponse.status() < 300,
      `Recruiter removal failed with ${removeResponse.status()}.`
    );
    await assignedRecruiterRow.waitFor({ state: 'detached' });
    uiWorkflows.recruiterAssignedAndRemoved = true;
    await teamDrawer.locator('button.drawer__close').click();
    await teamDrawer.waitFor({ state: 'detached' });

    await navigateSpa(page, origin, '/app/admin/jobs');
    await page.locator('#job-title').fill('QA Disposable Browser Job');
    await page.locator('#job-role').fill('Quality Engineer');
    await page.locator('#job-stack-input').fill('Backend');
    await page.locator('#job-location-input').fill('Remote');
    await page.locator('#job-exp').fill('2');
    await page.locator('#job-status-input').selectOption('draft');
    await page.locator('#job-required').fill('Node.js, MongoDB');
    await page.locator('#job-preferred').fill('Playwright');
    await page.locator('#job-desc').fill('Disposable job created by browser acceptance.');
    const [jobCreateResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/admin/jobs') && r.request().method() === 'POST'
      ),
      page.getByRole('button', { name: 'Create Job' }).click()
    ]);
    assert.equal(jobCreateResponse.status(), 201, 'Job creation should return 201.');
    const createdJobCard = page
      .locator('app-admin-jobs-page .job-card')
      .filter({ hasText: 'QA Disposable Browser Job' });
    await createdJobCard.waitFor();
    await createdJobCard.getByRole('button', { name: 'Edit' }).click();
    await page.locator('#edit-job-title').fill('QA Disposable Browser Job Updated');
    const [jobUpdateResponse] = await Promise.all([
      page.waitForResponse(
        (r) =>
          /\/api\/admin\/jobs\/[^/]+$/.test(new URL(r.url()).pathname) &&
          r.request().method() === 'PUT'
      ),
      page.locator('button').filter({ hasText: 'Save Changes' }).last().click()
    ]);
    assert.ok(
      jobUpdateResponse.status() < 300,
      `Job edit failed with ${jobUpdateResponse.status()}.`
    );
    await page
      .locator('app-admin-jobs-page .job-card')
      .filter({ hasText: 'QA Disposable Browser Job Updated' })
      .waitFor();
    await page.locator('#jobs-search').fill('qa-no-match-acceptance-probe');
    await page.getByText('No jobs match the current filters', { exact: true }).waitFor();
    uiWorkflows.jobCreatedAndEdited = true;
    uiWorkflows.realApiEmptyState = true;
    await page.locator('#jobs-search').fill('');
    await waitForSettled(page);
    await shot(page, 'jobs-created-edited-empty-state-1440-light.png');

    // Browser history must continue to use Angular Router navigation.
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await navigateSpa(page, origin, '/app/admin/activity-logs');
    await page.goBack();
    await page.waitForURL((url) => url.pathname === '/app/admin/dashboard');
    await page.goForward();
    await page.waitForURL((url) => url.pathname === '/app/admin/activity-logs');
    uiWorkflows.browserHistory = true;

    // Settings persistence workflow + Policy save workflow
    await navigateSpa(page, origin, '/app/admin/organization/settings');
    await page.locator('app-organization-settings #description').waitFor();
    await waitForSettled(page);
    await page.fill('app-organization-settings #description', 'Updated QA Org Description');
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/admin-console/governance') && r.request().method() === 'PATCH'
      ),
      page.locator('app-organization-settings button:has-text("Save organization")').click()
    ]);
    await page.locator('app-organization-settings .message.success').waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('app-organization-settings #description').waitFor();
    await waitForSettled(page);
    assert.equal(
      await page.inputValue('app-organization-settings #description'),
      'Updated QA Org Description'
    );
    await shot(page, 'organization-settings-1440-light.png');

    await navigateSpa(page, origin, '/app/admin/organization/policies');
    await page.locator('app-organization-policies .policy').first().waitFor();
    await waitForSettled(page);

    // Simulate a second authorized policy writer to verify stale-version conflict handling.
    const jobCreationPolicy = page
      .locator('app-organization-policies .policy')
      .filter({ hasText: 'Allow Recruiter job creation' });
    const jobCreationPolicyCheckbox = jobCreationPolicy.locator('input[type="checkbox"]');
    const initialGovernance = await page.evaluate(async () => {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/admin-console/governance', {
        headers: { Authorization: `Bearer ${token}` }
      });
      return { status: response.status, body: await response.json() };
    });
    assert.equal(initialGovernance.status, 200, 'Initial governance read should return 200.');
    assert.equal(
      initialGovernance.body?.policies?.recruiterJobCreation,
      true,
      `Fixture should start with recruiterJobCreation enabled; API returned ${JSON.stringify(initialGovernance.body)}`
    );
    await page.waitForFunction(() => {
      const policy = Array.from(
        document.querySelectorAll('app-organization-policies .policy')
      ).find((item) => item.textContent?.includes('Allow Recruiter job creation'));
      return policy?.querySelector('input[type="checkbox"]')?.checked === true;
    });
    assert.equal(
      await jobCreationPolicyCheckbox.isChecked(),
      true,
      'Job creation policy should start enabled.'
    );
    await jobCreationPolicyCheckbox.click();
    const concurrentPolicyUpdate = await page.evaluate(async () => {
      const token = localStorage.getItem('token');
      const currentResponse = await fetch('/api/admin-console/governance', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const current = await currentResponse.json();
      const updateResponse = await fetch('/api/admin-console/governance', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          expectedVersion: current.version,
          policies: { recruiterJobCreation: current.policies.recruiterJobCreation }
        })
      });
      return updateResponse.status;
    });
    assert.equal(
      concurrentPolicyUpdate,
      200,
      'Concurrent governance update should increment the version.'
    );
    await page
      .locator('app-organization-policies button:has-text("Review and save policies")')
      .click();
    allowExpectedFault = true;
    const stalePolicyResponsePromise = page.waitForResponse(
      (r) => r.url().includes('/api/admin-console/governance') && r.request().method() === 'PATCH'
    );
    await page.locator('app-confirm-dialog button:has-text("Save policies")').click();
    const stalePolicyResponse = await stalePolicyResponsePromise;
    assert.equal(stalePolicyResponse.status(), 409, 'Stale policy save should return 409.');
    await page.getByRole('button', { name: 'I reviewed the server changes' }).waitFor();
    assert.equal(
      await jobCreationPolicyCheckbox.isChecked(),
      false,
      'Conflict handling must preserve staged toggles.'
    );
    allowExpectedFault = false;
    await page.getByRole('button', { name: 'I reviewed the server changes' }).click();
    await page
      .locator('app-organization-policies button:has-text("Review and save policies")')
      .click();
    await page.locator('app-confirm-dialog button:has-text("Save policies")').click();
    await page.locator('app-organization-policies .message.success').waitFor();
    await jobCreationPolicy.locator('input[type="checkbox"]').click();
    await page
      .locator('app-organization-policies button:has-text("Review and save policies")')
      .click();
    await page.locator('app-confirm-dialog button:has-text("Save policies")').click();
    await page.locator('app-organization-policies .message.success').waitFor();
    uiWorkflows.policyConflictHandling = true;
    await shot(page, 'organization-policies-1440-light.png');

    // Create and accept an invitation through the production UI and public onboarding route.
    const createInvitationFromUi = async (name, email, teamId) => {
      await navigateSpa(page, origin, '/app/admin/organization/invitations');
      await page.locator('input[name="name"]').fill(name);
      await page.locator('input[name="email"]').fill(email);
      await page.locator('select[name="team"]').selectOption(teamId);
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().includes('/api/admin/invite-recruiter') && r.request().method() === 'POST'
        ),
        page.locator('button.submit-btn').click()
      ]);
      assert.equal(response.status(), 201, `Invitation creation should return 201 for ${email}.`);
      const deliveryLink = await page
        .locator('input[aria-label="Secure invitation link"]')
        .inputValue();
      assert.ok(deliveryLink, `Invitation ${email} did not expose its disposable delivery link.`);
      const invitationRow = page
        .locator('table.directory-table tbody tr')
        .filter({ hasText: email });
      await invitationRow.waitFor();
      return { deliveryPath: new URL(deliveryLink).pathname, invitationRow };
    };

    const acceptanceInvite = await createInvitationFromUi(
      'QA Accepted Recruiter',
      'qa-accepted@northwind-qa.example.test',
      String(ids.teamA1)
    );
    const acceptContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const acceptPage = await acceptContext.newPage();
    acceptPage.setDefaultTimeout(15000);
    attachMonitors(acceptPage);
    await acceptPage.goto(`${origin}${acceptanceInvite.deliveryPath}`, {
      waitUntil: 'domcontentloaded'
    });
    await acceptPage.locator('#g-name').fill('QA Accepted Recruiter');
    await acceptPage.locator('#g-phone').fill('+1 555 000 1122');
    await acceptPage.locator('#g-password').fill(fixturePassword);
    const [acceptResponse] = await Promise.all([
      acceptPage.waitForResponse(
        (r) => r.url().includes('/api/auth/accept-invite') && r.request().method() === 'POST'
      ),
      acceptPage.getByRole('button', { name: 'Complete Setup' }).click()
    ]);
    assert.equal(acceptResponse.status(), 200, 'Invitation acceptance should return 200.');
    await acceptPage.getByRole('heading', { name: 'Account Ready!' }).waitFor();
    await acceptContext.close();
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await navigateSpa(page, origin, '/app/admin/organization/invitations');
    await acceptanceInvite.invitationRow
      .locator('td[data-label="Lifecycle"]')
      .getByText('accepted')
      .waitFor();
    uiWorkflows.invitationCreatedAndAccepted = true;

    const expiryInvite = await createInvitationFromUi(
      'QA Expiring Recruiter',
      'qa-expiring@northwind-qa.example.test',
      String(ids.teamA2)
    );
    await expiryInvite.invitationRow.getByRole('button', { name: 'Expire' }).click();
    const [expireResponse] = await Promise.all([
      page.waitForResponse(
        (r) =>
          /\/api\/admin\/invitations\/[^/]+\/expire$/.test(new URL(r.url()).pathname) &&
          r.request().method() === 'PATCH'
      ),
      page.getByRole('button', { name: 'Confirm change' }).click()
    ]);
    assert.ok(
      expireResponse.status() < 300,
      `Invitation expiry failed with ${expireResponse.status()}.`
    );
    await expiryInvite.invitationRow
      .locator('td[data-label="Lifecycle"]')
      .getByText('expired')
      .waitFor();
    uiWorkflows.invitationExpired = true;

    const revokeInvite = await createInvitationFromUi(
      'QA Revoked Recruiter',
      'qa-revoked@northwind-qa.example.test',
      ''
    );
    await revokeInvite.invitationRow.getByRole('button', { name: 'Revoke' }).click();
    const [revokeResponse] = await Promise.all([
      page.waitForResponse(
        (r) =>
          /\/api\/tenant\/organizations\/[^/]+\/invitations\/[^/]+\/revoke$/.test(
            new URL(r.url()).pathname
          ) && r.request().method() === 'PATCH'
      ),
      page.getByRole('button', { name: 'Confirm change' }).click()
    ]);
    assert.ok(
      revokeResponse.status() < 300,
      `Invitation revoke failed with ${revokeResponse.status()}.`
    );
    await revokeInvite.invitationRow
      .locator('td[data-label="Lifecycle"]')
      .getByText('revoked')
      .waitFor();
    uiWorkflows.invitationRevoked = true;

    const policyInvite = await createInvitationFromUi(
      'QA Policy Recruiter',
      'qa-policy@northwind-qa.example.test',
      String(ids.teamA1)
    );
    await navigateSpa(page, origin, '/app/admin/organization/policies');
    await page.locator('app-organization-policies .policy').first().waitFor();
    await waitForSettled(page);
    const invitationPolicySnapshot = await page.evaluate(async () => {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/admin-console/governance', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const body = await response.json();
      return { status: response.status, version: body.version, policies: body.policies };
    });
    console.log(
      `Invitation policy snapshot after invite lifecycle: ${JSON.stringify(invitationPolicySnapshot)}`
    );
    const invitationPolicyCheckbox = page
      .locator('app-organization-policies .policy')
      .filter({ hasText: 'Allow invitations and pending acceptance' })
      .locator('input[type="checkbox"]');
    assert.equal(
      invitationPolicySnapshot.status,
      200,
      'Governance policy API should remain available after invite lifecycle operations.'
    );
    assert.equal(
      invitationPolicySnapshot.policies.invitationCreation,
      true,
      'Invitation lifecycle must not mutate the organization invitation policy.'
    );
    assert.equal(
      await invitationPolicyCheckbox.isChecked(),
      true,
      'Invitation policy fixture must start enabled.'
    );
    await invitationPolicyCheckbox.click();
    await page
      .locator('app-organization-policies button:has-text("Review and save policies")')
      .click();
    await page.locator('app-confirm-dialog button:has-text("Save policies")').click();
    await page.locator('app-organization-policies .message.success').waitFor();
    await navigateSpa(page, origin, '/app/admin/organization/invitations');
    await page
      .getByText('Invitations restricted by organization policy', { exact: true })
      .waitFor();
    assert.equal(
      await page.locator('button.submit-btn').isDisabled(),
      true,
      'Invitation creation must be disabled when policy is off.'
    );
    await shot(page, 'organization-invitations-policy-restricted-1440-light.png');

    const policyAcceptContext = await browser.newContext({
      viewport: { width: 1280, height: 900 }
    });
    const policyAcceptPage = await policyAcceptContext.newPage();
    policyAcceptPage.setDefaultTimeout(15000);
    attachMonitors(policyAcceptPage);
    await policyAcceptPage.goto(`${origin}${policyInvite.deliveryPath}`, {
      waitUntil: 'domcontentloaded'
    });
    await policyAcceptPage.locator('#g-name').fill('QA Policy Recruiter');
    await policyAcceptPage.locator('#g-phone').fill('+1 555 000 3344');
    await policyAcceptPage.locator('#g-password').fill(fixturePassword);
    allowExpectedFault = true;
    const [blockedAcceptResponse] = await Promise.all([
      policyAcceptPage.waitForResponse(
        (r) => r.url().includes('/api/auth/accept-invite') && r.request().method() === 'POST'
      ),
      policyAcceptPage.getByRole('button', { name: 'Complete Setup' }).click()
    ]);
    assert.equal(
      blockedAcceptResponse.status(),
      403,
      'Disabled policy must block pending invitation acceptance.'
    );
    await policyAcceptPage.locator('.alert').waitFor();
    await policyAcceptContext.close();
    allowExpectedFault = false;

    await navigateSpa(page, origin, '/app/admin/organization/policies');
    await page.locator('app-organization-policies .policy').first().waitFor();
    await waitForSettled(page);
    await page
      .locator('app-organization-policies .policy')
      .filter({ hasText: 'Allow invitations and pending acceptance' })
      .locator('input[type="checkbox"]')
      .click();
    await page
      .locator('app-organization-policies button:has-text("Review and save policies")')
      .click();
    await page.locator('app-confirm-dialog button:has-text("Save policies")').click();
    await page.locator('app-organization-policies .message.success').waitFor();
    const restoredAcceptContext = await browser.newContext({
      viewport: { width: 1280, height: 900 }
    });
    const restoredAcceptPage = await restoredAcceptContext.newPage();
    restoredAcceptPage.setDefaultTimeout(15000);
    attachMonitors(restoredAcceptPage);
    await restoredAcceptPage.goto(`${origin}${policyInvite.deliveryPath}`, {
      waitUntil: 'domcontentloaded'
    });
    await restoredAcceptPage.locator('#g-name').fill('QA Policy Recruiter');
    await restoredAcceptPage.locator('#g-phone').fill('+1 555 000 3344');
    await restoredAcceptPage.locator('#g-password').fill(fixturePassword);
    const [restoredAcceptResponse] = await Promise.all([
      restoredAcceptPage.waitForResponse(
        (r) => r.url().includes('/api/auth/accept-invite') && r.request().method() === 'POST'
      ),
      restoredAcceptPage.getByRole('button', { name: 'Complete Setup' }).click()
    ]);
    assert.equal(
      restoredAcceptResponse.status(),
      200,
      'Re-enabled policy should allow the pending invitation to be accepted.'
    );
    await restoredAcceptPage.getByRole('heading', { name: 'Account Ready!' }).waitFor();
    await restoredAcceptContext.close();
    uiWorkflows.invitationPolicyRestrictionAndRestore = true;
    await navigateSpa(page, origin, '/app/admin/organization/invitations');
    await page
      .locator('table.directory-table tbody tr')
      .filter({ hasText: 'qa-policy@northwind-qa.example.test' })
      .locator('td[data-label="Lifecycle"]')
      .getByText('accepted')
      .waitFor();
    await shot(page, 'organization-invitations-final-ledger-1440-light.png');

    // Confirm mutations have propagated to real dashboard analytics.
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();
    await waitForSettled(page);
    const updatedTeamsKpi = await readStatCard('Teams');
    const updatedJobsKpi = await readStatCard('Jobs');
    const updatedPendingInvitationsKpi = await readPendingKpi();
    assert.ok(
      updatedTeamsKpi?.includes('3'),
      `Expected created team in dashboard analytics: ${updatedTeamsKpi}`
    );
    assert.ok(
      updatedJobsKpi?.includes('3'),
      `Expected created job in dashboard analytics: ${updatedJobsKpi}`
    );
    assert.equal(
      updatedPendingInvitationsKpi,
      '1',
      'Dashboard pending invitation count should reflect final lifecycle states.'
    );
    assert.equal(
      await teamSelect.locator('option').count(),
      4,
      'Dashboard team selector should include the new team.'
    );
    await shot(page, 'dashboard-mutations-propagated-1440-light.png');

    // Desktop Dark + Mobile Light/Dark on Dashboard, Performance, Overview
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();
    await waitForSettled(page);
    await setUiTheme(page, 'system');
    const resolvedSystemTheme = await page.locator('html').getAttribute('data-theme');
    assert.equal(await page.evaluate(() => localStorage.getItem('devinsight_theme')), 'system');
    assert.equal(
      resolvedSystemTheme,
      'light',
      'System theme should resolve to the light browser color scheme.'
    );
    uiWorkflows.systemTheme = true;
    layoutChecks.push(await measureLayout(page, 'dashboard-1440-system-light-preference'));
    await shot(page, 'dashboard-1440-system.png');

    await setUiTheme(page, 'dark');
    layoutChecks.push(await measureLayout(page, 'dashboard-1440-dark'));
    await shot(page, 'dashboard-1440-dark.png');

    await navigateSpa(page, origin, '/app/admin/performance');
    await page.locator('app-admin-performance').waitFor();
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'performance-1440-dark'));
    await shot(page, 'performance-1440-dark.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'dashboard-390-dark'));
    await shot(page, 'dashboard-390-dark.png');

    await setUiTheme(page, 'light');
    await navigateSpa(page, origin, '/app/admin/organization');
    await page.locator('app-organization-overview').waitFor();
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'organization-overview-390-light'));
    await shot(page, 'organization-overview-390-light.png');

    await navigateSpa(page, origin, '/app/admin/performance');
    await page.locator('app-admin-performance').waitFor();
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'performance-390-light'));
    await shot(page, 'performance-390-light.png');

    await navigateSpa(page, origin, '/app/admin/organization/invitations');
    await page.locator('app-organization-invitations').waitFor();
    await waitForSettled(page);
    layoutChecks.push(await measureLayout(page, 'invitations-390-light'));
    await shot(page, 'organization-invitations-390-light.png');

    await navigateSpa(page, origin, '/app/admin/teams');
    const mobileTeamCard = page
      .locator('app-admin-teams-page .team-card')
      .filter({ hasText: 'QA Created Team' });
    await mobileTeamCard.click();
    await page.locator('aside[aria-label="Team details: QA Created Team"]').waitFor();
    layoutChecks.push(await measureLayout(page, 'team-drawer-390-light'));
    await shot(page, 'team-drawer-390-light.png');
    await page
      .locator('aside[aria-label="Team details: QA Created Team"] button.drawer__close')
      .click();
    await page
      .locator('aside[aria-label="Team details: QA Created Team"]')
      .waitFor({ state: 'detached' });

    // Cross-organization API isolation probe (Admin A querying Team B1 -> 404)
    allowExpectedFault = true;
    const crossOrgStatus = await page.evaluate(async (foreignTeamId) => {
      const token = localStorage.getItem('token');
      const r = await fetch(`/api/admin-console/performance?days=30&teamId=${foreignTeamId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      return r.status;
    }, String(ids.teamB1));
    assert.equal(
      crossOrgStatus,
      404,
      `Cross-org team filter returned ${crossOrgStatus}, expected 404`
    );

    // Start from a successfully loaded dashboard so refresh progress is observable.
    await page.setViewportSize({ width: 1440, height: 900 });
    await navigateSpa(page, origin, '/app/admin/dashboard');
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();
    await waitForSettled(page);

    // UI error state verification when analytics endpoint fails.
    await page.route('**/api/admin-console/performance*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Simulated analytics outage' })
      })
    );
    const failedPerformanceResponse = page.waitForResponse(
      (r) => r.url().includes('/api/admin-console/performance') && r.request().method() === 'GET'
    );
    await page.getByRole('button', { name: 'Refresh' }).click();
    assert.equal(
      (await failedPerformanceResponse).status(),
      500,
      'Outage probe should return 500.'
    );
    await waitForSettled(page);
    const errText = await page.locator('app-shared-message').innerText();
    assert.ok(
      errText.includes('Simulated analytics outage') || errText.includes('Failed to load'),
      `Error state missing: ${errText}`
    );
    await shot(page, 'dashboard-error-state-1440-light.png');
    await page.unroute('**/api/admin-console/performance*');
    await page.route('**/api/admin-console/performance*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });
    let recoveredPerformanceResponse;
    try {
      await page.getByRole('button', { name: 'Refresh' }).click();
      await page.locator('.loading-strip[role="progressbar"]').waitFor({ state: 'visible' });
      recoveredPerformanceResponse = await page.waitForResponse(
        (r) => r.url().includes('/api/admin-console/performance') && r.request().method() === 'GET',
        { timeout: 30000 }
      );
    } catch (error) {
      console.error(
        `Dashboard retry failure (${error.message}): ${JSON.stringify({ requests: apiRequestLog.slice(-25), responses: apiLog.slice(-25), unexpectedApiErrors: unexpectedApiErrors.slice(-10) })}`
      );
      throw error;
    }
    assert.equal(
      recoveredPerformanceResponse.status(),
      200,
      'Dashboard retry should recover from the simulated outage.'
    );
    await waitForSettled(page);
    await page.locator('.loading-strip[role="progressbar"]').waitFor({ state: 'detached' });
    assert.equal(
      await page.locator('app-shared-message .shared-message').count(),
      0,
      'Dashboard error should clear after retry.'
    );
    uiWorkflows.dashboardErrorRecovery = true;
    uiWorkflows.dashboardLoadingState = true;
    await page.unroute('**/api/admin-console/performance*');
    allowExpectedFault = false;

    // Switch accounts in the same browser context to prove tenant state is cleared.
    await page.locator('button.logout-btn').click();
    await page.waitForURL((url) => url.pathname === '/auth/login', { timeout: 10000 });
    assert.equal(
      await page.evaluate(() => localStorage.getItem('token')),
      null,
      'Logout must remove the prior account token before switching organizations.'
    );
    await loginViaUi(
      page,
      origin,
      'admin@solo-qa.example.test',
      fixturePassword,
      '/app/admin/dashboard'
    );
    await page.locator('app-admin-dashboard-page .overview-band').waitFor();
    await page.waitForFunction(() => document.body.innerText.includes('SoloOrg QA'));
    const soloTeamVal = await page.locator('.panel--filters select').nth(1).inputValue();
    assert.equal(soloTeamVal, '', 'Single-team org must also start on All teams');
    const soloText = await page.locator('app-admin-dashboard-page').innerText();
    assert.ok(
      soloText.includes('Core Solo Team'),
      'Single-team org must show its team data under All teams'
    );
    assert.ok(
      !soloText.includes('Northwind Final QA') &&
        !soloText.includes('QA Created Team') &&
        !soloText.includes('QA Disposable Browser Job'),
      'The second organization must not display cached records from the first account.'
    );
    await page.waitForFunction(
      () => {
        const sidebar = document.querySelector('app-sidebar .sidebar');
        const shellBody = document.querySelector('.shell-body');
        if (!sidebar || !shellBody) return false;
        return (
          Math.abs(sidebar.getBoundingClientRect().width - shellBody.getBoundingClientRect().left) <
          2
        );
      },
      null,
      { timeout: 5000 }
    );
    layoutChecks.push(await measureLayout(page, 'dashboard-account-switch-1440-light'));
    uiWorkflows.accountSwitchIsolation = true;
    await shot(page, 'dashboard-single-team-account-switch-1440-light.png');
    await ctxA.close();

    // ── Context 3: Non-Admin Recruiter permission guard check ─────────────
    const ctxR = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light'
    });
    const pageR = await ctxR.newPage();
    pageR.setDefaultTimeout(15000);
    attachMonitors(pageR);
    await loginViaUi(
      pageR,
      origin,
      'avery@northwind-qa.example.test',
      fixturePassword,
      '/app/recruiter'
    );
    await pageR.goto(`${origin}/app/admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await pageR.waitForTimeout(800);
    assert.ok(
      !new URL(pageR.url()).pathname.startsWith('/app/admin'),
      `Recruiter entered admin URL: ${pageR.url()}`
    );
    await pageR.goto(`${origin}/app/admin/organization/settings`, {
      waitUntil: 'domcontentloaded'
    });
    await pageR.waitForTimeout(800);
    assert.ok(
      !new URL(pageR.url()).pathname.startsWith('/app/admin'),
      `Recruiter entered settings URL: ${pageR.url()}`
    );
    await ctxR.close();

    // Platform-level organization suspension and reactivation on the disposable database.
    const ctxPlatform = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light'
    });
    const pagePlatform = await ctxPlatform.newPage();
    pagePlatform.setDefaultTimeout(15000);
    attachMonitors(pagePlatform);
    await loginViaUi(
      pagePlatform,
      origin,
      'platform@qa.example.test',
      fixturePassword,
      '/super-admin/dashboard'
    );
    const organizationsNav = pagePlatform.locator('app-sa-shell a[routerLink="organizations"]');
    await organizationsNav.waitFor({ state: 'visible' });
    await organizationsNav.click();
    await pagePlatform.waitForURL((url) => url.pathname === '/super-admin/organizations');
    const targetOrganizationRow = pagePlatform
      .locator('app-sa-organizations tbody tr')
      .filter({ hasText: 'Northwind Final QA' });
    await targetOrganizationRow.waitFor();
    const [suspendResponse] = await Promise.all([
      pagePlatform.waitForResponse(
        (r) =>
          r.url().includes(`/api/super-admin/organizations/${ids.orgA}/suspend`) &&
          r.request().method() === 'PATCH'
      ),
      targetOrganizationRow.getByRole('button', { name: 'Suspend' }).click()
    ]);
    assert.equal(suspendResponse.status(), 200, 'Organization suspension should return 200.');
    await targetOrganizationRow.getByText('Suspended', { exact: true }).waitFor();
    const [activateResponse] = await Promise.all([
      pagePlatform.waitForResponse(
        (r) =>
          r.url().includes(`/api/super-admin/organizations/${ids.orgA}/activate`) &&
          r.request().method() === 'PATCH'
      ),
      targetOrganizationRow.getByRole('button', { name: 'Activate' }).click()
    ]);
    assert.equal(activateResponse.status(), 200, 'Organization reactivation should return 200.');
    await targetOrganizationRow.getByText('Active', { exact: true }).waitFor();
    uiWorkflows.organizationSuspendedAndReactivated = true;
    await shot(pagePlatform, 'super-admin-org-suspended-reactivated-1440-light.png');
    await ctxPlatform.close();

    const overflowFailures = layoutChecks.filter((c) => c.horizontalOverflow || c.clippedCount > 0);
    assert.equal(
      overflowFailures.length,
      0,
      `Layout overflow detected: ${JSON.stringify(overflowFailures)}`
    );
    assert.equal(
      unexpectedApiErrors.length,
      0,
      `Unexpected API >=400 responses: ${JSON.stringify(unexpectedApiErrors)}`
    );
    assert.equal(consoleErrors.length, 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert.equal(runtimeErrors.length, 0, `Runtime errors: ${JSON.stringify(runtimeErrors)}`);

    const summary = {
      verifiedAt: new Date().toISOString(),
      productionDatabaseUsed: false,
      disposableDatabaseName: databaseName,
      rateLimitsWeakened: false,
      playwrightResolvedFrom: resolvedFrom,
      browserExecutablePath: executablePath,
      allTeamsInitialSelectedOnOrgWithSavedDefault: initialTeamValue === '',
      pendingInvitationsAllTeams: pendingAllTeams,
      pendingInvitationsPlatformTeam: pendingPlatform,
      pendingInvitationsProductTeamWithZero: pendingProduct,
      dashboardAnalyticsAfterMutations: {
        teams: updatedTeamsKpi,
        jobs: updatedJobsKpi,
        pendingInvitations: updatedPendingInvitationsKpi
      },
      singleTeamOrgAllTeamsVerified: true,
      crossOrgTeamFilterStatus: crossOrgStatus,
      recruiterAdminGuardBlocked: true,
      invitationAcceptanceBlockedByPolicyStatus: blockedAcceptResponse.status(),
      systemThemeResolvedAs: resolvedSystemTheme,
      uiWorkflows,
      errorStateVerified: errText,
      layoutChecksCount: layoutChecks.length,
      overflowFailureCount: overflowFailures.length,
      layoutChecks,
      screenshots,
      consoleErrorCount: consoleErrors.length,
      runtimeErrorCount: runtimeErrors.length,
      unexpectedApiErrorCount: unexpectedApiErrors.length,
      expectedNegativeProbeCount: expectedNegativeProbes.length,
      apiRequestCount: apiRequestLog.length,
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
