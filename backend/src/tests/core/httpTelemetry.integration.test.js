const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const express = require('express');
const {
  metricsHandler,
  metricsMiddleware,
  httpRequestDurationMs,
  httpRequestsTotal,
  httpErrorsTotal
} = require('../../core/observability/metricsService');
const { mountMetricsRouter, mountMetricsChild } = require('../../core/observability/metricRoute');

test('HTTP telemetry uses bounded route templates and a restricted scrape boundary', async (t) => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    METRICS_SCRAPE_TOKEN: process.env.METRICS_SCRAPE_TOKEN
  };
  const app = express();
  app.get('/metrics', metricsHandler);
  app.use(metricsMiddleware);
  const admin = express.Router();
  admin.get('/overview', (_req, res) => res.sendStatus(200));
  mountMetricsRouter(app, '/api/admin', admin);
  const consoleRoutes = express.Router();
  consoleRoutes.get('/overview', (_req, res) => res.sendStatus(503));
  mountMetricsRouter(app, '/api/admin-console', consoleRoutes);
  const recruiter = express.Router();
  const jobs = express.Router();
  jobs.get('/:id/applications/:applicationId', (_req, res) => res.sendStatus(404));
  mountMetricsChild(recruiter, '/api/recruiter-hub', '/jobs', jobs);
  mountMetricsRouter(app, '/api/recruiter-hub', recruiter);
  const dynamic = express.Router();
  dynamic.get('/results', (_req, res) => res.sendStatus(200));
  app.use('/dynamic/:key', dynamic);
  app.get(['/array-a', '/array-b'], (_req, res) => res.sendStatus(200));
  mountMetricsRouter(
    app,
    '/api/guarded',
    express.Router().use((_req, res) => res.sendStatus(403))
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, options) => {
    const response = await fetch(url + path, options);
    return {
      status: response.status,
      text: await response.text(),
      cache: response.headers.get('cache-control')
    };
  };
  delete process.env.METRICS_SCRAPE_TOKEN;
  process.env.NODE_ENV = 'production';
  assert.equal((await request('/metrics')).status, 404);
  assert.equal(
    (await request('/metrics', { headers: { 'X-Forwarded-For': '127.0.0.1' } })).status,
    404
  );
  process.env.NODE_ENV = 'development';
  assert.equal((await request('/metrics')).status, 200);
  assert.equal(
    (await request('/metrics', { headers: { Forwarded: 'for=127.0.0.1' } })).status,
    404
  );

  assert.equal(
    (await request('/API/Admin/overview?credential=sensitive-label-marker')).status,
    200
  );
  assert.equal((await request('/api/admin-console/overview')).status, 503);
  for (let index = 0; index < 24; index++) {
    assert.equal(
      (
        await request(
          '/api/recruiter-hub/jobs/job-marker-' + index + '/applications/app-marker-' + index
        )
      ).status,
      404
    );
    assert.equal((await request('/unknown/private-marker-' + index)).status, 404);
  }
  assert.equal((await request('/dynamic/private-marker/results')).status, 200);
  assert.equal((await request('/array-a')).status, 200);
  assert.equal((await request('/api/guarded/private-marker')).status, 403);
  await request('/unknown/method', { method: 'PROPFIND' });

  const bearer = randomBytes(32).toString('hex');
  process.env.METRICS_SCRAPE_TOKEN = bearer;
  process.env.NODE_ENV = 'production';
  assert.equal((await request('/metrics?token=' + bearer)).status, 404);
  assert.equal(
    (
      await request('/metrics', {
        headers: { Authorization: 'Bearer ' + randomBytes(32).toString('hex') }
      })
    ).status,
    404
  );
  const scrape = await request('/metrics', { headers: { Authorization: 'Bearer ' + bearer } });
  assert.equal(scrape.status, 200);
  assert.equal(scrape.cache, 'no-store');
  for (const secret of [
    'sensitive-label-marker',
    'private-marker',
    'job-marker',
    'app-marker',
    bearer
  ])
    assert.ok(!scrape.text.includes(secret));
  assert.ok(!scrape.text.includes('route="/metrics"'));

  const totals = (await httpRequestsTotal.get()).values;
  const allRoutes = [...new Set(totals.map(({ labels }) => labels.route))].sort();
  assert.deepEqual(allRoutes, [
    '/api/admin-console/overview',
    '/api/admin/overview',
    '/api/recruiter-hub/jobs/:id/applications/:applicationId',
    'unmatched'
  ]);
  const pick = (values, route, method, status) =>
    values.find(
      ({ labels }) =>
        labels.route === route && labels.method === method && labels.status_code === status
    )?.value;
  const application = '/api/recruiter-hub/jobs/:id/applications/:applicationId';
  assert.equal(pick(totals, application, 'GET', '404'), 24);
  assert.equal(pick(totals, 'unmatched', 'GET', '404'), 24);
  assert.equal(pick(totals, 'unmatched', 'OTHER', '404'), 1);
  assert.equal(
    pick((await httpErrorsTotal.get()).values, '/api/admin-console/overview', 'GET', '503'),
    1
  );
  const histogram = (await httpRequestDurationMs.get()).values;
  assert.equal(
    pick(
      histogram.filter((item) => item.metricName.endsWith('_count')),
      application,
      'GET',
      '404'
    ),
    24
  );
  assert.throws(() => mountMetricsRouter(app, '/dynamic/:tenant', dynamic), /literal paths/);
});
