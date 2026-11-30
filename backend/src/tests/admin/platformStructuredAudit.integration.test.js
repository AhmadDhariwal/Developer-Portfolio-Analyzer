const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'platform lifecycle audits commit exactly once with trusted scope and tenant isolation',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const environment = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const mongo = await startMongo({ replicaSet: 'platform-structured-audit' });
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Invitation = require('../../modules/admin/models/invitation');
    const Audit = require('../../modules/admin/models/auditLog');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const Connection = require('../../modules/integrations/models/integrationConnection');
    const integrationModels = [
      Connection,
      require('../../modules/integrations/models/integrationInsight'),
      require('../../modules/integrations/models/integrationSyncLog'),
      require('../../modules/integrations/models/integrationLinkedProfile')
    ];
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { protect } = require('../../core/middleware/authmiddleware');
    const {
      lifecycleEvents,
      platformActions
    } = require('../../core/observability/platformAuditEvents');
    const evidence = [];
    const pending = new Set();
    const auditCreate = Audit.create;
    t.mock.method(Audit, 'create', function (...args) {
      const result = auditCreate.apply(this, args);
      pending.add(result);
      result.then(
        () => pending.delete(result),
        () => pending.delete(result)
      );
      return result;
    });
    const drain = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.allSettled([...pending]);
    };
    let server;
    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        await drain();
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        const cleanup = await mongo.stop();
        for (const key of Object.keys(process.env))
          if (!(key in environment)) delete process.env[key];
        Object.assign(process.env, environment);
        console.log(
          'PLATFORM_STRUCTURED_AUDIT_EVIDENCE: ' + JSON.stringify({ cases: evidence, cleanup })
        );
      }
    });
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Invitation,
      Audit,
      Settings,
      ...integrationModels
    ])
      await Model.init();
    const app = express();
    app.use(express.json(), require('../../core/middleware/auditLogMiddleware').auditLogMiddleware);
    const router = require('../../modules/super-admin/routes/super-admin.routes');
    app.use('/api/super-admin', router);
    app.use('/api/admin', require('../../modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
    app.use('/api/audit-logs', require('../../modules/admin/routes/audit.routes'));
    app.get('/session', protect, (_req, res) => res.json({ ok: true }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    let sequence = 0;
    const sentinel = 'Synthetic-Sensitive-Audit-Fixture!2026';
    const user = (role = 'recruiter', extra = {}) =>
      User.create({
        name: sentinel,
        email: `audit-${++sequence}@fixture.test`,
        role,
        providers: ['github'],
        isVerified: true,
        ...extra
      });
    const operator = await user('super_admin');
    const organization = () =>
      Organization.create({
        name: sentinel,
        slug: `audit-${++sequence}`,
        ownerId: operator._id,
        createdBy: operator._id
      });
    const foreign = await organization();
    const request = async (path, method = 'GET', body, actor = operator) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + sign(actor),
          'Content-Type': 'application/json',
          'X-Organization-Id': String(foreign._id),
          'X-Actor-Id': String(foreign._id),
          'X-Team-Id': String(foreign._id)
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      const result = { status: response.status, data: await response.json() };
      await drain();
      return result;
    };
    const prepare = async (operation) => {
      const org = await organization();
      const account = await user('recruiter', { organizationId: org._id });
      await Membership.create({
        userId: account._id,
        organizationId: org._id,
        role: 'member',
        status: 'active'
      });
      const team = await Team.create({
        name: sentinel,
        slug: `audit-${++sequence}`,
        organizationId: org._id,
        createdBy: operator._id
      });
      const target = operation.startsWith('organizations.')
        ? org._id
        : operation.startsWith('recruiters.')
          ? team._id
          : account._id;
      let body;
      let status = 200;
      if (operation === 'organizations.activate')
        await Organization.updateOne({ _id: org._id }, { isSuspended: true });
      if (operation === 'users.create') {
        body = {
          name: sentinel,
          email: `created-${++sequence}@fixture.test`,
          role: 'developer',
          organizationId: String(org._id),
          password: sentinel
        };
        status = 201;
      }
      if (operation === 'users.update')
        body = { name: sentinel, bio: sentinel, password: sentinel, role: 'developer' };
      if (operation === 'users.toggleActive') body = {};
      if (operation === 'recruiters.assignTeam') {
        body = { teamId: String(team._id) };
        status = 201;
      }
      if (operation === 'recruiters.removeTeam')
        await Membership.create({
          userId: account._id,
          organizationId: org._id,
          teamId: team._id,
          role: 'member',
          status: 'active'
        });
      if (operation === 'users.delete') {
        await Invitation.create({
          email: account.email,
          organizationId: org._id,
          invitedBy: operator._id,
          token: sentinel + ++sequence,
          role: 'recruiter',
          expiresAt: new Date(Date.now() + 3600000)
        });
        for (const Model of integrationModels)
          await Model.collection.insertOne({
            userId: account._id,
            provider: 'github',
            accessToken: sentinel
          });
      }
      const [, method, template] = lifecycleEvents[operation];
      const path =
        '/api/super-admin' +
        template
          .replace(
            ':id',
            operation.startsWith('organizations.') ? String(org._id) : String(account._id)
          )
          .replace(':teamId', String(team._id));
      return { operation, path, method, body, org, account, team, target, status };
    };
    const mutate = (fixture) => request(fixture.path, fixture.method, fixture.body);
    const state = () =>
      Promise.all(
        [User, Organization, Team, Membership, Invitation, Settings, ...integrationModels].map(
          (Model) => Model.collection.find({}).sort({ _id: 1 }).toArray()
        )
      );

    await t.test('coverage inventory matches every registered platform lifecycle mutation', () => {
      const mutations = router.stack.flatMap(({ route }) =>
        route
          ? Object.keys(route.methods)
              .filter((method) => method !== 'get')
              .map((method) => ({ method: method.toUpperCase(), route: route.path }))
          : []
      );
      assert.equal(mutations.length, 9);
      for (const [, method, route] of Object.values(lifecycleEvents))
        assert.ok(mutations.some((item) => item.method === method && item.route === route));
      evidence.push({
        case: 'operation inventory',
        registeredMutations: mutations,
        structuredTransactionalOperations: Object.keys(lifecycleEvents),
        unsupportedAtomicity: ['settings.update: existing CAS and request audit unchanged']
      });
    });

    for (const operation of Object.keys(lifecycleEvents)) {
      await t.test(
        `${operation}: one scoped structured event and no middleware duplicate`,
        async () => {
          const fixture = await prepare(operation);
          const beforeIds = await Audit.distinct('_id');
          const result = await mutate(fixture);
          assert.equal(result.status, fixture.status, JSON.stringify(result));
          const rows = await Audit.find({ _id: { $nin: beforeIds } }).lean();
          assert.equal(rows.length, 1);
          const [event] = rows;
          assert.equal(event.action, lifecycleEvents[operation][0]);
          assert.equal(event.statusCode, result.status);
          assert.equal(String(event.actor), String(operator._id));
          assert.equal(String(event.organizationId), String(fixture.org._id));
          assert.equal(
            event.teamId ? String(event.teamId) : null,
            operation.startsWith('recruiters.') ? String(fixture.team._id) : null
          );
          assert.equal(event.route, fixture.path);
          assert.equal(event.before.version, 1);
          assert.equal(event.after.version, 1);
          if (operation !== 'users.create')
            assert.equal(event.after.target.id, String(fixture.target));
          else assert.equal(event.after.target.id, result.data.user._id);
          assert.doesNotMatch(JSON.stringify(event), new RegExp(sentinel));
          assert.doesNotMatch(
            JSON.stringify(event),
            /password|accessToken|refreshToken|providerMetadata|bio|email|headers|authorization|sessionRevision|responseBody|requestBody/i
          );
          if (operation === 'users.update' || operation === 'users.toggleActive')
            assert.equal(
              (await request('/session', 'GET', undefined, fixture.account)).status,
              401
            );
          evidence.push({
            case: 'structured success',
            operation,
            status: result.status,
            events: 1,
            middlewareDuplicates: 0,
            trustedActor: true,
            verifiedOrganization: true,
            sensitiveValuesAbsent: true
          });
        }
      );

      await t.test(
        `${operation}: audit persistence failure rolls back the lifecycle transaction`,
        async () => {
          const fixture = await prepare(operation);
          const before = await state();
          const successFilter = {
            action: lifecycleEvents[operation][0],
            route: fixture.path,
            statusCode: { $lt: 400 }
          };
          const successesBefore = await Audit.countDocuments(successFilter);
          const original = Audit.create;
          const fault = t.mock.method(Audit, 'create', function (...args) {
            if (Array.isArray(args[0]) && platformActions.includes(args[0][0]?.action)) {
              assert.ok(args[1]?.session?.inTransaction());
              throw new Error('Synthetic audit persistence failure');
            }
            return original.apply(this, args);
          });
          let result;
          try {
            result = await mutate(fixture);
          } finally {
            fault.mock.restore();
          }
          assert.equal(result.status, 500);
          assert.deepEqual(await state(), before);
          assert.equal(await Audit.countDocuments(successFilter), successesBefore);
          assert.equal(
            await Audit.countDocuments({
              action: { $nin: platformActions },
              route: fixture.path,
              statusCode: 500
            }),
            1
          );
          assert.equal((await request('/session', 'GET', undefined, fixture.account)).status, 200);
          evidence.push({
            case: 'audit rollback',
            operation,
            status: 500,
            mutationAndFencesRestored: true,
            successEvents: 0,
            failureEvents: 1,
            originalSession: 200
          });
        }
      );

      await t.test(
        `${operation}: a transaction retry aborts the first event and commits only one`,
        async () => {
          const fixture = await prepare(operation);
          const beforeIds = await Audit.distinct('_id');
          const original = Audit.create;
          let attempts = 0;
          const retry = t.mock.method(Audit, 'create', async function (...args) {
            const result = await original.apply(this, args);
            if (
              Array.isArray(args[0]) &&
              platformActions.includes(args[0][0]?.action) &&
              ++attempts === 1
            ) {
              const error = new mongoose.mongo.MongoServerError({
                message: 'Synthetic transaction retry',
                code: 112
              });
              error.addErrorLabel('TransientTransactionError');
              throw error;
            }
            return result;
          });
          let result;
          try {
            result = await mutate(fixture);
          } finally {
            retry.mock.restore();
          }
          assert.equal(result.status, fixture.status, JSON.stringify(result));
          assert.equal(attempts, 2);
          assert.equal(await Audit.countDocuments({ _id: { $nin: beforeIds } }), 1);
          evidence.push({ case: 'transaction retry', operation, attempts, committedEvents: 1 });
        }
      );
    }

    await t.test('invalid and denied requests cannot forge actor or tenant scope', async () => {
      const fixture = await prepare('users.update');
      const admin = await user('admin', { organizationId: fixture.org._id });
      assert.equal((await request(fixture.path, 'PATCH', { isActive: false }, admin)).status, 403);
      assert.equal(
        (
          await request(fixture.path, 'PATCH', {
            actor: String(admin._id),
            teamId: String(foreign._id)
          })
        ).status,
        400
      );
      const logs = await Audit.find({ route: fixture.path }).lean();
      assert.equal(logs.length, 2);
      for (const log of logs) {
        assert.equal(log.organizationId, null);
        assert.equal(log.teamId, null);
        assert.equal(log.before, null);
        assert.equal(log.after, null);
        assert.ok(!platformActions.includes(log.action));
      }
      assert.equal((await User.findById(fixture.account._id)).isActive, true);
      evidence.push({
        case: 'scope forgery and denial',
        denied: 403,
        forgedBody: 400,
        structuredSuccessEvents: 0,
        failureScopeNull: true
      });
    });

    await t.test(
      'verified scoped platform events remain visible only in platform activity',
      async () => {
        const fixture = await prepare('users.update');
        const admin = await user('admin', { organizationId: fixture.org._id });
        await Membership.create({
          userId: admin._id,
          organizationId: fixture.org._id,
          role: 'admin',
          status: 'active'
        });
        const result = await mutate(fixture);
        assert.equal(result.status, 200);
        const domain = await Audit.findOne({
          action: lifecycleEvents['users.update'][0],
          route: fixture.path
        }).lean();
        const tenant = await Audit.create({
          actor: admin._id,
          organizationId: fixture.org._id,
          action: 'TENANT_PRIVATE_FIXTURE',
          method: 'PATCH',
          route: '/api/admin/private',
          before: { sensitiveTenantValue: sentinel },
          statusCode: 200
        });
        const platform = await request('/api/super-admin/activity-logs?limit=100');
        assert.equal(platform.status, 200);
        assert.ok(platform.data.logs.some((log) => log._id === String(domain._id)));
        assert.ok(!platform.data.logs.some((log) => log._id === String(tenant._id)));
        assert.doesNotMatch(JSON.stringify(platform.data), new RegExp(sentinel));
        for (const log of platform.data.logs)
          assert.deepEqual(Object.keys(log).sort(), [
            '_id',
            'action',
            'method',
            'statusCode',
            'timestamp'
          ]);
        for (const path of ['/api/admin-console/activity', '/api/audit-logs']) {
          const response = await request(path, 'GET', undefined, admin);
          assert.equal(response.status, 200);
          assert.ok(response.data.logs.some((log) => log._id === String(tenant._id)));
          assert.ok(!response.data.logs.some((log) => log._id === String(domain._id)));
        }
        for (const path of ['/api/admin/overview', '/api/admin-console/overview']) {
          const response = await request(path, 'GET', undefined, admin);
          assert.equal(response.status, 200);
          assert.doesNotMatch(JSON.stringify(response.data), /PLATFORM_ACCOUNT_UPDATED/);
          assert.ok(!JSON.stringify(response.data).includes(String(domain._id)));
        }
        assert.equal(
          (await request('/api/audit-logs/' + domain._id, 'DELETE', undefined, admin)).status,
          404
        );
        assert.equal((await Audit.findById(domain._id)).deleted, false);
        assert.equal(
          (await request('/api/super-admin/activity-logs', 'GET', undefined, admin)).status,
          403
        );
        evidence.push({
          case: 'platform tenant separation',
          scopedPlatformVisible: true,
          tenantRecordExcludedFromPlatform: true,
          domainRecordExcludedFromTenantReaders: true,
          tenantArchivePlatformRecord: 404,
          platformProjectionAllowlisted: true
        });
      }
    );

    await t.test(
      'idempotent assignment and removal each audit the request without duplicate grants',
      async () => {
        const fixture = await prepare('recruiters.assignTeam');
        assert.equal((await mutate(fixture)).status, 201);
        const grant = await Membership.collection.findOne({
          userId: fixture.account._id,
          teamId: fixture.team._id
        });
        assert.equal((await mutate(fixture)).status, 200);
        assert.deepEqual(await Membership.collection.findOne({ _id: grant._id }), grant);
        assert.equal(
          await Audit.countDocuments({
            action: lifecycleEvents['recruiters.assignTeam'][0],
            route: fixture.path
          }),
          2
        );
        const path = `/api/super-admin/recruiters/${fixture.account._id}/teams/${fixture.team._id}`;
        assert.equal((await request(path, 'DELETE')).status, 200);
        assert.equal((await request(path, 'DELETE')).status, 200);
        assert.equal(
          await Audit.countDocuments({
            action: lifecycleEvents['recruiters.removeTeam'][0],
            route: path
          }),
          2
        );
        assert.equal(
          await Membership.countDocuments({
            userId: fixture.account._id,
            teamId: fixture.team._id
          }),
          0
        );
        evidence.push({
          case: 'idempotent lifecycle requests',
          assignmentStatuses: [201, 200],
          assignmentEvents: 2,
          grantByteIdenticalOnRepeat: true,
          removalStatuses: [200, 200],
          removalEvents: 2
        });
      }
    );

    await t.test(
      'account moves derive old and destination scope from the committed account state',
      async () => {
        const fixture = await prepare('users.update');
        const destination = await organization();
        assert.equal(
          (await request(fixture.path, 'PATCH', { organizationId: String(destination._id) }))
            .status,
          200
        );
        const event = await Audit.findOne({
          action: lifecycleEvents['users.update'][0],
          route: fixture.path
        }).lean();
        assert.equal(String(event.organizationId), String(destination._id));
        assert.equal(event.before.state.organizationId, String(fixture.org._id));
        assert.equal(event.after.state.organizationId, String(destination._id));
        assert.notEqual(String(event.organizationId), String(foreign._id));
        evidence.push({
          case: 'account move audit scope',
          destinationScopeVerified: true,
          oldAndNewAffiliationRecorded: true,
          headerScopeIgnored: true
        });
      }
    );

    await t.test(
      'an actor revision revoked during the transaction cannot commit a lifecycle event',
      async () => {
        const fixture = await prepare('users.update');
        const actor = await user('super_admin');
        const before = await User.collection.findOne({ _id: fixture.account._id });
        const original = User.collection.findOneAndUpdate;
        let injected = false;
        const race = t.mock.method(User.collection, 'findOneAndUpdate', async function (...args) {
          if (!injected && String(args[0]._id) === String(actor._id)) {
            injected = true;
            await User.updateOne({ _id: actor._id }, { $inc: { sessionRevision: 1 } });
          }
          return original.apply(this, args);
        });
        let result;
        try {
          result = await request(fixture.path, fixture.method, fixture.body, actor);
        } finally {
          race.mock.restore();
        }
        assert.equal(result.status, 403);
        assert.deepEqual(await User.collection.findOne({ _id: fixture.account._id }), before);
        assert.equal(
          await Audit.countDocuments({ action: { $in: platformActions }, route: fixture.path }),
          0
        );
        evidence.push({
          case: 'persisted actor revocation',
          status: 403,
          targetUnchanged: true,
          structuredSuccessEvents: 0
        });
      }
    );

    await t.test(
      'documented legacy Super Admin aliases retain platform authorization',
      async () => {
        const actor = await user('super_admin');
        await User.collection.updateOne({ _id: actor._id }, { $set: { role: 'super-admin' } });
        const fixture = await prepare('users.toggleActive');
        assert.equal(
          (await request(fixture.path, fixture.method, fixture.body, actor)).status,
          200
        );
        assert.equal(
          await Audit.countDocuments({
            action: lifecycleEvents['users.toggleActive'][0],
            actor: actor._id,
            route: fixture.path
          }),
          1
        );
        evidence.push({ case: 'legacy Super Admin alias', status: 200, events: 1 });
      }
    );

    await t.test(
      'settings retains its existing non-transactional request audit contract',
      async () => {
        const result = await request('/api/super-admin/settings', 'PUT', {
          recruiter: { activityThresholdDays: 17 }
        });
        assert.equal(result.status, 200);
        const rows = await Audit.find({ route: '/api/super-admin/settings' }).lean();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].action, 'PUT /api/super-admin/settings');
        assert.equal(rows[0].before, null);
        assert.equal(rows[0].after, null);
        assert.equal(
          (await Settings.findOne({ scope: 'global' })).recruiter.activityThresholdDays,
          17
        );
        const original = Audit.create;
        const fault = t.mock.method(Audit, 'create', function (...args) {
          if (args[0]?.route === '/api/super-admin/settings')
            throw new Error('Synthetic settings audit outage');
          return original.apply(this, args);
        });
        const quiet = t.mock.method(console, 'error', () => {});
        try {
          assert.equal(
            (
              await request('/api/super-admin/settings', 'PUT', {
                recruiter: { activityThresholdDays: 18 }
              })
            ).status,
            200
          );
        } finally {
          fault.mock.restore();
          quiet.mock.restore();
        }
        assert.equal(
          (await Settings.findOne({ scope: 'global' })).recruiter.activityThresholdDays,
          18
        );
        assert.equal(await Audit.countDocuments({ route: '/api/super-admin/settings' }), 1);
        evidence.push({
          case: 'unsupported settings atomicity',
          settingsCasPreserved: true,
          requestSuccessEvents: 1,
          structuredLifecycleEvent: false,
          auditMutationAtomicitySupported: false,
          settingsRemainCommittedOnExistingRequestAuditFailure: true
        });
      }
    );
  }
);
