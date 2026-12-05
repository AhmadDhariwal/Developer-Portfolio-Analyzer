const { normalizeUserRole } = require('./authmiddleware');
const { resolveTenant } = require('./organizationContextResolver');
const logger = require('../observability/logger');

const resolveOrganizationContext = async (user) => {
  try {
    const { context, reason, accountIssue } = await resolveTenant(user?._id);
    const diagnostic =
      reason === 'non_active_direct_membership' ? accountIssue : reason || accountIssue;
    if (diagnostic) logger.warn(`Organization context: ${diagnostic}`);
    return context || null;
  } catch {
    logger.error('Organization context resolution failed.');
    return null;
  }
};

const requireOrganizationContext = (allowedRoles = []) => {
  const roleSet = new Set((allowedRoles || []).map((value) => String(value || '').toLowerCase()));

  return async (req, res, next) => {
    try {
      const role = normalizeUserRole(req.user?.role);

      // Super Admin has global access and does not require an organization context
      if (role === 'super_admin') {
        req.organizationId = null;
        req.tenantContext = {
          organizationId: null,
          membershipRole: null,
          role
        };
        return next();
      }

      if (roleSet.size > 0 && !roleSet.has(role)) {
        return res.status(403).json({ message: 'Forbidden: insufficient role permissions.' });
      }

      // Resolve scope without granting authority for downstream operations.
      const context = await resolveOrganizationContext(req.user);
      if (!context?.organizationId) {
        return res
          .status(403)
          .json({ message: 'Organization context is required for this resource.' });
      }

      req.organizationId = context.organizationId;
      req.tenantContext = {
        ...req.tenantContext,
        organizationId: context.organizationId,
        membershipRole: context.membershipRole,
        role
      };

      return next();
    } catch {
      logger.error('Organization middleware failed.');
      return res.status(500).json({ message: 'Failed to resolve organization context.' });
    }
  };
};

module.exports = {
  resolveOrganizationContext,
  requireOrganizationContext
};
