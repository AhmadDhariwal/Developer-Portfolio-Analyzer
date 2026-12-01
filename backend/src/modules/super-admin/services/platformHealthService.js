const mongoose = require('mongoose');
const EmailDeliveryJob = require('../../../core/messaging/models/emailDeliveryJob');
const aiProviderManager = require('../../../core/ai/aiProviderManager');
const b2ObjectStorage = require('../../../core/storage/b2ObjectStorageService');
const {
  isRedisCacheEnabled,
  pingRedisCache
} = require('../../../core/cache/redisCacheService');
const {
  getSettings,
  getSettingsSyncStatus
} = require('./platformSettingsService');
const { getMetricRegistrySnapshot } = require('./superAdminAnalyticsService');

const { getStatus: getNotificationRetentionStatus } = require('../../notifications/services/notificationRetentionService');
const { getEmailRetryWorkerStatus } = require('../../../core/messaging/emailRetryQueueService');
const { getIntegrationSyncWorkerStatus } = require('../../integrations/services/integrationSyncService');
const { getJobSourceSyncWorkerStatus } = require('../../jobs/services/jobSourceSyncService');
const { getNewsIngestionSchedulerStatus } = require('../../news/services/newsService');
const { getStatus: getCourseCatalogStatus } = require('../../courses/services/courseCatalogMaintenanceService');
const { getWeeklyReportSchedulerStatus } = require('../../weekly-reports/services/weeklyReportService');
const { getInterviewQuestionIngestionStatus } = require('../../interview-prep/services/interviewQuestionIngestionService');
const { getInterviewQuestionMaintenanceStatus } = require('../../interview-prep/services/interviewQuestionMaintenanceService');

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error('Check timed out'), { code: 'ETIMEDOUT' })), ms)
    )
  ]);

const checkDatabaseHealth = async () => {
  const readyState = mongoose.connection.readyState;
  if (readyState !== 1 || !mongoose.connection.db) {
    return {
      status: 'unavailable',
      readyState,
      latencyMs: null,
      detail: 'MongoDB connection is not active.'
    };
  }

  const startedAt = Date.now();
  try {
    await withTimeout(mongoose.connection.db.admin().command({ ping: 1 }), 1500);
    const latencyMs = Date.now() - startedAt;
    return {
      status: latencyMs > 1000 ? 'degraded' : 'healthy',
      readyState,
      latencyMs,
      detail: latencyMs > 1000 ? 'MongoDB ping exceeded 1000 ms.' : 'MongoDB ping succeeded.'
    };
  } catch {
    return {
      status: 'unavailable',
      readyState,
      latencyMs: Date.now() - startedAt,
      detail: 'MongoDB ping failed or timed out.'
    };
  }
};

const checkCacheHealth = async () => {
  const configured = Boolean(String(process.env.REDIS_URL || '').trim());
  const enabled = isRedisCacheEnabled();

  if (!configured && !enabled) {
    return {
      status: 'unconfigured',
      configured: false,
      enabled: false,
      latencyMs: null,
      detail: 'REDIS_URL is not configured; using bounded in-process memory fallback.'
    };
  }

  if (!enabled) {
    return {
      status: 'unavailable',
      configured,
      enabled: false,
      latencyMs: null,
      detail: 'Configured Redis cache is currently disconnected.'
    };
  }

  const startedAt = Date.now();
  const pong = await withTimeout(pingRedisCache(), 1000).catch(() => null);
  const latencyMs = Date.now() - startedAt;
  if (pong === 'PONG') {
    return {
      status: 'healthy',
      configured,
      enabled: true,
      latencyMs,
      detail: 'Redis ping responded PONG.'
    };
  }

  return {
    status: 'degraded',
    configured,
    enabled: false,
    latencyMs,
    detail: 'Redis client connected but did not respond to ping.'
  };
};

const checkIntegrationsHealth = async (settings, dbHealthy) => {
  const items = [];

  try {
    const aiStatus = aiProviderManager.getStatus();
    for (const provider of aiStatus.providers || []) {
      const stats = provider.health || {};
      let status = 'unverified';
      let detail = 'Configured; no verified requests recorded yet.';
      const configured = provider.disabledReason !== 'missing_key' && provider.disabledReason !== 'missing_model';

      if (!configured) {
        status = 'unconfigured';
        detail =
          provider.disabledReason === 'missing_model'
            ? 'Model configuration missing.'
            : 'API key not configured.';
      } else if (provider.disabledReason === 'key_mismatch') {
        status = 'unavailable';
        detail = 'Configured API key format does not match provider requirements.';
      } else if (Number(stats.cooldownRemainingMs || 0) > 0) {
        status = 'degraded';
        detail = `Provider in cooldown after recent failure (${Math.ceil(stats.cooldownRemainingMs / 1000)}s remaining).`;
      } else if (
        stats.failures > 0 &&
        (!stats.lastSuccessfulAt ||
          (stats.lastFailureAt &&
            new Date(stats.lastFailureAt).getTime() >= new Date(stats.lastSuccessfulAt).getTime()))
      ) {
        status = 'degraded';
        detail = 'Most recent provider attempt failed.';
      } else if (stats.lastSuccessfulAt) {
        status = 'healthy';
        detail = 'Verified by successful request in current runtime.';
      }

      items.push({
        key: `ai:${provider.provider}`,
        category: 'ai',
        name: `${provider.label}${provider.preferred ? ' (Primary)' : ''}`,
        configured,
        enabled: Boolean(provider.enabled),
        status,
        lastVerifiedAt: stats.lastSuccessfulAt || null,
        detail
      });
    }
  } catch {
    items.push({
      key: 'ai:manager',
      category: 'ai',
      name: 'AI Providers',
      configured: false,
      enabled: false,
      status: 'unavailable',
      lastVerifiedAt: null,
      detail: 'Unable to read AI provider status.'
    });
  }

  const secretStatus = settings?.secretStatus || {};
  const integrationSpecs = [
    {
      key: 'github',
      name: 'GitHub Integration',
      enabled: settings?.integrations?.github?.enabled !== false,
      hasSecret: secretStatus.githubApiKey === 'configured'
    },
    {
      key: 'news',
      name: 'News Feed Integration',
      enabled: settings?.integrations?.news?.enabled !== false,
      hasSecret: secretStatus.newsApiKey === 'configured'
    },
    {
      key: 'jobs',
      name: 'Job Source Integration',
      enabled: settings?.integrations?.jobs?.enabled !== false,
      hasSecret: secretStatus.jobsApiKey === 'configured'
    }
  ];

  for (const spec of integrationSpecs) {
    let status = 'unverified';
    let detail = 'Configured in settings; live upstream probe is not triggered by health check.';
    if (!spec.enabled) {
      status = 'unconfigured';
      detail = 'Disabled in platform settings.';
    } else if (!spec.hasSecret) {
      status = 'unconfigured';
      detail = 'Platform API credential not configured.';
    }
    items.push({
      key: `integration:${spec.key}`,
      category: 'integration',
      name: spec.name,
      configured: spec.hasSecret,
      enabled: spec.enabled,
      status,
      lastVerifiedAt: null,
      detail
    });
  }

  try {
    const storageConfig = b2ObjectStorage.configuration();
    const isB2 = storageConfig.driver === 'b2';
    items.push({
      key: 'storage',
      category: 'storage',
      name: isB2 ? 'Object Storage (Backblaze B2)' : 'Object Storage (Filesystem)',
      configured: true,
      enabled: true,
      status: isB2 ? 'unverified' : 'healthy',
      lastVerifiedAt: null,
      detail: isB2
        ? 'Backblaze B2 configured; bucket connectivity is not probed on passive read.'
        : 'Local filesystem storage driver is active.'
    });
  } catch {
    items.push({
      key: 'storage',
      category: 'storage',
      name: 'Object Storage',
      configured: false,
      enabled: false,
      status: 'unavailable',
      lastVerifiedAt: null,
      detail: 'Storage configuration is invalid or incomplete.'
    });
  }

  const hasSendGrid = Boolean(
    String(process.env.SENDGRID_API_KEY || '').trim() &&
      String(process.env.SENDGRID_FROM_EMAIL || '').trim()
  );
  const hasSmtp = Boolean(
    String(process.env.SMTP_HOST || '').trim() &&
      String(process.env.SMTP_PORT || '').trim() &&
      String(process.env.SMTP_USER || '').trim() &&
      String(process.env.SMTP_PASS || '').trim() &&
      String(process.env.SMTP_FROM_EMAIL || '').trim()
  );
  const emailConfigured = hasSendGrid || hasSmtp;
  let emailStatus = emailConfigured ? 'unverified' : 'unconfigured';
  let emailDetail = emailConfigured
    ? `${hasSendGrid ? 'SendGrid' : 'SMTP'} transport configured; live handshake not run.`
    : 'No SendGrid or SMTP credentials configured.';

  if (emailConfigured && dbHealthy) {
    const failedCount = await EmailDeliveryJob.countDocuments({ status: 'failed' }).catch(() => 0);
    if (failedCount > 0) {
      emailStatus = 'degraded';
      emailDetail = `${failedCount} failed email delivery job(s) recorded in queue.`;
    }
  }

  items.push({
    key: 'email',
    category: 'messaging',
    name: 'Email & Notification Delivery',
    configured: emailConfigured,
    enabled: emailConfigured,
    status: emailStatus,
    lastVerifiedAt: null,
    detail: emailDetail
  });

  return items;
};

const checkWorkersHealth = () => {
  const safeCall = (fn) => {
    try {
      return fn();
    } catch {
      return { running: false, enabled: false };
    }
  };

  const specs = [
    {
      key: 'settingsSync',
      name: 'Platform Settings Sync',
      data: safeCall(getSettingsSyncStatus)
    },
    {
      key: 'emailRetryQueue',
      name: 'Email Retry Queue Worker',
      data: safeCall(getEmailRetryWorkerStatus)
    },
    {
      key: 'notificationRetention',
      name: 'Notification Retention Worker',
      data: safeCall(getNotificationRetentionStatus)
    },
    {
      key: 'integrationSync',
      name: 'Integration Sync Worker',
      data: safeCall(getIntegrationSyncWorkerStatus)
    },
    {
      key: 'jobSourceSync',
      name: 'Job Source Sync Worker',
      data: safeCall(getJobSourceSyncWorkerStatus)
    },
    {
      key: 'newsIngestion',
      name: 'News Ingestion Scheduler',
      data: safeCall(getNewsIngestionSchedulerStatus)
    },
    {
      key: 'courseCatalogMaintenance',
      name: 'Course Catalog Maintenance',
      data: safeCall(getCourseCatalogStatus)
    },
    {
      key: 'weeklyReport',
      name: 'Weekly Report Scheduler',
      data: safeCall(getWeeklyReportSchedulerStatus)
    },
    {
      key: 'interviewQuestionIngestion',
      name: 'Interview Question Ingestion',
      data: safeCall(getInterviewQuestionIngestionStatus)
    },
    {
      key: 'interviewQuestionMaintenance',
      name: 'Interview Question Maintenance',
      data: safeCall(getInterviewQuestionMaintenanceStatus)
    }
  ];

  return specs.map(({ key, name, data }) => {
    const running = Boolean(data?.running);
    const enabled = data?.enabled !== false;
    let status = 'unavailable';
    let detail = 'Stopped or not started in this process.';
    if (running) {
      status = 'healthy';
      detail = data?.activeRun || data?.activeTick ? 'Running active cycle.' : 'Active and scheduled.';
    } else if (!enabled) {
      status = 'unconfigured';
      detail = 'Disabled by environment configuration.';
    }

    return {
      key,
      name,
      running,
      enabled,
      intervalMs: Number.isFinite(data?.intervalMs) ? data.intervalMs : null,
      status,
      detail
    };
  });
};

const getPlatformSystemHealth = async () => {
  const checkedAt = new Date().toISOString();
  const [database, cache, metrics, settings] = await Promise.all([
    checkDatabaseHealth(),
    checkCacheHealth(),
    getMetricRegistrySnapshot(),
    getSettings().catch(() => null)
  ]);

  const syncStatus = getSettingsSyncStatus();
  const maintenanceMode = Boolean(settings?.general?.maintenanceMode);
  const apiStatus = maintenanceMode
    ? 'degraded'
    : metrics.sampleStatus === 'sampled' && Number(metrics.errorRate || 0) > 50
      ? 'degraded'
      : 'healthy';

  const api = {
    status: apiStatus,
    uptimeSeconds: Math.round(process.uptime()),
    maintenanceMode,
    settingsCache: {
      loaded: syncStatus.cacheLoaded,
      fresh: syncStatus.cacheFresh,
      lastSyncedAt: syncStatus.lastSyncedAt
    },
    metrics
  };

  const integrations = await checkIntegrationsHealth(settings, database.status === 'healthy');
  const workers = checkWorkersHealth();

  const allStatuses = [
    api.status,
    database.status,
    cache.status,
    ...integrations.map((item) => item.status),
    ...workers.map((item) => item.status)
  ];

  const summary = {
    healthy: allStatuses.filter((status) => status === 'healthy').length,
    degraded: allStatuses.filter((status) => status === 'degraded').length,
    unavailable: allStatuses.filter((status) => status === 'unavailable').length,
    unconfigured: allStatuses.filter((status) => status === 'unconfigured').length,
    unverified: allStatuses.filter((status) => status === 'unverified').length
  };

  let overallStatus = 'healthy';
  if (database.status === 'unavailable') {
    overallStatus = 'unavailable';
  } else if (
    api.status === 'degraded' ||
    database.status === 'degraded' ||
    ['unavailable', 'degraded'].includes(cache.status) ||
    integrations.some((item) => ['degraded', 'unavailable'].includes(item.status))
  ) {
    overallStatus = 'degraded';
  }

  return {
    checkedAt,
    overallStatus,
    summary,
    api,
    database,
    cache,
    integrations,
    workers
  };
};

module.exports = { getPlatformSystemHealth };
