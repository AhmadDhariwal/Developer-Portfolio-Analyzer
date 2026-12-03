'use strict';

/**
 * P1.6C.3.1 remediation regressions extended from retained P1.6C.3 QA
 * Covers:
 * - Section 3A: Policy 7 (invitationCreation) complete acceptance
 * - Section 3B: P1.6C.1.1 revoked-inviter 4-route security preservation
 * - Section 3C: Policy 8 (managerTeamAdministration) integrated acceptance
 * - Section 4:  Legacy Admin authorization deep investigation
 *
 * Uses ONLY real Express routers, real Mongoose models, real audit middleware,
 * and an isolated disposable MongoDB replica set. Zero external delivery.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { randomBytes } = require('node:crypto');

const root = path.resolve(__dirname, '../../../..');
const backendRequire = createRequire(path.join(root, 'backend/package.json'));

// Isolate runtime environment before requiring any backend modules.
const dotenv = backendRequire('dotenv');
dotenv.config = () => ({ parsed: {} });
process.env.NODE_ENV = 'test';
process.env.REDIS_URL = '';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = 'devinsight-api';
process.env.JWT_AUDIENCE = 'devinsight-web';
for (const key of [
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

const express = backendRequire('express');
const mongoose = backendRequire('mongoose');
const bcrypt = backendRequire('bcryptjs');
const { startMongo } = require(
  path.join(root, 'backend/src/tests/fixtures/disposableRequestMongo')
);

// Install JWT spy BEFORE requiring authcontroller/tenantcontroller so their cached
// reference to authSessionToken.sign goes through the spy, while test headers use originalSign.
const authSessionToken = require(
  path.join(root, 'backend/src/modules/auth/utils/authSessionToken')
);
const originalSign = authSessionToken.sign;
let jwtIssuanceCount = 0;
authSessionToken.sign = function spiedSign(user, expiresIn) {
  jwtIssuanceCount += 1;
  return originalSign(user, expiresIn);
};

const settingsService = require(
  path.join(root, 'backend/src/modules/super-admin/services/platformSettingsService')
);
const { auditLogMiddleware } = require(
  path.join(root, 'backend/src/core/middleware/auditLogMiddleware')
);

const User = require(path.join(root, 'backend/src/modules/auth/models/user'));
const Organization = require(path.join(root, 'backend/src/modules/admin/models/organization'));
const Membership = require(path.join(root, 'backend/src/modules/admin/models/membership'));
const Team = require(path.join(root, 'backend/src/modules/admin/models/team'));
const Invitation = require(path.join(root, 'backend/src/modules/admin/models/invitation'));
const AuditLog = require(path.join(root, 'backend/src/modules/admin/models/auditLog'));
const Job = require(path.join(root, 'backend/src/modules/recruiter/models/Job'));

const emailService = require(path.join(root, 'backend/src/core/messaging/emailService'));
const invitationEmailService = require(
  path.join(root, 'backend/src/core/messaging/invitationEmailService')
);

test(
  'P1.6C.3.1 Admin security, compatibility, Policies 7/8 and invitation regressions',
  { timeout: 180000 },
  async (t) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-qa-backend-p16c3-'));
    const mongo = await startMongo({
      replicaSet: 'qa-backend-p16c3',
      temporaryRoot: tmpRoot,
      readinessAttempts: 240
    });

    let server;
    const pendingAudits = new Set();
    const auditWriteErrors = [];
    const emailAttempts = [];
    const origAuditCreate = AuditLog.create;
    const origSendRecruiter = emailService.sendRecruiterInvitationEmail;
    const origSendInvite = invitationEmailService.sendInvitationEmail;

    const evidence = {
      executedAt: new Date().toISOString(),
      policy7: {},
      p16c11Preservation: {},
      policy8: {},
      legacyAdminAuthorization: {},
      telemetry: {}
    };

    t.after(async () => {
      try {
        if (server) {
          server.closeAllConnections?.();
          await new Promise((resolve) => server.close(resolve));
        }
        await Promise.allSettled([...pendingAudits]);
      } finally {
        AuditLog.create = origAuditCreate;
        emailService.sendRecruiterInvitationEmail = origSendRecruiter;
        invitationEmailService.sendInvitationEmail = origSendInvite;
        authSessionToken.sign = originalSign;
        settingsService.stopSettingsSynchronization();
        await mongoose.disconnect().catch(() => {});
        await mongo.stop().catch(() => {});
        assert.equal(fs.readdirSync(tmpRoot).length, 0);
        fs.rmdirSync(tmpRoot);
      }
    });

    await mongoose.connect(mongo.uri);
    for (const model of [User, Organization, Membership, Team, Invitation, AuditLog, Job]) {
      await model.createCollection();
      await model.createIndexes();
    }

    AuditLog.create = function (...args) {
      const p = origAuditCreate.apply(this, args);
      pendingAudits.add(p);
      p.then(
        () => pendingAudits.delete(p),
        (err) => {
          pendingAudits.delete(p);
          auditWriteErrors.push(err?.message || String(err));
        }
      );
      return p;
    };

    emailService.sendRecruiterInvitationEmail = async (payload) => {
      emailAttempts.push({ transport: 'sendRecruiterInvitationEmail', to: payload?.to || '' });
      return { sent: false, reason: 'QA isolated email stub' };
    };
    invitationEmailService.sendInvitationEmail = async (payload) => {
      emailAttempts.push({ transport: 'sendInvitationEmail', to: payload?.to || '' });
      return { sent: false, reason: 'QA isolated email stub' };
    };

    await settingsService.startSettingsSynchronization();
    await settingsService.updateSettings({
      organization: { recruiterLimitPerOrg: 12, maxTeamsPerOrganization: 15 },
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'public' }
    });

    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.use('/api/auth', require(path.join(root, 'backend/src/modules/auth/auth.routes')));
    app.use(
      '/api/admin',
      require(path.join(root, 'backend/src/modules/admin/routes/admin.routes'))
    );
    app.use(
      '/api/admin-console',
      require(path.join(root, 'backend/src/modules/admin/routes/adminConsole.routes'))
    );
    app.use(
      '/api/tenant',
      require(path.join(root, 'backend/src/modules/admin/routes/tenant.routes'))
    );
    app.use(
      '/api/audit-logs',
      require(path.join(root, 'backend/src/modules/admin/routes/audit.routes'))
    );
    app.use(
      '/api/recruiter-hub',
      require(path.join(root, 'backend/src/modules/recruiter/routes/hub/recruiterHubRoutes'))
    );

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    let serial = 0;
    const passwordHash = await bcrypt.hash('QaTest!Pass123', 6);
    const createAccount = (name, role, extra = {}) =>
      User.create({
        name,
        email: `qa-b-${++serial}-${role}@fictional.qa.test`,
        password: passwordHash,
        role,
        isActive: true,
        isVerified: true,
        emailVerified: true,
        providers: ['local'],
        ...extra
      });

    async function api(route, { actor = null, method, body, headers = {} } = {}) {
      const m = method || (body === undefined ? 'GET' : 'POST');
      const res = await fetch(origin + route, {
        method: m,
        headers: {
          'Content-Type': 'application/json',
          ...(actor ? { Authorization: `Bearer ${originalSign(actor)}` } : {}),
          ...headers
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json')
        ? await res.json().catch(() => null)
        : await res.text();
      return {
        status: res.status,
        data,
        setCookie: res.headers.get('set-cookie') || null
      };
    }

    async function setPolicies(orgActor, policies) {
      const gov = await api('/api/admin-console/governance', { actor: orgActor });
      assert.equal(gov.status, 200);
      const patched = await api('/api/admin-console/governance', {
        actor: orgActor,
        method: 'PATCH',
        body: { expectedVersion: gov.data.version, policies }
      });
      assert.equal(patched.status, 200, JSON.stringify(patched.data));
      return patched.data;
    }

    // Seed Org A and Org B
    const ownerAdminA = await createAccount('OrgA Owner Admin', 'admin');
    const activeDirectAdminA = await createAccount('OrgA Active Direct Admin', 'admin');
    const affiliationOnlyAdminA = await createAccount('OrgA Affiliation Only Admin', 'admin');
    const disabledDirectAdminA = await createAccount('OrgA Disabled Direct Admin', 'admin');
    const disabledDirectTeamAdminA = await createAccount(
      'OrgA Disabled Direct Team Admin',
      'admin'
    );
    const orgManagerA = await createAccount('OrgA Direct Manager', 'developer');
    const disabledOrgManagerA = await createAccount('OrgA Disabled Manager', 'developer');
    const recOwnerA = await createAccount('OrgA Recruiter Owner', 'recruiter');
    const recTeamMgrA = await createAccount('OrgA Recruiter Team Mgr', 'recruiter');
    const recTeamAdminA = await createAccount('OrgA Recruiter Team Admin', 'recruiter');
    const recTeamMemberA = await createAccount('OrgA Recruiter Team Member', 'recruiter');
    const foreignAdminB = await createAccount('OrgB Owner Admin', 'admin');
    const orgManagerB = await createAccount('OrgB Direct Manager', 'developer');
    const superAdminUser = await createAccount('Platform Super Admin', 'super_admin');

    const orgA = await Organization.create({
      name: 'Org Alpha QA',
      slug: 'org-alpha-qa',
      ownerId: ownerAdminA._id,
      createdBy: ownerAdminA._id
    });
    const orgB = await Organization.create({
      name: 'Org Beta QA',
      slug: 'org-beta-qa',
      ownerId: foreignAdminB._id,
      createdBy: foreignAdminB._id
    });

    await Promise.all([
      User.updateMany(
        {
          _id: {
            $in: [
              ownerAdminA._id,
              activeDirectAdminA._id,
              affiliationOnlyAdminA._id,
              disabledDirectAdminA._id,
              disabledDirectTeamAdminA._id,
              orgManagerA._id,
              disabledOrgManagerA._id,
              recOwnerA._id,
              recTeamMgrA._id,
              recTeamAdminA._id,
              recTeamMemberA._id,
              superAdminUser._id
            ]
          }
        },
        { $set: { organizationId: orgA._id } }
      ),
      User.updateMany(
        { _id: { $in: [foreignAdminB._id, orgManagerB._id] } },
        { $set: { organizationId: orgB._id } }
      )
    ]);
    // Reload hydrated accounts with organizationId set
    const reload = async (u) => User.findById(u._id).lean();
    const actors = {
      ownerAdminA: await reload(ownerAdminA),
      activeDirectAdminA: await reload(activeDirectAdminA),
      affiliationOnlyAdminA: await reload(affiliationOnlyAdminA),
      disabledDirectAdminA: await reload(disabledDirectAdminA),
      disabledDirectTeamAdminA: await reload(disabledDirectTeamAdminA),
      orgManagerA: await reload(orgManagerA),
      disabledOrgManagerA: await reload(disabledOrgManagerA),
      recOwnerA: await reload(recOwnerA),
      recTeamMgrA: await reload(recTeamMgrA),
      recTeamAdminA: await reload(recTeamAdminA),
      recTeamMemberA: await reload(recTeamMemberA),
      foreignAdminB: await reload(foreignAdminB),
      orgManagerB: await reload(orgManagerB),
      superAdminUser: await reload(superAdminUser)
    };

    const teamA1 = await Team.create({
      organizationId: orgA._id,
      name: 'Alpha Team One',
      slug: 'alpha-team-one',
      createdBy: ownerAdminA._id,
      isActive: true
    });
    const teamB1 = await Team.create({
      organizationId: orgB._id,
      name: 'Beta Team One',
      slug: 'beta-team-one',
      createdBy: foreignAdminB._id,
      isActive: true
    });

    await Membership.create([
      { organizationId: orgA._id, userId: ownerAdminA._id, role: 'admin', status: 'active' },
      { organizationId: orgA._id, userId: activeDirectAdminA._id, role: 'admin', status: 'active' },
      // affiliationOnlyAdminA deliberately has NO Membership row!
      {
        organizationId: orgA._id,
        userId: disabledDirectAdminA._id,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: orgA._id,
        userId: disabledDirectTeamAdminA._id,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: orgA._id,
        userId: disabledDirectTeamAdminA._id,
        teamId: teamA1._id,
        role: 'admin',
        status: 'active'
      },
      { organizationId: orgA._id, userId: orgManagerA._id, role: 'manager', status: 'active' },
      {
        organizationId: orgA._id,
        userId: disabledOrgManagerA._id,
        role: 'manager',
        status: 'disabled'
      },
      { organizationId: orgA._id, userId: recOwnerA._id, role: 'member', status: 'active' },
      { organizationId: orgA._id, userId: recTeamMgrA._id, role: 'member', status: 'active' },
      {
        organizationId: orgA._id,
        userId: recTeamMgrA._id,
        teamId: teamA1._id,
        role: 'manager',
        status: 'active'
      },
      { organizationId: orgA._id, userId: recTeamAdminA._id, role: 'member', status: 'active' },
      {
        organizationId: orgA._id,
        userId: recTeamAdminA._id,
        teamId: teamA1._id,
        role: 'admin',
        status: 'active'
      },
      { organizationId: orgA._id, userId: recTeamMemberA._id, role: 'member', status: 'active' },
      {
        organizationId: orgA._id,
        userId: recTeamMemberA._id,
        teamId: teamA1._id,
        role: 'member',
        status: 'active'
      },
      { organizationId: orgB._id, userId: foreignAdminB._id, role: 'admin', status: 'active' },
      { organizationId: orgB._id, userId: orgManagerB._id, role: 'manager', status: 'active' }
    ]);

    const makeInvite = ({
      email,
      role = 'recruiter',
      invitedBy = ownerAdminA._id,
      teamId = null,
      status = 'pending',
      expiresAt = new Date(Date.now() + 48 * 3600 * 1000),
      org = orgA
    }) =>
      Invitation.create({
        name: `Invitee ${email.split('@')[0]}`,
        organizationId: org._id,
        teamId,
        email: email.toLowerCase(),
        role,
        token: randomBytes(24).toString('hex'),
        status,
        invitedBy,
        expiresAt
      });

    // =========================================================================
    // SECTION 3A: Policy 7 — invitationCreation complete acceptance
    // =========================================================================
    await t.test(
      'Policy 7 (invitationCreation): full lifecycle & capacity enforcement',
      async () => {
        // Fresh distinct invitations for disabled-policy testing (never reused across routes!)
        const invForResend = await makeInvite({
          email: 'p7-resend@fictional.qa.test',
          role: 'recruiter'
        });
        const invForAcceptId = await makeInvite({
          email: 'p7-accept-id@fictional.qa.test',
          role: 'recruiter'
        });
        const invForAcceptToken = await makeInvite({
          email: 'p7-accept-token@fictional.qa.test',
          role: 'recruiter'
        });
        const invForAuthAccept = await makeInvite({
          email: 'p7-auth-accept@fictional.qa.test',
          role: 'recruiter'
        });
        const invForTenantOnboardMember = await makeInvite({
          email: 'p7-tenant-member@fictional.qa.test',
          role: 'member'
        });
        const invForTenantOnboardRecruiterRoleMismatch = await makeInvite({
          email: 'p7-tenant-recruiter-mismatch@fictional.qa.test',
          role: 'recruiter'
        });
        const invForAdminRevoke = await makeInvite({
          email: 'p7-admin-revoke@fictional.qa.test',
          role: 'recruiter'
        });
        const invForAdminExpire = await makeInvite({
          email: 'p7-admin-expire@fictional.qa.test',
          role: 'recruiter'
        });
        const invForTenantRevoke = await makeInvite({
          email: 'p7-tenant-revoke@fictional.qa.test',
          role: 'member'
        });

        const recipId = await createAccount('P7 Recip Id', 'developer', {
          email: invForAcceptId.email
        });
        const recipToken = await createAccount('P7 Recip Token', 'developer', {
          email: invForAcceptToken.email
        });

        await setPolicies(actors.ownerAdminA, { invitationCreation: false });
        const emailsBeforeDisabled = emailAttempts.length;

        // 1. Creation & resend denials
        const adminInviteRecruiter = await api('/api/admin/invite-recruiter', {
          actor: actors.ownerAdminA,
          body: {
            name: 'Blocked Recruiter',
            email: 'p7-blocked1@fictional.qa.test',
            role: 'recruiter'
          }
        });
        const adminInviteCompat = await api('/api/admin/recruiter', {
          actor: actors.ownerAdminA,
          body: {
            name: 'Blocked Recruiter 2',
            email: 'p7-blocked2@fictional.qa.test',
            role: 'recruiter'
          }
        });
        const tenantCreateAdmin = await api(`/api/tenant/organizations/${orgA._id}/invitations`, {
          actor: actors.ownerAdminA,
          body: { email: 'p7-blocked-tenant-admin@fictional.qa.test', role: 'member' }
        });
        const tenantCreateMgr = await api(`/api/tenant/organizations/${orgA._id}/invitations`, {
          actor: actors.orgManagerA,
          body: { email: 'p7-blocked-tenant-mgr@fictional.qa.test', role: 'member' }
        });
        const resendBlocked = await api(`/api/admin/invitations/${invForResend._id}/resend`, {
          actor: actors.ownerAdminA,
          body: {}
        });

        assert.equal(adminInviteRecruiter.status, 403);
        assert.equal(adminInviteCompat.status, 403);
        assert.equal(tenantCreateAdmin.status, 403);
        assert.equal(tenantCreateMgr.status, 403);
        assert.equal(resendBlocked.status, 403);
        assert.equal(emailAttempts.length, emailsBeforeDisabled, 'No email sent when disabled');

        // 2. Pending acceptance denials across ALL 4 routes with fresh matching-role invitations
        const usersBefore = await User.countDocuments();
        const membershipsBefore = await Membership.countDocuments();
        const acceptIdBlocked = await api(`/api/tenant/invitations/${invForAcceptId._id}/accept`, {
          actor: recipId,
          body: {}
        });
        const acceptTokenBlocked = await api(
          `/api/tenant/invitations/accept/${invForAcceptToken.token}`,
          { actor: recipToken, body: {} }
        );
        const authAcceptBlocked = await api('/api/auth/accept-invite', {
          body: { token: invForAuthAccept.token, password: 'Valid!Password123' }
        });
        const tenantOnboardMemberBlocked = await api(
          `/api/tenant/invitations/accept/${invForTenantOnboardMember.token}/onboard`,
          { body: { name: 'Blocked Member', password: 'Valid!Password123' } }
        );
        // Confirm exact contract for recruiter-role invitation sent to tenant onboard (400 selector mismatch)
        const tenantOnboardRecruiterMismatch = await api(
          `/api/tenant/invitations/accept/${invForTenantOnboardRecruiterRoleMismatch.token}/onboard`,
          { body: { name: 'Role Mismatch', password: 'Valid!Password123' } }
        );

        assert.equal(acceptIdBlocked.status, 403);
        assert.equal(acceptTokenBlocked.status, 403);
        assert.equal(authAcceptBlocked.status, 403);
        assert.equal(tenantOnboardMemberBlocked.status, 403);
        assert.equal(tenantOnboardRecruiterMismatch.status, 400);
        assert.equal(await User.countDocuments(), usersBefore);
        assert.equal(await Membership.countDocuments(), membershipsBefore);
        for (const inv of [
          invForAcceptId,
          invForAcceptToken,
          invForAuthAccept,
          invForTenantOnboardMember
        ]) {
          assert.equal((await Invitation.findById(inv._id).lean()).status, 'pending');
        }

        // 3. Authorized revoke, expire, and independent direct Admin recruiter provisioning remain available
        const adminRevoke = await api(`/api/admin/invitations/${invForAdminRevoke._id}/revoke`, {
          actor: actors.ownerAdminA,
          method: 'PATCH',
          body: {}
        });
        const adminExpire = await api(`/api/admin/invitations/${invForAdminExpire._id}/expire`, {
          actor: actors.ownerAdminA,
          method: 'PATCH',
          body: {}
        });
        const tenantRevoke = await api(
          `/api/tenant/organizations/${orgA._id}/invitations/${invForTenantRevoke._id}/revoke`,
          { actor: actors.ownerAdminA, method: 'PATCH', body: {} }
        );
        const directProvision = await api('/api/admin/recruiters/direct', {
          actor: actors.ownerAdminA,
          body: {
            name: 'P7 Direct Provisioned',
            email: 'p7-direct-provisioned@fictional.qa.test',
            password: 'Direct!Password123'
          }
        });
        assert.equal(adminRevoke.status, 200);
        assert.equal(adminExpire.status, 200);
        assert.equal(tenantRevoke.status, 200);
        assert.equal(directProvision.status, 201);
        assert.equal((await Invitation.findById(invForAdminRevoke._id).lean()).status, 'revoked');
        assert.equal((await Invitation.findById(invForAdminExpire._id).lean()).status, 'expired');
        assert.equal((await Invitation.findById(invForTenantRevoke._id).lean()).status, 'revoked');

        // 4. Re-enable invitationCreation -> valid creation, resend, and all 4 acceptance routes succeed
        await setPolicies(actors.ownerAdminA, { invitationCreation: true });

        const createAfterReenable = await api('/api/admin/invite-recruiter', {
          actor: actors.ownerAdminA,
          body: { name: 'Reenabled Invitee', email: 'p7-reenabled-create@fictional.qa.test' }
        });
        const resendAfterReenable = await api(`/api/admin/invitations/${invForResend._id}/resend`, {
          actor: actors.ownerAdminA,
          body: {}
        });
        assert.equal(createAfterReenable.status, 201);
        assert.equal(resendAfterReenable.status, 200);

        const acceptIdOk = await api(`/api/tenant/invitations/${invForAcceptId._id}/accept`, {
          actor: recipId,
          body: {}
        });
        const acceptTokenOk = await api(
          `/api/tenant/invitations/accept/${invForAcceptToken.token}`,
          {
            actor: recipToken,
            body: {}
          }
        );
        const authAcceptOk = await api('/api/auth/accept-invite', {
          body: {
            token: invForAuthAccept.token,
            password: 'Valid!Password123',
            name: 'Auth Onboarded'
          }
        });
        const tenantOnboardOk = await api(
          `/api/tenant/invitations/accept/${invForTenantOnboardMember.token}/onboard`,
          { body: { name: 'Tenant Onboarded Member', password: 'Valid!Password123' } }
        );
        assert.equal(acceptIdOk.status, 200);
        assert.equal(acceptTokenOk.status, 200);
        assert.equal(authAcceptOk.status, 200);
        assert.equal(tenantOnboardOk.status, 200);
        assert.ok(authAcceptOk.data?.user?.token);
        assert.ok(tenantOnboardOk.data?.user?.token);
        assert.equal((await User.findById(recipId._id).lean()).role, 'recruiter');
        assert.equal((await User.findById(recipToken._id).lean()).role, 'recruiter');

        // 5. Expired and revoked invitations are STILL rejected (400, NOT 403 or 200) after re-enable
        const invExpiredByDate = await makeInvite({
          email: 'p7-expired-date@fictional.qa.test',
          role: 'recruiter',
          expiresAt: new Date(Date.now() - 3600 * 1000)
        });
        const invExpiredMember = await makeInvite({
          email: 'p7-expired-member@fictional.qa.test',
          role: 'member',
          expiresAt: new Date(Date.now() - 3600 * 1000)
        });
        const recipExpired = await createAccount('P7 Expired Recip', 'developer', {
          email: invExpiredByDate.email
        });
        const recipRevoked = await createAccount('P7 Revoked Recip', 'developer', {
          email: invForAdminRevoke.email
        });

        const expiredRejections = {
          acceptId: (
            await api(`/api/tenant/invitations/${invExpiredByDate._id}/accept`, {
              actor: recipExpired,
              body: {}
            })
          ).status,
          acceptToken: (
            await api(`/api/tenant/invitations/accept/${invExpiredByDate.token}`, {
              actor: recipExpired,
              body: {}
            })
          ).status,
          authAccept: (
            await api('/api/auth/accept-invite', {
              body: { token: invExpiredByDate.token, password: 'Valid!Password123' }
            })
          ).status,
          tenantOnboard: (
            await api(`/api/tenant/invitations/accept/${invExpiredMember.token}/onboard`, {
              body: { name: 'Expired Member', password: 'Valid!Password123' }
            })
          ).status
        };
        const revokedRejections = {
          acceptId: (
            await api(`/api/tenant/invitations/${invForAdminRevoke._id}/accept`, {
              actor: recipRevoked,
              body: {}
            })
          ).status,
          acceptToken: (
            await api(`/api/tenant/invitations/accept/${invForAdminRevoke.token}`, {
              actor: recipRevoked,
              body: {}
            })
          ).status,
          authAccept: (
            await api('/api/auth/accept-invite', {
              body: { token: invForAdminRevoke.token, password: 'Valid!Password123' }
            })
          ).status,
          tenantOnboard: (
            await api(`/api/tenant/invitations/accept/${invForTenantRevoke.token}/onboard`, {
              body: { name: 'Revoked Member', password: 'Valid!Password123' }
            })
          ).status
        };
        for (const st of Object.values(expiredRejections)) assert.equal(st, 400);
        for (const st of Object.values(revokedRejections)) assert.equal(st, 400);

        // 6. Recruiter capacity enforcement on invite creation & recruiter acceptance
        const activeRecruitersNow = await User.countDocuments({
          organizationId: orgA._id,
          role: 'recruiter',
          isActive: { $ne: false }
        });
        await settingsService.updateSettings({
          organization: { recruiterLimitPerOrg: activeRecruitersNow, maxTeamsPerOrganization: 15 }
        });
        const invCapTest = await makeInvite({
          email: 'p7-cap-auth@fictional.qa.test',
          role: 'recruiter'
        });
        const invCapAccept = await makeInvite({
          email: 'p7-cap-accept@fictional.qa.test',
          role: 'recruiter'
        });
        const recipCap = await createAccount('P7 Cap Recip', 'developer', {
          email: invCapAccept.email
        });

        const capCreateDenied = await api('/api/admin/invite-recruiter', {
          actor: actors.ownerAdminA,
          body: { name: 'Over Cap', email: 'p7-overcap@fictional.qa.test' }
        });
        const capAuthDenied = await api('/api/auth/accept-invite', {
          body: { token: invCapTest.token, password: 'Valid!Password123' }
        });
        const capTenantAcceptDenied = await api(
          `/api/tenant/invitations/${invCapAccept._id}/accept`,
          {
            actor: recipCap,
            body: {}
          }
        );
        assert.equal(capCreateDenied.status, 400);
        assert.equal(capAuthDenied.status, 400);
        assert.equal(capTenantAcceptDenied.status, 400);
        assert.equal(
          await User.countDocuments({
            organizationId: orgA._id,
            role: 'recruiter',
            isActive: { $ne: false }
          }),
          activeRecruitersNow
        );

        // Restore generous recruiter limit
        await settingsService.updateSettings({
          organization: { recruiterLimitPerOrg: 25, maxTeamsPerOrganization: 25 }
        });

        evidence.policy7 = {
          disabledDenials: {
            adminInviteRecruiter: adminInviteRecruiter.status,
            adminInviteCompat: adminInviteCompat.status,
            tenantCreateAdmin: tenantCreateAdmin.status,
            tenantCreateMgr: tenantCreateMgr.status,
            resendBlocked: resendBlocked.status,
            acceptIdBlocked: acceptIdBlocked.status,
            acceptTokenBlocked: acceptTokenBlocked.status,
            authAcceptBlocked: authAcceptBlocked.status,
            tenantOnboardMemberBlocked: tenantOnboardMemberBlocked.status,
            tenantOnboardRecruiterRoleMismatchExplanation: tenantOnboardRecruiterMismatch
          },
          preservedDuringDisable: {
            adminRevoke: adminRevoke.status,
            adminExpire: adminExpire.status,
            tenantRevoke: tenantRevoke.status,
            directProvision: directProvision.status
          },
          afterReenable: {
            createAfterReenable: createAfterReenable.status,
            resendAfterReenable: resendAfterReenable.status,
            acceptIdOk: acceptIdOk.status,
            acceptTokenOk: acceptTokenOk.status,
            authAcceptOk: authAcceptOk.status,
            tenantOnboardOk: tenantOnboardOk.status
          },
          expiredRejections,
          revokedRejections,
          capacityEnforcement: {
            activeRecruitersAtLimit: activeRecruitersNow,
            capCreateDenied: capCreateDenied.status,
            capAuthDenied: capAuthDenied.status,
            capTenantAcceptDenied: capTenantAcceptDenied.status
          }
        };
      }
    );

    // =========================================================================
    // SECTION 3B: P1.6C.1.1 Security Preservation (Revoked Inviter across 4 routes)
    // =========================================================================
    await t.test(
      'P1.6C.1.1 Revoked-inviter preservation across all 4 acceptance routes',
      async () => {
        // Use disabledDirectTeamAdminA (disabled direct membership + active team admin membership!)
        const invById = await makeInvite({
          email: 'p16c11-id@fictional.qa.test',
          role: 'recruiter',
          invitedBy: actors.disabledDirectTeamAdminA._id
        });
        const invByToken = await makeInvite({
          email: 'p16c11-tok@fictional.qa.test',
          role: 'recruiter',
          invitedBy: actors.disabledDirectTeamAdminA._id
        });
        const invAuth = await makeInvite({
          email: 'p16c11-auth@fictional.qa.test',
          role: 'recruiter',
          invitedBy: actors.disabledDirectTeamAdminA._id
        });
        const invTenantOnboard = await makeInvite({
          email: 'p16c11-onboard@fictional.qa.test',
          role: 'member',
          invitedBy: actors.disabledDirectTeamAdminA._id
        });

        const recipId = await createAccount('P16C11 Recip Id', 'developer', {
          email: invById.email
        });
        const recipToken = await createAccount('P16C11 Recip Token', 'developer', {
          email: invByToken.email
        });

        const phases = [];
        const runPhase = async (phaseLabel) => {
          const usersBefore = await User.countDocuments();
          const membershipsBefore = await Membership.countDocuments();
          const recruitersBefore = await User.countDocuments({
            organizationId: orgA._id,
            role: 'recruiter',
            isActive: { $ne: false }
          });
          const jwtCountBefore = jwtIssuanceCount;

          const r1 = await api(`/api/tenant/invitations/${invById._id}/accept`, {
            actor: recipId,
            body: {}
          });
          const r2 = await api(`/api/tenant/invitations/accept/${invByToken.token}`, {
            actor: recipToken,
            body: {}
          });
          const r3 = await api('/api/auth/accept-invite', {
            body: {
              token: invAuth.token,
              password: 'Hack!Password123',
              name: 'Unauthorized Recruiter'
            }
          });
          const r4 = await api(`/api/tenant/invitations/accept/${invTenantOnboard.token}/onboard`, {
            body: { name: 'Unauthorized Member', password: 'Hack!Password123' }
          });

          for (const [name, res] of [
            ['tenantAcceptById', r1],
            ['tenantAcceptByToken', r2],
            ['authAcceptInvite', r3],
            ['tenantOnboard', r4]
          ]) {
            assert.equal(res.status, 403, `${phaseLabel} ${name} expected 403, got ${res.status}`);
            assert.equal(res.setCookie, null, `${phaseLabel} ${name} must set no cookie`);
            assert.equal(res.data?.token, undefined, `${phaseLabel} ${name} must return no token`);
            assert.equal(
              res.data?.user?.token,
              undefined,
              `${phaseLabel} ${name} must return no user.token`
            );
            assert.ok(
              !JSON.stringify(res.data || {}).includes('eyJ'),
              `${phaseLabel} ${name} must contain no JWT`
            );
          }

          assert.equal(jwtIssuanceCount, jwtCountBefore, `${phaseLabel}: zero JWTs minted`);
          assert.equal(
            await User.countDocuments(),
            usersBefore,
            `${phaseLabel}: zero accounts created`
          );
          assert.equal(
            await Membership.countDocuments(),
            membershipsBefore,
            `${phaseLabel}: zero memberships created`
          );
          assert.equal(
            await User.countDocuments({
              organizationId: orgA._id,
              role: 'recruiter',
              isActive: { $ne: false }
            }),
            recruitersBefore,
            `${phaseLabel}: zero seat consumption`
          );
          for (const inv of [invById, invByToken, invAuth, invTenantOnboard]) {
            const fresh = await Invitation.findById(inv._id).lean();
            assert.equal(fresh.status, 'pending');
            assert.equal(fresh.acceptedBy, null);
          }
          for (const recip of [recipId, recipToken]) {
            const freshUser = await User.findById(recip._id).lean();
            assert.equal(freshUser.role, 'developer');
            assert.equal(freshUser.organizationId ?? null, null);
          }
          assert.equal(await User.exists({ email: invAuth.email }), null);
          assert.equal(await User.exists({ email: invTenantOnboard.email }), null);

          phases.push({
            phase: phaseLabel,
            statuses: {
              tenantAcceptById: r1.status,
              tenantAcceptByToken: r2.status,
              authAcceptInvite: r3.status,
              tenantOnboard: r4.status
            },
            jwtMinted: jwtIssuanceCount - jwtCountBefore
          });
        };

        await runPhase('beforePolicyToggle');
        await setPolicies(actors.ownerAdminA, { invitationCreation: false });
        await runPhase('policyDisabled');
        await setPolicies(actors.ownerAdminA, { invitationCreation: true });
        await runPhase('policyReenabled');

        // Positive control: active direct Admin's onboarding invitation mints exactly 1 JWT
        const validControlInvite = await makeInvite({
          email: 'p16c11-control@fictional.qa.test',
          role: 'member',
          invitedBy: actors.activeDirectAdminA._id
        });
        const jwtBeforeControl = jwtIssuanceCount;
        const controlRes = await api(
          `/api/tenant/invitations/accept/${validControlInvite.token}/onboard`,
          { body: { name: 'Valid Control Member', password: 'Valid!Password123' } }
        );
        assert.equal(controlRes.status, 200);
        assert.equal(jwtIssuanceCount - jwtBeforeControl, 1);

        evidence.p16c11Preservation = {
          inviterDirectMembershipStatus: 'disabled',
          inviterTeamMembershipStatus: 'active (admin)',
          phases,
          positiveControlStatus: controlRes.status,
          positiveControlJwtMinted: jwtIssuanceCount - jwtBeforeControl
        };
      }
    );

    // =========================================================================
    // SECTION 3C: Policy 8 — managerTeamAdministration
    // =========================================================================
    await t.test('Policy 8 (managerTeamAdministration): integrated acceptance', async () => {
      const targetOrgMem = await Membership.findOne({
        organizationId: orgA._id,
        userId: actors.recTeamMemberA._id,
        teamId: null
      }).lean();
      const targetTeamMem = await Membership.findOne({
        organizationId: orgA._id,
        userId: actors.recTeamMemberA._id,
        teamId: teamA1._id
      }).lean();

      // 1. Enabled baseline: direct org manager can create team and change member role; team manager cannot
      const mgrTeamEnabled = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.orgManagerA,
        body: { name: 'P8 Enabled OrgMgr Team' }
      });
      const mgrRoleEnabled = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.orgManagerA,
        method: 'PATCH',
        body: { role: 'member' }
      });
      const teamMgrCreateBlocked = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.recTeamMgrA,
        body: { name: 'P8 TeamMgr Should Fail' }
      });
      assert.equal(mgrTeamEnabled.status, 201);
      assert.equal(mgrRoleEnabled.status, 200);
      assert.equal(teamMgrCreateBlocked.status, 403);

      // 2. Disabled: orgManager denied team create & membership role changes; team-manager cannot bypass;
      //    Admin recovery actions remain available; Org B unaffected
      await setPolicies(actors.ownerAdminA, { managerTeamAdministration: false });
      const teamsBeforeDisable = await Team.countDocuments({ organizationId: orgA._id });

      const mgrTeamDisabled = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.orgManagerA,
        body: { name: 'P8 Disabled OrgMgr Team' }
      });
      const mgrOrgRoleDisabled = await api(`/api/tenant/memberships/${targetOrgMem._id}/role`, {
        actor: actors.orgManagerA,
        method: 'PATCH',
        body: { role: 'manager' }
      });
      const mgrTeamRoleDisabled = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.orgManagerA,
        method: 'PATCH',
        body: { role: 'manager' }
      });
      const teamMgrCreateDisabled = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.recTeamMgrA,
        body: { name: 'P8 Disabled TeamMgr Bypass' }
      });
      const teamMgrRoleDisabled = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.recTeamMgrA,
        method: 'PATCH',
        body: { role: 'manager' }
      });
      const teamAdminRoleDisabled = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.recTeamAdminA,
        method: 'PATCH',
        body: { role: 'manager' }
      });

      assert.equal(mgrTeamDisabled.status, 403);
      assert.equal(mgrOrgRoleDisabled.status, 403);
      assert.equal(mgrTeamRoleDisabled.status, 403);
      assert.equal(teamMgrCreateDisabled.status, 403);
      assert.equal(teamMgrRoleDisabled.status, 403);
      assert.equal(teamAdminRoleDisabled.status, 403);
      assert.equal(await Team.countDocuments({ organizationId: orgA._id }), teamsBeforeDisable);

      // Authorized Org Admin recovery actions remain available
      const adminConsoleTeamRecovery = await api('/api/admin-console/teams', {
        actor: actors.ownerAdminA,
        body: { name: 'P8 Admin Console Recovery Team' }
      });
      const adminTenantTeamRecovery = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.activeDirectAdminA,
        body: { name: 'P8 Admin Tenant Recovery Team' }
      });
      const adminRoleRecovery = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.ownerAdminA,
        method: 'PATCH',
        body: { role: 'manager' }
      });
      const teamDashRead = await api(`/api/tenant/teams/${teamA1._id}/shared-dashboard`, {
        actor: actors.recTeamMgrA
      });
      assert.equal(adminConsoleTeamRecovery.status, 201);
      assert.equal(adminTenantTeamRecovery.status, 201);
      assert.equal(adminRoleRecovery.status, 200);
      assert.equal(teamDashRead.status, 200);

      // Reset targetTeamMem back to member as admin
      await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.ownerAdminA,
        method: 'PATCH',
        body: { role: 'member' }
      });

      // Org B completely unaffected
      const orgBGov = await api('/api/admin-console/governance', { actor: actors.foreignAdminB });
      const orgBManagerCreate = await api(`/api/tenant/organizations/${orgB._id}/teams`, {
        actor: actors.orgManagerB,
        body: { name: 'P8 OrgB Unaffected Team' }
      });
      assert.equal(orgBGov.data.policies.managerTeamAdministration, true);
      assert.equal(orgBManagerCreate.status, 201);

      // 3. Re-enabled: restores valid direct orgManager authority only (not disabled manager or team manager)
      await setPolicies(actors.ownerAdminA, { managerTeamAdministration: true });
      const mgrTeamReenabled = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.orgManagerA,
        body: { name: 'P8 Reenabled OrgMgr Team' }
      });
      const mgrRoleReenabled = await api(`/api/tenant/memberships/${targetTeamMem._id}/role`, {
        actor: actors.orgManagerA,
        method: 'PATCH',
        body: { role: 'member' }
      });
      const disabledMgrStillBlocked = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.disabledOrgManagerA,
        body: { name: 'P8 Disabled Mgr Must Fail' }
      });
      const teamMgrStillBlocked = await api(`/api/tenant/organizations/${orgA._id}/teams`, {
        actor: actors.recTeamMgrA,
        body: { name: 'P8 TeamMgr Still Must Fail' }
      });
      assert.equal(mgrTeamReenabled.status, 201);
      assert.equal(mgrRoleReenabled.status, 200);
      assert.equal(disabledMgrStillBlocked.status, 403);
      assert.equal(teamMgrStillBlocked.status, 403);

      evidence.policy8 = {
        enabled: {
          orgManagerTeamCreate: mgrTeamEnabled.status,
          orgManagerRoleUpdate: mgrRoleEnabled.status,
          teamManagerTeamCreate: teamMgrCreateBlocked.status
        },
        disabled: {
          orgManagerTeamCreate: mgrTeamDisabled.status,
          orgManagerOrgRoleUpdate: mgrOrgRoleDisabled.status,
          orgManagerTeamRoleUpdate: mgrTeamRoleDisabled.status,
          teamManagerTeamCreate: teamMgrCreateDisabled.status,
          teamManagerRoleUpdate: teamMgrRoleDisabled.status,
          teamAdminRoleUpdate: teamAdminRoleDisabled.status,
          adminConsoleTeamRecovery: adminConsoleTeamRecovery.status,
          adminTenantTeamRecovery: adminTenantTeamRecovery.status,
          adminRoleRecovery: adminRoleRecovery.status,
          teamSharedDashboardRead: teamDashRead.status,
          orgBGovernancePolicy: orgBGov.data.policies.managerTeamAdministration,
          orgBManagerTeamCreate: orgBManagerCreate.status
        },
        reenabled: {
          orgManagerTeamCreate: mgrTeamReenabled.status,
          orgManagerRoleUpdate: mgrRoleReenabled.status,
          disabledOrgManagerTeamCreate: disabledMgrStillBlocked.status,
          teamManagerTeamCreate: teamMgrStillBlocked.status
        }
      };
    });

    // =========================================================================
    // SECTION 4: Legacy Admin Authorization Deep Investigation
    // =========================================================================
    await t.test(
      'Legacy Admin authorization matrix across governance & legacy endpoints',
      async () => {
        const targetActors = [
          {
            label: 'exactOwnerAdmin',
            actor: actors.ownerAdminA,
            accountRole: 'admin',
            directMembership: 'active (admin)',
            affiliation: 'orgA',
            isOwner: true,
            teamMembership: 'none'
          },
          {
            label: 'activeDirectAdmin',
            actor: actors.activeDirectAdminA,
            accountRole: 'admin',
            directMembership: 'active (admin)',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'none'
          },
          {
            label: 'affiliationOnlyAdmin',
            actor: actors.affiliationOnlyAdminA,
            accountRole: 'admin',
            directMembership: 'none',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'none'
          },
          {
            label: 'disabledDirectAdmin',
            actor: actors.disabledDirectAdminA,
            accountRole: 'admin',
            directMembership: 'disabled (admin)',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'none'
          },
          {
            label: 'disabledDirectAdminWithActiveTeamAdmin',
            actor: actors.disabledDirectTeamAdminA,
            accountRole: 'admin',
            directMembership: 'disabled (admin)',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'active (admin on teamA1)'
          },
          {
            label: 'directOrgManager',
            actor: actors.orgManagerA,
            accountRole: 'developer',
            directMembership: 'active (manager)',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'none'
          },
          {
            label: 'recruiterTeamAdmin',
            actor: actors.recTeamAdminA,
            accountRole: 'recruiter',
            directMembership: 'active (member)',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'active (admin on teamA1)'
          },
          {
            label: 'superAdmin',
            actor: actors.superAdminUser,
            accountRole: 'super_admin',
            directMembership: 'none',
            affiliation: 'orgA',
            isOwner: false,
            teamMembership: 'none'
          }
        ];

        const matrixResults = [];

        for (const entry of targetActors) {
          const { label, actor } = entry;
          // Create fresh disposable target resources for destructive/mutating probes so probes stay independent
          const dispTeam = await Team.create({
            organizationId: orgA._id,
            name: `Disp Team ${label}`,
            slug: `disp-team-${label.toLowerCase()}-${Date.now()}`,
            createdBy: ownerAdminA._id,
            isActive: true
          });
          const dispRecruiter = await createAccount(`Disp Rec ${label}`, 'recruiter', {
            organizationId: orgA._id
          });
          const dispInvite = await makeInvite({
            email: `disp-inv-${label.toLowerCase()}@fictional.qa.test`,
            role: 'recruiter'
          });
          const dispInvite2 = await makeInvite({
            email: `disp-inv2-${label.toLowerCase()}@fictional.qa.test`,
            role: 'recruiter'
          });
          const dispJob = await Job.create({
            organizationId: orgA._id,
            recruiterId: recOwnerA._id,
            title: `Disp Job ${label}`,
            role: 'Engineer',
            description: 'Disposable probe job',
            stack: 'Full Stack',
            location: 'Remote',
            requiredSkills: ['TypeScript'],
            status: 'open'
          });
          const dispAudit = await AuditLog.create({
            actor: ownerAdminA._id,
            organizationId: orgA._id,
            action: 'DISPOSABLE_PROBE_LOG',
            method: 'POST',
            route: '/api/probe',
            statusCode: 200,
            timestamp: new Date()
          });

          const govNow = await api('/api/admin-console/governance', { actor: actors.ownerAdminA });
          const expectedVersion = govNow.data.version;

          const probes = [
            // 1. New governance / directory endpoints
            {
              name: 'GET /api/admin-console/governance',
              call: () => api('/api/admin-console/governance', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'PATCH /api/admin-console/governance',
              call: () =>
                api('/api/admin-console/governance', {
                  actor,
                  method: 'PATCH',
                  body: { expectedVersion, general: { industry: `Probe-${label}` } }
                }),
              verifyDb: async (res) => {
                const o = await Organization.findById(orgA._id).lean();
                return res.status === 200 ? `mutated industry=${o.industry}` : 'no mutation';
              }
            },
            {
              name: 'GET /api/admin-console/members',
              call: () => api('/api/admin-console/members', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/invitations',
              call: () => api('/api/admin-console/invitations', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/capabilities',
              call: () => api('/api/admin-console/capabilities', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'PATCH /api/admin-console/preferences',
              call: async () => {
                const latest = label.startsWith('disabledDirect')
                  ? expectedVersion
                  : (await api('/api/admin-console/governance', { actor: actors.ownerAdminA })).data
                      .version;
                return api('/api/admin-console/preferences', {
                  actor,
                  method: 'PATCH',
                  body: { expectedVersion: latest, name: orgA.name, description: `Pref-${label}` }
                });
              },
              verifyDb: async (res) => {
                const o = await Organization.findById(orgA._id).lean();
                return res.status === 200 ? `mutated description=${o.description}` : 'no mutation';
              }
            },
            // 2. Legacy Console reads
            {
              name: 'GET /api/admin-console/preferences',
              call: () => api('/api/admin-console/preferences', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/overview',
              call: () => api('/api/admin-console/overview', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/teams',
              call: () => api('/api/admin-console/teams', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/analytics',
              call: () => api('/api/admin-console/analytics', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/activity',
              call: () => api('/api/admin-console/activity', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin-console/performance',
              call: () => api('/api/admin-console/performance', { actor }),
              verifyDb: async () => 'read-only'
            },
            // 3. Legacy Console mutations
            {
              name: 'POST /api/admin-console/teams',
              call: () =>
                api('/api/admin-console/teams', {
                  actor,
                  body: { name: `Legacy Team Probe ${label}` }
                }),
              verifyDb: async (res) => {
                if (res.status === 201 && res.data?.team?._id) {
                  const exists = Boolean(await Team.exists({ _id: res.data.team._id }));
                  await Team.deleteOne({ _id: res.data.team._id });
                  return `CREATED team ${res.data.team._id} (existed=${exists})`;
                }
                return 'no mutation';
              }
            },
            {
              name: 'PATCH /api/admin-console/teams/:id',
              call: () =>
                api(`/api/admin-console/teams/${dispTeam._id}`, {
                  actor,
                  method: 'PATCH',
                  body: { description: `Edited by ${label}` }
                }),
              verifyDb: async () => {
                const tDoc = await Team.findById(dispTeam._id).lean();
                return tDoc.description === `Edited by ${label}`
                  ? 'MUTATED team description'
                  : 'no mutation';
              }
            },
            {
              name: 'PATCH /api/admin-console/teams/:id/active',
              call: () =>
                api(`/api/admin-console/teams/${dispTeam._id}/active`, {
                  actor,
                  method: 'PATCH',
                  body: { isActive: false }
                }),
              verifyDb: async () => {
                const tDoc = await Team.findById(dispTeam._id).lean();
                return tDoc.isActive === false ? 'MUTATED team isActive=false' : 'no mutation';
              }
            },
            {
              name: 'POST /api/admin-console/teams/:id/recruiters',
              call: () =>
                api(`/api/admin-console/teams/${dispTeam._id}/recruiters`, {
                  actor,
                  body: { recruiterId: String(dispRecruiter._id) }
                }),
              verifyDb: async () => {
                const m = await Membership.findOne({
                  organizationId: orgA._id,
                  teamId: dispTeam._id,
                  userId: dispRecruiter._id
                }).lean();
                return m ? `CREATED team membership ${m._id}` : 'no mutation';
              }
            },
            {
              name: 'DELETE /api/admin-console/teams/:id',
              call: () =>
                api(`/api/admin-console/teams/${dispTeam._id}`, {
                  actor,
                  method: 'DELETE'
                }),
              verifyDb: async () => {
                const still = await Team.exists({ _id: dispTeam._id });
                return !still ? 'DELETED team' : 'no mutation';
              }
            },
            // 4. Legacy /api/admin reads & mutations
            {
              name: 'GET /api/admin/overview',
              call: () => api('/api/admin/overview', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin/recruiters',
              call: () => api('/api/admin/recruiters', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'GET /api/admin/jobs',
              call: () => api('/api/admin/jobs', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'POST /api/admin/invite-recruiter',
              call: () =>
                api('/api/admin/invite-recruiter', {
                  actor,
                  body: {
                    name: 'Inv Probe',
                    email: `legacy-inv-${label.toLowerCase()}@fictional.qa.test`
                  }
                }),
              verifyDb: async (res) => {
                if (res.status === 201 && res.data?.invitation?._id) {
                  await Invitation.deleteOne({ _id: res.data.invitation._id });
                  return `CREATED invitation ${res.data.invitation._id}`;
                }
                return 'no mutation';
              }
            },
            {
              name: 'POST /api/admin/invitations/:id/resend',
              call: () =>
                api(`/api/admin/invitations/${dispInvite._id}/resend`, {
                  actor,
                  body: {}
                }),
              verifyDb: async () => 'no DB write'
            },
            {
              name: 'POST /api/admin/recruiters/direct',
              call: () =>
                api('/api/admin/recruiters/direct', {
                  actor,
                  body: {
                    name: `Direct Rec Probe ${label}`,
                    email: `legacy-dir-${label.toLowerCase()}@fictional.qa.test`,
                    password: 'Direct!Password123'
                  }
                }),
              verifyDb: async (res) => {
                if (res.status === 201 && res.data?.recruiter?._id) {
                  await Membership.deleteMany({ userId: res.data.recruiter._id });
                  await User.deleteOne({ _id: res.data.recruiter._id });
                  return `CREATED recruiter account ${res.data.recruiter._id}`;
                }
                return 'no mutation';
              }
            },
            {
              name: 'PATCH /api/admin/recruiters/:id/revoke',
              call: () =>
                api(`/api/admin/recruiters/${dispRecruiter._id}/revoke`, {
                  actor,
                  method: 'PATCH',
                  body: {}
                }),
              verifyDb: async () => {
                const u = await User.findById(dispRecruiter._id).lean();
                return u.isActive === false ? 'MUTATED recruiter isActive=false' : 'no mutation';
              }
            },
            {
              name: 'PATCH /api/admin/invitations/:id/revoke',
              call: () =>
                api(`/api/admin/invitations/${dispInvite._id}/revoke`, {
                  actor,
                  method: 'PATCH',
                  body: {}
                }),
              verifyDb: async () => {
                const iDoc = await Invitation.findById(dispInvite._id).lean();
                return iDoc.status === 'revoked'
                  ? 'MUTATED invitation status=revoked'
                  : 'no mutation';
              }
            },
            {
              name: 'DELETE /api/admin/invitations/:id',
              call: () =>
                api(`/api/admin/invitations/${dispInvite2._id}`, {
                  actor,
                  method: 'DELETE'
                }),
              verifyDb: async () => {
                const still = await Invitation.exists({ _id: dispInvite2._id });
                return !still ? 'DELETED invitation' : 'no mutation';
              }
            },
            {
              name: 'POST /api/admin/jobs',
              call: () =>
                api('/api/admin/jobs', {
                  actor,
                  body: {
                    title: `Admin Job Probe ${label}`,
                    role: 'Engineer',
                    description: 'Probe admin job creation',
                    stack: 'Full Stack',
                    requiredSkills: ['TypeScript'],
                    location: 'Remote'
                  }
                }),
              verifyDb: async (res) => {
                if (res.status === 201 && res.data?.job?._id) {
                  await Job.deleteOne({ _id: res.data.job._id });
                  return `CREATED job ${res.data.job._id}`;
                }
                return 'no mutation';
              }
            },
            {
              name: 'PATCH /api/admin/jobs/:id/close',
              call: () =>
                api(`/api/admin/jobs/${dispJob._id}/close`, {
                  actor,
                  method: 'PATCH',
                  body: {}
                }),
              verifyDb: async () => {
                const jDoc = await Job.findById(dispJob._id).lean();
                return jDoc.status === 'closed' ? 'MUTATED job status=closed' : 'no mutation';
              }
            },
            {
              name: 'DELETE /api/admin/jobs/:id',
              call: () =>
                api(`/api/admin/jobs/${dispJob._id}`, {
                  actor,
                  method: 'DELETE'
                }),
              verifyDb: async () => {
                const still = await Job.exists({ _id: dispJob._id });
                return !still ? 'DELETED job' : 'no mutation';
              }
            },
            {
              name: 'GET /api/audit-logs',
              call: () => api('/api/audit-logs', { actor }),
              verifyDb: async () => 'read-only'
            },
            {
              name: 'DELETE /api/audit-logs/:id',
              call: () =>
                api(`/api/audit-logs/${dispAudit._id}`, {
                  actor,
                  method: 'DELETE'
                }),
              verifyDb: async () => {
                const aDoc = await AuditLog.findById(dispAudit._id).lean();
                return aDoc.deleted === true ? 'MUTATED audit deleted=true' : 'no mutation';
              }
            }
          ];

          const snapshot = async () => {
            await new Promise((resolve) => setImmediate(resolve));
            await Promise.allSettled([...pendingAudits]);
            const collections = await mongoose.connection.db.listCollections().toArray();
            const state = {};
            for (const { name } of collections.sort((a, b) => a.name.localeCompare(b.name))) {
              state[name] = await mongoose.connection.db
                .collection(name)
                .find({})
                .sort({ _id: 1 })
                .toArray();
            }
            const audits = state[AuditLog.collection.name];
            delete state[AuditLog.collection.name];
            return {
              data: JSON.stringify({ state, jwtIssuanceCount, emails: emailAttempts.length }),
              audits
            };
          };
          const probeResults = {};
          for (const p of probes) {
            const revoked = label.startsWith('disabledDirect');
            const before = revoked ? await snapshot() : null;
            const res = await p.call();
            const after = revoked ? await snapshot() : null;
            const unchanged = revoked ? before.data === after.data : null;
            let denialAuditOnly = null;
            if (revoked) {
              const previous = new Set(before.audits.map((row) => String(row._id)));
              const additions = after.audits.filter((row) => !previous.has(String(row._id)));
              denialAuditOnly =
                before.audits.every((row) =>
                  after.audits.some((next) => JSON.stringify(next) === JSON.stringify(row))
                ) &&
                additions.length === (p.name.startsWith('GET ') ? 0 : 1) &&
                additions.every(
                  (row) =>
                    row.statusCode === 403 &&
                    String(row.actor) === String(actor._id) &&
                    row.after === null
                );
            }
            const dbEffect = await p.verifyDb(res);
            probeResults[p.name] = {
              status: res.status,
              message: res.data?.message || null,
              dbEffect,
              persistedStateUnchanged: unchanged,
              denialAuditOnly,
              noTokenOrCookie: !res.data?.token && !res.setCookie
            };
          }

          // Cleanup remaining disposable items
          await Promise.all([
            Team.deleteOne({ _id: dispTeam._id }),
            Membership.deleteMany({ teamId: dispTeam._id }),
            Membership.deleteMany({ userId: dispRecruiter._id }),
            User.deleteOne({ _id: dispRecruiter._id }),
            Invitation.deleteMany({ _id: { $in: [dispInvite._id, dispInvite2._id] } }),
            Job.deleteOne({ _id: dispJob._id }),
            AuditLog.deleteOne({ _id: dispAudit._id })
          ]);

          matrixResults.push({
            actor: entry.label,
            accountRole: entry.accountRole,
            directMembership: entry.directMembership,
            affiliation: entry.affiliation,
            isOwner: entry.isOwner,
            teamMembership: entry.teamMembership,
            probes: probeResults
          });
        }

        // Assert key invariants for negative/revoked actors
        const disabledRow = matrixResults.find((r) => r.actor === 'disabledDirectAdmin');
        assert.equal(disabledRow.probes['GET /api/admin-console/governance'].status, 403);
        assert.equal(disabledRow.probes['PATCH /api/admin-console/governance'].status, 403);
        assert.equal(disabledRow.probes['GET /api/admin-console/members'].status, 403);
        assert.equal(disabledRow.probes['GET /api/admin-console/invitations'].status, 403);
        assert.equal(disabledRow.probes['GET /api/admin-console/capabilities'].status, 403);
        assert.equal(disabledRow.probes['PATCH /api/admin-console/preferences'].status, 403);
        assert.equal(disabledRow.probes['POST /api/admin/invite-recruiter'].status, 403);
        assert.equal(disabledRow.probes['POST /api/admin/invitations/:id/resend'].status, 403);
        assert.equal(disabledRow.probes['GET /api/audit-logs'].status, 403);
        assert.equal(disabledRow.probes['DELETE /api/audit-logs/:id'].status, 403);

        evidence.legacyAdminAuthorization = { matrixResults };
        fs.writeFileSync(
          path.join(
            root,
            process.env.DPA_ADMIN_REMEDIATION_EVIDENCE_DIR ||
              'backend/verification/admin/p1.6c.3.1',
            process.env.DPA_REPRODUCE ? 'before-backend-evidence.json' : 'backend-evidence.json'
          ),
          JSON.stringify(evidence, null, 2) + '\n'
        );
        if (!process.env.DPA_REPRODUCE) {
          for (const row of matrixResults.filter((r) => r.actor.startsWith('disabledDirect'))) {
            for (const [endpoint, result] of Object.entries(row.probes)) {
              assert.equal(result.status, 403, row.actor + ' ' + endpoint);
              assert.equal(
                result.persistedStateUnchanged,
                true,
                row.actor + ' side effects ' + endpoint
              );
              assert.equal(result.noTokenOrCookie, true, row.actor + ' token ' + endpoint);
              assert.equal(result.denialAuditOnly, true, row.actor + ' denial audit ' + endpoint);
            }
          }
          const prior = JSON.parse(
            fs.readFileSync(
              path.join(root, 'frontend/verification/admin/p1.6c.3/qa-backend-evidence.json')
            )
          );
          for (const row of matrixResults.filter((r) => !r.actor.startsWith('disabledDirect'))) {
            const old = prior.legacyAdminAuthorization.matrixResults.find(
              (r) => r.actor === row.actor
            );
            for (const [endpoint, result] of Object.entries(row.probes)) {
              assert.equal(
                result.status,
                old.probes[endpoint].status,
                row.actor + ' compatibility ' + endpoint
              );
            }
          }
        }
      }
    );

    await t.test(
      'Authoritative affiliation, fallback, suspension and inactive-account boundaries',
      async () => {
        const { resolveOrganizationContext } = require('../../core/middleware/orgMiddleware');
        const forged = await resolveOrganizationContext({
          ...actors.activeDirectAdminA,
          organizationId: orgB._id
        });
        assert.equal(forged.organizationId, String(orgA._id));
        assert.equal(
          await resolveOrganizationContext({
            ...actors.disabledDirectAdminA,
            organizationId: orgB._id
          }),
          null
        );
        const inactive = await createAccount('Inactive Admin', 'admin', {
          organizationId: orgA._id,
          isActive: false
        });
        assert.equal(await resolveOrganizationContext(inactive), null);
        assert.equal((await api('/api/admin/overview', { actor: inactive })).status, 403);

        const fallback = await createAccount('Fallback Admin', 'admin');
        const owned = await Organization.create({
          name: 'Fallback',
          slug: 'fallback-remediation',
          ownerId: fallback._id,
          createdBy: fallback._id
        });
        await Membership.create({
          userId: fallback._id,
          organizationId: owned._id,
          role: 'admin',
          status: 'disabled'
        });
        await Membership.create({
          userId: fallback._id,
          organizationId: orgB._id,
          role: 'admin',
          status: 'active'
        });
        assert.equal(await resolveOrganizationContext(fallback), null);
        assert.equal((await User.findById(fallback._id).lean()).organizationId, null);

        const pending = await createAccount('Invited Admin', 'admin', { organizationId: orgA._id });
        await Membership.create({
          userId: pending._id,
          organizationId: orgA._id,
          role: 'admin',
          status: 'invited'
        });
        assert.equal((await api('/api/admin/overview', { actor: pending })).status, 403);

        const membershipOnly = await createAccount('Membership Only Admin', 'admin');
        await Membership.create({
          userId: membershipOnly._id,
          organizationId: orgA._id,
          role: 'admin',
          status: 'active'
        });
        assert.equal(
          (await resolveOrganizationContext(membershipOnly)).organizationId,
          String(orgA._id)
        );

        await Organization.updateOne({ _id: owned._id }, { $set: { isSuspended: true } });
        await User.updateOne({ _id: fallback._id }, { $set: { organizationId: owned._id } });
        assert.equal((await api('/api/admin/overview', { actor: fallback })).status, 403);
        assert.equal(
          String((await User.findById(fallback._id).lean()).organizationId),
          String(owned._id)
        );

        for (const actor of [actors.activeDirectAdminA, actors.affiliationOnlyAdminA]) {
          assert.equal((await api('/api/admin/jobs', { actor, body: {} })).status, 400);
          assert.equal(
            (
              await api(`/api/admin-console/teams/${teamB1._id}`, {
                actor,
                method: 'PATCH',
                body: { description: 'forbidden cross-org' }
              })
            ).status,
            404
          );
        }
        assert.notEqual(
          (await Team.findById(teamB1._id).lean()).description,
          'forbidden cross-org'
        );
        evidence.authorityBoundaries = {
          forgedClaimsIgnored: true,
          inactiveDenied: true,
          revokedOwnerCannotFallback: true,
          invitedDenied: true,
          membershipOnlySupported: true,
          suspendedCannotFallback: true,
          crossOrganizationDenied: true,
          invalidJobInput: 400
        };
      }
    );

    await Promise.allSettled([...pendingAudits]);
    evidence.telemetry = {
      emailAttemptCount: emailAttempts.length,
      auditWriteErrors
    };
    assert.equal(auditWriteErrors.length, 0);

    fs.writeFileSync(
      path.join(
        root,
        process.env.DPA_ADMIN_REMEDIATION_EVIDENCE_DIR || 'backend/verification/admin/p1.6c.3.1',
        process.env.DPA_REPRODUCE ? 'before-backend-evidence.json' : 'backend-evidence.json'
      ),
      JSON.stringify(evidence, null, 2) + '\n'
    );
  }
);
