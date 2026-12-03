const { Types } = require('mongoose');
const Job = require('../../models/Job');
const RecruiterMatch = require('../../models/RecruiterMatch');
const RecruiterShortlist = require('../../models/RecruiterShortlist');
const AuditLog = require('../../../admin/models/auditLog');
const Membership = require('../../../admin/models/membership');
const User = require('../../../auth/models/user');
const { getRecruiterCandidatesByIds } = require('./candidateService');
const { readCandidateAnalytics } = require('./candidateAnalyticsService');
const { CARD_POOL_LIMIT } = require('../../utils/hub/candidateAnalyticsPipeline');
const { getRecruiterScope } = require('../../utils/hub/recruiterAccess');
const { bucketByDay, topCounts } = require('../../utils/hub/recruiterAnalyticsBuilder');
const { getRecruiterSummary } = require('./recruiterSummaryCache');
const { loadRecruiterMetricFacts, reportingPercentage } = require('./recruiterReportingService');

const jobFields =
  'title stack status location employmentType requiredSkills preferredSkills updatedAt createdAt';
const matchFields = 'candidateId jobId matchScore confidenceScore status updatedAt createdAt';
const dateValue = (input) => ({ $convert: { input, to: 'date', onError: null, onNull: null } });
const recentRows = (limit) => [
  {
    $set: {
      widgetDate: { $ifNull: [dateValue('$updatedAt'), dateValue('$createdAt'), new Date(0)] }
    }
  },
  { $sort: { widgetDate: -1, updatedAt: -1, _id: 1 } },
  { $limit: limit },
  { $unset: 'widgetDate' }
];

const readFollowUps = (scope) =>
  RecruiterShortlist.aggregate([
    {
      $match: {
        ...scope,
        applicationId: null,
        status: { $in: ['shortlisted', 'reviewing', 'contacted'] }
      }
    },
    ...recentRows(6)
  ]);

async function readDashboardMatches(scope) {
  const [result] = await RecruiterMatch.aggregate([
    { $match: scope },
    { $project: Object.fromEntries(matchFields.split(' ').map((field) => [field, 1])) },
    {
      $facet: {
        counts: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              shortlisted: { $sum: { $cond: [{ $eq: ['$status', 'shortlisted'] }, 1, 0] } }
            }
          }
        ],
        trend: [
          {
            $project: {
              date: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: dateValue({
                    $cond: [{ $eq: [{ $type: '$createdAt' }, 'null'] }, new Date(0), '$createdAt']
                  })
                }
              }
            }
          },
          { $match: { date: { $ne: null } } },
          { $group: { _id: '$date', count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, date: '$_id', count: 1 } }
        ],
        recent: recentRows(5)
      }
    }
  ]);
  return {
    counts: result.counts[0] || { total: 0, shortlisted: 0 },
    trend: result.trend,
    recent: result.recent
  };
}

const bucketByMonth = (items = [], dateSelector, count = 6) => {
  const now = new Date();
  const months = Array.from({ length: count }, (_, index) => {
    const date = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - index - 1), 1)
    );
    const key = date.toISOString().slice(0, 7);
    return {
      key,
      label: date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
      count: 0
    };
  });

  const map = new Map(months.map((entry) => [entry.key, entry]));
  items.forEach((item) => {
    const date = new Date(dateSelector(item));
    if (Number.isNaN(date.getTime())) return;
    const key = date.toISOString().slice(0, 7);
    const bucket = map.get(key);
    if (bucket) bucket.count += 1;
  });

  return months.map((entry) => ({ label: entry.label, count: entry.count }));
};

const mapJobSummary = (job = {}) => ({
  _id: String(job._id || ''),
  title: String(job.title || ''),
  stack: String(job.stack || ''),
  status: String(job.status || ''),
  location: String(job.location || ''),
  employmentType: String(job.employmentType || ''),
  requiredSkills: Array.isArray(job.requiredSkills) ? job.requiredSkills : [],
  preferredSkills: Array.isArray(job.preferredSkills) ? job.preferredSkills : [],
  updatedAt: job.updatedAt,
  createdAt: job.createdAt
});

const countTeamRecruiters = async ({ recruiterId, organizationId, teamIds = [] }) => {
  if (!teamIds.length) {
    return User.countDocuments({ organizationId, role: 'recruiter', isActive: true });
  }

  const memberships = await Membership.find({
    organizationId,
    teamId: { $in: teamIds },
    status: 'active'
  })
    .select('userId')
    .lean();

  const recruiterIds = [
    ...new Set(memberships.map((entry) => String(entry.userId || '')).filter(Boolean))
  ];
  if (!recruiterIds.includes(String(recruiterId))) recruiterIds.push(String(recruiterId));

  return User.countDocuments({
    _id: { $in: recruiterIds },
    organizationId,
    role: 'recruiter',
    isActive: true
  });
};

const listRecruiterAnalytics = async (req, scope, { dashboard = false } = {}) => {
  scope ??= await getRecruiterScope(req);
  const { recruiterId, organizationId, sessionRevision, teams, teamIds } = scope;
  const own = {
    recruiterId: new Types.ObjectId(recruiterId),
    organizationId: new Types.ObjectId(organizationId)
  };
  const [jobs, matchRead, followUpRows, logs, teamRecruiters] = await Promise.all([
    Job.find(own).select(jobFields).lean(),
    dashboard
      ? readDashboardMatches(own)
      : RecruiterMatch.find(own)
          .select(matchFields + ' breakdown.matchedSkills')
          .lean(),
    readFollowUps(own),
    AuditLog.find({ actor: recruiterId, organizationId })
      .select('action method route statusCode timestamp')
      .sort({ timestamp: -1 })
      .limit(500)
      .lean(),
    countTeamRecruiters({ recruiterId, organizationId, teamIds })
  ]);

  const jobCounts = { open: 0, draft: 0, closed: 0 };
  for (const job of jobs) {
    if (Object.hasOwn(jobCounts, job.status)) jobCounts[job.status]++;
  }
  const matchCounts = dashboard
    ? matchRead.counts
    : {
        total: matchRead.length,
        shortlisted: matchRead.filter((match) => match.status === 'shortlisted').length
      };
  const [candidateAnalytics, reporting] = await Promise.all([
    readCandidateAnalytics({ organizationId, recruiterId, sessionRevision, jobs }),
    loadRecruiterMetricFacts({
      organizationId,
      actorIds: [recruiterId],
      hubTotals: { jobs: { total: jobs.length, closed: jobCounts.closed }, matches: matchCounts }
    })
  ]);
  const { candidates, ...population } = candidateAnalytics;
  const totalCandidates = population.total;
  const allDemandSkills = jobs.flatMap((job) => [
    ...(job.requiredSkills || []),
    ...(job.preferredSkills || [])
  ]);

  const byRecent = (left, right) =>
    new Date(right.updatedAt || right.createdAt || 0) -
    new Date(left.updatedAt || left.createdAt || 0);
  const jobById = new Map(jobs.map((job) => [String(job._id), mapJobSummary(job)]));
  const recentMatchRows = dashboard ? matchRead.recent : [...matchRead].sort(byRecent).slice(0, 5);
  const matchGenerationTrend = dashboard
    ? matchRead.trend
    : bucketByDay(matchRead, (item) => item.createdAt);
  const visible = await getRecruiterCandidatesByIds(
    [...recentMatchRows, ...followUpRows].map((item) => item.candidateId),
    organizationId
  );
  const recentMatches = recentMatchRows
    .filter((match) => visible.get(String(match.candidateId)) && jobById.has(String(match.jobId)))
    .map((match) => ({
      _id: String(match._id || ''),
      candidateId: String(match.candidateId || ''),
      jobId: String(match.jobId || ''),
      matchScore: Number(match.matchScore || 0),
      confidenceScore: Number(match.confidenceScore || 0),
      status: String(match.status || 'generated'),
      candidate: visible.get(String(match.candidateId)),
      job: jobById.get(String(match.jobId)),
      updatedAt: match.updatedAt || match.createdAt
    }));

  const viewed = logs.filter((log) => log.action === 'RECRUITER_CANDIDATE_VIEWED').length;
  const analyzed = logs.filter((log) => log.action === 'RECRUITER_CANDIDATE_ANALYZED').length;
  const successRate = reportingPercentage(matchCounts.shortlisted, matchCounts.total) ?? 0;
  const shortlistTotal = reporting.shortlists.candidate;
  const activityScore = Math.min(
    100,
    viewed * 3 + analyzed * 5 + jobs.length * 4 + shortlistTotal * 4 + matchCounts.total * 2
  );

  const summary = await getRecruiterSummary(
    {
      recruiterId,
      organizationId,
      teamIds,
      revision: [
        jobs,
        matchCounts,
        matchGenerationTrend,
        shortlistTotal,
        logs,
        totalCandidates,
        teamRecruiters,
        'complete-population-v2',
        population
      ]
    },
    () => ({
      metrics: {
        totalCandidates,
        avgCandidateScore: population.avgCandidateScore,
        openJobs: jobCounts.open,
        draftJobs: jobCounts.draft,
        closedJobs: jobCounts.closed,
        teamRecruiters,
        assignedTeams: teams.length,
        candidatesViewed: viewed,
        candidatesAnalyzed: analyzed,
        activeJobs: jobCounts.open,
        matchesGenerated: matchCounts.total,
        shortlistedCandidates: shortlistTotal,
        recruiterActivityScore: activityScore,
        successRate
      },
      charts: {
        scoreDistribution: population.scoreDistribution,
        candidatesByStack: population.candidatesByStack,
        jobsPostedTrend: bucketByMonth(jobs, (item) => item.createdAt),
        experienceDistribution: population.experienceDistribution,
        topSkillsDemand: topCounts(allDemandSkills, (skill) => skill, 8),
        supplyVsDemand: population.supplyVsDemand,
        candidateActivityTrend: bucketByDay(
          logs.filter((log) => /CANDIDATE_VIEWED|CANDIDATE_ANALYZED/.test(String(log.action))),
          (log) => log.timestamp
        ),
        matchGenerationTrend,
        weeklyRecruiterActivity: bucketByDay(logs, (log) => log.timestamp),
        aiUsageGraph: bucketByDay(
          logs.filter((log) => /ANALYZED|MATCH/.test(String(log.action))),
          (log) => log.timestamp
        ),
        jobPerformanceChart: jobs.map((job) => ({
          label: job.title,
          status: job.status,
          updatedAt: job.updatedAt
        })),
        skillDemandChart: topCounts(
          jobs.flatMap((job) => job.requiredSkills || []),
          (skill) => skill
        )
      }
    })
  );

  return {
    ...summary,
    reporting,
    meta: {
      candidatePopulation: {
        mode: 'exact',
        total: totalCandidates,
        metrics: [
          'totalCandidates',
          'avgCandidateScore',
          'scoreDistribution',
          'candidatesByStack',
          'experienceDistribution',
          'supplyVsDemand'
        ]
      },
      topCandidates: {
        mode: 'bounded',
        poolLimit: CARD_POOL_LIMIT,
        poolSize: candidates.length,
        returned: Math.min(5, candidates.length),
        selection:
          'First 240 discovery score-desc cards, then analytics score descending within that pool; not a population ranking.'
      },
      activity: {
        mode: 'bounded',
        limit: 500,
        returned: logs.length,
        metrics: [
          'candidatesViewed',
          'candidatesAnalyzed',
          'recruiterActivityScore',
          'candidateActivityTrend',
          'weeklyRecruiterActivity',
          'aiUsageGraph'
        ]
      }
    },
    ...(!dashboard && {
      highlights: {
        mostMatchedSkills: topCounts(
          matchRead.flatMap((match) => match.breakdown?.matchedSkills || []),
          (skill) => skill
        ),
        mostActiveJobs: topCounts(jobs, (job) => job.title),
        recentActivity: logs.slice(0, 10)
      }
    }),
    widgets: {
      recentJobs: [...jobs]
        .sort(
          (left, right) =>
            new Date(right.updatedAt || right.createdAt || 0).getTime() -
            new Date(left.updatedAt || left.createdAt || 0).getTime()
        )
        .slice(0, 5)
        .map(mapJobSummary),
      recentMatches,
      pendingFollowUps: followUpRows
        .filter(
          (entry) =>
            visible.get(String(entry.candidateId)) &&
            (!entry.jobId || jobById.has(String(entry.jobId)))
        )
        .map((entry) => ({
          ...entry,
          candidate: visible.get(String(entry.candidateId)),
          job: entry.jobId ? jobById.get(String(entry.jobId)) : null
        })),
      topCandidates: [...candidates]
        .sort(
          (left, right) =>
            Number(right.readinessScore || right.score || 0) -
            Number(left.readinessScore || left.score || 0)
        )
        .slice(0, 5)
    }
  };
};

module.exports = {
  listRecruiterAnalytics
};
