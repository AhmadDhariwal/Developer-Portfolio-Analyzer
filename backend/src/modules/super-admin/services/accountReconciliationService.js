const mongoose = require('mongoose');
const User = require('../../auth/models/user');
const Organization = require('../../admin/models/organization');
const Membership = require('../../admin/models/membership');
const Team = require('../../admin/models/team');
const {
  bumpOrganizationCapacityFence,
  createRecruiterLimitError
} = require('../../admin/services/teamCapacityService');
const { platformInSession, fail } = require('../../admin/services/organizationGovernanceService');
const { recordPlatformAudit, accountState, membershipState } = require('./platformAuditService');
const {
  fenceAccountAuthority,
  assertAccountContinuity
} = require('../../admin/services/accountContinuityService');

const sameId = (a, b) => String(a || '') === String(b || '');

// Retain revision-zero compatibility and fence the affiliation used for reconciliation.
const accountSessionFilter = (user) => ({
  _id: user._id,
  role: user.role,
  organizationId: user.organizationId || null,
  email: user.email,
  isActive: user.isActive === false ? false : { $ne: false },
  ...(Number(user.sessionRevision || 0) === 0
    ? { $or: [{ sessionRevision: 0 }, { sessionRevision: { $exists: false } }] }
    : { sessionRevision: user.sessionRevision })
});

async function assertCapacity(before, after, session) {
  if (
    !after.organizationId ||
    after.role !== 'recruiter' ||
    after.isActive === false ||
    (before?.role === 'recruiter' &&
      before.isActive !== false &&
      sameId(before.organizationId, after.organizationId))
  )
    return;
  const platform = await platformInSession(session);
  if (platform.recruiter?.enableRecruiterAccess === false)
    throw fail(403, 'Recruiter access is disabled by platform policy.');
  const limit = Number(platform.organization?.recruiterLimitPerOrg ?? 5);
  const count = await User.countDocuments({
    organizationId: after.organizationId,
    role: 'recruiter',
    isActive: { $ne: false },
    ...(before ? { _id: { $ne: before._id } } : {})
  }).session(session);
  if (count >= limit) throw createRecruiterLimitError(limit);
}

async function reconcileMemberships(before, after, memberships, session) {
  const roleChanged = before.role !== after.role;
  const teams = await Team.find({
    _id: { $in: memberships.map((row) => row.teamId).filter(Boolean) }
  })
    .session(session)
    .lean();
  const direct = memberships.find(
    (row) => !row.teamId && sameId(row.organizationId, after.organizationId)
  );
  for (const team of teams) {
    const write = await Team.collection.updateOne(
      { _id: team._id, organizationId: team.organizationId, isActive: team.isActive },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!write.matchedCount) throw fail(409, 'Team changed. Please retry.');
  }
  for (const row of memberships) {
    // In particular, never turn a disabled/invited grant into an active one.
    const team = row.teamId && teams.find((entry) => sameId(entry._id, row.teamId));
    const obsolete =
      !after.organizationId ||
      !sameId(row.organizationId, after.organizationId) ||
      (row.teamId &&
        (!team || !sameId(team.organizationId, row.organizationId) || team.isActive === false)) ||
      (row.teamId && direct && direct.status !== 'active');
    const patch =
      row.status === 'disabled'
        ? {}
        : obsolete
          ? { status: 'disabled' }
          : roleChanged && row.role !== 'member'
            ? { role: 'member' }
            : {};
    // The same raw membership fence used by tenant authority checks prevents a
    // concurrent explicit revocation or promotion from being lost on retry.
    const write = await Membership.collection.updateOne(
      { _id: row._id, status: row.status, role: row.role },
      {
        $inc: { governanceAccessRevision: 1 },
        ...(Object.keys(patch).length ? { $set: { ...patch, updatedAt: new Date() } } : {})
      },
      { session }
    );
    if (!write.matchedCount) throw fail(409, 'Membership changed. Please retry.');
  }
}

async function updateAccount({
  before,
  update,
  invalidatesSessions,
  projection,
  populateOrganization = true,
  audit
}) {
  return mongoose.connection.transaction(async (session) => {
    const current = await User.findOne(accountSessionFilter(before)).session(session).lean();
    if (!current) throw fail(409, 'Account changed. Please retry.');
    const after = { ...current, ...update };
    if (current.isActive !== false && after.isActive === false) {
      const authority = await fenceAccountAuthority(current, session, { fenceMemberships: false });
      await assertAccountContinuity(current, authority, session);
    }
    const reconcile =
      current.role !== after.role || !sameId(current.organizationId, after.organizationId);
    const memberships = reconcile
      ? await Membership.find({ userId: current._id }).session(session).lean()
      : [];
    const owned = reconcile
      ? await Organization.find({ ownerId: current._id }).select('_id').session(session).lean()
      : [];
    const needsCapacity =
      after.role === 'recruiter' && after.isActive !== false && current.isActive === false;
    const organizations = new Set(
      reconcile || needsCapacity
        ? [
            String(current.organizationId || ''),
            String(after.organizationId || ''),
            ...memberships.map((row) => String(row.organizationId)),
            ...owned.map((row) => String(row._id))
          ]
        : []
    );
    // A deterministic order also covers cleanup in suspended/deleted source tenants.
    for (const id of [...organizations].filter(Boolean).sort()) {
      const destination = sameId(id, after.organizationId);
      await bumpOrganizationCapacityFence(id, session, { allowUnavailable: !destination });
    }
    if (owned.some((org) => after.role !== 'admin' || !sameId(org._id, after.organizationId)))
      throw fail(
        409,
        'Account change would break organization ownership. Transfer ownership separately.'
      );
    await assertCapacity(current, after, session);
    const query = User.findOneAndUpdate(
      accountSessionFilter(before),
      { $set: update, ...(invalidatesSessions ? { $inc: { sessionRevision: 1 } } : {}) },
      { session, returnDocument: 'after', runValidators: true }
    ).select(projection);
    if (populateOrganization) query.populate('organizationId', 'name');
    const updated = await query.lean();
    if (!updated) throw fail(409, 'Account changed. Please retry.');
    if (reconcile) await reconcileMemberships(current, after, memberships, session);
    await recordPlatformAudit(audit, session, {
      targetType: 'account',
      targetId: current._id,
      organizationId: after.organizationId || current.organizationId,
      before: accountState(current),
      after: {
        ...accountState(after),
        securityChanged: invalidatesSessions,
        profileChanged: Object.keys(update).some(
          (key) =>
            !['role', 'organizationId', 'isActive', 'password', 'email'].includes(key) &&
            current[key] !== update[key]
        )
      }
    });
    return updated;
  });
}

async function createAccount(values, projection, audit) {
  return mongoose.connection.transaction(async (session) => {
    if (values.organizationId) await bumpOrganizationCapacityFence(values.organizationId, session);
    await assertCapacity(null, values, session);
    const [user] = await User.create([values], { session });
    await recordPlatformAudit(audit, session, {
      targetType: 'account',
      targetId: user._id,
      organizationId: user.organizationId,
      before: accountState(null),
      after: accountState(user),
      statusCode: 201
    });
    // Affiliation is not a direct organization or team grant. Missing rows stay
    // missing, including the established affiliation-only Admin compatibility.
    return User.findById(user._id)
      .select(projection)
      .populate('organizationId', 'name')
      .session(session)
      .lean();
  });
}

async function assignRecruiterTeam(recruiterId, teamId, audit) {
  return mongoose.connection.transaction(async (session) => {
    const team = await Team.findById(teamId).session(session).lean();
    if (!team) throw fail(404, 'Recruiter or team not found in scope.');
    const recruiterFilter = {
      _id: new mongoose.Types.ObjectId(String(recruiterId)),
      role: 'recruiter',
      organizationId: team.organizationId
    };
    const recruiter = await User.findOne(recruiterFilter).session(session).lean();
    if (!recruiter) throw fail(404, 'Recruiter or team not found in scope.');
    if (recruiter.isActive === false || team.isActive === false)
      throw fail(403, 'Team assignment is unavailable.');
    const organization = await Organization.findById(team.organizationId).session(session).lean();
    if (!organization || organization.isSuspended)
      throw fail(403, 'Team assignment is unavailable.');
    const direct = await Membership.findOne({
      userId: recruiter._id,
      organizationId: team.organizationId,
      teamId: null
    })
      .session(session)
      .lean();
    if (direct && direct.status !== 'active') throw fail(403, 'Team assignment is unavailable.');
    const filter = { organizationId: team.organizationId, userId: recruiter._id, teamId: team._id };
    const existing = await Membership.findOne(filter).session(session).lean();
    if (existing) {
      if (existing.status !== 'active')
        throw fail(409, 'Team membership requires explicit activation.');
      // Serialize an audited idempotent result with the existing organization
      // revocation paths without changing the membership record.
      if (audit) await bumpOrganizationCapacityFence(team.organizationId, session);
      await recordPlatformAudit(audit, session, {
        targetType: 'team_assignment',
        targetId: team._id,
        accountId: recruiter._id,
        organizationId: team.organizationId,
        teamId: team._id,
        before: membershipState(existing),
        after: membershipState(existing)
      });
      return { membership: existing, existing: true };
    }
    await bumpOrganizationCapacityFence(team.organizationId, session);
    const actorWrite = await User.collection.updateOne(
      { ...recruiterFilter, isActive: { $ne: false } },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!actorWrite.matchedCount) throw fail(409, 'Account changed. Please retry.');
    const teamWrite = await Team.collection.updateOne(
      { _id: team._id, organizationId: team.organizationId, isActive: { $ne: false } },
      { $inc: { governanceAccessRevision: 1 } },
      { session }
    );
    if (!teamWrite.matchedCount) throw fail(409, 'Team changed. Please retry.');
    if (direct) {
      const directWrite = await Membership.collection.updateOne(
        { _id: direct._id, status: 'active', role: direct.role },
        { $inc: { governanceAccessRevision: 1 } },
        { session }
      );
      if (!directWrite.matchedCount) throw fail(409, 'Membership changed. Please retry.');
    }
    const [membership] = await Membership.create(
      [{ ...filter, role: 'member', status: 'active' }],
      { session }
    );
    await recordPlatformAudit(audit, session, {
      targetType: 'team_assignment',
      targetId: team._id,
      accountId: recruiter._id,
      organizationId: team.organizationId,
      teamId: team._id,
      before: membershipState(null),
      after: membershipState(membership),
      statusCode: 201
    });
    return { membership, existing: false };
  });
}

module.exports = { accountSessionFilter, updateAccount, createAccount, assignRecruiterTeam };
