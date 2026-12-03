const fs = require('node:fs');
const path = require('node:path');
const { startBrowser } = require('../tests/fixtures/disposableBrowser');

function compiledAssets(output) {
  const root = path.resolve(output);
  const browserRoot = path.join(root, 'browser');
  const index = fs.readFileSync(path.join(browserRoot, 'index.html'), 'utf8');
  const initial = new Set(
    [...index.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((match) => match[1])
  );
  const stats = JSON.parse(fs.readFileSync(path.join(root, 'stats.json'), 'utf8'));
  const chunks = fs
    .readdirSync(browserRoot)
    .filter((name) => /\.(?:js|css)$/.test(name))
    .map((name) => ({
      name,
      initial: initial.has(name),
      rawBytes: fs.statSync(path.join(browserRoot, name)).size,
      entryPoint:
        Object.entries(stats.outputs || {})
          .find(([file]) => path.basename(file) === name)?.[1]
          .entryPoint?.replace(/\\/g, '/') || null
    }));
  return {
    browserRoot,
    chunks,
    initialRawBytes: chunks
      .filter((item) => item.initial)
      .reduce((sum, item) => sum + item.rawBytes, 0)
  };
}

async function collectBrowserBaseline(base, identities) {
  const browser = await startBrowser();
  const routes = {};
  let cleanup;
  try {
    for (const [role, pathName] of Object.entries({
      developer: '/app/dashboard',
      recruiter: '/app/recruiter',
      admin: '/app/admin/dashboard',
      super_admin: '/super-admin/dashboard'
    })) {
      const actor = identities[role];
      const page = await browser.page({
        init: `localStorage.setItem('token', ${JSON.stringify(actor.token)});
          localStorage.setItem('user', ${JSON.stringify(JSON.stringify(actor.user))});`
      });
      const statuses = new Map();
      const onResponse = ({ response }, session) => {
        if (session !== page.sessionId || !response.url.startsWith(base + '/')) return;
        const url = new URL(response.url);
        statuses.set(url.pathname, response.status);
      };
      browser.on('Network.responseReceived', onResponse);
      try {
        await page.navigate(base + pathName);
        await page.wait(
          "document.readyState === 'complete' && document.querySelector('app-root')?.children.length > 0",
          role
        );
        const timeline = await page.evaluate(String.raw`new Promise((resolve) => {
          const start = performance.now();
          const sample = () => {
            if (performance.now() - start < 6000 && performance.getEntriesByType('resource').some(x => x.responseEnd === 0))
              return setTimeout(sample, 200);
            const relative = (x) => new URL(x, location.origin).pathname;
            const clean = (entry) => ({
              pathname: relative(entry.name).replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id'),
              initiator: entry.initiatorType,
              startMs: Math.round(entry.startTime),
              endMs: Math.round(entry.responseEnd),
              durationMs: Math.round(entry.duration),
              transferBytes: entry.transferSize
            });
            resolve({
              finalPath: location.pathname,
              api: performance.getEntriesByType('resource').filter(e => e.name.startsWith(location.origin + '/api/')).map(clean),
              assets: performance.getEntriesByType('resource').filter(e => e.name.startsWith(location.origin + '/') && /\.(js|css)$/.test(new URL(e.name).pathname)).map(clean),
              navigation: performance.getEntriesByType('navigation').map(e => ({
                domContentLoadedMs: Math.round(e.domContentLoadedEventEnd),
                loadEventMs: Math.round(e.loadEventEnd),
                transferBytes: e.transferSize
              }))
            });
          };
          setTimeout(sample, 3500);
        })`);
        for (const entry of timeline.api) entry.status = statuses.get(entry.pathname) ?? null;
        routes[role] = { requestedPath: pathName, ...timeline };
      } finally {
        await page.close();
      }
    }
  } finally {
    cleanup = await browser.stop();
  }
  return { routes, cleanup };
}

module.exports = { compiledAssets, collectBrowserBaseline };
