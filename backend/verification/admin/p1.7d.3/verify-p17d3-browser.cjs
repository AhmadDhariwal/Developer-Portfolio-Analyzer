'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const repoRoot = path.resolve(__dirname, '../../../..');
const backendRoot = path.join(repoRoot, 'backend');
const distDir = path.join(repoRoot, 'frontend/dist/frontend/browser');
const outDir = __dirname;
const screenshotDir = path.join(outDir, 'screenshots');

const playwrightCorePath =
  'C:\\Users\\Ahmad\\AppData\\Local\\npm-cache\\_npx\\e058441c325e062a\\node_modules\\playwright-core';
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const { chromium } = require(playwrightCorePath);
const { startMongo } = require(path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo'));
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
  '.ico': 'image/x-icon',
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

async function waitForApiReady(apiPort, child, getLogs) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API server exited early (${child.exitCode}):\n${getLogs()}`);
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
  throw new Error(`Express --api-only did not become ready within 90s.\nLogs:\n${getLogs()}`);
}

async function waitForUiIdle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(300);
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
  }, theme);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForUiIdle(page);
}

async function measureOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const vw = window.innerWidth;
    const culprits = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 0.5) {
        culprits.push({
          tag: el.tagName.toLowerCase(),
          className: String(el.className || ''),
          right: Math.round(r.right * 10) / 10,
          scrollWidth: el.scrollWidth,
          text: (el.innerText || '').trim().slice(0, 60)
        });
      }
    }
    return {
      innerWidth: vw,
      scrollWidth: doc.scrollWidth,
      overflowPx: Math.max(0, doc.scrollWidth - vw),
      culprits: culprits.slice(0, 10)
    };
  });
}

const MOJIBAKE_RE = /[\u00C2\u00C3\u00E2\u00F0][\u0080-\u00BF]|\uFFFD|Â|Ã/;

async function run() {
  fs.mkdirSync(screenshotDir, { recursive: true });
  assert.equal(fs.existsSync(chromePath), true, `Chrome not found at ${chromePath}`);
  assert.equal(fs.existsSync(path.join(distDir, 'index.html')), true, 'Production dist missing');

  const mongo = await startMongo({ replicaSet: 'p17d3-browser' });
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const jwtSecret = randomBytes(32).toString('hex');
  const settingsKey = 'p17d3-browser-settings-key';
  const password = 'Password123!';
  const passwordHash = await bcrypt.hash(password, 10);

  let apiChild = null;
  let webServer = null;
  let browser = null;

  const evidence = {
    verifiedAt: new Date().toISOString(),
    branch: 'fix/superadmin',
    head: 'f09c23897b46b43f3fcb852d7a6a298b16620494',
    executablePath: chromePath,
    servedBundle: 'frontend/dist/frontend/browser',
    productionDatabaseUsed: false,
    checks: {},
    overflowChecks: [],
    consoleErrors: [],
    pageErrors: [],
    unexpectedHttpFailures: [],
    screenshots: []
  };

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
      PlatformSettings
    ]) {
      await Model.init();
    }

    await PlatformSettings.create({
      scope: 'global',
      organization: {
        maxTeamsPerOrganization: 4,
        recruiterLimitPerOrg: 5
      },
      ai: {
        usageLimitPerDay: 8
      }
    });
    await integrationGovernance.initialize();

    const now = new Date();
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 1, 0, 0)
    );

    const superAdmin = await User.create({
      name: 'P1.7D.3 Super Admin',
      email: 'sa-p17d3@test.local',
      password: passwordHash,
      role: 'super_admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    const orgOwner = await User.create({
      name: 'Closure Owner',
      email: 'owner-closure@test.local',
      password: passwordHash,
      role: 'admin',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    const orgA = await Organization.create({
      name: 'ClosureOrgA',
      slug: 'closure-org-a',
      industry: 'Cloud Platforms',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id,
      memberCount: 3,
      adminCount: 1,
      recruiterCount: 1
    });
    orgOwner.organizationId = orgA._id;
    await orgOwner.save();

    const orgB = await Organization.create({
      name: 'ClosureOrgB',
      slug: 'closure-org-b',
      industry: 'AI Tooling',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id,
      isSuspended: true
    });

    const teamA1 = await Team.create({
      name: 'Closure Hiring Team',
      slug: 'closure-hiring-team',
      organizationId: orgA._id,
      isActive: true,
      createdBy: superAdmin._id
    });

    const recruiter = await User.create({
      name: 'Closure Recruiter',
      email: 'recruiter-closure@test.local',
      password: passwordHash,
      role: 'recruiter',
      organizationId: orgA._id,
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    const dev1 = await User.create({
      name: 'Closure Developer',
      email: 'dev-closure@test.local',
      password: passwordHash,
      role: 'developer',
      organizationId: orgA._id,
      careerStack: 'Backend',
      isVerified: true,
      isActive: true,
      providers: ['local']
    });

    await Membership.create([
      {
        organizationId: orgA._id,
        userId: orgOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgA._id,
        userId: recruiter._id,
        teamId: null,
        role: 'member',
        status: 'active'
      }
    ]);

    // 3 closed / 5 total jobs = 60% job closure rate
    await Job.create([
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 1', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 2', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 3', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 4', status: 'open' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 5', status: 'open' }
    ]);

    // 5 UTC daily AI documents / 8 target (2 Analysis + 1 ResumeAnalysis + 2 Recommendation)
    await Analysis.create([
      { userId: dev1._id, githubScore: 91, readinessScore: 89, createdAt: todayUtc },
      { userId: dev1._id, githubScore: 85, readinessScore: 81, createdAt: todayUtc }
    ]);
    await ResumeAnalysis.create({
      userId: dev1._id,
      fileId: new mongoose.Types.ObjectId(),
      fileName: 'closure-resume.pdf',
      fileSize: 2048,
      atsScore: 87,
      createdAt: todayUtc,
      analyzedAt: todayUtc
    });
    await Recommendation.create([
      { userId: dev1._id, title: 'Rec 1', careerStack: 'Backend', createdAt: todayUtc },
      { userId: dev1._id, title: 'Rec 2', careerStack: 'Backend', createdAt: todayUtc }
    ]);

    const sentinel = 'SECRET_P17D3_BROWSER_SENTINEL';
    await AuditLog.create([
      {
        actor: superAdmin._id,
        organizationId: orgB._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgB._id}/suspend`,
        statusCode: 200,
        before: { token: sentinel },
        after: { token: sentinel },
        ipAddress: '10.9.8.7',
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_ACTIVATED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgA._id}/activate`,
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: teamA1._id,
        action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED',
        method: 'POST',
        route: `/api/super-admin/recruiters/${recruiter._id}/teams`,
        statusCode: 201,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'PLATFORM_ACCOUNT_STATUS_CHANGED',
        method: 'PATCH',
        route: `/api/super-admin/users/${dev1._id}/toggle-active`,
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: null,
        teamId: null,
        action: 'PUT /api/super-admin/settings',
        method: 'PUT',
        route: '/api/super-admin/settings',
        statusCode: 409,
        timestamp: todayUtc
      },
      {
        actor: dev1._id,
        organizationId: null,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${dev1._id}`,
        statusCode: 403,
        timestamp: todayUtc
      },
      {
        // Trap 1: forged org-scoped denial (excluded)
        actor: orgOwner._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${dev1._id}`,
        statusCode: 403,
        timestamp: todayUtc
      },
      {
        // Trap 2: tenant event (excluded)
        actor: orgOwner._id,
        organizationId: orgA._id,
        teamId: teamA1._id,
        action: 'TENANT_MEMBER_INVITED',
        method: 'POST',
        route: '/api/admin/invitations',
        statusCode: 201,
        timestamp: todayUtc
      }
    ]);

    await mongoose.disconnect();

    let apiLogs = '';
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
    apiChild.stdout.on('data', (chunk) => {
      apiLogs += chunk.toString();
    });
    apiChild.stderr.on('data', (chunk) => {
      apiLogs += chunk.toString();
    });

    await waitForApiReady(apiPort, apiChild, () => apiLogs.slice(-3000));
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
      if (msg.type() === 'error') {
        evidence.consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      evidence.pageErrors.push(err.message);
    });
    page.on('response', async (res) => {
      if (res.status() >= 400 && res.url().includes('/api/')) {
        let body = '';
        try {
          body = await res.text();
        } catch {}
        evidence.unexpectedHttpFailures.push({ url: res.url(), status: res.status(), body });
      }
    });

    await loginThroughUi(page, baseUrl, superAdmin.email, password);

    const capture = async (name) => {
      const filePath = path.join(screenshotDir, name);
      await page.screenshot({ path: filePath, fullPage: true });
      evidence.screenshots.push(`screenshots/${name}`);
    };

    // 1. /super-admin/analytics
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/super-admin/analytics`, { waitUntil: 'domcontentloaded' });
    await setTheme(page, 'light');
    await page.waitForSelector('text=Job closure rate');
    await page.waitForSelector('text=Document-count estimate vs configured target');
    const analyticsText = await page.locator('main').innerText();
    evidence.checks.analytics = {
      hasJobClosureRate: /Job closure rate/i.test(analyticsText),
      hasClosurePct60: analyticsText.includes('60%'),
      hasClosedTotalRatio: analyticsText.includes('3 closed / 5 jobs'),
      hasLegacyHiringSuccess: /hiring success/i.test(analyticsText),
      hasEstDailyAiRecords: /Est\. Daily AI Records \(UTC\)/i.test(analyticsText),
      hasAiRatio5Of8: analyticsText.includes('5 / 8'),
      hasEstimateSubtitle: analyticsText.includes('Document-count estimate vs configured target'),
      hasMojibake: MOJIBAKE_RE.test(analyticsText)
    };
    evidence.overflowChecks.push({
      label: 'analytics-desktop-light',
      ...(await measureOverflow(page))
    });
    await capture('01-analytics-desktop-light.png');

    await setTheme(page, 'dark');
    await page.waitForSelector('text=Job closure rate');
    evidence.overflowChecks.push({
      label: 'analytics-desktop-dark',
      ...(await measureOverflow(page))
    });
    await capture('02-analytics-desktop-dark.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await waitForUiIdle(page);
    evidence.overflowChecks.push({
      label: 'analytics-mobile-dark',
      ...(await measureOverflow(page))
    });
    await capture('03-analytics-mobile-dark.png');

    // 2. /super-admin/organizations/:id
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/super-admin/organizations/${orgA._id}`, {
      waitUntil: 'domcontentloaded'
    });
    await setTheme(page, 'light');
    await page.waitForSelector('h1:has-text("ClosureOrgA")');
    await page.waitForSelector('text=Operational Capacity');
    const orgDetailText = await page.locator('main').innerText();
    evidence.checks.organizationDetail = {
      hasValidMiddot: orgDetailText.includes('·'),
      hasMojibake: MOJIBAKE_RE.test(orgDetailText)
    };
    evidence.overflowChecks.push({
      label: 'org-detail-desktop-light',
      ...(await measureOverflow(page))
    });
    await capture('04-org-detail-desktop-light.png');

    await setTheme(page, 'dark');
    await page.waitForSelector('h1:has-text("ClosureOrgA")');
    evidence.overflowChecks.push({
      label: 'org-detail-desktop-dark',
      ...(await measureOverflow(page))
    });
    await capture('05-org-detail-desktop-dark.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, 'light');
    await page.waitForSelector('h1:has-text("ClosureOrgA")');
    evidence.overflowChecks.push({
      label: 'org-detail-mobile-light',
      ...(await measureOverflow(page))
    });
    await capture('06-org-detail-mobile-light.png');

    // 3. /super-admin/activity-logs
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/super-admin/activity-logs`, { waitUntil: 'domcontentloaded' });
    await setTheme(page, 'light');
    await page.waitForSelector('text=Security & Privileged Activity Summary');
    await page.waitForSelector('text=Suspend organization');
    const activityText = await page.locator('main').innerText();
    const kpiValues = await page
      .locator('.sa-activity__kpi-grid app-sa-kpi-card')
      .evaluateAll((cards) =>
        cards.map((card) => ({
          label: card.querySelector('.sa-kpi__label')?.textContent?.trim() || '',
          value: card.querySelector('.sa-kpi__value')?.textContent?.trim() || ''
        }))
      );
    evidence.checks.activityAndSecurity = {
      kpiValues,
      hasValidMiddot: activityText.includes('·'),
      hasMojibake: MOJIBAKE_RE.test(activityText),
      hasSuspendOp: activityText.includes('Suspend organization'),
      hasReactivateOp: activityText.includes('Reactivate organization'),
      hasAssignTeamOp: activityText.includes('Assign recruiter team'),
      hasStatusChangedOp: activityText.includes('Change account status'),
      hasDenialRoutePattern: activityText.includes('/api/super-admin/users/:id'),
      excludesTenantEvent: !activityText.includes('TENANT_MEMBER_INVITED'),
      excludesSentinel: !activityText.includes(sentinel)
    };
    evidence.overflowChecks.push({
      label: 'activity-desktop-light',
      ...(await measureOverflow(page))
    });
    await capture('07-activity-security-desktop-light.png');

    await setTheme(page, 'dark');
    await page.waitForSelector('text=Security & Privileged Activity Summary');
    evidence.overflowChecks.push({
      label: 'activity-desktop-dark',
      ...(await measureOverflow(page))
    });
    await capture('08-activity-security-desktop-dark.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await waitForUiIdle(page);
    evidence.overflowChecks.push({
      label: 'activity-mobile-dark',
      ...(await measureOverflow(page))
    });
    await capture('09-activity-security-mobile-dark.png');

    evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(outDir, 'browser-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log('P17D3_BROWSER_SUMMARY:', JSON.stringify(evidence, null, 2));

    assert.equal(evidence.consoleErrors.length, 0);
    assert.equal(evidence.pageErrors.length, 0);
    assert.equal(evidence.unexpectedHttpFailures.length, 0);
    for (const ov of evidence.overflowChecks) {
      assert.equal(
        ov.overflowPx,
        0,
        `Horizontal overflow on ${ov.label}: ${ov.overflowPx} (${JSON.stringify(ov.culprits)})`
      );
    }
    assert.equal(evidence.checks.analytics.hasJobClosureRate, true);
    assert.equal(evidence.checks.analytics.hasClosurePct60, true);
    assert.equal(evidence.checks.analytics.hasClosedTotalRatio, true);
    assert.equal(evidence.checks.analytics.hasLegacyHiringSuccess, false);
    assert.equal(evidence.checks.analytics.hasEstDailyAiRecords, true);
    assert.equal(evidence.checks.analytics.hasAiRatio5Of8, true);
    assert.equal(evidence.checks.analytics.hasEstimateSubtitle, true);
    assert.equal(evidence.checks.analytics.hasMojibake, false);
    assert.equal(evidence.checks.organizationDetail.hasValidMiddot, true);
    assert.equal(evidence.checks.organizationDetail.hasMojibake, false);
    assert.equal(evidence.checks.activityAndSecurity.hasValidMiddot, true);
    assert.equal(evidence.checks.activityAndSecurity.hasMojibake, false);
    assert.equal(evidence.checks.activityAndSecurity.hasSuspendOp, true);
    assert.equal(evidence.checks.activityAndSecurity.hasReactivateOp, true);
    assert.equal(evidence.checks.activityAndSecurity.hasAssignTeamOp, true);
    assert.equal(evidence.checks.activityAndSecurity.hasStatusChangedOp, true);
    assert.equal(evidence.checks.activityAndSecurity.excludesTenantEvent, true);
    assert.equal(evidence.checks.activityAndSecurity.excludesSentinel, true);
    assert.equal(kpiValues[0]?.value, '6');
    assert.equal(kpiValues[1]?.value, '4');
    assert.equal(kpiValues[2]?.value, '1');
    assert.equal(kpiValues[3]?.value, '1');
  } finally {
    await browser?.close().catch(() => {});
    if (webServer) await new Promise((resolve) => webServer.close(resolve));
    if (apiChild && apiChild.exitCode === null) apiChild.kill();
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

run().catch((err) => {
  console.error('P17D3_BROWSER_FAILED:', err);
  process.exitCode = 1;
});
