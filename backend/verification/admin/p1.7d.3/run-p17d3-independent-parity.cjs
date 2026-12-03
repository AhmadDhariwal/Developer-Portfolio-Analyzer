'use strict';

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');

const outDir = __dirname;
const repoRoot = path.resolve(outDir, '../../../..');
const backendRoot = path.join(repoRoot, 'backend');

const { startMongo } = require(path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo'));
const User = require(path.join(backendRoot, 'src/modules/auth/models/user'));
const Organization = require(path.join(backendRoot, 'src/modules/admin/models/organization'));
const Team = require(path.join(backendRoot, 'src/modules/admin/models/team'));
const Membership = require(path.join(backendRoot, 'src/modules/admin/models/membership'));
const Job = require(path.join(backendRoot, 'src/modules/recruiter/models/Job'));
const Analysis = require(path.join(backendRoot, 'src/modules/skill-gap/models/analysis'));
const ResumeAnalysis = require(path.join(backendRoot, 'src/modules/resume/models/resumeAnalysis'));
const Recommendation = require(
  path.join(backendRoot, 'src/modules/recommendations/models/recommendation')
);
const AuditLog = require(path.join(backendRoot, 'src/modules/admin/models/auditLog'));
const PlatformSettings = require(
  path.join(backendRoot, 'src/modules/super-admin/models/platformSettings')
);
const settingsService = require(
  path.join(backendRoot, 'src/modules/super-admin/services/platformSettingsService')
);
const { sign } = require(path.join(backendRoot, 'src/modules/auth/utils/authSessionToken'));

async function snapshotDatabaseHash() {
  const names = ['users', 'organizations', 'teams', 'memberships', 'jobs', 'auditlogs', 'analyses'];
  const dump = {};
  for (const name of names) {
    const docs = await mongoose.connection.db.collection(name).find({}).sort({ _id: 1 }).toArray();
    dump[name] = docs;
  }
  return createHash('sha256').update(JSON.stringify(dump)).digest('hex');
}

async function run() {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.REDIS_URL = '';

  const mongo = await startMongo({ replicaSet: 'p17d3-independent-parity' });
  let server = null;

  try {
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Job,
      Analysis,
      ResumeAnalysis,
      Recommendation,
      AuditLog,
      PlatformSettings
    ]) {
      await Model.init();
    }

    const now = new Date();
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 1, 0, 0)
    );
    const fortyFiveDaysAgo = new Date(todayUtc.getTime() - 45 * 86400000);
    const thirtyDaysAgoIso = new Date(todayUtc.getTime() - 29 * 86400000)
      .toISOString()
      .slice(0, 10);
    const todayIso = todayUtc.toISOString().slice(0, 10);

    const mkUser = (role, name, extra = {}) =>
      User.create({
        role,
        name,
        email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}.${randomBytes(3).toString('hex')}@p17d3.test`,
        password: 'HashPassword123!',
        providers: ['local'],
        isVerified: true,
        isActive: true,
        ...extra
      });

    const superAdmin = await mkUser('super_admin', 'Closure Super Admin');
    const orgA = await Organization.create({
      name: 'ClosureOrgA',
      slug: 'closure-org-a',
      ownerId: superAdmin._id,
      createdBy: superAdmin._id,
      isSuspended: false
    });
    const orgB = await Organization.create({
      name: 'ClosureOrgB',
      slug: 'closure-org-b',
      ownerId: superAdmin._id,
      createdBy: superAdmin._id,
      isSuspended: true
    });

    const teamA1 = await Team.create({
      name: 'Closure Team A1',
      slug: 'closure-team-a1',
      organizationId: orgA._id,
      isActive: true,
      createdBy: superAdmin._id
    });
    const teamA2 = await Team.create({
      name: 'Closure Team A2',
      slug: 'closure-team-a2',
      organizationId: orgA._id,
      isActive: true,
      createdBy: superAdmin._id
    });
    const teamB1 = await Team.create({
      name: 'Closure Team B1',
      slug: 'closure-team-b1',
      organizationId: orgB._id,
      isActive: true,
      createdBy: superAdmin._id
    });

    const orgAdmin = await mkUser('admin', 'Closure OrgA Admin', { organizationId: orgA._id });
    const recruiter = await mkUser('recruiter', 'Closure Recruiter', { organizationId: orgA._id });
    const dev1 = await mkUser('developer', 'Closure Dev One', {
      organizationId: orgA._id,
      careerStack: 'Backend'
    });
    const dev2 = await mkUser('developer', 'Closure Dev Two', {
      organizationId: orgB._id,
      careerStack: 'Frontend'
    });

    await Membership.create([
      { userId: orgAdmin._id, organizationId: orgA._id, role: 'admin', status: 'active' },
      { userId: recruiter._id, organizationId: orgA._id, role: 'member', status: 'active' }
    ]);

    await PlatformSettings.findOneAndUpdate(
      { scope: 'global' },
      {
        $set: {
          ...settingsService.DEFAULT_SETTINGS,
          scope: 'global',
          organization: {
            ...settingsService.DEFAULT_SETTINGS.organization,
            maxTeamsPerOrganization: 4,
            recruiterLimitPerOrg: 5
          },
          ai: {
            ...settingsService.DEFAULT_SETTINGS.ai,
            usageLimitPerDay: 8
          }
        }
      },
      { upsert: true, returnDocument: 'after' }
    );

    // 5 Jobs in ClosureOrgA (3 closed, 2 open -> 60%), 0 in ClosureOrgB (-> null)
    await Job.create([
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 1', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 2', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 3', status: 'closed' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 4', status: 'open' },
      { recruiterId: recruiter._id, organizationId: orgA._id, title: 'Job 5', status: 'open' }
    ]);

    // Today UTC AI documents: 2 Analysis + 1 ResumeAnalysis + 2 Recommendation = 5 / 8 (62.5%)
    await Analysis.create([
      { userId: dev1._id, githubScore: 90, readinessScore: 88, createdAt: todayUtc },
      { userId: dev2._id, githubScore: 80, readinessScore: 76, createdAt: todayUtc }
    ]);
    await ResumeAnalysis.create({
      userId: dev1._id,
      fileId: new mongoose.Types.ObjectId(),
      fileName: 'closure-dev1.pdf',
      fileSize: 1024,
      atsScore: 84,
      createdAt: todayUtc,
      analyzedAt: todayUtc
    });
    await Recommendation.create([
      { userId: dev1._id, title: 'Rec 1', careerStack: 'Backend', createdAt: todayUtc },
      { userId: dev2._id, title: 'Rec 2', careerStack: 'Frontend', createdAt: todayUtc }
    ]);

    const sentinel = 'SECRET_P17D3_SENTINEL';
    await AuditLog.create([
      // 6 INCLUDED events (4 success + 1 conflict + 1 denied)
      {
        actor: superAdmin._id,
        organizationId: orgB._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgB._id}/suspend`,
        statusCode: 200,
        before: { secret: sentinel },
        after: { secret: sentinel },
        ipAddress: '10.9.8.7',
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_ACTIVATED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgA._id}/activate`,
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: teamA1._id,
        action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED',
        method: 'POST',
        route: `/api/super-admin/recruiters/${recruiter._id}/teams`,
        statusCode: 201,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'PLATFORM_ACCOUNT_STATUS_CHANGED',
        method: 'PATCH',
        route: `/api/super-admin/users/${dev1._id}/toggle-active`,
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        actor: superAdmin._id,
        organizationId: null,
        teamId: null,
        action: 'PUT /api/super-admin/settings',
        method: 'PUT',
        route: '/api/super-admin/settings',
        statusCode: 409,
        timestamp: todayUtc
      },
      {
        actor: dev1._id,
        organizationId: null,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${dev1._id}`,
        statusCode: 403,
        timestamp: todayUtc
      },

      // 6 EXCLUDED traps
      {
        // Trap 1: forged /api/super-admin route under non-null org scope with non-platform action
        actor: orgAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'HTTP_ACCESS_DENIED',
        method: 'GET',
        route: `/api/super-admin/users/${dev1._id}`,
        statusCode: 403,
        before: { secret: sentinel },
        timestamp: todayUtc
      },
      {
        // Trap 2: forged structured action on tenant route with org scope
        actor: orgAdmin._id,
        organizationId: orgA._id,
        teamId: teamA1._id,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'POST',
        route: '/api/admin-console/teams',
        statusCode: 201,
        before: { secret: sentinel },
        timestamp: todayUtc
      },
      {
        // Trap 3: unscoped settings PUT polluted with non-null teamId
        actor: superAdmin._id,
        organizationId: null,
        teamId: teamA1._id,
        action: 'PUT /api/super-admin/settings',
        method: 'PUT',
        route: '/api/super-admin/settings',
        statusCode: 200,
        timestamp: todayUtc
      },
      {
        // Trap 4: archived deleted platform event
        actor: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'PLATFORM_ACCOUNT_DELETED',
        method: 'DELETE',
        route: `/api/super-admin/users/${dev2._id}`,
        statusCode: 200,
        deleted: true,
        timestamp: todayUtc
      },
      {
        // Trap 5: tenant invitation event
        actor: orgAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        action: 'TENANT_MEMBER_INVITED',
        method: 'POST',
        route: '/api/admin/invitations',
        statusCode: 201,
        before: { secret: sentinel },
        timestamp: todayUtc
      },
      {
        // Trap 6: out-of-window (45d old) structured platform event
        actor: superAdmin._id,
        organizationId: orgB._id,
        teamId: null,
        action: 'PLATFORM_ORGANIZATION_SUSPENDED',
        method: 'PATCH',
        route: `/api/super-admin/organizations/${orgB._id}/suspend`,
        statusCode: 200,
        timestamp: fortyFiveDaysAgo
      }
    ]);

    const app = express();
    app.use(express.json());
    app.use(
      '/api/super-admin',
      require(path.join(backendRoot, 'src/modules/super-admin/routes/super-admin.routes'))
    );
    app.use('/api/admin', require(path.join(backendRoot, 'src/modules/admin/routes/admin.routes')));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    const call = async (route, actor = superAdmin) => {
      const res = await fetch(origin + route, {
        headers: actor ? { Authorization: 'Bearer ' + sign(actor) } : {}
      });
      return { status: res.status, body: await res.json() };
    };

    const preReadDbHash = await snapshotDatabaseHash();

    // Independent direct MongoDB aggregations
    const [totalJobsAgg, closedJobsAgg, orgBTotalJobs, aiGhCount, aiResCount, aiRecCount] =
      await Promise.all([
        Job.countDocuments({ organizationId: orgA._id }),
        Job.countDocuments({ organizationId: orgA._id, status: 'closed' }),
        Job.countDocuments({ organizationId: orgB._id }),
        Analysis.countDocuments({ createdAt: { $gte: todayUtc } }),
        ResumeAnalysis.countDocuments({ createdAt: { $gte: todayUtc } }),
        Recommendation.countDocuments({ createdAt: { $gte: todayUtc } })
      ]);

    const expectedHiringSuccessOrgA =
      totalJobsAgg > 0 ? Math.round((closedJobsAgg / totalJobsAgg) * 1000) / 10 : null;
    const expectedHiringSuccessOrgB = orgBTotalJobs > 0 ? 0 : null;
    const expectedAiUsed = aiGhCount + aiResCount + aiRecCount;
    const expectedAiRemaining = Math.max(0, 8 - expectedAiUsed);
    const expectedAiUtilPct = Math.round((expectedAiUsed / 8) * 1000) / 10;

    // Real Express API calls
    const [
      secRes,
      activityRes,
      analyticsOverallRes,
      analyticsOrgBRes,
      capacityRes,
      secAsAdminRes,
      secAsDevRes,
      secUnauthRes,
      capAsAdminRes,
      adminOverviewAsSuperRes
    ] = await Promise.all([
      call('/api/super-admin/security-summary'),
      call(
        `/api/super-admin/activity-logs?dateFrom=${thirtyDaysAgoIso}&dateTo=${todayIso}&limit=50`
      ),
      call('/api/super-admin/analytics'),
      call(`/api/super-admin/analytics?organizationId=${orgB._id}`),
      call('/api/super-admin/capacity'),
      call('/api/super-admin/security-summary', orgAdmin),
      call('/api/super-admin/security-summary', dev1),
      call('/api/super-admin/security-summary', null),
      call('/api/super-admin/capacity', orgAdmin),
      call('/api/admin/overview', superAdmin)
    ]);

    const postReadDbHash = await snapshotDatabaseHash();

    // Security Summary checks
    assert.equal(secRes.status, 200);
    assert.equal(secRes.body.totals.totalEvents, 6);
    assert.equal(secRes.body.totals.successfulEvents, 4);
    assert.equal(secRes.body.totals.deniedEvents, 1);
    assert.equal(secRes.body.totals.conflictEvents, 1);
    const secLabels = secRes.body.lifecycleOperations.map((o) => o.label);
    for (const label of [
      'Suspend organization',
      'Reactivate organization',
      'Assign recruiter team',
      'Change account status'
    ]) {
      assert.ok(secLabels.includes(label), `Missing label in security-summary: ${label}`);
    }
    assert.ok(!secLabels.includes('Delete account'));
    assert.equal(secRes.body.denialsByRoute.length, 1);
    assert.equal(secRes.body.denialsByRoute[0].routePattern, '/api/super-admin/users/:id');
    assert.equal(secRes.body.denialsByRoute[0].statusCode, 403);
    assert.equal(secRes.body.denialsByRoute[0].count, 1);

    const secSerialized = JSON.stringify(secRes.body);
    assert.doesNotMatch(
      secSerialized,
      new RegExp(`${sentinel}|10\\.9\\.8\\.7|TENANT_MEMBER_INVITED|Delete account|before|after`)
    );

    // Activity Logs checks
    assert.equal(activityRes.status, 200);
    assert.equal(activityRes.body.total, 5);
    const actLabels = activityRes.body.logs.map((l) => l.action);
    for (const label of [
      'Suspend organization',
      'Reactivate organization',
      'Assign recruiter team',
      'Change account status',
      'Update platform settings'
    ]) {
      assert.ok(actLabels.includes(label), `Missing label in activity-logs: ${label}`);
    }
    assert.doesNotMatch(
      JSON.stringify(activityRes.body),
      new RegExp(`${sentinel}|10\\.9\\.8\\.7|TENANT_MEMBER_INVITED|Delete account`)
    );

    // Analytics job closure parity
    assert.equal(analyticsOverallRes.status, 200);
    assert.equal(
      analyticsOverallRes.body.summary.recruiterPerformance.hiringSuccessPct,
      expectedHiringSuccessOrgA
    );
    assert.equal(analyticsOrgBRes.status, 200);
    assert.equal(
      analyticsOrgBRes.body.summary.recruiterPerformance.hiringSuccessPct,
      expectedHiringSuccessOrgB
    );

    // Capacity AI document-count estimate parity
    assert.equal(capacityRes.status, 200);
    const ai = capacityRes.body.platform.aiDailyUsage;
    assert.equal(ai.used, expectedAiUsed);
    assert.equal(ai.limit, 8);
    assert.equal(ai.remaining, expectedAiRemaining);
    assert.equal(ai.overage, 0);
    assert.equal(ai.utilizationPct, expectedAiUtilPct);
    assert.equal(ai.status, 'within_limit');

    // Authorization + DB immutability
    assert.equal(secAsAdminRes.status, 403);
    assert.equal(secAsDevRes.status, 403);
    assert.equal(secUnauthRes.status, 401);
    assert.equal(capAsAdminRes.status, 403);
    assert.equal(adminOverviewAsSuperRes.status, 403);
    assert.equal(preReadDbHash, postReadDbHash);

    const evidence = {
      verifiedAt: new Date().toISOString(),
      branch: 'fix/superadmin',
      head: 'f09c23897b46b43f3fcb852d7a6a298b16620494',
      productionDatabaseUsed: false,
      securitySummaryParity: {
        totals: secRes.body.totals,
        lifecycleLabels: secLabels,
        denialsByRoute: secRes.body.denialsByRoute,
        redactionVerified: true,
        trapsExcludedVerified: true
      },
      activityLogsParity: {
        totalIn30dWindow: activityRes.body.total,
        labels: actLabels,
        trapsExcludedVerified: true
      },
      jobClosureParity: {
        expectedOverallPct: expectedHiringSuccessOrgA,
        actualOverallPct: analyticsOverallRes.body.summary.recruiterPerformance.hiringSuccessPct,
        expectedEmptyOrgPct: expectedHiringSuccessOrgB,
        actualEmptyOrgPct: analyticsOrgBRes.body.summary.recruiterPerformance.hiringSuccessPct
      },
      aiCapacityEstimateParity: {
        expected: {
          used: expectedAiUsed,
          limit: 8,
          remaining: expectedAiRemaining,
          utilizationPct: expectedAiUtilPct,
          status: 'within_limit'
        },
        actual: ai
      },
      authorizationAndImmutability: {
        adminOnSecurity: secAsAdminRes.status,
        devOnSecurity: secAsDevRes.status,
        unauthOnSecurity: secUnauthRes.status,
        adminOnCapacity: capAsAdminRes.status,
        superAdminOnTenantAdminOverview: adminOverviewAsSuperRes.status,
        dbImmutableAfterReads: preReadDbHash === postReadDbHash
      }
    };

    fs.writeFileSync(
      path.join(outDir, 'independent-parity-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
    console.log('P17D3_INDEPENDENT_PARITY_SUMMARY:', JSON.stringify(evidence, null, 2));
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    settingsService.stopSettingsSynchronization();
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
  }
}

run().catch((err) => {
  console.error('P17D3_INDEPENDENT_PARITY_FAILED:', err);
  process.exitCode = 1;
});
