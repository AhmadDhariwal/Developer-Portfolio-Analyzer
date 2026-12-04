const { startWorkerRuntime } = require('./workerRuntime');

const flag = (name) =>
  ['1', 'true', 'yes', 'on'].includes(
    String(process.env[name] || '')
      .trim()
      .toLowerCase()
  );
const always = () => true;
const interval = (key, fallback, minimum) =>
  Math.max(minimum, Number.parseInt(process.env[key] || String(fallback), 10) || fallback);

const firstDate = async (model, filter, field) => {
  const row = await model
    .findOne(filter)
    .select(field)
    .sort({ [field]: 1 })
    .maxTimeMS(1200)
    .lean();
  return field.split('.').reduce((value, key) => value?.[key], row) || null;
};
const oldest = (dates) => dates.filter(Boolean).sort((a, b) => +a - +b)[0] || null;
async function deliveryDue(model, prefix = '') {
  const status = prefix + 'status';
  const next = prefix + 'nextAttemptAt';
  const lease = prefix ? prefix + 'leaseUntil' : next;
  const now = new Date();
  return oldest(
    await Promise.all([
      firstDate(model, { [status]: { $in: ['pending', 'retrying'] }, [next]: { $lte: now } }, next),
      firstDate(model, { [status]: 'processing', [lease]: { $lte: now } }, lease)
    ])
  );
}

function periodic(operation, intervalMs) {
  let timer;
  let active;
  return {
    start({ run }) {
      const tick = () => {
        if (active) return;
        active = Promise.resolve(run(operation))
          .catch(() => {
            console.warn('Scheduled delivery cycle failed.');
          })
          .finally(() => {
            active = null;
          });
      };
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
      tick();
    },
    stop() {
      clearInterval(timer);
      return active;
    }
  };
}

function workerCatalog({ mode = 'combined', legacyWeekly = false } = {}) {
  const bind = (key, name, load, start, stop, details = {}) => ({
    key,
    name,
    enabled: always,
    intervalMs: null,
    start: (control) => load()[start](control),
    stop: () => load()[stop](),
    ...details
  });
  const email = () => require('../messaging/emailRetryQueueService');
  const retention = () =>
    require('../../modules/notifications/services/notificationRetentionService');
  const integrations = () => require('../../modules/integrations/services/integrationSyncService');
  const courses = () => require('../../modules/courses/services/courseCatalogMaintenanceService');
  const weekly = () => require('../../modules/weekly-reports/services/weeklyReportService');
  const courseEnabled = () => process.env.COURSES_MAINTENANCE_ENABLED !== 'false';
  const emailInterval = interval('EMAIL_RETRY_INTERVAL_MS', 30000, 5000);
  return [
    bind(
      'emailRetryQueue',
      'Email Retry Queue Worker',
      email,
      'startEmailRetryWorker',
      'stopEmailRetryWorker',
      {
        intervalMs: emailInterval,
        start: (control) =>
          email().startEmailRetryWorker({ ...control, includeWeeklyDelivery: false }),
        due: async () =>
          oldest(
            await Promise.all([
              deliveryDue(require('../messaging/models/emailDeliveryJob')),
              ...(String(process.env.SUPPORT_INBOX_EMAIL || '').trim()
                ? [
                    deliveryDue(
                      require('../../modules/support/models/supportTicket'),
                      'emailDelivery.'
                    )
                  ]
                : [])
            ])
          )
      }
    ),
    bind('notificationRetention', 'Notification Retention Worker', retention, 'start', 'stop', {
      enabled: () => retention().configuration().workerEnabled,
      intervalMs: interval('NOTIFICATION_RETENTION_INTERVAL_MINUTES', 60, 1) * 60000,
      due: async () => {
        const Notification = require('../../modules/notifications/models/notification');
        const policy = retention().configuration();
        if (!policy.workerEnabled) return null;
        const now = Date.now();
        const dates = await Promise.all(
          [true, false].map(async (isRead) => {
            const age = (isRead ? policy.readDays : policy.unreadDays) * 86400000;
            const created = await firstDate(
              Notification,
              {
                isRead,
                security: false,
                createdAt: { $lte: new Date(now - age) }
              },
              'createdAt'
            );
            return created && new Date(+created + age);
          })
        );
        return oldest(dates);
      }
    }),
    bind(
      'integrationSync',
      'Integration Sync Worker',
      integrations,
      'startIntegrationSyncWorker',
      'stopIntegrationSyncWorker',
      {
        intervalMs: integrations().getIntegrationSyncWorkerStatus().intervalMs,
        due: async () => {
          const Connection = require('../../modules/integrations/models/integrationConnection');
          const row = await Connection.findOne(integrations().buildDueConnectionFilter())
            .select('nextSyncAt createdAt')
            .sort({ nextSyncAt: 1, createdAt: 1 })
            .maxTimeMS(1200)
            .lean();
          return row?.nextSyncAt || row?.createdAt || null;
        }
      }
    ),
    bind(
      'jobSourceSync',
      'Job Source Sync Worker',
      () => require('../../modules/jobs/services/jobSourceSyncService'),
      'startJobSourceSyncWorker',
      'stopJobSourceSyncWorker',
      { intervalMs: interval('JOB_SOURCE_SYNC_INTERVAL_MS', 14400000, 3600000) }
    ),
    bind(
      'newsIngestion',
      'News Ingestion Scheduler',
      () => require('../../modules/news/services/newsService'),
      'startNewsIngestionScheduler',
      'stopNewsIngestionScheduler',
      { enabled: () => process.env.NEWS_INGESTION_ENABLED !== 'false', intervalMs: 60000 }
    ),
    bind(
      'courseCatalogMaintenance',
      'Course Catalog Maintenance',
      courses,
      'startMaintenance',
      'stopMaintenance',
      { enabled: courseEnabled, intervalMs: 3600000 }
    ),
    bind(
      'courseGapDiscovery',
      'Course Catalog Gap Discovery',
      courses,
      'startDiscovery',
      'stopDiscovery',
      {
        enabled: () => courseEnabled() && process.env.COURSES_GAP_DISCOVERY_ENABLED !== 'false',
        intervalMs: 60000
      }
    ),
    bind(
      'weeklyReport',
      'Weekly Report Scheduler',
      weekly,
      'startWeeklyReportScheduler',
      'stopWeeklyReportScheduler',
      {
        enabled: () =>
          process.env.NODE_ENV !== 'test' &&
          flag('WEEKLY_REPORT_SCHEDULER_ENABLED') &&
          (mode !== 'combined' || process.env.WEEKLY_REPORT_PROCESS_ROLE !== 'api'),
        start: (control) =>
          weekly().startWeeklyReportScheduler({
            ...control,
            catchup: true,
            startupCatchup: legacyWeekly
          })
      }
    ),
    {
      key: 'weeklyReportDelivery',
      name: 'Weekly Report Email Delivery',
      enabled: always,
      intervalMs: emailInterval,
      due: () =>
        deliveryDue(require('../../modules/weekly-reports/models/weeklyReport'), 'emailDelivery.'),
      ...periodic(() => {
        weekly(); // Registers the existing sender on the delivery service.
        return require('../../modules/weekly-reports/services/weeklyReportDeliveryService').processDue();
      }, emailInterval)
    },
    bind(
      'interviewQuestionIngestion',
      'Interview Question Ingestion',
      () => require('../../modules/interview-prep/services/interviewQuestionIngestionService'),
      'startInterviewQuestionIngestionScheduler',
      'stopInterviewQuestionIngestionScheduler'
    ),
    bind(
      'interviewQuestionMaintenance',
      'Interview Question Maintenance',
      () => require('../../modules/interview-prep/services/interviewQuestionMaintenanceService'),
      'startInterviewQuestionMaintenanceScheduler',
      'stopInterviewQuestionMaintenanceScheduler'
    )
  ];
}

function selectWorkers(catalog, tasks = process.env.WORKER_TASKS) {
  if (!tasks) return catalog;
  const keys = [...new Set(tasks.split(',').map((name) => name.trim()))];
  if (keys.some((key) => !catalog.some((spec) => spec.key === key))) {
    throw Error('WORKER_TASKS contains an unknown worker key.');
  }
  return catalog.filter((spec) => keys.includes(spec.key));
}

const startPlatformWorkers = (settings, tasks) =>
  startWorkerRuntime(selectWorkers(workerCatalog(settings), tasks));

module.exports = { startPlatformWorkers, workerCatalog, selectWorkers };
