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
    let server;
    t.after(async () => {
      try {
        if (server) {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
        await mongoose.disconnect();
      } finally {
        await mongo.stop();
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
    const inactivePlatform = await user('super_admin', 'Inactive', { isActive: false });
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
        github: { enabled: true, apiKey: sentinel, unexpectedCredential: sentinel }
      }
    });
    const AuditLog = require('../../modules/admin/models/auditLog');
    const writes = new Set();
    const auditCreate = AuditLog.create;
    t.mock.method(AuditLog, 'create', (...args) => {
      const write = auditCreate.apply(AuditLog, args);
      writes.add(write);
      return write;
    });
    const app = express();
    app.use(express.json(), require('../../core/middleware/auditLogMiddleware').auditLogMiddleware);
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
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
      return { status: response.status, data: await response.json() };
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
        '/analytics?dateFrom=2025-01-02&dateTo=2025-01-01'
      ])
        assert.equal((await api(platform, path)).status, 400, path);
      assert.equal((await api(platform, '/not-registered')).status, 404);
      assert.equal((await api(platform, '/users/' + new mongoose.Types.ObjectId())).status, 404);
      assert.equal(
        (await api(platform, '/users/' + recruiter._id, 'PATCH', { isActive: 'false' })).status,
        400
      );
      assert.equal(
        (await api(platform, '/users/' + recruiter._id, 'PATCH', { membershipRole: 'admin' }))
          .status,
        400
      );
      assert.equal(
        (await api(platform, '/users/' + recruiter._id, 'PATCH', { email: developer.email }))
          .status,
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
        (
          await api(platform, '/recruiters/' + recruiter._id + '/teams', 'POST', {
            teamId: String(alphaTeam._id)
          })
        ).status,
        200
      );
      assert.equal(
        (await api(platform, '/recruiters?organizationId=' + a._id + '&teamId=' + betaTeam._id))
          .data.total,
        0
      );
      assert.equal((await api(platform, '/organizations?search=.*')).data.total, 0);
      assert.equal(
        (await api(platform, '/settings', 'PUT', { security: { unexpected: sentinel } })).status,
        400
      );
      assert.deepEqual(await snapshot(), before);
      await Promise.all([...writes]);
      const logs = await AuditLog.find({}).lean();
      assert.ok(logs.some((log) => log.statusCode === 403));
      for (const log of logs) {
        assert.equal(log.before, null);
        assert.equal(log.after, null);
        assert.equal(log.organizationId, null);
        assert.equal(log.teamId, null);
      }
    });

    await t.test(
      'response contracts allowlist summary, directory, detail and settings fields',
      async () => {
        for (const path of [
          '/dashboard',
          '/metrics',
          '/analytics',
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

    await t.test('storage errors return sanitized 5xx', async (testContext) => {
      testContext.mock.method(Organization, 'find', () => {
        throw new Error(sentinel);
      });
      const failed = await api(platform, '/organizations');
      assert.equal(failed.status, 500);
      assert.deepEqual(failed.data, { message: 'Failed to fetch organizations' });
    });
  }
);
