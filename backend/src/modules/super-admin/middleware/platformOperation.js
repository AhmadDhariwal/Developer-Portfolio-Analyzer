const { normalizeUserRole } = require('../../../core/middleware/authmiddleware');

// Register each operation explicitly. Request headers, payloads and membership
// records never participate in this decision.
const grants = new Set([
  'metrics.read',
  'dashboard.read',
  'analytics.read',
  'capacity.read',
  'security.read',
  'health.read',
  'organizations.read',
  'organizations.detail',
  'activityLogs.read',
  'organizations.suspend',
  'organizations.activate',
  'admins.read',
  'recruiters.read',
  'developers.read',
  'teams.read',
  'recruiters.analytics',
  'recruiters.assignTeam',
  'recruiters.removeTeam',
  'users.read',
  'users.create',
  'users.update',
  'users.toggleActive',
  'users.delete',
  'settings.read',
  'settings.update'
]);

const requirePlatformOperation = (operation) => (req, res, next) => {
  if (
    !grants.has(operation) ||
    normalizeUserRole(req.user?.role) !== 'super_admin' ||
    req.user?.isActive === false
  ) {
    return res.status(403).json({ message: 'Platform operation is not permitted.' });
  }
  req.platformAuditContext = Object.freeze({
    operation,
    actorId: String(req.user._id),
    sessionRevision: Number(req.user.sessionRevision || 0)
  });
  return next();
};

module.exports = { requirePlatformOperation };
