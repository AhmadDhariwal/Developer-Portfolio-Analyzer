const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const repoRoot = path.resolve(__dirname, '../../../..');
const backendRoot = path.resolve(repoRoot, 'backend');
const distDir = path.join(repoRoot, 'frontend/dist/frontend/browser');
const outDir = __dirname;
const screenshotDir = path.join(outDir, 'screenshots');

const playwrightCorePath =
  'C:\\Users\\Ahmad\\AppData\\Local\\npm-cache\\_npx\\e058441c325e062a\\node_modules\\playwright-core';
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const { chromium } = require(playwrightCorePath);
const { createClient } = require(path.join(backendRoot, 'node_modules/redis'));
const { startMongo } = require(path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo'));
const User = require(path.join(backendRoot, 'src/modules/auth/models/user'));
const Organization = require(path.join(backendRoot, 'src/modules/admin/models/organization'));
const Team = require(path.join(backendRoot, 'src/modules/admin/models/team'));
const Membership = require(path.join(backendRoot, 'src/modules/admin/models/membership'));
const AuditLog = require(path.join(backendRoot, 'src/modules/admin/models/auditLog'));
const Notification = require(
  path.join(backendRoot, 'src/modules/notifications/models/notification')
);
const NotificationReceipt = require(
  path.join(backendRoot, 'src/modules/notifications/models/notificationReceipt')
);
const SupportTicket = require(path.join(backendRoot, 'src/modules/support/models/supportTicket'));
const PlatformSettings = require(
  path.join(backendRoot, 'src/modules/super-admin/models/platformSettings')
);
const integrationGovernance = require(
  path.join(backendRoot, 'src/modules/integrations/services/integrationMongoGovernanceService')
);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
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

async function startDisposableWslRedis(port) {
  const launch = spawnSync(
    'wsl.exe',
    [
      '--',
      'bash',
      '-c',
      `redis-server --port ${port} --bind 127.0.0.1 ::1 --save '' --appendonly no --daemonize yes`
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }
  );
  if (launch.status !== 0) {
    throw new Error(`WSL redis start failed: ${launch.stderr || launch.stdout}`);
  }
  const url = `redis://127.0.0.1:${port}`;
  const client = createClient({
    url,
    socket: { reconnectStrategy: false, connectTimeout: 2000 }
  });
  client.on('error', () => {});
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      await client.connect();
      if ((await client.ping()) === 'PONG') {
        await client.disconnect().catch(() => {});
        return {
          url,
          stop: async () => {
            spawnSync(
              'wsl.exe',
              ['--', 'redis-cli', '-h', '127.0.0.1', '-p', String(port), 'SHUTDOWN', 'NOSAVE'],
              { windowsHide: true, timeout: 5000 }
            );
            spawnSync('wsl.exe', ['--', 'pkill', '-f', `redis-server .*:${port}`], {
              windowsHide: true,
              timeout: 5000
            });
          }
        };
      }
    } catch {
      await client.disconnect().catch(() => {});
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error('Disposable WSL Redis did not respond in time');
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
      throw new Error(`API server exited early (${child.exitCode})`);
    }
    try {
      const res = await fetch(`http://localhost:${apiPort}/api/super-admin/settings`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.status === 401) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Express --api-only did not become ready within 60s');
}

async function waitForUiIdle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(250);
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

async function checkHorizontalOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return {
      innerWidth: window.innerWidth,
      scrollWidth: doc.scrollWidth,
      overflowPx: Math.max(0, doc.scrollWidth - window.innerWidth)
    };
  });
}

async function run() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  assert.equal(fs.existsSync(chromePath), true, `Chrome not found at ${chromePath}`);
  assert.equal(fs.existsSync(path.join(distDir, 'index.html')), true, 'Production dist missing');

  const mongo = await startMongo({ replicaSet: 'p17b14-browser' });
  const redisPort = await getFreePort();
  const redis = await startDisposableWslRedis(redisPort);
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const jwtSecret = randomBytes(32).toString('hex');
  const settingsKey = 'p17b14-browser-settings-key';
  const password = 'Password123!';
  const passwordHash = await bcrypt.hash(password, 10);

  let apiChild = null;
  let apiStdout = '';
  let webServer = null;
  let browser = null;

  const evidence = {
    startedAt: new Date().toISOString(),
    branch: 'fix/super-admin',
    head: 'ffbf683779ebab33e96a58a9ffd719d7d16716f0',
    executablePath: chromePath,
    distIndexPresent: true,
    productionDatabaseUsed: false,
    disposablePorts: { redisPort, apiPort, webPort },
    checks: {},
    consoleErrors: [],
    pageErrors: [],
    unexpectedHttpFailures: [],
    screenshots: [],
    layoutMetrics: {}
  };

  let allowExpectedHttpFailures = false;

  try {
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      AuditLog,
      Notification,
      NotificationReceipt,
      SupportTicket,
      PlatformSettings
    ]) {
      await Model.init();
    }
    await PlatformSettings.create({ scope: 'global' });
    await integrationGovernance.initialize();

    const superAdmin = await User.create({
      name: 'Platform Super Admin',
      email: 'sa-browser@p17b14.test',
      password: passwordHash,
      role: 'super_admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const matrixOwner = await User.create({
      name: 'Matrix Org Owner',
      email: 'owner-matrix@p17b14.test',
      password: passwordHash,
      role: 'admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const emptyOwner = await User.create({
      name: 'Empty Org Owner',
      email: 'owner-empty@p17b14.test',
      password: passwordHash,
      role: 'admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    const matrixOrg = await Organization.create({
      name: 'Matrix Acceptance Org',
      slug: 'matrix-acceptance-org',
      description: 'Independent P1.7B.1.4 membership matrix org',
      industry: 'Developer Tools',
      ownerId: matrixOwner._id,
      createdBy: matrixOwner._id
    });
    const emptyOrg = await Organization.create({
      name: 'Empty Edge Org',
      slug: 'empty-edge-org',
      ownerId: emptyOwner._id,
      createdBy: emptyOwner._id
    });
    const alphaOrg = await Organization.create({
      name: 'Alpha Toggle Org',
      slug: 'alpha-toggle-org',
      ownerId: matrixOwner._id,
      createdBy: matrixOwner._id
    });

    matrixOwner.organizationId = matrixOrg._id;
    emptyOwner.organizationId = emptyOrg._id;
    await Promise.all([matrixOwner.save(), emptyOwner.save()]);

    const coreTeam = await Team.create({
      organizationId: matrixOrg._id,
      name: 'Platform Security Team',
      slug: 'platform-security-team',
      createdBy: matrixOwner._id,
      isActive: true
    });
    const alphaTeam = await Team.create({
      organizationId: alphaOrg._id,
      name: 'Alpha Hiring Team',
      slug: 'alpha-hiring-team',
      createdBy: matrixOwner._id,
      isActive: true
    });

    // Extra admins created BEFORE Case1..6 so Case1..6 appear first on Page 1 while Page 2 verifies pagination
    const extraAdmins = [];
    for (let i = 1; i <= 6; i += 1) {
      extraAdmins.push(
        await User.create({
          name: `Extra Page Admin ${i}`,
          email: `extra-admin-${i}@p17b14.test`,
          password: passwordHash,
          role: 'admin',
          organizationId: matrixOrg._id,
          isVerified: true,
          isActive: true,
          providers: ['local']
        })
      );
    }

    // 6 Browser membership accuracy cases + unbound outsider
    const m1 = await User.create({
      name: 'Case1 ActiveDirectAdmin',
      email: 'case1@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const m2 = await User.create({
      name: 'Case2 DisabledDirectAdmin',
      email: 'case2@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const m3 = await User.create({
      name: 'Case3 InactiveAcctActiveMem',
      email: 'case3@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: false,
      providers: ['local']
    });
    const m4 = await User.create({
      name: 'Case4 AffiliationOnlyAdmin',
      email: 'case4@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const m5 = await User.create({
      name: 'Case5 TeamOnlyAdmin',
      email: 'case5@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const m6 = await User.create({
      name: 'Case6 InvitedDirectAdmin',
      email: 'case6@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: matrixOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const unboundAdmin = await User.create({
      name: 'Unbound Outsider Admin',
      email: 'unbound@p17b14.test',
      password: passwordHash,
      role: 'admin',
      organizationId: null,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    const alphaRecruiter = await User.create({
      name: 'Alpha Lead Recruiter',
      email: 'recruiter-alpha@p17b14.test',
      password: passwordHash,
      role: 'recruiter',
      organizationId: alphaOrg._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });
    const sampleDev = await User.create({
      name: 'Seeded Browser Developer',
      email: 'dev-browser@p17b14.test',
      password: passwordHash,
      role: 'developer',
      careerStack: 'Full Stack',
      experienceLevel: '3-5 years',
      score: 91,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    await Membership.create([
      {
        organizationId: matrixOrg._id,
        userId: matrixOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: matrixOrg._id,
        userId: m1._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: matrixOrg._id,
        userId: m2._id,
        teamId: null,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: matrixOrg._id,
        userId: m3._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: matrixOrg._id,
        userId: m5._id,
        teamId: coreTeam._id,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: matrixOrg._id,
        userId: m6._id,
        teamId: null,
        role: 'admin',
        status: 'invited'
      },
      {
        organizationId: alphaOrg._id,
        userId: alphaRecruiter._id,
        teamId: null,
        role: 'member',
        status: 'active'
      }
    ]);

    // Platform + Tenant audit logs (26 platform entries to test activity pagination since page limit is 20)
    const auditSeeds = [];
    for (let i = 1; i <= 26; i += 1) {
      auditSeeds.push({
        actor: superAdmin._id,
        method: i % 2 === 0 ? 'PUT' : 'PATCH',
        route: '/api/super-admin/settings',
        action:
          i % 2 === 0
            ? `PUT /api/super-admin/settings #${i}`
            : `PATCH /api/super-admin/organizations/:id/suspend #${i}`,
        statusCode: i === 24 ? 409 : 200,
        organizationId: null,
        teamId: null,
        timestamp: new Date(Date.now() - i * 60000)
      });
    }
    auditSeeds.push({
      actor: matrixOwner._id,
      method: 'POST',
      route: '/api/admin/jobs',
      action: 'TENANT_LEAK_CONTROL_AUDIT',
      statusCode: 201,
      organizationId: matrixOrg._id,
      teamId: null,
      timestamp: new Date()
    });
    await AuditLog.create(auditSeeds);

    await SupportTicket.create({
      userId: sampleDev._id,
      email: sampleDev.email,
      name: sampleDev.name,
      subject: 'Browser Acceptance Ticket Check',
      message: 'Verify modal rendering and close action.',
      category: 'account_issue',
      priority: 'high',
      status: 'open',
      dedupeKey: 'p17b14-browser-ticket-check',
      dedupeWindow: 1
    });

    await Notification.create({
      userId: m1._id,
      organizationId: matrixOrg._id,
      title: 'Governance Audit Alert',
      message: 'Inspect organization activity log target.',
      type: 'system',
      isRead: false,
      meta: { target: '/app/admin/activity-logs' }
    });

    await mongoose.disconnect();

    apiChild = spawn(process.execPath, [path.join(backendRoot, 'index.js'), '--api-only'], {
      cwd: backendRoot,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(apiPort),
        MONGODB_URI: mongo.uri,
        MONGO_URI: mongo.uri,
        REDIS_URL: redis.url,
        JWT_SECRET: jwtSecret,
        SETTINGS_ENCRYPTION_KEY: settingsKey
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    apiChild.stdout.on('data', (d) => {
      apiStdout += d.toString();
    });
    apiChild.stderr.on('data', (d) => {
      apiStdout += d.toString();
    });

    await waitForApiReady(apiPort, apiChild);
    webServer = await startStaticAndProxyServer(apiPort, webPort);
    const baseUrl = `http://127.0.0.1:${webPort}`;

    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu']
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error' && !allowExpectedHttpFailures) {
        evidence.consoleErrors.push(msg.text());
        console.error('[browser console.error]', msg.text());
      }
    });
    page.on('pageerror', (err) => {
      evidence.pageErrors.push(err.message);
      console.error('[browser pageerror]', err.message);
    });
    page.on('response', async (res) => {
      if (res.status() >= 400 && !allowExpectedHttpFailures && res.url().includes('/api/')) {
        let body = '';
        try {
          body = await res.text();
        } catch {}
        evidence.unexpectedHttpFailures.push({ url: res.url(), status: res.status(), body });
        console.error('[browser http error]', res.status(), res.url(), body.slice(0, 200));
      }
    });

    // ── 1. Unauthenticated redirect + 0 super-admin API requests ─────────────
    let unauthSuperAdminApiCalls = 0;
    const apiWatcher = (req) => {
      if (req.url().includes('/api/super-admin')) unauthSuperAdminApiCalls += 1;
    };
    page.on('request', apiWatcher);
    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => u.pathname.includes('/auth/login'), { timeout: 15000 });
    await waitForUiIdle(page);
    page.off('request', apiWatcher);
    evidence.checks.unauthenticatedRedirect = {
      landedUrl: page.url(),
      superAdminApiCalls: unauthSuperAdminApiCalls,
      passed: page.url().includes('/auth/login') && unauthSuperAdminApiCalls === 0
    };

    // ── 2. Direct Org Admin guard + Notification click target ─────────────────
    await loginThroughUi(page, baseUrl, m1.email, password);
    let orgAdminSuperApiCalls = 0;
    const orgAdminWatcher = (req) => {
      if (req.url().includes('/api/super-admin')) orgAdminSuperApiCalls += 1;
    };
    page.on('request', orgAdminWatcher);
    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const blockedDashUrl = page.url();
    await page.goto(`${baseUrl}/super-admin/activity-logs`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const blockedActivityUrl = page.url();
    page.off('request', orgAdminWatcher);

    // Notification target click as Org Admin
    await page.goto(`${baseUrl}/app/admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page.click('button[aria-label="Notifications"]');
    await page.waitForSelector('.notif-item', { timeout: 10000 });
    await Promise.all([
      page.waitForURL((u) => u.pathname.includes('/app/admin/activity-logs'), { timeout: 10000 }),
      page.click('.notif-item')
    ]);
    await waitForUiIdle(page);
    const notifLandedUrl = page.url();

    // Check Affiliation-only Admin (m4) is also blocked from /super-admin/dashboard without API calls
    await page.evaluate(() => localStorage.clear());
    await loginThroughUi(page, baseUrl, m4.email, password);
    let affilSuperApiCalls = 0;
    const affilWatcher = (req) => {
      if (req.url().includes('/api/super-admin')) affilSuperApiCalls += 1;
    };
    page.on('request', affilWatcher);
    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const affilBlockedDashUrl = page.url();
    page.off('request', affilWatcher);

    // Logout / clear storage for Super Admin sign-in
    await page.evaluate(() => localStorage.clear());
    evidence.checks.orgAdminGuardAndNotification = {
      blockedDashUrl,
      blockedActivityUrl,
      orgAdminSuperApiCalls,
      notifLandedUrl,
      affilBlockedDashUrl,
      affilSuperApiCalls,
      passed:
        !blockedDashUrl.includes('/super-admin') &&
        !blockedActivityUrl.includes('/super-admin') &&
        orgAdminSuperApiCalls === 0 &&
        notifLandedUrl.includes('/app/admin/activity-logs') &&
        !affilBlockedDashUrl.includes('/super-admin') &&
        affilSuperApiCalls === 0
    };

    // ── 3. Sign in as Super Admin ─────────────────────────────────────────────
    await loginThroughUi(page, baseUrl, superAdmin.email, password);
    const saLandingUrl = page.url();
    await page.waitForSelector('h1:has-text("Super Admin Dashboard")');
    await waitForUiIdle(page);
    const shotDashLight = path.join(screenshotDir, '01-dashboard-desktop-light.png');
    await page.screenshot({ path: shotDashLight, fullPage: true });
    evidence.screenshots.push(shotDashLight);
    evidence.layoutMetrics.dashboardDesktop = await checkHorizontalOverflow(page);
    evidence.checks.superAdminDashboard = {
      saLandingUrl,
      orgsCardVisible: await page
        .locator('.sa-kpi__label', { hasText: 'Organizations' })
        .isVisible(),
      passed: saLandingUrl.includes('/super-admin/dashboard')
    };

    // ── 4. Organizations Suspend / Activate persistence ───────────────────────
    await page.click('nav.sa-nav a[routerLink="organizations"]');
    await page.waitForSelector('h1:has-text("Organizations")');
    await waitForUiIdle(page);
    const alphaRow = page.locator('tbody tr', { hasText: 'Alpha Toggle Org' });
    await alphaRow.locator('button:has-text("Suspend")').click();
    await waitForUiIdle(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('tbody tr:has-text("Alpha Toggle Org")');
    await waitForUiIdle(page);
    const suspendedPersisted = await page
      .locator('tbody tr', { hasText: 'Alpha Toggle Org' })
      .locator('.badge', { hasText: 'Suspended' })
      .isVisible();
    await page
      .locator('tbody tr', { hasText: 'Alpha Toggle Org' })
      .locator('button:has-text("Activate")')
      .click();
    await waitForUiIdle(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    const reactivatedPersisted = await page
      .locator('tbody tr', { hasText: 'Alpha Toggle Org' })
      .locator('.badge', { hasText: 'Active' })
      .isVisible();
    evidence.checks.organizationSuspensionPersistence = {
      suspendedPersisted,
      reactivatedPersisted,
      passed: suspendedPersisted && reactivatedPersisted
    };

    // ── 5. Organization Details: 6 Cases, Semantic <dt>/<dd>, Unbound Excl, Pagination, Empty & Error ──
    await page.locator('a.sa-link', { hasText: 'Matrix Acceptance Org' }).click();
    await page.waitForURL((u) =>
      u.pathname.includes(`/super-admin/organizations/${matrixOrg._id}`)
    );
    await waitForUiIdle(page);

    const readMemberCard = async (adminName) => {
      const card = page.locator('section li', { hasText: adminName }).first();
      await card.waitFor({ state: 'visible', timeout: 10000 });
      const dts = await card.locator('dt').allInnerTexts();
      const dds = await card.locator('dd').allInnerTexts();
      return {
        dts: dts.map((s) => s.trim()),
        dds: dds.map((s) => s.trim())
      };
    };

    // Verify Cases 1..6 across pages
    const extractAcrossPages = async (name) => {
      await page.goto(`${baseUrl}/super-admin/organizations/${matrixOrg._id}`, {
        waitUntil: 'domcontentloaded'
      });
      await waitForUiIdle(page);
      if ((await page.locator('section li', { hasText: name }).count()) > 0) {
        return readMemberCard(name);
      }
      const nextBtn = page.locator('sa-pager button:has-text("Next")').first();
      if ((await nextBtn.isVisible()) && !(await nextBtn.isDisabled())) {
        await nextBtn.click();
        await waitForUiIdle(page);
        if ((await page.locator('section li', { hasText: name }).count()) > 0) {
          return readMemberCard(name);
        }
      }
      return null;
    };

    const case1Ui = await extractAcrossPages('Case1 ActiveDirectAdmin');
    const case2Ui = await extractAcrossPages('Case2 DisabledDirectAdmin');
    const case3Ui = await extractAcrossPages('Case3 InactiveAcctActiveMem');
    const case4Ui = await extractAcrossPages('Case4 AffiliationOnlyAdmin');
    const case5Ui = await extractAcrossPages('Case5 TeamOnlyAdmin');
    const case6Ui = await extractAcrossPages('Case6 InvitedDirectAdmin');
    const unboundVisibleOnPage1 =
      (await page.locator('section li', { hasText: 'Unbound Outsider Admin' }).count()) > 0;

    // Return to Page 1 (contains Case1..6) for clean screenshot
    await page.goto(`${baseUrl}/super-admin/organizations/${matrixOrg._id}`, {
      waitUntil: 'domcontentloaded'
    });
    await waitForUiIdle(page);
    const shotOrgDetail = path.join(screenshotDir, '02-org-detail-membership-light.png');
    await page.screenshot({ path: shotOrgDetail, fullPage: true });
    evidence.screenshots.push(shotOrgDetail);

    // Check Empty Edge Org state
    await page.goto(`${baseUrl}/super-admin/organizations/${emptyOrg._id}`, {
      waitUntil: 'domcontentloaded'
    });
    await waitForUiIdle(page);
    const emptyTeamsMsgVisible = await page.locator('text=No teams on this page.').isVisible();
    const emptyRecruitersMsgVisible = await page
      .locator('text=No recruiters on this page.')
      .isVisible();

    // Check loading + Error + Retry state on Organization Detail with deterministic barrier
    allowExpectedHttpFailures = true;
    let releaseDetailHold;
    const detailHoldPromise = new Promise((r) => {
      releaseDetailHold = r;
    });
    let enteredDetailHold;
    const enteredDetailPromise = new Promise((r) => {
      enteredDetailHold = r;
    });
    let interceptDetailError = true;
    await page.route(`**/api/super-admin/organizations/${matrixOrg._id}*`, async (route) => {
      if (interceptDetailError) {
        interceptDetailError = false;
        enteredDetailHold();
        await detailHoldPromise;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Simulated outage' })
        });
      } else {
        await route.continue();
      }
    });
    const navPromise = page.goto(`${baseUrl}/super-admin/organizations/${matrixOrg._id}`, {
      waitUntil: 'domcontentloaded'
    });
    await enteredDetailPromise;
    await page.waitForSelector('[role="status"]', { timeout: 5000 });
    const detailLoadingSeen = (await page.locator('[role="status"]').count()) > 0;
    releaseDetailHold();
    await navPromise;
    await page.waitForSelector('div[role="alert"]');
    await page.locator('button:has-text("Retry")').click();
    await waitForUiIdle(page);
    allowExpectedHttpFailures = false;
    await page.unroute(`**/api/super-admin/organizations/${matrixOrg._id}*`);
    const recoveredAfterRetry = await page
      .locator('h1', { hasText: 'Matrix Acceptance Org' })
      .isVisible();

    evidence.checks.organizationDetailMembershipUi = {
      case1: case1Ui,
      case2: case2Ui,
      case3: case3Ui,
      case4: case4Ui,
      case5: case5Ui,
      case6: case6Ui,
      unboundVisibleOnPage: unboundVisibleOnPage1,
      emptyStatesVisible: emptyTeamsMsgVisible && emptyRecruitersMsgVisible,
      detailLoadingSeen,
      recoveredAfterRetry,
      passed:
        case1Ui?.dds[0] === 'Active' &&
        case1Ui?.dds[1] === 'Active' &&
        case2Ui?.dds[0] === 'Active' &&
        case2Ui?.dds[1] === 'Disabled' &&
        case3Ui?.dds[0] === 'Inactive' &&
        case3Ui?.dds[1] === 'Active' &&
        case4Ui?.dds[0] === 'Active' &&
        case4Ui?.dds[1] === 'No direct membership record (account affiliation only)' &&
        case5Ui?.dds[0] === 'Active' &&
        case5Ui?.dds[1] === 'No direct membership record (account affiliation only)' &&
        case6Ui?.dds[0] === 'Active' &&
        case6Ui?.dds[1] === 'Invited' &&
        !unboundVisibleOnPage1 &&
        emptyTeamsMsgVisible &&
        emptyRecruitersMsgVisible &&
        recoveredAfterRetry
    };

    // ── 6. Admins CRUD Modal + Toggle Active + User Details + History Navigation ──
    await page.goto(`${baseUrl}/super-admin/admins`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page.click('button:has-text("Add Admin")');
    await page.waitForSelector('sa-modal form');
    const createdAdminEmail = `ui-created-admin-${Date.now()}@p17b14.test`;
    await page.locator('sa-modal input').nth(0).fill('UI Created Admin');
    await page.locator('sa-modal input').nth(1).fill(createdAdminEmail);
    await page.locator('sa-modal input[type="password"]').fill('StrongPass123!');
    await page.locator('sa-modal select').first().selectOption(String(alphaOrg._id));
    await page.locator('sa-modal button[type="submit"]:has-text("Create")').click();
    await waitForUiIdle(page);
    const createdRow = page.locator('tr', { hasText: 'UI Created Admin' });
    await createdRow.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const createdVisible = await createdRow.isVisible();
    await createdRow.locator('button:has-text("Edit")').click();
    await page.waitForSelector('sa-modal form');
    await page.locator('sa-modal input').nth(0).fill('UI Edited Admin');
    await page.locator('sa-modal button[type="submit"]:has-text("Save")').click();
    await waitForUiIdle(page);
    const editedRow = page.locator('tr', { hasText: 'UI Edited Admin' });
    await editedRow.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const editedVisible = await editedRow.isVisible();
    await editedRow.locator('button:has-text("Revoke")').click();
    await waitForUiIdle(page);
    const revokedBadge = editedRow.locator('.badge', { hasText: 'Inactive' });
    await revokedBadge.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const revokedVisible = await revokedBadge.isVisible();
    await editedRow.locator('button:has-text("Restore")').click();
    await waitForUiIdle(page);
    const restoredBadge = editedRow.locator('.badge', { hasText: 'Active' });
    await restoredBadge.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const restoredVisible = await restoredBadge.isVisible();
    const shotAdmins = path.join(screenshotDir, '08-admins-desktop-light.png');
    await page.screenshot({ path: shotAdmins, fullPage: true });
    evidence.screenshots.push(shotAdmins);

    await page
      .locator('tr', { hasText: 'Case1 ActiveDirectAdmin' })
      .locator('a:has-text("Details")')
      .click();
    await page.waitForURL((u) => u.pathname.includes('/super-admin/users/'));
    await waitForUiIdle(page);
    const userDetailsVisible = await page
      .locator('strong', { hasText: 'Case1 ActiveDirectAdmin' })
      .isVisible();
    await page.goBack();
    await page.waitForURL((u) => u.pathname.includes('/super-admin/admins'));
    await page.goForward();
    await page.waitForURL((u) => u.pathname.includes('/super-admin/users/'));
    evidence.checks.adminsAndHistory = {
      createdVisible,
      editedVisible,
      revokedVisible,
      restoredVisible,
      userDetailsVisible,
      historyBackForwardWorked: page.url().includes('/super-admin/users/'),
      passed:
        createdVisible && editedVisible && revokedVisible && restoredVisible && userDetailsVisible
    };

    // ── 7. Recruiters + Team Assignment / Removal persistence ─────────────────
    await page.goto(`${baseUrl}/super-admin/recruiters`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page
      .locator('tr', { hasText: 'Alpha Lead Recruiter' })
      .locator('button:has-text("Analytics")')
      .click();
    await waitForUiIdle(page);
    const assignSelect = page.locator('.sa-analytics-panel__actions select');
    await assignSelect.selectOption(String(alphaTeam._id));
    await page.locator('.sa-analytics-panel__actions button:has-text("Assign team")').click();
    await waitForUiIdle(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    const assignedPersistedInTable = await page
      .locator('tr', { hasText: 'Alpha Lead Recruiter' })
      .locator('td', { hasText: 'Alpha Hiring Team' })
      .isVisible();
    evidence.layoutMetrics.recruitersTableContainer = await page.evaluate(() => {
      const card = document.querySelector('.table-card');
      if (!card) return null;
      const cs = getComputedStyle(card);
      return {
        clientWidth: card.clientWidth,
        scrollWidth: card.scrollWidth,
        overflowXStyle: cs.overflowX,
        clippedPx: Math.max(0, card.scrollWidth - card.clientWidth)
      };
    });
    const shotRecruiters = path.join(screenshotDir, '09-recruiters-desktop-light.png');
    await page.screenshot({ path: shotRecruiters, fullPage: true });
    evidence.screenshots.push(shotRecruiters);
    await page
      .locator('tr', { hasText: 'Alpha Lead Recruiter' })
      .locator('button:has-text("Analytics")')
      .click();
    await waitForUiIdle(page);
    await page
      .locator('.sa-analytics-panel__team', { hasText: 'Alpha Hiring Team' })
      .locator('button:has-text("Remove")')
      .click();
    await waitForUiIdle(page);
    const removedTeamFromDrawer =
      (await page
        .locator('.sa-analytics-panel__team', { hasText: 'Alpha Hiring Team' })
        .count()) === 0;
    await page.locator('.sa-analytics-panel__head button:has-text("Close")').click();
    evidence.checks.recruiterTeamAssignmentUi = {
      assignedPersistedInTable,
      removedTeamFromDrawer,
      passed: assignedPersistedInTable && removedTeamFromDrawer
    };

    // ── 8. Settings Encryption & Blank-Secret Preservation via Browser UI ─────
    await page.goto(`${baseUrl}/super-admin/settings`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page.click('button.sa-navtab:has-text("Integrations")');
    await page.waitForSelector('h2:has-text("API and Integration Settings")');
    const ghSection = page.locator('.sa-integration', { hasText: 'GitHub' });
    await ghSection.locator('input[type="password"]').fill('ghp_p17b14_browser_secret');
    await page.click('button[type="submit"]:has-text("Save")');
    await page.waitForSelector('.sa-toast:has-text("Settings saved successfully.")');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page.click('button.sa-navtab:has-text("Integrations")');
    const pillTextAfterReload = (
      await page.locator('.sa-integration', { hasText: 'GitHub' }).locator('.sa-pill').innerText()
    ).trim();
    const inputValAfterReload = await page
      .locator('.sa-integration', { hasText: 'GitHub' })
      .locator('input[type="password"]')
      .inputValue();
    // Save General tab with blank secrets untouched -> verify GitHub remains 'configured'
    await page.click('button.sa-navtab:has-text("General")');
    await page
      .locator('section[formGroupName="general"] input')
      .first()
      .fill('DevInsight Browser QA');
    await page.click('button[type="submit"]:has-text("Save")');
    await page.waitForSelector('.sa-toast:has-text("Settings saved successfully.")');
    await page.click('button.sa-navtab:has-text("Integrations")');
    const pillAfterBlankSave = (
      await page.locator('.sa-integration', { hasText: 'GitHub' }).locator('.sa-pill').innerText()
    ).trim();
    const shotSettings = path.join(screenshotDir, '03-settings-integrations-light.png');
    await page.screenshot({ path: shotSettings, fullPage: true });
    evidence.screenshots.push(shotSettings);

    await mongoose.connect(mongo.uri);
    const persistedSettingsDoc = await PlatformSettings.findOne({ scope: 'global' }).lean();
    await mongoose.disconnect();

    evidence.checks.settingsBrowserUi = {
      pillTextAfterReload,
      inputValAfterReload,
      pillAfterBlankSave,
      mongoEncryptedCipherPresent:
        typeof persistedSettingsDoc?.integrations?.github?.apiKey === 'string' &&
        persistedSettingsDoc.integrations.github.apiKey.split(':').length === 3 &&
        persistedSettingsDoc.integrations.github.apiKey !== 'ghp_p17b14_browser_secret',
      passed:
        pillTextAfterReload === 'configured' &&
        inputValAfterReload === '' &&
        pillAfterBlankSave === 'configured' &&
        persistedSettingsDoc?.integrations?.github?.apiKey !== 'ghp_p17b14_browser_secret'
    };

    // ── 9. Activity Logs + Legacy Alias /app/settings/activity-logs + Pagination + Error/Retry ──
    await page.goto(`${baseUrl}/app/settings/activity-logs`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => u.pathname.includes('/super-admin/activity-logs'), {
      timeout: 15000
    });
    await waitForUiIdle(page);
    const tenantLeakVisible = (await page.locator('text=TENANT_LEAK_CONTROL_AUDIT').count()) > 0;
    await page.locator('sa-pager button:has-text("Next")').click();
    await waitForUiIdle(page);
    const page2Active = await page.locator('sa-pager').innerText();
    await page.locator('select[name="outcome"]').selectOption('failure');
    await page.click('button[type="submit"]:has-text("Apply filters")');
    await waitForUiIdle(page);
    const failureStatusSeen = await page.locator('ul.events').innerText();
    await page.click('button:has-text("Reset")');
    await waitForUiIdle(page);

    allowExpectedHttpFailures = true;
    let interceptActivityError = true;
    await page.route('**/api/super-admin/activity-logs*', async (route) => {
      if (interceptActivityError) {
        interceptActivityError = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Simulated log failure' })
        });
      } else {
        await route.continue();
      }
    });
    await page.click('button[type="submit"]:has-text("Apply filters")');
    await page.waitForSelector('div[role="alert"]');
    await page.locator('button:has-text("Retry")').click();
    await waitForUiIdle(page);
    allowExpectedHttpFailures = false;
    await page.unroute('**/api/super-admin/activity-logs*');
    const activityRecovered = (await page.locator('ul.events li').count()) > 0;
    const shotActivityLight = path.join(screenshotDir, '04-activity-logs-desktop-light.png');
    await page.screenshot({ path: shotActivityLight, fullPage: true });
    evidence.screenshots.push(shotActivityLight);

    evidence.checks.activityLogsUi = {
      legacyAliasRedirected: page.url().includes('/super-admin/activity-logs'),
      tenantLeakVisible,
      page2PagerText: page2Active.trim(),
      failureOutcomeContained409: failureStatusSeen.includes('409'),
      activityRecovered,
      passed:
        page.url().includes('/super-admin/activity-logs') &&
        !tenantLeakVisible &&
        failureStatusSeen.includes('409') &&
        activityRecovered
    };

    // ── 10. Developers, Analytics & Support Modal ─────────────────────────────
    await page.goto(`${baseUrl}/super-admin/developers`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    const devVisible = await page
      .locator('td', { hasText: 'Seeded Browser Developer' })
      .isVisible();
    await page.goto(`${baseUrl}/super-admin/analytics`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    const analyticsVisible = await page
      .locator('h1', { hasText: 'Super Admin Analytics' })
      .isVisible();
    await page.goto(`${baseUrl}/super-admin/support`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page
      .locator('tr', { hasText: 'Browser Acceptance Ticket Check' })
      .locator('button:has-text("Open")')
      .click();
    await waitForUiIdle(page);
    const supportModalVisible = await page
      .locator('p.sad__subject', { hasText: 'Browser Acceptance Ticket Check' })
      .isVisible();
    evidence.checks.developersAnalyticsSupportUi = {
      devVisible,
      analyticsVisible,
      supportModalVisible,
      passed: devVisible && analyticsVisible && supportModalVisible
    };

    // ── 11. Dark Theme + Mobile Viewport (390x844) + Sidebar Collapse ──────────
    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.setItem('devinsight_theme', 'dark'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1:has-text("Super Admin Dashboard")');
    await waitForUiIdle(page);
    const darkThemeAttr = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute('data-theme'),
      hasDarkClass: document.documentElement.classList.contains('dark'),
      stored: localStorage.getItem('devinsight_theme')
    }));
    const shotDashDark = path.join(screenshotDir, '05-dashboard-desktop-dark.png');
    await page.screenshot({ path: shotDashDark, fullPage: true });
    evidence.screenshots.push(shotDashDark);

    await page.goto(`${baseUrl}/super-admin/settings`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    await page.click('button.sa-navtab:has-text("Integrations")');
    await waitForUiIdle(page);
    const shotSettingsDark = path.join(screenshotDir, '07-settings-integrations-dark.png');
    await page.screenshot({ path: shotSettingsDark, fullPage: true });
    evidence.screenshots.push(shotSettingsDark);

    await page.goto(`${baseUrl}/super-admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);

    // Sidebar collapse check before shrinking to mobile
    await page.click('button.sa-nav__toggle');
    await page.waitForSelector('.sa-shell--collapsed', { timeout: 5000 }).catch(() => null);
    const sidebarCollapsedClass = await page.locator('.sa-shell--collapsed').count();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/super-admin/organizations/${matrixOrg._id}`, {
      waitUntil: 'domcontentloaded'
    });
    await waitForUiIdle(page);
    evidence.layoutMetrics.orgDetailMobileDark = await checkHorizontalOverflow(page);
    const shotMobile = path.join(screenshotDir, '06-org-detail-mobile-dark.png');
    await page.screenshot({ path: shotMobile, fullPage: true });
    evidence.screenshots.push(shotMobile);

    await page.goto(`${baseUrl}/super-admin/activity-logs`, { waitUntil: 'domcontentloaded' });
    await waitForUiIdle(page);
    evidence.layoutMetrics.activityMobileDark = await checkHorizontalOverflow(page);

    evidence.checks.themeSidebarMobile = {
      darkThemeAttr,
      sidebarCollapsedClass: sidebarCollapsedClass > 0,
      orgDetailMobileOverflow: evidence.layoutMetrics.orgDetailMobileDark.overflowPx,
      activityMobileOverflow: evidence.layoutMetrics.activityMobileDark.overflowPx,
      passed:
        darkThemeAttr.stored === 'dark' &&
        sidebarCollapsedClass > 0 &&
        evidence.layoutMetrics.orgDetailMobileDark.overflowPx <= 2 &&
        evidence.layoutMetrics.activityMobileDark.overflowPx <= 2
    };

    evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(outDir, 'browser-acceptance-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log(
      'BROWSER_ACCEPTANCE_SUMMARY:',
      JSON.stringify(
        {
          checks: Object.fromEntries(
            Object.entries(evidence.checks).map(([k, v]) => [k, v.passed])
          ),
          consoleErrors: evidence.consoleErrors,
          pageErrors: evidence.pageErrors,
          unexpectedHttpFailures: evidence.unexpectedHttpFailures,
          layoutMetrics: evidence.layoutMetrics,
          screenshots: evidence.screenshots.length
        },
        null,
        2
      )
    );
  } finally {
    try {
      evidence.finishedAt = evidence.finishedAt || new Date().toISOString();
      fs.writeFileSync(
        path.join(outDir, 'browser-acceptance-evidence.json'),
        JSON.stringify(evidence, null, 2) + '\n'
      );
    } catch {}
    if (typeof apiStdout === 'string' && apiStdout) {
      fs.writeFileSync(path.join(outDir, 'browser-api-server.log'), apiStdout);
    }
    if (browser) await browser.close().catch(() => {});
    if (webServer) await new Promise((resolve) => webServer.close(resolve));
    if (apiChild && apiChild.exitCode === null) apiChild.kill();
    await redis.stop().catch(() => {});
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

run().catch((err) => {
  console.error('BROWSER_ACCEPTANCE_FAILED:', err);
  process.exitCode = 1;
});
