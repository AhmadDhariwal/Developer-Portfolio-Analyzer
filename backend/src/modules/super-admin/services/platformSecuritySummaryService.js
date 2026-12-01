const AuditLog = require('../../admin/models/auditLog');
const {
  buildStructuredPlatformEventClauses,
  platformActions,
  platformEvents,
  platformRoute
} = require('../../../core/observability/platformAuditEvents');
const { buildAnalyticsWindow, buildBuckets } = require('./superAdminAnalyticsService');

const ACTION_LABELS = new Map(
  platformEvents.filter((event) => event.action).map((event) => [event.action, event.label])
);

const normalizeRoutePattern = (rawRoute = '') => {
  const pathOnly = String(rawRoute || '').split('?')[0];
  return pathOnly.replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id') || '/';
};

const resolveEventLabel = ({ action, method, route }) => {
  if (action && ACTION_LABELS.has(action)) return ACTION_LABELS.get(action);
  const matched = platformEvents.find(
    (event) => event.method === method && event.route.test(route || '')
  );
  if (matched) return matched.label;
  return `${method || 'REQUEST'} ${normalizeRoutePattern(route)}`;
};

/**
 * Aggregates read-only security and privileged platform activity solely from
 * persisted platform AuditLog documents: unscoped platform requests (organizationId/teamId null)
 * and recognized structured platform lifecycle events carrying verified org/team scope.
 * Tenant audit logs, credentials, IPs, and mutable before/after payloads are strictly excluded.
 */
const getPlatformSecuritySummary = async (query = {}) => {
  const window = buildAnalyticsWindow(query);
  const buckets = buildBuckets(window.start, window.end, 'day');

  const scopeFilter = {
    deleted: { $ne: true },
    timestamp: { $gte: window.start, $lte: window.end },
    $or: [
      {
        organizationId: null,
        teamId: null,
        $or: [{ route: platformRoute }, { action: { $in: platformActions } }]
      },
      ...buildStructuredPlatformEventClauses()
    ]
  };

  const [totalsAgg, lifecycleAgg, denialRoutesAgg, actorsAgg, dailyAgg, recentRaw] =
    await Promise.all([
      AuditLog.aggregate([
        { $match: scopeFilter },
        {
          $group: {
            _id: null,
            totalEvents: { $sum: 1 },
            successfulEvents: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ['$statusCode', 200] }, { $lt: ['$statusCode', 300] }] },
                  1,
                  0
                ]
              }
            },
            deniedEvents: {
              $sum: { $cond: [{ $in: ['$statusCode', [401, 403]] }, 1, 0] }
            },
            conflictEvents: {
              $sum: { $cond: [{ $eq: ['$statusCode', 409] }, 1, 0] }
            },
            clientErrorEvents: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gte: ['$statusCode', 400] },
                      { $lt: ['$statusCode', 500] },
                      { $not: [{ $in: ['$statusCode', [401, 403, 409]] }] }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            serverErrorEvents: {
              $sum: { $cond: [{ $gte: ['$statusCode', 500] }, 1, 0] }
            }
          }
        }
      ]),
      AuditLog.aggregate([
        {
          $match: {
            ...scopeFilter,
            statusCode: { $gte: 200, $lt: 300 }
          }
        },
        {
          $group: {
            _id: { action: '$action', method: '$method', route: '$route' },
            count: { $sum: 1 }
          }
        }
      ]),
      AuditLog.aggregate([
        {
          $match: {
            ...scopeFilter,
            statusCode: { $in: [401, 403] }
          }
        },
        {
          $group: {
            _id: { method: '$method', route: '$route', statusCode: '$statusCode' },
            count: { $sum: 1 }
          }
        }
      ]),
      AuditLog.aggregate([
        {
          $match: {
            ...scopeFilter,
            actor: { $ne: null }
          }
        },
        {
          $group: {
            _id: '$actor',
            totalEvents: { $sum: 1 },
            deniedEvents: {
              $sum: { $cond: [{ $in: ['$statusCode', [401, 403]] }, 1, 0] }
            }
          }
        },
        { $sort: { totalEvents: -1, deniedEvents: -1 } },
        { $limit: 10 },
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'actorDoc'
          }
        },
        { $unwind: { path: '$actorDoc', preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 0,
            actorId: { $toString: '$_id' },
            name: { $ifNull: ['$actorDoc.name', 'Unknown account'] },
            role: { $ifNull: ['$actorDoc.role', 'unknown'] },
            totalEvents: 1,
            deniedEvents: 1
          }
        }
      ]),
      AuditLog.aggregate([
        { $match: scopeFilter },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp', timezone: 'UTC' } },
            total: { $sum: 1 },
            successful: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ['$statusCode', 200] }, { $lt: ['$statusCode', 300] }] },
                  1,
                  0
                ]
              }
            },
            denied: { $sum: { $cond: [{ $in: ['$statusCode', [401, 403]] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $gte: ['$statusCode', 400] }, 1, 0] } }
          }
        }
      ]),
      AuditLog.find(scopeFilter)
        .select('_id action method route statusCode timestamp')
        .sort({ timestamp: -1, _id: -1 })
        .limit(10)
        .lean()
    ]);

  const lifecycleMap = new Map();
  for (const row of lifecycleAgg) {
    const label = resolveEventLabel({
      action: row._id.action,
      method: row._id.method,
      route: row._id.route
    });
    const key = row._id.action || label;
    const prev = lifecycleMap.get(key) || { action: key, label, count: 0 };
    prev.count += Number(row.count || 0);
    lifecycleMap.set(key, prev);
  }
  const lifecycleOperations = Array.from(lifecycleMap.values()).sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label)
  );

  const denialMap = new Map();
  for (const row of denialRoutesAgg) {
    const routePattern = normalizeRoutePattern(row._id.route);
    const key = `${row._id.method}:${routePattern}:${row._id.statusCode}`;
    const prev = denialMap.get(key) || {
      method: row._id.method || 'GET',
      routePattern,
      statusCode: row._id.statusCode,
      count: 0
    };
    prev.count += Number(row.count || 0);
    denialMap.set(key, prev);
  }
  const denialsByRoute = Array.from(denialMap.values()).sort(
    (left, right) => right.count - left.count || left.routePattern.localeCompare(right.routePattern)
  );

  const dailyByKey = new Map(dailyAgg.map((row) => [row._id, row]));
  const dailySeries = buckets.map((bucket) => {
    const row = dailyByKey.get(bucket.key);
    return {
      date: bucket.key,
      total: Number(row?.total || 0),
      successful: Number(row?.successful || 0),
      denied: Number(row?.denied || 0),
      failed: Number(row?.failed || 0)
    };
  });

  const totals = totalsAgg[0] || {
    totalEvents: 0,
    successfulEvents: 0,
    deniedEvents: 0,
    conflictEvents: 0,
    clientErrorEvents: 0,
    serverErrorEvents: 0
  };

  return {
    generatedAt: new Date().toISOString(),
    scopeNote:
      'Platform audit events only (unscoped platform requests and recognized structured platform lifecycle events). Tenant audit logs, credentials, and private payloads are excluded.',
    window: {
      from: window.start.toISOString(),
      to: window.end.toISOString(),
      days: window.spanDays
    },
    totals: {
      totalEvents: Number(totals.totalEvents || 0),
      successfulEvents: Number(totals.successfulEvents || 0),
      deniedEvents: Number(totals.deniedEvents || 0),
      conflictEvents: Number(totals.conflictEvents || 0),
      clientErrorEvents: Number(totals.clientErrorEvents || 0),
      serverErrorEvents: Number(totals.serverErrorEvents || 0)
    },
    lifecycleOperations,
    denialsByRoute,
    actors: actorsAgg,
    dailySeries,
    recentSecurityEvents: recentRaw.map((entry) => ({
      _id: String(entry._id),
      action: resolveEventLabel(entry),
      method: entry.method,
      statusCode: entry.statusCode,
      outcome:
        entry.statusCode >= 200 && entry.statusCode < 300
          ? 'success'
          : [401, 403].includes(entry.statusCode)
            ? 'denied'
            : 'failure',
      timestamp: entry.timestamp
    }))
  };
};

module.exports = { getPlatformSecuritySummary, normalizeRoutePattern };
