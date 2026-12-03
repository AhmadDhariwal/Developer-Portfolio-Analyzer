'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');

const root = path.resolve(__dirname, '../../../..');
const dotenv = require(path.join(root, 'backend/node_modules/dotenv'));
dotenv.config = () => ({ parsed: {} });

const priorEnvironment = { ...process.env };
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = 'devinsight-api';
process.env.JWT_AUDIENCE = 'devinsight-web';
process.env.REDIS_URL = '';
process.env.RATE_LIMIT_AUTH_MAX = '500';
process.env.RATE_LIMIT_GLOBAL_MAX = '5000';
for (const key of [
  'MONGO_URI',
  'MONGODB_URI',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'ANTHROPIC_API_KEY',
  'XAI_API_KEY',
  'SENDGRID_API_KEY',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS'
]) {
  process.env[key] = '';
}

const express = require(path.join(root, 'backend/node_modules/express'));
const mongoose = require(path.join(root, 'backend/node_modules/mongoose'));
const bcrypt = require(path.join(root, 'backend/node_modules/bcryptjs'));
const jwt = require(path.join(root, 'backend/node_modules/jsonwebtoken'));

const { startMongo } = require(
  path.join(root, 'backend/src/tests/fixtures/disposableRequestMongo')
);
const User = require(path.join(root, 'backend/src/modules/auth/models/user'));
const Organization = require(path.join(root, 'backend/src/modules/admin/models/organization'));
const Team = require(path.join(root, 'backend/src/modules/admin/models/team'));
const Membership = require(path.join(root, 'backend/src/modules/admin/models/membership'));
const AuditLog = require(path.join(root, 'backend/src/modules/admin/models/auditLog'));
const PlatformSettings = require(
  path.join(root, 'backend/src/modules/super-admin/models/platformSettings')
);
const settingsService = require(
  path.join(root, 'backend/src/modules/super-admin/services/platformSettingsService')
);
const { sign } = require(path.join(root, 'backend/src/modules/auth/utils/authSessionToken'));
const { protect, authorizeRoles, attachOptionalUser, optionalProtect } = require(
  path.join(root, 'backend/src/core/middleware/authmiddleware')
);
const { auditLogMiddleware } = require(
  path.join(root, 'backend/src/core/middleware/auditLogMiddleware')
);

const sortById = (rows) => [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

const stripUpdatedAt = (rows) =>
  sortById(rows).map((row) => {
    const copy = { ...row };
    delete copy.updatedAt;
    return copy;
  });

const normalizeJson = (rows) => JSON.parse(JSON.stringify(sortById(rows)));

test(
  'Independent P1.7B.2A API lifecycle, permissions, revision, and Mongo persistence acceptance',
  { timeout: 180000 },
  async (t) => {
    const mongo = await startMongo({ replicaSet: 'p17b2a1-independent-acceptance' });
    const pendingAudits = new Set();
    const auditErrors = [];
    const originalAuditCreate = AuditLog.create;
    let server;

    const evidence = {
      generatedAt: new Date().toISOString(),
      productionDatabaseUsed: false,
      mongoUriScheme: '127.0.0.1-disposable-replica-set',
      lifecycleCases: [],
      multiCycleCase: null,
      idempotentCase: null,
      sensitiveSingleFieldCases: [],
      combinedSensitiveCase: null,
      profileOnlyAndIdenticalCases: [],
      membershipAndOrganizationPreservation: {},
      legacyRevisionZeroCase: null,
      superAdminBoundaries: {},
      concurrencyCases: [],
      dtoPrivacy: {},
      auditErrorsCount: 0
    };

    t.after(async () => {
      try {
        server?.closeAllConnections?.();
        if (server) await new Promise((resolve) => server.close(resolve));
        await Promise.allSettled([...pendingAudits]);
        evidence.auditErrorsCount = auditErrors.length;
        fs.writeFileSync(
          path.join(__dirname, 'independent-api-evidence.json'),
          JSON.stringify(evidence, null, 2) + '\n'
        );
        assert.deepEqual(auditErrors, []);
      } finally {
        AuditLog.create = originalAuditCreate;
        settingsService.stopSettingsSynchronization();
        await mongoose.disconnect();
        await mongo.stop();
        for (const key of Object.keys(process.env)) {
          if (!(key in priorEnvironment)) delete process.env[key];
        }
        Object.assign(process.env, priorEnvironment);
      }
    });

    await mongoose.connect(mongo.uri);
    for (const Model of [User, Organization, Team, Membership, AuditLog, PlatformSettings]) {
      await Model.init();
    }
    await PlatformSettings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true },
      security: { jwtExpiresIn: '2h' }
    });
    await settingsService.startSettingsSynchronization();

    t.mock.method(AuditLog, 'create', function (...args) {
      const write = originalAuditCreate.apply(this, args);
      pendingAudits.add(write);
      write.then(
        () => pendingAudits.delete(write),
        (err) => {
          pendingAudits.delete(write);
          auditErrors.push(err?.message || String(err));
        }
      );
      return write;
    });

    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.use('/api/auth', require(path.join(root, 'backend/src/modules/auth/auth.routes')));
    app.use(
      '/api/super-admin',
      require(path.join(root, 'backend/src/modules/super-admin/routes/super-admin.routes'))
    );
    app.use(
      '/api/admin',
      require(path.join(root, 'backend/src/modules/admin/routes/admin.routes'))
    );
    app.use(
      '/api/admin-console',
      require(path.join(root, 'backend/src/modules/admin/routes/adminConsole.routes'))
    );
    app.use(
      '/api/recruiter',
      require(path.join(root, 'backend/src/modules/recruiter/routes/recruiter.routes'))
    );
    app.use(
      '/api/recruiter-hub',
      require(path.join(root, 'backend/src/modules/recruiter/routes/hub/recruiterHubRoutes'))
    );
    app.use(
      '/api/dashboard',
      require(path.join(root, 'backend/src/modules/dashboard/dashboard.routes'))
    );
    app.use('/api/profile', require(path.join(root, 'backend/src/modules/profile/profile.routes')));
    app.use(
      '/api/tenant',
      require(path.join(root, 'backend/src/modules/admin/routes/tenant.routes'))
    );
    app.get('/api/optional-auth-probe', attachOptionalUser, (req, res) =>
      res.json({
        authenticated: Boolean(req.user),
        userId: req.user ? String(req.user._id) : null
      })
    );
    app.post(
      '/api/optional-protect-probe',
      (req, _res, next) => {
        req.body = { isTemporary: true };
        next();
      },
      optionalProtect,
      (req, res) =>
        res.json({
          authenticated: Boolean(req.user),
          userId: req.user ? String(req.user._id) : null
        })
    );
    for (const role of ['admin', 'recruiter', 'developer']) {
      app.get('/api/role-bypass-probe/' + role, protect, authorizeRoles(role), (req, res) =>
        res.json({ ok: true, role: req.user.role })
      );
    }

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    const request = async (route, { token, body, method } = {}) => {
      const resolvedMethod = method || (body === undefined ? 'GET' : 'POST');
      const res = await fetch(origin + route, {
        method: resolvedMethod,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: res.status, data };
    };

    const password = 'Independent!Lifecycle2026';
    const passwordHash = await bcrypt.hash(password, 4);
    const makeUser = (name, role, extra = {}) =>
      User.create({
        name,
        email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}.${randomBytes(3).toString('hex')}@lifecycle.test`,
        password: passwordHash,
        providers: ['local'],
        role,
        isVerified: true,
        isActive: true,
        ...extra
      });

    const login = (email, secret = password) =>
      request('/api/auth/login', { body: { email, password: secret }, method: 'POST' });

    const superAdminA = await makeUser('SuperAdmin A', 'super_admin');
    const superAdminB = await makeUser('SuperAdmin B', 'super_admin');
    const superAdminAlias = await makeUser('SuperAdmin Alias', 'super_admin');
    await User.collection.updateOne(
      { _id: superAdminAlias._id },
      { $set: { role: 'super-admin' } }
    );
    const inactiveSuperAdmin = await makeUser('Inactive SuperAdmin', 'super_admin', {
      isActive: false
    });

    const saLogin = await login(superAdminA.email);
    assert.equal(saLogin.status, 200);
    const saToken = saLogin.data.token;
    assert.equal(saLogin.data.sessionRevision, undefined);
    assert.equal(saLogin.data.password, undefined);

    const orgA = await Organization.create({
      name: 'Org Alpha',
      slug: 'org-alpha',
      ownerId: superAdminA._id,
      createdBy: superAdminA._id
    });
    const orgB = await Organization.create({
      name: 'Org Beta',
      slug: 'org-beta',
      ownerId: superAdminA._id,
      createdBy: superAdminA._id
    });
    const controlOrg = await Organization.create({
      name: 'Control Org',
      slug: 'control-org',
      ownerId: superAdminA._id,
      createdBy: superAdminA._id
    });

    const teamA = await Team.create({
      organizationId: orgA._id,
      name: 'Alpha Team',
      slug: 'alpha-team',
      createdBy: superAdminA._id
    });
    const teamB = await Team.create({
      organizationId: orgB._id,
      name: 'Beta Team',
      slug: 'beta-team',
      createdBy: superAdminA._id
    });
    const controlTeam = await Team.create({
      organizationId: controlOrg._id,
      name: 'Control Team',
      slug: 'control-team',
      createdBy: superAdminA._id
    });

    const controlUser = await makeUser('Control Developer', 'developer', {
      organizationId: controlOrg._id
    });
    await Membership.create({
      organizationId: controlOrg._id,
      userId: controlUser._id,
      teamId: null,
      role: 'member',
      status: 'active',
      invitedBy: superAdminA._id
    });
    await Membership.create({
      organizationId: controlOrg._id,
      userId: controlUser._id,
      teamId: controlTeam._id,
      role: 'member',
      status: 'active',
      invitedBy: superAdminA._id
    });

    const affiliationOnlyAdmin = await makeUser('Affiliation Only Admin', 'admin', {
      organizationId: orgA._id
    });
    const disabledDirectAdmin = await makeUser('Disabled Direct Admin', 'admin', {
      organizationId: orgA._id
    });
    await Membership.create({
      organizationId: orgA._id,
      userId: disabledDirectAdmin._id,
      teamId: null,
      role: 'admin',
      status: 'disabled',
      invitedBy: superAdminA._id
    });

    const verifyPermissionsForRole = async (role, token) => {
      const results = {
        adminOverview: (await request('/api/admin/overview', { token })).status,
        adminConsoleOverview: (await request('/api/admin-console/overview', { token })).status,
        recruiterDashboard: (await request('/api/recruiter/dashboard', { token })).status,
        recruiterHubJobs: (await request('/api/recruiter-hub/jobs', { token })).status,
        developerDashboard: (await request('/api/dashboard/summary', { token })).status,
        profileMe: (await request('/api/profile/me', { token })).status,
        superAdminMetrics: (await request('/api/super-admin/metrics', { token })).status
      };
      if (role === 'admin') {
        assert.equal(results.adminOverview, 200);
        assert.equal(results.adminConsoleOverview, 200);
        assert.equal(results.recruiterDashboard, 403);
        assert.equal(results.recruiterHubJobs, 403);
        assert.equal(results.developerDashboard, 200);
        assert.equal(results.profileMe, 200);
        assert.equal(results.superAdminMetrics, 403);
      } else if (role === 'recruiter') {
        assert.equal(results.adminOverview, 403);
        assert.equal(results.adminConsoleOverview, 403);
        assert.equal(results.recruiterDashboard, 200);
        assert.equal(results.recruiterHubJobs, 200);
        assert.equal(results.developerDashboard, 200);
        assert.equal(results.profileMe, 200);
        assert.equal(results.superAdminMetrics, 403);
      } else if (role === 'developer') {
        assert.equal(results.adminOverview, 403);
        assert.equal(results.adminConsoleOverview, 403);
        assert.equal(results.recruiterDashboard, 403);
        assert.equal(results.recruiterHubJobs, 403);
        assert.equal(results.developerDashboard, 200);
        assert.equal(results.profileMe, 200);
        assert.equal(results.superAdminMetrics, 403);
      }
      return results;
    };

    const roleRoutesToCheckWhenDenied = (role) => {
      if (role === 'admin')
        return ['/api/admin/overview', '/api/admin-console/overview', '/api/profile/me'];
      if (role === 'recruiter')
        return ['/api/recruiter/dashboard', '/api/recruiter-hub/jobs', '/api/profile/me'];
      return ['/api/dashboard/summary', '/api/profile/me'];
    };

    // ── 1. Full end-to-end lifecycle across Admin, Recruiter, Developer × (toggle | update) ──
    for (const role of ['admin', 'recruiter', 'developer']) {
      for (const route of ['toggle', 'update']) {
        const useOrg =
          role === 'developer' && route === 'toggle' ? null : route === 'toggle' ? orgA : orgB;
        const useTeam = route === 'toggle' ? teamA : teamB;
        const account = await makeUser(`${role} ${route}`, role, {
          organizationId: useOrg ? useOrg._id : null
        });
        if (useOrg) {
          if (role === 'admin') {
            await Organization.updateOne({ _id: useOrg._id }, { $set: { ownerId: account._id } });
          }
          await Membership.create({
            organizationId: useOrg._id,
            userId: account._id,
            teamId: null,
            role: role === 'admin' ? 'admin' : 'member',
            status: 'active',
            invitedBy: superAdminA._id
          });
          await Membership.create({
            organizationId: useOrg._id,
            userId: account._id,
            teamId: useTeam._id,
            role: role === 'admin' ? 'admin' : 'member',
            status: 'active',
            invitedBy: superAdminA._id
          });
        }

        const initialLogin = await login(account.email);
        assert.equal(initialLogin.status, 200);
        const oldToken = initialLogin.data.token;
        const decodedOld = jwt.decode(oldToken);
        assert.equal(decodedOld.sessionRevision, 0);
        assert.equal(initialLogin.data.sessionRevision, undefined);

        const prePermissions = await verifyPermissionsForRole(role, oldToken);
        assert.equal(
          (await request('/api/optional-auth-probe', { token: oldToken })).data.authenticated,
          true
        );
        assert.equal(
          (await request('/api/optional-protect-probe', { token: oldToken, method: 'POST' }))
            .status,
          200
        );

        const orgsBefore = await Organization.find().lean();
        const membershipsBefore = await Membership.find().lean();

        const mutateActive = (nextActive) =>
          route === 'toggle'
            ? request(`/api/super-admin/users/${account._id}/toggle-active`, {
                token: saToken,
                body: {},
                method: 'PATCH'
              })
            : request(`/api/super-admin/users/${account._id}`, {
                token: saToken,
                body: { isActive: nextActive },
                method: 'PATCH'
              });

        const deactivateRes = await mutateActive(false);
        assert.equal(deactivateRes.status, 200);
        assert.equal(deactivateRes.data.user.isActive, false);
        assert.equal(deactivateRes.data.user.sessionRevision, undefined);

        const inactiveDb = await User.findById(account._id).lean();
        assert.equal(inactiveDb.isActive, false);
        assert.equal(inactiveDb.sessionRevision, 1);

        // Verify Organization & Membership preservation after deactivation
        assert.deepEqual(
          normalizeJson(await Organization.find().lean()),
          normalizeJson(orgsBefore)
        );
        const membershipsAfterDeactivate = await Membership.find().lean();
        if (route === 'toggle' || !useOrg) {
          assert.deepEqual(
            normalizeJson(membershipsAfterDeactivate),
            normalizeJson(membershipsBefore)
          );
        } else {
          assert.deepEqual(
            normalizeJson(stripUpdatedAt(membershipsAfterDeactivate)),
            normalizeJson(stripUpdatedAt(membershipsBefore))
          );
        }

        // Old JWT denied with 401 across protected + optional routes
        const oldWhileInactiveStatuses = {};
        for (const endpoint of roleRoutesToCheckWhenDenied(role)) {
          const r = await request(endpoint, { token: oldToken });
          assert.equal(r.status, 401);
          oldWhileInactiveStatuses[endpoint] = r.status;
        }
        const optAuthInactive = await request('/api/optional-auth-probe', { token: oldToken });
        assert.equal(optAuthInactive.status, 200);
        assert.equal(optAuthInactive.data.authenticated, false);
        const optProtectInactive = await request('/api/optional-protect-probe', {
          token: oldToken,
          method: 'POST'
        });
        assert.equal(optProtectInactive.status, 401);

        // Current-revision JWT while inactive denied with 403
        const currentRevTokenWhileInactive = sign(inactiveDb);
        const currentRevWhileInactiveStatuses = {};
        for (const endpoint of roleRoutesToCheckWhenDenied(role)) {
          const r = await request(endpoint, { token: currentRevTokenWhileInactive });
          assert.equal(r.status, 403);
          currentRevWhileInactiveStatuses[endpoint] = r.status;
        }
        assert.equal(
          (await request('/api/optional-auth-probe', { token: currentRevTokenWhileInactive })).data
            .authenticated,
          false
        );
        assert.equal(
          (
            await request('/api/optional-protect-probe', {
              token: currentRevTokenWhileInactive,
              method: 'POST'
            })
          ).status,
          403
        );

        // Login while inactive denied with 403 (valid password) and 401 (wrong password)
        const inactiveLoginValid = await login(account.email, password);
        assert.equal(inactiveLoginValid.status, 403);
        const inactiveLoginWrong = await login(account.email, 'Wrong!Password2026');
        assert.equal(inactiveLoginWrong.status, 401);

        // Reactivate
        const reactivateRes = await mutateActive(true);
        assert.equal(reactivateRes.status, 200);
        assert.equal(reactivateRes.data.user.isActive, true);
        assert.equal(reactivateRes.data.user.sessionRevision, undefined);

        const reactivatedDb = await User.findById(account._id).lean();
        assert.equal(reactivatedDb.isActive, true);
        assert.equal(reactivatedDb.sessionRevision, 1);

        assert.deepEqual(
          normalizeJson(await Organization.find().lean()),
          normalizeJson(orgsBefore)
        );
        const membershipsAfterReactivate = await Membership.find().lean();
        if (route === 'toggle' || !useOrg) {
          assert.deepEqual(
            normalizeJson(membershipsAfterReactivate),
            normalizeJson(membershipsBefore)
          );
        } else {
          assert.deepEqual(
            normalizeJson(stripUpdatedAt(membershipsAfterReactivate)),
            normalizeJson(stripUpdatedAt(membershipsBefore))
          );
        }

        // Old JWT MUST remain invalid after reactivation
        const oldAfterReactivateStatuses = {};
        for (const endpoint of roleRoutesToCheckWhenDenied(role)) {
          const r = await request(endpoint, { token: oldToken });
          assert.equal(r.status, 401);
          oldAfterReactivateStatuses[endpoint] = r.status;
        }
        assert.equal(
          (await request('/api/optional-auth-probe', { token: oldToken })).data.authenticated,
          false
        );
        assert.equal(
          (await request('/api/optional-protect-probe', { token: oldToken, method: 'POST' }))
            .status,
          401
        );

        // New login succeeds after reactivation & issues sessionRevision: 1
        const freshLogin = await login(account.email);
        assert.equal(freshLogin.status, 200);
        assert.equal(freshLogin.data.sessionRevision, undefined);
        const freshToken = freshLogin.data.token;
        assert.equal(jwt.decode(freshToken).sessionRevision, 1);

        const postPermissions = await verifyPermissionsForRole(role, freshToken);
        assert.equal(
          (await request('/api/optional-auth-probe', { token: freshToken })).data.authenticated,
          true
        );
        assert.equal(
          (await request('/api/optional-protect-probe', { token: freshToken, method: 'POST' }))
            .status,
          200
        );
        // Old JWT STILL invalid after new login
        assert.equal((await request('/api/profile/me', { token: oldToken })).status, 401);
        const detailRead = await request(`/api/super-admin/users/${account._id}`, {
          token: saToken
        });
        assert.equal(detailRead.status, 200);
        assert.equal(detailRead.data.user.isActive, true);
        assert.equal(detailRead.data.user.sessionRevision, undefined);

        evidence.lifecycleCases.push({
          role,
          route,
          initialRevision: 0,
          inactiveRevision: inactiveDb.sessionRevision,
          reactivatedRevision: reactivatedDb.sessionRevision,
          freshTokenRevisionClaim: jwt.decode(freshToken).sessionRevision,
          organizationsExactMatch: true,
          membershipsAuthorityMatch: true,
          membershipsExactIncludingUpdatedAt:
            JSON.stringify(normalizeJson(membershipsAfterReactivate)) ===
            JSON.stringify(normalizeJson(membershipsBefore)),
          prePermissions,
          oldWhileInactiveStatuses,
          currentRevWhileInactiveStatuses,
          inactiveLoginValidStatus: inactiveLoginValid.status,
          inactiveLoginWrongStatus: inactiveLoginWrong.status,
          oldAfterReactivateStatuses,
          freshLoginStatus: freshLogin.status,
          postPermissions
        });
      }
    }

    // ── 2. Multi-cycle deactivation/reactivation + idempotency ──
    {
      const multi = await makeUser('Multi Cycle Developer', 'developer');
      const token0 = (await login(multi.email)).data.token;
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}/toggle-active`, {
            token: saToken,
            body: {},
            method: 'PATCH'
          })
        ).status,
        200
      );
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}/toggle-active`, {
            token: saToken,
            body: {},
            method: 'PATCH'
          })
        ).status,
        200
      );
      const token1 = (await login(multi.email)).data.token;
      assert.equal(jwt.decode(token1).sessionRevision, 1);
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}`, {
            token: saToken,
            body: { isActive: false },
            method: 'PATCH'
          })
        ).status,
        200
      );
      // Idempotent isActive: false when already inactive must NOT increment revision
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}`, {
            token: saToken,
            body: { isActive: false },
            method: 'PATCH'
          })
        ).status,
        200
      );
      const midDb = await User.findById(multi._id).lean();
      assert.equal(midDb.sessionRevision, 2);
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}`, {
            token: saToken,
            body: { isActive: true },
            method: 'PATCH'
          })
        ).status,
        200
      );
      // Idempotent isActive: true when already active must NOT increment revision
      assert.equal(
        (
          await request(`/api/super-admin/users/${multi._id}`, {
            token: saToken,
            body: { isActive: true },
            method: 'PATCH'
          })
        ).status,
        200
      );
      const endDb = await User.findById(multi._id).lean();
      assert.equal(endDb.sessionRevision, 2);
      assert.equal((await request('/api/dashboard/summary', { token: token0 })).status, 401);
      assert.equal((await request('/api/dashboard/summary', { token: token1 })).status, 401);
      const token2 = (await login(multi.email)).data.token;
      assert.equal(jwt.decode(token2).sessionRevision, 2);
      assert.equal((await request('/api/dashboard/summary', { token: token2 })).status, 200);
      evidence.multiCycleCase = {
        finalRevision: endDb.sessionRevision,
        token0Status: 401,
        token1Status: 401,
        token2Status: 200
      };
      evidence.idempotentCase = {
        inactiveIdempotentRevision: midDb.sessionRevision,
        activeIdempotentRevision: endDb.sessionRevision
      };
    }

    // ── 3. Sensitive single-field & combined updates, plus profile-only & identical updates ──
    {
      const subject = await makeUser('Sensitive Subject', 'developer');
      let currentPassword = password;
      const updates = [
        {
          label: 'role',
          body: { role: 'recruiter' },
          verifyEndpoint: '/api/profile/me',
          deniedEndpoint: '/api/recruiter/dashboard'
        },
        {
          label: 'organizationId_assign',
          body: { organizationId: String(orgA._id) },
          verifyEndpoint: '/api/recruiter/dashboard'
        },
        {
          label: 'organizationId_clear',
          body: { organizationId: null },
          verifyEndpoint: '/api/profile/me'
        },
        {
          label: 'email',
          body: { email: 'sensitive.updated@lifecycle.test' },
          verifyEndpoint: '/api/profile/me'
        },
        {
          label: 'password',
          body: { password: 'Sensitive!Password2026' },
          verifyEndpoint: '/api/profile/me'
        }
      ];
      for (const item of updates) {
        const before = await User.findById(subject._id).lean();
        const priorToken = (await login(before.email, currentPassword)).data.token;
        const patchRes = await request(`/api/super-admin/users/${subject._id}`, {
          token: saToken,
          body: item.body,
          method: 'PATCH'
        });
        assert.equal(patchRes.status, 200);
        assert.equal(patchRes.data.user.sessionRevision, undefined);
        const after = await User.findById(subject._id).lean();
        assert.equal(after.sessionRevision, before.sessionRevision + 1);
        assert.equal((await request('/api/profile/me', { token: priorToken })).status, 401);
        if (item.label === 'password') {
          assert.equal((await login(after.email, currentPassword)).status, 401);
          currentPassword = item.body.password;
        }
        const fresh = await login(after.email, currentPassword);
        assert.equal(
          fresh.status,
          200,
          `Unexpected login status ${fresh.status} for ${item.label}: ${JSON.stringify(fresh.data)}`
        );
        assert.equal(jwt.decode(fresh.data.token).sessionRevision, after.sessionRevision);
        assert.equal((await request(item.verifyEndpoint, { token: fresh.data.token })).status, 200);
        if (item.deniedEndpoint) {
          assert.equal(
            (await request(item.deniedEndpoint, { token: fresh.data.token })).status,
            403
          );
        }
        evidence.sensitiveSingleFieldCases.push({
          field: item.label,
          priorRevision: before.sessionRevision,
          newRevision: after.sessionRevision,
          staleJwtStatus: 401,
          freshLoginStatus: fresh.status
        });
      }

      // Combined multiple sensitive changes in a single PATCH must increment ONCE
      const beforeCombined = await User.findById(subject._id).lean();
      const combinedToken = (await login(beforeCombined.email, currentPassword)).data.token;
      const combinedRes = await request(`/api/super-admin/users/${subject._id}`, {
        token: saToken,
        body: {
          isActive: false,
          role: 'admin',
          organizationId: String(orgB._id),
          email: 'combined.updated@lifecycle.test',
          password: 'Combined!Password2026'
        },
        method: 'PATCH'
      });
      assert.equal(combinedRes.status, 200);
      const afterCombined = await User.findById(subject._id).lean();
      assert.equal(afterCombined.sessionRevision, beforeCombined.sessionRevision + 1);
      assert.equal(afterCombined.isActive, false);
      assert.equal(afterCombined.role, 'admin');
      assert.equal((await request('/api/profile/me', { token: combinedToken })).status, 401);
      assert.equal(
        (await login('combined.updated@lifecycle.test', 'Combined!Password2026')).status,
        403
      );
      // Reactivate and verify admin permissions
      assert.equal(
        (
          await request(`/api/super-admin/users/${subject._id}`, {
            token: saToken,
            body: { isActive: true },
            method: 'PATCH'
          })
        ).status,
        200
      );
      const reactivatedCombinedLogin = await login(
        'combined.updated@lifecycle.test',
        'Combined!Password2026'
      );
      assert.equal(reactivatedCombinedLogin.status, 200);
      assert.equal(
        (await request('/api/admin/overview', { token: reactivatedCombinedLogin.data.token }))
          .status,
        200
      );
      assert.equal(
        (await request('/api/recruiter/dashboard', { token: reactivatedCombinedLogin.data.token }))
          .status,
        403
      );
      evidence.combinedSensitiveCase = {
        priorRevision: beforeCombined.sessionRevision,
        afterCombinedRevision: afterCombined.sessionRevision,
        incrementDelta: afterCombined.sessionRevision - beforeCombined.sessionRevision,
        reactivatedAdminOverviewStatus: 200
      };

      // Profile-only & identical authority/status values must NOT increment sessionRevision
      const stableBefore = await User.findById(subject._id).lean();
      const stableToken = reactivatedCombinedLogin.data.token;
      const profileUpdateRes = await request(`/api/super-admin/users/${subject._id}`, {
        token: saToken,
        body: {
          name: 'Updated Display Name',
          bio: 'Updated bio',
          location: 'Lahore',
          jobTitle: 'Principal',
          githubUsername: 'updatedocto',
          careerStack: 'Backend',
          experienceLevel: '5+ years',
          role: stableBefore.role,
          email: `  ${stableBefore.email.toUpperCase()}  `,
          organizationId: String(stableBefore.organizationId),
          isActive: true
        },
        method: 'PATCH'
      });
      assert.equal(profileUpdateRes.status, 200);
      const stableAfter = await User.findById(subject._id).lean();
      assert.equal(stableAfter.sessionRevision, stableBefore.sessionRevision);
      assert.equal((await request('/api/admin/overview', { token: stableToken })).status, 200);
      evidence.profileOnlyAndIdenticalCases.push({
        priorRevision: stableBefore.sessionRevision,
        afterRevision: stableAfter.sessionRevision,
        existingJwtStatusAfterPatch: 200
      });
    }

    // ── 4. Preservation on affiliation-only & disabled-membership accounts + Control Org/User ──
    {
      const orgsSnapshot = await Organization.find().lean();
      const membershipsSnapshot = await Membership.find().lean();
      const disabledToken = (await login(disabledDirectAdmin.email)).data.token;
      // Disabled direct membership already yields 403 on tenant admin routes
      assert.equal((await request('/api/admin/overview', { token: disabledToken })).status, 403);

      // Toggle affiliationOnlyAdmin and disabledDirectAdmin via toggle-active
      for (const special of [affiliationOnlyAdmin, disabledDirectAdmin]) {
        assert.equal(
          (
            await request(`/api/super-admin/users/${special._id}/toggle-active`, {
              token: saToken,
              body: {},
              method: 'PATCH'
            })
          ).status,
          200
        );
        assert.equal(
          (
            await request(`/api/super-admin/users/${special._id}/toggle-active`, {
              token: saToken,
              body: {},
              method: 'PATCH'
            })
          ).status,
          200
        );
      }
      assert.deepEqual(
        normalizeJson(await Organization.find().lean()),
        normalizeJson(orgsSnapshot)
      );
      assert.deepEqual(
        normalizeJson(await Membership.find().lean()),
        normalizeJson(membershipsSnapshot)
      );
      const freshDisabledLogin = await login(disabledDirectAdmin.email);
      assert.equal(freshDisabledLogin.status, 200);
      assert.equal(
        (await request('/api/admin/overview', { token: freshDisabledLogin.data.token })).status,
        403
      );
      evidence.membershipAndOrganizationPreservation = {
        organizationsUnchangedAfterSpecialToggles: true,
        membershipsUnchangedAfterSpecialToggles: true,
        disabledDirectMembershipPreservedAndDeniedAdminOverview: 403,
        controlUserMembershipCount: await Membership.countDocuments({ userId: controlUser._id })
      };
    }

    // ── 5. Legacy revision-zero accounts ──
    {
      const legacy = await makeUser('Legacy Developer', 'developer');
      await User.updateOne({ _id: legacy._id }, { $unset: { sessionRevision: 1, isActive: 1 } });
      const legacyJwt = jwt.sign({ id: String(legacy._id) }, process.env.JWT_SECRET, {
        algorithm: 'HS256',
        issuer: process.env.JWT_ISSUER,
        audience: process.env.JWT_AUDIENCE,
        expiresIn: '10m'
      });
      assert.equal((await request('/api/dashboard/summary', { token: legacyJwt })).status, 200);
      assert.equal(
        (
          await request(`/api/super-admin/users/${legacy._id}/toggle-active`, {
            token: saToken,
            body: {},
            method: 'PATCH'
          })
        ).status,
        200
      );
      const legacyInactive = await User.findById(legacy._id).lean();
      assert.equal(legacyInactive.sessionRevision, 1);
      assert.equal((await request('/api/dashboard/summary', { token: legacyJwt })).status, 401);
      assert.equal(
        (
          await request(`/api/super-admin/users/${legacy._id}/toggle-active`, {
            token: saToken,
            body: {},
            method: 'PATCH'
          })
        ).status,
        200
      );
      assert.equal((await request('/api/dashboard/summary', { token: legacyJwt })).status, 401);
      const legacyFresh = await login(legacy.email);
      assert.equal(legacyFresh.status, 200);
      assert.equal(jwt.decode(legacyFresh.data.token).sessionRevision, 1);
      assert.equal(
        (await request('/api/dashboard/summary', { token: legacyFresh.data.token })).status,
        200
      );
      evidence.legacyRevisionZeroCase = {
        preDeactivationStatus: 200,
        inactiveRevision: legacyInactive.sessionRevision,
        whileInactiveStatus: 401,
        afterReactivationOldJwtStatus: 401,
        freshLoginStatus: 200
      };
    }

    // ── 6. Super Admin permissions, peer protection, inactive Super Admin, and revision bump ──
    {
      const aliasToken = sign(await User.findById(superAdminAlias._id).lean());
      const inactiveSaToken = sign(inactiveSuperAdmin);
      assert.equal((await request('/api/super-admin/metrics', { token: saToken })).status, 200);
      assert.equal((await request('/api/super-admin/metrics', { token: aliasToken })).status, 200);
      assert.equal((await request('/api/admin/overview', { token: saToken })).status, 403);
      assert.equal((await request('/api/recruiter/dashboard', { token: saToken })).status, 403);
      assert.equal((await request('/api/role-bypass-probe/admin', { token: saToken })).status, 200);
      assert.equal(
        (await request('/api/role-bypass-probe/recruiter', { token: saToken })).status,
        200
      );
      assert.equal(
        (await request('/api/role-bypass-probe/developer', { token: saToken })).status,
        200
      );

      // Self & Peer Super Admin protection
      for (const targetSa of [superAdminA, superAdminB, superAdminAlias]) {
        assert.equal(
          (
            await request(`/api/super-admin/users/${targetSa._id}/toggle-active`, {
              token: saToken,
              body: {},
              method: 'PATCH'
            })
          ).status,
          403
        );
        assert.equal(
          (
            await request(`/api/super-admin/users/${targetSa._id}`, {
              token: saToken,
              body: { isActive: false },
              method: 'PATCH'
            })
          ).status,
          403
        );
        assert.equal(
          (
            await request(`/api/super-admin/users/${targetSa._id}`, {
              token: saToken,
              method: 'DELETE'
            })
          ).status,
          403
        );
      }

      // Inactive Super Admin denied everywhere
      assert.equal((await login(inactiveSuperAdmin.email)).status, 403);
      assert.equal(
        (await request('/api/super-admin/metrics', { token: inactiveSaToken })).status,
        403
      );
      assert.equal(
        (await request('/api/dashboard/summary', { token: inactiveSaToken })).status,
        403
      );

      // Super Admin revision bump invalidates old Super Admin token
      const saBToken0 = (await login(superAdminB.email)).data.token;
      await User.updateOne({ _id: superAdminB._id }, { $inc: { sessionRevision: 1 } });
      assert.equal((await request('/api/super-admin/metrics', { token: saBToken0 })).status, 401);
      const saBToken1 = (await login(superAdminB.email)).data.token;
      assert.equal(jwt.decode(saBToken1).sessionRevision, 1);
      assert.equal((await request('/api/super-admin/metrics', { token: saBToken1 })).status, 200);

      evidence.superAdminBoundaries = {
        platformMetricsActiveSuperAdmin: 200,
        platformMetricsAliasSuperAdmin: 200,
        tenantAdminRouteDeniedForSuperAdmin: 403,
        tenantRecruiterRouteDeniedForSuperAdmin: 403,
        authorizeRolesBypassStatus: 200,
        selfAndPeerModificationDenied: 403,
        inactiveSuperAdminLoginStatus: 403,
        inactiveSuperAdminMetricsStatus: 403,
        superAdminStaleRevisionStatus: 401,
        superAdminFreshRevisionStatus: 200
      };
    }

    // ── 7. Concurrency conflict fencing (409) ──
    {
      for (const route of ['toggle', 'update']) {
        const raced = await makeUser(`Raced ${route}`, 'developer');
        const originalFindOneAndUpdate = User.findOneAndUpdate;
        const fence = t.mock.method(User, 'findOneAndUpdate', function (...args) {
          const query = originalFindOneAndUpdate.apply(this, args);
          const originalExec = query.exec.bind(query);
          query.exec = async (...execArgs) => {
            await User.updateOne(
              { _id: raced._id },
              { $set: { role: 'admin' }, $inc: { sessionRevision: 1 } }
            );
            return originalExec(...execArgs);
          };
          return query;
        });
        try {
          const res =
            route === 'toggle'
              ? await request(`/api/super-admin/users/${raced._id}/toggle-active`, {
                  token: saToken,
                  body: {},
                  method: 'PATCH'
                })
              : await request(`/api/super-admin/users/${raced._id}`, {
                  token: saToken,
                  body: { role: 'recruiter' },
                  method: 'PATCH'
                });
          assert.equal(res.status, 409);
          const persisted = await User.findById(raced._id).lean();
          assert.equal(persisted.role, 'admin');
          assert.equal(persisted.isActive, true);
          assert.equal(persisted.sessionRevision, 1);
          evidence.concurrencyCases.push({
            route,
            status: res.status,
            persistedRole: persisted.role,
            persistedActive: persisted.isActive,
            persistedRevision: persisted.sessionRevision
          });
        } finally {
          fence.mock.restore();
        }
      }
    }

    // ── 8. DTO privacy across directories, detail, and profile ──
    {
      const adminList = await request('/api/super-admin/admins', { token: saToken });
      const recruiterList = await request('/api/super-admin/recruiters', { token: saToken });
      const devList = await request('/api/super-admin/developers', { token: saToken });
      const detail = await request(`/api/super-admin/users/${controlUser._id}`, { token: saToken });
      const profileRes = await request('/api/profile/me', {
        token: (await login(controlUser.email)).data.token
      });

      const containsPrivateKeys = (obj) => {
        const raw = JSON.stringify(obj);
        return raw.includes('sessionRevision') || raw.includes('"password"');
      };
      assert.equal(containsPrivateKeys(adminList.data), false);
      assert.equal(containsPrivateKeys(recruiterList.data), false);
      assert.equal(containsPrivateKeys(devList.data), false);
      assert.equal(containsPrivateKeys(detail.data), false);
      assert.equal(containsPrivateKeys(profileRes.data), false);
      evidence.dtoPrivacy = {
        adminsDirectoryLeaks: false,
        recruitersDirectoryLeaks: false,
        developersDirectoryLeaks: false,
        userDetailLeaks: false,
        profileMeLeaks: false
      };
    }
  }
);
