const mongoose = require('mongoose');
const AuditLog = require('../../../admin/models/auditLog');
const Job = require('../../models/Job');
const RecruiterMatch = require('../../models/RecruiterMatch');
const RecruiterShortlist = require('../../models/RecruiterShortlist');
const JobApplication = require('../../../jobs/models/jobApplication');
const { getCandidatesByIds } = require('../matching/matchingService');

const CANDIDATE_ANALYZED = 'RECRUITER_CANDIDATE_ANALYZED';
const MATCH_GENERATED = 'RECRUITER_MATCH_GENERATED';
const DAY_MS = 86400000;
const reportingPercentage = (numerator, denominator, decimals = 0) => {
  if (!(denominator > 0)) return null;
  const factor = 10 ** decimals;
  return Math.round((numerator / denominator) * 100 * factor) / factor;
};
const utcReportingWindow = (days, now = new Date()) => {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const until = new Date(dayStart + DAY_MS);
  const since = new Date(+until - days * DAY_MS);
  return { since, until, previousSince: new Date(+since - days * DAY_MS) };
};
const successfulAnalysisFilter = {
  action: CANDIDATE_ANALYZED,
  statusCode: { $gte: 200, $lt: 300 },
  deleted: { $ne: true }
};
const recordedTeam = (teamId, tenantTeams) => {
  const id = String(teamId || '');
  return tenantTeams.has(id) ? id : null;
};
const countWhen = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
// Jobless candidate handlers recorded the first current membership as audit
// metadata. Its presence is not evidence of a team-scoped analysis or view.
const AMBIENT_CANDIDATE_ROUTE = /^\/api\/recruiter-hub\/candidates\//i;
const recordedActivityTeam = (event, tenantTeams) =>
  AMBIENT_CANDIDATE_ROUTE.test(event.route || '') ? null : recordedTeam(event.teamId, tenantTeams);

// Callers provide their existing authorized population. The platform flag is
// reserved for the already protected platform reporting surface.
async function loadRecruiterMetricFacts({
  organizationId,
  platform = false,
  actorIds,
  teamId,
  jobIds,
  window,
  jobScope = {},
  hubTotals
}) {
  if (!organizationId && !platform) throw new TypeError('Reporting requires an authorized scope.');
  const asId = (value) => new mongoose.Types.ObjectId(String(value));
  const base = {
    ...(organizationId && { organizationId: asId(organizationId) }),
    ...(teamId && { teamId: asId(teamId) })
  };
  const actors = actorIds && { $in: actorIds.map(asId) };
  const dateRange = window && { $gte: window.since, $lt: window.until };
  const records = {
    ...base,
    ...(actors && { recruiterId: actors }),
    ...(dateRange && { createdAt: dateRange })
  };
  const linkedRecords = { ...records, ...(jobIds && { jobId: { $in: jobIds.map(asId) } }) };
  const rollup = async (Model, filter, fields) =>
    (
      await Model.aggregate([
        { $match: filter },
        { $group: { _id: null, total: { $sum: 1 }, ...fields } }
      ])
    )[0] || { total: 0 };
  const [jobs, matches, shortlists, applications, analysisEvents] = await Promise.all([
    hubTotals?.jobs ??
      rollup(
        Job,
        {
          ...records,
          ...(jobScope.stack && { stack: jobScope.stack }),
          ...(jobScope.status && { status: jobScope.status })
        },
        { closed: countWhen({ $eq: ['$status', 'closed'] }) }
      ),
    hubTotals?.matches ??
      rollup(RecruiterMatch, linkedRecords, {
        shortlisted: countWhen({ $eq: ['$status', 'shortlisted'] })
      }),
    rollup(
      RecruiterShortlist,
      { ...linkedRecords, ...(teamId && !jobIds && { jobId: { $ne: null } }) },
      {
        applicationLinked: countWhen({ $ne: [{ $ifNull: ['$applicationId', null] }, null] })
      }
    ),
    // The application does not store an event-time team. Do not infer it from
    // a mutable job or a current team membership.
    teamId
      ? null
      : rollup(JobApplication, linkedRecords, {
          submitted: countWhen({ $eq: ['$status', 'submitted'] }),
          reviewing: countWhen({ $eq: ['$status', 'reviewing'] }),
          rejected: countWhen({ $eq: ['$status', 'rejected'] }),
          withdrawn: countWhen({ $eq: ['$status', 'withdrawn'] })
        }),
    AuditLog.countDocuments({
      ...base,
      ...successfulAnalysisFilter,
      ...(actors && { actor: actors }),
      ...(dateRange && { timestamp: dateRange }),
      ...(teamId && { route: { $not: AMBIENT_CANDIDATE_ROUTE } })
    })
  ]);
  return {
    window: window ? { since: window.since, until: window.until } : null,
    jobs: {
      total: jobs.total,
      closed: jobs.closed || 0,
      closureRate: reportingPercentage(jobs.closed || 0, jobs.total)
    },
    matches: {
      total: matches.total,
      shortlisted: matches.shortlisted || 0,
      shortlistConversion: reportingPercentage(matches.shortlisted || 0, matches.total)
    },
    shortlists: {
      candidate: shortlists.total - (shortlists.applicationLinked || 0),
      applicationLinked: shortlists.applicationLinked || 0
    },
    applications: applications && {
      total: applications.total,
      submitted: applications.submitted || 0,
      reviewing: applications.reviewing || 0,
      rejected: applications.rejected || 0,
      withdrawn: applications.withdrawn || 0
    },
    analysisEvents
  };
}

async function candidateShortlistsByRecruiter({ organizationId, actorIds, teamId, jobIds }) {
  const asId = (value) => new mongoose.Types.ObjectId(String(value));
  return RecruiterShortlist.aggregate([
    {
      $match: {
        organizationId: asId(organizationId),
        recruiterId: { $in: actorIds.map(asId) },
        applicationId: null,
        ...(teamId && { teamId: asId(teamId), jobId: { $ne: null } }),
        ...(jobIds && { jobId: { $in: jobIds.map(asId) } })
      }
    },
    { $group: { _id: '$recruiterId', count: { $sum: 1 } } }
  ]);
}
const LEGACY_MATCH = /^\/api\/recruiter\/match(?:\?|$)/;
const LEGACY_RANK = /^\/api\/recruiter\/ai-rank(?:\?|$)/;
const usageFilter = {
  statusCode: { $gte: 200, $lt: 300 },
  $or: [
    { action: { $in: [CANDIDATE_ANALYZED, MATCH_GENERATED] } },
    { route: LEGACY_MATCH },
    { route: LEGACY_RANK }
  ]
};

const isRecruiterUsage = ({ action, route = '', statusCode }) =>
  statusCode >= 200 &&
  statusCode < 300 &&
  ([CANDIDATE_ANALYZED, MATCH_GENERATED].includes(action) ||
    LEGACY_MATCH.test(route) ||
    LEGACY_RANK.test(route));

const aggregateUsage = async ({
  organizationId,
  actorIds,
  since,
  previousSince,
  until,
  teamId,
  visibleOnly,
  groupByTeam = false
}) => {
  const tenant = new mongoose.Types.ObjectId(organizationId);
  const scope = {
    organizationId: tenant,
    actor: { $in: actorIds },
    ...(teamId && {
      teamId: new mongoose.Types.ObjectId(teamId),
      route: { $not: AMBIENT_CANDIDATE_ROUTE }
    }),
    ...(visibleOnly && { deleted: { $ne: true } }),
    ...usageFilter
  };
  if (!since) {
    return AuditLog.aggregate([
      { $match: scope },
      { $group: { _id: '$actor', count: { $sum: 1 } } }
    ]);
  }
  const current = { $gte: ['$timestamp', since] };
  const previous = { $lt: ['$timestamp', since] };
  const isMatch = {
    $or: [
      { $eq: ['$action', MATCH_GENERATED] },
      { $regexMatch: { input: { $ifNull: ['$route', ''] }, regex: LEGACY_MATCH } }
    ]
  };
  const isRank = {
    $or: [
      { $eq: ['$action', CANDIDATE_ANALYZED] },
      { $regexMatch: { input: { $ifNull: ['$route', ''] }, regex: LEGACY_RANK } }
    ]
  };
  const count = (...conditions) => ({ $sum: { $cond: [{ $and: conditions }, 1, 0] } });
  return AuditLog.aggregate([
    { $match: { ...scope, timestamp: { $gte: previousSince, ...(until && { $lt: until }) } } },
    {
      $group: {
        _id: groupByTeam
          ? {
              $cond: [
                {
                  $regexMatch: {
                    input: { $ifNull: ['$route', ''] },
                    regex: AMBIENT_CANDIDATE_ROUTE
                  }
                },
                null,
                '$teamId'
              ]
            }
          : '$actor',
        currentCount: count(current),
        previousCount: count(previous),
        currentMatchCalls: count(isMatch, current),
        previousMatchCalls: count(isMatch, previous),
        currentAiRankCalls: count(isRank, current),
        previousAiRankCalls: count(isRank, previous)
      }
    }
  ]);
};

const listAnalyzedCandidates = async ({
  organizationId,
  actorIds,
  since,
  until,
  stack,
  teamId
}) => {
  const logs = await AuditLog.find({
    organizationId,
    actor: { $in: actorIds },
    ...successfulAnalysisFilter,
    timestamp: { $gte: since, ...(until && { $lt: until }) },
    ...(teamId && { teamId, route: { $not: AMBIENT_CANDIDATE_ROUTE } })
  })
    .sort({ timestamp: -1 })
    .select('actor teamId timestamp route after.candidateId')
    .lean();
  const candidates = await getCandidatesByIds(
    logs.map((event) => event.after?.candidateId),
    { organizationId }
  );
  return logs.flatMap((event) => {
    const candidate = candidates.get(String(event.after?.candidateId));
    if (!candidate || (stack && candidate.stack !== stack)) return [];
    return [
      {
        ...candidate,
        createdBy: event.actor,
        createdAt: event.timestamp,
        reportingTeamId: recordedActivityTeam(event, new Set([String(event.teamId || '')])) || null
      }
    ];
  });
};

const getRecruiterReportingSnapshot = async (recruiter) => {
  const organizationId = recruiter.organizationId?._id || recruiter.organizationId;
  const recruiterId = recruiter._id;
  const jobFilter = { recruiterId, organizationId };
  const analysisFilter = { actor: recruiterId, organizationId, ...successfulAnalysisFilter };
  const [totalCandidatesAnalyzed, matchesGenerated, totalJobs, closedJobs, lastAnalysis, lastJob] =
    organizationId
      ? await Promise.all([
          AuditLog.countDocuments(analysisFilter),
          RecruiterMatch.countDocuments(jobFilter),
          Job.countDocuments(jobFilter),
          Job.countDocuments({ ...jobFilter, status: 'closed' }),
          AuditLog.findOne(analysisFilter).sort({ timestamp: -1 }).select('timestamp').lean(),
          Job.findOne(jobFilter).sort({ updatedAt: -1 }).select('updatedAt').lean()
        ])
      : [0, 0, 0, 0];
  const lastActive = [lastAnalysis?.timestamp, lastJob?.updatedAt, recruiter.createdAt]
    .filter(Boolean)
    .sort((a, b) => b - a)[0];
  const daysSince = lastActive ? Math.floor((Date.now() - lastActive) / 86400000) : 50;
  return {
    totalCandidatesAnalyzed,
    matchesGenerated,
    hiringRate: reportingPercentage(closedJobs, totalJobs) ?? 0,
    reporting: await (organizationId
      ? loadRecruiterMetricFacts({ organizationId, actorIds: [recruiterId] })
      : Promise.resolve(null)),
    activityScore: Math.max(0, Math.min(100, 100 - daysSince * 2)),
    lastActive
  };
};

module.exports = {
  CANDIDATE_ANALYZED,
  AMBIENT_CANDIDATE_ROUTE,
  successfulAnalysisFilter,
  reportingPercentage,
  utcReportingWindow,
  recordedTeam,
  recordedActivityTeam,
  loadRecruiterMetricFacts,
  candidateShortlistsByRecruiter,
  aggregateUsage,
  isRecruiterUsage,
  listAnalyzedCandidates,
  getRecruiterReportingSnapshot
};
