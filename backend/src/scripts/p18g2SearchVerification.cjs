'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const SEARCH = 'document.querySelector(\'[aria-label="Search workspace"]\')';
const OPTIONS = 'document.querySelectorAll(\'#workspace-search-results [role="option"]\')';

async function verifyNavbarSearch({
  browser,
  page,
  snapshot,
  signIn,
  logout,
  navigateToLogin,
  emails,
  variant
}) {
  const paused = [];
  const consoleErrors = [];
  browser.on('Fetch.requestPaused', (event, sessionId) => {
    if (sessionId === page.sessionId) paused.push(event);
  });
  browser.on('Runtime.consoleAPICalled', (event, sessionId) => {
    if (sessionId === page.sessionId && event.type === 'error') {
      consoleErrors.push(event.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
  });
  await page.command('Fetch.enable', {
    patterns: [{ urlPattern: 'https://api.github.com/users/*/repos?*' }]
  });

  const visible = `Boolean(${SEARCH}?.checkVisibility())`;
  const labels = `Array.from(${OPTIONS}).filter(option => option.checkVisibility()).map(option => option.innerText)`;
  const search = async (expectedCount) => {
    await page.wait(visible, 'visible workspace search');
    await page.evaluate(`(() => {
      const input = ${SEARCH};
      input.focus();
      input.value = 'isolation';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const deadline = Date.now() + 5000;
    while (paused.length < expectedCount && Date.now() < deadline) await delay(20);
    assert.equal(
      paused.length,
      expectedCount,
      'Expected exactly one deferred repo request per session'
    );
    const request = paused[expectedCount - 1];
    assert.equal(request.request.method, 'GET');
    return request;
  };
  const deliver = (request, name) =>
    page.command('Fetch.fulfillRequest', {
      requestId: request.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: '*' }
      ],
      body: Buffer.from(
        JSON.stringify([{ name, html_url: 'https://github.com/fixture/' + name }])
      ).toString('base64')
    });
  const assertOnly = async (name) => {
    await page.wait(`${labels}.some(label => label.includes(${JSON.stringify(name)}))`, name);
    const result = await page.evaluate(labels);
    assert.equal(result.length, 1);
    assert.ok(result[0].includes(name));
  };
  const assertCleared = () =>
    page.wait(
      `!${SEARCH} || (${SEARCH}.value === '' && ${OPTIONS}.length === 0)`,
      'search state cleared'
    );

  await navigateToLogin();
  const documentStart = await page.evaluate('performance.timeOrigin');
  await signIn(emails[0], '/app/dashboard');
  await page.wait(visible, 'initial workspace search');
  assert.ok(!snapshot().external.some((request) => request.url.includes('api.github.com')));
  assert.equal(paused.length, 0);

  const firstLabel = 'isolation-' + variant + '-first';
  const secondLabel = 'isolation-' + variant + '-second';
  const first = await search(1);
  await delay(350);
  assert.deepEqual(await page.evaluate(labels), []);
  await deliver(first, firstLabel);
  await assertOnly(firstLabel);
  await logout();
  await assertCleared();

  await signIn(emails[0], '/app/dashboard');
  await assertCleared();
  const obsolete = await search(2);
  await logout();
  await signIn(emails[1], '/app/dashboard');
  await assertCleared();
  const current = await search(3);
  assert.notEqual(
    current.request.url,
    obsolete.request.url,
    'Expected two distinct fixture handles'
  );
  await deliver(current, secondLabel);
  await assertOnly(secondLabel);
  let obsoleteDelivery = 'fulfilled';
  try {
    await deliver(obsolete, firstLabel);
  } catch (error) {
    assert.match(error.message, /Invalid InterceptionId|Invalid requestId|not found/i);
    obsoleteDelivery = 'cancelled';
  }
  await delay(350);
  await assertOnly(secondLabel);
  await logout();
  await assertCleared();
  assert.equal(await page.evaluate('performance.timeOrigin'), documentStart);
  assert.deepEqual(snapshot().pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  return {
    type: 'navbar_delayed_search_and_account_isolation',
    variant,
    obsoleteDelivery,
    passed: true
  };
}

module.exports = { verifyNavbarSearch };
