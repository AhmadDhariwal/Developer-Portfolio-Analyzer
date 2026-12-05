/**
 * Super Admin Analytics Service
 * Authoritative platform-wide counts, UTC windowing, time-series aggregation, metric registry, and analytics builders.
 */

const mongoose = require('mongoose');
const Organization = require('../../admin/models/organization');
const User = require('../../auth/models/user');
const Job = require('../../recruiter/models/Job');
const RecruiterMatch = require('../../recruiter/models/RecruiterMatch');
const Membership = require('../../admin/models/membership');
const Team = require('../../admin/models/team');
const Analysis = require('../../skill-gap/models/analysis');
const ResumeAnalysis = require('../../resume/models/resumeAnalysis');
const Recommendation = require('../../recommendations/models/recommendation');
const AuditLog = require('../../admin/models/auditLog');
const {
  successfulAnalysisFilter,
  reportingPercentage,
  loadRecruiterMetricFacts
} = require('../../recruiter/services/hub/recruiterReportingService');
const { registry } = require('../../../core/observability/metricsService');

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

const round1 = (value) => Math.round(Number(value) * 10) / 10;

const formatUtcMonthLabel = (year, monthIndex) =>
  `${MONTH_NAMES[monthIndex]} ${String(year).slice(-2)}`;

const formatUtcMonthLongLabel = (year, monthIndex) => `${MONTH_NAMES[monthIndex]} ${year}`;

const formatUtcDayLabel = (date) => `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}`;

const getMonthlyRange = (referenceDate = new Date()) => {
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const start = new Date(
      Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() - i, 1)
    );
    const end = new Date(
      Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() - i + 1, 1)
    );
    months.push({
      key: start.toISOString().slice(0, 7),
      start,
      end,
      label: formatUtcMonthLabel(start.getUTCFullYear(), start.getUTCMonth())
    });
  }
  return months;
};

const countMonthly = async (Model, filter = {}, months = getMonthlyRange()) => {
  if (!months.length) return [];
  const start = months[0].start;
  const end = months[months.length - 1].end;
  const rows = await Model.aggregate([
    { $match: { ...filter, createdAt: { $gte: start, $lt: end } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'UTC' } },
        count: { $sum: 1 }
      }
    }
  ]);
  const byMonth = new Map(rows.map((row) => [row._id, row.count]));
  return months.map((month) => byMonth.get(month.key) || 0);
};

const toObjectId = (value) => {
  try {
    return value ? new mongoose.Types.ObjectId(String(value)) : null;
  } catch {
    return null;
  }
};

const parseDate = (value, fallback = null, { endOfDay = false } = {}) => {
  if (!value) return fallback;
  const raw = String(value).trim();
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return fallback;
  if (endOfDay && raw.length === 10) {
    return new Date(parsed + DAY_MS - 1);
  }
  return new Date(parsed);
};

const buildAnalyticsWindow = (query = {}) => {
  const now = new Date();
  const hasExplicitRange = Boolean(query.dateFrom || query.dateTo);
  const end = query.dateTo ? parseDate(query.dateTo, now, { endOfDay: true }) : now;
  const parsedStart = query.dateFrom ? parseDate(query.dateFrom, null) : null;
  const endUtcDayStart = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const defaultStart = new Date(endUtcDayStart - 29 * DAY_MS);
  const effectiveStart = parsedStart || defaultStart;

  const startDayMs = Date.UTC(
    effectiveStart.getUTCFullYear(),
    effectiveStart.getUTCMonth(),
    effectiveStart.getUTCDate()
  );
  const spanDays = Math.max(1, Math.floor((endUtcDayStart - startDayMs) / DAY_MS) + 1);
  const windowDurationMs = Math.max(DAY_MS, end.getTime() - effectiveStart.getTime() + 1);
  const compareEnd = new Date(effectiveStart.getTime() - 1);
  const compareStart = new Date(effectiveStart.getTime() - windowDurationMs);
  const granularity = spanDays <= 62 ? 'day' : 'month';

  return {
    hasExplicitRange,
    start: effectiveStart,
    end,
    compareStart,
    compareEnd,
    spanDays,
    granularity
  };
};

const buildBuckets = (start, end, granularity) => {
  const buckets = [];
  if (granularity === 'month') {
    let year = start.getUTCFullYear();
    let month = start.getUTCMonth();
    const endYear = end.getUTCFullYear();
    const endMonth = end.getUTCMonth();
    while (year < endYear || (year === endYear && month <= endMonth)) {
      const bucketStart = new Date(Date.UTC(year, month, 1));
      const bucketEnd = new Date(Date.UTC(year, month + 1, 1));
      buckets.push({
        key: bucketStart.toISOString().slice(0, 7),
        label: formatUtcMonthLongLabel(bucketStart.getUTCFullYear(), bucketStart.getUTCMonth()),
        start: bucketStart,
        end: bucketEnd
      });
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
    }
    return buckets;
  }

  let dayMs = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const endDayMs = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  while (dayMs <= endDayMs) {
    const bucketStart = new Date(dayMs);
    const bucketEnd = new Date(dayMs + DAY_MS);
    buckets.push({
      key: bucketStart.toISOString().slice(0, 10),
      label: formatUtcDayLabel(bucketStart),
      start: bucketStart,
      end: bucketEnd
    });
    dayMs += DAY_MS;
  }

  return buckets;
};

const buildDateMatch = (field, start, end) => ({
  [field]: { $gte: start, $lte: end }
});

const buildUserScopeMatch = (filters = {}) => {
  const match = {};
  const organizationId = toObjectId(filters.organizationId);
  if (organizationId) match.organizationId = organizationId;
  if (filters.role) match.role = filters.role;
  if (filters.stack) match.careerStack = filters.stack;
  return match;
};

const buildUserMatchExpr = (filters = {}) => {
  const clauses = [];
  const organizationId = toObjectId(filters.organizationId);
  if (organizationId) clauses.push({ $eq: ['$organizationId', organizationId] });
  if (filters.role) clauses.push({ $eq: ['$role', filters.role] });
  if (filters.stack) clauses.push({ $eq: ['$careerStack', filters.stack] });
  return clauses;
};

const buildTimeSeries = async (Model, match, buckets, field = 'createdAt') => {
  if (!buckets.length) return [];
  const result = await Model.aggregate([
    {
      $match: {
        ...match,
        [field]: { $gte: buckets[0].start, $lt: buckets[buckets.length - 1].end }
      }
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: buckets[0].key.length === 7 ? '%Y-%m' : '%Y-%m-%d',
            date: `$${field}`,
            timezone: 'UTC'
          }
        },
        count: { $sum: 1 }
      }
    }
  ]);

  const counts = new Map(result.map((entry) => [entry._id, entry.count]));
  return buckets.map((bucket) => counts.get(bucket.key) || 0);
};

const collectUserIds = async (filters = {}) => {
  const match = buildUserScopeMatch(filters);
  const users = await User.find(match).select('_id').lean();
  return { users, userIds: users.map((user) => user._id) };
};

const getProfileCompletion = (user) => {
  const fields = [
    user?.name,
    user?.email,
    user?.bio,
    user?.githubUsername,
    user?.linkedin,
    user?.website,
    user?.location,
    user?.jobTitle,
    user?.careerStack,
    user?.experienceLevel
  ];
  const completed = fields.filter((value) => String(value || '').trim().length > 0).length;
  return Math.round((completed / fields.length) * 100);
};

const buildMetricTrend = (current, previous) => {
  if (previous > 0) {
    return round1(((current - previous) / previous) * 100);
  }
  if (current === 0) return 0;
  return null;
};

const buildTrendStatus = (current, previous) => {
  if (previous > 0) return 'comparable';
  if (current === 0) return 'no_activity';
  return 'no_prior_baseline';
};

const getMetricRegistrySnapshot = async () => {
  const metrics = await registry.getMetricsAsJSON();
  const metricMap = new Map(metrics.map((metric) => [metric.name, metric]));

  const requests = metricMap.get('dpa_http_requests_total');
  const errors = metricMap.get('dpa_http_errors_total');
  const duration = metricMap.get('dpa_http_request_duration_ms');

  const totalRequests = (requests?.values || []).reduce(
    (sum, row) => sum + Number(row.value || 0),
    0
  );
  const failedRequests = (errors?.values || []).reduce(
    (sum, row) => sum + Number(row.value || 0),
    0
  );
  const durationSum = Number(
    (duration?.values || []).find((row) => row.metricName?.endsWith('_sum'))?.value || 0
  );
  const durationCount = Number(
    (duration?.values || []).find((row) => row.metricName?.endsWith('_count'))?.value || 0
  );
  const avgResponseTime =
    durationCount > 0 ? Math.round((durationSum / durationCount) * 100) / 100 : null;

  const responseBuckets = (duration?.values || []).filter((row) => row.labels?.le);
  const percentile95 = (() => {
    if (!responseBuckets.length || durationCount <= 0) return null;
    const sorted = responseBuckets
      .map((row) => ({
        upper: row.labels.le === '+Inf' ? Number.POSITIVE_INFINITY : Number(row.labels.le),
        value: Number(row.value || 0)
      }))
      .sort((a, b) => a.upper - b.upper);
    const threshold = durationCount * 0.95;
    const match = sorted.find(
      (bucket) => bucket.value >= threshold && Number.isFinite(bucket.upper)
    );
    return match ? Math.round(match.upper) : null;
  })();

  return {
    sampleStatus: totalRequests > 0 ? 'sampled' : 'no_samples',
    totalRequests,
    failedRequests,
    errorRate: totalRequests > 0 ? round1((failedRequests / totalRequests) * 100) : null,
    avgResponseTime,
    p95ResponseTime: percentile95
  };
};

const PROFILE_FIELDS = [
  'name',
  'email',
  'bio',
  'githubUsername',
  'linkedin',
  'website',
  'location',
  'jobTitle',
  'careerStack',
  'experienceLevel'
];

const profileCompletionExpr = {
  $round: [
    {
      $multiply: [
        {
          $divide: [
            {
              $sum: PROFILE_FIELDS.map((field) => ({
                $cond: [
                  {
                    $gt: [
                      {
                        $strLenCP: {
                          $trim: {
                            input: { $ifNull: [`$${field}`, ''] }
                          }
                        }
                      },
                      0
                    ]
                  },
                  1,
                  0
                ]
              }))
            },
            PROFILE_FIELDS.length
          ]
        },
        100
      ]
    },
    0
  ]
};

/**
 * Computes consistent platform-wide or organization-scoped entity counts across
 * /metrics, /dashboard, /analytics, and Super Admin directories.
 */
const getAuthoritativeEntityCounts = async (filters = {}) => {
  const organizationId = toObjectId(filters.organizationId);
  const orgMatch = organizationId ? { _id: organizationId } : {};
  const teamMatch = organizationId ? { organizationId } : {};
  const userMatch = buildUserScopeMatch(filters);
  const thirtyDaysAgo = new Date(Date.now() - 30 * DAY_MS);

  const [orgSummary, teamSummary, userSummary, jobSummary, recentManagedUsers] = await Promise.all([
    Organization.aggregate([
      { $match: orgMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $ne: ['$isSuspended', true] }, 1, 0] } },
          suspended: { $sum: { $cond: [{ $eq: ['$isSuspended', true] }, 1, 0] } },
          recent30d: {
            $sum: { $cond: [{ $gte: ['$createdAt', thirtyDaysAgo] }, 1, 0] }
          }
        }
      }
    ]),
    Team.aggregate([
      { $match: teamMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
          inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
        }
      }
    ]),
    User.aggregate([
      { $match: userMatch },
      {
        $group: {
          _id: '$role',
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
          inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
        }
      }
    ]),
    Job.aggregate([
      { $match: organizationId ? { organizationId } : {} },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          open: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
          closed: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } }
        }
      }
    ]),
    User.countDocuments({
      ...userMatch,
      role: { $in: ['admin', 'recruiter', 'developer'] },
      createdAt: { $gte: thirtyDaysAgo }
    })
  ]);

  const roleMap = new Map(userSummary.map((row) => [row._id, row]));
  const readRole = (roleName) => {
    const row = roleMap.get(roleName);
    return {
      total: Number(row?.total || 0),
      active: Number(row?.active || 0),
      inactive: Number(row?.inactive || 0)
    };
  };

  const admins = readRole('admin');
  const recruiters = readRole('recruiter');
  const developers = readRole('developer');
  const superAdmins = readRole('super_admin');

  const organizations = {
    total: Number(orgSummary[0]?.total || 0),
    active: Number(orgSummary[0]?.active || 0),
    suspended: Number(orgSummary[0]?.suspended || 0),
    recent30d: Number(orgSummary[0]?.recent30d || 0)
  };
  const teams = {
    total: Number(teamSummary[0]?.total || 0),
    active: Number(teamSummary[0]?.active || 0),
    inactive: Number(teamSummary[0]?.inactive || 0)
  };
  const jobs = {
    total: Number(jobSummary[0]?.total || 0),
    open: Number(jobSummary[0]?.open || 0),
    closed: Number(jobSummary[0]?.closed || 0)
  };
  const accounts = {
    total: admins.total + recruiters.total + developers.total,
    active: admins.active + recruiters.active + developers.active,
    inactive: admins.inactive + recruiters.inactive + developers.inactive,
    recent30d: Number(recentManagedUsers || 0)
  };

  return {
    organizations,
    teams,
    admins,
    recruiters,
    developers,
    superAdmins,
    accounts,
    jobs
  };
};

const mapRecentOrganization = (org) => ({
  id: org._id,
  title: org.name,
  meta: org.ownerId?.name || 'No owner assigned',
  status: org.isSuspended ? 'Suspended' : 'Active',
  createdAt: org.createdAt,
  tone: org.isSuspended ? 'red' : 'green'
});

const mapRecentInvite = (invite) => ({
  id: invite._id,
  title: invite.name || 'Recruiter invitation',
  meta: `${invite.organizationId?.name || 'Organization'} - ${invite.role || 'member'}`,
  status: invite.status || 'pending',
  createdAt: invite.createdAt,
  tone: invite.status === 'accepted' ? 'green' : invite.status === 'revoked' ? 'red' : 'blue'
});

const mapRecentDeveloper = (user) => ({
  id: user._id,
  title: user.name,
  meta: `${user.careerStack || 'Unspecified stack'} - ${user.experienceLevel || 'Developer'}`,
  status: user.isActive === false ? 'Inactive' : 'Active',
  createdAt: user.createdAt,
  tone: user.isActive === false ? 'red' : 'green'
});

const mapRecentAnalysis = (analysis) => ({
  id: analysis._id,
  title: analysis.userId?.name || 'AI analysis generated',
  meta: `${analysis.userId?.careerStack || 'Unknown stack'} - Score ${Number(analysis.githubScore || analysis.readinessScore || 0)}`,
  status: 'Generated',
  createdAt: analysis.createdAt,
  tone: 'indigo'
});

const { summarizeUsage } = require('../../../core/ai/aiUsageLedger');

const getPlatformAnalyticsData = async (query = {}) => {
  const filters = {
    organizationId: String(query.organizationId || '').trim(),
    stack: String(query.stack || '').trim(),
    role: String(query.role || '').trim(),
    dateFrom: query.dateFrom,
    dateTo: query.dateTo
  };

  const analyticsWindow = buildAnalyticsWindow(query);
  const currentBuckets = buildBuckets(
    analyticsWindow.start,
    analyticsWindow.end,
    analyticsWindow.granularity
  );
  const monthlyBuckets = buildBuckets(
    new Date(
      Date.UTC(analyticsWindow.end.getUTCFullYear(), analyticsWindow.end.getUTCMonth() - 11, 1)
    ),
    analyticsWindow.end,
    'month'
  );
  const selectedOrgId = toObjectId(filters.organizationId);
  const hasUserFilters = Boolean(selectedOrgId || filters.role || filters.stack);
  const userMatch = buildUserScopeMatch(filters);

  let analysisScope = {};
  let recruiterScope = {};
  if (hasUserFilters) {
    const scopedUserIds = await User.find(userMatch).distinct('_id');
    const scopedRecruiterIds =
      filters.role && filters.role !== 'recruiter'
        ? []
        : await User.find({ ...userMatch, role: 'recruiter' }).distinct('_id');
    analysisScope = { userId: { $in: scopedUserIds } };
    recruiterScope = { recruiterId: { $in: scopedRecruiterIds } };
  }

  const jobOrgFilter = selectedOrgId ? { organizationId: selectedOrgId } : {};
  const auditCandidateBase = {
    ...successfulAnalysisFilter,
    ...(selectedOrgId ? { organizationId: selectedOrgId } : {}),
    ...(hasUserFilters ? { actor: recruiterScope.recruiterId } : {})
  };
  const matchBaseFilter = {
    ...(selectedOrgId ? { organizationId: selectedOrgId } : {}),
    ...(hasUserFilters ? { recruiterId: recruiterScope.recruiterId } : {})
  };

  const [healthSnapshot, observedAiUsage] = await Promise.all([
    getMetricRegistrySnapshot(),
    summarizeUsage(analyticsWindow.start, new Date(+analyticsWindow.end + 1), {
      organizationId: filters.organizationId,
      hasUnsupportedFilters: Boolean(filters.role || filters.stack)
    })
  ]);
  const entities = await getAuthoritativeEntityCounts(filters);

  const windowRange = { $gte: analyticsWindow.start, $lte: analyticsWindow.end };
  const compareRange = { $gte: analyticsWindow.compareStart, $lte: analyticsWindow.compareEnd };

  const developerAggregateMatch = { ...userMatch, role: 'developer' };

  const [
    analysisAllTimeCount,
    resumeAllTimeCount,
    recommendationAllTimeCount,
    candidateAllTimeCount,
    matchAllTimeCount,
    previousPeriodOrganizationCount,
    currentPeriodOrganizationCount,
    topOrganizationsBase,
    topStacks,
    mostActiveDevelopers,
    developerProfileAgg,
    dailyGitHubTrend,
    monthlyGitHubTrend,
    dailyResumeTrend,
    monthlyResumeTrend,
    dailyRecommendationTrend,
    monthlyRecommendationTrend,
    analysisCurrentCount,
    analysisPreviousCount,
    resumeCurrentCount,
    resumePreviousCount,
    recommendationCurrentCount,
    recommendationPreviousCount,
    candidateCurrentCount,
    candidatePreviousCount,
    matchCurrentCount,
    matchPreviousCount,
    jobWindowSummary,
    orgJobBreakdown,
    orgMatchBreakdown,
    orgTeamBreakdown,
    orgGrowthDaily,
    adminGrowthDaily,
    recruiterGrowthDaily,
    developerGrowthDaily
  ] = await Promise.all([
    Analysis.countDocuments(analysisScope),
    ResumeAnalysis.countDocuments(analysisScope),
    Recommendation.countDocuments(analysisScope),
    AuditLog.countDocuments(auditCandidateBase),
    RecruiterMatch.countDocuments(matchBaseFilter),
    Organization.countDocuments({
      ...(selectedOrgId ? { _id: selectedOrgId } : {}),
      createdAt: compareRange
    }),
    Organization.countDocuments({
      ...(selectedOrgId ? { _id: selectedOrgId } : {}),
      createdAt: windowRange
    }),
    Membership.aggregate([
      {
        $match: {
          status: 'active',
          teamId: null,
          ...(selectedOrgId ? { organizationId: selectedOrgId } : {})
        }
      },
      {
        $group: {
          _id: '$organizationId',
          memberCount: { $sum: 1 },
          adminCount: { $sum: { $cond: [{ $eq: ['$role', 'admin'] }, 1, 0] } },
          recruiterCount: { $sum: { $cond: [{ $eq: ['$role', 'member'] }, 1, 0] } }
        }
      },
      {
        $lookup: {
          from: 'organizations',
          localField: '_id',
          foreignField: '_id',
          as: 'organization'
        }
      },
      { $unwind: '$organization' },
      { $sort: { memberCount: -1, 'organization.name': 1 } },
      { $limit: 5 },
      {
        $project: {
          _id: 1,
          name: '$organization.name',
          isSuspended: '$organization.isSuspended',
          createdAt: '$organization.createdAt',
          memberCount: 1,
          adminCount: 1,
          recruiterCount: 1
        }
      }
    ]),
    User.aggregate([
      { $match: { ...developerAggregateMatch, careerStack: { $nin: [null, ''] } } },
      { $group: { _id: '$careerStack', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: 5 }
    ]),
    Analysis.aggregate([
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user'
        }
      },
      { $unwind: '$user' },
      {
        $match: {
          'user.role': filters.role || 'developer',
          ...(selectedOrgId ? { 'user.organizationId': selectedOrgId } : {}),
          ...(filters.stack ? { 'user.careerStack': filters.stack } : {})
        }
      },
      { $sort: { githubScore: -1, readinessScore: -1, createdAt: -1 } },
      { $limit: 5 },
      {
        $project: {
          _id: 1,
          name: '$user.name',
          careerStack: '$user.careerStack',
          githubScore: 1,
          readinessScore: 1,
          score: '$user.score',
          createdAt: 1,
          profileCompletion: {
            $round: [
              {
                $multiply: [
                  {
                    $divide: [
                      {
                        $sum: PROFILE_FIELDS.map((field) => ({
                          $cond: [
                            {
                              $gt: [
                                {
                                  $strLenCP: {
                                    $trim: {
                                      input: { $ifNull: [`$user.${field}`, ''] }
                                    }
                                  }
                                },
                                0
                              ]
                            },
                            1,
                            0
                          ]
                        }))
                      },
                      PROFILE_FIELDS.length
                    ]
                  },
                  100
                ]
              },
              0
            ]
          }
        }
      }
    ]),
    User.aggregate([
      { $match: developerAggregateMatch },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          avgCompletion: { $avg: profileCompletionExpr }
        }
      }
    ]),
    buildTimeSeries(Analysis, analysisScope, currentBuckets),
    buildTimeSeries(Analysis, analysisScope, monthlyBuckets),
    buildTimeSeries(ResumeAnalysis, analysisScope, currentBuckets),
    buildTimeSeries(ResumeAnalysis, analysisScope, monthlyBuckets),
    buildTimeSeries(Recommendation, analysisScope, currentBuckets),
    buildTimeSeries(Recommendation, analysisScope, monthlyBuckets),
    Analysis.countDocuments({ ...analysisScope, createdAt: windowRange }),
    Analysis.countDocuments({ ...analysisScope, createdAt: compareRange }),
    ResumeAnalysis.countDocuments({ ...analysisScope, createdAt: windowRange }),
    ResumeAnalysis.countDocuments({ ...analysisScope, createdAt: compareRange }),
    Recommendation.countDocuments({ ...analysisScope, createdAt: windowRange }),
    Recommendation.countDocuments({ ...analysisScope, createdAt: compareRange }),
    AuditLog.countDocuments({ ...auditCandidateBase, timestamp: windowRange }),
    AuditLog.countDocuments({ ...auditCandidateBase, timestamp: compareRange }),
    RecruiterMatch.countDocuments({ ...matchBaseFilter, createdAt: windowRange }),
    RecruiterMatch.countDocuments({ ...matchBaseFilter, createdAt: compareRange }),
    Job.aggregate([
      {
        $match: {
          ...jobOrgFilter,
          ...(hasUserFilters && recruiterScope.recruiterId
            ? { recruiterId: recruiterScope.recruiterId }
            : {}),
          ...(analyticsWindow.hasExplicitRange ? { createdAt: windowRange } : {})
        }
      },
      {
        $group: {
          _id: null,
          totalJobs: { $sum: 1 },
          openJobs: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
          closedJobs: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } }
        }
      }
    ]),
    Job.aggregate([
      {
        $match: {
          ...jobOrgFilter,
          ...(analyticsWindow.hasExplicitRange ? { createdAt: windowRange } : {})
        }
      },
      {
        $group: {
          _id: '$organizationId',
          totalJobs: { $sum: 1 },
          openJobs: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
          closedJobs: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } }
        }
      }
    ]),
    RecruiterMatch.aggregate([
      {
        $match: {
          ...jobOrgFilter,
          ...(analyticsWindow.hasExplicitRange ? { createdAt: windowRange } : {})
        }
      },
      { $group: { _id: '$organizationId', matchesGenerated: { $sum: 1 } } }
    ]),
    Team.aggregate([
      { $match: jobOrgFilter },
      {
        $group: {
          _id: '$organizationId',
          totalTeams: { $sum: 1 },
          activeTeams: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } }
        }
      }
    ]),
    buildTimeSeries(Organization, selectedOrgId ? { _id: selectedOrgId } : {}, currentBuckets),
    buildTimeSeries(User, { ...userMatch, role: 'admin' }, currentBuckets),
    buildTimeSeries(User, { ...userMatch, role: 'recruiter' }, currentBuckets),
    buildTimeSeries(User, { ...userMatch, role: 'developer' }, currentBuckets)
  ]);

  const jobMap = new Map(orgJobBreakdown.map((row) => [String(row._id), row]));
  const matchMap = new Map(orgMatchBreakdown.map((row) => [String(row._id), row]));
  const teamMap = new Map(orgTeamBreakdown.map((row) => [String(row._id), row]));

  const topOrganizations = topOrganizationsBase.map((organization) => {
    const key = String(organization._id);
    const jobRow = jobMap.get(key);
    const matchRow = matchMap.get(key);
    const teamRow = teamMap.get(key);
    const jobs = Number(jobRow?.totalJobs || 0);
    const openJobs = Number(jobRow?.openJobs || 0);
    const closedJobs = Number(jobRow?.closedJobs || 0);
    return {
      _id: organization._id,
      name: organization.name,
      isSuspended: Boolean(organization.isSuspended),
      createdAt: organization.createdAt,
      memberCount: Number(organization.memberCount || 0),
      adminCount: Number(organization.adminCount || 0),
      recruiterCount: Number(organization.recruiterCount || 0),
      teamCount: Number(teamRow?.totalTeams || 0),
      activeTeams: Number(teamRow?.activeTeams || 0),
      jobs,
      openJobs,
      closedJobs,
      matchesGenerated: Number(matchRow?.matchesGenerated || 0)
    };
  });

  const devCount = Number(developerProfileAgg[0]?.count || 0);
  const profileCompletionAvg =
    devCount > 0 ? Math.round(Number(developerProfileAgg[0]?.avgCompletion || 0)) : null;

  const scopedTotalJobs = Number(jobWindowSummary[0]?.totalJobs || 0);
  const scopedOpenJobs = Number(jobWindowSummary[0]?.openJobs || 0);
  const scopedClosedJobs = Number(jobWindowSummary[0]?.closedJobs || 0);
  const hiringSuccessPct = reportingPercentage(scopedClosedJobs, scopedTotalJobs, 1);
  const reporting = await loadRecruiterMetricFacts({
    organizationId: selectedOrgId,
    platform: true,
    actorIds: filters.role || filters.stack ? recruiterScope.recruiterId?.$in : undefined,
    window: analyticsWindow.hasExplicitRange
      ? { since: analyticsWindow.start, until: new Date(+analyticsWindow.end + 1) }
      : undefined
  });

  const platformGrowthPct = buildMetricTrend(
    currentPeriodOrganizationCount,
    previousPeriodOrganizationCount
  );
  const developerActivityGrowth = buildMetricTrend(analysisCurrentCount, analysisPreviousCount);
  const resumeGrowthPct = buildMetricTrend(resumeCurrentCount, resumePreviousCount);
  const recommendationGrowthPct = buildMetricTrend(
    recommendationCurrentCount,
    recommendationPreviousCount
  );
  const recruiterActivityCurrent = candidateCurrentCount + matchCurrentCount;
  const recruiterActivityPrevious = candidatePreviousCount + matchPreviousCount;
  const recruiterTrendPct = buildMetricTrend(recruiterActivityCurrent, recruiterActivityPrevious);

  const displayedGithubAnalyses = analyticsWindow.hasExplicitRange
    ? analysisCurrentCount
    : analysisAllTimeCount;
  const displayedResumeAnalyses = analyticsWindow.hasExplicitRange
    ? resumeCurrentCount
    : resumeAllTimeCount;
  const displayedRecommendations = analyticsWindow.hasExplicitRange
    ? recommendationCurrentCount
    : recommendationAllTimeCount;
  const displayedCandidatesAnalyzed = analyticsWindow.hasExplicitRange
    ? candidateCurrentCount
    : candidateAllTimeCount;
  const displayedMatchesGenerated = analyticsWindow.hasExplicitRange
    ? matchCurrentCount
    : matchAllTimeCount;

  const stackLabels = topStacks.map((entry) => entry._id);
  const stackCounts = topStacks.map((entry) => entry.count || 0);

  return {
    generatedAt: new Date().toISOString(),
    filters,
    window: {
      hasExplicitRange: analyticsWindow.hasExplicitRange,
      from: analyticsWindow.start.toISOString(),
      to: analyticsWindow.end.toISOString(),
      previousFrom: analyticsWindow.compareStart.toISOString(),
      previousTo: analyticsWindow.compareEnd.toISOString(),
      days: analyticsWindow.spanDays,
      granularity: analyticsWindow.granularity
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
    summary: {
      platformOverview: {
        totalOrganizations: entities.organizations.total,
        activeOrganizations: entities.organizations.active,
        suspendedOrganizations: entities.organizations.suspended,
        totalTeams: entities.teams.total,
        activeTeams: entities.teams.active,
        inactiveTeams: entities.teams.inactive,
        totalAdmins: entities.admins.total,
        activeAdmins: entities.admins.active,
        inactiveAdmins: entities.admins.inactive,
        totalRecruiters: entities.recruiters.total,
        activeRecruiters: entities.recruiters.active,
        inactiveRecruiters: entities.recruiters.inactive,
        totalDevelopers: entities.developers.total,
        activeDevelopers: entities.developers.active,
        inactiveDevelopers: entities.developers.inactive,
        activeUsers: entities.accounts.active,
        inactiveUsers: entities.accounts.inactive,
        totalUsers: entities.accounts.total,
        platformGrowthPct,
        organizationGrowthPct: platformGrowthPct
      },
      observedAiUsage,
      aiUsage: {
        scope: analyticsWindow.hasExplicitRange ? 'window' : 'all_time',
        githubAnalyses: displayedGithubAnalyses,
        resumeAnalyses: displayedResumeAnalyses,
        recommendationsGenerated: displayedRecommendations,
        totalAnalyses: displayedGithubAnalyses + displayedResumeAnalyses + displayedRecommendations,
        windowedTotal: analysisCurrentCount + resumeCurrentCount + recommendationCurrentCount,
        allTimeTotal: analysisAllTimeCount + resumeAllTimeCount + recommendationAllTimeCount,
        githubTrendPct: developerActivityGrowth,
        resumeTrendPct: resumeGrowthPct,
        recommendationTrendPct: recommendationGrowthPct
      },
      recruiterPerformance: {
        scope: analyticsWindow.hasExplicitRange ? 'window' : 'all_time',
        activeRecruiters: entities.recruiters.active,
        inactiveRecruiters: entities.recruiters.inactive,
        candidatesAnalyzed: displayedCandidatesAnalyzed,
        matchesGenerated: displayedMatchesGenerated,
        totalJobs: scopedTotalJobs,
        openJobs: scopedOpenJobs,
        closedJobs: scopedClosedJobs,
        hiringSuccessPct,
        reporting,
        trendPct: recruiterTrendPct
      },
      organizationPerformance: {
        topOrganizations,
        teamActivity: entities.teams.total,
        activeTeams: entities.teams.active,
        inactiveTeams: entities.teams.inactive,
        organizationGrowthPct: platformGrowthPct
      },
      developerInsights: {
        topStacks: stackLabels.map((label, index) => ({
          stack: label,
          count: stackCounts[index]
        })),
        mostActiveDevelopers: mostActiveDevelopers.map((entry) => ({
          _id: entry._id,
          name: entry.name,
          careerStack: entry.careerStack,
          githubScore: entry.githubScore,
          readinessScore: entry.readinessScore,
          score: entry.score,
          createdAt: entry.createdAt,
          profileCompletion: Number(entry.profileCompletion || 0)
        })),
        developerCount: devCount,
        profileCompletionPct: profileCompletionAvg,
        githubActivityTrendPct: developerActivityGrowth
      },
      systemHealth: {
        sampleStatus: healthSnapshot.sampleStatus,
        avgResponseTimeMs: healthSnapshot.avgResponseTime,
        p95ResponseTimeMs: healthSnapshot.p95ResponseTime,
        serverUptimeHours: round1(process.uptime() / 3600),
        failedRequests: healthSnapshot.failedRequests,
        errorRatePct: healthSnapshot.errorRate,
        totalRequests: healthSnapshot.totalRequests
      }
    },
    trends: {
      platformGrowthPct,
      organizationGrowthPct: platformGrowthPct,
      aiUsage: developerActivityGrowth,
      recruiterPerformance: recruiterTrendPct,
      developerActivity: developerActivityGrowth
    },
    comparisons: {
      platformOverview: {
        current: currentPeriodOrganizationCount,
        previous: previousPeriodOrganizationCount,
        deltaPct: platformGrowthPct,
        deltaStatus: buildTrendStatus(
          currentPeriodOrganizationCount,
          previousPeriodOrganizationCount
        )
      },
      aiUsage: {
        current: analysisCurrentCount,
        previous: analysisPreviousCount,
        deltaPct: developerActivityGrowth,
        deltaStatus: buildTrendStatus(analysisCurrentCount, analysisPreviousCount)
      },
      resumeUsage: {
        current: resumeCurrentCount,
        previous: resumePreviousCount,
        deltaPct: resumeGrowthPct,
        deltaStatus: buildTrendStatus(resumeCurrentCount, resumePreviousCount)
      },
      recommendations: {
        current: recommendationCurrentCount,
        previous: recommendationPreviousCount,
        deltaPct: recommendationGrowthPct,
        deltaStatus: buildTrendStatus(recommendationCurrentCount, recommendationPreviousCount)
      },
      recruiterPerformance: {
        current: recruiterActivityCurrent,
        previous: recruiterActivityPrevious,
        deltaPct: recruiterTrendPct,
        deltaStatus: buildTrendStatus(recruiterActivityCurrent, recruiterActivityPrevious)
      }
    },
    charts: {
      platformGrowth: {
        labels: currentBuckets.map((bucket) => bucket.label),
        organizations: orgGrowthDaily,
        admins: adminGrowthDaily,
        recruiters: recruiterGrowthDaily,
        developers: developerGrowthDaily
      },
      aiUsageDaily: {
        labels: currentBuckets.map((bucket) => bucket.label),
        githubAnalyses: dailyGitHubTrend,
        resumeAnalyses: dailyResumeTrend,
        recommendations: dailyRecommendationTrend
      },
      aiUsageMonthly: {
        labels: monthlyBuckets.map((bucket) => bucket.label),
        githubAnalyses: monthlyGitHubTrend,
        resumeAnalyses: monthlyResumeTrend,
        recommendations: monthlyRecommendationTrend
      },
      recruiterPerformance: {
        labels: ['Active recruiters', 'Candidates analyzed', 'Matches generated'],
        values: [entities.recruiters.active, candidateCurrentCount, matchCurrentCount]
      },
      organizationPerformance: {
        labels: topOrganizations.map((org) => org.name),
        memberCounts: topOrganizations.map((org) => org.memberCount || 0),
        openJobs: topOrganizations.map((org) => org.openJobs || 0),
        matchesGenerated: topOrganizations.map((org) => org.matchesGenerated || 0)
      },
      developerInsights: {
        labels: stackLabels,
        stackCounts,
        profileCompletion: profileCompletionAvg,
        activityScores: mostActiveDevelopers.map((developer) => Number(developer.githubScore || 0))
      },
      systemHealth: {
        sampleStatus: healthSnapshot.sampleStatus,
        labels: ['Avg response', 'P95 response', 'Failed requests', 'Error rate'],
        values: [
          healthSnapshot.avgResponseTime,
          healthSnapshot.p95ResponseTime,
          healthSnapshot.failedRequests,
          healthSnapshot.errorRate
        ]
      }
    }
  };
};

module.exports = {
  getMonthlyRange,
  countMonthly,
  toObjectId,
  parseDate,
  buildAnalyticsWindow,
  buildBuckets,
  buildDateMatch,
  buildUserScopeMatch,
  buildUserMatchExpr,
  buildTimeSeries,
  collectUserIds,
  getProfileCompletion,
  buildMetricTrend,
  getMetricRegistrySnapshot,
  getAuthoritativeEntityCounts,
  mapRecentOrganization,
  mapRecentInvite,
  mapRecentDeveloper,
  mapRecentAnalysis,
  getPlatformAnalyticsData
};
