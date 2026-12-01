const mongoose = require('mongoose');
const Organization = require('../../admin/models/organization');
const Team = require('../../admin/models/team');
const User = require('../../auth/models/user');
const Analysis = require('../../skill-gap/models/analysis');
const ResumeAnalysis = require('../../resume/models/resumeAnalysis');
const Recommendation = require('../../recommendations/models/recommendation');
const { getSettings } = require('./platformSettingsService');

const round1 = (value) => Math.round(Number(value) * 10) / 10;

const SEVERITY_ORDER = {
  exceeded: 4,
  at_limit: 3,
  near_limit: 2,
  within_limit: 1
};

const classifyCapacity = (used, limit) => {
  const safeUsed = Math.max(0, Number(used || 0));
  const safeLimit = Number(limit || 0);
  const utilizationPct = safeLimit > 0 ? round1((safeUsed / safeLimit) * 100) : null;
  const remaining = Math.max(0, safeLimit - safeUsed);
  const overage = Math.max(0, safeUsed - safeLimit);

  let status = 'within_limit';
  if (safeLimit > 0) {
    if (safeUsed > safeLimit) status = 'exceeded';
    else if (safeUsed === safeLimit) status = 'at_limit';
    else if (utilizationPct >= 80) status = 'near_limit';
  }

  return {
    used: safeUsed,
    limit: safeLimit,
    remaining,
    overage,
    utilizationPct,
    status
  };
};

const worstStatus = (...statuses) =>
  statuses.reduce(
    (worst, current) =>
      (SEVERITY_ORDER[current] || 0) > (SEVERITY_ORDER[worst] || 0) ? current : worst,
    'within_limit'
  );

/**
 * Computes platform-wide and organization-level capacity consumption against
 * persisted PlatformSettings limits (maxTeamsPerOrganization, recruiterLimitPerOrg, ai.usageLimitPerDay).
 */
const getPlatformCapacitySnapshot = async (query = {}) => {
  const settings = await getSettings();
  const maxTeamsPerOrganization = Number(settings?.organization?.maxTeamsPerOrganization || 0);
  const recruiterLimitPerOrg = Number(settings?.organization?.recruiterLimitPerOrg || 0);
  const aiUsageLimitPerDay = Number(settings?.ai?.usageLimitPerDay || 0);

  const orgIdFilter = query.organizationId
    ? new mongoose.Types.ObjectId(String(query.organizationId))
    : null;
  const statusFilter = String(query.status || '').trim();
  const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit || '20', 10) || 20));

  const now = new Date();
  const windowStartUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
  );

  const orgQuery = orgIdFilter ? { _id: orgIdFilter } : {};
  const scopedMatch = orgIdFilter ? { organizationId: orgIdFilter } : { organizationId: { $ne: null } };

  const [
    orgs,
    teamAgg,
    recruiterAgg,
    githubToday,
    resumeToday,
    recommendationsToday
  ] = await Promise.all([
    Organization.find(orgQuery)
      .select('_id name slug isSuspended createdAt')
      .sort({ name: 1, _id: 1 })
      .lean(),
    Team.aggregate([
      { $match: scopedMatch },
      {
        $group: {
          _id: '$organizationId',
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
          inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
        }
      }
    ]),
    User.aggregate([
      {
        $match: {
          ...scopedMatch,
          role: 'recruiter'
        }
      },
      {
        $group: {
          _id: '$organizationId',
          active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
          inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
        }
      }
    ]),
    Analysis.countDocuments({ createdAt: { $gte: windowStartUtc } }),
    ResumeAnalysis.countDocuments({ createdAt: { $gte: windowStartUtc } }),
    Recommendation.countDocuments({ createdAt: { $gte: windowStartUtc } })
  ]);

  const teamsByOrg = new Map(teamAgg.map((row) => [String(row._id), row]));
  const recruitersByOrg = new Map(recruiterAgg.map((row) => [String(row._id), row]));

  const evaluated = orgs.map((org) => {
    const id = String(org._id);
    const teamRow = teamsByOrg.get(id);
    const recRow = recruitersByOrg.get(id);

    const teamsUsed = Number(teamRow?.total || 0);
    const teamsActive = Number(teamRow?.active || 0);
    const teamsInactive = Number(teamRow?.inactive || 0);

    // Enforced limit counts active recruiter accounts affiliated with the org.
    const activeRecruiters = Number(recRow?.active || 0);
    const inactiveRecruiters = Number(recRow?.inactive || 0);

    const teams = {
      ...classifyCapacity(teamsUsed, maxTeamsPerOrganization),
      active: teamsActive,
      inactive: teamsInactive
    };
    const recruiters = {
      ...classifyCapacity(activeRecruiters, recruiterLimitPerOrg),
      inactive: inactiveRecruiters
    };
    const overallStatus = worstStatus(teams.status, recruiters.status);

    return {
      _id: id,
      name: org.name,
      slug: org.slug,
      isSuspended: Boolean(org.isSuspended),
      overallStatus,
      teams,
      recruiters
    };
  });

  const totals = evaluated.reduce(
    (acc, org) => {
      acc.organizations += 1;
      if (org.overallStatus === 'exceeded') acc.exceeded += 1;
      else if (org.overallStatus === 'at_limit') acc.atLimit += 1;
      else if (org.overallStatus === 'near_limit') acc.nearLimit += 1;
      else acc.withinLimit += 1;
      if (org.teams.status === 'exceeded' || org.recruiters.status === 'exceeded') {
        acc.exceededDimensions +=
          (org.teams.status === 'exceeded' ? 1 : 0) +
          (org.recruiters.status === 'exceeded' ? 1 : 0);
      }
      return acc;
    },
    {
      organizations: 0,
      withinLimit: 0,
      nearLimit: 0,
      atLimit: 0,
      exceeded: 0,
      exceededDimensions: 0
    }
  );

  evaluated.sort((left, right) => {
    const diff = (SEVERITY_ORDER[right.overallStatus] || 0) - (SEVERITY_ORDER[left.overallStatus] || 0);
    if (diff !== 0) return diff;
    return left.name.localeCompare(right.name);
  });

  const filtered = statusFilter
    ? evaluated.filter((org) => org.overallStatus === statusFilter)
    : evaluated;

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const pagedOrganizations = filtered.slice((page - 1) * limit, page * limit);

  const aiTotalUsed = githubToday + resumeToday + recommendationsToday;
  const aiDailyUsage = {
    ...classifyCapacity(aiTotalUsed, aiUsageLimitPerDay),
    windowStartUtc: windowStartUtc.toISOString(),
    breakdown: {
      githubAnalyses: githubToday,
      resumeAnalyses: resumeToday,
      recommendations: recommendationsToday
    }
  };

  return {
    generatedAt: now.toISOString(),
    limits: {
      maxTeamsPerOrganization,
      recruiterLimitPerOrg,
      aiUsageLimitPerDay
    },
    platform: {
      aiDailyUsage,
      totals
    },
    organizations: pagedOrganizations,
    total,
    page,
    totalPages
  };
};

module.exports = {
  classifyCapacity,
  getPlatformCapacitySnapshot
};
