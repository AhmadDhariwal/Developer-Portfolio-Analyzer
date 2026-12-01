const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test('platform operation grants reject an unregistered operation', () => {
  const {
    requirePlatformOperation
  } = require('../../modules/super-admin/middleware/platformOperation');
  const response = {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.data = data;
    }
  };
  requirePlatformOperation('future.operation')(
    { user: { role: 'super_admin', isActive: true } },
    response,
    () => assert.fail('Unknown operation passed')
  );
  assert.equal(response.statusCode, 403);
});

test(
  'platform API access, scoping and response contracts on a disposable replica set',
  { timeout: 120000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const mongo = await startMongo({ replicaSet: 'platform-api-security' });
    const writes = new Set();
    const drainAuditWrites = async () => {
      // Response completion can precede the asynchronous finish listener's write.
      await new Promise((resolve) => setImmediate(resolve));
      while (writes.size) {
        const batch = [...writes];
        // Retain rejected middleware writes so persistence failures fail assertions.
        await Promise.all(batch);
        for (const write of batch) writes.delete(write);
      }
    };
    let server;
    t.after(async () => {
      try {
        if (server) {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
        await drainAuditWrites();
        assert.equal(writes.size, 0, 'No middleware audit writes may remain at teardown');
        console.log('PLATFORM_API_SECURITY_AUDIT_EVIDENCE: pendingMiddlewareWrites=0');
      } finally {
        try {
          await mongoose.disconnect();
        } finally {
          const cleanup = await mongo.stop();
          console.log('PLATFORM_API_SECURITY_CLEANUP: ' + JSON.stringify(cleanup));
        }
      }
    });
    await mongoose.connect(mongo.uri);
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const PlatformSettings = require('../../modules/super-admin/models/platformSettings');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const sentinel = 'synthetic-value-must-not-serialize';
    const user = (role, name, extra = {}) =>
      User.create({
        role,
        name,
        email: name.toLowerCase() + '@platform.test',
        providers: ['github'],
        password: sentinel,
        providerMetadata: { accessToken: sentinel },
        githubId: sentinel,
        phoneNumber: '5550101',
        isVerified: true,
        ...extra
      });
    const platform = await user('super_admin', 'Platform');
    const inactivePlatform = await user('super_admin', 'Inactive', {
      isActive: false
    });
    const org = (name, extra = {}) =>
      Organization.create({
        name,
        slug: name.toLowerCase(),
        ownerId: platform._id,
        createdBy: platform._id,
        ...extra
      });
    const a = await org('Alpha');
    const b = await org('Beta');
    const suspended = await org('Suspended', { isSuspended: true });
    const orgUser = (role, name, organization = a) =>
      user(role, name, { organizationId: organization._id });
    const admin = await orgUser('admin', 'Direct');
    const affiliation = await orgUser('admin', 'Affiliation');
    const disabled = await orgUser('admin', 'Disabled');
    const disabledTeam = await orgUser('admin', 'DisabledTeam');
    const suspendedAdmin = await orgUser('admin', 'SuspendedAdmin', suspended);
    const recruiter = await orgUser('recruiter', 'Recruiter');
    const revokedRecruiter = await orgUser('recruiter', 'RevokedRecruiter');
    const developer = await orgUser('developer', 'Developer', b);
    const team = (name, org) =>
      Team.create({
        name,
        slug: name.toLowerCase(),
        organizationId: org._id,
        createdBy: platform._id
      });
    const alphaTeam = await team('AlphaTeam', a);
    const betaTeam = await team('BetaTeam', b);
    const membership = (actor, role, status, teamId = null) => ({
      userId: actor._id,
      organizationId: a._id,
      role,
      status,
      teamId
    });
    await Membership.create([
      membership(admin, 'admin', 'active'),
      membership(disabled, 'admin', 'disabled'),
      membership(disabledTeam, 'admin', 'disabled'),
      membership(disabledTeam, 'admin', 'active', alphaTeam._id),
      membership(recruiter, 'member', 'active'),
      membership(revokedRecruiter, 'member', 'disabled'),
      membership(recruiter, 'member', 'active', alphaTeam._id)
    ]);
    await PlatformSettings.collection.insertOne({
      scope: 'global',
      ...settings.DEFAULT_SETTINGS,
      integrations: {
        ...settings.DEFAULT_SETTINGS.integrations,
        github: {
          enabled: true,
          apiKey: sentinel,
          unexpectedCredential: sentinel
        }
      }
    });
    const AuditLog = require('../../modules/admin/models/auditLog');
    await AuditLog.init();
    const auditCreate = AuditLog.create;
    t.mock.method(AuditLog, 'create', (...args) => {
      const write = auditCreate.apply(AuditLog, args);
      // The transaction caller owns session-bound failures and retries. Only
      // fire-and-forget middleware writes belong to this completion barrier.
      if (!args[1]?.session) writes.add(write);
      return write;
    });
    const app = express();
    app.use(express.json(), require('../../core/middleware/auditLogMiddleware').auditLogMiddleware);
    const platformRouter = require('../../modules/super-admin/routes/super-admin.routes');
    app.use('/api/super-admin', platformRouter);
    app.use('/api/admin', require('../../modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
    app.use('/api/profile', require('../../modules/profile/profile.routes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const call = async (actor, path, method = 'GET', body) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Organization-Id': String(b._id),
          'X-Role': 'super_admin',
          ...(actor && { Authorization: 'Bearer ' + sign(actor) })
        },
        ...(body !== undefined && { body: JSON.stringify(body) })
      });
      if (path.startsWith('/api/super-admin'))
        assert.equal(response.headers.get('set-cookie'), null);
      const result = { status: response.status, data: await response.json() };
      await drainAuditWrites();
      return result;
    };
    const api = (actor, path, method, body) => call(actor, '/api/super-admin' + path, method, body);
    const snapshot = () =>
      Promise.all(
        [User, Organization, Team, Membership, PlatformSettings].map((model) =>
          model.collection.find({}).sort({ _id: 1 }).toArray()
        )
      );

    await t.test('authorization and tenant separation', async () => {
      const before = await snapshot();
      const registeredOperations = platformRouter.stack.flatMap(({ route }) =>
        route
          ? Object.keys(route.methods).map((method) => ({
              method: method.toUpperCase(),
              path: route.path
                .replace(':id', String(recruiter._id))
                .replace(':teamId', String(alphaTeam._id))
            }))
          : []
      );
      assert.equal(registeredOperations.length, 25);
      for (const actor of [
        admin,
        affiliation,
        disabled,
        disabledTeam,
        suspendedAdmin,
        recruiter,
        developer,
        inactivePlatform,
        null
      ]) {
        const status = actor ? 403 : 401;
        for (const operation of registeredOperations) {
          const denial = await api(actor, operation.path, operation.method);
          assert.equal(denial.status, status, operation.method + ' ' + operation.path);
          assert.deepEqual(Object.keys(denial.data), ['message']);
        }
        assert.equal((await api(actor, '/organizations?organizationId=' + b._id)).status, status);
        assert.equal(
          (
            await api(actor, '/users/' + recruiter._id, 'PATCH', {
              role: 'super_admin',
              organizationId: String(b._id),
              membershipRole: 'admin',
              bogus: sentinel
            })
          ).status,
          status
        );
      }
      assert.deepEqual(await snapshot(), before);
      assert.equal((await call(platform, '/api/admin/overview')).status, 403);
      for (const actor of [disabled, disabledTeam, suspendedAdmin, recruiter, developer])
        assert.equal((await call(actor, '/api/admin/overview')).status, 403);
      for (const actor of [admin, affiliation])
        assert.equal((await call(actor, '/api/admin/overview')).status, 200);
      assert.equal((await call(affiliation, '/api/admin-console/governance')).status, 403);
      assert.equal((await call(developer, '/api/profile/me')).status, 200);
    });

    await t.test('bounded requests and persisted relationship validation', async () => {
      const before = await snapshot();
      for (const path of [
        '/users/invalid',
        '/users/%E0%A4%A',
        '/organizations?limit=101',
        '/organizations?page=1&page=2',
        '/organizations?suspended=maybe',
        '/admins?organizationId=invalid',
        '/admins?search%5Bfield%5D=test',
        '/recruiters?sort=password',
        '/recruiters?sortOrder=up',
        '/recruiters?joinedFrom=2025-02-30',
        '/analytics?dateFrom=2025-01-02&dateTo=2025-01-01',
        '/capacity?status=bogus',
        '/capacity?limit=101',
        '/security-summary?dateFrom=2025-01-02&dateTo=2025-01-01',
        '/health?unexpected=1'
      ])
        assert.equal((await api(platform, path)).status, 400, path);
      assert.equal((await api(platform, '/not-registered')).status, 404);
      assert.equal((await api(platform, '/users/' + new mongoose.Types.ObjectId())).status, 404);
      assert.equal(
        (
          await api(platform, '/users/' + recruiter._id, 'PATCH', {
            isActive: 'false'
          })
        ).status,
        400
      );
      assert.equal(
        (
          await api(platform, '/users/' + recruiter._id, 'PATCH', {
            membershipRole: 'admin'
          })
        ).status,
        400
      );
      assert.equal(
        (
          await api(platform, '/users/' + recruiter._id, 'PATCH', {
            email: developer.email
          })
        ).status,
        409
      );
      assert.equal(
        (
          await api(platform, '/recruiters/' + recruiter._id + '/teams', 'POST', {
            teamId: String(betaTeam._id)
          })
        ).status,
        404
      );
      assert.equal(
        (await api(platform, '/recruiters/' + recruiter._id + '/teams/' + betaTeam._id, 'DELETE'))
          .status,
        404
      );
      assert.equal(
        (
          await api(platform, '/recruiters/' + revokedRecruiter._id + '/teams', 'POST', {
            teamId: String(alphaTeam._id)
          })
        ).status,
        403
      );
      assert.equal(
        (await api(platform, '/recruiters?organizationId=' + a._id + '&teamId=' + betaTeam._id))
          .data.total,
        0
      );
      assert.equal((await api(platform, '/organizations?search=.*')).data.total, 0);
      assert.equal(
        (
          await api(platform, '/settings', 'PUT', {
            security: { unexpected: sentinel }
          })
        ).status,
        400
      );
      assert.deepEqual(await snapshot(), before);
      // Successful idempotent assignment now adds its domain audit and fences;
      // keep the preceding failed-request snapshot assertion fully byte-exact.
      assert.equal(
        (
          await api(platform, '/recruiters/' + recruiter._id + '/teams', 'POST', {
            teamId: String(alphaTeam._id)
          })
        ).status,
        200
      );
      await drainAuditWrites();
      const logs = await AuditLog.find({}).lean();
      assert.ok(logs.some((log) => log.statusCode === 403));
      for (const log of logs) {
        if (log.action === 'PLATFORM_RECRUITER_TEAM_ASSIGNED') {
          assert.deepEqual(log.before.state, log.after.state);
          assert.equal(String(log.organizationId), String(a._id));
          assert.equal(String(log.teamId), String(alphaTeam._id));
          continue;
        }
        assert.equal(log.before, null);
        assert.equal(log.after, null);
        assert.equal(log.organizationId, null);
        assert.equal(log.teamId, null);
      }
    });

    await t.test(
      'transactional audit retries leave one event and no retained rejection',
      async (testContext) => {
        const route = '/api/super-admin/recruiters/' + recruiter._id + '/teams';
        const filter = { action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED', route };
        const before = await AuditLog.countDocuments(filter);
        const insertOne = AuditLog.collection.insertOne;
        let attempts = 0;
        const retry = testContext.mock.method(
          AuditLog.collection,
          'insertOne',
          async function (...args) {
            const result = await insertOne.apply(this, args);
            if (args[1]?.session && ++attempts === 1) {
              const error = new mongoose.mongo.MongoServerError({
                message: 'Synthetic transactional audit retry',
                code: 112
              });
              error.addErrorLabel('TransientTransactionError');
              throw error;
            }
            return result;
          }
        );
        let result;
        try {
          result = await api(platform, '/recruiters/' + recruiter._id + '/teams', 'POST', {
            teamId: String(alphaTeam._id)
          });
        } finally {
          retry.mock.restore();
        }
        assert.equal(result.status, 200);
        assert.equal(attempts, 2);
        assert.equal(await AuditLog.countDocuments(filter), before + 1);
        assert.equal(writes.size, 0);
      }
    );

    await t.test(
      'a rejected transactional audit still fails the request and rolls back',
      async (testContext) => {
        const before = await snapshot();
        const route = '/api/super-admin/recruiters/' + recruiter._id + '/teams';
        const successFilter = { action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED', route };
        const successesBefore = await AuditLog.countDocuments(successFilter);
        const failuresBefore = await AuditLog.countDocuments({ route, statusCode: 500 });
        const insertOne = AuditLog.collection.insertOne;
        let failures = 0;
        const fault = testContext.mock.method(
          AuditLog.collection,
          'insertOne',
          async function (...args) {
            if (args[1]?.session) {
              failures++;
              throw new Error('Synthetic transactional audit persistence failure');
            }
            return insertOne.apply(this, args);
          }
        );
        let result;
        try {
          result = await api(platform, '/recruiters/' + recruiter._id + '/teams', 'POST', {
            teamId: String(alphaTeam._id)
          });
        } finally {
          fault.mock.restore();
        }
        assert.equal(failures, 1);
        assert.equal(result.status, 500);
        assert.deepEqual(await snapshot(), before);
        assert.equal(await AuditLog.countDocuments(successFilter), successesBefore);
        assert.equal(await AuditLog.countDocuments({ route, statusCode: 500 }), failuresBefore + 1);
        assert.equal(writes.size, 0);
      }
    );

    await t.test(
      'asynchronous middleware audit failures reach the completion assertion',
      async (testContext) => {
        const failure = new Error('Synthetic asynchronous middleware audit failure');
        const insertOne = AuditLog.collection.insertOne;
        const fault = testContext.mock.method(
          AuditLog.collection,
          'insertOne',
          async function (...args) {
            if (!args[1]?.session) {
              await new Promise((resolve) => setImmediate(resolve));
              throw failure;
            }
            return insertOne.apply(this, args);
          }
        );
        const quiet = testContext.mock.method(console, 'error', () => {});
        try {
          await assert.rejects(
            api(platform, '/settings', 'PUT', { analytics: { refreshIntervalMinutes: 19 } }),
            (error) => error === failure
          );
          assert.equal(writes.size, 1, 'The rejected middleware write must remain observable');
          const [write] = writes;
          await assert.rejects(write, (error) => error === failure);
          // Only this deliberately injected, asserted rejection is consumed here.
          writes.delete(write);
          assert.equal(quiet.mock.callCount(), 1);
        } finally {
          fault.mock.restore();
          quiet.mock.restore();
        }
        const before = await AuditLog.countDocuments({ route: '/api/super-admin/settings' });
        assert.equal(
          (await api(platform, '/settings', 'PUT', { analytics: { refreshIntervalMinutes: 20 } }))
            .status,
          200
        );
        assert.equal(
          await AuditLog.countDocuments({ route: '/api/super-admin/settings' }),
          before + 1
        );
        assert.equal(writes.size, 0);
      }
    );

    await t.test(
      'response contracts allowlist summary, directory, detail and settings fields',
      async () => {
        for (const path of [
          '/dashboard',
          '/metrics',
          '/analytics',
          '/capacity',
          '/security-summary',
          '/health',
          '/organizations',
          '/admins',
          '/recruiters?sort=name&sortOrder=asc',
          '/developers',
          '/teams',
          '/users/' + recruiter._id,
          '/recruiters/' + recruiter._id + '/analytics',
          '/settings'
        ]) {
          const { status, data } = await api(platform, path);
          assert.equal(status, 200, path);
          assert.doesNotMatch(
            JSON.stringify(data),
            /synthetic-value-must-not-serialize|"(?:password|providerMetadata|sessionRevision|githubId|unexpectedCredential)"/
          );
          if (path.startsWith('/recruiters?')) {
            assert.equal(data.recruiters[0].organizationId.name, 'Alpha');
            assert.equal(data.recruiters[0].assignedTeams[0].name, 'AlphaTeam');
            assert.equal(data.recruiters[0].phoneNumber, undefined);
          }
          if (path === '/users/' + recruiter._id) assert.equal(data.user.phoneNumber, '5550101');
          if (path === '/settings') {
            assert.equal(data.settings.integrations.github.apiKey, '');
            assert.equal(data.settings.secretStatus.githubApiKey, 'configured');
          }
        }
      }
    );

    await t.test(
      'organization detail separates account status, direct membership and affiliation',
      async () => {
        const inactive = await orgUser('admin', 'InactiveMember');
        await User.updateOne({ _id: inactive._id }, { isActive: false });
        const teamOnly = await orgUser('admin', 'TeamOnly');
        const unbound = await user('admin', 'Unbound');
        const invited = await orgUser('admin', 'Invited');
        await Membership.create([
          membership(inactive, 'admin', 'active'),
          membership(teamOnly, 'admin', 'active', alphaTeam._id),
          membership(invited, 'admin', 'invited')
        ]);
        const { status, data } = await api(platform, '/organizations/' + a._id);
        assert.equal(status, 200);
        const cases = [
          [admin, true, true, 'active'],
          [disabled, true, true, 'disabled'],
          [disabledTeam, true, true, 'disabled'],
          [inactive, false, true, 'active'],
          [affiliation, true, false, null],
          [teamOnly, true, false, null],
          [invited, true, true, 'invited']
        ];
        for (const [actor, isActive, present, membershipStatus] of cases) {
          const record = data.admins.records.find((item) => item._id === String(actor._id));
          assert.deepEqual(record, {
            _id: String(actor._id),
            name: actor.name,
            isActive,
            hasDirectOrganizationMembership: present,
            directOrganizationMembershipStatus: membershipStatus
          });
        }
        assert.ok(!data.admins.records.some((item) => item._id === String(unbound._id)));
        assert.equal((await api(disabled, '/organizations/' + a._id)).status, 403);
        assert.equal((await api(teamOnly, '/organizations/' + a._id)).status, 403);
        console.log('MEMBERSHIP_API_EVIDENCE: ' + JSON.stringify(data.admins));
      }
    );

    await t.test('concurrent settings patches preserve both writes', async () => {
      const updates = await Promise.all([
        api(platform, '/settings', 'PUT', {
          general: { platformName: 'Concurrent QA' }
        }),
        api(platform, '/settings', 'PUT', {
          analytics: { refreshIntervalMinutes: 17 }
        })
      ]);
      assert.deepEqual(
        updates.map(({ status }) => status),
        [200, 200]
      );
      const persisted = await PlatformSettings.findOne({
        scope: 'global'
      }).lean();
      assert.equal(persisted.general.platformName, 'Concurrent QA');
      assert.equal(persisted.analytics.refreshIntervalMinutes, 17);
    });

    await t.test(
      'exhausted settings compare-and-swap returns sanitized 409',
      async (testContext) => {
        const before = await snapshot();
        const conflicts = testContext.mock.method(PlatformSettings, 'findOneAndUpdate', () => ({
          lean: async () => null
        }));
        const result = await api(platform, '/settings', 'PUT', {
          general: { platformName: 'Conflict QA' }
        });
        assert.equal(result.status, 409);
        assert.deepEqual(result.data, {
          message: 'Settings changed concurrently. Please retry.'
        });
        assert.equal(conflicts.mock.callCount(), 5);
        assert.deepEqual(await snapshot(), before);
      }
    );

    await t.test('organization details are scoped, paginated and allowlisted', async () => {
      await Team.insertMany(
        Array.from({ length: 11 }, (_, index) => ({
          name: 'Fixture team ' + index,
          slug: 'fixture-team-' + index,
          organizationId: a._id,
          createdBy: platform._id
        }))
      );
      const before = await snapshot();
      const read = await api(platform, '/organizations/' + a._id + '?teamsPage=2');
      assert.equal(read.status, 200);
      assert.deepEqual(Object.keys(read.data).sort(), [
        'admins',
        'organization',
        'recruiters',
        'statistics',
        'teams'
      ]);
      assert.equal(read.data.organization._id, String(a._id));
      assert.equal(read.data.teams.total, 12);
      assert.equal(read.data.teams.page, 2);
      assert.equal(read.data.teams.records.length, 2);
      assert.equal(read.data.admins.total, 7);
      assert.equal(read.data.recruiters.total, 2);
      assert.deepEqual(read.data.statistics, { openJobs: 0 });
      assert.match(read.data.teams.records[0].name, /^Fixture team/);
      assert.deepEqual(Object.keys(read.data.admins.records[0]).sort(), [
        '_id',
        'directOrganizationMembershipStatus',
        'hasDirectOrganizationMembership',
        'isActive',
        'name'
      ]);
      assert.doesNotMatch(
        JSON.stringify(read.data),
        /BetaTeam|password|providerMetadata|5550101|@platform.test/
      );
      assert.equal((await api(platform, '/organizations/invalid')).status, 400);
      assert.equal(
        (await api(platform, '/organizations/' + new mongoose.Types.ObjectId())).status,
        404
      );
      assert.equal((await api(platform, '/organizations/' + a._id + '?teamsPage=0')).status, 400);
      assert.deepEqual(await snapshot(), before);
    });

    await t.test(
      'platform audit visibility excludes tenant and archived records and projects safe details',
      async () => {
        const event = {
          action: sentinel,
          method: 'PATCH',
          route: '/api/super-admin/organizations/' + a._id + '/suspend',
          before: { secret: sentinel },
          after: { secret: sentinel },
          ipAddress: sentinel,
          statusCode: 200
        };
        await AuditLog.insertMany([
          { ...event, timestamp: new Date('2024-01-03T23:59:59Z') },
          {
            ...event,
            timestamp: new Date('2024-01-03T01:00:00Z'),
            statusCode: 403
          },
          {
            ...event,
            timestamp: new Date('2024-01-03T12:00:00Z'),
            organizationId: a._id
          },
          {
            ...event,
            timestamp: new Date('2024-01-03T12:00:00Z'),
            deleted: true
          },
          {
            ...event,
            timestamp: new Date('2024-01-03T12:00:00Z'),
            route: '/api/admin/users'
          },
          {
            ...event,
            timestamp: new Date('2024-01-03T12:00:00Z'),
            route: '/api/super-admin/unknown'
          },
          { ...event, timestamp: new Date('2024-01-04T00:00:00Z') }
        ]);
        const fixtureRange = '/activity-logs?dateFrom=2024-01-03&dateTo=2024-01-03&limit=1';
        const first = await api(platform, fixtureRange);
        assert.equal(first.status, 200);
        assert.equal(first.data.total, 2);
        assert.equal(first.data.totalPages, 2);
        assert.equal(first.data.logs[0].statusCode, 200);
        assert.deepEqual(Object.keys(first.data.logs[0]).sort(), [
          '_id',
          'action',
          'method',
          'statusCode',
          'timestamp'
        ]);
        assert.equal(first.data.logs[0].action, 'Suspend organization');
        assert.doesNotMatch(JSON.stringify(first.data), new RegExp(sentinel + '|' + a._id));
        const second = await api(platform, fixtureRange + '&page=2');
        assert.equal(second.data.logs[0].statusCode, 403);
        const failed = await api(platform, fixtureRange + '&method=PATCH&outcome=failure');
        assert.equal(failed.data.total, 1);
        assert.equal((await api(platform, '/activity-logs?limit=101')).status, 400);
        assert.equal((await api(platform, '/activity-logs?organizationId=' + a._id)).status, 400);
      }
    );

    await t.test('storage errors return sanitized 5xx', async (testContext) => {
      testContext.mock.method(Organization, 'find', () => {
        throw new Error(sentinel);
      });
      const failed = await api(platform, '/organizations');
      assert.equal(failed.status, 500);
      assert.deepEqual(failed.data, {
        message: 'Failed to fetch organizations'
      });
    });
  }
);
