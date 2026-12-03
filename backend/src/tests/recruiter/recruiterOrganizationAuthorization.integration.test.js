const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'legacy Recruiter and Hub enforce direct organization revocations consistently',
  { timeout: 120000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const environment = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    process.env.RECRUITER_SUMMARY_CACHE_TTL_SECONDS = '0';
    const mongo = await startMongo({ replicaSet: 'recruiter-organization-authorization' });
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Job = require('../../modules/recruiter/models/Job');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { protect } = require('../../core/middleware/authmiddleware');
    const {
      resolveOrganizationContext,
      requireOrganizationContext
    } = require('../../core/middleware/orgMiddleware');
    const evidence = [];
    let server;
    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        const cleanup = await mongo.stop();
        for (const key of Object.keys(process.env))
          if (!(key in environment)) delete process.env[key];
        Object.assign(process.env, environment);
        console.log(
          'RECRUITER_ORGANIZATION_AUTHORIZATION_EVIDENCE: ' +
            JSON.stringify({ cases: evidence, cleanup })
        );
      }
    });
    await mongoose.connect(mongo.uri);
    for (const Model of [User, Organization, Team, Membership, Job, Settings]) await Model.init();
    await Settings.create({ scope: 'global', recruiter: { candidateVisibility: 'organization' } });
    await settings.startSettingsSynchronization();
    const app = express();
    app.use(express.json());
    app.use('/api/recruiter', require('../../modules/recruiter/routes/recruiter.routes'));
    app.use('/api/recruiter-hub', require('../../modules/recruiter/routes/hub/recruiterHubRoutes'));
    app.use('/api/admin', require('../../modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    app.get('/context', protect, requireOrganizationContext(), (req, res) =>
      res.json(req.tenantContext)
    );
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    let sequence = 0;
    const user = (role, extra = {}) =>
      User.create({
        name: 'Authorization fixture',
        email: `authorization-${++sequence}@fixture.test`,
        providers: ['github'],
        isVerified: true,
        role,
        ...extra
      });
    const operator = await user('super_admin');
    const organization = (extra = {}) =>
      Organization.create({
        name: 'Authorization organization',
        slug: `authorization-${++sequence}`,
        ownerId: operator._id,
        createdBy: operator._id,
        ...extra
      });
    const org = await organization();
    const targetTeam = await Team.create({
      organizationId: org._id,
      name: 'Authorization team',
      slug: 'authorization',
      createdBy: operator._id
    });
    const candidate = await user('developer', { organizationId: org._id, isPublic: true });
    const direct = (account, status) =>
      Membership.create({
        organizationId: org._id,
        userId: account._id,
        teamId: null,
        role: 'member',
        status
      });
    const teamGrant = (account) =>
      Membership.create({
        organizationId: org._id,
        userId: account._id,
        teamId: targetTeam._id,
        role: 'manager',
        status: 'active'
      });
    const request = async (actor, path, method = 'GET', body) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + (typeof actor === 'string' ? actor : sign(actor)),
          'Content-Type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      return { status: response.status, data: await response.json() };
    };
    const legacy = [
      ['GET', '/api/recruiter/dashboard'],
      ['GET', '/api/recruiter/candidates'],
      ['GET', '/api/recruiter/candidate/' + candidate._id],
      ['GET', '/api/recruiter/jobs'],
      ['GET', '/api/recruiter/capabilities'],
      ['POST', '/api/recruiter/job'],
      ['PUT', '/api/recruiter/job/' + new mongoose.Types.ObjectId()],
      ['DELETE', '/api/recruiter/job/' + new mongoose.Types.ObjectId()],
      ['POST', '/api/recruiter/match'],
      ['POST', '/api/recruiter/ai-rank']
    ];
    const hub = [
      '/jobs',
      '/candidates',
      '/analytics',
      '/analytics/dashboard',
      '/activity',
      '/profile',
      '/capabilities',
      '/matches',
      '/shortlists'
    ].map((path) => ['GET', '/api/recruiter-hub' + path]);
    const snapshot = () =>
      Promise.all(
        [Membership, Job].map((Model) => Model.collection.find({}).sort({ _id: 1 }).toArray())
      );
    const grants = () =>
      Membership.find({})
        .select('organizationId userId teamId role status invitedBy joinedAt createdAt updatedAt')
        .sort({ _id: 1 })
        .lean();

    for (const status of [
      'missing',
      'active',
      'disabled',
      'invited',
      'disabled-with-team',
      'invited-with-team'
    ]) {
      await t.test(`Recruiter with ${status} direct membership`, async () => {
        const account = await user('recruiter', { organizationId: org._id });
        if (status !== 'missing') await direct(account, status.split('-')[0]);
        if (status.endsWith('-team')) await teamGrant(account);
        const allowed = ['missing', 'active'].includes(status);
        const before = allowed ? await grants() : await snapshot();
        const context = await resolveOrganizationContext(account);
        assert.equal(Boolean(context), allowed);
        const results = [];
        for (const [method, path] of [...legacy, ...hub]) {
          if (allowed && method !== 'GET') continue;
          const response = await request(account, path, method, method === 'GET' ? undefined : {});
          assert.equal(
            response.status,
            allowed ? 200 : 403,
            `${status}: ${method} ${path}: ${JSON.stringify(response.data)}`
          );
          if (!allowed)
            assert.equal(
              response.data.message,
              'Organization context is required for this resource.'
            );
          results.push({ method, path, status: response.status });
        }
        assert.deepEqual(allowed ? await grants() : await snapshot(), before);
        evidence.push({
          case: 'direct membership',
          directStatus: status,
          allowed,
          middlewareContext: Boolean(context),
          membershipAuthorityPreserved: true,
          results
        });
      });
    }

    await t.test(
      'membership fallback never bypasses disabled or invited direct rows through an active team',
      async () => {
        for (const status of ['disabled', 'invited']) {
          const account = await user('recruiter');
          await direct(account, status);
          await teamGrant(account);
          const before = await snapshot();
          for (const [, path] of [legacy[0], hub[0]])
            assert.equal((await request(account, path)).status, 403);
          assert.equal((await User.findById(account._id)).organizationId, null);
          assert.deepEqual(await snapshot(), before);
        }
        const account = await user('recruiter');
        await teamGrant(account);
        const before = await grants();
        const context = await resolveOrganizationContext(account);
        assert.equal(context.membershipRole, 'manager');
        assert.equal(String(context.organizationId), String(org._id));
        assert.equal((await request(account, legacy[0][1])).status, 200);
        assert.equal((await request(account, hub[0][1])).status, 200);
        assert.deepEqual(await grants(), before);
        evidence.push({
          case: 'team fallback',
          nonActiveDirectStatuses: ['disabled', 'invited'],
          denied: 403,
          affiliationNotPersistedOnDenial: true,
          missingDirectTeamCompatibility: 200,
          fallbackMembershipRole: 'manager'
        });
      }
    );

    await t.test(
      'suspended organization denies both route families despite active grants',
      async () => {
        const suspended = await organization({ isSuspended: true });
        const account = await user('recruiter', { organizationId: suspended._id });
        await Membership.create({
          userId: account._id,
          organizationId: suspended._id,
          teamId: null,
          status: 'active',
          role: 'member'
        });
        const before = await snapshot();
        for (const [method, path] of [...legacy, ...hub])
          assert.equal(
            (await request(account, path, method, method === 'GET' ? undefined : {})).status,
            403
          );
        assert.deepEqual(await snapshot(), before);
        evidence.push({
          case: 'suspended organization',
          legacyAndHub: 403,
          activeGrantCannotBypass: true
        });
      }
    );

    await t.test(
      'organization moves use the destination direct status and invalidate the previous session',
      async () => {
        for (const status of ['missing', 'active', 'disabled', 'invited']) {
          const account = await user('recruiter', { organizationId: org._id });
          await direct(account, 'active');
          await teamGrant(account);
          const destination = await organization();
          if (status !== 'missing')
            await Membership.create({
              userId: account._id,
              organizationId: destination._id,
              teamId: null,
              role: 'member',
              status
            });
          const oldToken = sign(account);
          assert.equal(
            (
              await request(operator, '/api/super-admin/users/' + account._id, 'PATCH', {
                organizationId: String(destination._id)
              })
            ).status,
            200
          );
          const after = await User.findById(account._id).lean();
          const before = await grants();
          const expected = ['missing', 'active'].includes(status) ? 200 : 403;
          for (const [, path] of [legacy[0], hub[0], hub[1], hub[2]]) {
            assert.equal((await request(oldToken, path)).status, 401);
            assert.equal((await request(after, path)).status, expected);
          }
          assert.equal(
            await Membership.countDocuments({
              userId: account._id,
              organizationId: org._id,
              status: 'active'
            }),
            0
          );
          assert.deepEqual(await grants(), before);
          evidence.push({
            case: 'organization move',
            destinationDirectStatus: status,
            freshLegacyAndHub: expected,
            staleSession: 401,
            obsoleteSourceGrants: 0
          });
        }
      }
    );

    await t.test('Admin, Developer and Super Admin contracts remain unchanged', async () => {
      for (const status of ['missing', 'active', 'disabled', 'invited']) {
        const admin = await user('admin', { organizationId: org._id });
        if (status !== 'missing')
          await Membership.create({
            userId: admin._id,
            organizationId: org._id,
            teamId: null,
            role: 'admin',
            status
          });
        const allowed = ['missing', 'active'].includes(status);
        for (const path of ['/api/admin/overview', '/api/admin-console/overview'])
          assert.equal((await request(admin, path)).status, allowed ? 200 : 403);
        assert.equal(
          (await request(admin, '/api/admin-console/governance')).status,
          status === 'active' ? 200 : 403
        );
        for (const [, path] of [legacy[0], hub[0]])
          assert.equal((await request(admin, path)).status, 403);
      }
      const developer = await user('developer', { organizationId: org._id });
      await direct(developer, 'disabled');
      assert.equal((await request(developer, '/context')).status, 200);
      for (const actor of [developer, operator]) {
        for (const path of [
          '/api/recruiter/dashboard',
          '/api/recruiter-hub/jobs',
          '/api/admin/overview',
          '/api/admin-console/overview'
        ])
          assert.equal((await request(actor, path)).status, 403);
      }
      const bypass = await request(operator, '/context');
      assert.equal(bypass.status, 200);
      assert.equal(bypass.data.organizationId, null);
      assert.equal(
        (await request(operator, '/api/super-admin/users/' + developer._id)).status,
        200
      );
      evidence.push({
        case: 'other roles',
        adminStatuses: ['missing', 'active', 'disabled', 'invited'],
        affiliationOnlyAdminLegacy: 200,
        affiliationOnlyAdminGovernance: 403,
        activeDirectAdminGovernance: 200,
        nonActiveAdminLegacy: 403,
        developerGenericContextUnchanged: 200,
        superAdminGenericBypass: 200,
        recruiterAccountGateRetained: 403
      });
    });
  }
);
