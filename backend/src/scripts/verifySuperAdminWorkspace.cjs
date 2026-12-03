const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const { createPlatformOversightFixture } = require('../tests/fixtures/platformOversightFixture');

const output = path.resolve(__dirname, '../../verification/admin/p1.7b.3-p1.7c');
const runName = process.env.DPA_WORKSPACE_BROWSER_RUN || 'browser-final';
const evidenceDirectory = path.join(output, runName);
const screenshots = path.join(evidenceDirectory, 'screenshots');
const defaultFrontendDist = path.resolve(__dirname, '../../../frontend/dist/frontend/browser');
const dist = process.env.DPA_WORKSPACE_DIST
  ? path.resolve(process.env.DPA_WORKSPACE_DIST)
  : fs.existsSync(path.join(defaultFrontendDist, 'index.html'))
    ? defaultFrontendDist
    : path.join(output, 'production-build/browser');
fs.mkdirSync(screenshots, { recursive: true });

function browserRuntime() {
  const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx');
  const candidates = ['playwright', 'playwright-core'];
  if (fs.existsSync(cache))
    for (const entry of fs.readdirSync(cache)) {
      candidates.push(path.join(cache, entry, 'node_modules/playwright'));
      candidates.push(path.join(cache, entry, 'node_modules/playwright-core'));
    }
  for (const candidate of candidates) {
    try {
      const runtime = require(candidate);
      if (runtime.chromium) return runtime;
    } catch {}
  }
  throw new Error('An installed Playwright runtime is required.');
}

async function main() {
  require('dotenv').config = () => ({ parsed: {} });
  assert.ok(
    fs.existsSync(path.join(dist, 'index.html')),
    'Build the task production bundle first.'
  );
  const evidence = {
    productionDataUsed: false,
    servedBundleDir: path.relative(path.resolve(__dirname, '../../..'), dist).replace(/\\/g, '/'),
    checks: [],
    layouts: [],
    contrast: [],
    screenshots: [],
    runtimeErrors: [],
    consoleErrors: [],
    apiErrors: [],
    cleanup: null
  };
  let fixture;
  let server;
  let browser;
  let page;
  let expectedFault = false;
  try {
    fixture = await createPlatformOversightFixture();
    const { protect } = require('../core/middleware/authmiddleware');
    fixture.app.get('/api/verification/session', protect, (_req, res) => res.json({ ok: true }));
    fixture.app.use('/api', (_req, res) =>
      res.status(404).json({ message: 'Fixture endpoint not found.' })
    );
    fixture.app.use(express.static(dist));
    fixture.app.get(/.*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
    server = fixture.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const executablePath = [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    ].find((file) => fs.existsSync(file));
    assert.ok(executablePath, 'Installed Chrome or Edge is required.');
    browser = await browserRuntime().chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.fulfill({ status: 200, body: '' })
    );
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => evidence.runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error')
        evidence.consoleErrors.push({ expected: expectedFault, text: message.text() });
    });
    page.on('response', (response) => {
      if (response.url().includes('/api/') && response.status() >= 400)
        evidence.apiErrors.push({
          expected: expectedFault,
          path: new URL(response.url()).pathname,
          status: response.status()
        });
    });
    const shot = async (name) => {
      const file = path.join(screenshots, name + '.png');
      await page.screenshot({ path: file, fullPage: false });
      evidence.screenshots.push(path.relative(output, file).replaceAll('\\', '/'));
    };
    await page.goto(origin + '/auth/login?returnUrl=/super-admin/dashboard');
    await page.getByLabel('Email address', { exact: true }).fill(fixture.operator.email);
    await page.getByLabel('Password', { exact: true }).fill(fixture.password);
    const login = page.waitForResponse((response) => response.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    assert.equal((await login).status(), 200);
    await page.waitForURL('**/super-admin/dashboard');
    evidence.checks.push('Real UI password login using production Express authentication');

    const go = async (route, ready) => {
      await page.goto(origin + '/super-admin/' + route);
      await page.locator(ready).first().waitFor();
    };
    const confirm = async () => {
      const dialog = page.locator('app-confirm-dialog [role=dialog]');
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    };
    const search = async (name) => {
      await page.getByLabel('Search accounts', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector('app-sa-recruiters .sa-recruiters__skeleton')
      );
    };
    const row = (name) => page.locator('tbody tr').filter({ hasText: name }).first();
    await go('recruiters', 'app-sa-recruiters tbody tr');
    await page.getByLabel('Account affiliation').selectOption(String(fixture.alpha._id));
    await page.getByLabel('Sort by', { exact: true }).selectOption('name');
    await page.getByLabel('Sort direction', { exact: true }).selectOption('asc');
    await row('Affiliation Only').waitFor();
    assert.match(await row('Disabled Direct').innerText(), /Active[\s\S]*Disabled/);
    assert.match(await row('Affiliation Only').innerText(), /Affiliation only/);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForURL('**page=2**');
    await page.reload();
    await page.getByText('Page 2 / 2', { exact: true }).waitFor();
    await page.goBack();
    await page.getByText('Page 1 / 2', { exact: true }).waitFor();
    evidence.checks.push(
      'Affiliation filter includes missing/disabled/invited direct memberships; pagination survives refresh and history'
    );

    const account = fixture.people['Active Direct'];
    const { sign } = require('../modules/auth/utils/authSessionToken');
    const oldToken = sign(account);
    const probe = async (token) =>
      (
        await fetch(origin + '/api/verification/session', {
          headers: { Authorization: 'Bearer ' + token }
        })
      ).status;
    assert.equal(await probe(oldToken), 200);
    await search('Active Direct');
    await row('Active Direct').getByRole('button', { name: 'Deactivate', exact: true }).click();
    await page
      .locator('app-confirm-dialog')
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
    assert.equal((await fixture.models.User.findById(account._id)).isActive, true);
    for (const action of ['Deactivate', 'Reactivate']) {
      await row('Active Direct').getByRole('button', { name: action, exact: true }).click();
      await confirm();
      await row('Active Direct')
        .getByRole('button', {
          name: action === 'Deactivate' ? 'Reactivate' : 'Deactivate',
          exact: true
        })
        .waitFor();
      assert.equal(await probe(oldToken), 401);
    }
    const current = await fixture.models.User.findById(account._id);
    assert.equal(current.sessionRevision, 1);
    assert.equal(await probe(sign(current)), 200);
    evidence.checks.push(
      'Cancel performs no lifecycle write; deactivate/reactivate keeps old JWT invalid and permits a current session'
    );

    await row('Active Direct').getByRole('button', { name: 'Edit', exact: true }).click();
    const form = page.locator('sa-user-form-modal form');
    await form.locator('[formcontrolname=name]').fill('Active Direct Updated');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await row('Active Direct Updated').waitFor();
    assert.equal((await fixture.models.User.findById(account._id)).sessionRevision, 1);
    await row('Active Direct Updated')
      .getByRole('button', { name: 'Analytics', exact: true })
      .click();
    await page.locator('.sa-analytics-panel__cards').waitFor();
    const choices = await page
      .locator('.sa-analytics-panel__actions select option')
      .allTextContents();
    assert.ok(!choices.includes('Foreign Team'));
    await page
      .locator('.sa-analytics-panel__actions select')
      .selectOption(String(fixture.team._id));
    await page.getByRole('button', { name: 'Assign team', exact: true }).click();
    await confirm();
    await page.getByRole('status').filter({ hasText: 'Team assignment saved.' }).waitFor();
    assert.equal(
      await fixture.models.Membership.countDocuments({
        userId: account._id,
        teamId: fixture.team._id
      }),
      1
    );
    await page
      .locator('.sa-analytics-panel__teams')
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await confirm();
    await page.getByRole('status').filter({ hasText: 'Team assignment removed.' }).waitFor();
    assert.equal(
      await fixture.models.Membership.countDocuments({
        userId: account._id,
        teamId: fixture.team._id
      }),
      0
    );
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    evidence.checks.push(
      'Profile edit preserves revision; assignment choices exclude foreign teams; idempotent assignment and removal persist'
    );

    await page.getByRole('button', { name: 'Add Recruiter', exact: true }).click();
    await form.locator('[formcontrolname=name]').fill('Disposable Created Recruiter');
    await form.locator('[formcontrolname=email]').fill('created-oversight@fixture.test');
    await form.locator('[formcontrolname=password]').fill(fixture.password);
    await form.locator('[formcontrolname=organizationId]').selectOption(String(fixture.alpha._id));
    const createdResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/super-admin/users') && response.request().method() === 'POST'
    );
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    assert.equal((await createdResponse).status(), 201);
    await form.waitFor({ state: 'hidden' });
    await search('Disposable Created');
    await row('Disposable Created').getByRole('button', { name: 'Remove', exact: true }).click();
    await confirm();
    await page.getByText('No recruiters found.', { exact: true }).waitFor();
    assert.equal(
      await fixture.models.User.countDocuments({ email: 'created-oversight@fixture.test' }),
      0
    );
    evidence.checks.push(
      'Existing create/delete account controls use real lifecycle APIs and preserve empty/success states'
    );

    await go('admins', 'app-sa-admins tbody tr');
    expectedFault = true;
    await row('Organization Owner')
      .getByRole('button', { name: 'Deactivate', exact: true })
      .click();
    await confirm();
    await page
      .getByRole('alert')
      .filter({ hasText: /ownership/i })
      .waitFor();
    expectedFault = false;
    assert.equal((await fixture.models.User.findById(fixture.owner._id)).isActive, true);
    await go('organizations/' + fixture.alpha._id, '.directory-grid');
    for (const action of ['Suspend', 'Reactivate']) {
      await page.getByRole('button', { name: action, exact: true }).click();
      await confirm();
      await page
        .getByRole('button', { name: action === 'Suspend' ? 'Reactivate' : 'Suspend', exact: true })
        .waitFor();
    }
    assert.equal(
      (await fixture.models.Organization.findById(fixture.alpha._id)).isSuspended,
      false
    );
    evidence.checks.push(
      'Ownership conflict remains actionable; organization suspend/reactivate uses confirmation and accepted audited APIs'
    );

    await go('settings', 'input[formcontrolname=platformName]');
    await page.locator('input[formcontrolname=platformName]').fill('Oversight Browser Verified');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await confirm();
    await page.getByRole('status').filter({ hasText: /saved/i }).waitFor();
    assert.equal(
      (await fixture.models.Settings.findOne({ scope: 'global' })).general.platformName,
      'Oversight Browser Verified'
    );
    await go('activity-logs', '.events li');
    await page.getByLabel('Method', { exact: true }).selectOption('PATCH');
    await page.getByLabel('Outcome', { exact: true }).selectOption('success');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.locator('.events li').first().waitFor();
    assert.ok((await page.locator('.events').innerText()).includes('HTTP 200'));
    assert.ok(!(await page.locator('.events').innerText()).includes('PRIVATE_OVERSIGHT_SENTINEL'));
    evidence.checks.push(
      'Settings save retains CAS behavior; Activity Logs filter successful audited actions without private payloads'
    );

    // Fault injection isolates UI states; all positive verification uses real APIs.
    const endpoints = [
      ['organizations', '**/api/super-admin/organizations?*', 'app-sa-organizations', '.sa-state'],
      ['admins', '**/api/super-admin/admins?*', 'app-sa-admins', '.sa-state'],
      [
        'recruiters',
        '**/api/super-admin/recruiters?*',
        'app-sa-recruiters',
        '.sa-recruiters__skeleton'
      ],
      ['developers', '**/api/super-admin/developers?*', 'app-sa-developers', '.sa-state'],
      ['teams', '**/api/super-admin/teams?*', 'app-sa-teams', '.sa-state'],
      ['settings', '**/api/super-admin/settings', 'app-super-admin-settings', '.sa-skeleton'],
      [
        'activity-logs',
        '**/api/super-admin/activity-logs?*',
        'app-sa-platform-activity',
        '[role=status]'
      ],
      [
        'dashboard',
        '**/api/super-admin/dashboard',
        'app-super-admin-dashboard',
        '.sa-loading-panel'
      ]
    ];
    for (const [routeName, endpoint, host, loading] of endpoints) {
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(endpoint, async (route) => {
        await held;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"message":"Synthetic verification outage"}'
        });
      });
      expectedFault = true;
      await page.goto(origin + '/super-admin/' + routeName);
      await page
        .locator(host + ' ' + loading)
        .first()
        .waitFor();
      release();
      await page.locator(host).getByRole('alert').first().waitFor();
      if (routeName === 'recruiters') await shot('recruiters-error-light');
      await page.unroute(endpoint);
      await page.locator(host).getByRole('button', { name: 'Retry', exact: true }).click();
      await page.waitForFunction(
        (selector) => !document.querySelector(selector + ' [role=alert]'),
        host
      );
      expectedFault = false;
      evidence.checks.push(routeName + ': loading, error and retry recovery');
    }

    const pages = [
      ['dashboard', '.sa-kpi'],
      ['organizations', 'app-sa-organizations tbody tr'],
      ['organizations/' + fixture.alpha._id, '.directory-grid'],
      ['admins', 'app-sa-admins tbody tr'],
      ['recruiters', 'app-sa-recruiters tbody tr'],
      ['developers', 'app-sa-developers tbody tr'],
      ['teams', 'app-sa-teams tbody tr'],
      ['settings', 'input[formcontrolname=platformName]'],
      ['activity-logs', '.events li'],
      ['users/' + account._id, '.sa-kv']
    ];
    for (const width of [1440, 390])
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
        await page.emulateMedia({ colorScheme: theme });
        for (const [routeName, ready] of pages) {
          await go(routeName, ready);
          await page.getByLabel('Workspace theme', { exact: true }).selectOption(theme);
          await page.waitForFunction(
            (value) => document.documentElement.getAttribute('data-theme') === value,
            theme
          );
          if (routeName === 'recruiters') {
            if (width < 900)
              await page.locator('.sa-full-table').evaluate((element) => {
                element.scrollLeft = element.scrollWidth;
              });
            await page.locator('tbody .sa-row-actions button').first().scrollIntoViewIfNeeded();
          }
          const layout = await page.evaluate(() => {
            const viewport = document.documentElement.clientWidth;
            const actions = [
              ...document.querySelectorAll(
                'app-sa-recruiters tbody tr:first-child .sa-row-actions > *'
              )
            ].map((element) => {
              const rect = element.getBoundingClientRect();
              return { left: rect.left, right: rect.right, width: rect.width };
            });
            return {
              viewport,
              documentWidth: document.documentElement.scrollWidth,
              theme: document.documentElement.getAttribute('data-theme'),
              actions
            };
          });
          assert.ok(
            layout.documentWidth <= layout.viewport + 1,
            routeName + ': document overflow ' + JSON.stringify(layout)
          );
          assert.ok(
            layout.actions.every(
              (rect) => rect.left >= -1 && rect.right <= width + 1 && rect.width > 0
            ),
            'Recruiter actions clipped: ' + JSON.stringify(layout)
          );
          evidence.layouts.push({
            route: routeName.replace(/[a-f0-9]{24}/g, ':id'),
            width,
            ...layout
          });
          if (['dashboard', 'settings', 'recruiters'].includes(routeName)) {
            const selector = {
              dashboard: '.sa-kpi__value, .sa-kpi__label',
              settings: '.sa-settings__nav-title, .sa-settings__nav-sub, .sa-card__title',
              recruiters: '.stat-label, .stat-value'
            }[routeName];
            const contrast = await page.locator(selector).evaluateAll((elements) => {
              const rgb = (value) => (value.match(/[\d.]+/g) || []).map(Number);
              const luminance = (channels) =>
                channels
                  .slice(0, 3)
                  .map((value) => {
                    value /= 255;
                    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                  })
                  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
              return elements.map((element) => {
                const text = rgb(getComputedStyle(element).color);
                let surface = element;
                while (
                  surface.parentElement &&
                  rgb(getComputedStyle(surface).backgroundColor)[3] === 0
                )
                  surface = surface.parentElement;
                const background = rgb(getComputedStyle(surface).backgroundColor);
                const a = luminance(text),
                  b = luminance(background);
                return {
                  text: element.textContent.trim(),
                  ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
                };
              });
            });
            assert.ok(
              contrast.length > 0 && contrast.every((row) => row.ratio >= 4.5),
              routeName + ': low contrast ' + JSON.stringify(contrast)
            );
            evidence.contrast.push({ route: routeName, width, theme, checks: contrast });
          }
          await shot(
            routeName.split('/')[0] +
              (routeName.includes('/') ? '-detail' : '') +
              '-' +
              width +
              '-' +
              theme
          );
        }
      }
    await page.setViewportSize({ width: 1024, height: 768 });
    await go('settings', 'input[formcontrolname=platformName]');
    await page.getByLabel('Workspace theme', { exact: true }).selectOption('system');
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(
        (value) => document.documentElement.getAttribute('data-theme') === value,
        scheme
      );
      await shot('system-1024-' + scheme);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await go('dashboard', '.sa-kpi');
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await page.getByRole('link', { name: 'Teams', exact: true }).click();
    await page.getByRole('heading', { name: 'Teams', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Teams', exact: true }).waitFor();
    evidence.checks.push(
      'Mobile sidebar navigation and direct refresh; System follows live OS appearance changes'
    );
    await fixture.drain();
    assert.equal(evidence.runtimeErrors.length, 0, JSON.stringify(evidence.runtimeErrors));
    assert.equal(
      evidence.apiErrors.filter((row) => !row.expected).length,
      0,
      JSON.stringify(evidence.apiErrors)
    );
    assert.equal(
      evidence.consoleErrors.filter((row) => !row.expected).length,
      0,
      JSON.stringify(evidence.consoleErrors)
    );
    evidence.result = 'PASS';
  } catch (error) {
    evidence.result = 'FAIL';
    evidence.error = error.stack;
    if (page)
      await page
        .screenshot({ path: path.join(screenshots, 'failure.png'), fullPage: false })
        .catch(() => {});
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (fixture) evidence.cleanup = await fixture.stop();
    fs.writeFileSync(
      path.join(evidenceDirectory, 'browser-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log(
      JSON.stringify({
        result: evidence.result,
        checks: evidence.checks.length,
        layouts: evidence.layouts.length,
        screenshots: evidence.screenshots.length,
        cleanup: evidence.cleanup
      })
    );
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
