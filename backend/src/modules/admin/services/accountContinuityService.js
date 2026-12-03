const mongoose = require('mongoose');
const User = require('../../auth/models/user');
const Organization = require('../models/organization');
const Membership = require('../models/membership');
const Invitation = require('../models/invitation');
const { bumpOrganizationCapacityFence } = require('./teamCapacityService');
const { fail } = require('./organizationGovernanceService');

const pendingRecruiterInvitations = (user) => ({
  email: user.email,
  role: 'recruiter',
  status: 'pending'
});

async function fenceAccountAuthority(user, session, { fenceMemberships = true } = {}) {
  const memberships = await Membership.find({ userId: user._id }).session(session).lean();
  const ownedOrganizations = await Organization.find({ ownerId: user._id })
    .select('_id')
    .session(session)
    .lean();
  const invitations = await Invitation.find(pendingRecruiterInvitations(user))
    .select('organizationId')
    .session(session)
    .lean();
  const organizationIds = new Set([
    String(user.organizationId || ''),
    ...memberships.map((row) => String(row.organizationId)),
    ...ownedOrganizations.map((row) => String(row._id)),
    ...invitations.map((row) => String(row.organizationId))
  ]);
  for (const id of [...organizationIds].filter((id) => mongoose.isValidObjectId(id)).sort())
    await bumpOrganizationCapacityFence(id, session, { allowUnavailable: true });
  for (const row of fenceMemberships ? memberships : []) {
    const write = await Membership.collection.updateOne(
      { _id: row._id, userId: user._id, status: row.status, role: row.role },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!write.matchedCount) throw fail(409, 'Membership changed. Please retry.');
  }
  return { memberships, ownedOrganizations };
}

async function assertAccountContinuity(
  user,
  authority,
  session,
  {
    ownerMessage = 'Account change would break organization ownership. Transfer ownership separately.'
  } = {}
) {
  if (authority.ownedOrganizations.length) throw fail(409, ownerMessage);
  if (user.isActive === false) return;
  for (const row of authority.memberships) {
    if (row.teamId || row.role !== 'admin' || row.status !== 'active') continue;
    if (
      !mongoose.isValidObjectId(row.organizationId) ||
      !(await Organization.exists({ _id: row.organizationId }).session(session))
    )
      continue;
    const peers = await Membership.find({
      organizationId: row.organizationId,
      teamId: null,
      role: 'admin',
      status: 'active',
      userId: { $ne: user._id }
    })
      .session(session)
      .lean();
    const admin = await User.findOne({
      _id: { $in: peers.map((peer) => peer.userId) },
      role: 'admin',
      isActive: { $ne: false }
    })
      .select('_id')
      .session(session)
      .lean();
    if (!admin) throw fail(409, 'Cannot remove the last active organization admin.');
    // Fence the surviving account and direct grant, just as tenant authority
    // checks do. An inactive account or a team-only grant cannot supply continuity.
    const accountWrite = await User.collection.updateOne(
      { _id: admin._id, role: 'admin', isActive: { $ne: false } },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    const peer = peers.find((entry) => String(entry.userId) === String(admin._id));
    const membershipWrite = await Membership.collection.updateOne(
      { _id: peer._id, role: 'admin', status: 'active' },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!accountWrite.matchedCount || !membershipWrite.matchedCount)
      throw fail(409, 'Organization admin authority changed. Please retry.');
  }
}

module.exports = { fenceAccountAuthority, assertAccountContinuity, pendingRecruiterInvitations };
