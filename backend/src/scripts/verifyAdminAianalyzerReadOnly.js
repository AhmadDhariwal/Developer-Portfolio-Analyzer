'use strict';

// Read-only Admin inventory and API comparison for the existing local aianalyzer DB.
// This script intentionally contains no insert/update/delete or transaction write calls.
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient, ObjectId } = require('mongodb');
const jwt = require('jsonwebtoken');

const repositoryRoot = path.resolve(__dirname, '../../..');
const evidenceDirectory = path.join(
  repositoryRoot,
  'backend/verification/admin/final-stabilization-2026-11-29'
);
const defaultUri =
  'mongodb://localhost:27017/aianalyzer?directConnection=true&readPreference=secondaryPreferred';
const apiOrigin = (process.env.DPA_READONLY_API_ORIGIN || 'http://localhost:5000').replace(
  /\/$/,
  ''
);
const mongoUri = process.env.DPA_AIANALYZER_URI || defaultUri;
const now = new Date();
const days = 30;
const since = new Date(now.getTime() - days * 86400000);
const previousSince = new Date(since.getTime() - days * 86400000);
const firstMonth = new Date(now.getFullYear(), now.getMonth() - 5, 1);

function assertDatabaseTarget(uri) {
  const parsed = new URL(uri);
  if (parsed.pathname.replace(/^\//, '') !== 'aianalyzer') {
    throw new Error('Read-only verifier refuses any database other than aianalyzer.');
  }
}

function sameId(left, right) {
  return String(left || '') === String(right || '');
}

function keyById(items) {
  return new Map(items.map((item) => [String(item._id), item]));
}

function activeValue(value) {
  return value !== false;
}

function compareValue(api, mongodb) {
  return { api, mongodb, matches: JSON.stringify(api) === JSON.stringify(mongodb) };
}

function monthLabels() {
  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
    return {
      date,
      label: date.toLocaleString('default', { month: 'short', year: '2-digit' })
    };
  });
}

async function apiGet(pathname, token) {
  const response = await fetch(`${apiOrigin}${pathname}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000)
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { status: response.status, payload };
}

async function getPerformance(db, org, recruiters, teams, memberships, teamId = '') {
  const recruiterIds = recruiters.map((user) => user._id);
  const teamRecruiterIds = teamId
    ? [
        ...new Set(
          memberships
            .filter((membership) => sameId(membership.teamId, teamId))
            .map((membership) => String(membership.userId))
        )
      ].filter((id) => recruiterIds.some((recruiterId) => sameId(recruiterId, id)))
    : recruiterIds.map(String);

  const jobQuery = { organizationId: org._id };
  if (teamId) {
    jobQuery.$or = [
      { teamId: new ObjectId(teamId) },
      { teamId: null, recruiterId: { $in: teamRecruiterIds.map((id) => new ObjectId(id)) } }
    ];
  }
  const invitationQuery = {
    organizationId: org._id,
    createdAt: { $gte: previousSince, $lte: now },
    ...(teamId ? { teamId: new ObjectId(teamId) } : {})
  };
  const activityQuery = {
    organizationId: org._id,
    deleted: { $ne: true },
    timestamp: { $gte: since, $lte: now },
    ...(teamId ? { teamId: new ObjectId(teamId) } : {})
  };

  const [jobFacet, inviteFacet, activity, candidateData, recruiterCounts, teamCounts] =
    await Promise.all([
      db
        .collection('jobs')
        .aggregate([
          { $match: jobQuery },
          {
            $facet: {
              statuses: [{ $group: { _id: '$status', count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
              stacks: [
                {
                  $group: {
                    _id: {
                      $cond: [
                        {
                          $eq: [{ $trim: { input: { $ifNull: ['$stack', ''] } } }, '']
                        },
                        'Other',
                        { $trim: { input: { $ifNull: ['$stack', ''] } } }
                      ]
                    },
                    count: { $sum: 1 }
                  }
                },
                { $sort: { count: -1, _id: 1 } },
                { $limit: 8 }
              ],
              months: [
                { $match: { createdAt: { $gte: firstMonth, $lte: now } } },
                {
                  $group: {
                    _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
                    count: { $sum: 1 }
                  }
                }
              ]
            }
          }
        ])
        .next(),
      db
        .collection('invitations')
        .aggregate([
          { $match: invitationQuery },
          {
            $group: {
              _id: null,
              total: { $sum: { $cond: [{ $gte: ['$createdAt', since] }, 1, 0] } },
              pending: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $gte: ['$createdAt', since] },
                        { $eq: ['$status', 'pending'] },
                        { $gt: ['$expiresAt', now] }
                      ]
                    },
                    1,
                    0
                  ]
                }
              },
              accepted: {
                $sum: {
                  $cond: [
                    { $and: [{ $gte: ['$createdAt', since] }, { $eq: ['$status', 'accepted'] }] },
                    1,
                    0
                  ]
                }
              },
              expired: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $gte: ['$createdAt', since] },
                        {
                          $or: [
                            { $eq: ['$status', 'expired'] },
                            {
                              $and: [{ $eq: ['$status', 'pending'] }, { $lte: ['$expiresAt', now] }]
                            }
                          ]
                        }
                      ]
                    },
                    1,
                    0
                  ]
                }
              },
              revoked: {
                $sum: {
                  $cond: [
                    { $and: [{ $gte: ['$createdAt', since] }, { $eq: ['$status', 'revoked'] }] },
                    1,
                    0
                  ]
                }
              }
            }
          }
        ])
        .next(),
      db
        .collection('auditlogs')
        .aggregate([
          { $match: activityQuery },
          { $sort: { timestamp: -1, _id: -1 } },
          { $limit: 120 },
          {
            $project: {
              _id: 1,
              actor: 1,
              action: 1,
              method: 1,
              route: 1,
              statusCode: 1,
              timestamp: 1
            }
          }
        ])
        .toArray(),
      (async () => {
        const visibility = await db.collection('platformsettings').findOne({ scope: 'global' });
        const mode = String(visibility?.recruiter?.candidateVisibility || 'public').toLowerCase();
        const recruiterObjectIds = teamRecruiterIds.map((id) => new ObjectId(id));
        if (['private', 'disabled', 'none', 'off'].includes(mode)) {
          return {
            mode,
            skillGaps: [],
            portfolioQuality: {
              avgGithubScore: 0,
              avgResumeScore: 0,
              avgGrowthPotential: 0,
              sampleSize: 0
            },
            unresolvedEventCount: 0
          };
        }
        const eventMatch = {
          organizationId: org._id,
          actor: { $in: recruiterObjectIds },
          action: 'RECRUITER_CANDIDATE_ANALYZED',
          timestamp: { $gte: previousSince, $lte: now },
          deleted: { $ne: true },
          ...(teamId ? { teamId: new ObjectId(teamId) } : {})
        };
        const events = await db
          .collection('auditlogs')
          .find(eventMatch)
          .sort({ timestamp: -1 })
          .project({ timestamp: 1, 'after.candidateId': 1 })
          .toArray();
        const requestedIds = [
          ...new Set(
            events
              .map((event) => String(event.after?.candidateId || ''))
              .filter((id) => ObjectId.isValid(id))
          )
        ].map((id) => new ObjectId(id));
        const aliases = requestedIds.length
          ? await db
              .collection('candidates')
              .find({ _id: { $in: requestedIds }, isActive: true })
              .project({ userId: 1 })
              .toArray()
          : [];
        const aliasByCandidateId = new Map(
          aliases
            .filter((entry) => entry.userId)
            .map((entry) => [String(entry._id), String(entry.userId)])
        );
        const userIds = [
          ...new Set([...requestedIds.map(String), ...aliasByCandidateId.values()])
        ].filter((id) => ObjectId.isValid(id));
        const userQuery = {
          _id: { $in: userIds.map((id) => new ObjectId(id)) },
          role: { $in: ['developer', 'user'] },
          isPublic: true,
          isActive: { $ne: false },
          ...(mode === 'organization' ? { organizationId: org._id } : {})
        };
        const candidateUsers = userIds.length
          ? await db.collection('users').find(userQuery).toArray()
          : [];
        const visibleUserIds = candidateUsers.map((user) => user._id);
        const visibleUserIdSet = new Set(visibleUserIds.map(String));
        const userIdByRequestedId = new Map([...visibleUserIdSet].map((id) => [id, id]));
        aliasByCandidateId.forEach((userId, candidateId) => {
          if (visibleUserIdSet.has(userId)) userIdByRequestedId.set(candidateId, userId);
        });
        const sourceQuery = { userId: { $in: visibleUserIds } };
        const [analyses, resumes, profiles, sprints, weeklyReports, candidateDocuments] =
          visibleUserIds.length
            ? await Promise.all([
                db.collection('analyses').find(sourceQuery).toArray(),
                db
                  .collection('resumeanalyses')
                  .find(sourceQuery)
                  .sort({ analyzedAt: -1 })
                  .toArray(),
                db
                  .collection('publicprofiles')
                  .find({ ...sourceQuery, isPublic: true })
                  .project({ userId: 1, slug: 1, skills: 1, projects: 1 })
                  .toArray(),
                db.collection('careersprints').find(sourceQuery).sort({ updatedAt: -1 }).toArray(),
                db
                  .collection('weeklyreports')
                  .find(sourceQuery)
                  .sort({ weekEndDate: -1 })
                  .toArray(),
                db
                  .collection('candidates')
                  .find({ ...sourceQuery, isActive: true })
                  .toArray()
              ])
            : [[], [], [], [], [], []];
        const firstByUser = (documents) => {
          const result = new Map();
          for (const document of documents) {
            const key = String(document.userId);
            if (!result.has(key)) result.set(key, document);
          }
          return result;
        };
        const lastByUser = (documents) => {
          const result = new Map();
          for (const document of documents) result.set(String(document.userId), document);
          return result;
        };
        const analysisByUser = lastByUser(analyses);
        const resumeByUser = firstByUser(resumes);
        const profileByUser = lastByUser(profiles);
        const sprintByUser = firstByUser(sprints);
        const weeklyByUser = firstByUser(weeklyReports);
        const candidatesByUser = lastByUser(candidateDocuments);
        const userById = new Map(candidateUsers.map((user) => [String(user._id), user]));
        const clampScore = (value) => Math.max(0, Math.min(100, Number(value) || 0));
        const asNumber = (value) => Number(value || 0);
        const rowsByEvent = new Map();
        for (const [requestedId, userId] of userIdByRequestedId) {
          const user = userById.get(userId);
          if (!user) continue;
          const analysis = analysisByUser.get(userId);
          const resume = resumeByUser.get(userId);
          const profile = profileByUser.get(userId);
          const sprint = sprintByUser.get(userId);
          const weekly = weeklyByUser.get(userId);
          const tasks = Array.isArray(sprint?.tasks) ? sprint.tasks : [];
          const resumeScores = [
            asNumber(resume?.atsScore),
            asNumber(resume?.keywordDensity),
            asNumber(resume?.formatScore),
            asNumber(resume?.contentQuality)
          ];
          const resumeScore = resume
            ? Math.round(
                resumeScores.reduce((total, score) => total + score, 0) / resumeScores.length
              )
            : 0;
          const sprintCompletionRate =
            asNumber(weekly?.meta?.sprint?.completionRate) ||
            (tasks.length
              ? (tasks.filter((task) => task.isCompleted).length / tasks.length) * 100
              : 0);
          const projectCount = Array.isArray(profile?.projects) ? profile.projects.length : 0;
          const growthPotentialScore = clampScore(
            asNumber(weekly?.meta?.comparisons?.coverageDelta) +
              asNumber(weekly?.meta?.comparisons?.readinessDelta) +
              sprintCompletionRate * 0.4 +
              asNumber(weekly?.meta?.activity?.weeklyCommitSignal) * 0.4 +
              Math.min(projectCount * 12, 100) * 0.2
          );
          const candidateDocument = candidatesByUser.get(userId);
          const candidateSkillGaps = Array.isArray(candidateDocument?.skillGaps)
            ? candidateDocument.skillGaps
            : [];
          rowsByEvent.set(requestedId, {
            skillGaps:
              candidateSkillGaps.length > 0
                ? candidateSkillGaps
                : Array.isArray(analysis?.missingSkills)
                  ? analysis.missingSkills
                  : [],
            githubScore: analysis?.githubScore ?? candidateDocument?.githubScore ?? null,
            resumeScore: candidateDocument ? asNumber(candidateDocument.resumeScore) : resumeScore,
            growthPotentialScore: candidateDocument
              ? asNumber(candidateDocument.growthPotentialScore)
              : growthPotentialScore
          });
        }
        const candidateRows = events.flatMap((event) => {
          const requestedId = String(event.after?.candidateId || '');
          const candidate = rowsByEvent.get(requestedId);
          return candidate ? [{ timestamp: event.timestamp, ...candidate }] : [];
        });
        const skillCounts = new Map();
        const currentCandidates = candidateRows.filter((item) => item.timestamp >= since);
        let githubSum = 0;
        let resumeSum = 0;
        let growthSum = 0;
        for (const candidate of currentCandidates) {
          for (const rawSkill of candidate.skillGaps || []) {
            const skill = String(rawSkill || '').trim();
            if (skill) skillCounts.set(skill, (skillCounts.get(skill) || 0) + 1);
          }
          githubSum += Number(candidate.githubScore || 0);
          resumeSum += Number(candidate.resumeScore || 0);
          growthSum += Number(candidate.growthPotentialScore || 0);
        }
        const skillGaps = [...skillCounts.entries()]
          .map(([skill, count]) => ({ skill, count }))
          .sort((left, right) => right.count - left.count)
          .slice(0, 12);
        const unresolvedEventCount = events.filter((event) => {
          const requestedId = String(event.after?.candidateId || '');
          const resolvedUserId = userIdByRequestedId.get(requestedId);
          return !resolvedUserId || !userById.has(resolvedUserId);
        }).length;
        return {
          mode,
          method: 'read-only MongoDB joins matching recruiter candidate hydration',
          skillGaps,
          portfolioQuality: {
            avgGithubScore: currentCandidates.length
              ? Math.round(githubSum / currentCandidates.length)
              : 0,
            avgResumeScore: currentCandidates.length
              ? Math.round(resumeSum / currentCandidates.length)
              : 0,
            avgGrowthPotential: currentCandidates.length
              ? Math.round(growthSum / currentCandidates.length)
              : 0,
            sampleSize: currentCandidates.length
          },
          unresolvedEventCount
        };
      })(),
      db
        .collection('users')
        .aggregate([
          { $match: { organizationId: org._id, role: 'recruiter' } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
              inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
            }
          }
        ])
        .next(),
      db
        .collection('teams')
        .aggregate([
          { $match: { organizationId: org._id } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] } },
              inactive: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } }
            }
          }
        ])
        .next()
    ]);

  const statusMap = Object.fromEntries(
    (jobFacet?.statuses || []).map((item) => [item._id || 'missing', item.count])
  );
  const stackDistribution = (jobFacet?.stacks || []).map((item) => ({
    stack: item._id,
    count: item.count
  }));
  const monthMap = new Map(
    (jobFacet?.months || []).map((item) => [`${item._id.year}-${item._id.month}`, item.count])
  );
  const monthlyTrend = monthLabels().map(({ date, label }) => ({
    label,
    count: monthMap.get(`${date.getFullYear()}-${date.getMonth() + 1}`) || 0
  }));
  const invitationFunnel = {
    total: Number(inviteFacet?.total || 0),
    pending: Number(inviteFacet?.pending || 0),
    accepted: Number(inviteFacet?.accepted || 0),
    expired: Number(inviteFacet?.expired || 0),
    revoked: Number(inviteFacet?.revoked || 0)
  };
  const activityIds = activity.map((item) => String(item._id)).slice(0, 8);
  const teamScopedRecruiterIds = teamId
    ? [
        ...new Set(
          memberships
            .filter((membership) => sameId(membership.teamId, teamId))
            .map((membership) => String(membership.userId))
        )
      ].filter((id) => recruiters.some((recruiter) => sameId(recruiter._id, id)))
    : recruiters.map((recruiter) => String(recruiter._id));
  const visibleTeamCount = teamId
    ? teams.filter((team) => sameId(team._id, teamId)).length
    : teams.length;
  const data = await candidateData;
  const scopedRecruiters = teamId
    ? recruiters.filter(
        (recruiter) =>
          teamRecruiterIds.some((id) => sameId(id, recruiter._id)) &&
          activeValue(recruiter.isActive)
      )
    : null;

  return {
    teamId,
    recruiters: teamId ? teamRecruiterIds.length : recruiterCounts?.total || 0,
    activeRecruiters: teamId ? scopedRecruiters.length : recruiterCounts?.active || 0,
    inactiveRecruiters: teamId
      ? teamRecruiterIds.length - scopedRecruiters.length
      : recruiterCounts?.inactive || 0,
    totalTeams: teamId ? 1 : teamCounts?.total || 0,
    activeTeams: teamCounts?.active || 0,
    inactiveTeams: teamCounts?.inactive || 0,
    selectedTeamCount: visibleTeamCount,
    totalJobs: Object.values(statusMap).reduce((sum, count) => sum + count, 0),
    openJobs: statusMap.open || 0,
    draftJobs: statusMap.draft || 0,
    closedJobs: statusMap.closed || 0,
    stackDistribution,
    monthlyTrend,
    invitationFunnel,
    recentActivityIds: activityIds,
    candidateVisibility: data.mode,
    skillGapTrends: data.skillGaps,
    portfolioQuality: data.portfolioQuality,
    unresolvedCandidateAnalysisEvents: data.unresolvedEventCount,
    scopedRecruiters: teamScopedRecruiterIds.length
  };
}

async function main() {
  assertDatabaseTarget(mongoUri);
  require('dotenv').config({
    path: path.join(repositoryRoot, 'backend', '.env'),
    quiet: true
  });
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is unavailable; API comparison will not use the login endpoint.');
  }

  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    readPreference: 'secondaryPreferred'
  });
  try {
    await client.connect();
    const db = client.db('aianalyzer');
    const [orgs, teams, users, memberships, invitations, jobs, auditLogs] = await Promise.all([
      db
        .collection('organizations')
        .find({})
        .project({ _id: 1, name: 1, slug: 1, ownerId: 1, isSuspended: 1, dashboardConfig: 1 })
        .sort({ name: 1, _id: 1 })
        .toArray(),
      db
        .collection('teams')
        .find({})
        .project({ _id: 1, organizationId: 1, name: 1, slug: 1, isActive: 1, createdAt: 1 })
        .toArray(),
      db
        .collection('users')
        .find({})
        .project({
          _id: 1,
          organizationId: 1,
          role: 1,
          isActive: 1,
          isPublic: 1,
          email: 1,
          name: 1,
          sessionRevision: 1
        })
        .toArray(),
      db
        .collection('memberships')
        .find({})
        .project({ organizationId: 1, teamId: 1, userId: 1, role: 1, status: 1 })
        .toArray(),
      db
        .collection('invitations')
        .find({})
        .project({
          organizationId: 1,
          teamId: 1,
          email: 1,
          role: 1,
          status: 1,
          expiresAt: 1,
          createdAt: 1
        })
        .toArray(),
      db
        .collection('jobs')
        .find({})
        .project({
          _id: 1,
          organizationId: 1,
          recruiterId: 1,
          teamId: 1,
          title: 1,
          status: 1,
          stack: 1,
          createdAt: 1
        })
        .toArray(),
      db
        .collection('auditlogs')
        .find({})
        .project({
          _id: 1,
          organizationId: 1,
          actor: 1,
          teamId: 1,
          action: 1,
          method: 1,
          route: 1,
          statusCode: 1,
          timestamp: 1,
          deleted: 1,
          after: 1
        })
        .toArray()
    ]);
    const orgById = keyById(orgs);
    const teamById = keyById(teams);
    const userById = keyById(users);
    const outputOrganizations = [];
    const comparisonFailures = [];
    const expectedSuspended403Organizations = [];
    const apiCoverageUnavailableOrganizations = [];
    const teamComparisons = [];
    let singleTeamOrgId = null;
    let multiTeamOrgId = null;

    for (const org of orgs) {
      const orgTeams = teams.filter((team) => sameId(team.organizationId, org._id));
      const orgRecruiters = users.filter(
        (user) => sameId(user.organizationId, org._id) && user.role === 'recruiter'
      );
      const orgMemberships = memberships.filter(
        (membership) =>
          sameId(membership.organizationId, org._id) &&
          membership.status === 'active' &&
          membership.teamId
      );
      const orgJobs = jobs.filter((job) => sameId(job.organizationId, org._id));
      const orgInvitations = invitations.filter((invitation) =>
        sameId(invitation.organizationId, org._id)
      );
      const orgActivity = auditLogs.filter((log) => sameId(log.organizationId, org._id));
      const savedTeam = org.dashboardConfig?.defaultTeamId;
      const savedTeamRow = savedTeam ? teamById.get(String(savedTeam)) : null;
      const duplicatePending = new Map();
      for (const invite of orgInvitations) {
        if (invite.status !== 'pending' || new Date(invite.expiresAt) <= now) continue;
        const duplicateKey = `${String(invite.teamId || '')}|${String(invite.email || '')
          .trim()
          .toLowerCase()}`;
        duplicatePending.set(duplicateKey, (duplicatePending.get(duplicateKey) || 0) + 1);
      }
      const potentialDuplicateJobs = new Map();
      for (const job of orgJobs) {
        const duplicateKey = `${String(job.recruiterId || '')}|${String(job.title || '')
          .trim()
          .toLowerCase()}`;
        potentialDuplicateJobs.set(
          duplicateKey,
          (potentialDuplicateJobs.get(duplicateKey) || 0) + 1
        );
      }

      const teamDistribution = orgTeams.map((team) => {
        const teamMemberships = orgMemberships.filter((membership) =>
          sameId(membership.teamId, team._id)
        );
        const recruiterIds = new Set(
          teamMemberships.map((membership) => String(membership.userId))
        );
        const teamJobs = orgJobs.filter(
          (job) =>
            sameId(job.teamId, team._id) ||
            (!job.teamId && recruiterIds.has(String(job.recruiterId)))
        );
        return {
          id: String(team._id),
          name: team.name,
          slug: team.slug,
          active: activeValue(team.isActive),
          activeMemberCount: new Set(teamMemberships.map((membership) => String(membership.userId)))
            .size,
          recruiterCount: orgRecruiters.filter((recruiter) =>
            recruiterIds.has(String(recruiter._id))
          ).length,
          jobCount: teamJobs.length,
          pendingInvitations: orgInvitations.filter(
            (invite) =>
              sameId(invite.teamId, team._id) &&
              invite.status === 'pending' &&
              new Date(invite.expiresAt) > now
          ).length
        };
      });

      const orgName = String(org.name || '');
      const orgSlug = String(org.slug || '');
      const summary = {
        id: String(org._id),
        name: orgName,
        slug: orgSlug,
        suspended: org.isSuspended === true,
        dashboardConfig: org.dashboardConfig || null,
        teamCount: orgTeams.length,
        activeTeamCount: orgTeams.filter((team) => activeValue(team.isActive)).length,
        inactiveTeamCount: orgTeams.filter((team) => !activeValue(team.isActive)).length,
        recruiterCount: orgRecruiters.length,
        activeRecruiterCount: orgRecruiters.filter((user) => activeValue(user.isActive)).length,
        inactiveRecruiterCount: orgRecruiters.filter((user) => !activeValue(user.isActive)).length,
        jobCount: orgJobs.length,
        jobStatusCounts: Object.fromEntries(
          ['open', 'draft', 'closed'].map((status) => [
            status,
            orgJobs.filter((job) => job.status === status).length
          ])
        ),
        invitationStatuses: Object.fromEntries(
          ['pending', 'accepted', 'expired', 'revoked'].map((status) => [
            status,
            orgInvitations.filter((invite) => invite.status === status).length
          ])
        ),
        recentActivity30d: orgActivity.filter(
          (log) => log.deleted !== true && new Date(log.timestamp) >= since
        ).length,
        defaultTeamStatus: savedTeam
          ? !savedTeamRow
            ? 'missing-or-cross-organization'
            : sameId(savedTeamRow.organizationId, org._id)
              ? activeValue(savedTeamRow.isActive)
                ? 'valid'
                : 'inactive'
              : 'cross-organization'
          : 'not-set',
        teamDistribution,
        dataQuality: {
          duplicatePendingInvitationGroups: [...duplicatePending.values()].filter(
            (count) => count > 1
          ).length,
          potentialDuplicateJobGroups: [...potentialDuplicateJobs.values()].filter(
            (count) => count > 1
          ).length,
          orphanMemberships: orgMemberships.filter(
            (membership) =>
              !userById.has(String(membership.userId)) || !teamById.has(String(membership.teamId))
          ).length,
          missingOrInactiveRecruiters: orgRecruiters.filter(
            (recruiter) => !recruiter.name || !recruiter.email || !activeValue(recruiter.isActive)
          ).length
        }
      };
      outputOrganizations.push(summary);

      const admin =
        users.find(
          (user) =>
            sameId(user._id, org.ownerId) && user.role === 'admin' && activeValue(user.isActive)
        ) ||
        users.find(
          (user) =>
            sameId(user.organizationId, org._id) &&
            user.role === 'admin' &&
            activeValue(user.isActive)
        );
      if (!admin) {
        summary.api = {
          overviewStatus: null,
          performanceStatus: null,
          reason: 'No active organization admin account was available for a read-only API token.',
          comparison: 'unavailable'
        };
        apiCoverageUnavailableOrganizations.push(String(org._id));
        continue;
      }

      if (org.isSuspended !== true) {
        if (!singleTeamOrgId && orgTeams.length === 1) singleTeamOrgId = String(org._id);
        if (!multiTeamOrgId && orgTeams.length >= 2) multiTeamOrgId = String(org._id);
      }

      const token = jwt.sign(
        { id: String(admin._id), sessionRevision: Number(admin.sessionRevision || 0) },
        process.env.JWT_SECRET,
        {
          expiresIn: '2m',
          issuer: process.env.JWT_ISSUER || 'devinsight-api',
          audience: process.env.JWT_AUDIENCE || 'devinsight-web'
        }
      );
      const [overviewResponse, performanceResponse] = await Promise.all([
        apiGet('/api/admin/overview', token),
        apiGet('/api/admin-console/performance?days=30', token)
      ]);
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (
        org.isSuspended === true &&
        overviewResponse.status === 403 &&
        performanceResponse.status === 403
      ) {
        summary.api = {
          overviewStatus: overviewResponse.status,
          performanceStatus: performanceResponse.status,
          comparison: 'expected-suspension-access-control'
        };
        expectedSuspended403Organizations.push(String(org._id));
        continue;
      }
      const performance = performanceResponse.payload || {};
      const overview = overviewResponse.payload?.overview || {};
      const independentlyAggregated = await getPerformance(
        db,
        org,
        orgRecruiters,
        orgTeams,
        orgMemberships
      );
      const jobStatusMatches =
        Number(performance.hiringAnalytics?.total) === independentlyAggregated.totalJobs &&
        Number(performance.hiringAnalytics?.open) === independentlyAggregated.openJobs &&
        Number(performance.hiringAnalytics?.draft) === independentlyAggregated.draftJobs &&
        Number(performance.hiringAnalytics?.closed) === independentlyAggregated.closedJobs;
      const invitationMatches =
        JSON.stringify(performance.hiringAnalytics?.invitationFunnel || {}) ===
        JSON.stringify(independentlyAggregated.invitationFunnel);
      const stackMap = (items = []) =>
        Object.fromEntries(
          [...items]
            .map((item) => [String(item.stack), Number(item.count)])
            .sort(([a], [b]) => a.localeCompare(b))
        );
      const monthMap = (items = []) =>
        Object.fromEntries(
          [...items]
            .map((item) => [String(item.label), Number(item.count)])
            .sort(([a], [b]) => a.localeCompare(b))
        );
      const comparisons = {
        recruiterCount: compareValue(
          performance.summary?.totalRecruiters,
          independentlyAggregated.recruiters
        ),
        activeRecruiterCount: compareValue(
          performance.summary?.activeRecruiters,
          independentlyAggregated.activeRecruiters
        ),
        teamCount: compareValue(
          performance.summary?.totalTeams,
          independentlyAggregated.totalTeams
        ),
        pendingInvitations: compareValue(
          performance.summary?.pendingInvitations,
          independentlyAggregated.invitationFunnel.pending
        ),
        jobStatusCounts: {
          api: {
            total: performance.hiringAnalytics?.total,
            open: performance.hiringAnalytics?.open,
            draft: performance.hiringAnalytics?.draft,
            closed: performance.hiringAnalytics?.closed
          },
          mongodb: {
            total: independentlyAggregated.totalJobs,
            open: independentlyAggregated.openJobs,
            draft: independentlyAggregated.draftJobs,
            closed: independentlyAggregated.closedJobs
          },
          matches: jobStatusMatches
        },
        invitationFunnel: {
          api: performance.hiringAnalytics?.invitationFunnel || null,
          mongodb: independentlyAggregated.invitationFunnel,
          matches: invitationMatches
        },
        stackDistribution: {
          api: stackMap(performance.hiringAnalytics?.stackDistribution),
          mongodb: stackMap(independentlyAggregated.stackDistribution),
          matches:
            JSON.stringify(stackMap(performance.hiringAnalytics?.stackDistribution)) ===
            JSON.stringify(stackMap(independentlyAggregated.stackDistribution))
        },
        monthlyTrend: {
          api: monthMap(performance.hiringAnalytics?.monthlyTrend),
          mongodb: monthMap(independentlyAggregated.monthlyTrend),
          matches:
            JSON.stringify(monthMap(performance.hiringAnalytics?.monthlyTrend)) ===
            JSON.stringify(monthMap(independentlyAggregated.monthlyTrend))
        },
        skillGapTrends: {
          api: performance.skillGapTrends || [],
          mongodb: independentlyAggregated.skillGapTrends,
          matches:
            JSON.stringify(performance.skillGapTrends || []) ===
            JSON.stringify(independentlyAggregated.skillGapTrends)
        },
        portfolioQuality: {
          api: performance.portfolioQuality || null,
          mongodb: independentlyAggregated.portfolioQuality,
          matches:
            JSON.stringify(performance.portfolioQuality || null) ===
            JSON.stringify(independentlyAggregated.portfolioQuality)
        },
        recentActivityIds: {
          api: (performance.recentActivity || []).map((item) => String(item._id)),
          mongodb: independentlyAggregated.recentActivityIds,
          matches:
            JSON.stringify((performance.recentActivity || []).map((item) => String(item._id))) ===
            JSON.stringify(independentlyAggregated.recentActivityIds)
        },
        overviewRecruitersCount: compareValue(overview.recruitersCount, orgRecruiters.length),
        overviewJobsCount: compareValue(overview.jobsCount, orgJobs.length)
      };
      summary.api = {
        overviewStatus: overviewResponse.status,
        performanceStatus: performanceResponse.status,
        comparisons,
        analyticsPresent: {
          skillGapTrends: Array.isArray(performance.skillGapTrends),
          portfolioQuality: Boolean(performance.portfolioQuality),
          monthlyTrend: Array.isArray(performance.hiringAnalytics?.monthlyTrend),
          stackDistribution: Array.isArray(performance.hiringAnalytics?.stackDistribution),
          recentActivity: Array.isArray(performance.recentActivity)
        }
      };
      if (overviewResponse.status !== 200 || performanceResponse.status !== 200) {
        comparisonFailures.push({
          organizationId: String(org._id),
          issue: 'api-status',
          overviewStatus: overviewResponse.status,
          performanceStatus: performanceResponse.status
        });
      }
      for (const [field, result] of Object.entries(comparisons)) {
        if (result && result.matches === false)
          comparisonFailures.push({ organizationId: String(org._id), issue: `mismatch-${field}` });
      }
    }

    const singleOrg = outputOrganizations.find((org) => org.id === singleTeamOrgId);
    const multiOrg = outputOrganizations.find((org) => org.id === multiTeamOrgId);
    for (const [org, teamLimit] of [
      [singleOrg, 1],
      [multiOrg, 2]
    ]) {
      if (!org) continue;
      const source = orgById.get(org.id);
      const orgTeams = teams
        .filter((team) => sameId(team.organizationId, source._id))
        .slice(0, teamLimit);
      const orgRecruiters = users.filter(
        (user) => sameId(user.organizationId, source._id) && user.role === 'recruiter'
      );
      const orgMemberships = memberships.filter(
        (membership) =>
          sameId(membership.organizationId, source._id) &&
          membership.status === 'active' &&
          membership.teamId
      );
      const admin =
        users.find(
          (user) =>
            sameId(user._id, source.ownerId) && user.role === 'admin' && activeValue(user.isActive)
        ) ||
        users.find(
          (user) =>
            sameId(user.organizationId, source._id) &&
            user.role === 'admin' &&
            activeValue(user.isActive)
        );
      if (!admin) continue;
      const token = jwt.sign(
        { id: String(admin._id), sessionRevision: Number(admin.sessionRevision || 0) },
        process.env.JWT_SECRET,
        {
          expiresIn: '2m',
          issuer: process.env.JWT_ISSUER || 'devinsight-api',
          audience: process.env.JWT_AUDIENCE || 'devinsight-web'
        }
      );
      for (const team of orgTeams) {
        const performanceResponse = await apiGet(
          `/api/admin-console/performance?days=30&teamId=${team._id}`,
          token
        );
        const api = performanceResponse.payload || {};
        const mongodb = await getPerformance(
          db,
          source,
          orgRecruiters,
          teams.filter((entry) => sameId(entry.organizationId, source._id)),
          orgMemberships,
          String(team._id)
        );
        const expected = {
          recruiterCount: mongodb.recruiters,
          pendingInvitations: mongodb.invitationFunnel.pending,
          totalJobs: mongodb.totalJobs,
          openJobs: mongodb.openJobs,
          draftJobs: mongodb.draftJobs,
          closedJobs: mongodb.closedJobs
        };
        const actual = {
          recruiterCount: api.summary?.totalRecruiters,
          pendingInvitations: api.summary?.pendingInvitations,
          totalJobs: api.hiringAnalytics?.total,
          openJobs: api.hiringAnalytics?.open,
          draftJobs: api.hiringAnalytics?.draft,
          closedJobs: api.hiringAnalytics?.closed
        };
        const matches = Object.keys(expected).every(
          (key) => Number(actual[key]) === Number(expected[key])
        );
        teamComparisons.push({
          organization: org.name,
          team: team.name,
          status: performanceResponse.status,
          actual,
          mongodb: expected,
          matches
        });
        if (performanceResponse.status !== 200 || !matches)
          comparisonFailures.push({
            organizationId: org.id,
            teamId: String(team._id),
            issue: 'selected-team-analytics-mismatch',
            status: performanceResponse.status
          });
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
    }

    const duplicateOrgSlugs = Object.entries(
      orgs.reduce((map, org) => {
        const key = String(org.slug || '')
          .trim()
          .toLowerCase();
        if (key) map[key] = (map[key] || 0) + 1;
        return map;
      }, {})
    )
      .filter(([, count]) => count > 1)
      .map(([slug, count]) => ({ slug, count }));
    const duplicateTeamSlugs = teams.filter((team, index) =>
      teams.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          sameId(other.organizationId, team.organizationId) &&
          String(other.slug || '')
            .trim()
            .toLowerCase() ===
            String(team.slug || '')
              .trim()
              .toLowerCase()
      )
    ).length;
    const unmatchedDefaultTeams = outputOrganizations
      .filter((org) =>
        ['missing-or-cross-organization', 'inactive'].includes(org.defaultTeamStatus)
      )
      .map((org) => ({ id: org.id, name: org.name, defaultTeamStatus: org.defaultTeamStatus }));
    const evidence = {
      checkedAt: now.toISOString(),
      database: 'aianalyzer',
      readOnly: true,
      permanentDatabaseWrites: 0,
      apiMethod: 'GET only; short-lived in-memory JWT; no login endpoint used',
      apiOrigin,
      dateWindowDays: days,
      organizationCount: orgs.length,
      organizationCountMatchesExpected: orgs.length === 16,
      teamCount: teams.length,
      recruiterCount: users.filter((user) => user.role === 'recruiter').length,
      jobCount: jobs.length,
      invitationCount: invitations.length,
      auditLogCount: auditLogs.length,
      singleTeamOrganization: singleOrg
        ? { id: singleOrg.id, name: singleOrg.name, teamCount: singleOrg.teamCount }
        : null,
      multiTeamOrganization: multiOrg
        ? { id: multiOrg.id, name: multiOrg.name, teamCount: multiOrg.teamCount }
        : null,
      duplicateOrgSlugs,
      duplicateTeamSlugRecords: duplicateTeamSlugs,
      organizationsWithInvalidOrInactiveDefaultTeam: unmatchedDefaultTeams,
      teamAnalyticsComparisons: teamComparisons,
      apiComparisonFailureCount: comparisonFailures.length,
      apiComparisonFailures: comparisonFailures,
      expectedSuspended403Organizations,
      apiCoverageUnavailableOrganizations,
      candidateAnalyticsMethod:
        'Read-only MongoDB joins matching recruiter candidate hydration (user aliases and candidate sources)',
      organizations: outputOrganizations
    };
    fs.mkdirSync(evidenceDirectory, { recursive: true });
    const outputPath = path.join(evidenceDirectory, 'aianalyzer-readonly-verification.json');
    fs.writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(
      JSON.stringify(
        {
          outputPath,
          organizationCount: evidence.organizationCount,
          teamCount: evidence.teamCount,
          comparisonFailureCount: evidence.apiComparisonFailureCount,
          singleTeamOrganization: evidence.singleTeamOrganization,
          multiTeamOrganization: evidence.multiTeamOrganization,
          duplicateOrgSlugCount: evidence.duplicateOrgSlugs.length,
          duplicateTeamSlugRecords: evidence.duplicateTeamSlugRecords,
          invalidDefaultTeamCount: evidence.organizationsWithInvalidOrInactiveDefaultTeam.length
        },
        null,
        2
      )
    );
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
});
