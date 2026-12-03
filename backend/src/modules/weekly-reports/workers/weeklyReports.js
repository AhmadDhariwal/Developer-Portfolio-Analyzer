// Compatibility entry point for the existing dedicated Weekly Reports process.
require('dotenv').config();
const mongoose = require('mongoose');
const { startPlatformWorkers } = require('../../../core/workers/workerCatalog');
const { closeRedisCache, initRedisCache } = require('../../../core/cache/redisCacheService');
const {
  startSettingsSynchronization,
  stopSettingsSynchronization
} = require('../../super-admin/services/platformSettingsService');
let workers;
let shutdownPromise;

const stop = () => {
  if (shutdownPromise) return shutdownPromise;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  shutdownPromise = (async () => {
    try {
      await workers?.stop();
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
  await mongoose.connect(process.env.MONGODB_URI);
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
}
start().catch(async () => {
  console.error('Weekly Reports worker startup failed.');
  process.exitCode = 1;
  await shutdown();
});
