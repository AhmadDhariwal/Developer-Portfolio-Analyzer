const http = require('node:http');
const { registry } = require('./metricsService');
const authorizeMetricsScrape = require('./metricsScrapeAccess');
require('../ai/aiUsageLedger');

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
let activeServer = null;

function parseWorkerMetricsConfig(env = process.env) {
  const rawPort =
    typeof env?.WORKER_METRICS_PORT === 'string'
      ? env.WORKER_METRICS_PORT
      : env?.WORKER_METRICS_PORT !== undefined && env?.WORKER_METRICS_PORT !== null
        ? String(env.WORKER_METRICS_PORT)
        : '';
  const rawHost = typeof env?.WORKER_METRICS_HOST === 'string' ? env.WORKER_METRICS_HOST : '';

  if (CONTROL_CHARS.test(rawPort) || CONTROL_CHARS.test(rawHost)) {
    throw new Error('Worker metrics configuration contains invalid control characters.');
  }

  const host = rawHost.trim() || '127.0.0.1';
  if (/\s|[/?#]|:=|:\/\//.test(host) || host.includes('://')) {
    throw new Error('WORKER_METRICS_HOST must be a valid bind hostname or IP address.');
  }

  const trimmedPort = rawPort.trim();
  if (!trimmedPort) {
    return { enabled: false, host, port: null };
  }

  if (!/^\d+$/.test(trimmedPort)) {
    throw new Error('WORKER_METRICS_PORT must be an integer between 0 and 65535.');
  }

  const port = Number(trimmedPort);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('WORKER_METRICS_PORT must be an integer between 0 and 65535.');
  }

  return { enabled: true, host, port };
}

function writeEmpty(res, statusCode) {
  res.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end();
}

async function startWorkerMetricsServer({ env = process.env, mode = 'worker' } = {}) {
  if (mode !== 'worker') return null;
  const config = parseWorkerMetricsConfig(env);
  if (!config.enabled) return null;
  if (activeServer) {
    throw new Error('Worker metrics listener is already active in this process.');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = String(req.method || '').toUpperCase();
      const rawUrl = String(req.url || '');
      const qIndex = rawUrl.indexOf('?');
      const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
      if ((method !== 'GET' && method !== 'HEAD') || pathname !== '/metrics') {
        return writeEmpty(res, 404);
      }
      if (!authorizeMetricsScrape(req)) {
        return writeEmpty(res, 404);
      }
      const payload = await registry.metrics();
      res.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Type': registry.contentType,
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(method === 'HEAD' ? undefined : payload);
    } catch {
      if (!res.headersSent) writeEmpty(res, 500);
      else res.end();
    }
  });

  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;

  activeServer = server;
  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(config.port, config.host);
    });
  } catch (error) {
    if (activeServer === server) activeServer = null;
    try {
      server.close();
    } catch {
      /* ignore close errors after failed listen */
    }
    throw error;
  }

  const address = server.address();
  const boundHost = address && typeof address === 'object' ? address.address : config.host;
  const boundPort = address && typeof address === 'object' ? address.port : config.port;
  let stopPromise;

  return {
    host: boundHost,
    port: boundPort,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = new Promise((resolve, reject) => {
        server.closeIdleConnections?.();
        server.close((error) => {
          if (activeServer === server) activeServer = null;
          if (error) reject(error);
          else resolve();
        });
      });
      return stopPromise;
    },
    closeAllConnections() {
      if (activeServer === server) activeServer = null;
      server.closeAllConnections?.();
    }
  };
}

module.exports = {
  parseWorkerMetricsConfig,
  startWorkerMetricsServer
};
