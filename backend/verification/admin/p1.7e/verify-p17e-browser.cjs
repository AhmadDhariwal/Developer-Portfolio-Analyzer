'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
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
  throw new Error('Express --api-only readiness timeout');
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

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    localStorage.setItem('devinsight_theme', value);
    document.documentElement.setAttribute('data-theme', value);
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(value);
  }, theme);
  await page.waitForTimeout(250);
}

async function inspectSurface(page, label, theme) {
  return page.evaluate(
    ({ lbl, activeTheme }) => {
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
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          acc = composite(stack[i], acc);
        }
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
        return {
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight
        };
      };

      // Check primary interactive controls for visibility & viewport clipping
      const clippedControls = [];
      const visibleControls = [];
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

      document.querySelectorAll(controlSelectors).forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        // Allow controls inside intentionally horizontally scrolling tables below 1200px
        const scrollWrap = el.closest('.sa-table-scroll, .read-table-scroll, .sa-details__table-scroll');
        const insideHorizontalScroll =
          scrollWrap && scrollWrap.scrollWidth > scrollWrap.clientWidth + 2 && window.innerWidth < 1200;

        visibleControls.push({
          tag: el.tagName,
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        });

        if (!insideHorizontalScroll && (rect.right > window.innerWidth + 1 || rect.left < -1)) {
          clippedControls.push({
            tag: el.tagName,
            text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            win: window.innerWidth
          });
        }
      });

      // Check sibling filter control overlap
      const filterOverlaps = [];
      document.querySelectorAll('.sa-filters, .activity-filters').forEach((bar) => {
        const rects = Array.from(bar.children)
          .map((child) => ({
            cls: String(child.className || ''),
            rect: child.getBoundingClientRect()
          }))
          .filter((item) => item.rect.width > 0 && item.rect.height > 0);
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const a = rects[i].rect;
            const b = rects[j].rect;
            const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapX > 2 && overlapY > 2) {
              filterOverlaps.push({
                a: rects[i].cls,
                b: rects[j].cls,
                overlapX: Math.round(overlapX),
                overlapY: Math.round(overlapY)
              });
            }
          }
        }
      });

      // Contrast checks on key visible text elements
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
        const text = (el.innerText || '').trim();
        if (!text) return;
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
        if (ratio < threshold) {
          contrastFailures.push({
            tag: el.tagName,
            cls: String(el.className || ''),
            text: text.slice(0, 40),
            ratio,
            threshold
          });
        }
      });

      const saMain = document.querySelector('.sa-main');
      const topbarLeft = document.querySelector('.sa-topbar__left');
      const mainText = (document.querySelector('main')?.innerText || '').trim();

      return {
        label: lbl,
        theme: activeTheme,
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        saMainGridTemplateColumns: saMain ? getComputedStyle(saMain).gridTemplateColumns : null,
        topbarLeftOverflowX: topbarLeft ? getComputedStyle(topbarLeft).overflowX : null,
        visibleControlCount: visibleControls.length,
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
          h3: pickFont('h3, .sa-health__card-title, .sa-card__title'),
          tableTh: pickFont('th'),
          tableTd: pickFont('td')
        },
        textSummary: {
          hasValidMiddot: mainText.includes('\u00B7'),
          length: mainText.length
        }
      };
    },
    { lbl: label, activeTheme: theme }
  );
}

async function run() {
  assert.equal(fs.existsSync(path.join(distDir, 'index.html')), true, 'Compiled Angular dist missing');
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const mongo = await startMongo({ replicaSet: 'p17e-browser-verify' });
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const jwtSecret = randomBytes(32).toString('hex');
  const settingsKey = 'p17e-browser-settings-key';
  const password = 'Password123!';
  const passwordHash = await bcrypt.hash(password, 10);

  const evidence = {
    phase: 'P1.7E',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    productionDatabaseUsed: false,
    servedBundle: 'frontend/dist/frontend/browser',
    consoleErrors: [],
    pageErrors: [],
    unexpectedHttpFailures: [],
    navigationChecks: {},
    contentChecks: {},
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
      organization: { maxTeamsPerOrganization: 5, recruiterLimitPerOrg: 5 },
      ai: { usageLimitPerDay: 8 }
    });
    await integrationGovernance.initialize();

    const now = new Date();
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0, 0)
    );

    const superAdmin = await User.create({
      name: 'Super Admin Lead',
      email: 'sa-p17e@test.local',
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
      createdBy: orgOwner._id,
      memberCount: 3,
      adminCount: 1,
      recruiterCount: 1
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
    const alphaTeam = await Team.create({
      name: 'Platform Hiring Team',
      slug: 'platform-hiring-team',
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
    await Job.create([
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Backend Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Platform Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Systems Engineer', status: 'closed' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'Frontend Engineer', status: 'open' },
      { recruiterId: alphaRecruiter._id, organizationId: alphaOrg._id, title: 'DevOps Engineer', status: 'open' }
    ]);
    await Analysis.create({
      userId: alphaDev._id,
      githubScore: 90,
      readinessScore: 88,
      createdAt: todayUtc
    });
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
      title: 'Deepen Observability',
      careerStack: 'Backend',
      createdAt: todayUtc
    });
    await AuditLog.create([
      {
        actor: superAdmin._id,
        organizationId: betaOrg._id,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${betaOrg._id}/suspend`,
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        actor: alphaDev._id,
        organizationId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${alphaDev._id}`,
        statusCode: 403,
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
        dedupeKey: 'p17e-ticket-1',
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
        dedupeKey: 'p17e-ticket-2',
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

    browser = await chromium.launch({
      executablePath: findChrome(),
      headless: true,
      args: ['--no-sandbox', '--disable-gpu']
    });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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

    await loginThroughUi(page, baseUrl, superAdmin.email, password);

    const recordSurface = async (name, route, viewport, theme, shotFile = null) => {
      await page.setViewportSize(viewport);
      await setTheme(page, theme);
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
      await waitForUiIdle(page);
      const metrics = await inspectSurface(page, name, theme);
      evidence.surfaces.push(metrics);
      if (shotFile) {
        const dest = path.join(screenshotsDir, shotFile);
        await page.screenshot({ path: dest, fullPage: true });
        evidence.screenshots.push(`backend/verification/admin/p1.7e/screenshots/${shotFile}`);
      }
      return metrics;
    };

    // 1. Desktop Light & Dark + Mobile core checks across all Super Admin modules
    await recordSurface('dashboard-1440-light', '/super-admin/dashboard', { width: 1440, height: 900 }, 'light', '01-dashboard-1440-light.png');
    await recordSurface('dashboard-1440-dark', '/super-admin/dashboard', { width: 1440, height: 900 }, 'dark', '02-dashboard-1440-dark.png');

    // Desktop sidebar collapse toggle check
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, 'light');
    await page.click('.sa-nav__collapse-btn');
    await page.waitForTimeout(220);
    const collapsedApplied = await page.evaluate(() =>
      document.querySelector('.sa-shell')?.classList.contains('sa-shell--collapsed')
    );
    await page.click('.sa-nav__collapse-btn');
    await page.waitForTimeout(220);
    const expandedRestored = await page.evaluate(
      () => !document.querySelector('.sa-shell')?.classList.contains('sa-shell--collapsed')
    );
    evidence.navigationChecks.desktopCollapseToggle = Boolean(collapsedApplied && expandedRestored);

    await recordSurface('analytics-1440-light', '/super-admin/analytics', { width: 1440, height: 900 }, 'light', '03-analytics-1440-light.png');
    const analyticsText = await page.locator('main').innerText();
    evidence.contentChecks.analytics = {
      hasJobClosureRate: /Job closure rate/i.test(analyticsText),
      hasClosure60Pct: /\b60%/.test(analyticsText),
      hasLegacyHiringSuccess: /Hiring success/i.test(analyticsText),
      hasEstDailyAiRecords: /Est\.?\s*daily AI records/i.test(analyticsText),
      hasMojibake: MOJIBAKE_RE.test(analyticsText)
    };
    await recordSurface('analytics-1440-dark', '/super-admin/analytics', { width: 1440, height: 900 }, 'dark', '04-analytics-1440-dark.png');
    await recordSurface('analytics-390-dark', '/super-admin/analytics', { width: 390, height: 844 }, 'dark');

    await recordSurface('organizations-1440-light', '/super-admin/organizations', { width: 1440, height: 900 }, 'light', '05-organizations-1440-light.png');
    await recordSurface('org-detail-1440-light', `/super-admin/organizations/${alphaOrg._id}`, { width: 1440, height: 900 }, 'light', '06-org-detail-1440-light.png');
    await recordSurface('org-detail-390-light', `/super-admin/organizations/${alphaOrg._id}`, { width: 390, height: 844 }, 'light', '07-org-detail-390-light.png');
    const orgDetailMobileText = await page.locator('main').innerText();
    evidence.contentChecks.orgDetailMobile = {
      hasAlphaSystems: orgDetailMobileText.includes('Alpha Systems'),
      hasValidMiddot: orgDetailMobileText.includes('\u00B7'),
      hasMojibake: MOJIBAKE_RE.test(orgDetailMobileText)
    };

    // Mobile drawer toggle + Escape close + unclipped focus ring check
    await page.click('.sa-topbar__menu-btn');
    await page.waitForTimeout(220);
    const mobileDrawerOpened = await page.evaluate(() =>
      document.querySelector('.sa-shell')?.classList.contains('sa-shell--mobile-open')
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    const mobileDrawerClosed = await page.evaluate(
      () => !document.querySelector('.sa-shell')?.classList.contains('sa-shell--mobile-open')
    );
    evidence.navigationChecks.mobileDrawerOpenAndEscapeClose = Boolean(
      mobileDrawerOpened && mobileDrawerClosed
    );

    await recordSurface('org-detail-390-dark', `/super-admin/organizations/${alphaOrg._id}`, { width: 390, height: 844 }, 'dark', '08-org-detail-390-dark.png');

    await recordSurface('admins-1440-light', '/super-admin/admins', { width: 1440, height: 900 }, 'light');
    await page.click('button:has-text("Add Admin")');
    await page.waitForSelector('.sa-modal__panel');
    await waitForUiIdle(page);
    const addAdminModal = await inspectSurface(page, 'modal-add-admin-1440-light', 'light');
    evidence.surfaces.push(addAdminModal);
    await page.screenshot({ path: path.join(screenshotsDir, '09-modal-add-admin-1440-light.png'), fullPage: false });
    evidence.screenshots.push('backend/verification/admin/p1.7e/screenshots/09-modal-add-admin-1440-light.png');

    await recordSurface('recruiters-1440-light', '/super-admin/recruiters', { width: 1440, height: 900 }, 'light', '10-recruiters-1440-light.png');
    await recordSurface('recruiters-1024-light', '/super-admin/recruiters', { width: 1024, height: 768 }, 'light', '11-recruiters-1024-light.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('button:has-text("Analytics")');
    await page.waitForSelector('.sa-drawer__sheet');
    await waitForUiIdle(page);
    evidence.surfaces.push(await inspectSurface(page, 'drawer-recruiter-1440-light', 'light'));

    await recordSurface('developers-1440-light', '/super-admin/developers', { width: 1440, height: 900 }, 'light', '12-developers-1440-light.png');
    await recordSurface('teams-1440-light', '/super-admin/teams', { width: 1440, height: 900 }, 'light');
    const teamsText = await page.locator('main').innerText();
    evidence.contentChecks.teams = {
      hasSingularTeamCount: /\b1 team\b/.test(teamsText) && !/\b1 teams\b/.test(teamsText)
    };

    await recordSurface('health-1440-light', '/super-admin/health', { width: 1440, height: 900 }, 'light', '13-health-1440-light.png');
    const healthText = await page.locator('main').innerText();
    evidence.contentChecks.health = {
      hasMongoPrimaryStore: healthText.includes('MongoDB Primary Store'),
      hasFormattedAiCategory: /\bAI\b/.test(healthText) && !/\bAi\b/.test(healthText)
    };

    await recordSurface('activity-1440-light', '/super-admin/activity-logs', { width: 1440, height: 900 }, 'light', '14-activity-1440-light.png');
    const activityText = await page.locator('main').innerText();
    evidence.contentChecks.activity = {
      hasSecuritySummary: activityText.includes('Security & Privileged Activity Summary'),
      hasSuspendOp: activityText.includes('Suspend organization'),
      hasDeniedRoute: activityText.includes('/api/super-admin/users/:id'),
      hasValidMiddot: activityText.includes('\u00B7'),
      hasMojibake: MOJIBAKE_RE.test(activityText)
    };
    await recordSurface('activity-390-dark', '/super-admin/activity-logs', { width: 390, height: 844 }, 'dark');

    await recordSurface('support-1440-light', '/super-admin/support', { width: 1440, height: 900 }, 'light');
    await page.click('table button:has-text("Open")');
    await page.waitForSelector('.sad');
    await waitForUiIdle(page);
    const supportModalText = await page.locator('.sad').innerText();
    evidence.contentChecks.supportModal = {
      hasFormattedLabels:
        (supportModalText.includes('Feature request') || supportModalText.includes('Account issue')) &&
        !supportModalText.includes('feature_request') &&
        !supportModalText.includes('account_issue')
    };
    evidence.surfaces.push(await inspectSurface(page, 'modal-support-detail-1440-light', 'light'));
    await page.screenshot({ path: path.join(screenshotsDir, '15-modal-support-detail-1440-light.png'), fullPage: false });
    evidence.screenshots.push('backend/verification/admin/p1.7e/screenshots/15-modal-support-detail-1440-light.png');

    await recordSurface('settings-1440-light', '/super-admin/settings', { width: 1440, height: 900 }, 'light');
    await recordSurface('settings-390-light', '/super-admin/settings', { width: 390, height: 844 }, 'light', '16-settings-390-light.png');
    await recordSurface('settings-1440-dark', '/super-admin/settings', { width: 1440, height: 900 }, 'dark');

    await recordSurface('user-detail-1440-light', `/super-admin/users/${alphaRecruiter._id}`, { width: 1440, height: 900 }, 'light');
    await recordSurface('user-detail-390-light', `/super-admin/users/${alphaRecruiter._id}`, { width: 390, height: 844 }, 'light', '17-user-detail-390-light.png');

    // Assertions
    assert.equal(evidence.consoleErrors.length, 0, JSON.stringify(evidence.consoleErrors));
    assert.equal(evidence.pageErrors.length, 0, JSON.stringify(evidence.pageErrors));
    assert.equal(
      evidence.unexpectedHttpFailures.length,
      0,
      JSON.stringify(evidence.unexpectedHttpFailures)
    );
    assert.equal(evidence.navigationChecks.desktopCollapseToggle, true);
    assert.equal(evidence.navigationChecks.mobileDrawerOpenAndEscapeClose, true);
    assert.equal(evidence.contentChecks.analytics.hasJobClosureRate, true);
    assert.equal(evidence.contentChecks.analytics.hasClosure60Pct, true);
    assert.equal(evidence.contentChecks.analytics.hasLegacyHiringSuccess, false);
    assert.equal(evidence.contentChecks.analytics.hasEstDailyAiRecords, true);
    assert.equal(evidence.contentChecks.analytics.hasMojibake, false);
    assert.equal(evidence.contentChecks.orgDetailMobile.hasAlphaSystems, true);
    assert.equal(evidence.contentChecks.orgDetailMobile.hasValidMiddot, true);
    assert.equal(evidence.contentChecks.orgDetailMobile.hasMojibake, false);
    assert.equal(evidence.contentChecks.teams.hasSingularTeamCount, true);
    assert.equal(evidence.contentChecks.health.hasMongoPrimaryStore, true);
    assert.equal(evidence.contentChecks.health.hasFormattedAiCategory, true);
    assert.equal(evidence.contentChecks.activity.hasSecuritySummary, true);
    assert.equal(evidence.contentChecks.activity.hasSuspendOp, true);
    assert.equal(evidence.contentChecks.activity.hasDeniedRoute, true);
    assert.equal(evidence.contentChecks.activity.hasValidMiddot, true);
    assert.equal(evidence.contentChecks.activity.hasMojibake, false);
    assert.equal(evidence.contentChecks.supportModal.hasFormattedLabels, true);

    for (const s of evidence.surfaces) {
      assert.equal(s.overflowPx, 0, `Overflow on ${s.label}: ${s.overflowPx}px`);
      assert.equal(s.clippedControls.length, 0, `Clipped controls on ${s.label}: ${JSON.stringify(s.clippedControls)}`);
      assert.equal(s.filterOverlaps.length, 0, `Filter overlaps on ${s.label}: ${JSON.stringify(s.filterOverlaps)}`);
      assert.equal(s.contrastFailures.length, 0, `Contrast failures on ${s.label}: ${JSON.stringify(s.contrastFailures)}`);
      assert.notEqual(s.topbarLeftOverflowX, 'hidden', `Focus-ring clipping risk on .sa-topbar__left (${s.label})`);
      for (const [k, f] of Object.entries(s.fonts)) {
        if (f) {
          assert.ok(
            f.fontFamily.toLowerCase().includes('manrope'),
            `Non-Manrope font on ${s.label}.${k}: ${f.fontFamily}`
          );
        }
      }
    }

    evidence.summary = {
      surfacesVerified: evidence.surfaces.length,
      screenshotsCaptured: evidence.screenshots.length,
      maxOverflowPx: Math.max(...evidence.surfaces.map((s) => s.overflowPx)),
      totalClippedControls: evidence.surfaces.reduce((acc, s) => acc + s.clippedControls.length, 0),
      totalFilterOverlaps: evidence.surfaces.reduce((acc, s) => acc + s.filterOverlaps.length, 0),
      totalContrastFailures: evidence.surfaces.reduce((acc, s) => acc + s.contrastFailures.length, 0),
      minObservedContrast: Math.min(
        ...evidence.surfaces.map((s) => s.minContrast).filter((v) => typeof v === 'number')
      )
    };
    evidence.finishedAt = new Date().toISOString();

    fs.writeFileSync(
      path.join(outDir, 'browser-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log('P17E_BROWSER_PASS', JSON.stringify(evidence.summary));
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
