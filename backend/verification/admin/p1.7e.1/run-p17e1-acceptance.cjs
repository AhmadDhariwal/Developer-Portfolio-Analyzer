'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { createRequire } = require('node:module');

const repoRoot = path.resolve(__dirname, '../../../..');
const backendRoot = path.join(repoRoot, 'backend');
const backendRequire = createRequire(path.join(backendRoot, 'package.json'));
const bcrypt = backendRequire('bcryptjs');
const mongoose = backendRequire('mongoose');

const distDir = path.join(repoRoot, 'frontend/dist/frontend/browser');
const outDir = __dirname;
const screenshotsDir = path.join(outDir, 'screenshots');

const playwrightCandidates = [
  process.env.PLAYWRIGHT_CORE_PATH,
  'C:\\Users\\Ahmad\\AppData\\Local\\npm-cache\\_npx\\e058441c325e062a\\node_modules\\playwright-core',
  path.join(repoRoot, 'node_modules/playwright-core'),
  path.join(backendRoot, 'node_modules/playwright-core'),
  path.join(repoRoot, 'frontend/node_modules/playwright-core')
].filter(Boolean);

function loadPlaywright() {
  for (const candidate of playwrightCandidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }
  return require('playwright-core');
}

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
].filter(Boolean);

function findChrome() {
  for (const candidate of chromeCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Chrome executable not found');
}

const { chromium } = loadPlaywright();
const { startMongo } = require(
  path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo')
);
const User = require(path.join(backendRoot, 'src/modules/auth/models/user'));
const Organization = require(path.join(backendRoot, 'src/modules/admin/models/organization'));
const Team = require(path.join(backendRoot, 'src/modules/admin/models/team'));
const Membership = require(path.join(backendRoot, 'src/modules/admin/models/membership'));
const Job = require(path.join(backendRoot, 'src/modules/recruiter/models/Job'));
const Analysis = require(path.join(backendRoot, 'src/modules/skill-gap/models/analysis'));
const ResumeAnalysis = require(path.join(backendRoot, 'src/modules/resume/models/resumeAnalysis'));
const Recommendation = require(
  path.join(backendRoot, 'src/modules/recommendations/models/recommendation')
);
const AuditLog = require(path.join(backendRoot, 'src/modules/admin/models/auditLog'));
const SupportTicket = require(path.join(backendRoot, 'src/modules/support/models/supportTicket'));
const PlatformSettings = require(
  path.join(backendRoot, 'src/modules/super-admin/models/platformSettings')
);
const integrationGovernance = require(
  path.join(backendRoot, 'src/modules/integrations/services/integrationMongoGovernanceService')
);

const MOJIBAKE_RE = /\u00C2\u00B7|\u00E2\u20AC\u00A6|\u00C3\u2014|\u00E2\u20AC\u201D/;
const SENTINEL = 'SECRET_P17E1_SENTINEL';
const TRAP_IP = '10.20.30.40';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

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

function startStaticAndProxyServer(apiPort, webPort) {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath.startsWith('/api/') || urlPath === '/api' || urlPath.startsWith('/uploads/')) {
      const proxyReq = http.request(
        {
          hostname: 'localhost',
          port: apiPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `localhost:${apiPort}` }
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        }
      );
      proxyReq.on('error', (err) => {
        res.statusCode = 502;
        res.end(`Proxy error: ${err.message}`);
      });
      req.pipe(proxyReq, { end: true });
      return;
    }

    const sanitized = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(
      distDir,
      sanitized === '\\' || sanitized === '/' ? 'index.html' : sanitized
    );
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(webPort, '127.0.0.1', () => resolve(server));
  });
}

async function waitForApiReady(apiPort, child) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Express --api-only exited early (${child.exitCode})`);
    }
    try {
      const res = await fetch(`http://localhost:${apiPort}/api/super-admin/settings`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.status === 401) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Express --api-only timeout');
}

async function apiLogin(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, token: body?.token || body?.accessToken || '' };
}

async function waitForUiIdle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(450);
}

async function loginThroughUi(page, baseUrl, email, password) {
  await page.goto(`${baseUrl}/auth/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#login-email');
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.includes('/auth/login'), { timeout: 20000 }),
    page.click('button[type="submit"]')
  ]);
  await waitForUiIdle(page);
}

async function setThemeViaSelect(page, preference) {
  await page.selectOption('.sa-theme-picker__select', preference);
  await page.waitForTimeout(250);
  return page.evaluate(() => ({
    preference: localStorage.getItem('devinsight_theme'),
    dataTheme: document.documentElement.getAttribute('data-theme')
  }));
}

async function inspectSurface(page, label, activeThemeOverride = null) {
  return page.evaluate(({ lbl, themeOverride }) => {
    const activeTheme = themeOverride || document.documentElement.getAttribute('data-theme') || 'light';

    const parseRgba = (str) => {
      const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4])
      };
    };
    const composite = (fg, bg) => {
      const a = fg.a;
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1
      };
    };
    const effectiveBg = (el) => {
      const stack = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const bg = parseRgba(getComputedStyle(cur).backgroundColor);
        if (bg && bg.a > 0) stack.push(bg);
        cur = cur.parentElement;
      }
      let acc = activeTheme === 'dark' ? { r: 15, g: 23, b: 42, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
      for (let i = stack.length - 1; i >= 0; i -= 1) acc = composite(stack[i], acc);
      return acc;
    };
    const luminance = ({ r, g, b }) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrastRatio = (fg, bg) => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const pickFont = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight };
    };

    const clippedControls = [];
    const controlSelectors = [
      '.sa-topbar__menu-btn',
      '.sa-theme-picker__select',
      '.sa-header button',
      '.sa-filters input',
      '.sa-filters select',
      '.sa-filters button',
      '.row-actions button',
      '.row-actions a',
      '.sa-pager button',
      '.sa-settings__content-actions button',
      '.sa-modal button',
      '.sa-drawer__sheet button'
    ].join(', ');
    let visibleControls = 0;

    document.querySelectorAll(controlSelectors).forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      visibleControls += 1;

      const scrollWrap = el.closest('.sa-table-scroll, .read-table-scroll, .sa-details__table-scroll');
      const insideScroll =
        scrollWrap && scrollWrap.scrollWidth > scrollWrap.clientWidth + 2 && window.innerWidth < 1200;
      if (!insideScroll && (rect.right > window.innerWidth + 1 || rect.left < -1)) {
        clippedControls.push({
          tag: el.tagName,
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          win: window.innerWidth
        });
      }
    });

    const filterOverlaps = [];
    document.querySelectorAll('.sa-filters, .activity-filters').forEach((bar) => {
      const rects = Array.from(bar.children)
        .map((c) => ({ cls: String(c.className || ''), rect: c.getBoundingClientRect() }))
        .filter((item) => item.rect.width > 0 && item.rect.height > 0);
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i].rect;
          const b = rects[j].rect;
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 2 && oy > 2) filterOverlaps.push({ a: rects[i].cls, b: rects[j].cls });
        }
      }
    });

    const contrastSelectors = [
      '.sa-shell h1',
      '.sa-shell h2',
      '.sa-shell h3',
      '.sa-shell button.primary:not(:disabled)',
      '.sa-shell button.secondary:not(:disabled)',
      '.sa-shell button.ghost:not(:disabled)',
      '.sa-shell button.danger:not(:disabled)',
      '.sa-shell .action-btn:not(:disabled)',
      '.sa-shell .sa-topbar__current',
      '.sa-shell .sa-nav__scroll a.active'
    ].join(', ');
    let minContrast = 99;
    let contrastChecks = 0;
    const contrastFailures = [];
    document.querySelectorAll(contrastSelectors).forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.9) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (!(el.innerText || '').trim()) return;
      const fg = parseRgba(cs.color);
      if (!fg) return;
      const bg = effectiveBg(el);
      const effFg = fg.a < 1 ? composite(fg, bg) : fg;
      const ratio = Number(contrastRatio(effFg, bg).toFixed(2));
      contrastChecks += 1;
      if (ratio < minContrast) minContrast = ratio;
      const fontSize = parseFloat(cs.fontSize) || 14;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && Number(cs.fontWeight) >= 700);
      const threshold = isLarge ? 3.0 : 4.5;
      if (ratio < threshold) contrastFailures.push({ tag: el.tagName, ratio, threshold });
    });

    const saMain = document.querySelector('.sa-main');
    const topbarLeft = document.querySelector('.sa-topbar__left');

    return {
      label: lbl,
      theme: activeTheme,
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      saMainGridTemplateColumns: saMain ? getComputedStyle(saMain).gridTemplateColumns : null,
      topbarLeftOverflowX: topbarLeft ? getComputedStyle(topbarLeft).overflowX : null,
      visibleControls,
      clippedControls,
      filterOverlaps,
      contrastChecks,
      minContrast: contrastChecks > 0 ? minContrast : null,
      contrastFailures,
      fonts: {
        sidebar: pickFont('.sa-nav'),
        topbar: pickFont('.sa-topbar'),
        h1: pickFont('h1'),
        h2: pickFont('h2, .sa-section__title'),
        h3: pickFont('h3, .sa-health__card-title, .sa-card__title')
      }
    };
  }, { lbl: label, themeOverride: activeThemeOverride });
}

async function run() {
  const indexHtmlPath = path.join(distDir, 'index.html');
  assert.equal(fs.existsSync(indexHtmlPath), true, 'Compiled Angular bundle index.html missing');
  const distIndexSha = crypto.createHash('sha256').update(fs.readFileSync(indexHtmlPath)).digest('hex');
  const distMtimeMs = fs.statSync(indexHtmlPath).mtimeMs;
  const latestSaShellMtimeMs = fs.statSync(
    path.join(repoRoot, 'frontend/src/app/features/super-admin/sa-shell.component.scss')
  ).mtimeMs;

  fs.mkdirSync(screenshotsDir, { recursive: true });
  const mongo = await startMongo({ replicaSet: 'p17e1-final-acceptance' });
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const settingsKey = 'p17e1-settings-secret-key';
  const password = 'Password123!';
  const passwordHash = await bcrypt.hash(password, 10);

  const evidence = {
    phase: 'P1.7E.1',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    productionDatabaseUsed: false,
    bundleProvenance: {
      distDir: 'frontend/dist/frontend/browser',
      indexHtmlSha256: distIndexSha,
      distBuiltAfterSaShellEdit: distMtimeMs >= latestSaShellMtimeMs
    },
    consoleErrors: [],
    pageErrors: [],
    unexpectedHttpFailures: [],
    authorizationAndIsolation: {},
    mongoParity: {},
    lifecycleAndMutations: {},
    privacyAndSecurity: {},
    themeAndNavigation: {},
    surfaces: [],
    screenshots: []
  };

  let apiChild = null;
  let webServer = null;
  let browser = null;

  try {
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Job,
      Analysis,
      ResumeAnalysis,
      Recommendation,
      AuditLog,
      SupportTicket,
      PlatformSettings
    ]) {
      await Model.init();
    }

    await PlatformSettings.create({
      scope: 'global',
      general: { platformName: 'DevInsight AI', defaultTimezone: 'UTC', defaultLanguage: 'en' },
      organization: { maxTeamsPerOrganization: 5, recruiterLimitPerOrg: 5 },
      ai: { usageLimitPerDay: 6 }
    });
    await integrationGovernance.initialize();

    const now = new Date();
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0, 0)
    );

    const superAdmin = await User.create({
      name: 'Super Admin Principal',
      email: 'sa-accept@test.local',
      password: passwordHash,
      role: 'super_admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const orgOwner = await User.create({
      name: 'Alpha Owner',
      email: 'owner-alpha@test.local',
      password: passwordHash,
      role: 'admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const alphaOrg = await Organization.create({
      name: 'Alpha Systems',
      slug: 'alpha-systems',
      industry: 'Developer Tools',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id
    });
    orgOwner.organizationId = alphaOrg._id;
    await orgOwner.save();

    const betaOrg = await Organization.create({
      name: 'Beta Cloud',
      slug: 'beta-cloud',
      industry: 'Cloud Infrastructure',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id,
      isSuspended: true
    });
    const hiringTeam = await Team.create({
      name: 'Platform Hiring Team',
      slug: 'platform-hiring-team',
      organizationId: alphaOrg._id,
      isActive: true,
      createdBy: superAdmin._id
    });
    const coreTeam = await Team.create({
      name: 'Core Engineering Team',
      slug: 'core-engineering-team',
      organizationId: alphaOrg._id,
      isActive: true,
      createdBy: superAdmin._id
    });
    const alphaRecruiter = await User.create({
      name: 'Alpha Recruiter',
      email: 'recruiter-alpha@test.local',
      password: passwordHash,
      role: 'recruiter',
      organizationId: alphaOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const alphaDev = await User.create({
      name: 'Alpha Developer',
      email: 'dev-alpha@test.local',
      password: passwordHash,
      role: 'developer',
      organizationId: alphaOrg._id,
      careerStack: 'Backend',
      experienceLevel: '3-5 years',
      githubUsername: 'octocat',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    await Membership.create([
      {
        organizationId: alphaOrg._id,
        userId: orgOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: alphaOrg._id,
        userId: alphaRecruiter._id,
        teamId: null,
        role: 'member',
        status: 'active'
      }
    ]);

    // 3 closed / 4 total = 75% Job closure rate
    await Job.create([
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Backend Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Platform Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Systems Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'DevOps Engineer', status: 'open' }
    ]);

    // 2 analyses + 1 resume + 1 recommendation = 4 / 6 daily AI records
    await Analysis.create([
      { userId: alphaDev._id, githubScore: 90, readinessScore: 88, createdAt: todayUtc },
      { userId: alphaDev._id, githubScore: 92, readinessScore: 90, createdAt: todayUtc }
    ]);
    await ResumeAnalysis.create({
      userId: alphaDev._id,
      fileId: new mongoose.Types.ObjectId(),
      fileName: 'cv.pdf',
      fileSize: 1024,
      atsScore: 85,
      createdAt: todayUtc,
      analyzedAt: todayUtc
    });
    await Recommendation.create({
      userId: alphaDev._id,
      title: 'Deepen Distributed Systems',
      careerStack: 'Backend',
      createdAt: todayUtc
    });

    await AuditLog.create([
      {
        actor: alphaDev._id,
        organizationId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${alphaDev._id}`,
        statusCode: 403,
        timestamp: todayUtc
      },
      // Privacy / tenant traps that must NEVER appear on platform activity/security summary
      {
        actor: orgOwner._id,
        organizationId: alphaOrg._id,
        action: 'TENANT_MEMBER_INVITED',
        method: 'POST',
        route: '/api/admin-console/members/invite',
        statusCode: 201,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: null,
        action: 'PLATFORM_ACCOUNT_DELETED',
        method: 'DELETE',
        route: `/api/super-admin/users/${betaOrg._id}`,
        statusCode: 200,
        deleted: true,
        ipAddress: TRAP_IP,
        metadata: { token: SENTINEL },
        timestamp: todayUtc
      }
    ]);

    await SupportTicket.create([
      {
        userId: alphaDev._id,
        name: 'Alpha Developer',
        email: 'dev-alpha@test.local',
        category: 'account_issue',
        priority: 'high',
        subject: 'Team invite link expired',
        message: 'Our team invite link expired before login.',
        status: 'in_progress',
        dedupeKey: 'p17e1-ticket-1',
        dedupeWindow: 1
      },
      {
        userId: alphaRecruiter._id,
        name: 'Alpha Recruiter',
        email: 'recruiter-alpha@test.local',
        category: 'feature_request',
        priority: 'medium',
        subject: 'Bulk export candidate scores',
        message: 'Could we export candidate pipeline metrics to CSV?',
        status: 'open',
        dedupeKey: 'p17e1-ticket-2',
        dedupeWindow: 2
      }
    ]);

    await mongoose.disconnect();

    apiChild = spawn(process.execPath, [path.join(backendRoot, 'index.js'), '--api-only'], {
      cwd: backendRoot,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(apiPort),
        MONGODB_URI: mongo.uri,
        MONGO_URI: mongo.uri,
        REDIS_URL: '',
        JWT_SECRET: jwtSecret,
        SETTINGS_ENCRYPTION_KEY: settingsKey
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    await waitForApiReady(apiPort, apiChild);
    webServer = await startStaticAndProxyServer(apiPort, webPort);
    const baseUrl = `http://127.0.0.1:${webPort}`;

    // 1. Role & boundary HTTP isolation checks
    const unauthSecRes = await fetch(`${baseUrl}/api/super-admin/security-summary`);
    const adminLogin = await apiLogin(baseUrl, orgOwner.email, password);
    const adminOnPlatformRes = await fetch(`${baseUrl}/api/super-admin/dashboard`, {
      headers: { Authorization: `Bearer ${adminLogin.token}` }
    });
    const saLogin = await apiLogin(baseUrl, superAdmin.email, password);
    const saOnTenantOverviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${saLogin.token}` }
    });
    const recPreLogin = await apiLogin(baseUrl, alphaRecruiter.email, password);

    evidence.authorizationAndIsolation = {
      unauthSecuritySummaryStatus: unauthSecRes.status,
      adminOnPlatformDashboardStatus: adminOnPlatformRes.status,
      superAdminOnTenantOverviewStatus: saOnTenantOverviewRes.status
    };

    browser = await chromium.launch({
      executablePath: findChrome(),
      headless: true,
      args: ['--no-sandbox', '--disable-gpu']
    });

    // Non-privileged UI redirect check (signed-out & Developer)
    const unauthCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const unauthPage = await unauthCtx.newPage();
    await unauthPage.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await unauthPage.waitForURL((u) => !u.pathname.startsWith('/super-admin'), { timeout: 10000 });
    evidence.authorizationAndIsolation.signedOutRedirectPath = new URL(unauthPage.url()).pathname;
    await loginThroughUi(unauthPage, baseUrl, alphaDev.email, password);
    await unauthPage.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await unauthPage.waitForURL((u) => !u.pathname.startsWith('/super-admin'), { timeout: 10000 });
    evidence.authorizationAndIsolation.developerRedirectPath = new URL(unauthPage.url()).pathname;
    await unauthCtx.close();

    // Main Super Admin browser context
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light'
    });
    const page = await ctx.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') evidence.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => evidence.pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().includes('/auth/login')) {
        evidence.unexpectedHttpFailures.push({ status: res.status(), url: res.url() });
      }
    });

    // 2. Super Admin UI Login -> Dashboard (Light, Dark & System auto-follow)
    await loginThroughUi(page, baseUrl, superAdmin.email, password);
    assert.ok(new URL(page.url()).pathname.startsWith('/super-admin'), 'Super Admin did not land on /super-admin');

    const recordSurface = async (name, route, viewport, shotFile = null, activeThemeOverride = null) => {
      await page.setViewportSize(viewport);
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
      await waitForUiIdle(page);
      const metrics = await inspectSurface(page, name, activeThemeOverride);
      evidence.surfaces.push(metrics);
      if (shotFile) {
        const dest = path.join(screenshotsDir, shotFile);
        await page.screenshot({ path: dest, fullPage: true });
        evidence.screenshots.push(`backend/verification/admin/p1.7e.1/screenshots/${shotFile}`);
      }
      return metrics;
    };

    await recordSurface('dashboard-1440-light', '/super-admin/dashboard', { width: 1440, height: 900 }, '01-dashboard-desktop-light.png', 'light');
    const dashText = await page.locator('main').innerText();
    evidence.mongoParity.dashboard = {
      has2Orgs: /\b2\b/.test(dashText),
      has4AiAnalyses: /\b4\b/.test(dashText)
    };

    // Dark theme via UI select + System theme auto-follow OS preference
    const darkState = await setThemeViaSelect(page, 'dark');
    const sysDarkApplied = await (async () => {
      await page.emulateMedia({ colorScheme: 'dark' });
      const sDark = await setThemeViaSelect(page, 'system');
      await page.emulateMedia({ colorScheme: 'light' });
      await page.waitForTimeout(250);
      const afterOsLight = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(250);
      const afterOsDark = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      return { selectedDark: darkState.dataTheme === 'dark', systemInitDark: sDark.dataTheme === 'dark', autoFollowLight: afterOsLight === 'light', autoFollowDark: afterOsDark === 'dark' };
    })();
    evidence.themeAndNavigation.themeChecks = sysDarkApplied;

    // Capture Analytics in System Dark and Light
    await recordSurface('analytics-1440-system-dark', '/super-admin/analytics', { width: 1440, height: 900 }, '02-analytics-desktop-system-dark.png', 'dark');
    await setThemeViaSelect(page, 'light');
    await waitForUiIdle(page);
    await recordSurface('analytics-1440-light', '/super-admin/analytics', { width: 1440, height: 900 }, '03-analytics-desktop-light.png', 'light');
    const analyticsText = await page.locator('main').innerText();
    evidence.mongoParity.analytics = {
      hasJobClosureRate: /Job closure rate/i.test(analyticsText),
      has75Pct: /\b75%/.test(analyticsText),
      hasLegacyHiringSuccess: /Hiring success/i.test(analyticsText),
      hasEstDailyAiRecords: /Est\.?\s*daily AI records/i.test(analyticsText),
      has4Of6Ai: /4\s*\/\s*6/.test(analyticsText),
      hasMojibake: MOJIBAKE_RE.test(analyticsText)
    };

    // 3. Organizations & Mobile 390px Org Detail + Live Suspend/Reactivate
    await recordSurface('organizations-1440-light', '/super-admin/organizations', { width: 1440, height: 900 }, null, 'light');
    await recordSurface('org-detail-390-light', `/super-admin/organizations/${alphaOrg._id}`, { width: 390, height: 844 }, '04-org-detail-mobile-light.png', 'light');
    await setThemeViaSelect(page, 'dark');
    await waitForUiIdle(page);
    const orgMobileDark = await inspectSurface(page, 'org-detail-390-dark', 'dark');
    evidence.surfaces.push(orgMobileDark);
    await page.screenshot({ path: path.join(screenshotsDir, '05-org-detail-mobile-dark.png'), fullPage: true });
    evidence.screenshots.push('backend/verification/admin/p1.7e.1/screenshots/05-org-detail-mobile-dark.png');

    await setThemeViaSelect(page, 'light');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('.sa-header button:has-text("Suspend")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForSelector('.sa-header button:has-text("Reactivate")');
    await mongoose.connect(mongo.uri);
    const suspendedOrgDoc = await Organization.findById(alphaOrg._id).lean();
    await mongoose.disconnect();
    await page.click('.sa-header button:has-text("Reactivate")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForSelector('.sa-header button:has-text("Suspend")');
    await mongoose.connect(mongo.uri);
    const reactivatedOrgDoc = await Organization.findById(alphaOrg._id).lean();
    await mongoose.disconnect();
    evidence.lifecycleAndMutations.organizationSuspension = {
      suspendedInDb: Boolean(suspendedOrgDoc?.isSuspended),
      reactivatedInDb: Boolean(reactivatedOrgDoc && !reactivatedOrgDoc.isSuspended)
    };

    // 4. Admins, Recruiters, Developers, Teams + Team Assignment + Session Revocation Lifecycle
    await recordSurface('admins-1440-light', '/super-admin/admins', { width: 1440, height: 900 }, null, 'light');
    await recordSurface('developers-1440-light', '/super-admin/developers', { width: 1440, height: 900 }, null, 'light');
    await recordSurface('teams-1440-light', '/super-admin/teams', { width: 1440, height: 900 }, null, 'light');

    await recordSurface('recruiters-1024-light', '/super-admin/recruiters', { width: 1024, height: 768 }, '06-recruiters-tablet-light.png', 'light');
    await recordSurface('recruiters-1440-light', '/super-admin/recruiters', { width: 1440, height: 900 }, '07-recruiters-desktop-light.png', 'light');

    // Open Analytics drawer and assign Platform Hiring Team
    await page.click('button:has-text("Analytics")');
    await page.waitForSelector('.sa-drawer__sheet select');
    await page.selectOption('.sa-drawer__sheet select', String(hiringTeam._id));
    await page.click('.sa-drawer__sheet button:has-text("Assign team")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForSelector(`.sa-drawer__team:has-text("${hiringTeam.name}")`);
    await page.click('.sa-drawer__sheet button:has-text("Close")');
    await waitForUiIdle(page);

    // Deactivate & Reactivate recruiter -> verify pre-deactivation JWT stays revoked!
    await page.click('tbody button:has-text("Deactivate")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForSelector('tbody button:has-text("Reactivate")');

    const staleAfterDeactivate = await fetch(`${baseUrl}/api/recruiter/dashboard`, {
      headers: { Authorization: `Bearer ${recPreLogin.token}` }
    });

    await page.click('tbody button:has-text("Reactivate")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForSelector('tbody button:has-text("Deactivate")');

    const oldJwtAfterReactivate = await fetch(`${baseUrl}/api/recruiter/dashboard`, {
      headers: { Authorization: `Bearer ${recPreLogin.token}` }
    });
    const recFreshLogin = await apiLogin(baseUrl, alphaRecruiter.email, password);
    const freshDashRes = await fetch(`${baseUrl}/api/recruiter/dashboard`, {
      headers: { Authorization: `Bearer ${recFreshLogin.token}` }
    });

    await mongoose.connect(mongo.uri);
    const activeTeamGrant = await Membership.findOne({
      organizationId: alphaOrg._id,
      userId: alphaRecruiter._id,
      teamId: hiringTeam._id,
      status: 'active'
    }).lean();
    await mongoose.disconnect();

    evidence.lifecycleAndMutations.recruiterMembershipAndSession = {
      teamGrantPersistedInDb: Boolean(activeTeamGrant),
      staleJwtAfterDeactivateStatus: staleAfterDeactivate.status,
      oldJwtAfterReactivateStatus: oldJwtAfterReactivate.status,
      freshRecruiterDashboardAfterReactivateStatus: freshDashRes.status
    };

    // User details page check (Desktop & Mobile)
    await recordSurface('user-detail-1440-light', `/super-admin/users/${alphaRecruiter._id}`, { width: 1440, height: 900 }, null, 'light');
    await recordSurface('user-detail-390-light', `/super-admin/users/${alphaRecruiter._id}`, { width: 390, height: 844 }, '08-user-detail-mobile-light.png', 'light');
    const userDetailText = await page.locator('main').innerText();
    evidence.mongoParity.userDetail = {
      showsAssignedTeamGrant: userDetailText.includes(hiringTeam.name)
    };

    // 5. Settings Save + Support Ticket Reply
    await recordSurface('settings-1440-light', '/super-admin/settings', { width: 1440, height: 900 }, null, 'light');
    const langInput = page.locator('input[formControlName="defaultLanguage"]');
    await langInput.fill('en-US');
    await page.click('.sa-settings__content-actions button:has-text("Save")');
    await page.waitForSelector('app-confirm-dialog button:has-text("Confirm")');
    await page.click('app-confirm-dialog button:has-text("Confirm")');
    await page.waitForTimeout(450);
    await setThemeViaSelect(page, 'dark');
    await recordSurface('settings-390-dark', '/super-admin/settings', { width: 390, height: 844 }, '09-settings-mobile-dark.png', 'dark');
    await mongoose.connect(mongo.uri);
    const savedSettings = await PlatformSettings.findOne({ scope: 'global' }).lean();
    await mongoose.disconnect();
    evidence.lifecycleAndMutations.settingsSave = {
      defaultLanguageInDb: savedSettings?.general?.defaultLanguage || null
    };

    await setThemeViaSelect(page, 'light');
    await recordSurface('support-1440-light', '/super-admin/support', { width: 1440, height: 900 }, null, 'light');
    await page.click('table button:has-text("Open")');
    await page.waitForSelector('.sad');
    const replyText = 'Investigating invite token expiry.';
    await page.fill('.sad textarea', replyText);
    await page.click('.sad button:has-text("Send reply")');
    await page.waitForSelector(`.sad__reply-body:has-text("${replyText}")`);
    await mongoose.connect(mongo.uri);
    const updatedTicket = await SupportTicket.findOne({ subject: 'Team invite link expired' }).lean();
    await mongoose.disconnect();
    evidence.lifecycleAndMutations.supportReply = {
      replyCountInDb: updatedTicket?.replies?.length ?? 0,
      latestReplyMatches: updatedTicket?.replies?.some((r) => r.body === replyText) ?? false
    };

    // 6. Activity Logs & Security Summary Privacy Check + System Health
    await recordSurface('activity-1440-light', '/super-admin/activity-logs', { width: 1440, height: 900 }, '10-activity-desktop-light.png', 'light');
    const activityText = await page.locator('main').innerText();
    evidence.privacyAndSecurity.activityPage = {
      hasSecuritySummary: activityText.includes('Security & Privileged Activity Summary'),
      hasSuspendOp: activityText.includes('Suspend organization'),
      hasAssignTeamOp: activityText.includes('Assign recruiter team'),
      hasAccountStatusOp: activityText.includes('Change account status'),
      hasDeniedRoute: activityText.includes('/api/super-admin/users/:id'),
      hasValidMiddot: activityText.includes('\u00B7'),
      hasMojibake: MOJIBAKE_RE.test(activityText),
      excludesTenantEvent: !activityText.includes('TENANT_MEMBER_INVITED'),
      excludesArchivedSentinel: !activityText.includes(SENTINEL),
      excludesTrapIp: !activityText.includes(TRAP_IP)
    };

    await recordSurface('health-1440-light', '/super-admin/health', { width: 1440, height: 900 }, '11-health-desktop-light.png', 'light');
    const healthText = await page.locator('main').innerText();
    evidence.mongoParity.health = {
      hasMongoPrimaryStore: healthText.includes('MongoDB Primary Store'),
      hasFormattedAiCategory: /\bAI\b/.test(healthText) && !/\bAi\b/.test(healthText),
      excludesSecrets: !healthText.includes('settings-secret-key')
    };

    // 7. Logout & post-logout guard check
    await page.click('.sa-nav__exit');
    await page.waitForURL((u) => !u.pathname.startsWith('/super-admin'), { timeout: 10000 });
    const postLogoutPath = new URL(page.url()).pathname;
    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => !u.pathname.startsWith('/super-admin'), { timeout: 10000 });
    evidence.themeAndNavigation.logoutRedirectedTo = postLogoutPath;
    evidence.themeAndNavigation.postLogoutGuardRedirectedTo = new URL(page.url()).pathname;

    // Strict assertions
    assert.equal(evidence.consoleErrors.length, 0, JSON.stringify(evidence.consoleErrors));
    assert.equal(evidence.pageErrors.length, 0, JSON.stringify(evidence.pageErrors));
    assert.equal(evidence.unexpectedHttpFailures.length, 0, JSON.stringify(evidence.unexpectedHttpFailures));
    assert.equal(evidence.authorizationAndIsolation.unauthSecuritySummaryStatus, 401);
    assert.equal(evidence.authorizationAndIsolation.adminOnPlatformDashboardStatus, 403);
    assert.equal(evidence.authorizationAndIsolation.superAdminOnTenantOverviewStatus, 403);
    assert.equal(evidence.themeAndNavigation.themeChecks.selectedDark, true);
    assert.equal(evidence.themeAndNavigation.themeChecks.systemInitDark, true);
    assert.equal(evidence.themeAndNavigation.themeChecks.autoFollowLight, true);
    assert.equal(evidence.themeAndNavigation.themeChecks.autoFollowDark, true);
    assert.equal(evidence.mongoParity.analytics.hasJobClosureRate, true);
    assert.equal(evidence.mongoParity.analytics.has75Pct, true);
    assert.equal(evidence.mongoParity.analytics.hasLegacyHiringSuccess, false);
    assert.equal(evidence.mongoParity.analytics.hasEstDailyAiRecords, true);
    assert.equal(evidence.mongoParity.analytics.has4Of6Ai, true);
    assert.equal(evidence.mongoParity.analytics.hasMojibake, false);
    assert.equal(evidence.mongoParity.userDetail.showsAssignedTeamGrant, true);
    assert.equal(evidence.mongoParity.health.hasMongoPrimaryStore, true);
    assert.equal(evidence.mongoParity.health.hasFormattedAiCategory, true);
    assert.equal(evidence.lifecycleAndMutations.organizationSuspension.suspendedInDb, true);
    assert.equal(evidence.lifecycleAndMutations.organizationSuspension.reactivatedInDb, true);
    assert.equal(evidence.lifecycleAndMutations.recruiterMembershipAndSession.teamGrantPersistedInDb, true);
    assert.equal(evidence.lifecycleAndMutations.recruiterMembershipAndSession.staleJwtAfterDeactivateStatus, 401);
    assert.equal(evidence.lifecycleAndMutations.recruiterMembershipAndSession.oldJwtAfterReactivateStatus, 401);
    assert.equal(evidence.lifecycleAndMutations.recruiterMembershipAndSession.freshRecruiterDashboardAfterReactivateStatus, 200);
    assert.equal(evidence.lifecycleAndMutations.settingsSave.defaultLanguageInDb, 'en-US');
    assert.equal(evidence.lifecycleAndMutations.supportReply.latestReplyMatches, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasSecuritySummary, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasSuspendOp, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasAssignTeamOp, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasAccountStatusOp, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasDeniedRoute, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasValidMiddot, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.hasMojibake, false);
    assert.equal(evidence.privacyAndSecurity.activityPage.excludesTenantEvent, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.excludesArchivedSentinel, true);
    assert.equal(evidence.privacyAndSecurity.activityPage.excludesTrapIp, true);

    for (const s of evidence.surfaces) {
      assert.equal(s.overflowPx, 0, `Overflow on ${s.label}: ${s.overflowPx}px`);
      assert.equal(s.clippedControls.length, 0, `Clipped controls on ${s.label}: ${JSON.stringify(s.clippedControls)}`);
      assert.equal(s.filterOverlaps.length, 0, `Filter overlaps on ${s.label}: ${JSON.stringify(s.filterOverlaps)}`);
      assert.equal(s.contrastFailures.length, 0, `Contrast failures on ${s.label}: ${JSON.stringify(s.contrastFailures)}`);
      assert.notEqual(s.topbarLeftOverflowX, 'hidden', `Focus-ring clipping on .sa-topbar__left (${s.label})`);
    }

    evidence.summary = {
      surfacesVerified: evidence.surfaces.length,
      screenshotsCaptured: evidence.screenshots.length,
      maxOverflowPx: Math.max(...evidence.surfaces.map((s) => s.overflowPx)),
      totalClippedControls: evidence.surfaces.reduce((a, s) => a + s.clippedControls.length, 0),
      totalFilterOverlaps: evidence.surfaces.reduce((a, s) => a + s.filterOverlaps.length, 0),
      totalContrastFailures: evidence.surfaces.reduce((a, s) => a + s.contrastFailures.length, 0),
      minObservedContrast: Math.min(
        ...evidence.surfaces.map((s) => s.minContrast).filter((v) => typeof v === 'number')
      )
    };
    evidence.finishedAt = new Date().toISOString();

    fs.writeFileSync(
      path.join(outDir, 'browser-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log('P17E1_ACCEPTANCE_PASS', JSON.stringify(evidence.summary));
  } finally {
    await browser?.close().catch(() => {});
    if (webServer) await new Promise((r) => webServer.close(r));
    if (apiChild && apiChild.exitCode === null) apiChild.kill();
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
