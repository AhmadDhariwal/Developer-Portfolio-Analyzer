const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const outputDir = process.env.DPA_REMEDIATION_OUTPUT || __dirname;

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
  const results = {
    browser: executablePath,
    fixtureDatabase: databaseName,
    expressPid: apiChild.pid,
    checks: [],
    screenshots: [],
    unexpectedErrors: [],
    layouts: []
  };
  const screenshots = path.join(outputDir, 'screenshots');
  fs.mkdirSync(screenshots, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    return route.fulfill({ status: 200, body: '' });
  });
  let expectedTransportFault = false;
  page.on('pageerror', (error) => results.unexpectedErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !expectedTransportFault)
      results.unexpectedErrors.push(message.text());
  });
  page.on('response', (response) => {
    if (
      response.url().startsWith(origin + '/api/') &&
      response.status() >= 400 &&
      !expectedTransportFault
    ) {
      results.unexpectedErrors.push({
        path: new URL(response.url()).pathname,
        status: response.status()
      });
    }
  });

  async function shot(name) {
    await page.screenshot({ path: path.join(screenshots, name + '.png'), fullPage: true });
    results.screenshots.push('screenshots/' + name + '.png');
  }
  const read = (segment) =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/super-admin/' + segment &&
        response.request().method() === 'GET'
    );
  const clickNav = (title) => page.locator('app-sa-shell nav a[title="' + title + '"]').click();
  const orgId = String(ids.orgA);
  const organizationUrl = '/super-admin/organizations/' + orgId;

  try {
    await mongoose.connect(uri.toString());
    const db = mongoose.connection.db;
    const tenant = db.collection('organizations');
    const emptyOrganizationId = new mongoose.Types.ObjectId();
    await tenant.insertOne({
      _id: emptyOrganizationId,
      name: 'Independent Empty QA',
      slug: 'independent-empty-qa',
      isSuspended: false,
      createdAt: new Date()
    });
    const groupFixtures = {};
    for (const [group, collection, role] of [
      ['teams', 'teams', null],
      ['admins', 'users', 'admin'],
      ['recruiters', 'users', 'recruiter']
    ]) {
      const filter = { organizationId: ids.orgA, ...(role ? { role } : {}) };
      const countBefore = await db.collection(collection).countDocuments(filter);
      await db.collection(collection).insertMany(
        Array.from({ length: 12 }, (_, index) => ({
          ...filter,
          name: 'Independent ' + group + ' ' + String(index).padStart(2, '0'),
          isActive: true,
          ...(role
            ? { email: group + '-' + index + '@independent.example.test' }
            : { slug: 'independent-team-' + index })
        }))
      );
      groupFixtures[group] = {
        total: countBefore + 12,
        ids: (
          await db
            .collection(collection)
            .find(filter, { projection: { _id: 1, name: 1 } })
            .sort({ name: 1, _id: 1 })
            .toArray()
        ).map((item) => String(item._id))
      };
    }
    const disabledAdmin = await db.collection('users').findOne({
      organizationId: ids.orgA,
      name: 'Independent admins 00'
    });
    await db.collection('memberships').insertOne({
      organizationId: ids.orgA,
      teamId: null,
      userId: disabledAdmin._id,
      role: 'admin',
      status: 'disabled'
    });
    const storage = await db
      .collection('jobs')
      .aggregate([{ $match: { organizationId: ids.orgA, status: 'open' } }, { $count: 'open' }])
      .toArray();
    const expectedOpenJobs = storage[0]?.open ?? 0;
    const audits = db.collection('auditlogs');
    await audits.insertMany(
      Array.from({ length: 25 }, (_, index) => ({
        method: 'PUT',
        route: '/api/super-admin/settings',
        action: 'fixture-private-field',
        statusCode: 200,
        organizationId: null,
        teamId: null,
        deleted: false,
        timestamp: new Date(Date.now() - (index + 1) * 1000)
      }))
    );
    await mongoose.disconnect();

    await loginViaUi(
      page,
      origin,
      'platform@qa.example.test',
      fixturePassword,
      '/super-admin/dashboard'
    );
    const platformToken = await page.evaluate(() => localStorage.getItem('token'));
    assert.ok(platformToken, 'A real sign-in must provide a platform session.');
    const auth = { Authorization: 'Bearer ' + platformToken };
    await exerciseApi({
      context,
      origin,
      auth,
      orgId,
      ids,
      fixturePassword,
      mongoose,
      uri,
      results
    });
    await clickNav('Organizations');
    const orgLink = page.getByRole('link', { name: 'Northwind Final QA', exact: true });
    await orgLink.waitFor();
    const detailsPath = '**/api/super-admin/organizations/' + orgId + '*';
    const delayed = async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1700));
      await route.continue().catch(() => {});
    };
    await page.route(detailsPath, delayed);
    const details = read('organizations/' + orgId);
    await orgLink.click();
    await page.waitForURL('**' + organizationUrl);
    await page.getByText('Loading organization details…').waitFor();
    await shot('organization-loading');
    const initial = await details;
    assert.equal(initial.status(), 200);
    const organization = await initial.json();
    assert.equal(organization.organization._id, orgId);
    assert.ok(organization.teams.records.every((row) => row.name !== 'Contoso Team'));
    await page.unroute(detailsPath, delayed);
    await page.getByRole('heading', { name: 'Northwind Final QA', exact: true }).waitFor();
    await shot('organization-details-desktop-light');
    const disabledAccountRow = page
      .locator('app-sa-organization-detail li')
      .filter({ hasText: 'Independent admins 00' });
    const disabledAccountSummary = (await disabledAccountRow.innerText()).trim();
    results.affiliationPresentation = {
      directMembershipStatus: 'disabled',
      platformAccountActive: disabledAdmin.isActive,
      uiText: disabledAccountSummary,
      distinguishesAccountFromMembership: /account\s+active|affiliat|membership/i.test(
        disabledAccountSummary
      )
    };
    await shot('organization-disabled-membership-presentation');
    assert.equal(organization.statistics.openJobs, expectedOpenJobs);
    assert.equal(
      (await page
        .locator('app-sa-organization-detail .facts')
        .getByText(String(expectedOpenJobs), { exact: true })
        .count()) >= 1,
      true
    );
    const fields = {};
    const requestList = [];
    const observeDetail = (request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === '/api/super-admin/organizations/' + orgId)
        requestList.push(Object.fromEntries(url.searchParams));
    };
    page.on('request', observeDetail);
    for (const [group, label] of [
      ['teams', 'Teams'],
      ['admins', 'Admins'],
      ['recruiters', 'Recruiters']
    ]) {
      const panel = page.locator('app-sa-organization-detail section').filter({
        has: page.getByRole('heading', { name: label + ' (' + groupFixtures[group].total + ')' })
      });
      const awaited = read('organizations/' + orgId);
      await panel.getByRole('button', { name: 'Next', exact: true }).click();
      const response = await awaited;
      assert.equal(response.status(), 200);
      fields[group + 'Page'] = '2';
      assert.deepEqual(Object.fromEntries(new URL(response.url()).searchParams), fields);
      const nextData = await response.json();
      for (const candidate of Object.keys(groupFixtures)) {
        const expectedPage = fields[candidate + 'Page'] ? 2 : 1;
        const offset = (expectedPage - 1) * 10;
        assert.equal(nextData[candidate].page, expectedPage);
        assert.equal(nextData[candidate].total, groupFixtures[candidate].total);
        assert.deepEqual(
          nextData[candidate].records.map((item) => item._id),
          groupFixtures[candidate].ids.slice(offset, offset + 10)
        );
      }
      await panel.getByText('Page 2 / 2').waitFor();
    }
    page.off('request', observeDetail);
    assert.equal(requestList.length, 3, 'Each independent page click issues one detail read.');
    results.organizationParity = {
      expectedOpenJobs,
      apiOpenJobs: organization.statistics.openJobs,
      directoryTotals: Object.fromEntries(
        Object.entries(groupFixtures).map(([group, data]) => [group, data.total])
      ),
      pageRequests: requestList
    };
    await shot('organization-independent-directory-page-2');
    await page.goto(origin + '/super-admin/organizations/' + emptyOrganizationId);
    for (const label of ['teams', 'admins', 'recruiters']) {
      await page.getByText('No ' + label + ' on this page.').waitFor();
    }
    await shot('organization-empty-directories');
    await page.goto(origin + organizationUrl);
    await page.getByRole('heading', { name: 'Northwind Final QA', exact: true }).waitFor();
    results.checks.push('organization-independent-directory-pages-open-job-parity-and-empty');
    results.checks.push('organization-navigation-loading-and-scoped-data');

    for (const [label, pathSuffix, status] of [
      ['Suspend', 'suspend', 'Suspended'],
      ['Reactivate', 'activate', 'Active']
    ]) {
      const mutation = page.waitForResponse(
        (response) =>
          response.url().endsWith('/organizations/' + orgId + '/' + pathSuffix) &&
          response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: label, exact: true }).click();
      assert.equal((await mutation).status(), 200);
      await page
        .locator('app-sa-organization-detail header')
        .getByText(status, { exact: true })
        .waitFor();
    }
    await page.reload();
    await page.getByRole('heading', { name: 'Northwind Final QA', exact: true }).waitFor();
    results.checks.push('suspension-reactivation-and-refresh');

    const disconnect = (route) => route.abort('connectionreset');
    expectedTransportFault = true;
    await page.route(detailsPath, disconnect);
    await page.reload();
    await page.getByRole('alert').getByText('Could not load organization details.').waitFor();
    await shot('organization-transport-failure');
    await page.unroute(detailsPath, disconnect);
    expectedTransportFault = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByRole('heading', { name: 'Northwind Final QA', exact: true }).waitFor();
    results.checks.push('organization-error-and-retry');

    const activity = read('activity-logs');
    await clickNav('Activity Logs');
    await page.waitForURL('**/super-admin/activity-logs');
    assert.equal((await activity).status(), 200);
    await page.getByRole('list', { name: 'Platform events' }).waitFor();
    await shot('platform-activity-desktop-light');
    const activityPath = '**/api/super-admin/activity-logs*';
    await page.route(activityPath, delayed);
    const activityReload = read('activity-logs');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Loading activity logs…').waitFor();
    await shot('platform-activity-loading');
    assert.equal((await activityReload).status(), 200);
    await page.unroute(activityPath, delayed);
    expectedTransportFault = true;
    await page.route(activityPath, disconnect);
    await page.reload();
    await page
      .getByRole('alert')
      .getByText('Could not load platform activity. Try again.')
      .waitFor();
    await shot('platform-activity-transport-failure');
    await page.unroute(activityPath, disconnect);
    expectedTransportFault = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByRole('list', { name: 'Platform events' }).waitFor();
    results.checks.push('activity-loading-error-and-retry');
    const secondPage = read('activity-logs');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const next = await secondPage;
    assert.equal(new URL(next.url()).searchParams.get('page'), '2');
    assert.equal((await next.json()).page, 2);
    await page.getByText(/^Page 2 \/ [2-9]/).waitFor();
    let releaseStale;
    let markStaleRequested;
    const oldRequestStarted = new Promise((resolve) => {
      markStaleRequested = resolve;
    });
    const oldRequestHold = new Promise((resolve) => {
      releaseStale = resolve;
    });
    const holdStale = async (route) => {
      if (new URL(route.request().url()).searchParams.get('method') === 'PATCH') {
        markStaleRequested();
        await oldRequestHold;
      }
      await route.continue().catch(() => {});
    };
    await page.route(activityPath, holdStale);
    await page.getByLabel('Method').selectOption('PATCH');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await oldRequestStarted;
    await page.getByLabel('Method').selectOption('PUT');
    const filtered = read('activity-logs');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    const filteredResponse = await filtered;
    assert.equal(new URL(filteredResponse.url()).searchParams.get('method'), 'PUT');
    const filteredBody = await filteredResponse.json();
    assert.ok(filteredBody.logs.length && filteredBody.logs.every((row) => row.method === 'PUT'));
    assert.ok(!JSON.stringify(filteredBody).includes('fixture-private-field'));
    releaseStale();
    await page.unroute(activityPath, holdStale);
    const displayed = page.getByRole('list', { name: 'Platform events' });
    await displayed.waitFor();
    const methodsRendered = await displayed.locator('li span').allTextContents();
    assert.ok(methodsRendered.length && methodsRendered.every((item) => item.includes('PUT')));
    results.checks.push('audit-filters-discard-stale-request');

    await page.getByLabel('Method').selectOption('DELETE');
    await page.getByLabel('Outcome').selectOption('failure');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await page.getByText('No platform activity matches these filters.').waitFor();
    await shot('platform-activity-filter-empty');
    await page.goBack();
    await page.waitForURL('**' + organizationUrl);
    await page.getByRole('heading', { name: 'Northwind Final QA', exact: true }).waitFor();
    await page.goto(origin + '/app/settings/activity-logs');
    await page.waitForURL('**/super-admin/activity-logs');
    results.checks.push('canonical-and-legacy-navigation-history-pagination-filters-and-empty');

    for (const [width, theme] of [
      [1440, 'dark'],
      [390, 'dark'],
      [390, 'light']
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((mode) => localStorage.setItem('devinsight_theme', mode), theme);
      for (const [url, name] of [
        [organizationUrl, 'organization'],
        ['/super-admin/activity-logs', 'activity']
      ]) {
        await page.goto(origin + url);
        await page.getByRole('heading', { level: 1 }).first().waitFor();
        const metrics = await page.locator('.read-page').evaluate((element) => {
          const viewport = document.documentElement.clientWidth;
          const clippedControls = [...element.querySelectorAll('button, select, input')].filter(
            (control) => {
              const bounds = control.getBoundingClientRect();
              return bounds.width > 0 && (bounds.left < -1 || bounds.right > viewport + 1);
            }
          ).length;
          return {
            viewport,
            page: document.documentElement.scrollWidth,
            content: element.clientWidth,
            contentScroll: element.scrollWidth,
            clippedControls
          };
        });
        results.layouts.push({ name, width, theme, ...metrics });
        assert.ok(
          metrics.page <= metrics.viewport &&
            metrics.contentScroll <= metrics.content + 1 &&
            metrics.clippedControls === 0
        );
        await shot(name + '-' + width + '-' + theme);
      }
    }
    results.checks.push('responsive-desktop-mobile-light-dark');

    const anon = await browser.newPage();
    try {
      await anon.goto(origin + '/super-admin/activity-logs');
      await anon.waitForURL('**/auth/login*');
    } finally {
      await anon.close();
    }
    await page.getByRole('button', { name: 'Logout' }).click();
    await page.waitForURL('**/auth/login*');
    await loginViaUi(
      page,
      origin,
      'admin@northwind-qa.example.test',
      fixturePassword,
      '/app/admin/dashboard'
    );
    await page.goto(origin + '/super-admin/activity-logs');
    await page.waitForURL((url) => url.pathname.startsWith('/app/admin'));
    assert.equal(await page.locator('app-sa-platform-activity').count(), 0);
    await page.goto(origin + '/app/admin/activity-logs');
    await page.getByRole('heading', { name: 'Activity Logs', exact: true }).waitFor();
    results.checks.push('unauthenticated-and-tenant-admin-redirect-and-tenant-audit-render');
    await mongoose.connect(uri.toString());
    const invitation = mongoose.connection.db.collection('invitations');
    const fixtureInvitationId = new mongoose.Types.ObjectId();
    await invitation.insertOne({
      _id: fixtureInvitationId,
      organizationId: ids.orgA,
      email: 'independent-revocation-fixture@example.test',
      role: 'member',
      status: 'pending',
      token: 'isolated-independent-revocation-fixture',
      invitedBy: ids.adminA,
      expiresAt: new Date(Date.now() + 60000)
    });
    const tenantToken = await page.evaluate(() => localStorage.getItem('token'));
    const revocation = await context.request.patch(
      origin +
        '/api/tenant/organizations/' +
        orgId +
        '/invitations/' +
        fixtureInvitationId +
        '/revoke',
      { headers: { Authorization: 'Bearer ' + tenantToken }, data: {} }
    );
    assert.equal(revocation.status(), 200);
    const revoked = await invitation.findOne({
      _id: fixtureInvitationId,
      organizationId: ids.orgA
    });
    assert.equal(revoked.status, 'revoked');
    results.invitationBaseline = { revocationStatus: 200, persistedStatus: revoked.status };
    await mongoose.disconnect();
    assert.deepEqual(results.unexpectedErrors, []);
    results.passed = true;
  } catch (error) {
    results.failure = error.message;
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    fs.writeFileSync(
      path.join(outputDir, 'browser-evidence.json'),
      JSON.stringify(results, null, 2) + '\n'
    );
    await mongoose.disconnect();
    await context.close();
  }
}

const { exerciseApi } = require('./exercise-platform-api.cjs');

const sourcePath = require.resolve('../final-stabilization-2026-11-29/verify-admin-browser.cjs');
const source = fs.readFileSync(sourcePath, 'utf8');
const begin = source.indexOf('    // ── Context 1:');
const end = source.lastIndexOf('  } finally {');
assert.ok(begin > 0 && end > begin, 'The shared disposable stack harness changed.');
process.env.DPA_ADMIN_ACCEPTANCE_OUT_DIR = outputDir;
module.exports = verify;
const driver = new Module(sourcePath, module);
driver.filename = sourcePath;
driver.paths = module.paths;
driver._compile(
  source.slice(0, begin) +
    '    await require(' +
    JSON.stringify(__filename) +
    ')({browser,origin,ids,uri,mongoose,loginViaUi,fixturePassword,executablePath,apiChild,databaseName});\n' +
    source.slice(end),
  sourcePath
);
