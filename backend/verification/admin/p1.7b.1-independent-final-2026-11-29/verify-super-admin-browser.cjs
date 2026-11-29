const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const outputDir = process.env.DPA_SUPER_ADMIN_EVIDENCE_DIR || __dirname;

async function verify({
  browser,
  origin,
  ids,
  uri,
  mongoose,
  loginViaUi,
  fixturePassword,
  executablePath,
  apiChild,
  databaseName
}) {
  const browserResult = {
    browser: executablePath,
    fixtureDatabase: databaseName,
    checks: [],
    screenshots: [],
    errors: []
  };
  const apiResult = {
    fixtureDatabase: databaseName,
    expressPid: apiChild.pid,
    operations: [],
    productionDataUsed: false
  };
  const screenshotDir = path.join(outputDir, 'screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });
  const record = (name, fn) =>
    Promise.resolve()
      .then(fn)
      .then(
        (details) => browserResult.checks.push({ name, result: 'PASS', details }),
        (error) => browserResult.checks.push({ name, result: 'FAIL', error: error.message })
      );
  const shot = async (page, name) => {
    await page.screenshot({ path: path.join(screenshotDir, name + '.png'), fullPage: true });
    browserResult.screenshots.push('screenshots/' + name + '.png');
  };
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) =>
    browserResult.errors.push({ type: 'runtime', message: error.message })
  );
  page.on('response', (r) => {
    if (r.url().startsWith(origin + '/api/') && r.status() >= 400) {
      browserResult.errors.push({
        type: 'http',
        path: new URL(r.url()).pathname,
        status: r.status()
      });
    }
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  let auth;
  async function call(label, suffix, method = 'GET', body, expected = 200) {
    const response = await context.request.fetch(origin + '/api/super-admin' + suffix, {
      method,
      headers: auth,
      ...(body === undefined ? {} : { data: body })
    });
    const data = await response.json();
    const cookieIssued = Boolean(response.headers()['set-cookie']);
    apiResult.operations.push({
      label,
      method,
      status: response.status(),
      expected,
      cookieIssued,
      payloadKeys: Object.keys(data).sort()
    });
    assert.equal(response.status(), expected, label + ': ' + (data.message || ''));
    assert.equal(cookieIssued, false, label + ' should not issue cookies');
    return data;
  }
  const navigate = async (section, heading) => {
    await page.locator('app-sa-shell a[routerLink="' + section + '"]').click();
    await page.waitForURL('**/super-admin/' + section);
    if (heading) await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
  };
  async function layout(label) {
    return page.evaluate((name) => {
      const root = document.documentElement;
      const main = document.querySelector('.sa-main');
      const buttons = [
        ...document.querySelectorAll('.sa-main button,.sa-main select,.sa-main input')
      ];
      const clipped = buttons.filter((button) => {
        const r = button.getBoundingClientRect();
        return r.width && (r.left < -1 || r.right > root.clientWidth + 1);
      }).length;
      return {
        name,
        width: root.clientWidth,
        scrollWidth: root.scrollWidth,
        contentWidth: main?.clientWidth,
        contentScrollWidth: main?.scrollWidth,
        clippedControls: clipped
      };
    }, label);
  }
  try {
    await loginViaUi(
      page,
      origin,
      'platform@qa.example.test',
      fixturePassword,
      '/super-admin/dashboard'
    );
    await page.locator('app-sa-shell').waitFor();
    auth = {
      Authorization: 'Bearer ' + (await page.evaluate(() => localStorage.getItem('token')))
    };
    await shot(page, 'dashboard-desktop-light');
    const org = String(ids.orgA);
    const team = String(ids.teamA1);
    let id;
    await record('positive API lifecycle, persistence and response contracts', async () => {
      await mongoose.connect(uri.toString());
      const db = mongoose.connection.db;
      for (const route of [
        'metrics',
        'dashboard',
        'analytics',
        'organizations',
        'admins',
        'recruiters',
        'developers',
        'teams',
        'settings'
      ]) {
        await call(route + '.read', '/' + route);
      }
      const name = 'Platform Acceptance Recruiter';
      const email = 'platform-lifecycle@qa.example.test';
      const created = await call(
        'users.create',
        '/users',
        'POST',
        { name, email, password: fixturePassword, role: 'recruiter', organizationId: org },
        201
      );
      id = created.user._id;
      const user = await db.collection('users').findOne({ _id: new mongoose.Types.ObjectId(id) });
      assert.equal(user.email, email);
      assert.equal(Object.hasOwn(created.user, 'password'), false);
      await call('users.read', '/users/' + id);
      await call('users.update', '/users/' + id, 'PATCH', { name: name + ' Edited' });
      assert.equal(
        (await db.collection('users').findOne({ _id: user._id })).name,
        name + ' Edited'
      );
      await call('users.toggleActive', '/users/' + id + '/toggle-active', 'PATCH');
      assert.equal((await db.collection('users').findOne({ _id: user._id })).isActive, false);
      await call('users.toggleActive', '/users/' + id + '/toggle-active', 'PATCH');
      assert.equal((await db.collection('users').findOne({ _id: user._id })).isActive, true);
      await call('recruiters.analytics', '/recruiters/' + id + '/analytics');
      const membership = { userId: user._id, teamId: ids.teamA1, organizationId: ids.orgA };
      await call(
        'recruiters.assignTeam',
        '/recruiters/' + id + '/teams',
        'POST',
        { teamId: team },
        201
      );
      assert.equal((await db.collection('memberships').findOne(membership)).status, 'active');
      await call('recruiters.removeTeam', '/recruiters/' + id + '/teams/' + team, 'DELETE');
      assert.equal(await db.collection('memberships').findOne(membership), null);
      await call('users.delete', '/users/' + id, 'DELETE');
      assert.equal(await db.collection('users').findOne({ _id: user._id }), null);
      await call('settings.update', '/settings', 'PUT', {
        general: { platformName: 'Acceptance QA' }
      });
      assert.equal(
        (await db.collection('platformsettings').findOne({ scope: 'global' })).general.platformName,
        'Acceptance QA'
      );
      const fixtureKey = 'disposable-platform-acceptance-key';
      const saved = await call('settings.credentialWrite', '/settings', 'PUT', {
        integrations: { github: { apiKey: fixtureKey } }
      });
      assert.equal(saved.settings.integrations.github.apiKey, '');
      assert.equal(saved.settings.secretStatus.githubApiKey, 'configured');
      const settingsCollection = db.collection('platformsettings');
      const encrypted = (await settingsCollection.findOne({ scope: 'global' })).integrations.github
        .apiKey;
      assert.ok(
        typeof encrypted === 'string' && encrypted.length && !encrypted.includes(fixtureKey)
      );
      await call('settings.credentialPreserved', '/settings', 'PUT', {
        integrations: { github: { apiKey: '' } }
      });
      assert.equal(
        (await settingsCollection.findOne({ scope: 'global' })).integrations.github.apiKey,
        encrypted
      );
      await call('unknown operation', '/acceptance-unregistered', 'GET', undefined, 404);
      return { mutationPersistenceVerified: true, credentialEncryptedMaskedAndPreserved: true };
    });
    await record('dashboard loading and recovery after a browser transport error', async () => {
      const dashboardEndpoint = '**/api/super-admin/dashboard**';
      const hold = async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.continue().catch(() => {});
      };
      await page.route(dashboardEndpoint, hold);
      try {
        const completed = page.waitForResponse((response) =>
          response.url().includes('/api/super-admin/dashboard')
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('app-super-admin-dashboard').waitFor();
        await shot(page, 'dashboard-loading');
        assert.equal((await completed).status(), 200);
      } finally {
        await page.unroute(dashboardEndpoint, hold);
      }
      const disconnect = (route) => route.abort('connectionreset');
      await page.route(dashboardEndpoint, disconnect);
      try {
        await page.reload();
        await page.locator('.sa-error-panel').waitFor();
        await shot(page, 'dashboard-transport-error');
      } finally {
        await page.unroute(dashboardEndpoint, disconnect);
      }
      await page.reload();
      await page.locator('.sa-error-panel').waitFor({ state: 'hidden' });
      const response = await call('dashboard recovery read', '/dashboard');
      assert.ok(response.metrics);
      return { recovery: 'browser reload' };
    });
    await record('audit API authenticated and unauthenticated pagination', async () => {
      const endpoint = origin + '/api/audit-logs?page=1&limit=20';
      const accepted = await context.request.get(endpoint, { headers: auth });
      const body = await accepted.json();
      const anonymous = await browser.newContext();
      try {
        const denied = await anonymous.request.get(endpoint);
        assert.equal(accepted.status(), 200);
        assert.equal(denied.status(), 401);
        assert.equal(Boolean(denied.headers()['set-cookie']), false);
        apiResult.audit = {
          authenticated: 200,
          unauthenticated: 401,
          payloadKeys: Object.keys(body).sort()
        };
      } finally {
        await anonymous.close();
      }
    });
    await record(
      'organizations browser search, empty state, refresh, suspend and activate',
      async () => {
        await navigate('organizations', 'Organizations');
        const row = page.getByRole('row').filter({ hasText: 'Northwind Final QA' });
        await row.waitFor();
        await shot(page, 'organizations-desktop-light');
        const search = page.getByPlaceholder('Search by name...');
        await search.fill('No matching acceptance organization');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await page.getByText('No organizations found.').waitFor();
        await shot(page, 'organizations-empty-desktop-light');
        await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await row.waitFor();
        for (const [button, op, status, suspended] of [
          ['Suspend', 'suspend', 'Suspended', true],
          ['Activate', 'activate', 'Active', false]
        ]) {
          const response = page.waitForResponse(
            (r) =>
              r.url().endsWith('/organizations/' + org + '/' + op) &&
              r.request().method() === 'PATCH'
          );
          await row.getByRole('button', { name: button, exact: true }).click();
          const result = await response;
          apiResult.operations.push({
            label: 'organizations.' + op,
            method: 'PATCH',
            status: result.status(),
            expected: 200,
            cookieIssued: Boolean(await result.headerValue('set-cookie'))
          });
          assert.equal(result.status(), 200);
          assert.equal(await result.headerValue('set-cookie'), null);
          await row.getByText(status, { exact: true }).waitFor();
          assert.equal(
            (await mongoose.connection.db.collection('organizations').findOne({ _id: ids.orgA }))
              .isSuspended,
            suspended
          );
        }
        await page.reload();
        await row.waitFor();
      }
    );
    await record('organization detail entry point', async () => {
      const row = page.getByRole('row').filter({ hasText: 'Northwind Final QA' });
      assert.ok(
        await row.getByRole('link').count(),
        'Organization row exposes no detail link or route.'
      );
    });
    await record('admin accounts directory', async () => {
      await navigate('admins');
      await page.locator('app-sa-admins tbody tr').first().waitFor();
      await shot(page, 'admin-accounts-desktop-light');
    });
    await record('recruiter directory and browser team assignment/removal', async () => {
      await navigate('recruiters');
      const row = page.getByRole('row').filter({ hasText: 'Avery Recruiter' });
      await row.waitFor();
      await shot(page, 'recruiters-desktop-light');
      await row.getByRole('button', { name: 'Analytics', exact: true }).click();
      const assign = page.getByRole('button', { name: 'Assign team', exact: true });
      await assign.waitFor();
      assert.equal(await assign.isEnabled(), false);
      await page.locator('.sa-analytics-panel__actions select').selectOption(String(ids.teamA2));
      const assigned = page.waitForResponse(
        (r) => r.url().endsWith('/teams') && r.request().method() === 'POST'
      );
      await assign.click();
      assert.equal((await assigned).status(), 201);
      const product = page.locator('.sa-analytics-panel__team').filter({ hasText: 'Product Team' });
      await product.waitFor();
      await shot(page, 'recruiter-team-controls-desktop-light');
      const removed = page.waitForResponse(
        (r) => r.url().endsWith('/teams/' + ids.teamA2) && r.request().method() === 'DELETE'
      );
      await product.getByRole('button', { name: 'Remove', exact: true }).click();
      assert.equal((await removed).status(), 200);
      await product.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Close', exact: true }).click();
    });
    await record('settings form saves through the real API', async () => {
      await navigate('settings');
      const field = page.locator('[formControlName="platformName"]');
      await field.waitFor();
      await field.fill('Browser Acceptance QA');
      const put = page.waitForResponse(
        (r) => r.url().endsWith('/api/super-admin/settings') && r.request().method() === 'PUT'
      );
      await page.locator('app-super-admin-settings button[type="submit"]').first().click();
      assert.equal((await put).status(), 200);
      await shot(page, 'settings-desktop-light');
    });
    await record('Activity Logs navigation and authorization', async () => {
      const links = await page.locator('app-sa-shell a').allTextContents();
      await page.goto(origin + '/app/settings/activity-logs');
      await page.waitForURL(
        (url) =>
          url.pathname === '/super-admin/dashboard' ||
          url.pathname === '/app/settings/activity-logs'
      );
      await shot(page, 'activity-logs-route-result');
      assert.equal(
        new URL(page.url()).pathname,
        '/app/settings/activity-logs',
        'Legacy Activity Logs redirects to ' +
          new URL(page.url()).pathname +
          '; shell has an Activity Logs link: ' +
          links.some((x) => /activity logs/i.test(x))
      );
    });
    await record('Activity Logs directory page limit compatibility', async () => {
      const statuses = [];
      for (const section of ['teams', 'admins', 'recruiters', 'developers']) {
        await call('activity filter cap ' + section, '/' + section + '?page=1&limit=100');
        await call(
          'legacy activity filter ' + section,
          '/' + section + '?page=1&limit=200',
          'GET',
          undefined,
          400
        );
        statuses.push(section);
      }
      throw new Error('Legacy limit=200 returns HTTP 400 in ' + statuses.join(', '));
    });
    await record('desktop dark and mobile light layout', async () => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => localStorage.setItem('devinsight_theme', 'dark'));
      await page.goto(origin + '/super-admin/dashboard');
      await page.locator('app-super-admin-dashboard').waitFor();
      await shot(page, 'dashboard-desktop-dark');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'light' });
      await page.evaluate(() => localStorage.setItem('devinsight_theme', 'light'));
      await page.goto(origin + '/super-admin/organizations');
      await page.locator('app-sa-organizations tbody tr').first().waitFor();
      const result = await layout('organizations-light');
      await shot(page, 'organizations-mobile-light');
      assert.equal(result.width, result.scrollWidth);
      const action = page
        .getByRole('row')
        .filter({ hasText: 'Northwind Final QA' })
        .getByRole('button', { name: 'Suspend', exact: true });
      await action.scrollIntoViewIfNeeded();
      const accessible = await action.evaluate((button) => {
        const table = button.closest('.sa-full-table');
        const container = table.getBoundingClientRect();
        const control = button.getBoundingClientRect();
        return (
          table.scrollLeft > 0 && control.left >= container.left && control.right <= container.right
        );
      });
      assert.equal(
        accessible,
        true,
        'The organization action must be reachable inside the table scroll area.'
      );
      await shot(page, 'organizations-actions-mobile-light');
      return { tableActionReachable: true, pageOverflow: false };
    });
    await record('mobile dark layout and scrollable settings navigation', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => localStorage.setItem('devinsight_theme', 'dark'));
      const results = [];
      for (const section of ['dashboard', 'organizations', 'admins', 'recruiters', 'settings']) {
        await page.goto(origin + '/super-admin/' + section);
        await page.locator('app-sa-shell .sa-main h1').first().waitFor();
        results.push(await layout(section));
        await shot(page, section + '-mobile-dark');
      }
      browserResult.mobileLayout = results;
      const scrollRail = page.locator('.sa-settings__nav-list');
      const finalTab = scrollRail.getByRole('button').last();
      await finalTab.scrollIntoViewIfNeeded();
      const reachable = await finalTab.evaluate((tab) => {
        const rail = tab.closest('.sa-settings__nav-list');
        const viewport = rail.getBoundingClientRect();
        const button = tab.getBoundingClientRect();
        return (
          rail.scrollLeft > 0 &&
          button.left >= viewport.left - 1 &&
          button.right <= viewport.right + 1
        );
      });
      assert.equal(
        reachable,
        true,
        'The final settings tab must be reachable by horizontal scrolling.'
      );
      await finalTab.click();
      await shot(page, 'settings-last-tab-mobile-dark');
      assert.ok(
        results.every(
          (item) =>
            item.scrollWidth <= item.width &&
            item.contentScrollWidth <= item.contentWidth &&
            (item.name === 'settings' || !item.clippedControls)
        ),
        'Horizontal overflow or clipped controls: ' + JSON.stringify(results)
      );
    });
    await record('logout and unauthenticated navigation', async () => {
      await page.getByRole('button', { name: 'Logout' }).click();
      await page.waitForURL('**/auth/login*');
      await page.goto(origin + '/super-admin/settings');
      await page.waitForURL('**/auth/login*');
      assert.equal(await page.locator('app-sa-shell').count(), 0);
      await shot(page, 'after-logout');
    });
    await record('organization Admin is redirected away from platform shell', async () => {
      await loginViaUi(
        page,
        origin,
        'admin@northwind-qa.example.test',
        fixturePassword,
        '/app/admin/dashboard'
      );
      await page.goto(origin + '/super-admin/organizations');
      await page.waitForURL((u) => u.pathname.startsWith('/app/admin'));
      assert.equal(await page.locator('app-sa-shell').count(), 0);
    });
  } finally {
    fs.writeFileSync(
      path.join(outputDir, 'API-ACCEPTANCE-EVIDENCE.json'),
      JSON.stringify(apiResult, null, 2) + '\n'
    );
    fs.writeFileSync(
      path.join(outputDir, 'browser-evidence.json'),
      JSON.stringify(browserResult, null, 2) + '\n'
    );
    await mongoose.disconnect();
    await context.close();
  }
}

const templatePath = require.resolve('../final-stabilization-2026-11-29/verify-admin-browser.cjs');
const template = fs.readFileSync(templatePath, 'utf8');
const start = template.indexOf('    // ── Context 1:');
const end = template.lastIndexOf('  } finally {');
assert.ok(start > 0 && end > start, 'Expected the existing stack harness entry and cleanup');
process.env.DPA_ADMIN_ACCEPTANCE_OUT_DIR = outputDir;
const driver = new Module(templatePath, module);
driver.filename = templatePath;
driver.paths = module.paths;
const callback = JSON.stringify(__filename);
module.exports = verify;
require.cache[__filename] = module;
driver._compile(
  template.slice(0, start) +
    '    await require(' +
    callback +
    ')({browser,origin,ids,uri,mongoose,loginViaUi,fixturePassword,executablePath,apiChild,databaseName});\n' +
    template.slice(end),
  templatePath
);
