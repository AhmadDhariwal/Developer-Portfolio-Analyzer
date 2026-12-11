// Compatibility entry point for the existing dedicated Weekly Reports process.
const path = require('node:path');
require('dotenv').config({
  path: path.resolve(__dirname, '../../../../.env'),
  quiet: true
});
const mongoose = require('mongoose');
const {
  resolveMongoUri,
  sanitizeMongoErrorMessage
} = require('../../../core/config/mongoUriConfig');
const {
  parseWorkerMetricsConfig,
  startWorkerMetricsServer
} = require('../../../core/observability/workerMetricsServer');
const { startPlatformWorkers } = require('../../../core/workers/workerCatalog');
const { closeRedisCache, initRedisCache } = require('../../../core/cache/redisCacheService');
const {
  startSettingsSynchronization,
  stopSettingsSynchronization
} = require('../../super-admin/services/platformSettingsService');
let workers;
let workerMetrics;
let shutdownPromise;

const stop = () => {
  if (shutdownPromise) return shutdownPromise;
  const deadline = setTimeout(() => {
    workerMetrics?.closeAllConnections();
    process.exit(1);
  }, 15000);
  deadline.unref();
  shutdownPromise = (async () => {
    try {
      const results = await Promise.allSettled([workerMetrics?.stop(), workers?.stop()]);
      if (results.some((result) => result.status === 'rejected')) {
        throw Error('Weekly Reports worker drain failed.');
      }
    } finally {
      stopSettingsSynchronization();
      await closeRedisCache();
      await mongoose.disconnect();
      clearTimeout(deadline);
    }
  })();
  return shutdownPromise;
};
const shutdown = () =>
  stop().catch(() => {
    console.error('Weekly Reports worker shutdown failed.');
    process.exitCode = 1;
  });
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

async function start() {
  if (
    !['true', '1', 'yes', 'on'].includes(
      String(process.env.WEEKLY_REPORT_SCHEDULER_ENABLED).trim().toLowerCase()
    )
  ) {
    throw Error('Enable WEEKLY_REPORT_SCHEDULER_ENABLED explicitly for the dedicated worker.');
  }
  parseWorkerMetricsConfig(process.env);
  const { uri, legacyFallback } = resolveMongoUri(process.env);
  if (legacyFallback) {
    console.warn(
      '[config] MONGO_URI is deprecated; set MONGODB_URI as the canonical database variable.'
    );
  }
  await mongoose.connect(uri);
  if (shutdownPromise) return mongoose.disconnect();
  await require('../models/weeklyReportCoordination').init();
  await require('../models/weeklyReportRevision').init();
  await initRedisCache({ silent: true });
  if (shutdownPromise) {
    await closeRedisCache();
    return mongoose.disconnect();
  }
  await startSettingsSynchronization();
  if (shutdownPromise) {
    stopSettingsSynchronization();
    return mongoose.disconnect();
  }
  workers = startPlatformWorkers(
    { mode: 'worker', legacyWeekly: true },
    'weeklyReport,weeklyReportDelivery'
  );
  await workers.ready;
  if (shutdownPromise) return;
  workerMetrics = await startWorkerMetricsServer({ mode: 'worker' });
  if (shutdownPromise) {
    await workerMetrics?.stop();
  }
}
start().catch(async (error) => {
  console.error('Weekly Reports worker startup failed:', sanitizeMongoErrorMessage(error));
  process.exitCode = 1;
  await shutdown();
});
