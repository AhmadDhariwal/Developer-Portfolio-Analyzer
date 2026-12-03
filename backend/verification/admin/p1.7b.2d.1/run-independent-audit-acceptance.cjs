'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const dotenv = require('dotenv');

dotenv.config = () => ({ parsed: {} });
process.env.REDIS_URL = '';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = 'devinsight-api';
process.env.JWT_AUDIENCE = 'devinsight-web';

const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

const ALLOWED_STATE_KEYS = new Set([
  'exists',
  'role',
  'isActive',
  'isSuspended',
  'securityChanged',
  'profileChanged',
  'organizationId',
  'membershipId',
  'status'
]);

const EXPECTED_LABELS = {
  'organizations.suspend': 'Suspend organization',
  'organizations.activate': 'Reactivate organization',
  'recruiters.assignTeam': 'Assign recruiter team',
  'recruiters.removeTeam': 'Remove recruiter team',
  'users.create': 'Create account',
  'users.update': 'Update account',
  'users.toggleActive': 'Change account status',
  'users.delete': 'Delete account'
};

function makeTransientError(message = 'Injected transient transaction audit error') {
  const { MongoServerError } = mongoose.mongo;
  const err = new MongoServerError({ errmsg: message, code: 112, codeName: 'WriteConflict' });
  err.addErrorLabel('TransientTransactionError');
  return err;
}

function assertSafeStructuredEvent(log, expected, sensitiveValues = []) {
  assert.ok(log, 'AuditLog document must exist');
  assert.equal(log.action, expected.action);
  assert.equal(log.method, expected.method);
  assert.equal(log.route, expected.route);
  assert.equal(log.statusCode, expected.statusCode);
  assert.equal(String(log.actor), String(expected.actorId));
  assert.equal(
    log.organizationId ? String(log.organizationId) : null,
    expected.organizationId ? String(expected.organizationId) : null
  );
  assert.equal(
    log.teamId ? String(log.teamId) : null,
    expected.teamId ? String(expected.teamId) : null
  );
  assert.equal(log.ipAddress, null, 'Domain structured event must omit ipAddress');
  assert.equal(log.userAgent, null, 'Domain structured event must omit userAgent');
  assert.equal(log.deleted, false);

  for (const side of ['before', 'after']) {
    const env = log[side];
    assert.equal(env?.version, 1, `${side}.version must equal 1`);
    assert.equal(env?.target?.type, expected.targetType);
    assert.equal(String(env?.target?.id), String(expected.targetId));
    if (expected.accountId) {
      assert.equal(String(env?.target?.accountId), String(expected.accountId));
    } else {
      assert.equal(env?.target?.accountId, undefined);
    }
    assert.ok(env?.state && typeof env.state === 'object' && !Array.isArray(env.state));
    for (const key of Object.keys(env.state)) {
      assert.ok(ALLOWED_STATE_KEYS.has(key), `Unexpected state key "${key}" on ${side}.state`);
    }
  }

  const raw = JSON.stringify(log);
  assert.doesNotMatch(
    raw,
    /"(?:email|password|phoneNumber|countryCode|bio|linkedin|website|sessionRevision|governanceAccessRevision|providerMetadata|githubId|googleId|token|authorization)"/i
  );
  for (const secret of sensitiveValues) {
    if (secret) {
      assert.equal(raw.includes(secret), false, `AuditLog must not contain sensitive literal`);
    }
  }
}

async function main() {
  const mongo = await startMongo({ replicaSet: 'p17b2d1-independent-audit' });
  let server;
  let settings;
  const pendingAudits = new Set();
  const auditErrors = [];
  let txAuditHook = null;

  const evidence = {
    executedAt: new Date().toISOString(),
    replicaSet: 'p17b2d1-independent-audit',
    productionDataUsed: false,
    lifecycleOperations: [],
    rollbackChecks: [],
    retryChecks: [],
    denialAndSecurityChecks: {},
    platformActivityLogs: {},
    tenantIsolationChecks: {},
    lifecycleRegressions: {},
    cleanup: null
  };

  try {
    await mongoose.connect(mongo.uri);
    const User = require('../../../src/modules/auth/models/user');
    const Organization = require('../../../src/modules/admin/models/organization');
    const Team = require('../../../src/modules/admin/models/team');
    const Membership = require('../../../src/modules/admin/models/membership');
    const Invitation = require('../../../src/modules/admin/models/invitation');
    const AuditLog = require('../../../src/modules/admin/models/auditLog');
    const PlatformSettings = require('../../../src/modules/super-admin/models/platformSettings');
    const Connection = require('../../../src/modules/integrations/models/integrationConnection');
    const Insight = require('../../../src/modules/integrations/models/integrationInsight');
    const SyncLog = require('../../../src/modules/integrations/models/integrationSyncLog');
    const LinkedProfile = require('../../../src/modules/integrations/models/integrationLinkedProfile');
    settings = require('../../../src/modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../../src/modules/auth/utils/authSessionToken');
    const { protect } = require('../../../src/core/middleware/authmiddleware');
    const { auditLogMiddleware } = require('../../../src/core/middleware/auditLogMiddleware');
    const { lifecycleEvents } = require('../../../src/core/observability/platformAuditEvents');

    await Promise.all([
      User.init(),
      Organization.init(),
      Team.init(),
      Membership.init(),
      Invitation.init(),
      AuditLog.init(),
      PlatformSettings.init(),
      Connection.init(),
      Insight.init(),
      SyncLog.init(),
      LinkedProfile.init()
    ]);

    await settings.startSettingsSynchronization();
    await settings.updateSettings({
      organization: { allowOrgCreation: true, maxTeamsPerOrganization: 10, recruiterLimitPerOrg: 5 }
    });

    const origAuditCreate = AuditLog.create;
    AuditLog.create = function wrappedAuditCreate(...args) {
      const options = args[1];
      const hasSession = Boolean(options && options.session);
      if (hasSession && txAuditHook) {
        if (txAuditHook.mode === 'fail') {
          txAuditHook.count += 1;
          return Promise.reject(new Error('Injected transactional AuditLog.create failure'));
        }
        if (txAuditHook.mode === 'transient-once' && txAuditHook.count === 0) {
          txAuditHook.count += 1;
          return Promise.reject(makeTransientError());
        }
      }
      const p = origAuditCreate.apply(this, args);
      pendingAudits.add(p);
      p.then(
        () => pendingAudits.delete(p),
        (err) => {
          pendingAudits.delete(p);
          if (!hasSession) auditErrors.push(err.message);
        }
      );
      return p;
    };

    const drainAudits = async () => {
      await Promise.allSettled([...pendingAudits]);
    };

    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.get('/api/test-auth/me', protect, (req, res) =>
      res.json({ id: String(req.user._id), role: req.user.role })
    );
    app.use('/api/auth', require('../../../src/modules/auth/auth.routes'));
    app.use(
      '/api/super-admin',
      require('../../../src/modules/super-admin/routes/super-admin.routes')
    );
    app.use('/api/admin', require('../../../src/modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../../src/modules/admin/routes/adminConsole.routes'));
    app.use('/api/audit-logs', require('../../../src/modules/admin/routes/audit.routes'));
    app.use('/api/tenant', require('../../../src/modules/admin/routes/tenant.routes'));

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    const http = async (actorToken, urlPath, { method = 'GET', body, headers = {} } = {}) => {
      const res = await fetch(origin + urlPath, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(actorToken ? { Authorization: `Bearer ${actorToken}` } : {}),
          ...headers
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: res.status, data };
    };

    const expectSingleAudit = async (fn) => {
      await drainAudits();
      const beforeIds = new Set(
        (await AuditLog.find({}).select('_id').lean()).map((d) => String(d._id))
      );
      const result = await fn();
      await drainAudits();
      const afterDocs = await AuditLog.find({}).sort({ _id: 1 }).lean();
      const added = afterDocs.filter((d) => !beforeIds.has(String(d._id)));
      return { result, added };
    };

    // Seed baseline actors and tenants
    const superAdmin = await User.create({
      name: 'Super Admin One',
      email: 'superadmin@p17b2d1.test',
      role: 'super_admin',
      providers: ['github'],
      isVerified: true
    });
    const saToken = sign(superAdmin);

    const ownerA = await User.create({
      name: 'Owner Alpha',
      email: 'ownera@p17b2d1.test',
      role: 'admin',
      providers: ['github'],
      isVerified: true
    });
    const orgA = await Organization.create({
      name: 'Org Alpha',
      slug: 'org-alpha-audit',
      ownerId: ownerA._id,
      createdBy: ownerA._id
    });
    ownerA.organizationId = orgA._id;
    await ownerA.save();

    const ownerB = await User.create({
      name: 'Owner Beta',
      email: 'ownerb@p17b2d1.test',
      role: 'admin',
      providers: ['github'],
      isVerified: true
    });
    const orgB = await Organization.create({
      name: 'Org Beta',
      slug: 'org-beta-audit',
      ownerId: ownerB._id,
      createdBy: ownerB._id
    });
    ownerB.organizationId = orgB._id;
    await ownerB.save();

    const adminPeerA = await User.create({
      name: 'Admin Peer Alpha',
      email: 'adminpeera@p17b2d1.test',
      role: 'admin',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const affiliationAdminA = await User.create({
      name: 'Affiliation Admin Alpha',
      email: 'affadmina@p17b2d1.test',
      role: 'admin',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const teamA1 = await Team.create({
      name: 'Team A1',
      slug: 'team-a1',
      organizationId: orgA._id,
      createdBy: ownerA._id
    });
    const teamA2 = await Team.create({
      name: 'Team A2',
      slug: 'team-a2',
      organizationId: orgA._id,
      createdBy: ownerA._id
    });
    const teamB1 = await Team.create({
      name: 'Team B1',
      slug: 'team-b1',
      organizationId: orgB._id,
      createdBy: ownerB._id
    });

    await Membership.create([
      { userId: ownerA._id, organizationId: orgA._id, role: 'admin', status: 'active' },
      { userId: adminPeerA._id, organizationId: orgA._id, role: 'admin', status: 'active' },
      { userId: ownerB._id, organizationId: orgB._id, role: 'admin', status: 'active' }
    ]);

    const spoofHeaders = {
      'User-Agent': 'SensitiveUA/9.9',
      'X-Forwarded-For': '203.0.113.77',
      'X-Organization-Id': String(orgB._id),
      'X-Team-Id': String(teamB1._id),
      'X-Actor-Id': String(ownerB._id)
    };

    // 1. users.create
    const createdEmail = 'created.rec@p17b2d1.test';
    const createdPass = 'SecretPass!987';
    const createdName = 'Sensitive Created Recruiter';
    const { result: createRes, added: createAudits } = await expectSingleAudit(() =>
      http(saToken, '/api/super-admin/users', {
        method: 'POST',
        headers: spoofHeaders,
        body: {
          name: createdName,
          email: createdEmail,
          password: createdPass,
          role: 'recruiter',
          organizationId: String(orgA._id)
        }
      })
    );
    assert.equal(createRes.status, 201);
    assert.equal(createAudits.length, 1);
    const createdUserId = createRes.data.user._id;
    assertSafeStructuredEvent(
      createAudits[0],
      {
        action: 'PLATFORM_ACCOUNT_CREATED',
        method: 'POST',
        route: '/api/super-admin/users',
        statusCode: 201,
        actorId: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        targetType: 'account',
        targetId: createdUserId
      },
      [createdName, createdEmail, createdPass, 'SensitiveUA', '203.0.113.77']
    );
    assert.deepEqual(createAudits[0].before.state, { exists: false });
    assert.deepEqual(createAudits[0].after.state, {
      exists: true,
      role: 'recruiter',
      isActive: true,
      organizationId: String(orgA._id)
    });
    evidence.lifecycleOperations.push({
      operation: 'users.create',
      status: createRes.status,
      auditCount: createAudits.length,
      action: createAudits[0].action,
      organizationId: String(createAudits[0].organizationId)
    });

    // 2. users.update (profile-only -> security update -> org/role move with 2B reconciliation)
    const tokenBeforeProfile = sign(await User.findById(createdUserId).lean());
    const bioSecret = 'Private recruiter biography line';
    const { result: profRes, added: profAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${createdUserId}`, {
        method: 'PATCH',
        headers: spoofHeaders,
        body: { bio: bioSecret, jobTitle: 'Lead Sourcer' }
      })
    );
    assert.equal(profRes.status, 200);
    assert.equal(profAudits.length, 1);
    assertSafeStructuredEvent(
      profAudits[0],
      {
        action: 'PLATFORM_ACCOUNT_UPDATED',
        method: 'PATCH',
        route: `/api/super-admin/users/${createdUserId}`,
        statusCode: 200,
        actorId: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        targetType: 'account',
        targetId: createdUserId
      },
      [bioSecret, 'Lead Sourcer']
    );
    assert.equal(profAudits[0].after.state.securityChanged, false);
    assert.equal(profAudits[0].after.state.profileChanged, true);
    assert.equal((await http(tokenBeforeProfile, '/api/test-auth/me')).status, 200);

    const newPassword = 'UpdatedSecretPass!456';
    const { result: pwRes, added: pwAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${createdUserId}`, {
        method: 'PATCH',
        body: { password: newPassword }
      })
    );
    assert.equal(pwRes.status, 200);
    assert.equal(pwAudits.length, 1);
    assert.equal(pwAudits[0].after.state.securityChanged, true);
    assert.equal((await http(tokenBeforeProfile, '/api/test-auth/me')).status, 401);

    // Seed memberships before moving createdUser from orgA -> orgB and assigning disabled row
    const activeDirect = await Membership.create({
      userId: createdUserId,
      organizationId: orgA._id,
      role: 'member',
      status: 'active'
    });
    const activeTeamRow = await Membership.create({
      userId: createdUserId,
      organizationId: orgA._id,
      teamId: teamA1._id,
      role: 'member',
      status: 'active'
    });
    const disabledTeamRow = await Membership.create({
      userId: createdUserId,
      organizationId: orgB._id,
      teamId: teamB1._id,
      role: 'member',
      status: 'disabled'
    });
    const { result: moveRes, added: moveAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${createdUserId}`, {
        method: 'PATCH',
        headers: { ...spoofHeaders, 'X-Organization-Id': String(orgA._id) },
        body: { organizationId: String(orgB._id), role: 'recruiter' }
      })
    );
    assert.equal(moveRes.status, 200);
    assert.equal(moveAudits.length, 1);
    assert.equal(String(moveAudits[0].organizationId), String(orgB._id));
    assert.equal(moveAudits[0].before.state.organizationId, String(orgA._id));
    assert.equal(moveAudits[0].after.state.organizationId, String(orgB._id));
    assert.equal((await Membership.findById(activeDirect._id).lean()).status, 'disabled');
    assert.equal((await Membership.findById(activeTeamRow._id).lean()).status, 'disabled');
    assert.equal((await Membership.findById(disabledTeamRow._id).lean()).status, 'disabled');

    // Move back to orgA for subsequent team assignment & toggle tests (using a clean active recruiter)
    const { result: moveNullRes, added: moveNullAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${createdUserId}`, {
        method: 'PATCH',
        body: { organizationId: null, role: 'developer' }
      })
    );
    assert.equal(moveNullRes.status, 200);
    assert.equal(moveNullAudits.length, 1);
    assert.equal(String(moveNullAudits[0].organizationId), String(orgB._id));
    assert.equal(moveNullAudits[0].before.state.organizationId, String(orgB._id));
    assert.equal(moveNullAudits[0].after.state.organizationId, null);
    evidence.lifecycleOperations.push({
      operation: 'users.update',
      status: moveRes.status,
      auditCount: 1,
      profilePreservedSession: true,
      passwordInvalidatedSession: true,
      reconciledOldMemberships: true,
      unaffiliatedRetainedPriorOrgScope: true
    });

    // 3. users.toggleActive (deactivate + reactivate + 2A session lifecycle verification)
    const toggleUser = await User.create({
      name: 'Toggle Recruiter',
      email: 'toggle.rec@p17b2d1.test',
      password: createdPass,
      role: 'recruiter',
      organizationId: orgA._id,
      providers: ['local'],
      isVerified: true
    });
    const preDeactivateJwt = sign(toggleUser);
    assert.equal((await http(preDeactivateJwt, '/api/test-auth/me')).status, 200);

    const { result: deactRes, added: deactAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${toggleUser._id}/toggle-active`, {
        method: 'PATCH',
        headers: spoofHeaders
      })
    );
    assert.equal(deactRes.status, 200);
    assert.equal(deactAudits.length, 1);
    assertSafeStructuredEvent(deactAudits[0], {
      action: 'PLATFORM_ACCOUNT_STATUS_CHANGED',
      method: 'PATCH',
      route: `/api/super-admin/users/${toggleUser._id}/toggle-active`,
      statusCode: 200,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: null,
      targetType: 'account',
      targetId: toggleUser._id
    });
    assert.equal(deactAudits[0].before.state.isActive, true);
    assert.equal(deactAudits[0].after.state.isActive, false);
    assert.equal(deactAudits[0].after.state.securityChanged, true);
    assert.equal((await User.findById(toggleUser._id).lean()).sessionRevision, 1);
    assert.equal((await http(preDeactivateJwt, '/api/test-auth/me')).status, 401);

    const { result: reactRes, added: reactAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${toggleUser._id}/toggle-active`, {
        method: 'PATCH',
        headers: spoofHeaders
      })
    );
    assert.equal(reactRes.status, 200);
    assert.equal(reactAudits.length, 1);
    assert.equal(reactAudits[0].before.state.isActive, false);
    assert.equal(reactAudits[0].after.state.isActive, true);
    assert.equal(reactAudits[0].after.state.securityChanged, false);
    assert.equal((await http(preDeactivateJwt, '/api/test-auth/me')).status, 401);
    const postReactJwt = sign(await User.findById(toggleUser._id).lean());
    assert.equal((await http(postReactJwt, '/api/test-auth/me')).status, 200);
    evidence.lifecycleOperations.push({
      operation: 'users.toggleActive',
      deactivateAuditCount: deactAudits.length,
      reactivateAuditCount: reactAudits.length,
      oldJwtAfterDeactivate: 401,
      oldJwtAfterReactivate: 401,
      newJwtAfterReactivate: 200
    });

    // 4. organizations.suspend & 5. organizations.activate
    const { result: suspRes, added: suspAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/organizations/${orgA._id}/suspend`, {
        method: 'PATCH',
        headers: spoofHeaders
      })
    );
    assert.equal(suspRes.status, 200);
    assert.equal(suspAudits.length, 1);
    assertSafeStructuredEvent(suspAudits[0], {
      action: 'PLATFORM_ORGANIZATION_SUSPENDED',
      method: 'PATCH',
      route: `/api/super-admin/organizations/${orgA._id}/suspend`,
      statusCode: 200,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: null,
      targetType: 'organization',
      targetId: orgA._id
    });
    assert.deepEqual(suspAudits[0].before.state, { isSuspended: false });
    assert.deepEqual(suspAudits[0].after.state, { isSuspended: true });
    evidence.lifecycleOperations.push({
      operation: 'organizations.suspend',
      status: suspRes.status,
      auditCount: suspAudits.length
    });

    const { result: actRes, added: actAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/organizations/${orgA._id}/activate`, {
        method: 'PATCH',
        headers: spoofHeaders
      })
    );
    assert.equal(actRes.status, 200);
    assert.equal(actAudits.length, 1);
    assertSafeStructuredEvent(actAudits[0], {
      action: 'PLATFORM_ORGANIZATION_ACTIVATED',
      method: 'PATCH',
      route: `/api/super-admin/organizations/${orgA._id}/activate`,
      statusCode: 200,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: null,
      targetType: 'organization',
      targetId: orgA._id
    });
    assert.deepEqual(actAudits[0].before.state, { isSuspended: true });
    assert.deepEqual(actAudits[0].after.state, { isSuspended: false });
    evidence.lifecycleOperations.push({
      operation: 'organizations.activate',
      status: actRes.status,
      auditCount: actAudits.length
    });

    // 6. recruiters.assignTeam (new + idempotent repeat) & 7. recruiters.removeTeam
    const { result: assign1Res, added: assign1Audits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/recruiters/${toggleUser._id}/teams`, {
        method: 'POST',
        headers: spoofHeaders,
        body: { teamId: String(teamA1._id) }
      })
    );
    assert.equal(assign1Res.status, 201);
    assert.equal(assign1Audits.length, 1);
    const membershipId = assign1Res.data.membership._id;
    assertSafeStructuredEvent(assign1Audits[0], {
      action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED',
      method: 'POST',
      route: `/api/super-admin/recruiters/${toggleUser._id}/teams`,
      statusCode: 201,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: teamA1._id,
      targetType: 'team_assignment',
      targetId: teamA1._id,
      accountId: toggleUser._id
    });
    assert.deepEqual(assign1Audits[0].before.state, { exists: false });
    assert.deepEqual(assign1Audits[0].after.state, {
      exists: true,
      membershipId: String(membershipId),
      role: 'member',
      status: 'active'
    });

    const { result: assign2Res, added: assign2Audits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/recruiters/${toggleUser._id}/teams`, {
        method: 'POST',
        headers: spoofHeaders,
        body: { teamId: String(teamA1._id) }
      })
    );
    assert.equal(assign2Res.status, 200);
    assert.equal(assign2Audits.length, 1);
    assertSafeStructuredEvent(assign2Audits[0], {
      action: 'PLATFORM_RECRUITER_TEAM_ASSIGNED',
      method: 'POST',
      route: `/api/super-admin/recruiters/${toggleUser._id}/teams`,
      statusCode: 200,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: teamA1._id,
      targetType: 'team_assignment',
      targetId: teamA1._id,
      accountId: toggleUser._id
    });
    assert.deepEqual(assign2Audits[0].before.state, assign2Audits[0].after.state);
    evidence.lifecycleOperations.push({
      operation: 'recruiters.assignTeam',
      initialStatus: assign1Res.status,
      idempotentStatus: assign2Res.status,
      auditCounts: [assign1Audits.length, assign2Audits.length]
    });

    const { result: remRes, added: remAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/recruiters/${toggleUser._id}/teams/${teamA1._id}`, {
        method: 'DELETE',
        headers: spoofHeaders
      })
    );
    assert.equal(remRes.status, 200);
    assert.equal(remAudits.length, 1);
    assertSafeStructuredEvent(remAudits[0], {
      action: 'PLATFORM_RECRUITER_TEAM_REMOVED',
      method: 'DELETE',
      route: `/api/super-admin/recruiters/${toggleUser._id}/teams/${teamA1._id}`,
      statusCode: 200,
      actorId: superAdmin._id,
      organizationId: orgA._id,
      teamId: teamA1._id,
      targetType: 'team_assignment',
      targetId: teamA1._id,
      accountId: toggleUser._id
    });
    assert.deepEqual(remAudits[0].before.state, {
      exists: true,
      membershipId: String(membershipId),
      role: 'member',
      status: 'active'
    });
    assert.deepEqual(remAudits[0].after.state, { exists: false });
    evidence.lifecycleOperations.push({
      operation: 'recruiters.removeTeam',
      status: remRes.status,
      auditCount: remAudits.length
    });

    // 8. users.delete (create user with membership, pending invite, integration artifacts)
    const delUser = await User.create({
      name: 'Delete Target',
      email: 'delete.target@p17b2d1.test',
      role: 'recruiter',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const delUserJwt = sign(delUser);
    await Membership.create({
      userId: delUser._id,
      organizationId: orgA._id,
      teamId: teamA1._id,
      role: 'member',
      status: 'active'
    });
    const pendingInvite = await Invitation.create({
      organizationId: orgA._id,
      teamId: teamA1._id,
      email: delUser.email,
      role: 'recruiter',
      token: randomBytes(16).toString('hex'),
      status: 'pending',
      invitedBy: ownerA._id,
      expiresAt: new Date(Date.now() + 86400000)
    });
    await Connection.create({
      userId: delUser._id,
      provider: 'github',
      status: 'connected',
      externalUsername: 'del-target-gh'
    });
    await Insight.create({
      userId: delUser._id,
      providers: [{ provider: 'github', ownershipVerified: true, profileScore: 80 }]
    });
    await SyncLog.create({ userId: delUser._id, provider: 'github', status: 'success' });
    await LinkedProfile.create({
      userId: delUser._id,
      provider: 'kaggle',
      username: 'del-kaggle-user',
      profileUrl: 'https://kaggle.com/del-kaggle-user'
    });

    const { result: delRes, added: delAudits } = await expectSingleAudit(() =>
      http(saToken, `/api/super-admin/users/${delUser._id}`, {
        method: 'DELETE',
        headers: spoofHeaders
      })
    );
    assert.equal(delRes.status, 200);
    assert.equal(delAudits.length, 1);
    assertSafeStructuredEvent(
      delAudits[0],
      {
        action: 'PLATFORM_ACCOUNT_DELETED',
        method: 'DELETE',
        route: `/api/super-admin/users/${delUser._id}`,
        statusCode: 200,
        actorId: superAdmin._id,
        organizationId: orgA._id,
        teamId: null,
        targetType: 'account',
        targetId: delUser._id
      },
      ['delete.target@p17b2d1.test', 'Delete Target']
    );
    assert.deepEqual(delAudits[0].before.state, {
      exists: true,
      role: 'recruiter',
      isActive: true,
      organizationId: String(orgA._id)
    });
    assert.deepEqual(delAudits[0].after.state, { exists: false });
    assert.equal(await User.findById(delUser._id), null);
    assert.equal(await Membership.countDocuments({ userId: delUser._id }), 0);
    assert.equal((await Invitation.findById(pendingInvite._id).lean()).status, 'revoked');
    assert.equal(await Connection.countDocuments({ userId: delUser._id }), 0);
    assert.equal(await Insight.countDocuments({ userId: delUser._id }), 0);
    assert.equal(await SyncLog.countDocuments({ userId: delUser._id }), 0);
    assert.equal(await LinkedProfile.countDocuments({ userId: delUser._id }), 0);
    assert.equal((await http(delUserJwt, '/api/test-auth/me')).status, 401);
    evidence.lifecycleOperations.push({
      operation: 'users.delete',
      status: delRes.status,
      auditCount: delAudits.length,
      deletedUserGone: true,
      membershipsDeleted: true,
      inviteRevoked: true,
      integrationsCleaned: true
    });

    // C5 & C6: Audit persistence failure rollback + TransientTransactionError retry across ALL 8 lifecycle operations
    const snapshotDb = async () =>
      Promise.all([
        User.collection.find({}).sort({ _id: 1 }).toArray(),
        Organization.collection.find({}).sort({ _id: 1 }).toArray(),
        Team.collection.find({}).sort({ _id: 1 }).toArray(),
        Membership.collection.find({}).sort({ _id: 1 }).toArray(),
        Invitation.collection.find({}).sort({ _id: 1 }).toArray(),
        Connection.collection.find({}).sort({ _id: 1 }).toArray(),
        Insight.collection.find({}).sort({ _id: 1 }).toArray(),
        SyncLog.collection.find({}).sort({ _id: 1 }).toArray(),
        LinkedProfile.collection.find({}).sort({ _id: 1 }).toArray()
      ]);

    const rbUser = await User.create({
      name: 'Rollback Recruiter',
      email: 'rollback.rec@p17b2d1.test',
      role: 'recruiter',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const rbDelUser = await User.create({
      name: 'Rollback Delete Target',
      email: 'rollback.del@p17b2d1.test',
      role: 'recruiter',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    await Membership.create({
      userId: rbDelUser._id,
      organizationId: orgA._id,
      teamId: teamA2._id,
      role: 'member',
      status: 'active'
    });
    await Invitation.create({
      organizationId: orgA._id,
      teamId: teamA2._id,
      email: rbDelUser.email,
      role: 'recruiter',
      token: randomBytes(16).toString('hex'),
      status: 'pending',
      invitedBy: ownerA._id,
      expiresAt: new Date(Date.now() + 86400000)
    });
    await Connection.create({
      userId: rbDelUser._id,
      provider: 'github',
      status: 'connected',
      externalUsername: 'rb-del-gh'
    });
    await Membership.create({
      userId: rbUser._id,
      organizationId: orgA._id,
      teamId: teamA2._id,
      role: 'member',
      status: 'active'
    });

    const rollbackCases = [
      {
        operation: 'organizations.suspend',
        req: () =>
          http(saToken, `/api/super-admin/organizations/${orgA._id}/suspend`, { method: 'PATCH' })
      },
      {
        operation: 'organizations.activate',
        setup: () => Organization.updateOne({ _id: orgA._id }, { $set: { isSuspended: true } }),
        teardown: () => Organization.updateOne({ _id: orgA._id }, { $set: { isSuspended: false } }),
        req: () =>
          http(saToken, `/api/super-admin/organizations/${orgA._id}/activate`, { method: 'PATCH' })
      },
      {
        operation: 'recruiters.assignTeam',
        req: () =>
          http(saToken, `/api/super-admin/recruiters/${rbUser._id}/teams`, {
            method: 'POST',
            body: { teamId: String(teamA1._id) }
          })
      },
      {
        operation: 'recruiters.removeTeam',
        req: () =>
          http(saToken, `/api/super-admin/recruiters/${rbUser._id}/teams/${teamA2._id}`, {
            method: 'DELETE'
          })
      },
      {
        operation: 'users.create',
        req: () =>
          http(saToken, '/api/super-admin/users', {
            method: 'POST',
            body: {
              name: 'Rollback Create User',
              email: 'rb.create@p17b2d1.test',
              password: createdPass,
              role: 'developer'
            }
          })
      },
      {
        operation: 'users.update',
        req: () =>
          http(saToken, `/api/super-admin/users/${rbUser._id}`, {
            method: 'PATCH',
            body: { organizationId: String(orgB._id) }
          })
      },
      {
        operation: 'users.toggleActive',
        req: () =>
          http(saToken, `/api/super-admin/users/${rbUser._id}/toggle-active`, { method: 'PATCH' })
      },
      {
        operation: 'users.delete',
        req: () => http(saToken, `/api/super-admin/users/${rbDelUser._id}`, { method: 'DELETE' })
      }
    ];

    for (const tc of rollbackCases) {
      if (tc.setup) await tc.setup();
      const beforeDb = await snapshotDb();
      const { result, added } = await expectSingleAudit(async () => {
        txAuditHook = { mode: 'fail', count: 0 };
        try {
          return await tc.req();
        } finally {
          txAuditHook = null;
        }
      });
      const afterDb = await snapshotDb();
      assert.equal(result.status, 500, `${tc.operation} must return 500 when audit fails`);
      assert.deepEqual(
        afterDb,
        beforeDb,
        `${tc.operation} must roll back all documents and fences`
      );
      assert.equal(
        added.length,
        1,
        `${tc.operation} failure should record 1 middleware failure log`
      );
      assert.equal(added[0].statusCode, 500);
      assert.equal(added[0].before, null);
      assert.equal(added[0].after, null);
      assert.equal(added[0].organizationId, null);
      assert.equal(added[0].teamId, null);
      assert.equal(added[0].action.startsWith('PLATFORM_'), false);
      if (tc.teardown) await tc.teardown();
      evidence.rollbackChecks.push({
        operation: tc.operation,
        status: result.status,
        domainStateAndFencesRestored: true,
        structuredSuccessEvents: 0,
        middlewareFailureEvents: added.length
      });
    }

    // Retry checks across all 8 operations
    const retryCases = [
      {
        operation: 'organizations.suspend',
        expectedStatus: 200,
        req: () =>
          http(saToken, `/api/super-admin/organizations/${orgA._id}/suspend`, { method: 'PATCH' })
      },
      {
        operation: 'organizations.activate',
        expectedStatus: 200,
        req: () =>
          http(saToken, `/api/super-admin/organizations/${orgA._id}/activate`, { method: 'PATCH' })
      },
      {
        operation: 'recruiters.assignTeam',
        expectedStatus: 201,
        req: () =>
          http(saToken, `/api/super-admin/recruiters/${rbUser._id}/teams`, {
            method: 'POST',
            body: { teamId: String(teamA1._id) }
          })
      },
      {
        operation: 'recruiters.removeTeam',
        expectedStatus: 200,
        req: () =>
          http(saToken, `/api/super-admin/recruiters/${rbUser._id}/teams/${teamA1._id}`, {
            method: 'DELETE'
          })
      },
      {
        operation: 'users.create',
        expectedStatus: 201,
        req: () =>
          http(saToken, '/api/super-admin/users', {
            method: 'POST',
            body: {
              name: 'Retry Create',
              email: 'retry.create@p17b2d1.test',
              password: createdPass,
              role: 'recruiter',
              organizationId: String(orgA._id)
            }
          })
      },
      {
        operation: 'users.update',
        expectedStatus: 200,
        req: () =>
          http(saToken, `/api/super-admin/users/${rbUser._id}`, {
            method: 'PATCH',
            body: { jobTitle: 'Retried Title' }
          })
      },
      {
        operation: 'users.toggleActive',
        expectedStatus: 200,
        req: () =>
          http(saToken, `/api/super-admin/users/${rbUser._id}/toggle-active`, { method: 'PATCH' })
      },
      {
        operation: 'users.delete',
        expectedStatus: 200,
        req: () => http(saToken, `/api/super-admin/users/${rbDelUser._id}`, { method: 'DELETE' })
      }
    ];

    for (const rc of retryCases) {
      let hookCount = 0;
      const { result, added } = await expectSingleAudit(async () => {
        txAuditHook = { mode: 'transient-once', count: 0 };
        try {
          const r = await rc.req();
          hookCount = txAuditHook.count;
          return r;
        } finally {
          txAuditHook = null;
        }
      });
      assert.equal(hookCount, 1, `${rc.operation} transient error must fire once`);
      assert.equal(result.status, rc.expectedStatus, `${rc.operation} retry must commit`);
      assert.equal(added.length, 1, `${rc.operation} retry must commit exactly 1 AuditLog`);
      assert.equal(added[0].action, lifecycleEvents[rc.operation][0]);
      evidence.retryChecks.push({
        operation: rc.operation,
        transientErrorsInjected: hookCount,
        status: result.status,
        committedAuditEvents: added.length
      });
    }

    // Denial + forgery + mid-TX actor revocation checks
    const adminToken = sign(adminPeerA);
    const { result: denyRes, added: denyAudits } = await expectSingleAudit(() =>
      http(adminToken, `/api/super-admin/organizations/${orgA._id}/suspend`, { method: 'PATCH' })
    );
    assert.equal(denyRes.status, 403);
    assert.equal(denyAudits.length, 1);
    assert.equal(denyAudits[0].statusCode, 403);
    assert.equal(denyAudits[0].before, null);
    assert.equal(denyAudits[0].after, null);
    assert.equal(denyAudits[0].organizationId, null);
    assert.equal(denyAudits[0].teamId, null);

    const { result: badBodyRes, added: badBodyAudits } = await expectSingleAudit(() =>
      http(saToken, '/api/super-admin/users', {
        method: 'POST',
        body: {
          name: 'Bad',
          email: 'bad@p17b2d1.test',
          role: 'recruiter',
          actor: String(ownerB._id),
          teamId: String(teamB1._id)
        }
      })
    );
    assert.equal(badBodyRes.status, 400);
    assert.equal(badBodyAudits.length, 1);
    assert.equal(badBodyAudits[0].statusCode, 400);
    assert.equal(badBodyAudits[0].before, null);

    // Mid-transaction actor revocation test using User.collection.updateOne on superAdmin sessionRevision?
    // Wait: during transaction, wait: recordPlatformAudit queries sessionRevision matching context.sessionRevision.
    // Let's bump superAdmin.sessionRevision inside Organization.findById hook or findOneAndUpdate? Even simpler:
    // test calling platformAuditService directly or bump actor sessionRevision right as request enters update?
    // Actually we can call super_admin token with stale actor revision? No, protect() catches stale JWT before controller!
    // What if a concurrent super-admin toggle revokes sessionRevision mid-flight? Using a short mongoose hook on findById/Team/Org won't contaminate production paths;
    // let's wrap Organization.findById once to bump superAdmin.sessionRevision outside the session before recordPlatformAudit runs!
    const tempToggleUser = await User.create({
      name: 'MidTX Target',
      email: 'midtx@p17b2d1.test',
      role: 'recruiter',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const saActorRevoke = await User.create({
      name: 'Revocable Super Admin',
      email: 'revocable.sa@p17b2d1.test',
      role: 'super_admin',
      providers: ['github'],
      isVerified: true
    });
    const revocableToken = sign(saActorRevoke);
    const origFindOneAndUpdate = User.findOneAndUpdate;
    let bumpedMidTx = false;
    User.findOneAndUpdate = function wrappedFindOneAndUpdate(...args) {
      const q = origFindOneAndUpdate.apply(User, args);
      if (!bumpedMidTx) {
        bumpedMidTx = true;
        const origLean = q.lean.bind(q);
        q.lean = async () => {
          const doc = await origLean();
          await User.collection.updateOne(
            { _id: saActorRevoke._id },
            { $inc: { sessionRevision: 1 } }
          );
          return doc;
        };
      }
      return q;
    };
    const beforeMidTxTarget = await User.findById(tempToggleUser._id).lean();
    let midTxRes;
    let midTxAudits;
    try {
      ({ result: midTxRes, added: midTxAudits } = await expectSingleAudit(() =>
        http(revocableToken, `/api/super-admin/users/${tempToggleUser._id}/toggle-active`, {
          method: 'PATCH'
        })
      ));
    } finally {
      User.findOneAndUpdate = origFindOneAndUpdate;
    }
    const afterMidTxTarget = await User.findById(tempToggleUser._id).lean();
    assert.equal(midTxRes.status, 403);
    assert.deepEqual(afterMidTxTarget, beforeMidTxTarget);
    assert.equal(midTxAudits.filter((d) => d.action.startsWith('PLATFORM_')).length, 0);
    evidence.denialAndSecurityChecks = {
      nonSuperAdmin403Audited: true,
      forgedBodyRejected400: true,
      midTxActorRevocationStatus: midTxRes.status,
      midTxTargetRestored: true
    };

    // Settings boundary (PUT /api/super-admin/settings)
    const { result: setRes, added: setAudits } = await expectSingleAudit(() =>
      http(saToken, '/api/super-admin/settings', {
        method: 'PUT',
        body: { general: { platformName: 'DevInsight Verified' } }
      })
    );
    assert.equal(setRes.status, 200);
    assert.equal(setAudits.length, 1);
    assert.equal(setAudits[0].action, 'PUT /api/super-admin/settings');
    assert.equal(setAudits[0].organizationId, null);

    // C8: Platform Activity Logs verification
    const actAll = await http(saToken, '/api/super-admin/activity-logs?limit=100');
    assert.equal(actAll.status, 200);
    const items = actAll.data.logs;
    assert.ok(Array.isArray(items), 'activity-logs response must expose logs array');
    const seenLabels = new Set(items.map((item) => item.action));
    for (const label of [...Object.values(EXPECTED_LABELS), 'Update platform settings']) {
      assert.ok(seenLabels.has(label), `Platform Activity Logs missing label "${label}"`);
    }
    for (const item of items) {
      assert.deepEqual(
        Object.keys(item).sort(),
        ['_id', 'action', 'method', 'statusCode', 'timestamp'].sort()
      );
    }
    const actFail = await http(saToken, '/api/super-admin/activity-logs?limit=100&outcome=failure');
    assert.equal(actFail.status, 200);
    assert.ok(actFail.data.logs.length >= 1);
    assert.ok(actFail.data.logs.every((item) => item.statusCode >= 400));
    const actPatchSuccess = await http(
      saToken,
      '/api/super-admin/activity-logs?limit=100&method=PATCH&outcome=success'
    );
    assert.equal(actPatchSuccess.status, 200);
    assert.ok(
      actPatchSuccess.data.logs.every((item) => item.method === 'PATCH' && item.statusCode < 400)
    );
    evidence.platformActivityLogs = {
      totalItemsFetched: items.length,
      expectedLabelsPresent: [...Object.values(EXPECTED_LABELS), 'Update platform settings'],
      failureFilterCount: actFail.data.logs.length,
      patchSuccessFilterCount: actPatchSuccess.data.logs.length,
      projectionAllowlisted: true
    };

    // C9: Tenant audit authorization, privacy, and non-exclusion
    const tenantCreator = await User.create({
      name: 'Tenant Org Creator',
      email: 'tenant.creator@p17b2d1.test',
      role: 'developer',
      providers: ['github'],
      isVerified: true
    });
    const tenantOrgRes = await http(sign(tenantCreator), '/api/tenant/organizations', {
      method: 'POST',
      body: { name: 'Tenant Visible Org' }
    });
    assert.equal(tenantOrgRes.status, 201);
    await drainAudits();
    // Seed a tenant audit log explicitly in orgA so adminPeerA sees orgA tenant audit vs platform orgA events
    await origAuditCreate.call(AuditLog, {
      actor: ownerA._id,
      organizationId: orgA._id,
      action: 'TENANT_TEAM_CREATED',
      method: 'POST',
      route: '/api/admin-console/teams',
      statusCode: 201,
      timestamp: new Date()
    });

    const tenantAuditGet = await http(adminToken, '/api/audit-logs?limit=100');
    assert.equal(tenantAuditGet.status, 200);
    const tenantLogs = tenantAuditGet.data.logs;
    assert.ok(tenantLogs.some((l) => l.action === 'TENANT_TEAM_CREATED'));
    assert.equal(
      tenantLogs.some(
        (l) => l.action.startsWith('PLATFORM_') || String(l.route).startsWith('/api/super-admin')
      ),
      false,
      'Tenant GET /api/audit-logs must NEVER return platform lifecycle events'
    );

    const teamCategoryGet = await http(adminToken, '/api/audit-logs?limit=100&actionCategory=team');
    assert.equal(teamCategoryGet.status, 200);
    assert.equal(
      teamCategoryGet.data.logs.some((l) => l.action.startsWith('PLATFORM_')),
      false
    );

    // Tenant cannot archive a scoped platform audit log
    const scopedPlatformLogId = suspAudits[0]._id;
    const tenantArchivePlatform = await http(adminToken, `/api/audit-logs/${scopedPlatformLogId}`, {
      method: 'DELETE'
    });
    assert.equal(tenantArchivePlatform.status, 404);
    assert.equal((await AuditLog.findById(scopedPlatformLogId).lean()).deleted, false);

    // Affiliated non-admin roles rejected on /api/audit-logs; unaffiliated personal reader sees 0 platform events
    const activeRec = await User.findById(toggleUser._id).lean();
    const recToken = sign(activeRec);
    const devAffiliated = await User.create({
      name: 'Affiliated Dev',
      email: 'affdev@p17b2d1.test',
      role: 'developer',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    const devUser = await User.findById(createdUserId).lean();
    const devToken = sign(devUser);
    assert.equal((await http(recToken, '/api/audit-logs')).status, 403);
    assert.equal((await http(sign(devAffiliated), '/api/audit-logs')).status, 403);
    const devPersonalAudit = await http(devToken, '/api/audit-logs?limit=100');
    assert.equal(devPersonalAudit.status, 200);
    assert.equal(
      devPersonalAudit.data.logs.some(
        (l) => l.action.startsWith('PLATFORM_') || String(l.route).startsWith('/api/super-admin')
      ),
      false,
      'Personal /api/audit-logs reader must never see platform events'
    );
    assert.equal(
      (await http(devToken, `/api/audit-logs/${scopedPlatformLogId}`, { method: 'DELETE' })).status,
      404
    );

    // Admin overview and console activity exclude scoped platform events
    const adminOverview = await http(adminToken, '/api/admin/overview');
    assert.equal(adminOverview.status, 200);
    const consoleActivity = await http(adminToken, '/api/admin-console/activity');
    assert.equal(consoleActivity.status, 200);
    assert.doesNotMatch(JSON.stringify(adminOverview.data), /PLATFORM_/);
    assert.doesNotMatch(JSON.stringify(consoleActivity.data), /PLATFORM_/);

    // Super Admin can view platform logs via /api/audit-logs with actionCategory filter
    const saAuditGet = await http(saToken, '/api/audit-logs?limit=100&actionCategory=organization');
    assert.equal(saAuditGet.status, 200);
    assert.ok(saAuditGet.data.logs.some((l) => l.action === 'PLATFORM_ORGANIZATION_SUSPENDED'));

    evidence.tenantIsolationChecks = {
      tenantAuditExcludesPlatform: true,
      tenantCategoryFilterExcludesPlatform: true,
      tenantDeletePlatformAuditStatus: tenantArchivePlatform.status,
      recruiterAuditStatus: 403,
      developerAuditStatus: 403,
      adminOverviewExcludesPlatform: true,
      adminConsoleActivityExcludesPlatform: true,
      superAdminAuditIncludesPlatformCategory: true
    };

    // C10: Ownership protection, admin continuity, affiliation-only admin, and recruiter capacity limit
    const ownerDeactRes = await http(
      saToken,
      `/api/super-admin/users/${ownerA._id}/toggle-active`,
      {
        method: 'PATCH'
      }
    );
    assert.equal(ownerDeactRes.status, 409);
    const ownerDelRes = await http(saToken, `/api/super-admin/users/${ownerA._id}`, {
      method: 'DELETE'
    });
    assert.equal(ownerDelRes.status, 409);
    const saSelfDelRes = await http(saToken, `/api/super-admin/users/${superAdmin._id}`, {
      method: 'DELETE'
    });
    assert.equal(saSelfDelRes.status, 403);

    // Sole active direct admin continuity protection
    const soleOrgOwner = await User.create({
      name: 'Sole Owner Inactive Test',
      email: 'soleowner@p17b2d1.test',
      role: 'admin',
      providers: ['github'],
      isVerified: true
    });
    const soleOrg = await Organization.create({
      name: 'Sole Admin Org',
      slug: 'sole-admin-org',
      ownerId: soleOrgOwner._id,
      createdBy: soleOrgOwner._id
    });
    soleOrgOwner.organizationId = soleOrg._id;
    await soleOrgOwner.save();
    const soleDirectAdmin = await User.create({
      name: 'Sole Direct Admin',
      email: 'soledirect@p17b2d1.test',
      role: 'admin',
      organizationId: soleOrg._id,
      providers: ['github'],
      isVerified: true
    });
    await Membership.create({
      userId: soleDirectAdmin._id,
      organizationId: soleOrg._id,
      role: 'admin',
      status: 'active'
    });
    const soleAdminDelRes = await http(saToken, `/api/super-admin/users/${soleDirectAdmin._id}`, {
      method: 'DELETE'
    });
    assert.equal(soleAdminDelRes.status, 409);

    // Affiliation-only Admin legacy overview compatibility preserved
    const affToken = sign(affiliationAdminA);
    assert.equal((await http(affToken, '/api/admin/overview')).status, 200);

    // Recruiter capacity limit enforced via platform createUser
    await settings.updateSettings({ organization: { recruiterLimitPerOrg: 1 } });
    const capOrgOwner = ownerB;
    await User.deleteMany({ organizationId: orgB._id, role: 'recruiter' });
    const firstCap = await http(saToken, '/api/super-admin/users', {
      method: 'POST',
      body: {
        name: 'Cap One',
        email: 'cap1@p17b2d1.test',
        password: createdPass,
        role: 'recruiter',
        organizationId: String(orgB._id)
      }
    });
    assert.equal(firstCap.status, 201);
    const { result: secondCap, added: capFailAudits } = await expectSingleAudit(() =>
      http(saToken, '/api/super-admin/users', {
        method: 'POST',
        body: {
          name: 'Cap Two',
          email: 'cap2@p17b2d1.test',
          password: createdPass,
          role: 'recruiter',
          organizationId: String(orgB._id)
        }
      })
    );
    assert.equal(secondCap.status, 400);
    assert.equal(await User.findOne({ email: 'cap2@p17b2d1.test' }), null);
    assert.equal(capFailAudits.filter((d) => d.action.startsWith('PLATFORM_')).length, 0);

    await drainAudits();
    assert.deepEqual(auditErrors, [], 'No unhandled non-transactional audit errors should occur');

    evidence.lifecycleRegressions = {
      ownerDeactivateBlocked: ownerDeactRes.status,
      ownerDeleteBlocked: ownerDelRes.status,
      superAdminDeleteBlocked: saSelfDelRes.status,
      soleDirectAdminDeleteBlocked: soleAdminDelRes.status,
      affiliationOnlyAdminOverviewStatus: 200,
      recruiterLimitEnforcedStatus: secondCap.status
    };
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await Promise.allSettled([...pendingAudits]);
    if (settings) settings.stopSettingsSynchronization();
    await mongoose.disconnect().catch(() => {});
    evidence.cleanup = await mongo.stop();
    fs.writeFileSync(
      path.join(__dirname, 'independent-audit-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n',
      'utf8'
    );
  }

  console.log('INDEPENDENT_AUDIT_ACCEPTANCE_PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
