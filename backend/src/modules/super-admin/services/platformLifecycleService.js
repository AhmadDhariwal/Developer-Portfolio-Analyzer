const mongoose = require('mongoose');
const User = require('../../auth/models/user');
const Organization = require('../../admin/models/organization');
const Team = require('../../admin/models/team');
const Membership = require('../../admin/models/membership');
const { bumpOrganizationCapacityFence } = require('../../admin/services/teamCapacityService');
const { fail } = require('../../admin/services/organizationGovernanceService');
const {
  recordPlatformAudit,
  organizationState,
  membershipState
} = require('./platformAuditService');

const setOrganizationSuspended = (organizationId, isSuspended, audit) =>
  mongoose.connection.transaction(async (session) => {
    await bumpOrganizationCapacityFence(organizationId, session, { allowUnavailable: true });
    const before = await Organization.findById(organizationId).session(session).lean();
    if (!before) throw fail(404, 'Organization not found.');
    const after = await Organization.findByIdAndUpdate(
      before._id,
      { $set: { isSuspended } },
      { session, returnDocument: 'after' }
    ).lean();
    await recordPlatformAudit(audit, session, {
      targetType: 'organization',
      targetId: before._id,
      organizationId: before._id,
      before: organizationState(before),
      after: organizationState(after)
    });
    return after;
  });

const removeRecruiterTeam = (accountId, teamId, audit) =>
  mongoose.connection.transaction(async (session) => {
    const team = await Team.findById(teamId).session(session).lean();
    if (!team) throw fail(404, 'Recruiter or team not found in scope.');
    await bumpOrganizationCapacityFence(team.organizationId, session, { allowUnavailable: true });
    const user = await User.findOne({
      _id: accountId,
      role: 'recruiter',
      organizationId: team.organizationId
    })
      .session(session)
      .lean();
    if (!user) throw fail(404, 'Recruiter or team not found in scope.');
    const userFence = await User.collection.updateOne(
      { _id: user._id, role: 'recruiter', organizationId: team.organizationId },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!userFence.matchedCount) throw fail(409, 'Account changed. Please retry.');
    const filter = { userId: user._id, teamId: team._id, organizationId: team.organizationId };
    const before = await Membership.findOne(filter).session(session).lean();
    await Membership.deleteOne(filter, { session });
    await recordPlatformAudit(audit, session, {
      targetType: 'team_assignment',
      targetId: team._id,
      accountId: user._id,
      organizationId: team.organizationId,
      teamId: team._id,
      before: membershipState(before),
      after: membershipState(null)
    });
  });

module.exports = { setOrganizationSuspended, removeRecruiterTeam };
