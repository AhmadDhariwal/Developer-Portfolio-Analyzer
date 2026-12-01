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
process.env.RECRUITER_SUMMARY_CACHE_TTL_SECONDS = '0';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = 'devinsight-api';
process.env.JWT_AUDIENCE = 'devinsight-web';

const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

async function main() {
  const mongo = await startMongo({ replicaSet: 'p17b2e1-combined-smoke' });
  let server;
  let settings;
  const pendingMiddlewareWrites = new Set();
  const drainMiddlewareWrites = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    while (pendingMiddlewareWrites.size) {
      const batch = [...pendingMiddlewareWrites];
      await Promise.all(batch);
      for (const p of batch) pendingMiddlewareWrites.delete(p);
    }
  };
  let txAuditHook = null;

  const evidence = {
    executedAt: new Date().toISOString(),
    replicaSet: 'p17b2e1-combined-smoke',
    productionDataUsed: false,
    stages: {},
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
    settings = require('../../../src/modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../../src/modules/auth/utils/authSessionToken');
    const { auditLogMiddleware } = require('../../../src/core/middleware/auditLogMiddleware');

    await Promise.all([
      User.init(),
      Organization.init(),
      Team.init(),
      Membership.init(),
      Invitation.init(),
      AuditLog.init(),
      PlatformSettings.init(),
      Connection.init()
    ]);

    await settings.startSettingsSynchronization();
    await settings.updateSettings({
      organization: { allowOrgCreation: true, maxTeamsPerOrganization: 10, recruiterLimitPerOrg: 5 }
    });

    const origCreate = AuditLog.create;
    AuditLog.create = function wrappedCreate(...args) {
      const hasSession = Boolean(args[1] && args[1].session);
      if (hasSession && txAuditHook) {
        if (txAuditHook.mode === 'fail') {
          txAuditHook.count += 1;
          return Promise.reject(new Error('Injected combined smoke audit failure'));
        }
        if (txAuditHook.mode === 'transient-once' && txAuditHook.count === 0) {
          txAuditHook.count += 1;
          const err = new mongoose.mongo.MongoServerError({
            errmsg: 'Injected combined smoke transient audit conflict',
            code: 112,
            codeName: 'WriteConflict'
          });
          err.addErrorLabel('TransientTransactionError');
          return Promise.reject(err);
        }
      }
      const p = origCreate.apply(this, args);
      if (!hasSession) {
        pendingMiddlewareWrites.add(p);
      }
      return p;
    };

    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.use('/api/auth', require('../../../src/modules/auth/auth.routes'));
    app.use(
      '/api/super-admin',
      require('../../../src/modules/super-admin/routes/super-admin.routes')
    );
    app.use('/api/recruiter', require('../../../src/modules/recruiter/routes/recruiter.routes'));
    app.use(
      '/api/recruiter-hub',
      require('../../../src/modules/recruiter/routes/hub/recruiterHubRoutes')
    );
    app.use('/api/admin', require('../../../src/modules/admin/routes/admin.routes'));
    app.use('/api/audit-logs', require('../../../src/modules/admin/routes/audit.routes'));

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    const http = async (token, urlPath, { method = 'GET', body } = {}) => {
      const res = await fetch(origin + urlPath, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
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
      await drainMiddlewareWrites();
      return { status: res.status, data };
    };

    // Baseline fixtures
    const superAdmin = await User.create({
      name: 'Smoke Super Admin',
      email: 'sa@p17b2e1.test',
      role: 'super_admin',
      providers: ['github'],
      isVerified: true
    });
    const saToken = sign(superAdmin);

    const ownerA = await User.create({
      name: 'Owner Alpha',
      email: 'ownera@p17b2e1.test',
      role: 'admin',
      providers: ['github'],
      isVerified: true
    });
    const orgA = await Organization.create({
      name: 'Smoke Org Alpha',
      slug: 'smoke-org-alpha',
      ownerId: ownerA._id,
      createdBy: ownerA._id
    });
    ownerA.organizationId = orgA._id;
    await ownerA.save();

    const adminPeerA = await User.create({
      name: 'Peer Admin Alpha',
      email: 'peera@p17b2e1.test',
      role: 'admin',
      organizationId: orgA._id,
      providers: ['github'],
      isVerified: true
    });
    await Membership.create([
      { userId: ownerA._id, organizationId: orgA._id, role: 'admin', status: 'active' },
      { userId: adminPeerA._id, organizationId: orgA._id, role: 'admin', status: 'active' }
    ]);

    const orgB = await Organization.create({
      name: 'Smoke Org Beta',
      slug: 'smoke-org-beta',
      ownerId: ownerA._id,
      createdBy: ownerA._id
    });
    const teamA = await Team.create({
      name: 'Smoke Team A',
      slug: 'smoke-team-a',
      organizationId: orgA._id,
      createdBy: ownerA._id
    });
    const teamB = await Team.create({
      name: 'Smoke Team B',
      slug: 'smoke-team-b',
      organizationId: orgB._id,
      createdBy: ownerA._id
    });

    // Stage 1: Account creation + login + deactivation/reactivation session lifecycle (2A + 2D)
    const password = 'SmokePass!2026';
    const recEmail = 'recruiter@p17b2e1.test';
    const created = await http(saToken, '/api/super-admin/users', {
      method: 'POST',
      body: {
        name: 'Smoke Recruiter',
        email: recEmail,
        password,
        role: 'recruiter',
        organizationId: String(orgA._id)
      }
    });
    assert.equal(created.status, 201);
    const recId = created.data.user._id;
    assert.equal(
      await AuditLog.countDocuments({
        action: 'PLATFORM_ACCOUNT_CREATED',
        organizationId: orgA._id,
        'after.target.id': recId
      }),
      1
    );

    const login0 = await http(null, '/api/auth/login', {
      method: 'POST',
      body: { email: recEmail, password }
    });
    assert.equal(login0.status, 200);
    const tokenRev0 = login0.data.token;
    assert.equal((await http(tokenRev0, '/api/recruiter/dashboard')).status, 200);
    assert.equal((await http(tokenRev0, '/api/recruiter-hub/jobs')).status, 200);

    const deact = await http(saToken, `/api/super-admin/users/${recId}/toggle-active`, {
      method: 'PATCH'
    });
    assert.equal(deact.status, 200);
    assert.equal((await http(tokenRev0, '/api/recruiter/dashboard')).status, 401);
    assert.equal(
      (await http(null, '/api/auth/login', { method: 'POST', body: { email: recEmail, password } }))
        .status,
      403
    );

    const react = await http(saToken, `/api/super-admin/users/${recId}/toggle-active`, {
      method: 'PATCH'
    });
    assert.equal(react.status, 200);
    assert.equal((await http(tokenRev0, '/api/recruiter/dashboard')).status, 401);

    const login1 = await http(null, '/api/auth/login', {
      method: 'POST',
      body: { email: recEmail, password }
    });
    assert.equal(login1.status, 200);
    const tokenRev1 = login1.data.token;
    assert.equal((await http(tokenRev1, '/api/recruiter/dashboard')).status, 200);

    evidence.stages.sessionAndCreate = {
      createdStatus: created.status,
      deactivateStatus: deact.status,
      reactivateStatus: react.status,
      oldJwtAfterReactivation: 401,
      freshLoginAfterReactivation: 200
    };

    // Stage 2: Team assignment + Org move + 2B.2 disabled direct bypass block + capacity fence (2B + 2B.2 + 2D)
    const assignA = await http(saToken, `/api/super-admin/recruiters/${recId}/teams`, {
      method: 'POST',
      body: { teamId: String(teamA._id) }
    });
    assert.equal(assignA.status, 201);

    // Seed disabled direct membership + active team membership in orgB before moving recruiter to orgB
    await Membership.create([
      { userId: recId, organizationId: orgB._id, role: 'member', status: 'disabled' },
      {
        userId: recId,
        organizationId: orgB._id,
        teamId: teamB._id,
        role: 'member',
        status: 'active'
      }
    ]);

    const moveB = await http(saToken, `/api/super-admin/users/${recId}`, {
      method: 'PATCH',
      body: { organizationId: String(orgB._id) }
    });
    assert.equal(moveB.status, 200);
    assert.equal((await http(tokenRev1, '/api/recruiter/dashboard')).status, 401);
    assert.equal(
      (await Membership.findOne({ userId: recId, teamId: teamA._id }).lean()).status,
      'disabled'
    );

    const tokenRev2 = (
      await http(null, '/api/auth/login', { method: 'POST', body: { email: recEmail, password } })
    ).data.token;
    const legacyDisabled = await http(tokenRev2, '/api/recruiter/dashboard');
    const hubDisabled = await http(tokenRev2, '/api/recruiter-hub/jobs');
    assert.equal(legacyDisabled.status, 403);
    assert.equal(hubDisabled.status, 403);

    // Capacity fence at limit 1 on orgB
    await settings.updateSettings({ organization: { recruiterLimitPerOrg: 1 } });
    const overCap = await http(saToken, '/api/super-admin/users', {
      method: 'POST',
      body: {
        name: 'Over Limit Recruiter',
        email: 'overcap@p17b2e1.test',
        password,
        role: 'recruiter',
        organizationId: String(orgB._id)
      }
    });
    assert.equal(overCap.status, 400);

    evidence.stages.reconciliationAndAuth = {
      assignStatus: assignA.status,
      moveStatus: moveB.status,
      preMoveJwtStatus: 401,
      sourceTeamDisabled: true,
      disabledDirectLegacyStatus: legacyDisabled.status,
      disabledDirectHubStatus: hubDisabled.status,
      capacityRejectedStatus: overCap.status
    };

    // Stage 3: Ownership & Admin continuity + Deletion rollback + Retry deduplication + Privacy (2C + 2D)
    assert.equal(
      (await http(saToken, `/api/super-admin/users/${ownerA._id}`, { method: 'DELETE' })).status,
      409
    );
    await Membership.deleteOne({ userId: ownerA._id, organizationId: orgA._id, teamId: null });
    assert.equal(
      (await http(saToken, `/api/super-admin/users/${adminPeerA._id}`, { method: 'DELETE' }))
        .status,
      409
    );
    assert.equal(
      (await http(saToken, `/api/super-admin/users/${superAdmin._id}`, { method: 'DELETE' }))
        .status,
      403
    );

    const invite = await Invitation.create({
      organizationId: orgB._id,
      teamId: teamB._id,
      email: recEmail,
      role: 'recruiter',
      token: randomBytes(12).toString('hex'),
      status: 'pending',
      invitedBy: ownerA._id,
      expiresAt: new Date(Date.now() + 86400000)
    });
    await Connection.create({
      userId: recId,
      provider: 'github',
      status: 'connected',
      externalUsername: 'smoke-rec-gh'
    });

    // Inject audit failure -> rollback
    txAuditHook = { mode: 'fail', count: 0 };
    const delFail = await http(saToken, `/api/super-admin/users/${recId}`, { method: 'DELETE' });
    txAuditHook = null;
    assert.equal(delFail.status, 500);
    assert.ok(await User.findById(recId).lean());
    assert.equal((await Invitation.findById(invite._id).lean()).status, 'pending');
    assert.equal(await Connection.countDocuments({ userId: recId }), 1);
    assert.equal(await AuditLog.countDocuments({ action: 'PLATFORM_ACCOUNT_DELETED' }), 0);

    // Inject single TransientTransactionError -> retry commit with 1 audit log
    txAuditHook = { mode: 'transient-once', count: 0 };
    const delOk = await http(saToken, `/api/super-admin/users/${recId}`, { method: 'DELETE' });
    const retriesInjected = txAuditHook.count;
    txAuditHook = null;
    assert.equal(retriesInjected, 1);
    assert.equal(delOk.status, 200);
    assert.equal(await User.findById(recId), null);
    assert.equal(await Membership.countDocuments({ userId: recId }), 0);
    assert.equal((await Invitation.findById(invite._id).lean()).status, 'revoked');
    assert.equal(await Connection.countDocuments({ userId: recId }), 0);
    assert.equal(
      await AuditLog.countDocuments({
        action: 'PLATFORM_ACCOUNT_DELETED',
        organizationId: orgB._id,
        'after.target.id': recId
      }),
      1
    );
    assert.equal((await http(tokenRev2, '/api/recruiter/dashboard')).status, 401);

    // Platform Activity Logs + Tenant privacy boundary
    const actLogs = await http(saToken, '/api/super-admin/activity-logs?limit=50');
    assert.equal(actLogs.status, 200);
    const labels = new Set(actLogs.data.logs.map((l) => l.action));
    for (const expected of [
      'Create account',
      'Change account status',
      'Assign recruiter team',
      'Update account',
      'Delete account'
    ]) {
      assert.ok(labels.has(expected), `Missing platform label ${expected}`);
    }

    const peerToken = sign(adminPeerA);
    const tenantAudit = await http(peerToken, '/api/audit-logs?limit=50');
    assert.equal(tenantAudit.status, 200);
    assert.equal(
      tenantAudit.data.logs.some(
        (l) => l.action.startsWith('PLATFORM_') || String(l.route).startsWith('/api/super-admin')
      ),
      false
    );
    const delAuditDoc = await AuditLog.findOne({ action: 'PLATFORM_ACCOUNT_DELETED' }).lean();
    assert.equal(
      (await http(peerToken, `/api/audit-logs/${delAuditDoc._id}`, { method: 'DELETE' })).status,
      404
    );

    evidence.stages.deletionAuditAndPrivacy = {
      ownerDeleteBlocked: 409,
      soleDirectAdminDeleteBlocked: 409,
      superAdminDeleteBlocked: 403,
      auditFailureRollbackStatus: delFail.status,
      transientRetryInjected: retriesInjected,
      deleteSuccessStatus: delOk.status,
      deleteAuditCount: 1,
      deletedUserJwtStatus: 401,
      platformActivityLabelsVerified: true,
      tenantExcludesPlatform: true,
      tenantArchivePlatformStatus: 404
    };

    assert.equal(pendingMiddlewareWrites.size, 0);
  } finally {
    try {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      await drainMiddlewareWrites();
    } finally {
      if (settings) settings.stopSettingsSynchronization();
      await mongoose.disconnect().catch(() => {});
      evidence.cleanup = await mongo.stop();
      fs.writeFileSync(
        path.join(__dirname, 'combined-smoke-evidence.json'),
        JSON.stringify(evidence, null, 2) + '\n',
        'utf8'
      );
    }
  }

  console.log('COMBINED_LIFECYCLE_SMOKE_PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
