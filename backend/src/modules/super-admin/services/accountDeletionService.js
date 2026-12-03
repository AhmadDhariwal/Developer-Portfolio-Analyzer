const User = require('../../auth/models/user');
const Membership = require('../../admin/models/membership');
const Invitation = require('../../admin/models/invitation');
const persistence = require('../../integrations/services/integrationPersistenceService');
const { accountSessionFilter } = require('./accountReconciliationService');
const {
  fenceAccountAuthority,
  assertAccountContinuity,
  pendingRecruiterInvitations
} = require('../../admin/services/accountContinuityService');
const { fail } = require('../../admin/services/organizationGovernanceService');
const { recordPlatformAudit, accountState } = require('./platformAuditService');

async function deleteAccount(before, audit) {
  // Retain the platform deletion inventory. The self-service cascade has a
  // different retention contract and is deliberately not substituted here.
  await persistence.deleteAccount(before._id, async (session) => {
    const user = await User.findOne(accountSessionFilter(before)).session(session).lean();
    if (!user) throw fail(409, 'Account changed. Please retry.');
    if (user.role === 'super_admin') throw fail(403, 'Cannot delete super admin.');
    const authority = await fenceAccountAuthority(user, session);
    await assertAccountContinuity(user, authority, session);
    await Membership.deleteMany({ userId: user._id }, { session });
    await Invitation.updateMany(
      pendingRecruiterInvitations(user),
      { $set: { status: 'revoked' } },
      { session }
    );
    const removed = await User.deleteOne(accountSessionFilter(user), { session });
    if (!removed.deletedCount) throw fail(409, 'Account changed. Please retry.');
    await recordPlatformAudit(audit, session, {
      targetType: 'account',
      targetId: user._id,
      organizationId: user.organizationId,
      before: accountState(user),
      after: accountState(null)
    });
  });
}

module.exports = { deleteAccount };
