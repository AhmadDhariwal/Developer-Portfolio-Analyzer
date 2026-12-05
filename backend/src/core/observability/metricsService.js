const client = require('prom-client');
const logger = require('./logger');
const { routeLabel, methodLabel, statusLabel } = require('./metricRoute');
const authorizeMetricsScrape = require('./metricsScrapeAccess');

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'dpa_' });

const httpRequestDurationMs = new client.Histogram({
  name: 'dpa_http_request_duration_ms',
  help: 'HTTP request duration in ms',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [25, 50, 100, 250, 500, 1000, 2000, 5000]
});

const httpRequestsTotal = new client.Counter({
  name: 'dpa_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status_code']
});

const httpErrorsTotal = new client.Counter({
  name: 'dpa_http_errors_total',
  help: 'Total HTTP error responses',
  labelNames: ['method', 'route', 'status_code']
});

registry.registerMetric(httpRequestDurationMs);
registry.registerMetric(httpRequestsTotal);
registry.registerMetric(httpErrorsTotal);

const windowSeconds = 60;
const alertWindow = Array.from({ length: windowSeconds }, () => ({
  second: -1,
  requests: 0,
  errors: 0
}));
let lastRateCheck = -1;
let lastRateAlert = -windowSeconds;
let lastLatencyAlert = -windowSeconds;

const evaluateAlerts = ({ method, route, statusCode, durationMs }) => {
  const second = Math.floor(performance.now() / 1000);
  const bucket = alertWindow[second % windowSeconds];
  if (bucket.second !== second) {
    bucket.second = second;
    bucket.requests = 0;
    bucket.errors = 0;
  }
  bucket.requests++;
  if (statusCode >= 500 && statusCode <= 599) bucket.errors++;

  const latencyThreshold = Number(process.env.METRICS_ALERT_LATENCY_MS || 1800);
  const errorRateThreshold = Number(process.env.METRICS_ALERT_ERROR_RATE || 0.2);

  if (durationMs >= latencyThreshold && second - lastLatencyAlert >= windowSeconds) {
    lastLatencyAlert = second;
    logger.warn('latency alert threshold breached', {
      alertType: 'latency',
      method,
      route,
      statusCode,
      durationMs,
      thresholdMs: latencyThreshold
    });
  }

  if (second === lastRateCheck || second - lastRateAlert < windowSeconds) return;
  lastRateCheck = second;
  let sampleSize = 0;
  let errors = 0;
  for (const sample of alertWindow) {
    if (sample.second >= 0 && second - sample.second < windowSeconds) {
      sampleSize += sample.requests;
      errors += sample.errors;
    }
  }
  if (sampleSize < 10) return;
  const errorRate = errors / sampleSize;

  if (errorRate >= errorRateThreshold) {
    lastRateAlert = second;
    logger.error('error-rate alert threshold breached', {
      alertType: 'error_rate',
      sampleSize,
      errors,
      errorRate: Number(errorRate.toFixed(3)),
      threshold: errorRateThreshold
    });
  }
};

const metricsMiddleware = (req, res, next) => {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const end = process.hrtime.bigint();
    const durationMs = Number(end - start) / 1_000_000;
    const method = methodLabel(req.method);
    const route = routeLabel(req);
    const statusCode = statusLabel(res.statusCode);

    const labels = { method, route, status_code: statusCode };
    httpRequestDurationMs.observe(labels, durationMs);
    httpRequestsTotal.inc(labels, 1);

    if (res.statusCode >= 500 && res.statusCode <= 599) {
      httpErrorsTotal.inc(labels, 1);
    }

    evaluateAlerts({ method, route, statusCode: res.statusCode, durationMs });
  });

  next();
};

const metricsHandler = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!authorizeMetricsScrape(req)) return res.status(404).end();
  res.set('Content-Type', registry.contentType);
  res.end(await registry.metrics());
};

module.exports = {
  metricsMiddleware,
  metricsHandler,
  registry,
  httpRequestDurationMs,
  httpRequestsTotal,
  httpErrorsTotal
};
