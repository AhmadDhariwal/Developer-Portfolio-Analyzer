'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { startRealStackHarness } = require('./admin-remediation-harness.cjs');

const profiles = [
  { id: '1440x900-light', width: 1440, height: 900, theme: 'light', scheme: 'light' },
  { id: '1440x900-dark', width: 1440, height: 900, theme: 'dark', scheme: 'dark' },
  { id: '1024x768-system', width: 1024, height: 768, theme: 'system', scheme: 'light' },
  { id: '768x1024-light', width: 768, height: 1024, theme: 'light', scheme: 'light' },
  { id: '390x844-light', width: 390, height: 844, theme: 'light', scheme: 'light' },
  { id: '390x844-dark', width: 390, height: 844, theme: 'dark', scheme: 'dark' },
  { id: '320x640-light', width: 320, height: 640, theme: 'light', scheme: 'light' },
];
const organizationRoutes = ['', '/settings', '/policies', '/members', '/invitations', '/usage'].map(
  (suffix) => '/app/admin/organization' + suffix,
);

async function main() {
  const h = await startRealStackHarness();
  const evidence = {
    executedAt: new Date().toISOString(),
    productionDataUsed: false,
    navigation: [],
    notifications: [],
    profiles: [],
    authorization: [],
  };
  const go = async (page, route) => {
    await page.goto(h.origin + route, { waitUntil: 'domcontentloaded' });
    await h.waitSettled(page);
  };
  try {
    const admin = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA);
    try {
      for (const [alias, expected] of [
        ['/app/admin-console', '/app/admin/organization'],
        ['/app/admin-console/overview', '/app/admin/organization'],
        ['/app/admin/console', '/app/admin/organization'],
        ['/app/admin/console?tab=preferences', '/app/admin/organization/settings'],
        ['/app/admin-console/performance-statistics', '/app/admin/performance'],
      ]) {
        await go(admin.page, alias);
        assert.equal(new URL(admin.page.url()).pathname, expected);
        await admin.page.reload({ waitUntil: 'domcontentloaded' });
        await h.waitSettled(admin.page);
        assert.equal(new URL(admin.page.url()).pathname, expected);
        evidence.navigation.push({ alias, expected, directAndReload: true });
      }
      await go(admin.page, '/app/admin/organization');
      await admin.page.locator('main a[href="/app/admin/organization/policies"]').first().click();
      await h.waitSettled(admin.page);
      assert.equal(new URL(admin.page.url()).pathname, '/app/admin/organization/policies');
      await admin.page.goBack();
      await h.waitSettled(admin.page);
      assert.equal(new URL(admin.page.url()).pathname, '/app/admin/organization');
      await admin.page.goForward();
      await h.waitSettled(admin.page);
      assert.equal(new URL(admin.page.url()).pathname, '/app/admin/organization/policies');
      evidence.history = { back: true, forward: true };
      assert.deepEqual(admin.telemetry.runtimeErrors, []);
    } finally {
      await admin.context.close();
    }

    for (const [name, actor, expected] of [
      ['affiliationOnlyAdmin', h.actors.affiliationAdminA, '/app/admin/dashboard'],
      ['disabledDirectAdmin', h.actors.revokedDirectAdminA, '/app/admin/dashboard'],
      ['recruiter', h.actors.recTeamAdminA, '/app/recruiter/dashboard'],
      ['developer', h.actors.publicDev, '/app/dashboard'],
      ['superAdmin', h.actors.superAdminUser, '/super-admin/dashboard'],
    ]) {
      const session = await h.openSession(actor, h.orgs.orgA, { expectedFault: true });
      try {
        for (const target of ['/app/admin-console', ...organizationRoutes]) {
          await go(session.page, target);
          assert.equal(new URL(session.page.url()).pathname, expected, name + ' ' + target);
          assert.equal(await session.page.locator('main #name').count(), 0);
          evidence.authorization.push({
            actor: name,
            target,
            landed: expected,
            settingsFormAbsent: true,
          });
        }
        if (name === 'affiliationOnlyAdmin') {
          await session.page.locator('main .kpi-grid').waitFor({ state: 'visible' });
          evidence.affiliationLegacyDashboardRendered = true;
        }
      } finally {
        await session.context.close();
      }
    }

    const notificationService = require(
      path.join(h.root, 'backend/src/modules/notifications/services/notificationService'),
    );
    const notificationCases = [
      ...organizationRoutes.map((target) => [target, target, target]),
      ...[
        'dashboard',
        'teams',
        'recruiters',
        'developers',
        'jobs',
        'performance',
        'activity-logs',
      ].map((route) => ['/app/admin/' + route, '/app/admin/' + route, '/app/admin/' + route]),
      [
        '/app/admin/console?tab=preferences',
        '/app/admin/console?tab=preferences',
        '/app/admin/organization/settings',
      ],
      ['https://attacker.test/phish', '/app/notifications', '/app/admin/activity-logs'],
      ['//attacker.test/phish', '/app/notifications', '/app/admin/activity-logs'],
      ['/app/admin/organization/unknown', '/app/notifications', '/app/admin/activity-logs'],
      [
        '/app/admin/organization?redirect=https://attacker.test',
        '/app/notifications',
        '/app/admin/activity-logs',
      ],
      ['/app/recruiter/jobs', '/app/recruiter/jobs', '/app/admin/activity-logs'],
    ];
    let serial = 0;
    for (const [input, stored, landed] of notificationCases) {
      const title = `Remediation destination ${++serial}`;
      const created = await notificationService.createNotification({
        userId: h.actors.secondAdminA._id,
        organizationId: h.orgs.orgA._id,
        type: 'info',
        title,
        message: 'Navigation regression.',
        meta: { target: input },
      });
      assert.equal(created.meta.target, stored);
      assert.equal((await h.models.Notification.findById(created._id).lean()).meta.target, stored);
      const response = await h.api('/api/notifications', { actor: h.actors.secondAdminA });
      assert.equal(response.status, 200);
      assert.equal(response.data.notifications.find((n) => n.title === title).meta.target, stored);
      const session = await h.openSession(h.actors.secondAdminA, h.orgs.orgA);
      try {
        await go(session.page, '/app/admin/dashboard');
        await session.page.locator('button[aria-controls="workspace-notifications"]').click();
        await session.page
          .locator('#workspace-notifications .notif-item')
          .filter({ hasText: title })
          .first()
          .click();
        await h.waitSettled(session.page);
        assert.equal(new URL(session.page.url()).pathname, landed);
        evidence.notifications.push({ input, stored, api: stored, browser: landed });
      } finally {
        await session.context.close();
      }
    }

    const longAction =
      'POST /api/admin/invitations/6b09ab7a2b0e66d3d4d8338f/resend_WITH_REPRESENTATIVE_LONG_UNBROKEN_AUDIT_STRING_TO_TEST_CARD_WRAPPING_0123456789ABCDEF';
    await h.models.AuditLog.create({
      actor: h.actors.adminOwnerA._id,
      organizationId: h.orgs.orgA._id,
      action: longAction,
      method: 'POST',
      route: '/api/admin/invitations/[id]/resend',
      statusCode: 200,
      timestamp: new Date(Date.now() + 60000),
    });
    for (const profile of profiles) {
      const session = await h.openSession(h.actors.adminOwnerA, h.orgs.orgA, profile);
      try {
        await go(session.page, '/app/admin/organization');
        await session.page.getByText(longAction, { exact: true }).waitFor({ state: 'visible' });
        const metrics = await session.page.evaluate(() => {
          const cards = [...document.querySelectorAll('main section.card')];
          const activity = cards.find((card) =>
            card.querySelector('h2')?.textContent.includes('Recent organization activity'),
          );
          const rect = activity.getBoundingClientRect();
          const bounds = (element) => {
            const r = element.getBoundingClientRect();
            return {
              tag: element.tagName,
              text: element.textContent.trim().slice(0, 70),
              left: r.left,
              right: r.right,
              width: r.width,
            };
          };
          const descendants = [...activity.querySelectorAll('*')]
            .map(bounds)
            .filter((r) => r.width > 0);
          const clipped = descendants.filter(
            (r) => r.left < rect.left - 1 || r.right > rect.right + 1 || r.right > innerWidth + 1,
          );
          const controls = [...document.querySelectorAll('main a, main button')]
            .map(bounds)
            .filter((r) => r.width > 0);
          return {
            documentWidth: document.documentElement.clientWidth,
            documentScrollWidth: document.documentElement.scrollWidth,
            card: {
              left: rect.left,
              right: rect.right,
              width: rect.width,
              scrollWidth: activity.scrollWidth,
              clientWidth: activity.clientWidth,
            },
            descendants,
            clipped,
            clippedControls: controls.filter((r) => r.left < -1 || r.right > innerWidth + 1),
            allCardsContained: cards.every((card) => card.scrollWidth <= card.clientWidth + 1),
            auditText: activity.querySelector('strong').textContent.trim(),
            auditOverflowWrap: getComputedStyle(activity.querySelector('strong')).overflowWrap,
            governanceLink: bounds(activity.querySelector('a')),
          };
        });
        assert.equal(metrics.documentScrollWidth, metrics.documentWidth);
        assert.deepEqual(metrics.clipped, [], profile.id);
        assert.deepEqual(metrics.clippedControls, [], profile.id);
        assert.equal(metrics.allCardsContained, true, profile.id);
        assert.equal(metrics.auditText, longAction);
        const screenshot = path.join(h.screenshotsDir, `${profile.id}-organization.png`);
        await session.page.screenshot({ path: screenshot, fullPage: true });
        await session.page
          .getByRole('link', { name: 'View governance audit activity' })
          .scrollIntoViewIfNeeded();
        await session.page.getByRole('link', { name: 'View governance audit activity' }).click();
        await h.waitSettled(session.page);
        assert.equal(new URL(session.page.url()).pathname, '/app/admin/activity-logs');
        assert.deepEqual(session.telemetry.runtimeErrors, []);
        evidence.profiles.push({
          ...profile,
          metrics,
          screenshot: path.relative(h.root, screenshot),
          governanceLinkClickable: true,
        });
      } finally {
        await session.context.close();
      }
    }
    await h.flushAudits();
    const telemetry = h.getTelemetry();
    evidence.telemetry = {
      auditWriteErrors: telemetry.auditWriteErrors,
      cspViolations: telemetry.cspViolations,
      requestCount: telemetry.requestCount,
      unexpectedRateLimits: telemetry.requestLog.filter((r) => r.status === 429),
    };
    assert.deepEqual(evidence.telemetry.auditWriteErrors, []);
    assert.deepEqual(evidence.telemetry.cspViolations, []);
    assert.deepEqual(evidence.telemetry.unexpectedRateLimits, []);
    evidence.passed = true;
  } finally {
    evidence.cleanup = await h.cleanup();
    fs.writeFileSync(
      path.join(h.outputDir, 'browser-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    );
  }
  console.log(
    JSON.stringify({
      passed: true,
      profiles: evidence.profiles.length,
      notifications: evidence.notifications.length,
      authorizationRoutes: evidence.authorization.length,
      cleanup: evidence.cleanup,
    }),
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
