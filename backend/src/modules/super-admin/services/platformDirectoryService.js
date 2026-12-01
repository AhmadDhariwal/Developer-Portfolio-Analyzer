const Membership = require('../../admin/models/membership');
const User = require('../../auth/models/user');
const Team = require('../../admin/models/team');
const dto = require('../dto/platformResponses');

const relationId = (value) => value?._id || value;

// Bounded joins describe authority independently of account activity/affiliation.
async function describeAccounts(accounts) {
  const rows = await Membership.find({
    userId: { $in: accounts.map((account) => account._id) },
    teamId: null
  })
    .select('userId organizationId role status')
    .lean();
  const direct = new Map(rows.map((row) => [`${row.userId}:${row.organizationId}`, row]));
  return accounts.map((account) => {
    const membership = direct.get(`${account._id}:${relationId(account.organizationId)}`);
    return {
      ...dto.account(account),
      isActive: account.isActive !== false,
      hasDirectOrganizationMembership: Boolean(membership),
      directOrganizationMembershipStatus: membership?.status || null,
      directOrganizationMembershipRole: membership?.role || null
    };
  });
}

async function describeOrganizations(organizations) {
  const ids = organizations.map((organization) => organization._id);
  const [accounts, teams] = await Promise.all([
    User.aggregate([
      {
        $match: { organizationId: { $in: ids }, role: { $in: ['admin', 'recruiter', 'developer'] } }
      },
      { $group: { _id: { organizationId: '$organizationId', role: '$role' }, count: { $sum: 1 } } }
    ]),
    Team.aggregate([
      { $match: { organizationId: { $in: ids } } },
      { $group: { _id: '$organizationId', count: { $sum: 1 } } }
    ])
  ]);
  return organizations.map((organization) => ({
    ...dto.organization(organization),
    counts: {
      admins:
        accounts.find(
          (row) =>
            String(row._id.organizationId) === String(organization._id) && row._id.role === 'admin'
        )?.count || 0,
      recruiters:
        accounts.find(
          (row) =>
            String(row._id.organizationId) === String(organization._id) &&
            row._id.role === 'recruiter'
        )?.count || 0,
      developers:
        accounts.find(
          (row) =>
            String(row._id.organizationId) === String(organization._id) &&
            row._id.role === 'developer'
        )?.count || 0,
      teams: teams.find((row) => String(row._id) === String(organization._id))?.count || 0
    }
  }));
}

async function describeTeams(teams) {
  const grants = await Membership.aggregate([
    { $match: { teamId: { $in: teams.map((team) => team._id) }, status: 'active' } },
    {
      $group: { _id: { teamId: '$teamId', organizationId: '$organizationId' }, count: { $sum: 1 } }
    }
  ]);
  return teams.map((team) => ({
    ...dto.team(team),
    isActive: team.isActive !== false,
    activeMemberships:
      grants.find(
        (row) =>
          String(row._id.teamId) === String(team._id) &&
          String(row._id.organizationId) === String(relationId(team.organizationId))
      )?.count || 0
  }));
}

module.exports = { describeAccounts, describeOrganizations, describeTeams };
