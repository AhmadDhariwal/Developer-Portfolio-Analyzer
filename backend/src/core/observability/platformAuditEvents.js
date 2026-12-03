// Server-owned operation identity. Never accept event names, routes or scope from a payload.
const lifecycleEvents = {
  'organizations.suspend': [
    'PLATFORM_ORGANIZATION_SUSPENDED',
    'PATCH',
    '/organizations/:id/suspend',
    'Suspend organization'
  ],
  'organizations.activate': [
    'PLATFORM_ORGANIZATION_ACTIVATED',
    'PATCH',
    '/organizations/:id/activate',
    'Reactivate organization'
  ],
  'recruiters.assignTeam': [
    'PLATFORM_RECRUITER_TEAM_ASSIGNED',
    'POST',
    '/recruiters/:id/teams',
    'Assign recruiter team'
  ],
  'recruiters.removeTeam': [
    'PLATFORM_RECRUITER_TEAM_REMOVED',
    'DELETE',
    '/recruiters/:id/teams/:teamId',
    'Remove recruiter team'
  ],
  'users.create': ['PLATFORM_ACCOUNT_CREATED', 'POST', '/users', 'Create account'],
  'users.update': ['PLATFORM_ACCOUNT_UPDATED', 'PATCH', '/users/:id', 'Update account'],
  'users.toggleActive': [
    'PLATFORM_ACCOUNT_STATUS_CHANGED',
    'PATCH',
    '/users/:id/toggle-active',
    'Change account status'
  ],
  'users.delete': ['PLATFORM_ACCOUNT_DELETED', 'DELETE', '/users/:id', 'Delete account']
};

const platformActions = Object.values(lifecycleEvents).map(([action]) => action);
const platformRoute = /^\/api\/super-admin(?:\/|\?|$)/i;
const tenantAuditBoundary = () => ({
  $and: [{ action: { $nin: platformActions } }, { route: { $not: platformRoute } }]
});

const platformEvents = [
  ...Object.values(lifecycleEvents),
  [null, 'PUT', '/settings', 'Update platform settings']
].map(([action, method, path, label]) => ({
  action,
  method,
  label,
  route: new RegExp('^/api/super-admin' + path.replace(/:teamId|:id/g, '[a-f0-9]{24}') + '/?$', 'i')
}));

const buildStructuredPlatformEventClauses = (events = platformEvents) =>
  events
    .filter((event) => event.action)
    .map(({ action, method, route }) => ({ action, method, route }));

module.exports = {
  lifecycleEvents,
  platformActions,
  platformEvents,
  platformRoute,
  tenantAuditBoundary,
  buildStructuredPlatformEventClauses
};
