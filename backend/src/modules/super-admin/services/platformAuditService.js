const mongoose = require('mongoose');
const User = require('../../auth/models/user');
const Organization = require('../../admin/models/organization');
const Team = require('../../admin/models/team');
const AuditLog = require('../../admin/models/auditLog');
const { lifecycleEvents } = require('../../../core/observability/platformAuditEvents');

const id = (value) => (value && mongoose.isValidObjectId(String(value)) ? String(value) : null);
const accountState = (user) =>
  user
    ? {
        exists: true,
        role: user.role,
        isActive: user.isActive !== false,
        organizationId: id(user.organizationId?._id || user.organizationId)
      }
    : { exists: false };
const organizationState = (organization) => ({ isSuspended: organization.isSuspended === true });
const membershipState = (membership) =>
  membership
    ? {
        exists: true,
        membershipId: id(membership._id),
        role: membership.role,
        status: membership.status
      }
    : { exists: false };

// Explicit state allowlists are applied again at the persistence boundary.
const state = (value) =>
  value == null
    ? null
    : Object.fromEntries(
        Object.entries(value).filter(
          ([key, value]) =>
            (['exists', 'isActive', 'isSuspended', 'securityChanged', 'profileChanged'].includes(
              key
            ) &&
              typeof value === 'boolean') ||
            (key === 'role' &&
              ['admin', 'recruiter', 'developer', 'manager', 'member'].includes(value)) ||
            (key === 'status' && ['active', 'disabled', 'invited'].includes(value)) ||
            (['organizationId', 'membershipId'].includes(key) && (value === null || id(value)))
        )
      );

async function recordPlatformAudit(
  context,
  session,
  {
    targetType,
    targetId,
    accountId = null,
    organizationId = null,
    teamId = null,
    before,
    after,
    statusCode = 200
  }
) {
  if (!context) return; // Internal service callers retain their established contract.
  if (!session?.inTransaction())
    throw new Error('Platform lifecycle auditing requires a transaction.');
  const event = lifecycleEvents[context.operation];
  if (
    !event ||
    !id(context.actorId) ||
    !id(targetId) ||
    !['account', 'organization', 'team_assignment'].includes(targetType)
  )
    throw new Error('Invalid platform audit context.');
  const actor = await User.collection.findOneAndUpdate(
    {
      _id: new mongoose.Types.ObjectId(String(context.actorId)),
      role: /^(?:super_admin|super-admin|superadmin)$/i,
      isActive: { $ne: false },
      $expr: { $eq: [{ $ifNull: ['$sessionRevision', 0] }, context.sessionRevision] }
    },
    { $inc: { governanceAccessRevision: 1 } },
    { session, returnDocument: 'after', includeResultMetadata: false, projection: { _id: 1 } }
  );
  if (!actor)
    throw Object.assign(new Error('Platform authority changed. Please retry.'), {
      statusCode: 403
    });
  const organization =
    id(organizationId) &&
    (await Organization.findById(organizationId).select('_id').session(session).lean());
  const team =
    organization &&
    id(teamId) &&
    (await Team.findOne({ _id: teamId, organizationId: organization._id })
      .select('_id')
      .session(session)
      .lean());
  const target = {
    type: targetType,
    id: id(targetId),
    ...(id(accountId) ? { accountId: id(accountId) } : {})
  };
  const envelope = (value) => ({ version: 1, target, state: state(value) });
  const [action, method, path] = event;
  await AuditLog.create(
    [
      {
        actor: actor._id,
        organizationId: organization?._id || null,
        teamId: team?._id || null,
        action,
        method,
        route:
          '/api/super-admin' +
          path.replace(':id', id(accountId) || id(targetId)).replace(':teamId', id(teamId)),
        before: envelope(before),
        after: envelope(after),
        statusCode,
        timestamp: new Date()
      }
    ],
    { session }
  );
}

module.exports = { recordPlatformAudit, accountState, organizationState, membershipState };
