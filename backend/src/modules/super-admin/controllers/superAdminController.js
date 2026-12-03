const dto = require('../dto/platformResponses');
const directory = require('../services/platformDirectoryService');
const { escapeRegex } = require('../../../core/utils/validation');
const { normalizeUserRole } = require('../../../core/middleware/authmiddleware');
const Organization = require('../../admin/models/organization');
const User = require('../../auth/models/user');
const Membership = require('../../admin/models/membership');
const Team = require('../../admin/models/team');
const Analysis = require('../../skill-gap/models/analysis');
const Invitation = require('../../admin/models/invitation');
const {
  getRecruiterReportingSnapshot
} = require('../../recruiter/services/hub/recruiterReportingService');
const { requireObjectId } = require('../../recruiter/utils/recruiterValidation');
const bcrypt = require('bcryptjs');
const lifecycle = require('../services/platformLifecycleService');
const {
  createAccount,
  updateAccount,
  assignRecruiterTeam
} = require('../services/accountReconciliationService');
const { validatePasswordAgainstPolicy } = require('../../auth/utils/passwordPolicy');

const parsePage = (q) => ({
  page: Math.max(1, parseInt(q.page, 10) || 1),
  limit: Math.min(100, parseInt(q.limit, 10) || 30)
});
const normalizeEmail = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();
const isTruthy = (value) => String(value || '').toLowerCase() === 'true';
const isFalsy = (value) => String(value || '').toLowerCase() === 'false';
const findTeamMemberIds = async ({ teamId, organizationId }) => {
  const team = await Team.findOne({
    _id: teamId,
    ...(organizationId && { organizationId })
  })
    .select('organizationId')
    .lean();
  if (!team) return [];
  return Membership.find({
    teamId,
    organizationId: team.organizationId,
    status: 'active'
  }).distinct('userId');
};

const intersectIdSets = (currentIds = null, nextIds = []) => {
  const normalizedNextIds = (nextIds || []).map((value) => String(value || '')).filter(Boolean);
  if (!currentIds) return normalizedNextIds;
  const nextSet = new Set(normalizedNextIds);
  return currentIds.filter((value) => nextSet.has(String(value || '')));
};
const {
  getMonthlyRange,
  countMonthly,
  buildMetricTrend,
  getAuthoritativeEntityCounts,
  mapRecentOrganization,
  mapRecentInvite,
  mapRecentDeveloper,
  mapRecentAnalysis,
  getPlatformAnalyticsData
} = require('../services/superAdminAnalyticsService');
const RecruiterMatch = require('../../recruiter/models/RecruiterMatch');
const ResumeAnalysis = require('../../resume/models/resumeAnalysis');
const Recommendation = require('../../recommendations/models/recommendation');
const { batchRecruiterMetrics } = require('../services/recruiterDirectoryMetricsService');

// ── GET /metrics ─────────────────────────────────────────────────────────────
const getPlatformMetrics = async (req, res) => {
  try {
    const [
      entities,
      totalAnalyses,
      totalResumeAnalyses,
      totalRecommendations,
      totalMatches,
      latestOrgs,
      topDevelopers,
      activeAdmins,
      recentOrganizations,
      recentRecruiterInvites,
      recentDeveloperRegistrations,
      recentAiAnalyses
    ] = await Promise.all([
      getAuthoritativeEntityCounts(),
      Analysis.countDocuments(),
      ResumeAnalysis.countDocuments(),
      Recommendation.countDocuments(),
      RecruiterMatch.countDocuments(),
      Organization.find()
        .select('_id name slug isSuspended createdAt ownerId')
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .populate('ownerId', 'name')
        .lean(),
      User.find({ role: 'developer' })
        .sort({ score: -1 })
        .limit(5)
        .select('name score careerStack')
        .lean(),
      User.find({ role: 'admin', isActive: { $ne: false } })
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .select('name organizationId createdAt')
        .lean(),
      Organization.find()
        .select('_id name slug isSuspended createdAt ownerId')
        .sort({ createdAt: -1, _id: -1 })
        .limit(4)
        .populate('ownerId', 'name')
        .lean(),
      Invitation.find({ role: 'recruiter' })
        .sort({ createdAt: -1, _id: -1 })
        .limit(4)
        .populate('organizationId', 'name')
        .select('name role status createdAt organizationId')
        .lean(),
      User.find({ role: 'developer' })
        .sort({ createdAt: -1, _id: -1 })
        .limit(4)
        .populate('organizationId', 'name')
        .select('name careerStack experienceLevel isActive createdAt organizationId')
        .lean(),
      Analysis.find()
        .sort({ createdAt: -1, _id: -1 })
        .limit(4)
        .populate('userId', 'name careerStack')
        .select('githubScore readinessScore createdAt userId')
        .lean()
    ]);

    res.json({
      generatedAt: new Date().toISOString(),
      metrics: {
        totalOrgs: entities.organizations.total,
        activeOrgs: entities.organizations.active,
        suspendedOrgs: entities.organizations.suspended,
        totalAdmins: entities.admins.total,
        activeAdmins: entities.admins.active,
        inactiveAdmins: entities.admins.inactive,
        totalRecruiters: entities.recruiters.total,
        activeRecruiters: entities.recruiters.active,
        inactiveRecruiters: entities.recruiters.inactive,
        totalDevelopers: entities.developers.total,
        activeDevelopers: entities.developers.active,
        inactiveDevelopers: entities.developers.inactive,
        totalUsers: entities.accounts.total,
        activeUsers: entities.accounts.active,
        inactiveUsers: entities.accounts.inactive,
        totalTeams: entities.teams.total,
        activeTeams: entities.teams.active,
        inactiveTeams: entities.teams.inactive,
        totalJobs: entities.jobs.total,
        openJobs: entities.jobs.open,
        closedJobs: entities.jobs.closed,
        totalMatches,
        totalAnalyses,
        totalResumeAnalyses,
        totalRecommendations,
        recentOrgs: entities.organizations.recent30d,
        recentUsers: entities.accounts.recent30d
      },
      entityBreakdown: {
        organizations: entities.organizations,
        teams: entities.teams,
        admins: entities.admins,
        recruiters: entities.recruiters,
        developers: entities.developers,
        accounts: entities.accounts,
        jobs: entities.jobs
      },
      latestOrgs: latestOrgs.map(dto.organization),
      topDevelopers: topDevelopers.map(dto.summaryAccount),
      activeAdmins: activeAdmins.map(dto.summaryAccount),
      recentActivity: {
        organizations: recentOrganizations.map(mapRecentOrganization),
        recruiterInvites: recentRecruiterInvites.map(mapRecentInvite),
        developerRegistrations: recentDeveloperRegistrations.map(mapRecentDeveloper),
        aiAnalyses: recentAiAnalyses.map(mapRecentAnalysis)
      }
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch platform metrics' });
  }
};

// ── GET /dashboard ────────────────────────────────────────────────────────────
const getDashboard = async (req, res) => {
  try {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const sixtyDaysAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    const months = getMonthlyRange(now);
    const monthStart = months[0].start;
    const monthEnd = months[months.length - 1].end;

    const [
      entities,
      totalAnalyses,
      totalResumeAnalyses,
      totalRecommendations,
      totalMatches,
      recentOrgs,
      priorOrgs,
      latestOrgs,
      topDevelopers,
      activeAdmins,
      orgMonthly,
      userMonthlyAgg,
      analysisMonthly,
      stackDist,
      topOrgs
    ] = await Promise.all([
      getAuthoritativeEntityCounts(),
      Analysis.countDocuments(),
      ResumeAnalysis.countDocuments(),
      Recommendation.countDocuments(),
      RecruiterMatch.countDocuments(),
      Organization.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
      Organization.countDocuments({ createdAt: { $gte: sixtyDaysAgo, $lt: thirtyDaysAgo } }),
      Organization.find()
        .select('_id name slug isSuspended createdAt ownerId')
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .populate('ownerId', 'name')
        .lean(),
      User.find({ role: 'developer' })
        .sort({ score: -1 })
        .limit(5)
        .select('name score careerStack experienceLevel')
        .lean(),
      User.find({ role: 'admin', isActive: { $ne: false } })
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .select('name organizationId createdAt')
        .lean(),
      countMonthly(Organization, {}, months),
      User.aggregate([
        {
          $match: {
            role: { $in: ['admin', 'recruiter', 'developer'] },
            createdAt: { $gte: monthStart, $lt: monthEnd }
          }
        },
        {
          $group: {
            _id: {
              month: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'UTC' } },
              role: '$role'
            },
            count: { $sum: 1 }
          }
        }
      ]),
      countMonthly(Analysis, {}, months),
      User.aggregate([
        { $match: { role: 'developer', careerStack: { $nin: [null, ''] } } },
        { $group: { _id: '$careerStack', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } }
      ]),
      Membership.aggregate([
        { $match: { status: 'active', teamId: null } },
        { $group: { _id: '$organizationId', memberCount: { $sum: 1 } } },
        { $lookup: { from: 'organizations', localField: '_id', foreignField: '_id', as: 'org' } },
        { $unwind: '$org' },
        { $project: { _id: 0, name: '$org.name', memberCount: 1, isSuspended: '$org.isSuspended' } },
        { $sort: { memberCount: -1, name: 1 } },
        { $limit: 5 }
      ])
    ]);

    const userMonthMap = new Map(
      userMonthlyAgg.map((row) => [`${row._id.role}:${row._id.month}`, row.count])
    );
    const adminMonthly = months.map((month) => userMonthMap.get(`admin:${month.key}`) || 0);
    const recruiterMonthly = months.map((month) => userMonthMap.get(`recruiter:${month.key}`) || 0);
    const developerMonthly = months.map((month) => userMonthMap.get(`developer:${month.key}`) || 0);

    const platformGrowth = buildMetricTrend(recentOrgs, priorOrgs);

    const roleDistribution = [
      { role: 'Admins', count: entities.admins.total },
      { role: 'Recruiters', count: entities.recruiters.total },
      { role: 'Developers', count: entities.developers.total }
    ];

    res.json({
      generatedAt: now.toISOString(),
      metrics: {
        totalOrgs: entities.organizations.total,
        activeOrgs: entities.organizations.active,
        suspendedOrgs: entities.organizations.suspended,
        totalAdmins: entities.admins.total,
        activeAdmins: entities.admins.active,
        inactiveAdmins: entities.admins.inactive,
        totalRecruiters: entities.recruiters.total,
        activeRecruiters: entities.recruiters.active,
        inactiveRecruiters: entities.recruiters.inactive,
        totalDevelopers: entities.developers.total,
        activeDevelopers: entities.developers.active,
        inactiveDevelopers: entities.developers.inactive,
        totalUsers: entities.accounts.total,
        activeUsers: entities.accounts.active,
        inactiveUsers: entities.accounts.inactive,
        totalTeams: entities.teams.total,
        activeTeams: entities.teams.active,
        inactiveTeams: entities.teams.inactive,
        totalJobs: entities.jobs.total,
        openJobs: entities.jobs.open,
        closedJobs: entities.jobs.closed,
        totalMatches,
        totalAnalyses,
        totalResumeAnalyses,
        totalRecommendations,
        recentOrgs,
        recentUsers: entities.accounts.recent30d,
        platformGrowth
      },
      entityBreakdown: {
        organizations: entities.organizations,
        teams: entities.teams,
        admins: entities.admins,
        recruiters: entities.recruiters,
        developers: entities.developers,
        accounts: entities.accounts,
        jobs: entities.jobs
      },
      latestOrgs: latestOrgs.map(dto.organization),
      topDevelopers: topDevelopers.map(dto.summaryAccount),
      activeAdmins: activeAdmins.map(dto.summaryAccount),
      charts: {
        monthLabels: months.map((m) => m.label),
        userGrowth: {
          organizations: orgMonthly,
          admins: adminMonthly,
          recruiters: recruiterMonthly,
          developers: developerMonthly
        },
        analysisGrowth: analysisMonthly,
        roleDistribution,
        stackDistribution: stackDist.map((s) => ({ stack: s._id, count: s.count })),
        topOrgs
      }
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch dashboard' });
  }
};

// ── GET /analytics ────────────────────────────────────────────────────────────
const getAnalytics = async (req, res) => {
  try {
    const payload = await getPlatformAnalyticsData(req.query);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch analytics' });
  }
};

// ── GET /organizations ────────────────────────────────────────────────────────
const getAllOrganizations = async (req, res) => {
  try {
    const { page, limit } = parsePage(req.query);
    const filter = {};
    if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: 'i' };
    if (req.query.suspended === 'true') filter.isSuspended = true;
    if (req.query.suspended === 'false') filter.isSuspended = false;

    const [organizations, total] = await Promise.all([
      Organization.find(filter)
        .select('_id name slug isSuspended createdAt ownerId')
        .sort({
          [req.query.sort || 'createdAt']: req.query.sortOrder === 'asc' ? 1 : -1,
          _id: req.query.sortOrder === 'asc' ? 1 : -1
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('ownerId', 'name')
        .lean(),
      Organization.countDocuments(filter)
    ]);
    res.json({
      organizations: await directory.describeOrganizations(organizations),
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch organizations' });
  }
};

const suspendOrganization = async (req, res) => {
  try {
    const org = await lifecycle.setOrganizationSuspended(
      req.params.id,
      true,
      req.platformAuditContext
    );
    req.platformAuditRecorded = Boolean(req.platformAuditContext);
    res.json({ organization: dto.organization(org) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    res.status(500).json({ message: 'Failed to suspend organization' });
  }
};

const activateOrganization = async (req, res) => {
  try {
    const org = await lifecycle.setOrganizationSuspended(
      req.params.id,
      false,
      req.platformAuditContext
    );
    req.platformAuditRecorded = Boolean(req.platformAuditContext);
    res.json({ organization: dto.organization(org) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    res.status(500).json({ message: 'Failed to activate organization' });
  }
};

// ── GET /admins ───────────────────────────────────────────────────────────────
const getAllAdmins = async (req, res) => {
  try {
    const { page, limit } = parsePage(req.query);
    const filter = { role: 'admin' };
    if (req.query.affiliationId) filter.organizationId = req.query.affiliationId;
    if (req.query.search)
      filter.$or = [
        { name: { $regex: escapeRegex(req.query.search), $options: 'i' } },
        { email: { $regex: escapeRegex(req.query.search), $options: 'i' } }
      ];
    if (req.query.organizationId) {
      filter.organizationId = req.query.organizationId;
      if (req.query.affiliationId) filter.$and = [{ organizationId: req.query.affiliationId }];
    }
    if (isTruthy(req.query.active)) filter.isActive = { $ne: false };
    if (isFalsy(req.query.active)) filter.isActive = false;
    if (req.query.teamId) {
      const teamMemberIds = await findTeamMemberIds(req.query);
      filter._id = { $in: teamMemberIds };
    }

    const [admins, total] = await Promise.all([
      User.find(filter)
        .select(dto.directoryProjection)
        .populate('organizationId', 'name')
        .sort({
          [req.query.sort || 'createdAt']: req.query.sortOrder === 'asc' ? 1 : -1,
          _id: req.query.sortOrder === 'asc' ? 1 : -1
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter)
    ]);
    res.json({
      admins: await directory.describeAccounts(admins),
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch admins' });
  }
};

// ── GET /recruiters ───────────────────────────────────────────────────────────
const getAllRecruiters = async (req, res) => {
  try {
    const { page, limit } = parsePage(req.query);
    const filter = { role: 'recruiter' };
    if (req.query.affiliationId) filter.organizationId = req.query.affiliationId;
    let scopedIds = null;
    // basic text search
    if (req.query.search)
      filter.$or = [
        { name: { $regex: escapeRegex(req.query.search), $options: 'i' } },
        { email: { $regex: escapeRegex(req.query.search), $options: 'i' } }
      ];
    if (isTruthy(req.query.active)) filter.isActive = { $ne: false };
    if (isFalsy(req.query.active)) filter.isActive = false;
    // organization scope
    if (req.query.organizationId) {
      const ids = await Membership.find({
        organizationId: req.query.organizationId,
        status: 'active'
      }).distinct('userId');
      scopedIds = intersectIdSets(scopedIds, ids);
    }
    // team scope
    if (req.query.teamId) {
      const teamMemberIds = await findTeamMemberIds(req.query);
      scopedIds = intersectIdSets(scopedIds, teamMemberIds);
    }
    // stack/experience filter
    if (req.query.stack) filter.careerStack = req.query.stack;
    // joined date range
    if (req.query.joinedFrom || req.query.joinedTo) {
      filter.createdAt = {};
      if (req.query.joinedFrom) filter.createdAt.$gte = new Date(req.query.joinedFrom);
      if (req.query.joinedTo) filter.createdAt.$lte = new Date(req.query.joinedTo);
    }
    // sorting
    const sortField = req.query.sort || 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
    if (scopedIds) filter._id = { $in: scopedIds };

    const isDerivedSort = sortField === 'activityScore' || sortField === 'hiringRate';
    let recruiters = [];
    let total = 0;
    let metricsById = null;

    if (isDerivedSort) {
      const candidates = await User.find(filter)
        .select('_id name organizationId createdAt')
        .lean();
      total = candidates.length;
      if (total > 0) {
        metricsById = await batchRecruiterMetrics(candidates);
        candidates.sort((left, right) => {
          const leftScore = Number(metricsById.get(String(left._id))?.[sortField] ?? 0);
          const rightScore = Number(metricsById.get(String(right._id))?.[sortField] ?? 0);
          if (leftScore !== rightScore) return (leftScore - rightScore) * sortOrder;
          const nameCmp = String(left.name || '').localeCompare(String(right.name || ''));
          if (nameCmp !== 0) return nameCmp;
          return String(left._id).localeCompare(String(right._id));
        });
        const pageIds = candidates
          .slice((page - 1) * limit, page * limit)
          .map((candidate) => candidate._id);
        const hydrated = pageIds.length
          ? await User.find({ _id: { $in: pageIds } })
              .select(dto.directoryProjection)
              .populate('organizationId', 'name')
              .lean()
          : [];
        const byId = new Map(hydrated.map((row) => [String(row._id), row]));
        recruiters = pageIds.map((id) => byId.get(String(id))).filter(Boolean);
      }
    } else {
      [recruiters, total] = await Promise.all([
        User.find(filter)
          .select(dto.directoryProjection)
          .populate('organizationId', 'name')
          .sort({ [sortField]: sortOrder, _id: sortOrder })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        User.countDocuments(filter)
      ]);
      metricsById = await batchRecruiterMetrics(recruiters);
    }

    // enrich each recruiter in two bounded queries instead of N+1 per-row queries
    const pageRecruiterIds = recruiters.map((rec) => rec._id);
    const [accounts, teamMemberships] = await Promise.all([
      directory.describeAccounts(recruiters),
      pageRecruiterIds.length
        ? Membership.find({
            userId: { $in: pageRecruiterIds },
            teamId: { $ne: null },
            status: 'active'
          })
            .populate('teamId', 'name organizationId')
            .lean()
        : Promise.resolve([])
    ]);
    const teamsByRecruiter = new Map();
    for (const membership of teamMemberships) {
      if (!membership.teamId) continue;
      const orgKey = String(membership.organizationId || '');
      const teamOrgKey = String(membership.teamId.organizationId || '');
      if (!orgKey || orgKey !== teamOrgKey) continue;
      const key = `${membership.userId}:${orgKey}`;
      if (!teamsByRecruiter.has(key)) teamsByRecruiter.set(key, []);
      teamsByRecruiter.get(key).push({ _id: membership.teamId._id, name: membership.teamId.name });
    }

    const enriched = recruiters.map((rec, index) => {
      const orgId = rec.organizationId?._id ? String(rec.organizationId._id) : null;
      const assignedTeams = orgId ? teamsByRecruiter.get(`${rec._id}:${orgId}`) || [] : [];
      const analytics = metricsById?.get(String(rec._id)) || {
        totalCandidatesAnalyzed: 0,
        matchesGenerated: 0,
        hiringRate: 0,
        activityScore: 0,
        lastActive: rec.createdAt || null
      };

      return {
        ...accounts[index],
        organizationName: rec?.organizationId?.name,
        assignedTeams,
        ...dto.reporting(analytics),
        status: rec.isActive !== false ? 'Active' : 'Inactive',
        applicationRoute: '/super-admin/users/' + rec._id
      };
    });

    res.json({ recruiters: enriched, total, page, totalPages: Math.ceil(total / limit) || 1 });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch recruiters' });
  }
};

// ── GET /recruiters/:id/analytics ─────────────────────────────────────────────
const getRecruiterAnalytics = async (req, res) => {
  try {
    const recruiterId = requireObjectId(req.params.id, 'recruiterId');
    const recruiter = await User.findOne({ _id: recruiterId, role: 'recruiter' })
      .select(dto.directoryProjection)
      .lean();
    if (!recruiter) return res.status(404).json({ message: 'Recruiter not found.' });
    const analytics = await getRecruiterReportingSnapshot(recruiter);
    return res.json({ recruiter: dto.account(recruiter), analytics: dto.reporting(analytics) });
  } catch (error) {
    return res
      .status([400, 403, 404, 409].includes(error.statusCode) ? error.statusCode : 500)
      .json({
        message: 'Failed to fetch recruiter analytics.'
      });
  }
};

// ── POST /recruiters/:id/teams ───────────────────────────────────────────────
const assignTeamToRecruiter = async (req, res) => {
  try {
    const result = await assignRecruiterTeam(
      req.params.id,
      req.body.teamId,
      req.platformAuditContext
    );
    req.platformAuditRecorded = Boolean(req.platformAuditContext);
    return res.status(result.existing ? 200 : 201).json({
      ...(result.existing ? { message: 'Already assigned' } : {}),
      membership: dto.membership(result.membership)
    });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    if (err.code === 11000)
      return res.status(409).json({ message: 'The record conflicts with existing data.' });
    if (err.name === 'ValidationError')
      return res.status(400).json({ message: 'Invalid platform request.' });
    res.status(500).json({ message: 'Failed to assign team to recruiter' });
  }
};

// ── DELETE /recruiters/:id/teams/:teamId ───────────────────────────────────
const removeRecruiterTeam = async (req, res) => {
  try {
    await lifecycle.removeRecruiterTeam(req.params.id, req.params.teamId, req.platformAuditContext);
    req.platformAuditRecorded = Boolean(req.platformAuditContext);
    res.json({ success: true });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    res.status(500).json({ message: 'Failed to remove recruiter from team' });
  }
};

// ── DELETE /users/:id ────────────────────────────────────────────────
const deleteUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select(dto.directoryProjection + ' sessionRevision')
      .lean();
    if (!user) return res.status(404).json({ message: 'User not found.' });
    if (normalizeUserRole(user.role) === 'super_admin')
      return res.status(403).json({ message: 'Cannot delete super admin.' });

    await require('../services/accountDeletionService').deleteAccount(
      user,
      req.platformAuditContext
    );
    req.platformAuditRecorded = Boolean(req.platformAuditContext);

    return res.json({ message: 'User deleted successfully.' });
  } catch (err) {
    const status = err.statusCode || err.status;
    if ([403, 404, 409].includes(status)) return res.status(status).json({ message: err.message });
    return res.status(500).json({ message: 'Failed to delete user.' });
  }
};

// ── GET /developers ───────────────────────────────────────────────────────────
const getAllDevelopers = async (req, res) => {
  try {
    const { page, limit } = parsePage(req.query);
    const filter = { role: 'developer' };
    if (req.query.affiliationId) filter.organizationId = req.query.affiliationId;
    let scopedIds = null;
    if (req.query.search)
      filter.$or = [
        { name: { $regex: escapeRegex(req.query.search), $options: 'i' } },
        { email: { $regex: escapeRegex(req.query.search), $options: 'i' } }
      ];
    if (req.query.careerStack) filter.careerStack = req.query.careerStack;
    if (req.query.experienceLevel) filter.experienceLevel = req.query.experienceLevel;
    if (isTruthy(req.query.active)) filter.isActive = { $ne: false };
    if (isFalsy(req.query.active)) filter.isActive = false;
    if (req.query.organizationId) {
      const ids = await Membership.find({
        organizationId: req.query.organizationId,
        status: 'active'
      }).distinct('userId');
      scopedIds = intersectIdSets(scopedIds, ids);
    }
    if (req.query.teamId) {
      const teamMemberIds = await findTeamMemberIds(req.query);
      scopedIds = intersectIdSets(scopedIds, teamMemberIds);
    }
    if (scopedIds) filter._id = { $in: scopedIds };

    const [developers, total] = await Promise.all([
      User.find(filter)
        .select(dto.directoryProjection)
        .populate('organizationId', 'name')
        .sort({
          [req.query.sort || 'score']: req.query.sortOrder === 'asc' ? 1 : -1,
          _id: req.query.sortOrder === 'asc' ? 1 : -1
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter)
    ]);
    res.json({
      developers: await directory.describeAccounts(developers),
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch developers' });
  }
};

// ── GET /teams ────────────────────────────────────────────────────────────────
const getAllTeams = async (req, res) => {
  try {
    const { page, limit } = parsePage(req.query);
    const filter = {};
    if (req.query.organizationId) filter.organizationId = req.query.organizationId;
    if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: 'i' };

    const [teams, total] = await Promise.all([
      Team.find(filter)
        .select('_id name slug isActive createdAt organizationId')
        .sort({
          [req.query.sort || 'createdAt']: req.query.sortOrder === 'asc' ? 1 : -1,
          _id: req.query.sortOrder === 'asc' ? 1 : -1
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('organizationId', 'name')
        .lean(),
      Team.countDocuments(filter)
    ]);
    res.json({
      teams: await directory.describeTeams(teams),
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch teams' });
  }
};

// ── PATCH /users/:id/toggle-active ───────────────────────────────────────────
const toggleUserActive = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select(dto.directoryProjection + ' sessionRevision')
      .lean();
    if (!user) return res.status(404).json({ message: 'User not found.' });
    if (normalizeUserRole(user.role) === 'super_admin')
      return res.status(403).json({ message: 'Cannot deactivate super admin.' });
    const deactivating = user.isActive !== false;
    const updated = await updateAccount({
      before: user,
      update: { isActive: !deactivating },
      invalidatesSessions: deactivating,
      projection: dto.directoryProjection,
      populateOrganization: false,
      audit: req.platformAuditContext
    });
    req.platformAuditRecorded = Boolean(req.platformAuditContext);
    res.json({ user: dto.account(updated) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    res.status(500).json({ message: 'Failed to toggle user status' });
  }
};

// ── GET /users/:id (full details) ──────────────────────────────────────────────
const getUserDetails = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select(dto.accountProjection)
      .populate('organizationId', 'name isSuspended createdAt')
      .lean();

    if (!user) return res.status(404).json({ message: 'User not found.' });

    const memberships = await Membership.find({ userId: user._id, status: 'active' })
      .populate('organizationId', 'name')
      .populate('teamId', 'name')
      .sort({ updatedAt: -1 })
      .lean();

    const [account] = await directory.describeAccounts([user]);
    return res.json({
      user: {
        ...dto.accountDetail(user),
        hasDirectOrganizationMembership: account.hasDirectOrganizationMembership,
        directOrganizationMembershipStatus: account.directOrganizationMembershipStatus,
        directOrganizationMembershipRole: account.directOrganizationMembershipRole
      },
      memberships: memberships.map(dto.membership)
    });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to fetch user details' });
  }
};

// ── POST /users (create admin/recruiter/developer) ─────────────────────────────
const createUser = async (req, res) => {
  try {
    const role = String(req.body.role || '').toLowerCase();
    if (!['admin', 'recruiter', 'developer'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role.' });
    }

    const name = String(req.body.name || '').trim();
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const organizationId = req.body.organizationId || null;

    if (!name) return res.status(400).json({ message: 'Name is required.' });
    if (!email) return res.status(400).json({ message: 'Email is required.' });
    const passwordPolicy = validatePasswordAgainstPolicy(password);
    if (!passwordPolicy.valid) return res.status(400).json({ message: passwordPolicy.message });

    const existing = await User.findOne({ email }).select('_id').lean();
    if (existing) return res.status(409).json({ message: 'Email already exists.' });

    const hashed = await bcrypt.hash(password, 10);

    const created = await createAccount(
      {
        name,
        email,
        password: hashed,
        role,
        isVerified: true,
        isActive: true,
        organizationId: organizationId || null,
        careerStack: req.body.careerStack || undefined,
        experienceLevel: req.body.experienceLevel || undefined
      },
      dto.directoryProjection,
      req.platformAuditContext
    );
    req.platformAuditRecorded = Boolean(req.platformAuditContext);

    return res.status(201).json({ user: dto.account(created) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    if (err.code === 11000)
      return res.status(409).json({ message: 'The record conflicts with existing data.' });
    if (err.name === 'ValidationError')
      return res.status(400).json({ message: 'Invalid platform request.' });
    return res.status(500).json({ message: 'Failed to create user' });
  }
};

// ── PATCH /users/:id (edit user) ───────────────────────────────────────────────
const updateUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select(dto.directoryProjection + ' sessionRevision')
      .lean();
    if (!user) return res.status(404).json({ message: 'User not found.' });
    if (normalizeUserRole(user.role) === 'super_admin')
      return res.status(403).json({ message: 'Cannot modify super admin.' });

    const update = {};

    if (req.body.name !== undefined) update.name = String(req.body.name || '').trim();
    if (req.body.email !== undefined) update.email = normalizeEmail(req.body.email);
    if (req.body.phoneNumber !== undefined) update.phoneNumber = String(req.body.phoneNumber || '');
    if (req.body.countryCode !== undefined) update.countryCode = String(req.body.countryCode || '');
    if (req.body.githubUsername !== undefined)
      update.githubUsername = String(req.body.githubUsername || '');
    if (req.body.linkedin !== undefined) update.linkedin = String(req.body.linkedin || '');
    if (req.body.website !== undefined) update.website = String(req.body.website || '');
    if (req.body.bio !== undefined) update.bio = String(req.body.bio || '');
    if (req.body.location !== undefined) update.location = String(req.body.location || '');
    if (req.body.jobTitle !== undefined) update.jobTitle = String(req.body.jobTitle || '');
    if (req.body.careerStack !== undefined) update.careerStack = req.body.careerStack;
    if (req.body.experienceLevel !== undefined) update.experienceLevel = req.body.experienceLevel;
    if (req.body.isActive !== undefined) update.isActive = Boolean(req.body.isActive);

    if (req.body.role !== undefined) {
      const nextRole = String(req.body.role || '').toLowerCase();
      if (!['admin', 'recruiter', 'developer'].includes(nextRole)) {
        return res.status(400).json({ message: 'Invalid role.' });
      }
      update.role = nextRole;
    }

    const nextOrgId =
      req.body.organizationId === undefined ? user.organizationId : req.body.organizationId || null;
    update.organizationId = nextOrgId;

    if (req.body.password) {
      const nextPassword = String(req.body.password);
      const passwordPolicy = validatePasswordAgainstPolicy(nextPassword);
      if (!passwordPolicy.valid) return res.status(400).json({ message: passwordPolicy.message });
      update.password = await bcrypt.hash(nextPassword, 10);
    }

    // Ensure email uniqueness on change
    if (update.email && update.email !== user.email) {
      const existing = await User.findOne({ email: update.email }).select('_id').lean();
      if (existing) return res.status(409).json({ message: 'Email already exists.' });
    }

    const invalidatesSessions =
      (update.isActive === false && user.isActive !== false) ||
      (update.role !== undefined && update.role !== user.role) ||
      String(nextOrgId || '') !== String(user.organizationId || '') ||
      (update.email !== undefined && update.email !== user.email) ||
      update.password !== undefined;
    const updated = await updateAccount({
      before: user,
      update,
      invalidatesSessions,
      projection: dto.directoryProjection,
      audit: req.platformAuditContext
    });
    req.platformAuditRecorded = Boolean(req.platformAuditContext);

    return res.json({ user: dto.account(updated) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ message: err.message });
    if (err.code === 11000)
      return res.status(409).json({ message: 'The record conflicts with existing data.' });
    if (err.name === 'ValidationError')
      return res.status(400).json({ message: 'Invalid platform request.' });
    return res.status(500).json({ message: 'Failed to update user' });
  }
};

module.exports = {
  getPlatformMetrics,
  getDashboard,
  getAnalytics,
  getAllOrganizations,
  suspendOrganization,
  activateOrganization,
  getAllAdmins,
  getAllRecruiters,
  getAllDevelopers,
  getAllTeams,
  toggleUserActive,
  getUserDetails,
  createUser,
  updateUser,
  deleteUser,
  getRecruiterAnalytics,
  assignTeamToRecruiter,
  removeRecruiterTeam
};
