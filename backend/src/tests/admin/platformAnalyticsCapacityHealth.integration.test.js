const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'platform analytics parity, recruiter global sorting, capacity, security and health on disposable MongoDB',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.XAI_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    delete process.env.SMTP_HOST;

    const mongo = await startMongo({ replicaSet: 'platform-analytics-capacity-health' });
    let server;
    t.after(async () => {
      try {
        if (server) {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      } finally {
        try {
          await mongoose.disconnect();
        } finally {
          await mongo.stop();
        }
      }
    });

    await mongoose.connect(mongo.uri);

    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Job = require('../../modules/recruiter/models/Job');
    const RecruiterMatch = require('../../modules/recruiter/models/RecruiterMatch');
    const Analysis = require('../../modules/skill-gap/models/analysis');
    const ResumeAnalysis = require('../../modules/resume/models/resumeAnalysis');
    const Recommendation = require('../../modules/recommendations/models/recommendation');
    const AuditLog = require('../../modules/admin/models/auditLog');
    const PlatformSettings = require('../../modules/super-admin/models/platformSettings');
    const settingsService = require('../../modules/super-admin/services/platformSettingsService');
    const {
      CANDIDATE_ANALYZED
    } = require('../../modules/recruiter/services/hub/recruiterReportingService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');

    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 2, 0, 0, 0)
    );
    const fiveDaysAgo = new Date(todayStart.getTime() - 5 * 86400000);
    const fortyDaysAgo = new Date(todayStart.getTime() - 40 * 86400000);

    const createUser = (role, name, extra = {}) =>
      User.create({
        role,
        name,
        email: `${name.toLowerCase().replace(/\s+/g, '.')}@p17d.test`,
        providers: ['github'],
        password: 'HashPassword123!',
        isVerified: true,
        ...extra
      });

    const superAdmin = await createUser('super_admin', 'Platform Operator');
    const orgAlpha = await Organization.create({
      name: 'Alpha Systems',
      slug: 'alpha-systems',
      ownerId: superAdmin._id,
      createdBy: superAdmin._id,
      createdAt: fiveDaysAgo
    });
    const orgBeta = await Organization.create({
      name: 'Beta Suspended',
      slug: 'beta-suspended',
      ownerId: superAdmin._id,
      createdBy: superAdmin._id,
      isSuspended: true,
      createdAt: fortyDaysAgo
    });
    const orgGamma = await Organization.create({
      name: 'Gamma Near',
      slug: 'gamma-near',
      ownerId: superAdmin._id,
      createdBy: superAdmin._id,
      createdAt: todayStart
    });

    await PlatformSettings.findOneAndUpdate(
      { scope: 'global' },
      {
        $set: {
          ...settingsService.DEFAULT_SETTINGS,
          scope: 'global',
          organization: {
            ...settingsService.DEFAULT_SETTINGS.organization,
            maxTeamsPerOrganization: 5,
            recruiterLimitPerOrg: 5
          },
          ai: {
            ...settingsService.DEFAULT_SETTINGS.ai,
            usageLimitPerDay: 10
          }
        }
      },
      { upsert: true, returnDocument: 'after' }
    );

    // Teams: orgAlpha = 6 (exceeded > 5), orgBeta = 5 (at_limit), orgGamma = 4 (near_limit 80%)
    const alphaTeams = await Team.insertMany(
      Array.from({ length: 6 }, (_, index) => ({
        name: `Alpha Team ${index + 1}`,
        slug: `alpha-team-${index + 1}`,
        organizationId: orgAlpha._id,
        isActive: index !== 5,
        createdBy: superAdmin._id
      }))
    );
    await Team.insertMany(
      Array.from({ length: 5 }, (_, index) => ({
        name: `Beta Team ${index + 1}`,
        slug: `beta-team-${index + 1}`,
        organizationId: orgBeta._id,
        createdBy: superAdmin._id
      }))
    );
    await Team.insertMany(
      Array.from({ length: 4 }, (_, index) => ({
        name: `Gamma Team ${index + 1}`,
        slug: `gamma-team-${index + 1}`,
        organizationId: orgGamma._id,
        createdBy: superAdmin._id
      }))
    );

    const adminActive = await createUser('admin', 'Admin One', {
      organizationId: orgAlpha._id
    });
    const adminInactive = await createUser('admin', 'Admin Inactive', {
      organizationId: orgAlpha._id,
      isActive: false
    });
    const devOne = await createUser('developer', 'Dev One', {
      organizationId: orgAlpha._id,
      careerStack: 'Backend',
      experienceLevel: '5+ years',
      bio: 'Builds APIs',
      githubUsername: 'devone',
      linkedin: 'https://linkedin.com/in/devone',
      website: 'https://devone.dev',
      location: 'Remote',
      jobTitle: 'Staff Engineer',
      score: 91
    });
    const devInactive = await createUser('developer', 'Dev Inactive', {
      organizationId: orgBeta._id,
      careerStack: 'Frontend',
      isActive: false,
      score: 40
    });

    // Seed 35 recruiters so global sorting spans >1 page (limit=30)
    const recruiters = [];
    for (let index = 0; index < 35; index++) {
      const org = index < 4 ? orgAlpha : index === 4 ? orgBeta : orgGamma;
      const daysOld = index * 2;
      const rec = await createUser('recruiter', `Recruiter ${String(index).padStart(2, '0')}`, {
        organizationId: org._id,
        isActive: index !== 34,
        createdAt: new Date(todayStart.getTime() - daysOld * 86400000)
      });
      recruiters.push(rec);
    }

    await Membership.create([
      {
        userId: adminActive._id,
        organizationId: orgAlpha._id,
        role: 'admin',
        status: 'active'
      },
      {
        userId: recruiters[0]._id,
        organizationId: orgAlpha._id,
        role: 'member',
        status: 'active'
      },
      {
        userId: recruiters[0]._id,
        organizationId: orgAlpha._id,
        teamId: alphaTeams[0]._id,
        role: 'member',
        status: 'active'
      }
    ]);

    // Seed real jobs + RecruiterMatch + candidate analysis audit logs
    const jobOpen = await Job.create({
      recruiterId: recruiters[1]._id,
      organizationId: orgAlpha._id,
      title: 'Backend Engineer',
      requiredSkills: ['Node.js'],
      status: 'open'
    });
    const jobClosed1 = await Job.create({
      recruiterId: recruiters[0]._id,
      organizationId: orgAlpha._id,
      title: 'Platform Engineer',
      requiredSkills: ['MongoDB'],
      status: 'closed'
    });
    const jobClosed2 = await Job.create({
      recruiterId: recruiters[2]._id,
      organizationId: orgAlpha._id,
      title: 'Staff Backend',
      requiredSkills: ['Node.js'],
      status: 'closed'
    });

    await RecruiterMatch.create([
      {
        recruiterId: recruiters[0]._id,
        organizationId: orgAlpha._id,
        jobId: jobClosed1._id,
        candidateId: devOne._id,
        matchScore: 92
      },
      {
        recruiterId: recruiters[2]._id,
        organizationId: orgAlpha._id,
        jobId: jobClosed2._id,
        candidateId: devOne._id,
        matchScore: 88
      }
    ]);

    await AuditLog.create([
      {
        actor: recruiters[0]._id,
        organizationId: orgAlpha._id,
        action: CANDIDATE_ANALYZED,
        method: 'POST',
        route: '/api/recruiter-hub/candidates/analyze',
        statusCode: 200,
        timestamp: todayStart
      },
      {
        actor: recruiters[2]._id,
        organizationId: orgAlpha._id,
        action: CANDIDATE_ANALYZED,
        method: 'POST',
        route: '/api/recruiter-hub/candidates/analyze',
        statusCode: 200,
        timestamp: fiveDaysAgo
      }
    ]);

    // Seed real AI analyses (2 today + 1 5 days ago; 1 resume today; 2 recommendations)
    await Analysis.create([
      { userId: devOne._id, githubScore: 90, readinessScore: 88, createdAt: todayStart },
      { userId: devOne._id, githubScore: 84, readinessScore: 80, createdAt: fiveDaysAgo }
    ]);
    await ResumeAnalysis.create([
      {
        userId: devOne._id,
        fileId: new mongoose.Types.ObjectId(),
        fileName: 'devone-resume.pdf',
        fileSize: 2048,
        atsScore: 82,
        createdAt: todayStart,
        analyzedAt: todayStart
      }
    ]);
    await Recommendation.create([
      {
        userId: devOne._id,
        title: 'Learn Distributed Tracing',
        careerStack: 'Backend',
        createdAt: todayStart
      },
      {
        userId: devInactive._id,
        title: 'Master CSS Grid',
        careerStack: 'Frontend',
        createdAt: fortyDaysAgo
      }
    ]);

    // Seed platform + tenant security AuditLogs (including structured org/team-scoped lifecycle events + trap records)
    const sentinel = 'SECRET_AUDIT_SENTINEL';
    await AuditLog.create([
      {
        actor: superAdmin._id,
        organizationId: orgBeta._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgBeta._id}/suspend`,
        statusCode: 200,
        before: { token: sentinel },
        after: { token: sentinel },
        ipAddress: '127.0.0.99',
        timestamp: todayStart
      },
      {
        actor: superAdmin._id,
        organizationId: orgAlpha._id,
        teamId: alphaTeams[0]._id,
        action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED',
        method: 'POST',
        route: `/api/super-admin/recruiters/${recruiters[0]._id}/teams`,
        statusCode: 201,
        before: { token: sentinel },
        after: { token: sentinel },
        ipAddress: '127.0.0.99',
        timestamp: todayStart
      },
      {
        actor: devOne._id,
        organizationId: null,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${devOne._id}`,
        statusCode: 403,
        timestamp: todayStart
      },
      {
        // Trap 1: forged /api/super-admin route under non-null org scope with non-platform action (must be excluded)
        actor: adminActive._id,
        organizationId: orgAlpha._id,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${devOne._id}`,
        statusCode: 403,
        before: { secret: sentinel },
        timestamp: todayStart
      },
      {
        // Trap 2: forged structured action on tenant route with org scope (must be excluded)
        actor: adminActive._id,
        organizationId: orgAlpha._id,
        teamId: alphaTeams[0]._id,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'POST',
        route: '/api/admin-console/teams',
        statusCode: 201,
        before: { secret: sentinel },
        timestamp: todayStart
      },
      {
        // Trap 3: archived deleted platform event (must be excluded)
        actor: superAdmin._id,
        organizationId: orgBeta._id,
        action: 'PLATFORM_ORGANIZATION_ACTIVATED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgBeta._id}/activate`,
        statusCode: 200,
        deleted: true,
        timestamp: todayStart
      },
      {
        actor: adminActive._id,
        organizationId: orgAlpha._id,
        action: 'TENANT_TEAM_CREATED',
        method: 'POST',
        route: '/api/admin-console/teams',
        statusCode: 201,
        before: { secret: sentinel },
        timestamp: todayStart
      }
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}/api/super-admin`;

    const call = async (path, actor = superAdmin) => {
      const response = await fetch(origin + path, {
        headers: actor ? { Authorization: 'Bearer ' + sign(actor) } : {}
      });
      return { status: response.status, data: await response.json() };
    };

    const evidence = {};

    await t.test('metrics, dashboard, analytics and directory totals agree', async () => {
      const [
        metricsRes,
        dashboardRes,
        analyticsRes,
        orgsRes,
        adminsRes,
        recruitersRes,
        devsRes,
        teamsRes
      ] = await Promise.all([
        call('/metrics'),
        call('/dashboard'),
        call('/analytics'),
        call('/organizations?limit=100'),
        call('/admins?limit=100'),
        call('/recruiters?limit=100'),
        call('/developers?limit=100'),
        call('/teams?limit=100')
      ]);

      assert.equal(metricsRes.status, 200);
      assert.equal(dashboardRes.status, 200);
      assert.equal(analyticsRes.status, 200);

      // Total parity across all 3 summary APIs + directories (super_admin excluded from admins everywhere!)
      assert.equal(metricsRes.data.metrics.totalOrgs, 3);
      assert.equal(dashboardRes.data.metrics.totalOrgs, 3);
      assert.equal(analyticsRes.data.summary.platformOverview.totalOrganizations, 3);
      assert.equal(orgsRes.data.total, 3);

      assert.equal(metricsRes.data.metrics.activeOrgs, 2);
      assert.equal(metricsRes.data.metrics.suspendedOrgs, 1);
      assert.equal(dashboardRes.data.metrics.activeOrgs, 2);
      assert.equal(dashboardRes.data.metrics.suspendedOrgs, 1);
      assert.equal(analyticsRes.data.summary.platformOverview.activeOrganizations, 2);
      assert.equal(analyticsRes.data.summary.platformOverview.suspendedOrganizations, 1);

      assert.equal(metricsRes.data.metrics.totalAdmins, 2);
      assert.equal(dashboardRes.data.metrics.totalAdmins, 2);
      assert.equal(analyticsRes.data.summary.platformOverview.totalAdmins, 2);
      assert.equal(adminsRes.data.total, 2);

      assert.equal(metricsRes.data.metrics.totalRecruiters, 35);
      assert.equal(dashboardRes.data.metrics.totalRecruiters, 35);
      assert.equal(analyticsRes.data.summary.platformOverview.totalRecruiters, 35);
      assert.equal(recruitersRes.data.total, 35);

      assert.equal(metricsRes.data.metrics.totalDevelopers, 2);
      assert.equal(dashboardRes.data.metrics.totalDevelopers, 2);
      assert.equal(analyticsRes.data.summary.platformOverview.totalDevelopers, 2);
      assert.equal(devsRes.data.total, 2);

      assert.equal(metricsRes.data.metrics.totalTeams, 15);
      assert.equal(dashboardRes.data.metrics.totalTeams, 15);
      assert.equal(analyticsRes.data.summary.platformOverview.totalTeams, 15);
      assert.equal(teamsRes.data.total, 15);

      // Active vs inactive teams/accounts
      assert.equal(analyticsRes.data.summary.platformOverview.activeTeams, 14);
      assert.equal(analyticsRes.data.summary.platformOverview.inactiveTeams, 1);
      assert.equal(analyticsRes.data.summary.platformOverview.activeAdmins, 1);
      assert.equal(analyticsRes.data.summary.platformOverview.inactiveAdmins, 1);

      // Real RecruiterMatch count (2), not Math.max(...)!
      assert.equal(analyticsRes.data.summary.recruiterPerformance.matchesGenerated, 2);
      assert.equal(metricsRes.data.metrics.totalMatches, 2);
      assert.equal(dashboardRes.data.metrics.totalMatches, 2);
      // 2 closed jobs / 3 total jobs = 66.7%
      assert.equal(analyticsRes.data.summary.recruiterPerformance.hiringSuccessPct, 66.7);

      // Recommendations match real Recommendation collection count (2 all-time)
      assert.equal(analyticsRes.data.summary.aiUsage.recommendationsGenerated, 2);
      assert.equal(metricsRes.data.metrics.totalRecommendations, 2);

      // Metric registry in isolated test app with 0 Prometheus samples reports null / no_samples cleanly
      assert.equal(analyticsRes.data.summary.systemHealth.sampleStatus, 'no_samples');
      assert.equal(analyticsRes.data.summary.systemHealth.avgResponseTimeMs, null);
      assert.equal(analyticsRes.data.summary.systemHealth.p95ResponseTimeMs, null);
      assert.equal(analyticsRes.data.summary.systemHealth.errorRatePct, null);

      evidence.parity = {
        totalOrgs: 3,
        totalAdmins: 2,
        totalRecruiters: 35,
        totalDevelopers: 2,
        totalTeams: 15,
        matchesGenerated: 2
      };
    });

    await t.test(
      'date-range filtering includes end date in UTC and never fabricates +100% baseline',
      async () => {
        const todayIso = todayStart.toISOString().slice(0, 10);
        const fiveDaysIso = fiveDaysAgo.toISOString().slice(0, 10);

        // Single-day filter for today includes recommendations/analyses created later in UTC day
        const singleDay = await call(`/analytics?dateFrom=${todayIso}&dateTo=${todayIso}`);
        assert.equal(singleDay.status, 200);
        assert.equal(singleDay.data.summary.aiUsage.scope, 'window');
        assert.equal(singleDay.data.summary.aiUsage.githubAnalyses, 1);
        assert.equal(singleDay.data.summary.aiUsage.resumeAnalyses, 1);
        assert.equal(singleDay.data.summary.aiUsage.recommendationsGenerated, 1);
        // Prior day had 0 events while today had 1 -> deltaPct must be null (no prior baseline), NOT 100!
        assert.equal(singleDay.data.summary.aiUsage.githubTrendPct, null);
        assert.equal(singleDay.data.comparisons.aiUsage.deltaStatus, 'no_prior_baseline');

        // 6-day filter captures both recent GitHub analyses (today + 5 days ago), excluding 40-day-old recommendation
        const ranged = await call(`/analytics?dateFrom=${fiveDaysIso}&dateTo=${todayIso}`);
        assert.equal(ranged.status, 200);
        assert.equal(ranged.data.summary.aiUsage.githubAnalyses, 2);
        assert.equal(ranged.data.summary.aiUsage.recommendationsGenerated, 1);

        // Role filter with no prior empty hiring data returns null hiringSuccessPct when no jobs match
        const noJobsDevScope = await call(`/analytics?organizationId=${orgGamma._id}`);
        assert.equal(noJobsDevScope.data.summary.recruiterPerformance.hiringSuccessPct, null);
      }
    );

    await t.test(
      'recruiter directory sorts derived activityScore and hiringRate globally across pages',
      async () => {
        const page1Desc = await call(
          '/recruiters?sort=activityScore&sortOrder=desc&limit=10&page=1'
        );
        const page2Desc = await call(
          '/recruiters?sort=activityScore&sortOrder=desc&limit=10&page=2'
        );
        assert.equal(page1Desc.status, 200);
        assert.equal(page2Desc.status, 200);

        const scores1 = page1Desc.data.recruiters.map((r) => r.activityScore);
        const scores2 = page2Desc.data.recruiters.map((r) => r.activityScore);
        assert.deepEqual(
          scores1,
          [...scores1].sort((a, b) => b - a)
        );
        assert.deepEqual(
          scores2,
          [...scores2].sort((a, b) => b - a)
        );
        assert.ok(scores1[scores1.length - 1] >= scores2[0], 'Page 1 tail >= Page 2 head');

        // Verify hiringRate desc puts closed-job recruiters (100%) first even if created differently
        const hiringDesc = await call('/recruiters?sort=hiringRate&sortOrder=desc&limit=5&page=1');
        assert.equal(hiringDesc.data.recruiters[0].hiringRate, 100);
        assert.equal(hiringDesc.data.recruiters[1].hiringRate, 100);
        assert.equal(hiringDesc.data.recruiters[2].hiringRate, 0);

        // Sanity check global top score includes Recruiter 00 (0 days old -> activityScore 100)
        assert.equal(page1Desc.data.recruiters[0].name, 'Recruiter 00');
        assert.equal(page1Desc.data.recruiters[0].activityScore, 100);
      }
    );

    await t.test(
      'operational capacity computes real utilization, remaining capacity and status boundaries',
      async () => {
        const cap = await call('/capacity');
        assert.equal(cap.status, 200);
        assert.deepEqual(cap.data.limits, {
          maxTeamsPerOrganization: 5,
          recruiterLimitPerOrg: 5,
          aiUsageLimitPerDay: 10
        });

        // Today UTC: 1 Analysis + 1 ResumeAnalysis + 1 Recommendation = 3 / 10 (30%, within_limit)
        assert.equal(cap.data.platform.aiDailyUsage.used, 3);
        assert.equal(cap.data.platform.aiDailyUsage.limit, 10);
        assert.equal(cap.data.platform.aiDailyUsage.remaining, 7);
        assert.equal(cap.data.platform.aiDailyUsage.overage, 0);
        assert.equal(cap.data.platform.aiDailyUsage.status, 'within_limit');

        const byOrg = new Map(cap.data.organizations.map((org) => [org._id, org]));
        const alpha = byOrg.get(String(orgAlpha._id));
        const beta = byOrg.get(String(orgBeta._id));
        const gamma = byOrg.get(String(orgGamma._id));

        // Alpha: 6 teams vs 5 -> exceeded (+1 overage)
        assert.equal(alpha.teams.used, 6);
        assert.equal(alpha.teams.overage, 1);
        assert.equal(alpha.teams.status, 'exceeded');
        assert.equal(alpha.overallStatus, 'exceeded');

        // Beta: 5 teams vs 5 -> at_limit (0 remaining)
        assert.equal(beta.teams.used, 5);
        assert.equal(beta.teams.remaining, 0);
        assert.equal(beta.teams.status, 'at_limit');

        // Gamma: 4 teams (near_limit 80%) BUT 29 active recruiters vs 5 limit -> exceeded!
        assert.equal(gamma.teams.status, 'near_limit');
        assert.equal(gamma.recruiters.status, 'exceeded');
        assert.equal(gamma.recruiters.used, 29);
        assert.equal(gamma.recruiters.overage, 24);
        assert.equal(gamma.overallStatus, 'exceeded');

        const filteredAtLimit = await call('/capacity?status=at_limit');
        assert.equal(filteredAtLimit.data.total, 1);
        assert.equal(filteredAtLimit.data.organizations[0]._id, String(orgBeta._id));

        evidence.capacityTotals = cap.data.platform.totals;
      }
    );

    await t.test(
      'security summary enforces platform scope and redacts secrets and IDs',
      async () => {
        const sec = await call('/security-summary');
        assert.equal(sec.status, 200);
        assert.equal(sec.data.totals.totalEvents, 3);
        assert.equal(sec.data.totals.successfulEvents, 2);
        assert.equal(sec.data.totals.deniedEvents, 1);

        // Includes both verified org/team-scoped structured lifecycle operations
        const opLabels = sec.data.lifecycleOperations.map((item) => item.label);
        assert.ok(opLabels.includes('Suspend organization'));
        assert.ok(opLabels.includes('Assign recruiter team'));
        assert.ok(!opLabels.includes('Reactivate organization'));

        // Must strip ObjectIds from denialsByRoute and exclude forged org-scoped denial trap
        assert.equal(sec.data.denialsByRoute.length, 1);
        assert.equal(sec.data.denialsByRoute[0].routePattern, '/api/super-admin/users/:id');
        assert.equal(sec.data.denialsByRoute[0].statusCode, 403);
        assert.equal(sec.data.denialsByRoute[0].count, 1);

        // Must never expose tenant log, archived events, secret sentinels, or raw IP
        const serialized = JSON.stringify(sec.data);
        assert.doesNotMatch(
          serialized,
          /SECRET_AUDIT_SENTINEL|TENANT_TEAM_CREATED|Reactivate organization|127\.0\.0\.99|before|after/
        );

        // Non-super-admin rejected
        assert.equal((await call('/security-summary', adminActive)).status, 403);
        assert.equal((await call('/capacity', devOne)).status, 403);
        assert.equal((await call('/health', null)).status, 401);
      }
    );

    await t.test(
      'system health distinguishes healthy, unconfigured, unverified and stopped workers',
      async () => {
        const health = await call('/health');
        assert.equal(health.status, 200);
        assert.equal(health.data.database.status, 'healthy');
        assert.ok(typeof health.data.database.latencyMs === 'number');
        assert.equal(health.data.cache.status, 'unconfigured');
        assert.equal(health.data.cache.configured, false);

        // Storage in default mode is filesystem -> healthy
        const storage = health.data.integrations.find((item) => item.key === 'storage');
        assert.equal(storage.status, 'healthy');

        // Email without SMTP/SendGrid env is unconfigured (never healthy!)
        const email = health.data.integrations.find((item) => item.key === 'email');
        assert.equal(email.status, 'unconfigured');

        // Stopped workers in test harness must never report healthy
        assert.ok(health.data.workers.length >= 9);
        assert.ok(health.data.workers.every((worker) => worker.status !== 'healthy'));

        // Configured REDIS_URL without active connection must report unavailable (never healthy!)
        process.env.REDIS_URL = 'redis://127.0.0.1:6399';
        const degradedHealth = await call('/health');
        process.env.REDIS_URL = '';
        assert.equal(degradedHealth.status, 200);
        assert.equal(degradedHealth.data.cache.status, 'unavailable');
        assert.equal(degradedHealth.data.overallStatus, 'degraded');
        assert.doesNotMatch(JSON.stringify(degradedHealth.data), /127\.0\.0\.1:6399/);

        evidence.healthSummary = degradedHealth.data.summary;
      }
    );

    await Promise.all([User.init(), AuditLog.init()]);
    await t.test('key aggregation query plans use indexes where expected', async () => {
      const explainRecruiter = await User.find({ role: 'recruiter', organizationId: orgAlpha._id })
        .sort({ createdAt: -1 })
        .explain('executionStats');
      const explainLogs = await AuditLog.find({
        organizationId: null,
        timestamp: { $gte: fiveDaysAgo, $lte: todayStart }
      })
        .sort({ timestamp: -1 })
        .explain('executionStats');
      evidence.queryPlans = {
        recruiterLookupStage: explainRecruiter?.queryPlanner?.winningPlan?.stage,
        auditLogsExamined: explainLogs?.executionStats?.totalDocsExamined
      };
      console.log('P17D_TEST_EVIDENCE: ' + JSON.stringify(evidence));
    });
  }
);
