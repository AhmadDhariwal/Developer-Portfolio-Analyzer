'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

const OUT_DIR = __dirname;
const EVIDENCE_PATH = path.join(OUT_DIR, 'independent-deletion-evidence.json');

test(
  'Independent P1.7B.2C transactional deletion, continuity, concurrency and regression acceptance',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const savedEnv = { ...process.env };
    const tempImageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p17b2c1-images-'));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    process.env.NODE_ENV = 'test';
    process.env.RECRUITER_SUMMARY_CACHE_TTL_SECONDS = '0';
    process.env.PUBLIC_IMAGE_STORAGE_ROOT = tempImageRoot;

    const settings = require('../../../src/modules/super-admin/services/platformSettingsService');
    let mongo;
    let server;

    const report = {
      generatedAt: null,
      productionDatabaseUsed: false,
      mongoUriScheme: '127.0.0.1-disposable-replica-set',
      platformDeletionAndAuthBlock: null,
      injectedRollbacks: [],
      ownershipAndAdminContinuity: null,
      concurrencyCases: {},
      superAdminProtection: null,
      selfServiceHttpDeletion: null,
      priorP17b2aAnd2bContracts: null,
      cleanup: null
    };

    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        if (mongo) report.cleanup = await mongo.stop();
        fs.rmSync(tempImageRoot, { recursive: true, force: true });
        report.generatedAt = new Date().toISOString();
        fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }
    });

    mongo = await startMongo({ replicaSet: 'p17b2c1-independent-deletion' });

    const User = require('../../../src/modules/auth/models/user');
    const Organization = require('../../../src/modules/admin/models/organization');
    const Team = require('../../../src/modules/admin/models/team');
    const Membership = require('../../../src/modules/admin/models/membership');
    const Invitation = require('../../../src/modules/admin/models/invitation');
    const AuditLog = require('../../../src/modules/admin/models/auditLog');
    const Job = require('../../../src/modules/recruiter/models/Job');
    const Application = require('../../../src/modules/jobs/models/jobApplication');
    const Analysis = require('../../../src/modules/skill-gap/models/analysis');
    const Connection = require('../../../src/modules/integrations/models/integrationConnection');
    const Insight = require('../../../src/modules/integrations/models/integrationInsight');
    const Log = require('../../../src/modules/integrations/models/integrationSyncLog');
    const LinkedProfile = require('../../../src/modules/integrations/models/integrationLinkedProfile');
    const IntegrationGovernanceState = require('../../../src/modules/integrations/models/integrationGovernanceState');
    const AccountDeletionCleanup = require('../../../src/modules/auth/models/accountDeletionCleanup');
    const Settings = require('../../../src/modules/super-admin/models/platformSettings');
    const superDeletion = require('../../../src/modules/super-admin/services/accountDeletionService');
    const { sign } = require('../../../src/modules/auth/utils/authSessionToken');
    const { protect } = require('../../../src/core/middleware/authmiddleware');

    const trackedModels = [
      User,
      Organization,
      Team,
      Membership,
      Invitation,
      AuditLog,
      Job,
      Application,
      Analysis,
      Connection,
      Insight,
      Log,
      LinkedProfile,
      IntegrationGovernanceState,
      AccountDeletionCleanup,
      Settings
    ];

    await mongoose.connect(mongo.uri);
    for (const Model of trackedModels) await Model.init();
    await Settings.create({
      scope: 'global',
      recruiter: { candidateVisibility: 'organization', enableRecruiterAccess: true },
      organization: {
        ...settings.DEFAULT_SETTINGS.organization,
        recruiterLimitPerOrg: 100,
        allowOrgCreation: true
      }
    });
    await settings.startSettingsSynchronization();

    const app = express();
    app.use(express.json());
    app.get('/probe/session', protect, (req, res) =>
      res.json({ ok: true, id: String(req.user._id) })
    );
    app.use('/api/auth', require('../../../src/modules/auth/auth.routes'));
    app.use('/api/profile', require('../../../src/modules/profile/profile.routes'));
    app.use(
      '/api/super-admin',
      require('../../../src/modules/super-admin/routes/super-admin.routes')
    );
    app.use('/api/admin', require('../../../src/modules/admin/routes/admin.routes'));
    app.use('/api/admin-console', require('../../../src/modules/admin/routes/adminConsole.routes'));
    app.use('/api/tenant', require('../../../src/modules/admin/routes/tenant.routes'));
    app.use('/api/recruiter', require('../../../src/modules/recruiter/routes/recruiter.routes'));
    app.use(
      '/api/recruiter-hub',
      require('../../../src/modules/recruiter/routes/hub/recruiterHubRoutes')
    );

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;

    let seq = 0;
    const rawPassword = 'Valid-Acceptance-Pass#2026';
    const hashedPassword = await bcrypt.hash(rawPassword, 10);

    const createUser = (role = 'recruiter', extra = {}) =>
      User.create({
        name: `Fixture User ${++seq}`,
        email: `p17b2c1-${seq}@fixture.test`,
        password: hashedPassword,
        providers: ['local'],
        isVerified: true,
        isActive: true,
        role,
        ...extra
      });

    const operator = await createUser('super_admin');

    const createOrg = (extra = {}) =>
      Organization.create({
        name: `Org ${++seq}`,
        slug: `org-${seq}`,
        ownerId: operator._id,
        createdBy: operator._id,
        ...extra
      });

    const createTeam = (org) =>
      Team.create({
        organizationId: org._id,
        name: `Team ${++seq}`,
        slug: `team-${seq}`,
        createdBy: operator._id
      });

    const createMembership = (account, org, extra = {}) =>
      Membership.create({
        organizationId: org._id,
        userId: account._id,
        role: 'member',
        status: 'active',
        ...extra
      });

    const createInvite = (account, org, extra = {}) =>
      Invitation.create({
        organizationId: org._id,
        email: account.email,
        invitedBy: operator._id,
        role: 'recruiter',
        status: 'pending',
        token: randomBytes(24).toString('hex'),
        expiresAt: new Date(Date.now() + 3600000),
        ...extra
      });

    const seedIntegrations = async (account) => {
      for (const Model of [Connection, Insight, Log, LinkedProfile]) {
        await Model.collection.insertOne({
          userId: account._id,
          provider: 'github',
          status: 'connected'
        });
      }
    };

    const req = async (routePath, actor = operator, method = 'GET', body) => {
      const headers = { 'Content-Type': 'application/json' };
      if (actor) {
        headers.Authorization = `Bearer ${typeof actor === 'string' ? actor : sign(actor)}`;
      }
      const response = await fetch(`${origin}${routePath}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      return { status: response.status, data: await response.json() };
    };

    const snapshot = () =>
      Promise.all(trackedModels.map((M) => M.collection.find({}).sort({ _id: 1 }).toArray()));

    await t.test(
      '1. Atomic deletion, cleanup, post-delete login/JWT denial and historical retention',
      async () => {
        const org = await createOrg();
        const target = await createUser('recruiter', { organizationId: org._id });
        const bystander = await createUser('recruiter', { organizationId: org._id });
        const teamDoc = await createTeam(org);
        await createMembership(target, org);
        await createMembership(target, org, { teamId: teamDoc._id, status: 'disabled' });
        await createMembership(bystander, org);

        const pendingInvite = await createInvite(target, org);
        const acceptedInvite = await createInvite(target, org, {
          status: 'accepted',
          acceptedBy: target._id
        });
        const nonRecruiterInvite = await createInvite(target, org, { role: 'member' });
        const outboundInvite = await createInvite(bystander, org, { invitedBy: target._id });

        await seedIntegrations(target);
        await seedIntegrations(bystander);

        const job = await Job.create({
          organizationId: org._id,
          recruiterId: target._id,
          title: 'Preserved platform job',
          status: 'open'
        });
        await Application.create({
          _id: 'p17b2c1-private-app',
          organizationId: org._id,
          organizationName: org.name,
          recruiterId: target._id,
          jobId: job._id,
          applicantId: bystander._id,
          applicantName: bystander.name,
          jobTitle: job.title,
          resume: { fileName: 'cv.pdf' },
          resumeBytes: Buffer.from('private-resume-bytes'),
          consent: { version: 'direct-apply-v1', submittedAt: new Date() }
        });
        await AuditLog.create({
          actor: target._id,
          organizationId: org._id,
          action: 'HISTORICAL_AUDIT',
          method: 'POST',
          route: '/fixture',
          statusCode: 200
        });
        await Analysis.collection.insertOne({ userId: target._id, note: 'retained' });

        const preDeleteLogin = await req('/api/auth/login', null, 'POST', {
          email: target.email,
          password: rawPassword
        });
        assert.equal(preDeleteLogin.status, 200);
        const oldJwt = preDeleteLogin.data.token;
        assert.equal((await req('/probe/session', oldJwt)).status, 200);

        const retainedBefore = await Promise.all(
          [Job, Application, AuditLog, Analysis].map((M) =>
            M.collection.find({}).sort({ _id: 1 }).toArray()
          )
        );
        const preservedInvitesBefore = await Invitation.collection
          .find({ _id: { $in: [acceptedInvite._id, nonRecruiterInvite._id, outboundInvite._id] } })
          .sort({ _id: 1 })
          .toArray();

        const delRes = await req(`/api/super-admin/users/${target._id}`, operator, 'DELETE');
        assert.equal(delRes.status, 200);
        assert.deepEqual(delRes.data, { message: 'User deleted successfully.' });

        assert.equal(await User.exists({ _id: target._id }), null);
        assert.equal(await Membership.countDocuments({ userId: target._id }), 0);
        for (const M of [Connection, Insight, Log, LinkedProfile]) {
          assert.equal(await M.countDocuments({ userId: target._id }), 0);
          assert.equal(await M.countDocuments({ userId: bystander._id }), 1);
        }
        assert.equal((await Invitation.findById(pendingInvite._id)).status, 'revoked');
        assert.deepEqual(
          await Invitation.collection
            .find({
              _id: { $in: [acceptedInvite._id, nonRecruiterInvite._id, outboundInvite._id] }
            })
            .sort({ _id: 1 })
            .toArray(),
          preservedInvitesBefore
        );
        assert.deepEqual(
          await Promise.all(
            [Job, Application, AuditLog, Analysis].map((M) =>
              M.collection.find({}).sort({ _id: 1 }).toArray()
            )
          ),
          retainedBefore
        );

        const staleJwtRes = await req('/probe/session', oldJwt);
        assert.equal(staleJwtRes.status, 401);
        const postDeleteLogin = await req('/api/auth/login', null, 'POST', {
          email: target.email,
          password: rawPassword
        });
        assert.equal(postDeleteLogin.status, 401);
        assert.equal(
          (await req(`/api/super-admin/users/${target._id}`, operator, 'DELETE')).status,
          404
        );

        const missingOrgAdmin = await createUser('admin');
        await createMembership(
          missingOrgAdmin,
          { _id: new mongoose.Types.ObjectId() },
          { role: 'admin' }
        );
        assert.equal(
          (await req(`/api/super-admin/users/${missingOrgAdmin._id}`, operator, 'DELETE')).status,
          200
        );
        assert.equal(await Membership.countDocuments({ userId: missingOrgAdmin._id }), 0);

        report.platformDeletionAndAuthBlock = {
          deleteStatus: 200,
          repeatedDeleteStatus: 404,
          oldJwtAfterDeletionStatus: staleJwtRes.status,
          postDeleteLoginStatus: postDeleteLogin.status,
          targetMembershipsRemaining: 0,
          pendingRecruiterInviteStatus: 'revoked',
          historicalInvitesPreserved: true,
          retainedRecordsByteIdentical: true,
          bystanderDataPreserved: true,
          missingOrgStaleMembershipCleaned: true
        };
      }
    );

    await t.test(
      '2. Injected mid-transaction failures restore all collections and preserve sessions',
      async () => {
        const faults = [
          { name: 'membership_deleteMany', model: Membership, method: 'deleteMany' },
          { name: 'invitation_updateMany', model: Invitation, method: 'updateMany' },
          { name: 'user_deleteOne', model: User, method: 'deleteOne' }
        ];
        for (const item of faults) {
          const org = await createOrg();
          const account = await createUser('recruiter', { organizationId: org._id });
          await createMembership(account, org);
          await createInvite(account, org);
          await seedIntegrations(account);

          const before = await snapshot();
          const token = sign(account);
          const mock = t.mock.method(item.model, item.method, (...args) => {
            const opts = args[args.length - 1];
            assert.ok(opts?.session?.inTransaction());
            throw new Error(`Injected ${item.name} failure`);
          });

          try {
            const failRes = await req(`/api/super-admin/users/${account._id}`, operator, 'DELETE');
            assert.equal(failRes.status, 500);
          } finally {
            mock.mock.restore();
          }

          assert.deepEqual(await snapshot(), before);
          assert.equal((await req('/probe/session', token)).status, 200);
          const loginAfterFailure = await req('/api/auth/login', null, 'POST', {
            email: account.email,
            password: rawPassword
          });
          assert.equal(loginAfterFailure.status, 200);
          report.injectedRollbacks.push({
            stage: item.name,
            deleteStatus: 500,
            allCollectionsRestored: true,
            oldJwtStillValid: 200,
            loginStillWorks: 200
          });
        }
      }
    );

    await t.test(
      '3. Canonical ownership and last active direct Admin continuity remain protected',
      async () => {
        const results = { ownerProtected: [], continuityProtected: null };
        for (const suspended of [false, true]) {
          const owner = await createUser('admin');
          const org = await createOrg({ ownerId: owner._id, isSuspended: suspended });
          await createMembership(owner, org, { role: 'admin' });
          const backupAdmin = await createUser('admin', { organizationId: org._id });
          await createMembership(backupAdmin, org, { role: 'admin' });

          const actions = [
            [
              'platform_delete',
              () => req(`/api/super-admin/users/${owner._id}`, operator, 'DELETE')
            ],
            [
              'patch_deactivate',
              () =>
                req(`/api/super-admin/users/${owner._id}`, operator, 'PATCH', { isActive: false })
            ],
            [
              'toggle_deactivate',
              () => req(`/api/super-admin/users/${owner._id}/toggle-active`, operator, 'PATCH', {})
            ],
            ['self_service_delete', () => req('/api/profile/me', owner, 'DELETE')]
          ];

          for (const [label, exec] of actions) {
            const before = await snapshot();
            const res = await exec();
            assert.equal(res.status, 409, `${label} suspended=${suspended}`);
            assert.deepEqual(await snapshot(), before);
            results.ownerProtected.push({ label, suspended, status: res.status, preserved: true });
          }
        }

        const org = await createOrg();
        const soleAdmin = await createUser('admin', { organizationId: org._id });
        const inactivePeer = await createUser('admin', {
          organizationId: org._id,
          isActive: false
        });
        const teamOnlyPeer = await createUser('admin', { organizationId: org._id });
        await createMembership(soleAdmin, org, { role: 'admin' });
        await createMembership(inactivePeer, org, { role: 'admin' });
        await createMembership(teamOnlyPeer, org, {
          teamId: (await createTeam(org))._id,
          role: 'admin'
        });

        for (const exec of [
          () => req(`/api/super-admin/users/${soleAdmin._id}`, operator, 'DELETE'),
          () =>
            req(`/api/super-admin/users/${soleAdmin._id}`, operator, 'PATCH', { isActive: false }),
          () => req(`/api/super-admin/users/${soleAdmin._id}/toggle-active`, operator, 'PATCH', {}),
          () => req('/api/profile/me', soleAdmin, 'DELETE')
        ]) {
          const before = await snapshot();
          const res = await exec();
          assert.equal(res.status, 409);
          assert.deepEqual(await snapshot(), before);
        }

        await User.updateOne({ _id: inactivePeer._id }, { $set: { isActive: true } });
        const deactRes = await req(`/api/super-admin/users/${soleAdmin._id}`, operator, 'PATCH', {
          isActive: false
        });
        assert.equal(deactRes.status, 200);
        assert.equal((await User.findById(soleAdmin._id)).sessionRevision, 1);
        const delRes = await req(`/api/super-admin/users/${soleAdmin._id}`, operator, 'DELETE');
        assert.equal(delRes.status, 200);

        results.continuityProtected = {
          soleActiveDirectBlocked409: true,
          inactiveAndTeamOnlyInsufficient: true,
          withSurvivingDirectAdminDeactivateStatus: deactRes.status,
          withSurvivingDirectAdminDeleteStatus: delRes.status
        };
        report.ownershipAndAdminContinuity = results;
      }
    );

    await t.test(
      '4. Real concurrent races: deletion, Admin Console assignment, org creation, invitation acceptance, and ownership transfer',
      async () => {
        const org = await createOrg();
        const orgOwnerAdmin = await createUser('admin', { organizationId: org._id });
        await createMembership(orgOwnerAdmin, org, { role: 'admin' });
        const teamDoc = await createTeam(org);

        const consoleRaceRuns = [];
        for (let i = 0; i < 3; i++) {
          const rec = await createUser('recruiter', { organizationId: org._id });
          const [delRes, consoleAssignRes] = await Promise.all([
            req(`/api/super-admin/users/${rec._id}`, operator, 'DELETE'),
            req(`/api/admin-console/teams/${teamDoc._id}/recruiters`, orgOwnerAdmin, 'POST', {
              recruiterId: String(rec._id)
            })
          ]);
          assert.equal(delRes.status, 200);
          assert.ok([201, 404].includes(consoleAssignRes.status));
          assert.equal(await Membership.countDocuments({ userId: rec._id }), 0);
          assert.equal(await User.exists({ _id: rec._id }), null);
          consoleRaceRuns.push({
            deleteStatus: delRes.status,
            assignStatus: consoleAssignRes.status
          });
        }

        const orgCreateRaceRuns = [];
        for (let i = 0; i < 3; i++) {
          const dev = await createUser('developer');
          const slug = `race-org-${Date.now()}-${i}`;
          const [delRes, createOrgRes] = await Promise.all([
            req(`/api/super-admin/users/${dev._id}`, operator, 'DELETE'),
            req('/api/tenant/organizations', dev, 'POST', {
              name: `Race Org ${i}`,
              slug
            })
          ]);
          const createdOrg = await Organization.findOne({ slug }).lean();
          const remainingUser = await User.findById(dev._id).lean();
          const memberships = await Membership.find({ userId: dev._id }).lean();
          if (delRes.status === 200) {
            assert.ok([401, 409].includes(createOrgRes.status), JSON.stringify(createOrgRes));
            assert.equal(remainingUser, null);
            assert.equal(createdOrg, null);
            assert.equal(memberships.length, 0);
          } else {
            assert.equal(delRes.status, 409);
            assert.equal(createOrgRes.status, 201);
            assert.ok(remainingUser && createdOrg);
            assert.equal(String(createdOrg.ownerId), String(dev._id));
            assert.equal(memberships.length, 1);
          }
          orgCreateRaceRuns.push({
            deleteStatus: delRes.status,
            createOrgStatus: createOrgRes.status,
            invariantHeld: true
          });
        }

        const inviteRaceRuns = [];
        for (let i = 0; i < 2; i++) {
          const recipient = await createUser('developer', { organizationId: org._id });
          const inv = await createInvite(recipient, org);
          const [delRes, accRes] = await Promise.all([
            req(`/api/super-admin/users/${recipient._id}`, operator, 'DELETE'),
            req(`/api/tenant/invitations/accept/${inv.token}`, recipient, 'POST', {})
          ]);
          assert.ok([200, 409].includes(delRes.status));
          assert.ok([200, 400, 401, 403].includes(accRes.status));
          if (delRes.status === 409) {
            assert.equal(accRes.status, 200);
            assert.equal(
              (await req(`/api/super-admin/users/${recipient._id}`, operator, 'DELETE')).status,
              200
            );
          }
          assert.equal(await User.exists({ _id: recipient._id }), null);
          assert.equal(await Membership.countDocuments({ userId: recipient._id }), 0);
          assert.equal((await req('/probe/session', recipient)).status, 401);
          inviteRaceRuns.push({
            deleteStatus: delRes.status,
            acceptStatus: accRes.status,
            orphanMemberships: 0
          });
        }

        const a1 = await createUser('admin', { organizationId: org._id });
        const a2 = await createUser('admin', { organizationId: org._id });
        const isolatedOrg = await createOrg();
        await createMembership(a1, isolatedOrg, { role: 'admin' });
        await createMembership(a2, isolatedOrg, { role: 'admin' });
        const competingDeletes = (
          await Promise.all([
            req(`/api/super-admin/users/${a1._id}`, operator, 'DELETE'),
            req(`/api/super-admin/users/${a2._id}`, operator, 'DELETE')
          ])
        )
          .map((r) => r.status)
          .sort();
        assert.deepEqual(competingDeletes, [200, 409]);

        const staleTarget = await createUser('recruiter');
        await User.updateOne({ _id: staleTarget._id }, { $inc: { sessionRevision: 1 } });
        await assert.rejects(
          () => superDeletion.deleteAccount(staleTarget.toObject()),
          (err) => (err.statusCode || err.status) === 409
        );
        assert.ok(await User.exists({ _id: staleTarget._id }));

        report.concurrencyCases = {
          adminConsoleAssignmentVsDeletion: consoleRaceRuns,
          orgCreationVsDeletion: orgCreateRaceRuns,
          recipientAcceptanceVsDeletion: inviteRaceRuns,
          competingAdminDeletions: competingDeletes,
          staleSnapshotRejectedStatus: 409
        };
      }
    );

    await t.test('5. Super Admin protection and self-service HTTP retention', async () => {
      const peerSuper = await createUser('super_admin');
      for (const target of [operator, peerSuper]) {
        const before = await snapshot();
        assert.equal(
          (await req(`/api/super-admin/users/${target._id}`, operator, 'DELETE')).status,
          403
        );
        assert.equal(
          (
            await req(`/api/super-admin/users/${target._id}`, operator, 'PATCH', {
              isActive: false
            })
          ).status,
          403
        );
        assert.equal(
          (await req(`/api/super-admin/users/${target._id}/toggle-active`, operator, 'PATCH', {}))
            .status,
          403
        );
        assert.deepEqual(await snapshot(), before);
      }

      const org = await createOrg();
      const member = await createUser('recruiter', { organizationId: org._id });
      const applicant = await createUser('developer', { organizationId: org._id });
      await createMembership(member, org);
      await Analysis.collection.insertOne({ userId: member._id, kind: 'owned-analysis' });
      const job = await Job.create({
        organizationId: org._id,
        recruiterId: member._id,
        title: 'Self-delete closed job',
        status: 'open'
      });
      await Application.create({
        _id: 'p17b2c1-self-app',
        organizationId: org._id,
        organizationName: org.name,
        recruiterId: member._id,
        jobId: job._id,
        applicantId: applicant._id,
        applicantName: applicant.name,
        jobTitle: job.title,
        resume: { fileName: 'app.pdf' },
        resumeBytes: Buffer.from('immutable'),
        consent: { version: 'direct-apply-v1', submittedAt: new Date() }
      });
      await AuditLog.create({
        actor: member._id,
        organizationId: org._id,
        action: 'SELF_DELETE_AUDIT',
        method: 'POST',
        route: '/fixture',
        statusCode: 200
      });

      const appAndAuditBefore = await Promise.all(
        [Application, AuditLog].map((M) => M.collection.find({}).sort({ _id: 1 }).toArray())
      );
      const token = sign(member);
      const selfDel = await req('/api/profile/me', token, 'DELETE');
      assert.equal(selfDel.status, 200);
      assert.equal(await User.exists({ _id: member._id }), null);
      assert.equal(await Membership.countDocuments({ userId: member._id }), 0);
      assert.equal(await Analysis.countDocuments({ userId: member._id }), 0);
      const retainedJob = await Job.findById(job._id).lean();
      assert.equal(retainedJob.status, 'closed');
      assert.equal(String(retainedJob.recruiterId), String(member._id));
      assert.deepEqual(
        await Promise.all(
          [Application, AuditLog].map((M) => M.collection.find({}).sort({ _id: 1 }).toArray())
        ),
        appAndAuditBefore
      );
      assert.equal((await req('/probe/session', token)).status, 401);
      assert.equal(
        (
          await req('/api/auth/login', null, 'POST', {
            email: member.email,
            password: rawPassword
          })
        ).status,
        401
      );

      report.superAdminProtection = { selfAndPeerProtectedStatus: 403, preserved: true };
      report.selfServiceHttpDeletion = {
        status: selfDel.status,
        userDeleted: true,
        membershipsDeleted: true,
        analysisDeleted: true,
        jobRetainedAndClosed: true,
        applicationAndAuditByteIdentical: true,
        oldJwtStatusAfterDelete: 401,
        loginAfterDeleteStatus: 401
      };
    });

    await t.test('6. P1.7B.2A and P1.7B.2B contracts remain intact', async () => {
      const orgA = await createOrg();
      const orgB = await createOrg();
      const rec = await createUser('recruiter', { organizationId: orgA._id });
      await createMembership(rec, orgA);
      await createMembership(rec, orgB, { status: 'disabled' });

      const jwt1 = sign(rec);
      assert.equal((await req('/probe/session', jwt1)).status, 200);
      const deact = await req(
        `/api/super-admin/users/${rec._id}/toggle-active`,
        operator,
        'PATCH',
        {}
      );
      assert.equal(deact.status, 200);
      assert.equal((await req('/probe/session', jwt1)).status, 401);
      const react = await req(
        `/api/super-admin/users/${rec._id}/toggle-active`,
        operator,
        'PATCH',
        {}
      );
      assert.equal(react.status, 200);
      assert.equal((await req('/probe/session', jwt1)).status, 401);

      const loginAfterReact = await req('/api/auth/login', null, 'POST', {
        email: rec.email,
        password: rawPassword
      });
      assert.equal(loginAfterReact.status, 200);
      const jwt2 = loginAfterReact.data.token;

      const moveRes = await req(`/api/super-admin/users/${rec._id}`, operator, 'PATCH', {
        organizationId: String(orgB._id)
      });
      assert.equal(moveRes.status, 200);
      assert.equal((await req('/probe/session', jwt2)).status, 401);
      assert.equal(
        await Membership.countDocuments({
          userId: rec._id,
          organizationId: orgA._id,
          status: 'active'
        }),
        0
      );
      const movedUser = await User.findById(rec._id).lean();
      assert.equal((await req('/api/recruiter/dashboard', movedUser)).status, 403);
      assert.equal((await req('/api/recruiter-hub/jobs', movedUser)).status, 403);

      report.priorP17b2aAnd2bContracts = {
        deactivateSessionRevoked: 401,
        reactivateOldJwtRemainsInvalid: 401,
        freshLoginAfterReactivation: 200,
        moveOldJwtInvalidated: 401,
        sourceActiveMembershipsAfterMove: 0,
        movedDisabledDirectLegacyDashboardStatus: 403,
        movedDisabledDirectHubStatus: 403
      };
    });
  }
);
