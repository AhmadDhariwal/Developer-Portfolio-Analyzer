const AuditLog = require('../../admin/models/auditLog');
const Job = require('../../recruiter/models/Job');
const RecruiterMatch = require('../../recruiter/models/RecruiterMatch');
const {
  successfulAnalysisFilter,
  reportingPercentage
} = require('../../recruiter/services/hub/recruiterReportingService');

const relationId = (value) => (value?._id ? String(value._id) : value ? String(value) : null);
const scopeKey = (userId, orgId) => `${String(userId)}:${String(orgId || '')}`;

async function batchRecruiterMetrics(recruiters = []) {
  const result = new Map();
  if (!recruiters.length) return result;

  const recruiterIds = recruiters.map((recruiter) => recruiter._id);
  const recruiterOrgIds = new Map(
    recruiters.map((recruiter) => [String(recruiter._id), relationId(recruiter.organizationId)])
  );

  const [analysisStats, jobStats, matchStats] = await Promise.all([
    AuditLog.aggregate([
      {
        $match: {
          actor: { $in: recruiterIds },
          ...successfulAnalysisFilter,
          organizationId: { $ne: null }
        }
      },
      {
        $group: {
          _id: { actor: '$actor', organizationId: '$organizationId' },
          totalCandidatesAnalyzed: { $sum: 1 },
          lastAnalysisAt: { $max: '$timestamp' }
        }
      }
    ]),
    Job.aggregate([
      {
        $match: {
          recruiterId: { $in: recruiterIds },
          organizationId: { $ne: null }
        }
      },
      {
        $group: {
          _id: { recruiterId: '$recruiterId', organizationId: '$organizationId' },
          totalJobs: { $sum: 1 },
          closedJobs: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } },
          lastJobAt: { $max: '$updatedAt' }
        }
      }
    ]),
    RecruiterMatch.aggregate([
      {
        $match: {
          recruiterId: { $in: recruiterIds },
          organizationId: { $ne: null }
        }
      },
      {
        $group: {
          _id: { recruiterId: '$recruiterId', organizationId: '$organizationId' },
          matchesGenerated: { $sum: 1 }
        }
      }
    ])
  ]);

  const analysisByScope = new Map(
    analysisStats.map((row) => [scopeKey(row._id.actor, row._id.organizationId), row])
  );
  const jobsByScope = new Map(
    jobStats.map((row) => [scopeKey(row._id.recruiterId, row._id.organizationId), row])
  );
  const matchesByScope = new Map(
    matchStats.map((row) => [scopeKey(row._id.recruiterId, row._id.organizationId), row])
  );

  const now = Date.now();
  for (const recruiter of recruiters) {
    const id = String(recruiter._id);
    const orgId = recruiterOrgIds.get(id);
    const key = orgId ? scopeKey(id, orgId) : null;
    const analysis = key ? analysisByScope.get(key) : null;
    const jobs = key ? jobsByScope.get(key) : null;
    const matches = key ? matchesByScope.get(key) : null;

    const totalCandidatesAnalyzed = Number(analysis?.totalCandidatesAnalyzed || 0);
    const matchesGenerated = Number(matches?.matchesGenerated || 0);
    const totalJobs = Number(jobs?.totalJobs || 0);
    const closedJobs = Number(jobs?.closedJobs || 0);
    const hiringRate = reportingPercentage(closedJobs, totalJobs) ?? 0;

    const lastActive =
      [analysis?.lastAnalysisAt, jobs?.lastJobAt, recruiter.createdAt]
        .filter(Boolean)
        .map((value) => new Date(value))
        .sort((a, b) => b.getTime() - a.getTime())[0] || null;

    const daysSince = lastActive ? Math.floor((now - lastActive.getTime()) / 86400000) : 50;
    const activityScore = Math.max(0, Math.min(100, 100 - daysSince * 2));

    result.set(id, {
      totalCandidatesAnalyzed,
      matchesGenerated,
      hiringRate,
      activityScore,
      lastActive
    });
  }

  return result;
}

module.exports = { batchRecruiterMetrics };
