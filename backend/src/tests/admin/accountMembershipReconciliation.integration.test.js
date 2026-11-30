const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'Super Admin account reconciliation is atomic and tenant isolated',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const environment = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const mongo = await startMongo({ replicaSet: 'account-membership-reconciliation' });
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const Job = require('../../modules/recruiter/models/Job');
    const Application = require('../../modules/jobs/models/jobApplication');
    const Invitation = require('../../modules/admin/models/invitation');
    const AuditLog = require('../../modules/admin/models/auditLog');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { protect } = require('../../core/middleware/authmiddleware');
    const { requireOrganizationContext } = require('../../core/middleware/orgMiddleware');
    const {
      requireOrganizationRole,
      requireTeamRole
    } = require('../../core/middleware/rbacMiddleware');
    const governance = require('../../modules/admin/services/organizationGovernanceService');
    const {
      withOrganizationCapacityFence
    } = require('../../modules/admin/services/teamCapacityService');
    let server;
    const evidence = [];
    t.after(async () => {
      server?.closeAllConnections();
      if (server) await new Promise((resolve) => server.close(resolve));
      settings.stopSettingsSynchronization();
      await mongoose.disconnect();
      const cleanup = await mongo.stop();
      for (const key of Object.keys(process.env))
        if (!(key in environment)) delete process.env[key];
      Object.assign(process.env, environment);
      console.log(
        'ACCOUNT_RECONCILIATION_EVIDENCE: ' + JSON.stringify({ cases: evidence, cleanup })
      );
    });
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Settings,
      Job,
      Application,
      Invitation,
      AuditLog
    ])
      await Model.init();
    const configuration = await Settings.create({
      scope: 'global',
      organization: { ...settings.DEFAULT_SETTINGS.organization, recruiterLimitPerOrg: 100 }
    });
    const app = express();
    app.use(express.json());
    app.get('/session', protect, (req, res) => res.json({ role: req.user.role }));
    app.get('/context', protect, requireOrganizationContext(), (req, res) =>
      res.json({ organizationId: req.organizationId })
    );
    app.get(
      '/organization/:organizationId',
      protect,
      requireOrganizationRole('member'),
      (_req, res) => res.json({ ok: true })
    );
    app.get('/team/:teamId', protect, requireTeamRole('member'), (_req, res) =>
      res.json({ ok: true })
    );
    app.get('/manage/:teamId', protect, requireTeamRole('manager'), (_req, res) =>
      res.json({ ok: true })
    );
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    app.use('/api/admin', require('../../modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    let sequence = 0;
    const passwordHash = await require('bcryptjs').hash('FixtureOnly!Reconciliation2026', 4);
    const user = (role = 'recruiter', extra = {}) =>
      User.create({
        name: 'Reconciliation fixture',
        password: passwordHash,
        email: `account-${++sequence}@reconciliation.test`,
        role,
        isActive: true,
        isVerified: true,
        ...extra
      });
    const operator = await user('super_admin');
    const organization = (extra = {}) =>
      Organization.create({
        name: 'Reconciliation organization',
        slug: `organization-${++sequence}`,
        ownerId: operator._id,
        createdBy: operator._id,
        ...extra
      });
    const team = (org, extra = {}) =>
      Team.create({
        name: 'Reconciliation team',
        slug: `team-${++sequence}`,
        organizationId: org._id,
        createdBy: operator._id,
        ...extra
      });
    const membership = (account, org, extra = {}) =>
      Membership.create({
        userId: account._id,
        organizationId: org._id,
        teamId: null,
        role: 'member',
        status: 'active',
        ...extra
      });
    const request = async (
      path,
      actor = operator,
      body,
      method = body === undefined ? 'GET' : 'PATCH'
    ) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + (typeof actor === 'string' ? actor : sign(actor))
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      return { status: response.status, data: await response.json() };
    };
    const patch = (account, body, suffix = '') =>
      request('/api/super-admin/users/' + account._id + suffix, operator, body);
    const assign = (account, targetTeam) =>
      request(
        '/api/super-admin/recruiters/' + account._id + '/teams',
        operator,
        { teamId: String(targetTeam._id) },
        'POST'
      );
    const rawMemberships = (account) =>
      Membership.collection.find({ userId: account._id }).sort({ _id: 1 }).toArray();
    const state = async (account) => ({
      user: await User.collection.findOne({ _id: account._id }),
      memberships: await rawMemberships(account),
      organizations: await Organization.collection.find({}).sort({ _id: 1 }).toArray()
    });

    for (const role of ['admin', 'recruiter', 'developer']) {
      for (const destinationStatus of ['missing', 'active', 'disabled', 'invited']) {
        await t.test(
          `${role} organization move with ${destinationStatus} destination membership`,
          async () => {
            const source = await organization();
            const destination = await organization();
            const foreign = await organization();
            const account = await user(role, { organizationId: source._id });
            const oldTeam = await team(source);
            const validTeam = await team(destination);
            const inactiveTeam = await team(destination, { isActive: false });
            const sourceDirect = await membership(account, source, { role: 'admin' });
            const oldGrant = await membership(account, source, {
              teamId: oldTeam._id,
              role: 'manager'
            });
            const valid = await membership(account, destination, {
              teamId: validTeam._id,
              role: 'member'
            });
            const inactive = await membership(account, destination, { teamId: inactiveTeam._id });
            const malformed = await membership(account, destination, { teamId: oldTeam._id });
            const missingTeam = await membership(account, destination, {
              teamId: new mongoose.Types.ObjectId()
            });
            const foreignGrant = await membership(account, foreign);
            const direct =
              destinationStatus === 'missing'
                ? null
                : await membership(account, destination, {
                    status: destinationStatus,
                    role: 'member'
                  });
            const token = sign(account);
            const count = await Membership.countDocuments({ userId: account._id });
            const result = await patch(account, { organizationId: String(destination._id) });
            assert.equal(result.status, 200, JSON.stringify(result));
            const after = await User.findById(account._id).lean();
            assert.equal(String(after.organizationId), String(destination._id));
            assert.equal(after.sessionRevision, 1);
            assert.equal((await request('/session', token)).status, 401);
            assert.equal((await request('/session', after)).status, 200);
            for (const row of [
              sourceDirect,
              oldGrant,
              inactive,
              malformed,
              missingTeam,
              foreignGrant
            ])
              assert.equal((await Membership.findById(row._id)).status, 'disabled');
            assert.equal(
              (await Membership.findById(valid._id)).status,
              ['disabled', 'invited'].includes(destinationStatus) ? 'disabled' : 'active'
            );
            if (direct)
              assert.equal((await Membership.findById(direct._id)).status, destinationStatus);
            else
              assert.equal(
                await Membership.countDocuments({
                  userId: account._id,
                  organizationId: destination._id,
                  teamId: null
                }),
                0
              );
            assert.equal(await Membership.countDocuments({ userId: account._id }), count);
            assert.equal((await request('/organization/' + source._id, after)).status, 403);
            assert.equal((await request('/team/' + oldTeam._id, after)).status, 403);
            assert.equal((await request('/organization/' + foreign._id, after)).status, 403);
            evidence.push({
              case: 'organization move',
              role,
              destinationStatus,
              obsoleteGrants: 'disabled',
              validTeam: ['disabled', 'invited'].includes(destinationStatus)
                ? 'disabled'
                : 'active',
              duplicateRows: 0,
              staleJwt: 401
            });
          }
        );
      }
      await t.test(`${role} affiliation removal revokes membership fallback`, async () => {
        const org = await organization();
        const account = await user(role, { organizationId: org._id });
        const targetTeam = await team(org);
        await membership(account, org);
        await membership(account, org, { teamId: targetTeam._id, role: 'manager' });
        assert.equal((await patch(account, { organizationId: null })).status, 200);
        const after = await User.findById(account._id).lean();
        assert.equal(after.organizationId, null);
        assert.equal(await Membership.countDocuments({ userId: account._id, status: 'active' }), 0);
        assert.equal((await request('/context', after)).status, 403);
        assert.equal((await User.findById(account._id)).organizationId, null);
        evidence.push({ case: 'affiliation removal', role, membershipFallback: 403 });
      });
    }

    for (const from of ['admin', 'recruiter', 'developer'])
      for (const to of ['admin', 'recruiter', 'developer']) {
        if (from === to) continue;
        await t.test(
          `${from} to ${to} attenuates elevated grants without creating authority`,
          async () => {
            const org = await organization();
            const account = await user(from, { organizationId: org._id });
            const targetTeam = await team(org);
            const direct = await membership(account, org, { role: 'admin' });
            const grant = await membership(account, org, {
              teamId: targetTeam._id,
              role: 'manager'
            });
            assert.equal((await patch(account, { role: to })).status, 200);
            const after = await User.findById(account._id).lean();
            for (const row of [direct, grant]) {
              const persisted = await Membership.findById(row._id);
              assert.equal(persisted.role, 'member');
              assert.equal(persisted.status, 'active');
            }
            assert.equal((await request('/team/' + targetTeam._id, after)).status, 200);
            assert.equal((await request('/manage/' + targetTeam._id, after)).status, 403);
            assert.equal(after.sessionRevision, 1);
            evidence.push({
              case: 'role transition',
              from,
              to,
              elevatedGrants: 'member',
              validTeamRetained: true
            });
          }
        );
      }

    await t.test(
      'unrelated and identical updates preserve active, disabled, invited and missing authority byte for byte',
      async () => {
        for (const role of ['admin', 'recruiter', 'developer'])
          for (const status of ['active', 'disabled', 'invited', 'missing']) {
            const org = await organization();
            const account = await user(role, { organizationId: org._id });
            const targetTeam = await team(org);
            if (status !== 'missing') await membership(account, org, { status, role: 'manager' });
            await membership(account, org, { teamId: targetTeam._id, role: 'manager' });
            const before = await rawMemberships(account);
            const result = await patch(account, {
              name: 'Profile changed',
              organizationId: String(org._id),
              role,
              isActive: true
            });
            assert.equal(result.status, 200);
            assert.deepEqual(await rawMemberships(account), before);
            assert.equal((await User.findById(account._id)).sessionRevision, 0);
            assert.equal((await request('/session', account)).status, 200);
          }
        evidence.push({
          case: 'profile preservation',
          combinations: 12,
          byteIdenticalMemberships: true,
          revisionUnchanged: true
        });
      }
    );

    await t.test(
      'create establishes affiliation only; legacy Admin access remains bounded',
      async () => {
        const org = await organization();
        for (const role of ['admin', 'recruiter', 'developer']) {
          const result = await request(
            '/api/super-admin/users',
            operator,
            {
              name: 'Created account',
              email: `created-${++sequence}@reconciliation.test`,
              password: 'FixtureOnly!Reconciliation2026',
              role,
              organizationId: String(org._id)
            },
            'POST'
          );
          assert.equal(result.status, 201, JSON.stringify(result));
          const account = await User.findById(result.data.user._id).lean();
          assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
          assert.equal((await request('/organization/' + org._id, account)).status, 403);
          if (role === 'admin') {
            assert.equal((await request('/api/admin/overview', account)).status, 200);
            assert.equal((await request('/api/admin-console/governance', account)).status, 403);
            assert.equal(
              (await patch(account, { bio: 'Preserve affiliation-only Admin' })).status,
              200
            );
            assert.equal((await request('/api/admin/overview', account)).status, 200);
          }
        }
        const account = await user();
        const before = await state(account);
        assert.equal(
          (await patch(account, { organizationId: String(new mongoose.Types.ObjectId()) })).status,
          404
        );
        const suspended = await organization({ isSuspended: true });
        assert.equal((await patch(account, { organizationId: String(suspended._id) })).status, 403);
        assert.equal((await patch(account, { role: 'super_admin' })).status, 400);
        assert.deepEqual(await User.collection.findOne({ _id: account._id }), before.user);
        evidence.push({
          case: 'creation and validation',
          implicitMemberships: 0,
          affiliationAdminLegacy: 200,
          affiliationAdminGovernance: 403,
          missingOrganization: 404,
          suspendedOrganization: 403,
          invalidRole: 400
        });
      }
    );

    await t.test('ownership-breaking role and affiliation changes roll back', async () => {
      const account = await user('admin');
      const org = await organization({ ownerId: account._id });
      await User.updateOne({ _id: account._id }, { organizationId: org._id });
      await membership(account, org, { role: 'admin' });
      const destination = await organization();
      for (const body of [
        { role: 'recruiter' },
        { role: 'developer' },
        { organizationId: null },
        { organizationId: String(destination._id) }
      ]) {
        const before = await state(account);
        assert.equal((await patch(account, body)).status, 409);
        assert.deepEqual(await state(account), before);
      }
      assert.equal((await patch(account, { bio: 'Owner profile' })).status, 200);
      evidence.push({
        case: 'ownership protection',
        rejectedChanges: 4,
        status: 409,
        atomicRollback: true
      });
    });

    await t.test(
      'reconciliation failure rolls back account, memberships, fences and revision',
      async () => {
        const source = await organization();
        const destination = await organization();
        const account = await user('admin', { organizationId: source._id });
        await membership(account, source, { role: 'admin' });
        await membership(account, source, { teamId: (await team(source))._id });
        const before = await state(account);
        const original = Membership.collection.updateOne;
        let writes = 0;
        const fault = t.mock.method(Membership.collection, 'updateOne', async function (...args) {
          assert.ok(args[2]?.session?.inTransaction());
          if (++writes === 2) throw new Error('Injected reconciliation persistence failure');
          return original.apply(this, args);
        });
        let result;
        try {
          result = await patch(account, {
            role: 'recruiter',
            organizationId: String(destination._id)
          });
        } finally {
          fault.mock.restore();
        }
        assert.equal(result.status, 500);
        assert.equal(writes, 2);
        assert.deepEqual(await state(account), before);
        assert.equal((await request('/session', account)).status, 200);
        evidence.push({
          case: 'injected reconciliation failure',
          failureAfterMembershipWrite: 1,
          status: 500,
          allWritesRolledBack: true,
          originalSession: 200
        });
      }
    );

    await t.test(
      'create rollback includes destination fence when user persistence fails',
      async () => {
        const org = await organization();
        const before = await Organization.collection.findOne({ _id: org._id });
        const fault = t.mock.method(User, 'create', async () => {
          throw new Error('Injected create failure');
        });
        try {
          assert.equal(
            (
              await request(
                '/api/super-admin/users',
                operator,
                {
                  name: 'Failed create',
                  email: 'failed-create@reconciliation.test',
                  password: 'FixtureOnly!Reconciliation2026',
                  role: 'admin',
                  organizationId: String(org._id)
                },
                'POST'
              )
            ).status,
            500
          );
        } finally {
          fault.mock.restore();
        }
        assert.equal(await User.countDocuments({ email: 'failed-create@reconciliation.test' }), 0);
        assert.deepEqual(await Organization.collection.findOne({ _id: org._id }), before);
        evidence.push({
          case: 'create persistence failure',
          status: 500,
          destinationFenceRolledBack: true,
          partialAccounts: 0
        });
      }
    );

    await t.test(
      'capacity covers creation, moves, role changes, reactivation and concurrent entrants',
      async () => {
        await Settings.updateOne(
          { _id: configuration._id },
          { $set: { 'organization.recruiterLimitPerOrg': 1 } }
        );
        const full = await organization();
        await user('recruiter', { organizationId: full._id });
        const mover = await user();
        const developer = await user('developer', { organizationId: full._id });
        const inactive = await user('recruiter', { organizationId: full._id, isActive: false });
        for (const [account, body, suffix] of [
          [mover, { organizationId: String(full._id) }],
          [developer, { role: 'recruiter' }],
          [inactive, { isActive: true }],
          [inactive, {}, '/toggle-active']
        ]) {
          const before = await state(account);
          assert.equal((await patch(account, body, suffix)).status, 400);
          assert.deepEqual(await state(account), before);
        }
        assert.equal(
          (
            await request(
              '/api/super-admin/users',
              operator,
              {
                name: 'Over capacity',
                email: 'over-capacity@reconciliation.test',
                password: 'FixtureOnly!Reconciliation2026',
                role: 'recruiter',
                organizationId: String(full._id)
              },
              'POST'
            )
          ).status,
          400
        );
        assert.equal(await User.countDocuments({ email: 'over-capacity@reconciliation.test' }), 0);
        const destination = await organization();
        const entrants = await Promise.all([user(), user()]);
        const results = await Promise.all(
          entrants.map((account) => patch(account, { organizationId: String(destination._id) }))
        );
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
        assert.equal(
          await User.countDocuments({
            organizationId: destination._id,
            role: 'recruiter',
            isActive: true
          }),
          1
        );
        await Settings.updateOne(
          { _id: configuration._id },
          { $set: { 'organization.recruiterLimitPerOrg': 100 } }
        );
        evidence.push({
          case: 'capacity',
          rejectedEntryPaths: 5,
          concurrentEntrants: results.map((r) => r.status),
          finalUsage: 1,
          limit: 1
        });
      }
    );

    await t.test(
      'toggle preserves its response contract, membership authority and revision lifecycle',
      async () => {
        const org = await organization();
        const account = await user('recruiter', {
          organizationId: org._id,
          isActive: false,
          sessionRevision: 3
        });
        await membership(account, org, { role: 'manager', status: 'disabled' });
        const before = await rawMemberships(account);
        const activation = await patch(account, {}, '/toggle-active');
        assert.equal(activation.status, 200);
        assert.equal(activation.data.user.organizationId, String(org._id));
        assert.equal((await User.findById(account._id)).sessionRevision, 3);
        assert.deepEqual(await rawMemberships(account), before);
        const token = sign(await User.findById(account._id).lean());
        assert.equal((await patch(account, {}, '/toggle-active')).status, 200);
        assert.equal((await patch(account, {}, '/toggle-active')).status, 200);
        assert.equal((await User.findById(account._id)).sessionRevision, 4);
        assert.equal((await request('/session', token)).status, 401);
        assert.deepEqual(await rawMemberships(account), before);
        evidence.push({
          case: 'toggle compatibility',
          organizationIdShape: 'string',
          activationRevision: 3,
          deactivationRevision: 4,
          reactivationRevision: 4,
          staleJwt: 401,
          membershipsByteIdentical: true
        });
      }
    );

    await t.test(
      'platform recruiter policy is checked inside account admission transactions',
      async () => {
        const org = await organization();
        const account = await user('developer', { organizationId: org._id });
        const before = await state(account);
        await Settings.updateOne(
          { _id: configuration._id },
          { $set: { 'recruiter.enableRecruiterAccess': false } }
        );
        try {
          assert.equal((await patch(account, { role: 'recruiter' })).status, 403);
        } finally {
          await Settings.updateOne(
            { _id: configuration._id },
            { $set: { 'recruiter.enableRecruiterAccess': true } }
          );
        }
        assert.deepEqual(await state(account), before);
        evidence.push({
          case: 'platform recruiter policy',
          status: 403,
          admissionRolledBack: true
        });
      }
    );

    await t.test(
      'team assignment is idempotent, non-elevating and cannot reactivate disabled rows',
      async () => {
        const org = await organization();
        const account = await user('recruiter', { organizationId: org._id });
        const targetTeam = await team(org);
        const results = await Promise.all([
          assign(account, targetTeam),
          assign(account, targetTeam)
        ]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
        const grant = await Membership.findOne({ userId: account._id, teamId: targetTeam._id });
        assert.equal(grant.role, 'member');
        assert.equal(await Membership.countDocuments({ userId: account._id }), 1);
        await Membership.updateOne({ _id: grant._id }, { status: 'disabled' });
        const before = await rawMemberships(account);
        assert.equal((await assign(account, targetTeam)).status, 409);
        assert.deepEqual(await rawMemberships(account), before);
        const otherTeam = await team(org);
        await membership(account, org, { status: 'disabled' });
        assert.equal((await assign(account, otherTeam)).status, 403);
        const foreign = await team(await organization());
        assert.equal((await assign(account, foreign)).status, 404);
        evidence.push({
          case: 'assignment',
          concurrentStatuses: results.map((r) => r.status),
          duplicateRows: 0,
          createdRole: 'member',
          disabledTeam: 409,
          disabledDirect: 403,
          crossTenant: 404
        });
      }
    );

    await t.test(
      'concurrent assignment and organization move leave no old active grants',
      async () => {
        for (let i = 0; i < 4; i++) {
          const source = await organization();
          const destination = await organization();
          const account = await user('recruiter', { organizationId: source._id });
          const targetTeam = await team(source);
          const [assignment, movement] = await Promise.all([
            assign(account, targetTeam),
            patch(account, { organizationId: String(destination._id) })
          ]);
          assert.equal(movement.status, 200);
          assert.ok([201, 404].includes(assignment.status));
          assert.equal(
            await Membership.countDocuments({
              userId: account._id,
              organizationId: source._id,
              status: 'active'
            }),
            0
          );
          evidence.push({
            case: 'assignment versus move',
            assignment: assignment.status,
            movement: movement.status,
            oldActiveGrants: 0
          });
        }
      }
    );

    await t.test(
      'membership revocation committed during reconciliation is observed on transaction retry',
      async () => {
        const org = await organization();
        const account = await user('recruiter', { organizationId: org._id });
        const direct = await membership(account, org, { role: 'manager' });
        const grant = await membership(account, org, {
          teamId: (await team(org))._id,
          role: 'manager'
        });
        const original = Membership.collection.updateOne;
        let injected = false;
        const race = t.mock.method(Membership.collection, 'updateOne', async function (...args) {
          if (!injected && args[2]?.session) {
            injected = true;
            await original.call(this, { _id: direct._id }, { $set: { status: 'disabled' } });
          }
          return original.apply(this, args);
        });
        try {
          assert.equal((await patch(account, { role: 'developer' })).status, 200);
        } finally {
          race.mock.restore();
        }
        assert.equal(injected, true);
        assert.equal((await Membership.findById(direct._id)).status, 'disabled');
        assert.equal((await Membership.findById(grant._id)).status, 'disabled');
        assert.equal((await User.findById(account._id)).sessionRevision, 1);
        evidence.push({
          case: 'concurrent membership revocation',
          transactionRetried: true,
          explicitDisableRetained: true,
          activeTeamsDisabled: true,
          revision: 1
        });
      }
    );

    await t.test(
      'tenant membership promotion and account role change serialize through the shared organization fence',
      async () => {
        const org = await organization();
        const account = await user('recruiter', { organizationId: org._id });
        const direct = await membership(account, org);
        const targetTeam = await team(org);
        const grant = await membership(account, org, { teamId: targetTeam._id });
        const promote = withOrganizationCapacityFence({
          organizationId: org._id,
          mutate: async (session) => {
            await Membership.updateOne({ _id: grant._id }, { role: 'manager' }, { session });
          }
        });
        const [promotion, change] = await Promise.all([
          promote,
          patch(account, { role: 'developer' })
        ]);
        assert.equal(promotion, undefined);
        assert.equal(change.status, 200);
        const persisted = await Membership.findById(grant._id);
        assert.ok(['manager', 'member'].includes(persisted.role));
        assert.equal(persisted.status, 'active');
        assert.equal((await Membership.findById(direct._id)).role, 'member');
        evidence.push({
          case: 'explicit promotion versus account transition',
          status: 200,
          finalRole: persisted.role,
          serialization: 'explicit later promotion allowed; earlier promotion attenuated'
        });
      }
    );

    await t.test(
      'role transitions keep disabled rows disabled and missing direct rows missing',
      async () => {
        for (const from of ['admin', 'recruiter', 'developer']) {
          for (const to of ['admin', 'recruiter', 'developer']) {
            if (from === to) continue;
            for (const status of ['disabled', 'missing']) {
              const org = await organization();
              const account = await user(from, { organizationId: org._id });
              const direct =
                status === 'disabled'
                  ? await membership(account, org, { status, role: 'admin' })
                  : null;
              const disabledTeam = await membership(account, org, {
                teamId: (await team(org))._id,
                role: 'manager',
                status: 'disabled'
              });
              assert.equal((await patch(account, { role: to })).status, 200);
              assert.equal((await Membership.findById(disabledTeam._id)).status, 'disabled');
              assert.equal((await Membership.findById(disabledTeam._id)).role, 'manager');
              if (direct) {
                assert.equal((await Membership.findById(direct._id)).status, 'disabled');
                assert.equal((await Membership.findById(direct._id)).role, 'admin');
              } else
                assert.equal(
                  await Membership.countDocuments({ userId: account._id, teamId: null }),
                  0
                );
            }
          }
        }
        evidence.push({
          case: 'disabled and missing role transitions',
          combinations: 12,
          implicitlyActivatedRows: 0,
          implicitlyCreatedDirectRows: 0
        });
      }
    );

    await t.test(
      'assignment committed after a stale membership read is reconciled on retry',
      async () => {
        const source = await organization();
        const destination = await organization();
        const account = await user('recruiter', { organizationId: source._id });
        const targetTeam = await team(source);
        const original = Organization.collection.updateOne;
        let assignment;
        const race = t.mock.method(Organization.collection, 'updateOne', async function (...args) {
          if (!assignment && args[2]?.session) {
            assignment = { pending: true };
            assignment = await assign(account, targetTeam);
          }
          return original.apply(this, args);
        });
        try {
          assert.equal(
            (await patch(account, { organizationId: String(destination._id) })).status,
            200
          );
        } finally {
          race.mock.restore();
        }
        assert.equal(assignment.status, 201);
        const grant = await Membership.findOne({ userId: account._id, teamId: targetTeam._id });
        assert.equal(grant.status, 'disabled');
        assert.equal((await User.findById(account._id)).sessionRevision, 1);
        evidence.push({
          case: 'assignment after stale membership read',
          assignment: 201,
          transactionRetried: true,
          newObsoleteGrant: 'disabled',
          revision: 1
        });
      }
    );

    await t.test(
      'concurrent ownership changes are revalidated before moving an account',
      async () => {
        const source = await organization();
        const destination = await organization();
        const account = await user('admin', { organizationId: source._id });
        const original = Organization.collection.updateOne;
        let injected = false;
        const race = t.mock.method(Organization.collection, 'updateOne', async function (...args) {
          if (!injected && args[2]?.session) {
            injected = true;
            await original.call(this, { _id: source._id }, { $set: { ownerId: account._id } });
          }
          return original.apply(this, args);
        });
        try {
          assert.equal(
            (await patch(account, { organizationId: String(destination._id) })).status,
            409
          );
        } finally {
          race.mock.restore();
        }
        const after = await User.findById(account._id);
        assert.equal(String(after.organizationId), String(source._id));
        assert.equal(after.sessionRevision, 0);
        assert.equal(
          String((await Organization.findById(source._id)).ownerId),
          String(account._id)
        );
        evidence.push({
          case: 'concurrent ownership change',
          status: 409,
          externallyCommittedOwnerPreserved: true,
          revision: 0
        });
      }
    );

    await t.test(
      'fenced tenant authority mutation cannot authorize itself after an account move',
      async () => {
        const source = await organization();
        const destination = await organization();
        const account = await user('admin', { organizationId: source._id });
        await membership(account, source, { role: 'admin' });
        assert.equal(
          (await patch(account, { organizationId: String(destination._id) })).status,
          200
        );
        await assert.rejects(
          governance.withGovernance(
            { actorId: account._id, organizationId: source._id, sessionRevision: 0 },
            async () => {
              throw new Error('Unauthorized work reached');
            }
          ),
          (error) => error.statusCode === 403
        );
        evidence.push({ case: 'tenant authority after move', staleActorFence: 403 });
      }
    );

    await t.test(
      'suspended/deleted source cleanup and private historical records are preserved',
      async () => {
        const source = await organization();
        const destination = await organization();
        const account = await user('recruiter', { organizationId: source._id });
        await membership(account, source);
        const job = await Job.create({
          organizationId: source._id,
          recruiterId: account._id,
          title: 'Historical private job',
          teamShared: false
        });
        await Application.create({
          _id: 'reconciliation-history',
          organizationId: source._id,
          organizationName: source.name,
          recruiterId: account._id,
          jobId: job._id,
          applicantId: operator._id,
          applicantName: 'Historical candidate',
          jobTitle: job.title,
          resume: { fileName: 'fixture.pdf' },
          resumeBytes: Buffer.from('fixture evidence'),
          consent: { version: 'fixture', submittedAt: new Date() }
        });
        await Invitation.create({
          organizationId: source._id,
          email: account.email,
          invitedBy: operator._id,
          role: 'member',
          token: 'history-fixture-token',
          expiresAt: new Date(Date.now() + 3600000)
        });
        await AuditLog.create({
          actor: operator._id,
          organizationId: source._id,
          action: 'HISTORICAL_FIXTURE',
          method: 'POST',
          route: '/fixture',
          statusCode: 200
        });
        const models = [Job, Application, Invitation, AuditLog];
        const retainedAuditIds = await AuditLog.distinct('_id');
        const snapshot = () =>
          Promise.all(
            models.map((model) =>
              model.collection
                .find(model === AuditLog ? { _id: { $in: retainedAuditIds } } : {})
                .sort({ _id: 1 })
                .toArray()
            )
          );
        const before = await snapshot();
        await Organization.updateOne({ _id: source._id }, { isSuspended: true });
        assert.equal(
          (await patch(account, { organizationId: String(destination._id) })).status,
          200
        );
        assert.deepEqual(await snapshot(), before);
        const deleted = new mongoose.Types.ObjectId();
        const orphan = await user('developer', { organizationId: deleted });
        const row = await membership(orphan, { _id: deleted });
        assert.equal((await patch(orphan, { organizationId: null })).status, 200);
        assert.equal((await Membership.findById(row._id)).status, 'disabled');
        evidence.push({
          case: 'historical preservation',
          collections: ['jobs', 'jobapplications', 'invitations', 'auditlogs'],
          byteIdentical: true,
          suspendedSourceMove: 200,
          deletedSourceRemoval: 200
        });
      }
    );
  }
);
