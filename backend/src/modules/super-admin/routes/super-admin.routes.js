const express = require('express');
const router = express.Router();
const { requirePlatformOperation } = require('../middleware/platformOperation');
const { validatePlatformRequest } = require('../middleware/platformRequest');
const { protect, authorizeRoles } = require('../../../core/middleware/authmiddleware');
const {
  getOrganizationDetail,
  getPlatformActivityLogs,
  getPlatformCapacity,
  getPlatformSecurity,
  getPlatformHealth
} = require('../controllers/platformReadController');
const {
  getAllOrganizations,
  suspendOrganization,
  activateOrganization,
  getAllAdmins,
  getAllRecruiters,
  getAllDevelopers,
  getAllTeams,
  toggleUserActive,
  getPlatformMetrics,
  getDashboard,
  getAnalytics,
  getUserDetails,
  createUser,
  updateUser,
  deleteUser,
  getRecruiterAnalytics,
  assignTeamToRecruiter,
  removeRecruiterTeam
} = require('../controllers/superAdminController');
const {
  getPlatformSettings,
  updatePlatformSettings
} = require('../controllers/superAdminSettingsController');

router.use(protect, authorizeRoles('super_admin'));

const operation = (method, path, name, handler) => {
  router[method](path, requirePlatformOperation(name), validatePlatformRequest(name), handler);
};

operation('get', '/metrics', 'metrics.read', getPlatformMetrics);
operation('get', '/dashboard', 'dashboard.read', getDashboard);
operation('get', '/analytics', 'analytics.read', getAnalytics);
operation('get', '/capacity', 'capacity.read', getPlatformCapacity);
operation('get', '/security-summary', 'security.read', getPlatformSecurity);
operation('get', '/health', 'health.read', getPlatformHealth);
operation('get', '/organizations', 'organizations.read', getAllOrganizations);
operation('get', '/organizations/:id', 'organizations.detail', getOrganizationDetail);
operation('get', '/activity-logs', 'activityLogs.read', getPlatformActivityLogs);
operation('patch', '/organizations/:id/suspend', 'organizations.suspend', suspendOrganization);
operation('patch', '/organizations/:id/activate', 'organizations.activate', activateOrganization);
operation('get', '/admins', 'admins.read', getAllAdmins);
operation('get', '/recruiters', 'recruiters.read', getAllRecruiters);
operation('get', '/developers', 'developers.read', getAllDevelopers);
operation('get', '/teams', 'teams.read', getAllTeams);
// Recruiter-team management (assign/remove teams) and recruiter analytics
operation('get', '/recruiters/:id/analytics', 'recruiters.analytics', getRecruiterAnalytics);
operation('post', '/recruiters/:id/teams', 'recruiters.assignTeam', assignTeamToRecruiter);
operation('delete', '/recruiters/:id/teams/:teamId', 'recruiters.removeTeam', removeRecruiterTeam);
operation('patch', '/users/:id/toggle-active', 'users.toggleActive', toggleUserActive);
operation('get', '/users/:id', 'users.read', getUserDetails);
operation('post', '/users', 'users.create', createUser);
operation('patch', '/users/:id', 'users.update', updateUser);
operation('delete', '/users/:id', 'users.delete', deleteUser);
operation('get', '/settings', 'settings.read', getPlatformSettings);
operation('put', '/settings', 'settings.update', updatePlatformSettings);

router.use((_req, res) => res.status(404).json({ message: 'Platform operation not found.' }));
router.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof URIError) {
    return res.status(400).json({ message: 'Invalid platform request.' });
  }
  return res.status(500).json({ message: 'Platform operation failed.' });
});

module.exports = router;
