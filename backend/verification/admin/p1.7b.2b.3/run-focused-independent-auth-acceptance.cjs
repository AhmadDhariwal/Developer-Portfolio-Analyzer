'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

const OUT_DIR = __dirname;
const EVIDENCE_PATH = path.join(OUT_DIR, 'independent-auth-evidence.json');

const LEGACY_READ_ROUTES = [
  ['GET', '/api/recruiter/dashboard'],
  ['GET', '/api/recruiter/candidates'],
  ['GET', '/api/recruiter/jobs'],
  ['GET', '/api/recruiter/capabilities']
];

const HUB_ROUTES = [
  ['GET', '/api/recruiter-hub/jobs'],
  ['GET', '/api/recruiter-hub/candidates'],
  ['GET', '/api/recruiter-hub/analytics'],
  ['GET', '/api/recruiter-hub/analytics/dashboard'],
  ['GET', '/api/recruiter-hub/capabilities'],
  ['GET', '/api/recruiter-hub/profile'],
  ['PATCH', '/api/recruiter-hub/profile'],
  ['POST', '/api/recruiter-hub/comparison']
];

const buildLegacyRoutes = (candidateId, jobPlaceholderId) => [
  ...LEGACY_READ_ROUTES,
  ['GET', `/api/recruiter/candidate/${candidateId}`],
  ['POST', '/api/recruiter/job'],
  ['PUT', `/api/recruiter/job/${jobPlaceholderId}`],
  ['DELETE', `/api/recruiter/job/${jobPlaceholderId}`],
  ['POST', '/api/recruiter/match'],
  ['POST', '/api/recruiter/ai-rank']
];

const snapshotCollections = async (models) => {
  const result = {};
  for (const [label, Model] of Object.entries(models)) {
    result[label] = await Model.collection.find({}).sort({ _id: 1 }).toArray();
  }
  return result;
};

const snapshotAuthorityFields = async (Membership, User) => ({
  memberships: await Membership.find({})
    .select('organizationId userId teamId role status invitedBy joinedAt')
    .sort({ _id: 1 })
    .lean(),
  users: await User.find({})
    .select('organizationId role isActive sessionRevision')
    .sort({ _id: 1 })
    .lean()
});

test(
  'Independent P1.7B.2B.3 focused authorization acceptance for P1.7B.2B.2',
  { timeout: 120000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const savedEnv = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    process.env.NODE_ENV = 'test';
    process.env.RECRUITER_SUMMARY_CACHE_TTL_SECONDS = '0';

    let mongo;
    let server;
    const settings = require('../../../src/modules/super-admin/services/platformSettingsService');
    const report = {
      generatedAt: null,
      productionDatabaseUsed: false,
      mongoUriScheme: '127.0.0.1-disposable-replica-set',
      legacyAndHubDirectStates: [],
      teamBypassAndFallback: [],
      organizationMoves: [],
      roleContractsUnchanged: {},
      authorizedLegacyCrud: [],
      zeroUnintendedDbMutations: true,
      cleanup: null
    };

    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        if (mongo) report.cleanup = await mongo.stop();
        report.generatedAt = new Date().toISOString();
        fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }
    });

    mongo = await startMongo({ replicaSet: 'p17b2b3-independent-auth' });
    const User = require('../../../src/modules/auth/models/user');
    const Organization = require('../../../src/modules/admin/models/organization');
    const Team = require('../../../src/modules/admin/models/team');
    const Membership = require('../../../src/modules/admin/models/membership');
    const Job = require('../../../src/modules/recruiter/models/Job');
    const Application = require('../../../src/modules/jobs/models/jobApplication');
    const Settings = require('../../../src/modules/super-admin/models/platformSettings');
    const IntegrationGovernanceState = require('../../../src/modules/integrations/models/integrationGovernanceState');
    const { sign } = require('../../../src/modules/auth/utils/authSessionToken');
    const { protect } = require('../../../src/core/middleware/authmiddleware');
    const {
      resolveOrganizationContext,
      requireOrganizationContext
    } = require('../../../src/core/middleware/orgMiddleware');

    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Job,
      Application,
      Settings,
      IntegrationGovernanceState
    ]) {
      await Model.init();
    }

    await Settings.create({
      scope: 'global',
      recruiter: { candidateVisibility: 'organization' },
      organization: {
        ...settings.DEFAULT_SETTINGS.organization,
        recruiterLimitPerOrg: 100
      }
    });
    await settings.startSettingsSynchronization();

    const app = express();
    app.use(express.json());
    app.use('/api/recruiter', require('../../../src/modules/recruiter/routes/recruiter.routes'));
    app.use(
      '/api/recruiter-hub',
      require('../../../src/modules/recruiter/routes/hub/recruiterHubRoutes')
    );
    app.use('/api/admin', require('../../../src/modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../../src/modules/admin/routes/adminConsole.routes'));
    app.use(
      '/api/super-admin',
      require('../../../src/modules/super-admin/routes/super-admin.routes')
    );
    app.get('/probe/context', protect, requireOrganizationContext(), (req, res) =>
      res.json(req.tenantContext)
    );

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    let seq = 0;
    const createUser = (role, extra = {}) =>
      User.create({
        name: `Fixture ${++seq}`,
        email: `p17b2b3-${seq}@fixture.test`,
        providers: ['github'],
        isVerified: true,
        role,
        ...extra
      });

    const superAdmin = await createUser('super_admin');
    const createOrg = (extra = {}) =>
      Organization.create({
        name: `Org ${++seq}`,
        slug: `org-${seq}`,
        ownerId: superAdmin._id,
        createdBy: superAdmin._id,
        ...extra
      });

    const orgA = await createOrg();
    const teamA = await Team.create({
      organizationId: orgA._id,
      name: 'Alpha Team',
      slug: 'alpha-team',
      createdBy: superAdmin._id
    });
    const publicDevA = await createUser('developer', {
      organizationId: orgA._id,
      isPublic: true
    });

    const request = async (actor, routePath, method = 'GET', body) => {
      const response = await fetch(`${origin}${routePath}`, {
        method,
        headers: {
          Authorization: `Bearer ${typeof actor === 'string' ? actor : sign(actor)}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      return { status: response.status, data: await response.json() };
    };

    const rawModels = { User, Organization, Team, Membership, Job, Application };

    await t.test(
      'direct missing/active/disabled/invited and team bypass with affiliation set',
      async () => {
        const placeholderId = new mongoose.Types.ObjectId();
        const legacyAll = buildLegacyRoutes(publicDevA._id, placeholderId);
        const statuses = [
          'missing',
          'active',
          'disabled',
          'invited',
          'disabled-with-team',
          'invited-with-team'
        ];

        for (const state of statuses) {
          const recruiter = await createUser('recruiter', { organizationId: orgA._id });
          if (state !== 'missing') {
            await Membership.create({
              organizationId: orgA._id,
              userId: recruiter._id,
              teamId: null,
              role: 'member',
              status: state.split('-')[0]
            });
          }
          if (state.endsWith('-with-team')) {
            await Membership.create({
              organizationId: orgA._id,
              userId: recruiter._id,
              teamId: teamA._id,
              role: 'manager',
              status: 'active'
            });
          }

          const allowed = state === 'missing' || state === 'active';
          const rawBefore = allowed ? null : await snapshotCollections(rawModels);
          const authBefore = await snapshotAuthorityFields(Membership, User);
          const ctx = await resolveOrganizationContext(recruiter);
          assert.equal(Boolean(ctx), allowed, `${state} context expectation`);

          const legacyResults = [];
          for (const [method, routePath] of legacyAll) {
            if (allowed && method !== 'GET') continue;
            const res = await request(
              recruiter,
              routePath,
              method,
              method === 'GET' ? undefined : {}
            );
            assert.equal(res.status, allowed ? 200 : 403, `${state} ${method} ${routePath}`);
            if (!allowed) {
              assert.equal(res.data.message, 'Organization context is required for this resource.');
            }
            legacyResults.push({ method, path: routePath, status: res.status });
          }

          const hubResults = [];
          for (const [method, routePath] of HUB_ROUTES) {
            if (allowed && method !== 'GET') continue;
            const res = await request(
              recruiter,
              routePath,
              method,
              method === 'GET' ? undefined : {}
            );
            assert.equal(res.status, allowed ? 200 : 403, `${state} ${method} ${routePath}`);
            hubResults.push({ method, path: routePath, status: res.status });
          }

          if (!allowed) {
            assert.deepEqual(
              await snapshotCollections(rawModels),
              rawBefore,
              `${state} zero DB mutations`
            );
          } else {
            assert.deepEqual(
              await snapshotAuthorityFields(Membership, User),
              authBefore,
              `${state} authority fields unchanged`
            );
          }

          report.legacyAndHubDirectStates.push({
            state,
            allowed,
            contextResolved: Boolean(ctx),
            legacyChecked: legacyResults.length,
            hubChecked: hubResults.length,
            allMatchedExpected: true
          });
        }
      }
    );

    await t.test(
      'membership fallback with missing organizationId never persists org or bypasses non-active direct row',
      async () => {
        for (const directStatus of ['disabled', 'invited']) {
          const recruiter = await createUser('recruiter');
          await Membership.create({
            organizationId: orgA._id,
            userId: recruiter._id,
            teamId: null,
            role: 'member',
            status: directStatus
          });
          await Membership.create({
            organizationId: orgA._id,
            userId: recruiter._id,
            teamId: teamA._id,
            role: 'manager',
            status: 'active'
          });

          const rawBefore = await snapshotCollections(rawModels);
          assert.equal(await resolveOrganizationContext(recruiter), null);
          for (const [method, routePath] of [
            LEGACY_READ_ROUTES[0],
            ['POST', '/api/recruiter/job'],
            HUB_ROUTES[0],
            ['POST', '/api/recruiter-hub/comparison']
          ]) {
            const res = await request(
              recruiter,
              routePath,
              method,
              method === 'GET' ? undefined : {}
            );
            assert.equal(res.status, 403, `${directStatus} fallback ${method} ${routePath}`);
          }
          assert.equal((await User.findById(recruiter._id).lean()).organizationId, null);
          assert.deepEqual(await snapshotCollections(rawModels), rawBefore);
          report.teamBypassAndFallback.push({
            case: `fallback_non_active_${directStatus}_with_active_team`,
            deniedStatus: 403,
            organizationIdUnchangedNull: true,
            zeroDbMutations: true
          });
        }

        const teamOnlyRecruiter = await createUser('recruiter');
        await Membership.create({
          organizationId: orgA._id,
          userId: teamOnlyRecruiter._id,
          teamId: teamA._id,
          role: 'manager',
          status: 'active'
        });
        const beforeMemberships = await Membership.find({})
          .select('organizationId userId teamId role status invitedBy joinedAt')
          .sort({ _id: 1 })
          .lean();
        const ctx = await resolveOrganizationContext(teamOnlyRecruiter);
        assert.equal(String(ctx.organizationId), String(orgA._id));
        assert.equal(ctx.membershipRole, 'manager');
        assert.equal((await request(teamOnlyRecruiter, '/api/recruiter/dashboard')).status, 200);
        assert.equal((await request(teamOnlyRecruiter, '/api/recruiter-hub/jobs')).status, 200);
        assert.deepEqual(
          await Membership.find({})
            .select('organizationId userId teamId role status invitedBy joinedAt')
            .sort({ _id: 1 })
            .lean(),
          beforeMemberships
        );
        report.teamBypassAndFallback.push({
          case: 'fallback_missing_direct_with_active_team',
          legacyStatus: 200,
          hubStatus: 200,
          membershipRolePreserved: ctx.membershipRole,
          membershipsUnchanged: true
        });
      }
    );

    await t.test(
      'authorized active and missing-direct recruiters retain legacy write CRUD parity',
      async () => {
        for (const state of ['missing', 'active']) {
          const recruiter = await createUser('recruiter', { organizationId: orgA._id });
          if (state === 'active') {
            await Membership.create({
              organizationId: orgA._id,
              userId: recruiter._id,
              teamId: null,
              role: 'member',
              status: 'active'
            });
          }
          const membershipsBefore = await Membership.find({})
            .select('organizationId userId teamId role status invitedBy joinedAt')
            .sort({ _id: 1 })
            .lean();
          const created = await request(recruiter, '/api/recruiter/job', 'POST', {
            title: `Legacy CRUD ${state}`,
            description: 'Authorized write path check'
          });
          assert.equal(created.status, 201, `${state} POST /api/recruiter/job`);
          const jobId = created.data.job._id;
          const updated = await request(recruiter, `/api/recruiter/job/${jobId}`, 'PUT', {
            title: `Updated ${state}`
          });
          assert.equal(updated.status, 200);
          const deleted = await request(recruiter, `/api/recruiter/job/${jobId}`, 'DELETE');
          assert.equal(deleted.status, 200);
          assert.deepEqual(
            await Membership.find({})
              .select('organizationId userId teamId role status invitedBy joinedAt')
              .sort({ _id: 1 })
              .lean(),
            membershipsBefore
          );
          report.authorizedLegacyCrud.push({
            directState: state,
            createStatus: created.status,
            updateStatus: updated.status,
            deleteStatus: deleted.status,
            membershipsUnchanged: true
          });
        }
      }
    );

    await t.test(
      'organization moves reconcile source grants and enforce destination direct status on all legacy & Hub routes',
      async () => {
        const placeholderId = new mongoose.Types.ObjectId();
        for (const destState of ['missing', 'active', 'disabled', 'invited']) {
          const destOrg = await createOrg();
          const destDev = await createUser('developer', {
            organizationId: destOrg._id,
            isPublic: true
          });
          const moved = await createUser('recruiter', { organizationId: orgA._id });
          await Membership.create({
            organizationId: orgA._id,
            userId: moved._id,
            teamId: null,
            role: 'member',
            status: 'active'
          });
          await Membership.create({
            organizationId: orgA._id,
            userId: moved._id,
            teamId: teamA._id,
            role: 'member',
            status: 'active'
          });
          if (destState !== 'missing') {
            await Membership.create({
              organizationId: destOrg._id,
              userId: moved._id,
              teamId: null,
              role: 'member',
              status: destState
            });
          }

          const preMoveToken = sign(moved);
          const patchRes = await request(
            superAdmin,
            `/api/super-admin/users/${moved._id}`,
            'PATCH',
            { organizationId: String(destOrg._id) }
          );
          assert.equal(patchRes.status, 200);

          const freshUser = await User.findById(moved._id).lean();
          assert.equal((await request(preMoveToken, '/api/recruiter/dashboard')).status, 401);
          assert.equal((await request(preMoveToken, '/api/recruiter-hub/jobs')).status, 401);
          assert.equal(
            await Membership.countDocuments({
              userId: moved._id,
              organizationId: orgA._id,
              status: 'active'
            }),
            0
          );

          const allowed = destState === 'missing' || destState === 'active';
          const rawBefore = allowed ? null : await snapshotCollections(rawModels);
          const legacyAll = buildLegacyRoutes(destDev._id, placeholderId);
          for (const [method, routePath] of legacyAll) {
            if (allowed && method !== 'GET') continue;
            const res = await request(
              freshUser,
              routePath,
              method,
              method === 'GET' ? undefined : {}
            );
            assert.equal(
              res.status,
              allowed ? 200 : 403,
              `move:${destState} ${method} ${routePath}`
            );
          }
          for (const [method, routePath] of HUB_ROUTES) {
            if (allowed && method !== 'GET') continue;
            const res = await request(
              freshUser,
              routePath,
              method,
              method === 'GET' ? undefined : {}
            );
            assert.equal(
              res.status,
              allowed ? 200 : 403,
              `move:${destState} ${method} ${routePath}`
            );
          }
          if (!allowed) {
            assert.deepEqual(await snapshotCollections(rawModels), rawBefore);
          }

          report.organizationMoves.push({
            destinationDirectState: destState,
            preMoveTokenStatus: 401,
            sourceActiveMembershipsAfterMove: 0,
            legacyAndHubExpectedStatus: allowed ? 200 : 403,
            deniedZeroDbMutations: !allowed
          });
        }
      }
    );

    await t.test(
      'Admin, Developer, Super Admin and suspended-org contracts remain unchanged',
      async () => {
        const suspended = await createOrg({ isSuspended: true });
        const suspendedRecruiter = await createUser('recruiter', { organizationId: suspended._id });
        await Membership.create({
          organizationId: suspended._id,
          userId: suspendedRecruiter._id,
          teamId: null,
          role: 'member',
          status: 'active'
        });
        assert.equal((await request(suspendedRecruiter, '/api/recruiter/dashboard')).status, 403);
        assert.equal((await request(suspendedRecruiter, '/api/recruiter-hub/jobs')).status, 403);

        const adminMatrix = {};
        for (const state of ['missing', 'active', 'disabled', 'invited']) {
          const admin = await createUser('admin', { organizationId: orgA._id });
          if (state !== 'missing') {
            await Membership.create({
              organizationId: orgA._id,
              userId: admin._id,
              teamId: null,
              role: 'admin',
              status: state
            });
          }
          const allowed = state === 'missing' || state === 'active';
          const overview = await request(admin, '/api/admin/overview');
          const consoleOverview = await request(admin, '/api/admin-console/overview');
          const governance = await request(admin, '/api/admin-console/governance');
          const recDash = await request(admin, '/api/recruiter/dashboard');
          assert.equal(overview.status, allowed ? 200 : 403);
          assert.equal(consoleOverview.status, allowed ? 200 : 403);
          assert.equal(governance.status, state === 'active' ? 200 : 403);
          assert.equal(recDash.status, 403);
          adminMatrix[state] = {
            adminOverview: overview.status,
            adminConsoleOverview: consoleOverview.status,
            adminGovernance: governance.status,
            recruiterDashboard: recDash.status
          };
        }

        const dev = await createUser('developer', { organizationId: orgA._id });
        await Membership.create({
          organizationId: orgA._id,
          userId: dev._id,
          teamId: null,
          role: 'member',
          status: 'disabled'
        });
        const devContext = await request(dev, '/probe/context');
        assert.equal(devContext.status, 200);
        assert.equal((await request(dev, '/api/recruiter/dashboard')).status, 403);
        assert.equal((await request(dev, '/api/recruiter-hub/jobs')).status, 403);
        assert.equal((await request(dev, '/api/admin/overview')).status, 403);

        const superCtx = await request(superAdmin, '/probe/context');
        assert.equal(superCtx.status, 200);
        assert.equal(superCtx.data.organizationId, null);
        assert.equal((await request(superAdmin, '/api/recruiter/dashboard')).status, 403);
        assert.equal((await request(superAdmin, '/api/recruiter-hub/jobs')).status, 403);
        assert.equal((await request(superAdmin, '/api/admin/overview')).status, 403);

        report.roleContractsUnchanged = {
          suspendedActiveRecruiterStatus: 403,
          adminMatrix,
          developerGenericContextStatus: devContext.status,
          developerTenantRoutesStatus: 403,
          superAdminGenericContextStatus: superCtx.status,
          superAdminGenericContextOrgId: superCtx.data.organizationId,
          superAdminTenantRoutesStatus: 403
        };
      }
    );
  }
);
