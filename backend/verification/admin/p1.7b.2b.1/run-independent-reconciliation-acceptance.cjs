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
const Invitation = require(path.join(root, 'backend/src/modules/admin/models/invitation'));
const AuditLog = require(path.join(root, 'backend/src/modules/admin/models/auditLog'));
const Job = require(path.join(root, 'backend/src/modules/recruiter/models/Job'));
const RecruiterShortlist = require(
  path.join(root, 'backend/src/modules/recruiter/models/RecruiterShortlist')
);
const Application = require(path.join(root, 'backend/src/modules/jobs/models/jobApplication'));
const IntegrationGovernanceState = require(
  path.join(root, 'backend/src/modules/integrations/models/integrationGovernanceState')
);
const PlatformSettings = require(
  path.join(root, 'backend/src/modules/super-admin/models/platformSettings')
);
const settingsService = require(
  path.join(root, 'backend/src/modules/super-admin/services/platformSettingsService')
);
const { withOrganizationCapacityFence } = require(
  path.join(root, 'backend/src/modules/admin/services/teamCapacityService')
);
const governance = require(
  path.join(root, 'backend/src/modules/admin/services/organizationGovernanceService')
);
const { protect } = require(path.join(root, 'backend/src/core/middleware/authmiddleware'));
const { requireOrganizationRole, requireTeamRole } = require(
  path.join(root, 'backend/src/core/middleware/rbacMiddleware')
);
const { auditLogMiddleware } = require(
  path.join(root, 'backend/src/core/middleware/auditLogMiddleware')
);

const normalizeJson = (value) => JSON.parse(JSON.stringify(value));

test(
  'Independent P1.7B.2B membership reconciliation, authorization, concurrency, and rollback acceptance',
  { timeout: 240000 },
  async (t) => {
    const mongo = await startMongo({ replicaSet: 'p17b2b1-independent-reconciliation' });
    const pendingAudits = new Set();
    const auditErrors = [];
    const originalAuditCreate = AuditLog.create;
    let server;

    const evidence = {
      generatedAt: new Date().toISOString(),
      productionDatabaseUsed: false,
      mongoUriScheme: '127.0.0.1-disposable-replica-set',
      organizationMoves: [],
      affiliationRemovals: [],
      roleTransitions: [],
      disabledAndMissingPreservation: [],
      affiliationOnlyAdminCompatibility: {},
      ownershipProtection: {},
      capacityEnforcement: {},
      atomicRollback: {},
      concurrencyCases: [],
      teamAssignmentCases: {},
      privateApplicationIsolation: {},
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
          path.join(__dirname, 'independent-reconciliation-evidence.json'),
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
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Invitation,
      AuditLog,
      Job,
      RecruiterShortlist,
      Application,
      IntegrationGovernanceState,
      PlatformSettings
    ]) {
      await Model.init();
    }

    const globalSettings = await PlatformSettings.create({
      scope: 'global',
      organization: { ...settingsService.DEFAULT_SETTINGS.organization, recruiterLimitPerOrg: 100 },
      recruiter: { ...settingsService.DEFAULT_SETTINGS.recruiter, enableRecruiterAccess: true },
      security: { ...settingsService.DEFAULT_SETTINGS.security, jwtExpiresIn: '2h' }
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
      '/api/tenant',
      require(path.join(root, 'backend/src/modules/admin/routes/tenant.routes'))
    );
    app.use('/api/jobs', require(path.join(root, 'backend/src/modules/jobs/jobRoutes')));
    app.use('/api/profile', require(path.join(root, 'backend/src/modules/profile/profile.routes')));
    app.use(
      '/api/dashboard',
      require(path.join(root, 'backend/src/modules/dashboard/dashboard.routes'))
    );
    app.get(
      '/api/probe/org-member/:organizationId',
      protect,
      requireOrganizationRole('member'),
      (_req, res) => res.json({ ok: true })
    );
    app.get('/api/probe/team-member/:teamId', protect, requireTeamRole('member'), (_req, res) =>
      res.json({ ok: true })
    );
    app.get('/api/probe/team-manager/:teamId', protect, requireTeamRole('manager'), (_req, res) =>
      res.json({ ok: true })
    );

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

    const password = 'Reconcile!Independent2026';
    const passwordHash = await bcrypt.hash(password, 4);
    let seq = 0;

    const makeUser = (role, extra = {}) =>
      User.create({
        name: `User ${++seq}`,
        email: `user.${seq}.${randomBytes(3).toString('hex')}@reconcile.test`,
        password: passwordHash,
        providers: ['local'],
        role,
        isVerified: true,
        isActive: true,
        ...extra
      });

    const login = async (email, secret = password) => {
      const res = await request('/api/auth/login', {
        body: { email, password: secret },
        method: 'POST'
      });
      assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
      return res.data.token;
    };

    const superAdmin = await makeUser('super_admin');
    const saToken = await login(superAdmin.email);

    const makeOrg = (extra = {}) =>
      Organization.create({
        name: `Org ${++seq}`,
        slug: `org-${seq}`,
        ownerId: superAdmin._id,
        createdBy: superAdmin._id,
        ...extra
      });

    const makeTeam = (org, extra = {}) =>
      Team.create({
        name: `Team ${++seq}`,
        slug: `team-${seq}`,
        organizationId: org._id,
        createdBy: superAdmin._id,
        ...extra
      });

    const makeMembership = (user, org, extra = {}) =>
      Membership.create({
        userId: user._id,
        organizationId: org._id,
        teamId: null,
        role: 'member',
        status: 'active',
        invitedBy: superAdmin._id,
        ...extra
      });

    const patchUser = (userId, body, suffix = '') =>
      request(`/api/super-admin/users/${userId}${suffix}`, {
        token: saToken,
        body,
        method: 'PATCH'
      });

    const assignTeam = (recruiterId, teamId) =>
      request(`/api/super-admin/recruiters/${recruiterId}/teams`, {
        token: saToken,
        body: { teamId: String(teamId) },
        method: 'POST'
      });

    const rawState = async (userId) => ({
      user: normalizeJson(await User.collection.findOne({ _id: userId })),
      memberships: normalizeJson(
        await Membership.collection.find({ userId }).sort({ _id: 1 }).toArray()
      )
    });

    // ── 1. Organization Moves (3 roles × 4 destination direct statuses) + Real Auth Outcomes ──
    for (const role of ['admin', 'recruiter', 'developer']) {
      for (const destStatus of ['missing', 'active', 'disabled', 'invited']) {
        const sourceOrg = await makeOrg();
        const destOrg = await makeOrg();
        const foreignOrg = await makeOrg();
        const sourceTeam = await makeTeam(sourceOrg);
        const destValidTeam = await makeTeam(destOrg);
        const destInactiveTeam = await makeTeam(destOrg, { isActive: false });
        const account = await makeUser(role, { organizationId: sourceOrg._id });

        const sourceDirect = await makeMembership(account, sourceOrg, { role: 'admin' });
        const sourceTeamGrant = await makeMembership(account, sourceOrg, {
          teamId: sourceTeam._id,
          role: 'manager'
        });
        const destValidTeamGrant = await makeMembership(account, destOrg, {
          teamId: destValidTeam._id,
          role: 'member'
        });
        const destInactiveTeamGrant = await makeMembership(account, destOrg, {
          teamId: destInactiveTeam._id,
          role: 'member'
        });
        const destMismatchedTeamGrant = await makeMembership(account, destOrg, {
          teamId: sourceTeam._id,
          role: 'member'
        });
        const foreignGrant = await makeMembership(account, foreignOrg, { role: 'admin' });
        const existingDisabledInDest = await makeMembership(account, destOrg, {
          teamId: await makeTeam(destOrg).then((tDoc) => tDoc._id),
          role: 'manager',
          status: 'disabled'
        });
        const destDirect =
          destStatus === 'missing'
            ? null
            : await makeMembership(account, destOrg, {
                status: destStatus,
                role: 'admin'
              });

        const oldToken = await login(account.email);
        const countBefore = await Membership.countDocuments({ userId: account._id });

        const res = await patchUser(account._id, { organizationId: String(destOrg._id) });
        assert.equal(res.status, 200);
        assert.equal(await Membership.countDocuments({ userId: account._id }), countBefore);

        const afterUser = await User.findById(account._id).lean();
        assert.equal(String(afterUser.organizationId), String(destOrg._id));
        assert.equal(afterUser.sessionRevision, 1);

        // Old JWT invalid
        assert.equal((await request('/api/profile/me', { token: oldToken })).status, 401);

        // Obsolete grants disabled
        for (const obsoleteRow of [
          sourceDirect,
          sourceTeamGrant,
          destInactiveTeamGrant,
          destMismatchedTeamGrant,
          foreignGrant
        ]) {
          assert.equal((await Membership.findById(obsoleteRow._id).lean()).status, 'disabled');
        }
        // Previously disabled row preserved as disabled with original role
        const persistedDisabled = await Membership.findById(existingDisabledInDest._id).lean();
        assert.equal(persistedDisabled.status, 'disabled');
        assert.equal(persistedDisabled.role, 'manager');

        // Valid destination team survives only if direct membership is active or missing
        const expectedDestTeamStatus = ['disabled', 'invited'].includes(destStatus)
          ? 'disabled'
          : 'active';
        assert.equal(
          (await Membership.findById(destValidTeamGrant._id).lean()).status,
          expectedDestTeamStatus
        );

        // Direct destination membership preserves status and role (role unchanged)
        if (destDirect) {
          const persistedDirect = await Membership.findById(destDirect._id).lean();
          assert.equal(persistedDirect.status, destStatus);
          assert.equal(persistedDirect.role, 'admin');
        } else {
          assert.equal(
            await Membership.countDocuments({
              userId: account._id,
              organizationId: destOrg._id,
              teamId: null
            }),
            0
          );
        }

        // Fresh login & real authorization verification
        const freshToken = await login(account.email);
        assert.equal(jwt.decode(freshToken).sessionRevision, 1);

        const sourceOrgAccess = (
          await request(`/api/probe/org-member/${sourceOrg._id}`, { token: freshToken })
        ).status;
        const sourceTeamAccess = (
          await request(`/api/probe/team-member/${sourceTeam._id}`, { token: freshToken })
        ).status;
        const foreignOrgAccess = (
          await request(`/api/probe/org-member/${foreignOrg._id}`, { token: freshToken })
        ).status;
        const destTeamAccess = (
          await request(`/api/probe/team-member/${destValidTeam._id}`, { token: freshToken })
        ).status;
        const destOrgMemberStatus = (
          await request(`/api/probe/org-member/${destOrg._id}`, { token: freshToken })
        ).status;
        const adminOverviewStatus = (await request('/api/admin/overview', { token: freshToken }))
          .status;
        const adminGovernanceStatus = (
          await request('/api/admin-console/governance', { token: freshToken })
        ).status;
        const recruiterDashboardStatus = (
          await request('/api/recruiter/dashboard', { token: freshToken })
        ).status;
        const recruiterHubJobsStatus = (
          await request('/api/recruiter-hub/jobs', { token: freshToken })
        ).status;
        const recruiterHubCandidatesStatus = (
          await request('/api/recruiter-hub/candidates', { token: freshToken })
        ).status;
        const recruiterHubAnalyticsStatus = (
          await request('/api/recruiter-hub/analytics', { token: freshToken })
        ).status;
        const recruiterHubCapabilitiesStatus = (
          await request('/api/recruiter-hub/capabilities', { token: freshToken })
        ).status;

        assert.equal(sourceOrgAccess, 403);
        assert.equal(sourceTeamAccess, 403);
        assert.equal(foreignOrgAccess, 403);
        assert.equal(destTeamAccess, expectedDestTeamStatus === 'active' ? 200 : 403);
        assert.equal(destOrgMemberStatus, destStatus === 'active' ? 200 : 403);

        if (role === 'admin') {
          assert.equal(
            adminOverviewStatus,
            ['disabled', 'invited'].includes(destStatus) ? 403 : 200
          );
          assert.equal(adminGovernanceStatus, destStatus === 'active' ? 200 : 403);
          assert.equal(recruiterDashboardStatus, 403);
          assert.equal(recruiterHubJobsStatus, 403);
        } else if (role === 'recruiter') {
          assert.equal(adminOverviewStatus, 403);
          const expectedRecruiterHub = ['disabled', 'invited'].includes(destStatus) ? 403 : 200;
          assert.equal(recruiterHubJobsStatus, expectedRecruiterHub);
          assert.equal(recruiterHubCandidatesStatus, expectedRecruiterHub);
          assert.equal(recruiterHubAnalyticsStatus, expectedRecruiterHub);
          assert.equal(recruiterHubCapabilitiesStatus, expectedRecruiterHub);
        } else {
          assert.equal(adminOverviewStatus, 403);
          assert.equal(recruiterDashboardStatus, 403);
          assert.equal(recruiterHubJobsStatus, 403);
        }

        evidence.organizationMoves.push({
          role,
          destStatus,
          oldJwtStatus: 401,
          sourceOrgAccess,
          sourceTeamAccess,
          foreignOrgAccess,
          destTeamAccess,
          destOrgMemberStatus,
          adminOverviewStatus,
          adminGovernanceStatus,
          recruiterDashboardStatus,
          recruiterHubJobsStatus,
          recruiterHubCandidatesStatus,
          recruiterHubAnalyticsStatus,
          recruiterHubCapabilitiesStatus
        });
      }

      // Affiliation removal
      const org = await makeOrg();
      const rmTeam = await makeTeam(org);
      const rmAccount = await makeUser(role, { organizationId: org._id });
      await makeMembership(rmAccount, org, { role: 'admin' });
      await makeMembership(rmAccount, org, { teamId: rmTeam._id, role: 'manager' });
      const prevToken = await login(rmAccount.email);
      assert.equal((await patchUser(rmAccount._id, { organizationId: null })).status, 200);
      assert.equal((await request('/api/profile/me', { token: prevToken })).status, 401);
      assert.equal(await Membership.countDocuments({ userId: rmAccount._id, status: 'active' }), 0);
      const freshRmToken = await login(rmAccount.email);
      assert.equal(
        (await request(`/api/probe/org-member/${org._id}`, { token: freshRmToken })).status,
        403
      );
      assert.equal(
        (await request(`/api/probe/team-member/${rmTeam._id}`, { token: freshRmToken })).status,
        403
      );
      assert.equal((await request('/api/admin/overview', { token: freshRmToken })).status, 403);
      assert.equal(
        (await request('/api/recruiter/dashboard', { token: freshRmToken })).status,
        403
      );
      evidence.affiliationRemovals.push({
        role,
        activeMembershipsRemaining: 0,
        oldJwtStatus: 401,
        orgAccessAfterRemoval: 403,
        teamAccessAfterRemoval: 403
      });
    }

    // ── 2. All 6 Role Transitions: Elevated Grants Attenuated, Disabled/Missing Preserved ──
    for (const fromRole of ['admin', 'recruiter', 'developer']) {
      for (const toRole of ['admin', 'recruiter', 'developer']) {
        if (fromRole === toRole) continue;
        const org = await makeOrg();
        const activeTeam = await makeTeam(org);
        const disabledTeam = await makeTeam(org);
        const account = await makeUser(fromRole, { organizationId: org._id });
        const direct = await makeMembership(account, org, { role: 'admin', status: 'active' });
        const teamGrant = await makeMembership(account, org, {
          teamId: activeTeam._id,
          role: 'manager',
          status: 'active'
        });
        const disabledRow = await makeMembership(account, org, {
          teamId: disabledTeam._id,
          role: 'manager',
          status: 'disabled'
        });
        const oldToken = await login(account.email);
        const res = await patchUser(account._id, { role: toRole });
        assert.equal(res.status, 200);
        assert.equal((await request('/api/profile/me', { token: oldToken })).status, 401);

        const directAfter = await Membership.findById(direct._id).lean();
        const teamAfter = await Membership.findById(teamGrant._id).lean();
        const disabledAfter = await Membership.findById(disabledRow._id).lean();

        assert.equal(directAfter.role, 'member');
        assert.equal(directAfter.status, 'active');
        assert.equal(teamAfter.role, 'member');
        assert.equal(teamAfter.status, 'active');
        assert.equal(disabledAfter.status, 'disabled');
        assert.equal(disabledAfter.role, 'manager');

        const freshToken = await login(account.email);
        assert.equal(
          (await request(`/api/probe/team-member/${activeTeam._id}`, { token: freshToken })).status,
          200
        );
        assert.equal(
          (await request(`/api/probe/team-manager/${activeTeam._id}`, { token: freshToken }))
            .status,
          403
        );
        assert.equal(
          (await request('/api/admin-console/governance', { token: freshToken })).status,
          403
        );
        if (toRole === 'admin') {
          assert.equal((await request('/api/admin/overview', { token: freshToken })).status, 200);
        } else if (toRole === 'recruiter') {
          assert.equal(
            (await request('/api/recruiter/dashboard', { token: freshToken })).status,
            200
          );
        }

        evidence.roleTransitions.push({
          fromRole,
          toRole,
          directRoleAfter: directAfter.role,
          teamRoleAfter: teamAfter.role,
          disabledRowPreserved:
            disabledAfter.status === 'disabled' && disabledAfter.role === 'manager',
          teamManagerDeniedStatus: 403,
          governanceDeniedStatus: 403
        });

        // Missing direct + disabled direct non-reactivation check
        const org2 = await makeOrg();
        const missingUser = await makeUser(fromRole, { organizationId: org2._id });
        assert.equal((await patchUser(missingUser._id, { role: toRole })).status, 200);
        assert.equal(await Membership.countDocuments({ userId: missingUser._id }), 0);
        evidence.disabledAndMissingPreservation.push({
          fromRole,
          toRole,
          missingDirectSynthesizedCount: 0
        });
      }
    }

    // ── 3. Affiliation-Only Admin Compatibility & Unrelated Update Byte Preservation ──
    {
      const org = await makeOrg();
      const createRes = await request('/api/super-admin/users', {
        token: saToken,
        body: {
          name: 'Affiliation Admin',
          email: `affadmin.${randomBytes(3).toString('hex')}@reconcile.test`,
          password,
          role: 'admin',
          organizationId: String(org._id)
        },
        method: 'POST'
      });
      assert.equal(createRes.status, 201);
      const affAdmin = await User.findById(createRes.data.user._id).lean();
      assert.equal(await Membership.countDocuments({ userId: affAdmin._id }), 0);
      const affToken = await login(affAdmin.email);
      assert.equal((await request('/api/admin/overview', { token: affToken })).status, 200);
      assert.equal(
        (await request('/api/admin-console/governance', { token: affToken })).status,
        403
      );
      assert.equal(
        (await request(`/api/probe/org-member/${org._id}`, { token: affToken })).status,
        403
      );

      // Profile-only edit leaves memberships absent and session valid
      assert.equal(
        (
          await patchUser(affAdmin._id, {
            bio: 'Affiliation admin bio edit',
            role: 'admin',
            organizationId: String(org._id),
            isActive: true
          })
        ).status,
        200
      );
      assert.equal(await Membership.countDocuments({ userId: affAdmin._id }), 0);
      assert.equal((await request('/api/admin/overview', { token: affToken })).status, 200);

      // Unrelated edit on user WITH memberships preserves raw documents byte-for-byte
      const t1 = await makeTeam(org);
      const devWithGrants = await makeUser('developer', { organizationId: org._id });
      await makeMembership(devWithGrants, org, { role: 'manager', status: 'disabled' });
      await makeMembership(devWithGrants, org, {
        teamId: t1._id,
        role: 'manager',
        status: 'active'
      });
      const beforeRaw = await rawState(devWithGrants._id);
      assert.equal((await patchUser(devWithGrants._id, { name: 'Profile Name Only' })).status, 200);
      assert.deepEqual(await rawState(devWithGrants._id), {
        ...beforeRaw,
        user: { ...beforeRaw.user, name: 'Profile Name Only' }
      });

      evidence.affiliationOnlyAdminCompatibility = {
        createdMembershipsCount: 0,
        legacyAdminOverviewStatus: 200,
        governanceDeniedStatus: 403,
        orgMemberDeniedStatus: 403,
        unrelatedUpdatePreservedRawMemberships: true
      };
    }

    // ── 4. Ownership Protection (Single & Multi-Org Owner + Concurrent Ownership) ──
    {
      const owner = await makeUser('admin');
      const orgOwned1 = await makeOrg({ ownerId: owner._id });
      const orgOwned2 = await makeOrg({ ownerId: owner._id });
      const otherOrg = await makeOrg();
      await User.updateOne({ _id: owner._id }, { $set: { organizationId: orgOwned1._id } });
      await makeMembership(owner, orgOwned1, { role: 'admin' });
      const ownerToken = await login(owner.email);

      for (const body of [
        { role: 'recruiter' },
        { role: 'developer' },
        { organizationId: null },
        { organizationId: String(otherOrg._id) },
        { organizationId: String(orgOwned2._id) }
      ]) {
        const snap = await rawState(owner._id);
        const r = await patchUser(owner._id, body);
        assert.equal(r.status, 409);
        assert.deepEqual(await rawState(owner._id), snap);
      }
      assert.equal(
        (await request('/api/admin-console/governance', { token: ownerToken })).status,
        200
      );
      evidence.ownershipProtection = {
        rejectedMutations: 5,
        status: 409,
        statePreserved: true
      };
    }

    // ── 5. Recruiter Capacity Limits & Platform Policy Enforcement ──
    {
      await PlatformSettings.updateOne(
        { _id: globalSettings._id },
        { $set: { 'organization.recruiterLimitPerOrg': 1 } }
      );
      const fullOrg = await makeOrg();
      await makeUser('recruiter', { organizationId: fullOrg._id });
      const outsider = await makeUser('recruiter');
      const orgDev = await makeUser('developer', { organizationId: fullOrg._id });
      const inactiveRec = await makeUser('recruiter', {
        organizationId: fullOrg._id,
        isActive: false
      });
      const inactiveDev = await makeUser('developer', {
        organizationId: fullOrg._id,
        isActive: false
      });

      const rejectedPaths = [];
      for (const [acct, body, suffix] of [
        [outsider, { organizationId: String(fullOrg._id) }, ''],
        [orgDev, { role: 'recruiter' }, ''],
        [inactiveRec, { isActive: true }, ''],
        [inactiveRec, {}, '/toggle-active'],
        [inactiveDev, { role: 'recruiter', isActive: true }, '']
      ]) {
        const before = await rawState(acct._id);
        const res = await patchUser(acct._id, body, suffix);
        assert.equal(res.status, 400);
        assert.deepEqual(await rawState(acct._id), before);
        rejectedPaths.push(res.status);
      }
      const createOverCap = await request('/api/super-admin/users', {
        token: saToken,
        body: {
          name: 'Over Cap',
          email: `overcap.${randomBytes(3).toString('hex')}@reconcile.test`,
          password,
          role: 'recruiter',
          organizationId: String(fullOrg._id)
        },
        method: 'POST'
      });
      assert.equal(createOverCap.status, 400);

      // Concurrent entrants for final 1 slot
      const raceOrg = await makeOrg();
      const entrant1 = await makeUser('recruiter');
      const entrant2 = await makeUser('recruiter');
      const raceResults = await Promise.all([
        patchUser(entrant1._id, { organizationId: String(raceOrg._id) }),
        patchUser(entrant2._id, { organizationId: String(raceOrg._id) })
      ]);
      assert.deepEqual(raceResults.map((r) => r.status).sort(), [200, 400]);
      assert.equal(
        await User.countDocuments({
          organizationId: raceOrg._id,
          role: 'recruiter',
          isActive: true
        }),
        1
      );

      // Platform recruiter policy off blocks entry & rolls back
      await PlatformSettings.updateOne(
        { _id: globalSettings._id },
        { $set: { 'recruiter.enableRecruiterAccess': false } }
      );
      const policyDev = await makeUser('developer', { organizationId: raceOrg._id });
      const beforePolicy = await rawState(policyDev._id);
      assert.equal((await patchUser(policyDev._id, { role: 'recruiter' })).status, 403);
      assert.deepEqual(await rawState(policyDev._id), beforePolicy);

      await PlatformSettings.updateOne(
        { _id: globalSettings._id },
        {
          $set: {
            'organization.recruiterLimitPerOrg': 100,
            'recruiter.enableRecruiterAccess': true
          }
        }
      );

      evidence.capacityEnforcement = {
        rejectedEntryPaths: rejectedPaths.length + 1,
        concurrentStatuses: raceResults.map((r) => r.status).sort(),
        policyDisabledStatus: 403
      };
    }

    // ── 6. Atomic Transaction Rollback on Injected Failure ──
    {
      const src = await makeOrg();
      const dst = await makeOrg();
      const srcTeam = await makeTeam(src);
      const acct = await makeUser('admin', { organizationId: src._id });
      await makeMembership(acct, src, { role: 'admin' });
      await makeMembership(acct, src, { teamId: srcTeam._id, role: 'manager' });
      const tokenBefore = await login(acct.email);
      const beforeUser = normalizeJson(await User.collection.findOne({ _id: acct._id }));
      const beforeMemberships = normalizeJson(
        await Membership.collection.find({ userId: acct._id }).sort({ _id: 1 }).toArray()
      );
      const beforeSrcOrg = normalizeJson(await Organization.collection.findOne({ _id: src._id }));
      const beforeDstOrg = normalizeJson(await Organization.collection.findOne({ _id: dst._id }));
      const beforeTeam = normalizeJson(await Team.collection.findOne({ _id: srcTeam._id }));

      const originalUpdateOne = Membership.collection.updateOne;
      let calls = 0;
      const fault = t.mock.method(Membership.collection, 'updateOne', async function (...args) {
        assert.ok(args[2]?.session?.inTransaction());
        if (++calls === 2) throw new Error('Injected rollback fault');
        return originalUpdateOne.apply(this, args);
      });
      let failRes;
      try {
        failRes = await patchUser(acct._id, {
          role: 'recruiter',
          organizationId: String(dst._id)
        });
      } finally {
        fault.mock.restore();
      }
      assert.equal(failRes.status, 500);
      assert.deepEqual(normalizeJson(await User.collection.findOne({ _id: acct._id })), beforeUser);
      assert.deepEqual(
        normalizeJson(
          await Membership.collection.find({ userId: acct._id }).sort({ _id: 1 }).toArray()
        ),
        beforeMemberships
      );
      assert.deepEqual(
        normalizeJson(await Organization.collection.findOne({ _id: src._id })),
        beforeSrcOrg
      );
      assert.deepEqual(
        normalizeJson(await Organization.collection.findOne({ _id: dst._id })),
        beforeDstOrg
      );
      assert.deepEqual(
        normalizeJson(await Team.collection.findOne({ _id: srcTeam._id })),
        beforeTeam
      );
      assert.equal((await request('/api/admin/overview', { token: tokenBefore })).status, 200);

      evidence.atomicRollback = {
        status: failRes.status,
        userRestored: true,
        membershipsRestored: true,
        organizationsRestored: true,
        teamRestored: true,
        originalTokenStillValid: 200
      };
    }

    // ── 7. Concurrency & Team Assignment Safety ──
    {
      const org = await makeOrg();
      const targetTeam = await makeTeam(org);
      const rec = await makeUser('recruiter', { organizationId: org._id });
      const dupes = await Promise.all([
        assignTeam(rec._id, targetTeam._id),
        assignTeam(rec._id, targetTeam._id)
      ]);
      assert.deepEqual(dupes.map((r) => r.status).sort(), [200, 201]);
      assert.equal(await Membership.countDocuments({ userId: rec._id, teamId: targetTeam._id }), 1);
      const createdGrant = await Membership.findOne({
        userId: rec._id,
        teamId: targetTeam._id
      }).lean();
      assert.equal(createdGrant.role, 'member');

      // Disabled team row never implicitly reactivated
      await Membership.updateOne({ _id: createdGrant._id }, { $set: { status: 'disabled' } });
      assert.equal((await assignTeam(rec._id, targetTeam._id)).status, 409);
      assert.equal((await Membership.findById(createdGrant._id).lean()).status, 'disabled');

      // Concurrent explicit promotion vs role change
      const team2 = await makeTeam(org);
      const promoGrant = await makeMembership(rec, org, { teamId: team2._id, role: 'member' });
      const [promoResult, roleChangeResult] = await Promise.all([
        withOrganizationCapacityFence({
          organizationId: org._id,
          mutate: async (session) => {
            await Membership.updateOne({ _id: promoGrant._id }, { role: 'manager' }, { session });
          }
        }),
        patchUser(rec._id, { role: 'developer' })
      ]);
      assert.equal(promoResult, undefined);
      assert.equal(roleChangeResult.status, 200);
      assert.ok(['member', 'manager'].includes((await Membership.findById(promoGrant._id)).role));

      // Concurrent account edit conflict (409)
      const raced = await makeUser('developer', { organizationId: org._id });
      const originalFindOneAndUpdate = User.findOneAndUpdate;
      let racedOnce = false;
      const conflictHook = t.mock.method(User, 'findOneAndUpdate', function (...args) {
        const q = originalFindOneAndUpdate.apply(this, args);
        if (!racedOnce && String(args[0]?._id) === String(raced._id)) {
          racedOnce = true;
          const origExec = q.exec.bind(q);
          q.exec = async (...execArgs) => {
            await User.updateOne(
              { _id: raced._id },
              { $set: { role: 'admin' }, $inc: { sessionRevision: 1 } }
            );
            return origExec(...execArgs);
          };
        }
        return q;
      });
      let conflictRes;
      try {
        conflictRes = await patchUser(raced._id, { role: 'recruiter' });
      } finally {
        conflictHook.mock.restore();
      }
      assert.equal(conflictRes.status, 409);
      assert.equal((await User.findById(raced._id).lean()).role, 'admin');

      evidence.teamAssignmentCases = {
        concurrentAssignStatuses: dupes.map((r) => r.status).sort(),
        duplicateMemberships: 0,
        disabledTeamRejectedStatus: 409
      };
      evidence.concurrencyCases.push(
        { name: 'concurrent_promotion_vs_role_transition', status: 200 },
        { name: 'concurrent_account_conflict', status: 409 }
      );
    }

    // ── 8. Private Application Ownership & Tenant Isolation After Org Move ──
    {
      const orgA = await makeOrg();
      const orgB = await makeOrg();
      const recMover = await makeUser('recruiter', { organizationId: orgA._id });
      const recPeerInA = await makeUser('recruiter', { organizationId: orgA._id });
      const applicant = await makeUser('developer');
      await makeMembership(recMover, orgA);
      await makeMembership(recPeerInA, orgA);

      const privateJob = await Job.create({
        organizationId: orgA._id,
        recruiterId: recMover._id,
        title: 'Private Application Job',
        teamShared: false
      });
      const { canonicalApplicationId } = require(
        path.join(root, 'backend/src/modules/jobs/services/jobApplicationService')
      );
      const canonicalAppId = canonicalApplicationId(privateJob._id, applicant._id);
      const privateApp = await Application.create({
        _id: canonicalAppId,
        organizationId: orgA._id,
        organizationName: orgA.name,
        recruiterId: recMover._id,
        jobId: privateJob._id,
        applicantId: applicant._id,
        applicantName: applicant.name,
        jobTitle: privateJob.title,
        resume: { fileName: 'private-cv.pdf' },
        resumeBytes: Buffer.from('%PDF-1.4 fixture-private-cv'),
        consent: { version: 'direct-apply-v1', submittedAt: new Date(), sharePortfolio: true }
      });

      const beforeMoverAccess = (
        await request(`/api/recruiter-hub/jobs/${privateJob._id}/applications/${privateApp._id}`, {
          token: await login(recMover.email)
        })
      ).status;
      assert.equal(beforeMoverAccess, 200);

      const beforeJob = normalizeJson(await Job.collection.findOne({ _id: privateJob._id }));
      const beforeApp = normalizeJson(
        await Application.collection.findOne({ _id: privateApp._id })
      );

      // Move recMover to orgB
      assert.equal(
        (await patchUser(recMover._id, { organizationId: String(orgB._id) })).status,
        200
      );
      assert.deepEqual(
        normalizeJson(await Job.collection.findOne({ _id: privateJob._id })),
        beforeJob
      );
      assert.deepEqual(
        normalizeJson(await Application.collection.findOne({ _id: privateApp._id })),
        beforeApp
      );

      const moverFreshToken = await login(recMover.email);
      const peerToken = await login(recPeerInA.email);
      const applicantToken = await login(applicant.email);

      const moverPrivateAccess = (
        await request(`/api/recruiter-hub/jobs/${privateJob._id}/applications/${privateApp._id}`, {
          token: moverFreshToken
        })
      ).status;
      const peerPrivateAccess = (
        await request(`/api/recruiter-hub/jobs/${privateJob._id}/applications/${privateApp._id}`, {
          token: peerToken
        })
      ).status;
      const applicantMyApps = (
        await request('/api/jobs/internal/applications', { token: applicantToken })
      ).status;
      const moverTenantCheck = governance
        .withGovernance(
          { actorId: recMover._id, organizationId: orgA._id, sessionRevision: 0 },
          async () => {
            throw new Error('Unauthorized tenant access reached');
          }
        )
        .then(
          () => 200,
          (err) => err.statusCode || 500
        );

      assert.equal(moverPrivateAccess, 404);
      assert.equal(peerPrivateAccess, 404);
      assert.equal(applicantMyApps, 200);
      assert.equal(await moverTenantCheck, 403);

      evidence.privateApplicationIsolation = {
        jobAndApplicationByteIdentical: true,
        movedRecruiterPrivateAppStatus: moverPrivateAccess,
        peerRecruiterPrivateAppStatus: peerPrivateAccess,
        applicantMyApplicationsStatus: applicantMyApps,
        movedRecruiterOldOrgGovernanceStatus: 403
      };
    }

    // ── 9. DTO Privacy (Never Expose Internal Fences or Passwords) ──
    {
      const org = await makeOrg();
      const targetTeam = await makeTeam(org);
      const probe = await makeUser('recruiter', { organizationId: org._id });
      await makeMembership(probe, org, { role: 'admin' });
      const moved = await patchUser(probe._id, { role: 'developer' });
      const assignProbe = await makeUser('recruiter', { organizationId: org._id });
      const assigned = await assignTeam(assignProbe._id, targetTeam._id);
      const details = await request(`/api/super-admin/users/${probe._id}`, { token: saToken });

      const leaksInternal = (payload) => {
        const s = JSON.stringify(payload);
        return (
          s.includes('governanceAccessRevision') ||
          s.includes('recruiterJobAccessRevision') ||
          s.includes('sessionRevision') ||
          s.includes('"password"')
        );
      };
      assert.equal(leaksInternal(moved.data), false);
      assert.equal(leaksInternal(assigned.data), false);
      assert.equal(leaksInternal(details.data), false);
      evidence.dtoPrivacy = {
        patchResponseClean: true,
        assignResponseClean: true,
        userDetailsResponseClean: true
      };
    }
  }
);
