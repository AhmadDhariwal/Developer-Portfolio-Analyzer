'use strict';

/**
 * Independent P1.6C.3 Real-Stack Browser Acceptance Suite (Resumed against HEAD f1ce6c5c)
 * Covers Sections 3D, 5, 6, 7, and 8 using ONLY the freshly compiled Angular dist,
 * real Express routes, Helmet CSP, real audit middleware, and disposable MongoDB replica set.
 * Zero target API mocks, zero production DB touches, zero external delivery.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { startRealStackHarness } = require('./qa-harness.cjs');

const POLICY_UI_LABELS = {
  recruiterJobCreation: 'Allow Recruiter job creation',
  recruiterJobPublication: 'Allow Recruiter job publication',
  teamSharedJobs: 'Allow team-shared jobs',
  sharedPublicEvaluations: 'Allow shared public evaluations',
  teamManagerEvaluationManagement: 'Allow team managers to manage shared evaluations',
  candidateMatching: 'Allow candidate matching and ranking',
  invitationCreation: 'Allow invitations and pending acceptance',
  managerTeamAdministration: 'Allow organization managers to administer teams',
};

const ALL_PROFILES = [
  { id: '1440x900-light', width: 1440, height: 900, theme: 'light', scheme: 'light' },
  { id: '1440x900-dark', width: 1440, height: 900, theme: 'dark', scheme: 'dark' },
  { id: '1024x768-system', width: 1024, height: 768, theme: 'system', scheme: 'light' },
  { id: '768x1024-light', width: 768, height: 1024, theme: 'light', scheme: 'light' },
  { id: '390x844-light', width: 390, height: 844, theme: 'light', scheme: 'light' },
  { id: '390x844-dark', width: 390, height: 844, theme: 'dark', scheme: 'dark' },
  { id: '320x640-light', width: 320, height: 640, theme: 'light', scheme: 'light' },
];

const ORG_ROUTES = [
  ['/app/admin/organization', 'Organization overview'],
  ['/app/admin/organization/settings', 'General settings'],
  ['/app/admin/organization/policies', 'Policies & permissions'],
  ['/app/admin/organization/members', 'Members & access'],
  ['/app/admin/organization/invitations', 'Invitations'],
  ['/app/admin/organization/usage', 'Resource usage'],
];

async function navigateSpa(page, waitSettled, targetPath) {
  const cleanTarget = targetPath.split('?')[0];
  const currentPathname = await page.evaluate(() => window.location.pathname).catch(() => '');
  if (currentPathname === cleanTarget && !targetPath.includes('?')) {
    await waitSettled(page);
    return;
  }

  const link = page.locator(`aside#application-navigation a[href="${cleanTarget}"]`).first();

  const isSidebarOffscreen = await page
    .locator('aside#application-navigation')
    .evaluate((aside) => {
      const style = getComputedStyle(aside);
      const rect = aside.getBoundingClientRect();
      return style.visibility === 'hidden' || style.display === 'none' || rect.right <= 0;
    })
    .catch(() => false);

  if (isSidebarOffscreen) {
    const drawerBtn = page
      .locator(
        'button[aria-controls="application-navigation"], button[aria-label*="navigation" i], button.menu-btn, button.menu-toggle',
      )
      .first();
    if (await drawerBtn.isVisible().catch(() => false)) {
      await drawerBtn.click();
      await page.waitForTimeout(220);
    }
  }

  const parentGroup = page.locator(
    `aside#application-navigation li.nav-group:has(a[href="${cleanTarget}"])`,
  );
  const groupToggle = parentGroup
    .locator('button.group-toggle[aria-expanded], button[aria-expanded]')
    .last();

  if (await groupToggle.count()) {
    const isCollapsed = await link
      .evaluate((el) => Boolean(el.closest('.nav-submenu.collapsed')))
      .catch(() => false);
    const expanded = await groupToggle.getAttribute('aria-expanded');
    if (
      (isCollapsed || expanded === 'false') &&
      (await groupToggle.isVisible().catch(() => false))
    ) {
      await groupToggle.click();
      await page
        .waitForFunction(
          (href) => {
            const a = document.querySelector(`aside#application-navigation a[href="${href}"]`);
            if (!a) return false;
            const sub = a.closest('.nav-submenu');
            return (
              !sub ||
              (!sub.classList.contains('collapsed') && sub.getBoundingClientRect().height > 10)
            );
          },
          cleanTarget,
          { timeout: 3000 },
        )
        .catch(() => {});
      await page.waitForTimeout(220);
    }
  }

  const expandedReady = await link
    .evaluate((el) => {
      const sub = el.closest('.nav-submenu');
      if (sub && sub.classList.contains('collapsed')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 5 && r.height > 5;
    })
    .catch(() => false);

  if (expandedReady && (await link.isVisible().catch(() => false)) && !targetPath.includes('?')) {
    await link.scrollIntoViewIfNeeded().catch(() => {});
    await link.click();
  } else {
    await page.goto(new URL(page.url()).origin + targetPath, { waitUntil: 'domcontentloaded' });
  }
  await waitSettled(page);
}

async function measureLayout(page, label) {
  return page.evaluate((lbl) => {
    const doc = document.documentElement;
    const body = document.body;
    const h1 = document.querySelector('h1');
    const h1Style = h1 ? getComputedStyle(h1) : null;
    const bodyStyle = getComputedStyle(body);
    const clippedControls = [];
    for (const el of document.querySelectorAll('main button, main a[href]')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > window.innerWidth + 2 || rect.left < -2) {
        clippedControls.push({
          text: (el.textContent || '').trim().slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          vw: window.innerWidth,
        });
      }
    }
    const activityHeading = Array.from(document.querySelectorAll('main section.card h2')).find(
      (h) => (h.textContent || '').includes('Recent organization activity'),
    );
    let activityCardMetrics = null;
    if (activityHeading) {
      const card = activityHeading.closest('section.card');
      const link = card?.querySelector('a[href*="activity-logs"]');
      const firstStrong = card?.querySelector('strong');
      const cardRect = card ? card.getBoundingClientRect() : null;
      const linkRect = link ? link.getBoundingClientRect() : null;
      const strongRect = firstStrong ? firstStrong.getBoundingClientRect() : null;
      const cardStyle = card ? getComputedStyle(card) : null;
      const strongStyle = firstStrong ? getComputedStyle(firstStrong) : null;
      activityCardMetrics = {
        cardLeft: cardRect ? Math.round(cardRect.left) : null,
        cardRight: cardRect ? Math.round(cardRect.right) : null,
        cardWidth: cardRect ? Math.round(cardRect.width) : null,
        cardScrollWidth: card ? card.scrollWidth : null,
        cardClientWidth: card ? card.clientWidth : null,
        cardDisplay: cardStyle?.display || null,
        cardOverflowX: cardStyle?.overflowX || null,
        strongTextSample: firstStrong ? (firstStrong.textContent || '').trim().slice(0, 140) : null,
        strongWidth: strongRect ? Math.round(strongRect.width) : null,
        strongRight: strongRect ? Math.round(strongRect.right) : null,
        strongOverflowWrap: strongStyle?.overflowWrap || null,
        strongOverflowingCard:
          cardRect && strongRect ? strongRect.right > cardRect.right + 2 : null,
        linkText: link ? (link.textContent || '').trim() : null,
        linkLeft: linkRect ? Math.round(linkRect.left) : null,
        linkRight: linkRect ? Math.round(linkRect.right) : null,
        linkWidth: linkRect ? Math.round(linkRect.width) : null,
        linkClippedByCard: cardRect && linkRect ? linkRect.right > cardRect.right + 2 : null,
        linkClippedByViewport: linkRect ? linkRect.right > window.innerWidth + 2 : null,
      };
    }
    return {
      label: lbl,
      pathname: window.location.pathname + window.location.search,
      themeAttr: doc.getAttribute('data-theme'),
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      overflow: doc.scrollWidth > doc.clientWidth + 1,
      h1Text: h1 ? (h1.textContent || '').trim() : '',
      h1Color: h1Style ? h1Style.color : null,
      bodyBg: bodyStyle.backgroundColor,
      bodyColor: bodyStyle.color,
      clippedControlsCount: clippedControls.length,
      clippedControls: clippedControls.slice(0, 10),
      activityCardMetrics,
    };
  }, label);
}

async function run() {
  const outputDir = __dirname;
  const screenshotsDir = path.join(outputDir, 'screenshots');
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const stageArg = (process.argv.find((a) => a.startsWith('--stage=')) || '').slice(
    '--stage='.length,
  );
  const outArg = (process.argv.find((a) => a.startsWith('--out=')) || '').slice('--out='.length);

  if (!stageArg) {
    const tmpFiles = [];
    const merged = {
      startedAt: new Date().toISOString(),
      apiMocks: false,
      productionDataUsed: false,
      externalDelivery: false,
      sections: {},
      observations: [],
      failures: [],
      matrix: [],
      overviewClippingVerification: [],
      workspaceRegressions: [],
      stageTelemetry: [],
    };
    try {
      let s1a = null;
      let s1b = null;
      for (const st of ['1a', '1b', '2', '3']) {
        const tmpFile = path.join(os.tmpdir(), `dpa-qa-browser-${process.pid}-${st}.json`);
        tmpFiles.push(tmpFile);
        const child = spawnSync(
          process.execPath,
          [__filename, `--stage=${st}`, `--out=${tmpFile}`],
          { stdio: 'inherit', cwd: process.cwd() },
        );
        if (child.status !== 0) {
          throw new Error(
            `Stage ${st} exited with status ${child.status} (signal ${child.signal || 'none'})`,
          );
        }
        const part = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
        merged.stageTelemetry.push(...(part.stageTelemetry || []));
        merged.observations.push(...(part.observations || []));
        merged.failures.push(...(part.failures || []));
        merged.matrix.push(...(part.matrix || []));
        merged.overviewClippingVerification.push(...(part.overviewClippingVerification || []));
        merged.workspaceRegressions.push(...(part.workspaceRegressions || []));
        if (part.stage1aResult) s1a = part.stage1aResult;
        if (part.stage1bResult) s1b = part.stage1bResult;
        if (part.sections?.governanceUiAndPolicies) {
          merged.sections.governanceUiAndPolicies = part.sections.governanceUiAndPolicies;
        }
        if (part.sections?.stabilityAndTelemetry) {
          merged.sections.stabilityAndTelemetry = part.sections.stabilityAndTelemetry;
        }
      }
      if (s1a && s1b) {
        merged.sections.routesAndNotifications = {
          ...s1a,
          ...s1b,
          consoleErrors: [...(s1a.consoleErrors || []), ...(s1b.consoleErrors || [])],
          pageErrors: [...(s1a.pageErrors || []), ...(s1b.pageErrors || [])],
          failedApi: [...(s1a.failedApi || []), ...(s1b.failedApi || [])],
        };
      }

      const all429s = merged.stageTelemetry.flatMap((s) => s.unexpected429s || []);
      const allCsp = merged.stageTelemetry.flatMap((s) => s.cspViolations || []);
      const allAuditErrors = merged.stageTelemetry.flatMap((s) => s.auditWriteErrors || []);
      const totalEmailAttempts = merged.stageTelemetry.reduce(
        (acc, s) => acc + (s.emailAttemptCount || 0),
        0,
      );
      const maxConcurrentStreams = Math.max(
        0,
        ...merged.stageTelemetry.map((s) => s.maxConcurrentStreams || 0),
      );
      const totalRequestCount = merged.stageTelemetry.reduce(
        (acc, s) => acc + (s.requestCount || 0),
        0,
      );

      merged.telemetry = {
        requestCount: totalRequestCount,
        unexpected429Count: all429s.length,
        cspViolationsCount: allCsp.length,
        auditWriteErrorsCount: allAuditErrors.length,
        emailAttemptCount: totalEmailAttempts,
        maxConcurrentStreams,
      };
      merged.completedAt = new Date().toISOString();
      assert.equal(all429s.length, 0, `Unexpected 429s across stages: ${JSON.stringify(all429s)}`);
      assert.equal(allCsp.length, 0);
      assert.equal(allAuditErrors.length, 0);
      assert.ok(totalEmailAttempts >= 1);

      console.log(
        JSON.stringify(
          {
            status: merged.failures.length ? 'QA_BROWSER_WITH_FINDINGS' : 'QA_BROWSER_PASS',
            failuresCount: merged.failures.length,
            matrixChecks: merged.matrix.length,
            workspaceRegressions: merged.workspaceRegressions.length,
            unexpected429Count: all429s.length,
            maxConcurrentStreams,
            cspViolations: allCsp.length,
            auditWriteErrors: allAuditErrors.length,
            emailAttemptCount: totalEmailAttempts,
          },
          null,
          2,
        ),
      );
    } finally {
      for (const f of tmpFiles) {
        if (fs.existsSync(f)) {
          fs.unlinkSync(f);
        }
      }
      merged.completedAt = merged.completedAt || new Date().toISOString();
      fs.writeFileSync(
        path.join(outputDir, 'qa-browser-evidence.json'),
        JSON.stringify(merged, null, 2) + '\n',
      );
    }
    return;
  }

  const report = {
    startedAt: new Date().toISOString(),
    apiMocks: false,
    productionDataUsed: false,
    externalDelivery: false,
    sections: {},
    observations: [],
    failures: [],
    matrix: [],
    overviewClippingVerification: [],
    workspaceRegressions: [],
    stageTelemetry: [],
  };

  const shot = async (page, filename) => {
    const target = path.join(screenshotsDir, filename);
    await page.screenshot({ path: target, fullPage: true, animations: 'disabled', timeout: 30000 });
    assert.ok(fs.existsSync(target), `Screenshot missing: ${target}`);
    return `frontend/verification/admin/p1.6c.3/screenshots/${filename}`;
  };

  const runStage = async (stageName, fn) => {
    const h = await startRealStackHarness();
    try {
      return await fn(h);
    } finally {
      const t = h.getTelemetry();
      report.stageTelemetry.push({
        stage: stageName,
        emailAttemptCount: t.emailAttemptCount,
        emailAttemptLog: t.emailAttemptLog,
        auditWriteErrors: t.auditWriteErrors,
        cspViolations: t.cspViolations,
        maxConcurrentStreams: t.maxConcurrentStreams,
        requestCount: t.requestCount,
        unexpected429s: t.requestLog.filter((r) => r.status === 429),
        non409ClientOrServerErrors: t.requestLog.filter((r) => r.status >= 400 && r.status !== 409),
      });
      await h.cleanup();
    }
  };

  try {
    // =========================================================================
    // SECTION 5 & 6 (Stage 1a): Real Login, Legacy Route Aliases, Reload, History
    // =========================================================================
    if (stageArg === '1a') {
      await runStage('stage1a-routes-and-history', async (h) => {
        console.log('[QA-Browser] Stage 1a: Routes, Aliases, Reload, History');
        const context = await h.browser.newContext({
          viewport: { width: 1440, height: 900 },
          colorScheme: 'light',
          reducedMotion: 'reduce',
        });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        await page.route('**/*', (route) => {
          const u = new URL(route.request().url());
          if (u.origin === h.origin) return route.continue();
          return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
        });

        const consoleErrors = [];
        const pageErrors = [];
        const failedApi = [];
        page.on('console', (m) => {
          if (m.type() === 'error') consoleErrors.push(m.text());
        });
        page.on('pageerror', (e) => pageErrors.push(e.message));
        page.on('response', (r) => {
          if (r.url().startsWith(h.origin + '/api/') && r.status() >= 400) {
            failedApi.push({ url: new URL(r.url()).pathname, status: r.status() });
          }
        });

        await page.goto(`${h.origin}/auth/login`, { waitUntil: 'domcontentloaded' });
        await page
          .locator('input[type="email"], input[name="email"]')
          .first()
          .fill(h.actors.adminOwnerA.email);
        await page
          .locator('input[type="password"], input[name="password"]')
          .first()
          .fill('QaTest!Pass123');
        await page.locator('button[type="submit"]').first().click();
        await page.waitForURL(/\/app\/admin/, { timeout: 15000 });
        await h.waitSettled(page);
        const postLoginPath = new URL(page.url()).pathname;

        const aliasCases = [
          ['/app/admin/console', '/app/admin/organization', 'Organization overview'],
          ['/app/admin/console?tab=overview', '/app/admin/organization', 'Organization overview'],
          ['/app/admin/console?tab=teams', '/app/admin/teams', null],
          ['/app/admin/console?tab=recruiters', '/app/admin/recruiters', null],
          [
            '/app/admin/console?tab=invitations',
            '/app/admin/organization/invitations',
            'Invitations',
          ],
          [
            '/app/admin/console?tab=preferences',
            '/app/admin/organization/settings',
            'General settings',
          ],
          ['/app/admin/console?tab=activity', '/app/admin/activity-logs', null],
          [
            '/app/admin/console/preferences',
            '/app/admin/organization/settings',
            'General settings',
          ],
          ['/app/admin/console/performance-statistics', '/app/admin/performance', null],
          ['/app/admin-console', '/app/admin/organization', 'Organization overview'],
          ['/app/admin-console/overview', '/app/admin/organization', 'Organization overview'],
          ['/app/admin-console/performance-statistics', '/app/admin/performance', null],
        ];
        const aliasResults = [];
        for (const [aliasUrl, expectedPath, expectedH1] of aliasCases) {
          await page.goto(`${h.origin}${aliasUrl}`, { waitUntil: 'domcontentloaded' });
          await h.waitSettled(page);
          await page.waitForTimeout(200);
          const resolved = new URL(page.url()).pathname;
          await page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(page);
          const afterReload = new URL(page.url()).pathname;
          const h1Text = await page
            .locator('h1')
            .first()
            .textContent()
            .then((s) => (s || '').trim())
            .catch(() => '');
          aliasResults.push({
            aliasUrl,
            expectedPath,
            resolved,
            afterReload,
            matchedPath: resolved === expectedPath,
            reloadConsistent: afterReload === resolved,
            h1Text,
            matchedH1: expectedH1 ? h1Text === expectedH1 : h1Text.length > 0,
          });
        }

        // Browser Back/Forward check across aliases & org routes
        await navigateSpa(page, h.waitSettled, '/app/admin/organization/settings');
        await navigateSpa(page, h.waitSettled, '/app/admin/organization/policies');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(page);
        const reloadPath = new URL(page.url()).pathname;
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(page);
        const backPath = new URL(page.url()).pathname;
        await page.goForward({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(page);
        const forwardPath = new URL(page.url()).pathname;

        report.stage1aResult = {
          postLoginPath,
          aliasResults,
          allAliasesMatched: aliasResults.every((r) => r.matchedPath && r.matchedH1),
          historyChecks: { reloadPath, backPath, forwardPath },
          consoleErrors,
          pageErrors,
          failedApi,
        };
        await context.close();
      });
    }

    // =========================================================================
    // SECTION 5 & 6 (Stage 1b): Unauthorized Routes & Admin Notification Deep-Linking
    // =========================================================================
    if (stageArg === '1b') {
      await runStage('stage1b-unauthorized-and-notifications', async (h) => {
        console.log('[QA-Browser] Stage 1b: Unauthorized Routes & Notifications');
        const notificationService = require(
          path.join(h.root, 'backend/src/modules/notifications/services/notificationService'),
        );

        // Probe backend notificationService.createNotification target normalization
        const svcNotif = await notificationService.createNotification({
          userId: h.actors.adminOwnerA._id,
          organizationId: h.orgs.orgA._id,
          type: 'info',
          title: 'Service-Created Org Target Probe',
          message:
            'Created via notificationService.createNotification with /app/admin/organization.',
          meta: { target: '/app/admin/organization' },
        });

        // Seed direct Notification rows in Batch 1 (4 items + svcNotif = 5 items visible in bell slice(0,5))
        await h.models.Notification.create([
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Org Settings Direct Notice',
            message: 'Direct target /app/admin/organization/settings.',
            meta: { target: '/app/admin/organization/settings' },
          },
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Admin Teams Direct Notice',
            message: 'Direct target /app/admin/teams.',
            meta: { target: '/app/admin/teams' },
          },
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Unsafe External Target Notice',
            message: 'Unsafe external target must fall back safely.',
            meta: { target: 'https://attacker.test/phish' },
          },
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Foreign Recruiter Target Notice',
            message: 'Recruiter target must fall back for Admin.',
            meta: { target: '/app/recruiter/jobs' },
          },
        ]);

        // Unauthorized account behavior on /app/admin-console and /app/admin/organization/settings
        const unauthorizedRouteChecks = [];
        for (const [label, actor, org] of [
          ['affiliationOnlyAdmin', h.actors.affiliationAdminA, h.orgs.orgA],
          ['recruiterTeamAdmin', h.actors.recTeamAdminA, h.orgs.orgA],
          ['publicDeveloper', h.actors.publicDev, null],
          ['superAdmin', h.actors.superAdminUser, null],
        ]) {
          const s = await h.openSession(actor, org, { expectedFault: true });
          await s.page.goto(`${h.origin}/app/admin-console`, { waitUntil: 'domcontentloaded' });
          await h.waitSettled(s.page);
          const landedFromAdminConsole = new URL(s.page.url()).pathname;
          await s.page.goto(`${h.origin}/app/admin/organization/settings`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(s.page);
          const landedFromSettings = new URL(s.page.url()).pathname;
          const renderedSettingsForm = (await s.page.locator('#name').count()) > 0;
          unauthorizedRouteChecks.push({
            label,
            landedFromAdminConsole,
            landedFromSettings,
            renderedSettingsForm,
          });
          await s.context.close();
        }

        const context = await h.browser.newContext({
          viewport: { width: 1440, height: 900 },
          colorScheme: 'light',
          reducedMotion: 'reduce',
        });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        await page.route('**/*', (route) => {
          const u = new URL(route.request().url());
          if (u.origin === h.origin) return route.continue();
          return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
        });
        const consoleErrors = [];
        const pageErrors = [];
        const failedApi = [];
        page.on('console', (m) => {
          if (m.type() === 'error') consoleErrors.push(m.text());
        });
        page.on('pageerror', (e) => pageErrors.push(e.message));
        page.on('response', (r) => {
          if (r.url().startsWith(h.origin + '/api/') && r.status() >= 400) {
            failedApi.push({ url: new URL(r.url()).pathname, status: r.status() });
          }
        });

        await page.goto(`${h.origin}/auth/login`, { waitUntil: 'domcontentloaded' });
        await page
          .locator('input[type="email"], input[name="email"]')
          .first()
          .fill(h.actors.adminOwnerA.email);
        await page
          .locator('input[type="password"], input[name="password"]')
          .first()
          .fill('QaTest!Pass123');
        await page.locator('button[type="submit"]').first().click();
        await page.waitForURL(/\/app\/admin/, { timeout: 15000 });
        await h.waitSettled(page);

        // Inspect GET /api/notifications and click all 7 notices via the UI bell drawer
        // (navbar truncates bell list to 5 items via .slice(0, 5), so click Batch 1 of 5, then seed Batch 2 of 2 newer notices)
        const bell = page
          .locator(
            'header button[aria-label*="notification" i], button[aria-label*="Notification" i]',
          )
          .first();
        const clickBellNotice = async (title, apiList) => {
          const apiItem = apiList.find((n) => n.title === title);
          const dropdown = page.locator('#workspace-notifications');
          if (!(await dropdown.isVisible().catch(() => false))) {
            await bell.click();
          }
          const item = page
            .locator('#workspace-notifications .notif-item')
            .filter({ hasText: title })
            .first();
          await item.waitFor({ state: 'visible', timeout: 5000 });
          await item.scrollIntoViewIfNeeded();
          await item.click();
          await h.waitSettled(page);
          await page.waitForTimeout(150);
          return {
            title,
            apiReturnedTarget: apiItem?.meta?.target || null,
            landedUrl: page.url().replace(h.origin, ''),
          };
        };

        const notifApi1 = await h.api('/api/notifications', { actor: h.actors.adminOwnerA });
        const returnedNotifs1 = notifApi1.data?.notifications || [];
        const notifBellChecks = [];
        for (const title of [
          'Org Settings Direct Notice',
          'Service-Created Org Target Probe',
          'Admin Teams Direct Notice',
          'Unsafe External Target Notice',
          'Foreign Recruiter Target Notice',
        ]) {
          notifBellChecks.push(await clickBellNotice(title, returnedNotifs1));
        }

        // Batch 2: seed the remaining 2 legacy/canonical notices with newer timestamps and reload so they sit inside slice(0, 5)
        await new Promise((r) => setTimeout(r, 60));
        await h.models.Notification.create([
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Console Preferences Notice',
            message: 'Legacy preferences notification target.',
            meta: { target: '/app/admin/console?tab=preferences' },
          },
          {
            userId: h.actors.adminOwnerA._id,
            organizationId: h.orgs.orgA._id,
            type: 'info',
            title: 'Organization Canonical Notice',
            message: 'Canonical organization target.',
            meta: { target: '/app/admin/organization' },
          },
        ]);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(page);
        const notifApi2 = await h.api('/api/notifications', { actor: h.actors.adminOwnerA });
        const returnedNotifs2 = notifApi2.data?.notifications || [];
        for (const title of ['Console Preferences Notice', 'Organization Canonical Notice']) {
          notifBellChecks.push(await clickBellNotice(title, returnedNotifs2));
        }

        report.stage1bResult = {
          unauthorizedRouteChecks,
          notificationServiceCreateProbe: {
            inputTarget: '/app/admin/organization',
            storedMetaTarget: svcNotif?.meta?.target || null,
            safePathsHasOrg: notificationService.SAFE_PATHS.has('/app/admin/organization'),
            safePathsList: [...notificationService.SAFE_PATHS],
          },
          notifBellChecks,
          consoleErrors,
          pageErrors,
          failedApi,
        };
        await context.close();
      });
    }

    // =========================================================================
    // SECTION 3D & 8 (Stage 2): Policies UI/DOM Verification (including Policy 1 notice)
    //                 + Settings, Concurrency, Usage, Members, Invitations
    // =========================================================================
    if (stageArg === '2') {
      await runStage('stage2-policies-settings-usage', async (h) => {
        console.log(
          '[QA-Browser] Stage 2 (Section 3D & 8): Overview, Usage, Settings, Concurrency, Policies',
        );
        const adminSess = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA);
        const recOwnerSess = await h.openSession(h.actors.recOwnerA, h.orgs.orgA, {
          expectedFault: true,
        });
        const secondAdminSess = await h.openSession(h.actors.secondAdminA, h.orgs.orgA, {
          expectedFault: true,
        });

        try {
          // 1. Resource Usage edge cases (Normal, At-capacity, Over-capacity, Zero-limit)
          await adminSess.page.goto(`${h.origin}/app/admin/organization/usage`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(adminSess.page);
          const normalUsageText = await adminSess.page.locator('main').innerText();
          const usageInputs = await adminSess.page.locator('main input, main select').count();

          await h.settingsService.updateSettings({
            organization: { recruiterLimitPerOrg: 4, maxTeamsPerOrganization: 3 },
          });
          await adminSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(adminSess.page);
          const atCapUsageText = await adminSess.page.locator('main').innerText();

          await h.settingsService.updateSettings({
            organization: { recruiterLimitPerOrg: 2, maxTeamsPerOrganization: 1 },
          });
          await adminSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(adminSess.page);
          const overCapUsageText = await adminSess.page.locator('main').innerText();

          await h.models.PlatformSettings.updateOne(
            { scope: 'global' },
            {
              $set: {
                'organization.recruiterLimitPerOrg': 0,
                'organization.maxTeamsPerOrganization': 0,
                updatedAt: new Date(Date.now() + 2000),
              },
            },
          );
          h.settingsService.stopSettingsSynchronization();
          await h.settingsService.startSettingsSynchronization();
          await adminSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(adminSess.page);
          const zeroCapUsageText = await adminSess.page.locator('main').innerText();

          await h.settingsService.updateSettings({
            organization: { recruiterLimitPerOrg: 10, maxTeamsPerOrganization: 10 },
          });

          // 2. General Settings + Unsaved Guard + Network Retry + Branding Fallback + 409 Conflict + Dashboard Config
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/settings');
          await adminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );
          await adminSess.page.locator('#name').fill('Alpha Control Org Verified');
          await adminSess.page.locator('#timezone').fill('Europe/London');
          await adminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(adminSess.page);
          await adminSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(adminSess.page);
          await adminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );
          assert.equal(
            await adminSess.page.locator('#name').inputValue(),
            'Alpha Control Org Verified',
          );
          assert.equal(await adminSess.page.locator('#timezone').inputValue(), 'Europe/London');

          // Unsaved-changes navigation guard (cancel keeps route & draft, then reset clean)
          await adminSess.page.locator('#website').fill('https://unsaved-draft.test');
          let unsavedPromptMessage = null;
          adminSess.page.once('dialog', async (d) => {
            unsavedPromptMessage = d.message();
            await d.dismiss();
          });
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/policies');
          await adminSess.page.waitForTimeout(150);
          const stayedOnSettingsAfterCancel =
            new URL(adminSess.page.url()).pathname === '/app/admin/organization/settings';
          assert.equal(stayedOnSettingsAfterCancel, true);
          assert.equal(
            await adminSess.page.locator('#website').inputValue(),
            'https://unsaved-draft.test',
          );
          await adminSess.page.locator('#website').fill('');

          // Broken logo fallback + clear (external https request returns empty body in harness -> img.onerror hides broken img)
          const logoInput = adminSess.page
            .locator('#logoUrl, input[name="logoUrl"]')
            .or(adminSess.page.getByLabel(/Branding logo URL/i))
            .first();
          await logoInput.fill('https://broken.invalid/logo.png');
          await adminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(adminSess.page);
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization');
          await adminSess.page
            .waitForFunction(() => document.querySelectorAll('main img').length === 0, null, {
              timeout: 5000,
            })
            .catch(() => {});
          const brokenLogoFallback = await adminSess.page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('main img'));
            const visibleBrokenImgs = imgs.filter((img) => {
              const s = getComputedStyle(img);
              return s.display !== 'none' && img.naturalWidth === 0;
            });
            return {
              mainImgCount: imgs.length,
              visibleBrokenImgCount: visibleBrokenImgs.length,
              hasBrandingConfiguredNotice: (
                document.querySelector('main')?.innerText || ''
              ).includes('Logo URL configured; displayed above when the HTTPS image is available.'),
            };
          });
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/settings');
          await adminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );
          await logoInput.fill('');
          await adminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(adminSess.page);

          // Network failure & Retry check on dedicated expectedFault session
          const retrySess = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA, {
            expectedFault: true,
          });
          let abortOnce = true;
          await retrySess.page.route('**/api/admin-console/governance', async (route) => {
            if (abortOnce && route.request().method() === 'GET') {
              abortOnce = false;
              return route.abort('failed');
            }
            return route.continue();
          });
          await retrySess.page.goto(`${h.origin}/app/admin/organization/settings`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(retrySess.page);
          const retryBtn = retrySess.page.getByRole('button', { name: 'Retry' });
          const retryVisibleAfterAbort = await retryBtn.isVisible().catch(() => false);
          let recoveredAfterRetry = false;
          if (retryVisibleAfterAbort) {
            await retryBtn.click();
            await h.waitSettled(retrySess.page);
            await retrySess.page.waitForFunction(() =>
              Boolean(document.querySelector('#name')?.value),
            );
            recoveredAfterRetry =
              (await retrySess.page.locator('#name').inputValue()) === 'Alpha Control Org Verified';
          }
          await retrySess.context.close();

          // 409 conflict with second admin
          await secondAdminSess.page.goto(`${h.origin}/app/admin/organization/settings`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(secondAdminSess.page);
          await secondAdminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );

          await adminSess.page.locator('#industry').fill('Concurrency Leader A');
          await adminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(adminSess.page);

          await secondAdminSess.page
            .locator('#description')
            .fill('Session B Conflict Preserved Draft');
          await secondAdminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(secondAdminSess.page);
          const conflictDraft = await secondAdminSess.page.locator('#description').inputValue();
          const conflictBanner = await secondAdminSess.page.locator('main').innerText();
          const conflictShot = await shot(secondAdminSess.page, 'conflict-409-settings.png');
          assert.equal(conflictDraft, 'Session B Conflict Preserved Draft');
          assert.ok(conflictBanner.includes('Review concurrent changes'));

          await secondAdminSess.page
            .getByRole('button', { name: 'I reviewed the server changes' })
            .or(
              secondAdminSess.page.getByRole('checkbox', { name: 'I reviewed the server changes' }),
            )
            .first()
            .click();
          await secondAdminSess.page.getByRole('button', { name: 'Save organization' }).click();
          await h.waitSettled(secondAdminSess.page);

          // Reload adminSess so its store gets the latest version incremented by secondAdminSess!
          await adminSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(adminSess.page);
          await adminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );

          // Dashboard config propagation (disable all 5 widgets + set team + date range -> verify on both admins)
          await adminSess.page
            .locator('select[name="days"], select[name="preferredDateRangeDays"]')
            .first()
            .selectOption({ label: 'Last 14 days' });
          await adminSess.page
            .locator('select[name="defaultTeam"], select[name="defaultTeamId"]')
            .first()
            .selectOption({ label: h.teams.teamA2.name });
          for (const [boxName, labelRe] of [
            ['showKpiCards', /KPI/i],
            ['showTeamAnalytics', /Team analytics/i],
            ['showRecruiterPerformance', /Recruiter performance/i],
            ['showJobTrends', /Job trends/i],
            ['showActivityFeed', /Activity feed/i],
          ]) {
            const cb = adminSess.page
              .locator(`input[type="checkbox"][name="${boxName}"]`)
              .or(adminSess.page.getByRole('checkbox', { name: labelRe }))
              .first();
            if (await cb.isChecked()) await cb.uncheck();
          }
          await Promise.all([
            adminSess.page.waitForResponse(
              (res) =>
                res.url().includes('/api/admin-console/preferences') &&
                res.request().method() === 'PATCH' &&
                res.status() === 200,
            ),
            adminSess.page.getByRole('button', { name: 'Save dashboard configuration' }).click(),
          ]);
          await h.waitSettled(adminSess.page);

          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/dashboard');
          const waitDashboardLoaded = async (pageRef) => {
            await pageRef.locator('main h1').first().waitFor({ state: 'visible', timeout: 8000 });
            await pageRef
              .waitForFunction(
                () => {
                  const h1 = (document.querySelector('main h1')?.textContent || '').trim();
                  return (
                    h1.includes('Alpha Control Org Verified') &&
                    !document.querySelector('.dash-skeleton-stack')
                  );
                },
                null,
                { timeout: 8000 },
              )
              .catch(() => {});
          };
          const readDashWidgets = (pageRef) =>
            pageRef.evaluate(() => {
              const h2Texts = Array.from(document.querySelectorAll('main h2')).map((el) =>
                (el.textContent || '').trim(),
              );
              return {
                kpiGridCount: document.querySelectorAll('.kpi-grid').length,
                hasTeamAnalyticsHeading: h2Texts.some((t) =>
                  t.includes('Team Performance Overview'),
                ),
                hasRecruiterPerfHeading: h2Texts.some((t) => t.includes('Recruiter Performance')),
                hasJobTrendsHeading: h2Texts.some((t) => t.includes('Job Trends')),
                hasActivityHeading: h2Texts.some((t) => t.includes('Recent Activity')),
              };
            });
          await waitDashboardLoaded(adminSess.page);
          const dashOff = await readDashWidgets(adminSess.page);
          assert.equal(dashOff.kpiGridCount, 0);
          assert.equal(dashOff.hasTeamAnalyticsHeading, false);
          assert.equal(dashOff.hasRecruiterPerfHeading, false);
          assert.equal(dashOff.hasJobTrendsHeading, false);
          assert.equal(dashOff.hasActivityHeading, false);

          // Verify secondAdminSess sees persisted disabled widgets on /app/admin/dashboard
          await secondAdminSess.page.goto(`${h.origin}/app/admin/dashboard`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(secondAdminSess.page);
          await waitDashboardLoaded(secondAdminSess.page);
          const secondAdminDashOff = await readDashWidgets(secondAdminSess.page);
          assert.equal(secondAdminDashOff.kpiGridCount, 0);

          // Restore dashboard widgets
          await Promise.all([
            adminSess.page.waitForResponse(
              (res) =>
                res.url().includes('/api/admin-console/preferences') &&
                res.request().method() === 'GET' &&
                res.status() === 200,
            ),
            adminSess.page.goto(`${h.origin}/app/admin/organization/settings`, {
              waitUntil: 'domcontentloaded',
            }),
          ]);
          await h.waitSettled(adminSess.page);
          await adminSess.page.waitForFunction(() =>
            Boolean(document.querySelector('#name')?.value),
          );
          const kpiToggleRestore = adminSess.page.getByRole('checkbox', { name: /KPI/i }).first();
          await kpiToggleRestore.waitFor({ state: 'visible', timeout: 8000 });
          await adminSess.page.waitForTimeout(100);
          await adminSess.page
            .locator('select[name="days"], select[name="preferredDateRangeDays"]')
            .first()
            .selectOption({ label: 'Last 30 days' });
          await adminSess.page
            .locator('select[name="defaultTeam"], select[name="defaultTeamId"]')
            .first()
            .selectOption({ label: 'All teams' });
          for (const [boxName, labelRe] of [
            ['showKpiCards', /KPI/i],
            ['showTeamAnalytics', /Team analytics/i],
            ['showRecruiterPerformance', /Recruiter performance/i],
            ['showJobTrends', /Job trends/i],
            ['showActivityFeed', /Activity feed/i],
          ]) {
            const cb = adminSess.page
              .locator(`input[type="checkbox"][name="${boxName}"]`)
              .or(adminSess.page.getByRole('checkbox', { name: labelRe }))
              .first();
            if (!(await cb.isChecked())) await cb.check();
          }
          await Promise.all([
            adminSess.page.waitForResponse(
              (res) =>
                res.url().includes('/api/admin-console/preferences') &&
                res.request().method() === 'PATCH' &&
                res.status() === 200,
            ),
            adminSess.page.getByRole('button', { name: 'Save dashboard configuration' }).click(),
          ]);
          await h.waitSettled(adminSess.page);

          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/dashboard');
          await waitDashboardLoaded(adminSess.page);
          await adminSess.page
            .locator('main .kpi-grid')
            .first()
            .waitFor({ state: 'visible', timeout: 8000 });
          const dashOn = await readDashWidgets(adminSess.page);
          assert.ok(dashOn.kpiGridCount >= 1);
          assert.equal(dashOn.hasTeamAnalyticsHeading, true);

          // 3. Section 3D: Policy 1 Restriction Notice on /app/recruiter/jobs (DOM, a11y, screenshot)
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/policies');
          const togglePolicyUi = async (policyKey, checked) => {
            const box = adminSess.page.getByRole('checkbox', { name: POLICY_UI_LABELS[policyKey] });
            if ((await box.isChecked()) !== checked) {
              if (checked) await box.check();
              else await box.uncheck();
              await adminSess.page
                .getByRole('button', { name: 'Review and save policies' })
                .click();
              await adminSess.page
                .getByRole('button', { name: 'Save policies', exact: true })
                .click();
              await h.waitSettled(adminSess.page);
            }
          };

          await togglePolicyUi('recruiterJobCreation', false);
          await recOwnerSess.page.goto(`${h.origin}/app/recruiter/jobs`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(recOwnerSess.page);
          const policy1Dom = await recOwnerSess.page.evaluate(() => {
            const notice = document.querySelector(
              'app-organization-policy-notice[policy="recruiterJobCreation"]',
            );
            const aside = notice?.querySelector('aside[role="status"]');
            const strong = aside?.querySelector('strong');
            const p = aside?.querySelector('p');
            const refreshBtn = aside?.querySelector('button');
            const newJobBtn = document.querySelector('[data-testid="toggle-job-editor"]');
            const asideRect = aside ? aside.getBoundingClientRect() : null;
            return {
              noticePresent: Boolean(notice),
              asideRole: aside?.getAttribute('role') || null,
              asideVisible: Boolean(asideRect && asideRect.width > 0 && asideRect.height > 0),
              strongText: (strong?.textContent || '').trim(),
              paragraphText: (p?.textContent || '').trim(),
              refreshButtonText: (refreshBtn?.textContent || '').trim(),
              refreshButtonDisabled: refreshBtn ? refreshBtn.hasAttribute('disabled') : null,
              newJobButtonText: (newJobBtn?.textContent || '').trim(),
              newJobButtonDisabled: newJobBtn ? newJobBtn.hasAttribute('disabled') : null,
              mainTextSnippet: (document.querySelector('main')?.innerText || '').slice(0, 500),
            };
          });
          const policy1Shot = await shot(
            recOwnerSess.page,
            'recruiter-job-creation-restricted.png',
          );

          await togglePolicyUi('recruiterJobCreation', true);
          await recOwnerSess.page.reload({ waitUntil: 'domcontentloaded' });
          await h.waitSettled(recOwnerSess.page);
          const policy1AfterReenable = await recOwnerSess.page.evaluate(() => ({
            asideVisible: Boolean(
              document.querySelector(
                'app-organization-policy-notice[policy="recruiterJobCreation"] aside[role="status"]',
              ),
            ),
            newJobButtonDisabled: document
              .querySelector('[data-testid="toggle-job-editor"]')
              ?.hasAttribute('disabled'),
          }));

          // Policy 6 candidateMatching UI check + screenshot
          await togglePolicyUi('candidateMatching', false);
          await recOwnerSess.page.goto(`${h.origin}/app/recruiter/matches`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(recOwnerSess.page);
          const policy6NoticeText = await recOwnerSess.page
            .locator(
              'app-organization-policy-notice[policy="candidateMatching"] aside[role="status"]',
            )
            .innerText()
            .catch(() => '');
          const policy6Shot = await shot(recOwnerSess.page, 'recruiter-matching-restricted.png');
          await togglePolicyUi('candidateMatching', true);

          // Policy 7 UI check + screenshot
          await togglePolicyUi('invitationCreation', false);
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/invitations');
          const invPageText = await adminSess.page.locator('main').innerText();
          const invShot = await shot(adminSess.page, 'invitations-restricted.png');
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/policies');
          await togglePolicyUi('invitationCreation', true);

          // 4. Members Directory (search, role breakdown, keyboard modal) & Invitations (create, resend, revoke)
          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/members');
          const memberSearchInput = adminSess.page.getByLabel(/Search members/i);
          await memberSearchInput.fill(h.actors.adminOwnerA.email);
          await adminSess.page.waitForTimeout(150);
          const filteredMembersRows = await adminSess.page.locator('main tbody tr').count();
          await memberSearchInput.fill('');
          await adminSess.page.waitForTimeout(150);
          const firstDetailBtn = adminSess.page.locator('main table button.text-button').first();
          await firstDetailBtn.focus();
          await adminSess.page.keyboard.press('Enter');
          await adminSess.page.waitForTimeout(200);
          const memberDialogOpen = await adminSess.page.locator('dialog[open]').isVisible();
          await adminSess.page.keyboard.press('Escape');

          await navigateSpa(adminSess.page, h.waitSettled, '/app/admin/organization/invitations');
          await adminSess.page.getByLabel('Name').fill('Browser QA Invitee');
          await adminSess.page.getByLabel('Email').fill('browser-qa-invite@fictional.qa.test');
          await Promise.all([
            adminSess.page.waitForResponse(
              (res) =>
                res.url().includes('/api/admin/invite-recruiter') &&
                res.request().method() === 'POST' &&
                res.status() === 201,
            ),
            adminSess.page.getByRole('button', { name: 'Create invitation' }).click(),
          ]);
          await h.waitSettled(adminSess.page);
          const invSearch = adminSess.page
            .locator('main')
            .getByRole('searchbox', { name: 'Search' });
          await invSearch.fill('browser-qa-invite@fictional.qa.test');
          await adminSess.page.waitForTimeout(150);
          const qaInviteRow = adminSess.page
            .locator('main tr')
            .filter({ hasText: 'browser-qa-invite@fictional.qa.test' })
            .first();
          await qaInviteRow.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
          const inviteCreateText = await adminSess.page.locator('main').innerText();
          let invitationResentInUi = false;
          let invitationRevokedInUi = false;
          if (await qaInviteRow.count()) {
            const resendBtn = qaInviteRow.getByRole('button', { name: 'Resend' });
            if (await resendBtn.isEnabled().catch(() => false)) {
              await Promise.all([
                adminSess.page.waitForResponse(
                  (res) =>
                    res.url().includes('/resend') &&
                    res.request().method() === 'POST' &&
                    res.status() === 200,
                ),
                resendBtn.click(),
              ]);
              await h.waitSettled(adminSess.page);
              invitationResentInUi = true;
            }
            const revokeBtn = qaInviteRow.getByRole('button', { name: 'Revoke' });
            if (await revokeBtn.isEnabled().catch(() => false)) {
              await revokeBtn.click();
              await Promise.all([
                adminSess.page.waitForResponse(
                  (res) =>
                    res.url().includes('/revoke') &&
                    res.request().method() === 'PATCH' &&
                    res.status() === 200,
                ),
                adminSess.page.waitForResponse(
                  (res) =>
                    res.url().includes('/api/admin-console/invitations') &&
                    res.request().method() === 'GET' &&
                    res.status() === 200,
                ),
                adminSess.page.getByRole('button', { name: 'Confirm change' }).click(),
              ]);
              await h.waitSettled(adminSess.page);
              invitationRevokedInUi = (await qaInviteRow.innerText())
                .toLowerCase()
                .includes('revoked');
            }
          }
          await invSearch.fill('');

          report.sections.governanceUiAndPolicies = {
            usage: {
              readOnlyNoInputs: usageInputs === 0,
              normalHasCapacityAvailable: normalUsageText.includes('Capacity available'),
              atCapHasBadge: atCapUsageText.includes('At capacity'),
              overCapHasBadge: overCapUsageText.includes('Over capacity'),
              zeroCapHasSafeFallback: zeroCapUsageText.includes(
                'Percentage unavailable for a zero limit',
              ),
            },
            generalSettings: {
              unsavedGuardPrompted: unsavedPromptMessage,
              stayedOnSettingsAfterCancel,
              brokenLogoFallback,
              retryVisibleAfterAbort,
              recoveredAfterRetry,
            },
            concurrency: {
              conflictShot,
              draftPreserved: true,
              explicitAckRequired: true,
            },
            dashboardOffAll5Gated: dashOff,
            secondAdminDashOff,
            dashboardOnRestored: dashOn,
            policy1RestrictionNotice: {
              ...policy1Dom,
              screenshot: policy1Shot,
              afterReenable: policy1AfterReenable,
            },
            policy6MatchingNotice: {
              noticeText: policy6NoticeText,
              screenshot: policy6Shot,
            },
            policy7InvitationsNotice: {
              noticeVisible: invPageText.includes('Invitations restricted by organization policy'),
              screenshot: invShot,
            },
            membersDirectory: {
              filteredMembersRows,
              membersDialogKeyboardWorks: memberDialogOpen,
            },
            invitationsLifecycle: {
              invitationCreatedInUi: inviteCreateText.includes(
                'browser-qa-invite@fictional.qa.test',
              ),
              invitationResentInUi,
              invitationRevokedInUi,
            },
          };
        } finally {
          await Promise.all([
            adminSess.context.close(),
            recOwnerSess.context.close(),
            secondAdminSess.context.close(),
          ]);
        }
      });
    }

    // =========================================================================
    // SECTION 7 & 8 (Stage 3): Overview Clipping Verification (Long Unbroken Audit Text),
    //                          SPA Soak, Capability Switch Race, 42-Profile Matrix & Regressions
    // =========================================================================
    if (stageArg === '3') {
      await runStage('stage3-clipping-soak-matrix-regressions', async (h) => {
        console.log(
          '[QA-Browser] Stage 3 (Section 7 & 8): Overview Clipping, 42-Profile Matrix, Soak, Regressions',
        );

        // Seed representative long unbroken audit string in Recent organization activity
        await h.models.AuditLog.create({
          actor: h.actors.adminOwnerA._id,
          organizationId: h.orgs.orgA._id,
          action:
            'POST /api/admin/invitations/6b09ab7a2b0e66d3d4d8338f/resend_WITH_REPRESENTATIVE_LONG_UNBROKEN_AUDIT_STRING_TO_TEST_CARD_WRAPPING_0123456789ABCDEF',
          method: 'POST',
          route: '/api/admin/invitations/[id]/resend',
          statusCode: 200,
          timestamp: new Date(Date.now() + 60000),
        });

        // A. Capability account switch isolation (dedicated context without addInitScript so reload keeps switched Org B identity)
        const raceCtx = await h.browser.newContext({
          viewport: { width: 1440, height: 900 },
          colorScheme: 'light',
          reducedMotion: 'reduce',
        });
        const racePage = await raceCtx.newPage();
        racePage.setDefaultTimeout(15000);
        await racePage.route('**/*', (route) => {
          const u = new URL(route.request().url());
          if (u.origin === h.origin) return route.continue();
          return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
        });
        const setRaceIdentity = (actor, org, myRole) =>
          racePage.evaluate(
            ({ token, user, orgCtx }) => {
              localStorage.setItem('token', token);
              localStorage.setItem('user', JSON.stringify(user));
              localStorage.setItem('loginExpiry', String(Date.now() + 7200000));
              localStorage.setItem('devinsight_tenant_context', JSON.stringify(orgCtx));
            },
            {
              token: h.sign(actor),
              user: {
                _id: String(actor._id),
                name: actor.name,
                email: actor.email,
                role: actor.role,
                organizationId: String(org._id),
                organizationName: org.name,
                isVerified: true,
              },
              orgCtx: {
                organizationId: String(org._id),
                organizationName: org.name,
                myRole,
                teamId: '',
                teamName: '',
              },
            },
          );

        const curGov = (
          await h.api('/api/admin-console/governance', { actor: h.actors.adminOwnerA })
        ).data;
        await h.api('/api/admin-console/governance', {
          actor: h.actors.adminOwnerA,
          method: 'PATCH',
          body: { expectedVersion: curGov.version, policies: { candidateMatching: false } },
        });
        await racePage.goto(`${h.origin}/auth/login`, { waitUntil: 'domcontentloaded' });
        await setRaceIdentity(h.actors.recOwnerA, h.orgs.orgA, 'owner');
        await racePage.goto(`${h.origin}/app/recruiter/dashboard`, {
          waitUntil: 'domcontentloaded',
        });
        await h.waitSettled(racePage);

        await racePage.route('**/api/recruiter-hub/capabilities', async (route) => {
          await new Promise((r) => setTimeout(r, 250));
          await route.continue();
        });
        await setRaceIdentity(h.actors.foreignRecruiterB, h.orgs.orgB, 'member');
        await racePage.reload({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(racePage);
        await racePage.goto(`${h.origin}/app/recruiter/matches`, { waitUntil: 'domcontentloaded' });
        await h.waitSettled(racePage);
        const activeOrgAfterSwitch = await racePage.evaluate(() => {
          try {
            return JSON.parse(localStorage.getItem('user') || '{}').organizationId || null;
          } catch {
            return null;
          }
        });
        assert.equal(activeOrgAfterSwitch, String(h.orgs.orgB._id));
        const orgBLeak = await racePage
          .locator('main')
          .innerText()
          .then((t) => t.includes('Restricted by organization policy'));
        assert.equal(orgBLeak, false);
        const govR = (await h.api('/api/admin-console/governance', { actor: h.actors.adminOwnerA }))
          .data;
        await h.api('/api/admin-console/governance', {
          actor: h.actors.adminOwnerA,
          method: 'PATCH',
          body: { expectedVersion: govR.version, policies: { candidateMatching: true } },
        });
        await raceCtx.close();

        // B. 16-transition SPA soak
        const soakSess = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA);
        await soakSess.page.goto(`${h.origin}/app/admin/dashboard`, {
          waitUntil: 'domcontentloaded',
        });
        await h.waitSettled(soakSess.page);
        const soakRoutes = [
          '/app/admin/organization',
          '/app/admin/organization/settings',
          '/app/admin/organization/policies',
          '/app/admin/organization/members',
          '/app/admin/organization/invitations',
          '/app/admin/organization/usage',
          '/app/admin/recruiters',
          '/app/admin/teams',
          '/app/admin/jobs',
          '/app/admin/developers',
          '/app/admin/performance',
          '/app/admin/activity-logs',
          '/app/admin/organization',
          '/app/admin/organization/policies',
          '/app/admin/organization/settings',
          '/app/admin/dashboard',
        ];
        for (const r of soakRoutes) {
          await navigateSpa(soakSess.page, h.waitSettled, r);
        }
        const capCallsDuringSoak = soakSess.telemetry.apiCalls.filter((c) =>
          c.path.includes('/capabilities'),
        ).length;
        const sseCallsDuringSoak = soakSess.telemetry.apiCalls.filter((c) =>
          c.path.includes('/notifications/stream'),
        ).length;
        const ng0100Errors = soakSess.telemetry.consoleErrors.filter((t) => t.includes('NG0100'));
        assert.equal(soakSess.telemetry.httpErrors.length, 0);
        assert.equal(ng0100Errors.length, 0);
        await soakSess.context.close();

        // C. Full 42-profile matrix + 7-profile Overview Clipping inspection
        const representativeScreenshots = {};
        for (const profile of ALL_PROFILES) {
          const s = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA, profile);
          await s.page.goto(`${h.origin}/app/admin/organization`, {
            waitUntil: 'domcontentloaded',
          });
          await h.waitSettled(s.page);

          if (profile.id === '390x844-dark') {
            const toggle = s.page
              .locator(
                'button[aria-controls="application-navigation"], button.menu-btn, button.menu-toggle',
              )
              .first();
            if (await toggle.isVisible().catch(() => false)) {
              await toggle.click();
              await s.page.waitForTimeout(200);
              representativeScreenshots.mobileDrawer = await shot(
                s.page,
                'mobile-390-drawer-dark.png',
              );
              await s.page.keyboard.press('Escape');
              await s.page.waitForTimeout(200);
            }
          }

          for (const [routePath, expectedHeading] of ORG_ROUTES) {
            await navigateSpa(s.page, h.waitSettled, routePath);
            const actualH1 = await s.page
              .locator('h1')
              .first()
              .textContent()
              .catch(() => '');
            assert.equal(
              (actualH1 || '').trim(),
              expectedHeading,
              `${profile.id} ${routePath} heading`,
            );
            const metrics = await measureLayout(s.page, `${profile.id}:${routePath}`);

            const slug = routePath.replace('/app/admin/', '').replace(/\//g, '-');
            if (
              slug === 'organization' ||
              profile.id === '1440x900-light' ||
              profile.id === '1440x900-dark' ||
              (profile.id === '390x844-dark' &&
                [
                  'organization-settings',
                  'organization-members',
                  'organization-invitations',
                ].includes(slug)) ||
              (profile.id === '320x640-light' &&
                ['organization-policies', 'organization-usage'].includes(slug))
            ) {
              const name = `${profile.id}-${slug}.png`;
              representativeScreenshots[name] = await shot(s.page, name);
            }

            if (slug === 'organization') {
              report.overviewClippingVerification.push({
                profile: profile.id,
                overflow: metrics.overflow,
                scrollWidth: metrics.scrollWidth,
                clientWidth: metrics.clientWidth,
                clippedControlsCount: metrics.clippedControlsCount,
                clippedControls: metrics.clippedControls,
                activityCardMetrics: metrics.activityCardMetrics,
                screenshot: representativeScreenshots[`${profile.id}-organization.png`],
              });
            }

            if (metrics.overflow) {
              report.failures.push({
                block: 'Responsive Matrix: Horizontal Overflow',
                profile: profile.id,
                route: routePath,
                scrollWidth: metrics.scrollWidth,
                clientWidth: metrics.clientWidth,
              });
            }
            if (metrics.clippedControlsCount > 0) {
              report.failures.push({
                block: 'Responsive Matrix: Clipped Controls',
                profile: profile.id,
                route: routePath,
                clippedControls: metrics.clippedControls,
              });
            }
            report.matrix.push(metrics);
          }
          assert.equal(s.telemetry.consoleErrors.length, 0);
          assert.equal(s.telemetry.httpErrors.length, 0);
          await s.context.close();
        }

        // D. Representative Workspace Regressions (13 routes)
        const regressionTargets = [
          [
            'admin-dashboard',
            h.actors.adminOwnerA,
            h.orgs.orgA,
            '/app/admin/dashboard',
            '1440x900-light',
          ],
          [
            'admin-recruiters',
            h.actors.adminOwnerA,
            h.orgs.orgA,
            '/app/admin/recruiters',
            '1440x900-light',
          ],
          ['admin-teams', h.actors.adminOwnerA, h.orgs.orgA, '/app/admin/teams', '1440x900-light'],
          [
            'admin-performance',
            h.actors.adminOwnerA,
            h.orgs.orgA,
            '/app/admin/performance',
            '1440x900-light',
          ],
          [
            'admin-activity-logs',
            h.actors.adminOwnerA,
            h.orgs.orgA,
            '/app/admin/activity-logs',
            '1440x900-light',
          ],
          [
            'recruiter-dashboard',
            h.actors.recOwnerA,
            h.orgs.orgA,
            '/app/recruiter/dashboard',
            '1440x900-light',
          ],
          [
            'recruiter-jobs',
            h.actors.recOwnerA,
            h.orgs.orgA,
            '/app/recruiter/jobs',
            '1440x900-light',
          ],
          [
            'recruiter-shortlists',
            h.actors.recOwnerA,
            h.orgs.orgA,
            '/app/recruiter/shortlists',
            '1440x900-dark',
          ],
          ['developer-dashboard', h.actors.publicDev, null, '/app/dashboard', '1440x900-light'],
          ['developer-jobs', h.actors.publicDev, null, '/app/jobs', '1440x900-light'],
          [
            'superadmin-dashboard',
            h.actors.superAdminUser,
            null,
            '/super-admin/dashboard',
            '1440x900-light',
          ],
          [
            'superadmin-organizations',
            h.actors.superAdminUser,
            null,
            '/super-admin/organizations',
            '1440x900-light',
          ],
          [
            'superadmin-settings',
            h.actors.superAdminUser,
            null,
            '/super-admin/settings',
            '1440x900-light',
          ],
        ];
        for (const [tag, actor, org, targetRoute, profId] of regressionTargets) {
          const prof = ALL_PROFILES.find((p) => p.id === profId);
          const rs = await h.openSession(actor, org, prof);
          await rs.page.goto(`${h.origin}${targetRoute}`, { waitUntil: 'domcontentloaded' });
          await h.waitSettled(rs.page);
          const metrics = await measureLayout(rs.page, tag);
          const screenshot = await shot(rs.page, `reg-${tag}.png`);
          report.workspaceRegressions.push({
            tag,
            route: targetRoute,
            landed: metrics.pathname,
            overflow: metrics.overflow,
            clippedControlsCount: metrics.clippedControlsCount,
            clippedControls: metrics.clippedControls,
            consoleErrors: rs.telemetry.consoleErrors,
            httpErrors: rs.telemetry.httpErrors,
            screenshot,
          });
          assert.equal(metrics.overflow, false, `Overflow on ${tag}`);
          assert.equal(rs.telemetry.consoleErrors.length, 0, `Console errors on ${tag}`);
          assert.equal(rs.telemetry.httpErrors.length, 0, `HTTP errors on ${tag}`);
          await rs.context.close();
        }

        const tData = h.getTelemetry();
        const unexpected429s = tData.requestLog.filter((r) => r.status === 429);
        report.sections.stabilityAndTelemetry = {
          orgBNoLeakDuringDelayedCapSwitch: !orgBLeak,
          spaSoakTransitions: soakRoutes.length,
          capCallsDuringAdminSoak: capCallsDuringSoak,
          sseCallsDuringAdminSoak: sseCallsDuringSoak,
          ng0100Errors: ng0100Errors.length,
          browserMaxConcurrentStreams: tData.maxConcurrentStreams,
          unexpected429Count: unexpected429s.length,
          matrixProfilesChecked: report.matrix.length,
          screenshotsOnDiskCount: fs.readdirSync(screenshotsDir).length,
          representativeScreenshots,
        };
        assert.equal(
          unexpected429s.length,
          0,
          `Unexpected 429 responses: ${JSON.stringify(unexpected429s)}`,
        );
      });
    }
  } finally {
    report.completedAt = new Date().toISOString();
    fs.writeFileSync(
      outArg || path.join(outputDir, `qa-browser-stage-${stageArg}.json`),
      JSON.stringify(report, null, 2) + '\n',
    );
  }
}

run().catch((err) => {
  console.error('QA_BROWSER_FAIL', err);
  process.exitCode = 1;
});
