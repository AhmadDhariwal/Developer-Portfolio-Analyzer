const User = require('../../../auth/models/user');
const Organization = require('../../../admin/models/organization');
const Membership = require('../../../admin/models/membership');
const Team = require('../../../admin/models/team');
const { resolveAccountTenant } = require('../../../../core/middleware/organizationContextResolver');
const { requireObjectId } = require('../recruiterValidation');
const { getRecruiterMemberships, membershipTeams } = require('./recruiterAccess');
const { fence } = require('./recruiterJobAccess');

const unavailable = () =>
  Object.assign(new Error('Recruiter profile access is unavailable.'), { statusCode: 403 });

async function withRecruiterProfileAccess(scope, work, { write = false } = {}) {
  const recruiterId = requireObjectId(scope.recruiterId, 'recruiterId');
  const organizationId = requireObjectId(scope.organizationId, 'organizationId');
  const accountFilter = {
    _id: recruiterId,
    role: 'recruiter',
    isActive: { $ne: false },
    $expr: { $eq: [{ $ifNull: ['$sessionRevision', 0] }, scope.sessionRevision] }
  };

  return User.db.transaction(
    async (session) => {
      const actor = await User.findOne(accountFilter)
        .select('organizationId role isActive')
        .session(session)
        .lean();
      if (!actor) throw unavailable();

      const { context, directMembership, selectedMembership } = await resolveAccountTenant(actor, {
        session
      });
      if (context?.organizationId !== String(organizationId)) throw unavailable();

      const organization = await Organization.findById(organizationId)
        .select('name')
        .session(session)
        .lean();
      const memberships = await getRecruiterMemberships({ recruiterId, organizationId, session });
      const teams = membershipTeams(memberships);
      const fallbackTeamId = directMembership ? null : selectedMembership?.teamId;
      if (fallbackTeamId && !teams.some((team) => team._id === String(fallbackTeamId)))
        throw unavailable();

      if (write) {
        // The profile update fences the account itself. Fence the other records
        // that granted access so revocation/suspension forces a fresh decision.
        await fence(Organization, organization, { isSuspended: { $ne: true } }, session);
        for (const grant of [directMembership, selectedMembership]) {
          if (
            !grant ||
            (grant === selectedMembership && String(grant._id) === String(directMembership?._id))
          )
            continue;
          await fence(
            Membership,
            grant,
            {
              userId: actor._id,
              organizationId: organization._id,
              status: 'active',
              role: grant.role
            },
            session
          );
        }
        if (fallbackTeamId)
          await fence(
            Team,
            { _id: fallbackTeamId },
            { organizationId: organization._id, isActive: { $ne: false } },
            session
          );
      }

      return work({ accountFilter, organization, teams, session });
    },
    { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
  );
}

module.exports = { withRecruiterProfileAccess, unavailable };
