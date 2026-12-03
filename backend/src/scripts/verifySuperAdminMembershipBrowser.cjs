const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const output = path.resolve(__dirname, '../../verification/admin/p1.7b.1.3/browser');
fs.mkdirSync(path.join(output, 'screenshots'), { recursive: true });

async function verify({ browser, origin, ids, uri, mongoose, loginViaUi, fixturePassword }) {
  const evidence = { checks: [], layouts: [], screenshots: [], unexpectedErrors: [] };
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.fulfill({ status: 200, body: '' })
  );
  page.on('pageerror', (error) => evidence.unexpectedErrors.push(error.message));
  try {
    await mongoose.connect(uri.toString());
    const db = mongoose.connection.db;
    const cases = [
      ['Acceptance Active Direct', true, 'active', null],
      ['Acceptance Disabled Direct', true, 'disabled', null],
      ['Acceptance Inactive Direct', false, 'active', null],
      ['Acceptance Affiliation Only', true, null, null],
      ['Acceptance Team Only', true, 'active', ids.teamA1],
      ['Acceptance Invited Direct', true, 'invited', null]
    ];
    // Remove only the inherited fixture's Admin affiliation from this disposable organization
    // so every acceptance row fits on one page. No shared or permanent database is used.
    await db
      .collection('users')
      .updateMany({ organizationId: ids.orgA, role: 'admin' }, { $set: { organizationId: null } });
    for (const [name, isActive, status, teamId] of cases) {
      const actor = await db.collection('users').insertOne({
        name,
        role: 'admin',
        email: name.replaceAll(' ', '-').toLowerCase() + '@acceptance.test',
        isActive,
        organizationId: ids.orgA
      });
      if (status)
        await db.collection('memberships').insertOne({
          userId: actor.insertedId,
          organizationId: ids.orgA,
          teamId,
          role: 'admin',
          status
        });
    }
    const unbound = await db.collection('users').insertOne({
      name: 'Acceptance Unbound',
      role: 'admin',
      isActive: true,
      organizationId: null
    });
    await mongoose.disconnect();
    await loginViaUi(
      page,
      origin,
      'platform@qa.example.test',
      fixturePassword,
      '/super-admin/dashboard'
    );
    const url = origin + '/super-admin/organizations/' + ids.orgA;
    const responsePromise = page.waitForResponse(
      (response) => response.url() === origin + '/api/super-admin/organizations/' + ids.orgA
    );
    await page.goto(url);
    const response = await responsePromise;
    assert.equal(response.status(), 200);
    const api = await response.json();
    fs.writeFileSync(
      path.join(output, 'membership-api-evidence.json'),
      JSON.stringify(api, null, 2) + '\n'
    );
    assert.equal(api.admins.total, cases.length);
    assert.ok(!api.admins.records.some((record) => record._id === String(unbound.insertedId)));
    const admins = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /^Admins/ }) });
    await admins.locator('li').first().waitFor();
    for (const [name, isActive, status, teamId] of cases) {
      const row = admins.locator('li').filter({ hasText: name });
      const labels = await row.locator('dd').allTextContents();
      const direct = status !== null && teamId === null;
      const expected = [
        isActive ? 'Active' : 'Inactive',
        direct
          ? status[0].toUpperCase() + status.slice(1)
          : 'No direct membership record (account affiliation only)'
      ];
      assert.deepEqual(
        labels.map((label) => label.trim()),
        expected
      );
      assert.deepEqual(await row.locator('dt').allTextContents(), [
        'Account',
        'Direct organization membership'
      ]);
      evidence.checks.push({
        name,
        labels: expected,
        accessibleStructure: 'named section, list item, definition terms and descriptions'
      });
    }
    evidence.accessibility = await admins.ariaSnapshot();
    for (const [button, endpoint] of [
      ['Suspend', 'suspend'],
      ['Reactivate', 'activate']
    ]) {
      const mutation = page.waitForResponse(
        (res) =>
          res.url().endsWith('/organizations/' + ids.orgA + '/' + endpoint) &&
          res.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: button, exact: true }).click();
      assert.equal((await mutation).status(), 200);
      await page
        .getByRole('button', { name: button === 'Suspend' ? 'Reactivate' : 'Suspend', exact: true })
        .waitFor();
    }
    evidence.suspensionAndReactivation = true;
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((value) => localStorage.setItem('devinsight_theme', value), theme);
        await page.goto(url);
        await page.locator('section li dd').first().waitFor();
        const metrics = await page.locator('.read-page').evaluate((element) => {
          const viewport = document.documentElement.clientWidth;
          const clipped = [...element.querySelectorAll('li, dt, dd, button')].filter((item) => {
            const bounds = item.getBoundingClientRect();
            return (
              bounds.width > 0 &&
              (bounds.left < -1 ||
                bounds.right > viewport + 1 ||
                item.scrollWidth > item.clientWidth + 1)
            );
          }).length;
          return {
            viewport,
            scrollWidth: document.documentElement.scrollWidth,
            clipped,
            theme: document.documentElement.getAttribute('data-theme')
          };
        });
        assert.equal(metrics.theme, theme);
        assert.ok(
          metrics.scrollWidth <= metrics.viewport && metrics.clipped === 0,
          JSON.stringify(metrics)
        );
        const screenshot = `screenshots/membership-${width}-${theme}.png`;
        await page.screenshot({ path: path.join(output, screenshot), fullPage: true });
        evidence.layouts.push({ width, ...metrics });
        evidence.screenshots.push(screenshot);
      }
    }
    assert.deepEqual(evidence.unexpectedErrors, []);
    evidence.passed = true;
  } catch (error) {
    evidence.failure = error.message;
    throw error;
  } finally {
    fs.writeFileSync(
      path.join(output, 'membership-ui-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    await mongoose.disconnect();
    await context.close();
  }
}

module.exports = verify;
if (require.main === module) {
  // Reuse the established real Express / compiled Angular / disposable Mongo harness.
  const harness = path.resolve(
    __dirname,
    '../../verification/admin/final-stabilization-2026-11-29/verify-admin-browser.cjs'
  );
  const source = fs.readFileSync(harness, 'utf8');
  const begin = source.indexOf('    // ── Context 1:');
  const end = source.lastIndexOf('  } finally {');
  assert.ok(begin > 0 && end > begin);
  process.env.DPA_ADMIN_ACCEPTANCE_OUT_DIR = output;
  const driver = new Module(harness, module);
  driver.filename = harness;
  driver.paths = Module._nodeModulePaths(path.dirname(harness));
  driver._compile(
    source.slice(0, begin) +
      '    await require(' +
      JSON.stringify(__filename) +
      ')({browser,origin,ids,uri,mongoose,loginViaUi,fixturePassword});\n' +
      source.slice(end),
    harness
  );
}
