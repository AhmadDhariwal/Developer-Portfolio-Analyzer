const mongoose = require('mongoose');
const EmailDeliveryJob = require('../../../core/messaging/models/emailDeliveryJob');
const aiProviderManager = require('../../../core/ai/aiProviderManager');
const b2ObjectStorage = require('../../../core/storage/b2ObjectStorageService');
const {
  isRedisCacheEnabled,
  isRedisConfigured,
  pingRedisCache
} = require('../../../core/cache/redisCacheService');
const { getSettings, getSettingsSyncStatus } = require('./platformSettingsService');
const { getMetricRegistrySnapshot } = require('./superAdminAnalyticsService');

const { workerCatalog } = require('../../../core/workers/workerCatalog');
const { readWorkerProgress } = require('../../../core/workers/workerRuntime');

const withTimeout = async (promise, ms) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Health check timed out.')), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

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
  const configured = isRedisConfigured();
  const enabled = isRedisCacheEnabled();

  if (!configured && !enabled) {
    return {
      status: 'unconfigured',
      configured: false,
      enabled: false,
      latencyMs: null,
      detail: 'Redis connection settings are absent. Using bounded in-process memory fallback.'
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
      const configured =
        provider.disabledReason !== 'missing_key' && provider.disabledReason !== 'missing_model';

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

const checkWorkersHealth = async (databaseReady) => {
  const catalog = workerCatalog();
  const progress = databaseReady
    ? await withTimeout(readWorkerProgress(catalog.map((spec) => spec.key)), 1700).catch(() => null)
    : null;
  const sync = getSettingsSyncStatus();
  const settingsSync = {
    key: 'settingsSync',
    name: 'Platform Settings Sync',
    running: Boolean(sync.running),
    enabled: true,
    intervalMs: null,
    status: sync.running ? (sync.cacheFresh ? 'idle' : 'degraded') : 'unavailable',
    detail: sync.running
      ? 'Local settings synchronization.'
      : 'Local settings synchronization is stopped.',
    source: 'local',
    heartbeatAt: sync.lastSyncedAt || null,
    lastSuccessAt: sync.lastSyncedAt || null,
    oldestDueAt: null,
    oldestDueAgeMs: null
  };
  const workers = await Promise.all(
    catalog.map(async (spec) => {
      const row = progress?.get(spec.key);
      const now = Date.now();
      let enabled;
      try {
        enabled = spec.enabled();
      } catch {
        enabled = true;
      }
      const heartbeatAt = row?.heartbeatAt || null;
      const current = row && !row.stopped && +new Date(row.leaseUntil) > now;
      let status = 'unavailable';
      let detail = progress
        ? 'No active scheduler has been verified.'
        : 'Shared worker state is unavailable.';
      if (current) {
        enabled = true;
        status = row.active ? 'running' : row.degraded ? 'degraded' : 'idle';
        detail = row.active
          ? 'A remote-capable scheduler owns an active cycle.'
          : row.degraded
            ? 'The latest owned cycle did not complete successfully.'
            : 'Scheduler heartbeat verified. No active cycle.';
      } else if (row && !row.stopped && heartbeatAt) {
        status = 'stale';
        detail = 'Scheduler heartbeat expired. A worker can take over.';
      } else if (!enabled && progress) {
        status = 'disabled';
        detail = 'Disabled by worker configuration.';
      }
      const due =
        databaseReady && spec.due && (enabled || current)
          ? await withTimeout(Promise.resolve().then(spec.due), 1500)
              .then((date) => ({ date, verified: true }))
              .catch(() => ({ date: null, verified: false }))
          : { date: null, verified: false };
      return {
        key: spec.key,
        name: spec.name,
        running: Boolean(current),
        enabled,
        intervalMs: spec.intervalMs,
        status,
        detail,
        source: 'shared',
        heartbeatAt,
        lastSuccessAt: row?.lastSuccessAt || null,
        oldestDueAt: due.date,
        oldestDueAgeMs: due.date ? Math.max(0, now - +new Date(due.date)) : null,
        backlogVerified: due.verified
      };
    })
  );
  return [settingsSync, ...workers];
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
  const workers = await checkWorkersHealth(database.status !== 'unavailable');

  const allStatuses = [
    api.status,
    database.status,
    cache.status,
    ...integrations.map((item) => item.status),
    ...workers.map(
      (item) =>
        ({
          idle: 'healthy',
          running: 'healthy',
          stale: 'degraded',
          disabled: 'unconfigured'
        })[item.status] || item.status
    )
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
    integrations.some((item) => ['degraded', 'unavailable'].includes(item.status)) ||
    workers.some((item) => ['stale', 'degraded'].includes(item.status))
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
