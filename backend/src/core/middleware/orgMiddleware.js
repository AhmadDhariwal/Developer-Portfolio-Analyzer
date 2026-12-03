const User = require('../../modules/auth/models/user');
const Membership = require('../../modules/admin/models/membership');
const { normalizeUserRole } = require('./authmiddleware');

const Organization = require('../../modules/admin/models/organization');

// Legacy affiliation-only access is distinct from an explicit direct revocation.
// Always check the direct row, even when the candidate came from ownership or a team.
const organizationContext = async (userId, organizationId, role, membershipRole = null) => {
  const organization = await Organization.findById(organizationId).select('isSuspended').lean();
  if (!organization || organization.isSuspended === true) return null;
  if (role === 'admin' || role === 'recruiter') {
    const direct = await Membership.findOne({ userId, organizationId, teamId: null })
      .select('status role')
      .lean();
    if (direct && direct.status !== 'active') return null;
    if (role === 'admin') membershipRole = direct?.role || null;
  }
  return { organizationId: String(organizationId), role, membershipRole };
};

const resolveMembershipContext = async (userId, organizationAdmin = false) => {
  if (!userId) return null;

  try {
    const membership = await Membership.findOne({
      userId,
      status: 'active',
      ...(organizationAdmin && { teamId: null, role: 'admin' })
    })
      .sort({ updatedAt: -1 })
      .select('organizationId role')
      .lean();

    if (!membership?.organizationId) return null;

    // Validate that organizationId is a valid ObjectId
    const orgIdStr = String(membership.organizationId);
    if (orgIdStr === 'local' || !orgIdStr.match(/^[0-9a-fA-F]{24}$/)) {
      console.warn(`Invalid organizationId found in membership: ${orgIdStr}. Cleaning up...`);
      // Remove invalid membership record
      await Membership.deleteOne({ _id: membership._id });
      return null;
    }

    return {
      organizationId: orgIdStr,
      membershipRole: String(membership.role || 'member')
    };
  } catch (error) {
    console.error('Organization RBAC error:', error.message);
    return null;
  }
};

const resolveOrganizationContext = async (user) => {
  if (!user?._id) return null;

  try {
    const fallbackUser = await User.findById(user._id)
      .select('organizationId role isActive')
      .lean();
    if (!fallbackUser || fallbackUser.isActive === false) return null;
    const safeRole = normalizeUserRole(fallbackUser.role);

    const rawOrgId = String(fallbackUser.organizationId || '').trim();

    // Valid ObjectId — verify it actually exists in the DB
    if (rawOrgId && rawOrgId !== 'local' && rawOrgId.match(/^[0-9a-fA-F]{24}$/)) {
      const organization = await Organization.findById(rawOrgId).select('isSuspended').lean();
      if (organization?.isSuspended === true) return null;
      if (organization) {
        return organizationContext(user._id, rawOrgId, safeRole);
      }
      // Org ID is set but org doesn't exist — clear it and fall through
      console.warn(
        `[orgMiddleware] organizationId "${rawOrgId}" for user ${user._id} points to non-existent org. Clearing...`
      );
      await User.findByIdAndUpdate(user._id, { $unset: { organizationId: 1 } });
    }

    // If organizationId is "local" or invalid, clear it from user record
    if (rawOrgId === 'local' || (rawOrgId && !rawOrgId.match(/^[0-9a-fA-F]{24}$/))) {
      console.warn(
        `[orgMiddleware] Invalid organizationId "${rawOrgId}" for user ${user._id}. Clearing...`
      );
      await User.findByIdAndUpdate(user._id, { $unset: { organizationId: 1 } });
    }

    // Admin with no organizationId stored — find the org they own/belong to
    if (safeRole === 'admin') {
      const ownedOrg = await Organization.findOne({ ownerId: user._id, isSuspended: { $ne: true } })
        .select('_id')
        .lean();
      if (ownedOrg) {
        const context = await organizationContext(user._id, ownedOrg._id, safeRole);
        if (!context) return null;
        // Persist it so next request is fast
        await User.findByIdAndUpdate(user._id, { $set: { organizationId: ownedOrg._id } });
        return context;
      }
    }

    // Fall back to membership lookup
    const membership = await resolveMembershipContext(user._id, safeRole === 'admin');
    if (!membership) return null;

    const context = await organizationContext(
      user._id,
      membership.organizationId,
      safeRole,
      membership.membershipRole
    );
    if (!context) return null;

    // Persist the resolved org on the user so future requests skip the lookup
    await User.findByIdAndUpdate(user._id, {
      $set: { organizationId: new (require('mongoose').Types.ObjectId)(membership.organizationId) }
    });

    return context;
  } catch (error) {
    console.error('Organization context resolution error:', error.message);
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

      // Admin users are org-level owners — resolve their org from DB or membership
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
    } catch (error) {
      console.error('Organization middleware error:', error.message);
      return res.status(500).json({ message: 'Failed to resolve organization context.' });
    }
  };
};

module.exports = {
  resolveOrganizationContext,
  requireOrganizationContext
};
