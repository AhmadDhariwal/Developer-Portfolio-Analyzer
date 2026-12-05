const { listRecruiterAnalytics } = require('./recruiterAnalyticsService');
const { listRecruiterActivities } = require('./recruiterActivityService');
const { getRecruiterScope } = require('../../utils/hub/recruiterAccess');
const Organization = require('../../../admin/models/organization');

const getRecruiterDashboard = async (req) => {
  const scope = await getRecruiterScope(req);
  const [analytics, activities, organization] = await Promise.all([
    listRecruiterAnalytics(req, scope, { dashboard: true }),
    listRecruiterActivities({
      recruiterId: scope.recruiterId,
      organizationId: scope.organizationId,
      query: { limit: 12 }
    }),
    scope.organizationId
      ? Organization.findById(scope.organizationId).select('_id name description').lean()
      : null
  ]);

  return {
    metrics: analytics.metrics,
    reporting: analytics.reporting,
    charts: analytics.charts,
    widgets: {
      assignedTeams: scope.teams,
      recentActivity: activities.logs.slice(0, 8),
      topCandidates: analytics.widgets?.topCandidates || [],
      recentJobs: analytics.widgets?.recentJobs || [],
      recentMatches: analytics.widgets?.recentMatches || [],
      pendingFollowUps: analytics.widgets?.pendingFollowUps || [],
      aiInsights: (analytics.charts?.topSkillsDemand || [])
        .slice(0, 5)
        .map((item) => `Skill demand is strongest for ${item.label}.`)
    },
    profile: {
      recruiterId: scope.recruiterId,
      organizationId: scope.organizationId,
      organizationName: organization?.name || '',
      organizationDescription: organization?.description || '',
      name: req.user?.name || 'Recruiter',
      teams: scope.teams
    }
  };
};

module.exports = {
  getRecruiterDashboard
};
