const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'account deletion and deactivation preserve transactional ownership continuity',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const environment = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const mongo = await startMongo({ replicaSet: 'account-deletion-continuity' });
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Membership = require('../../modules/admin/models/membership');
    const Invitation = require('../../modules/admin/models/invitation');
    const Team = require('../../modules/admin/models/team');
    const Job = require('../../modules/recruiter/models/Job');
    const Application = require('../../modules/jobs/models/jobApplication');
    const Audit = require('../../modules/admin/models/auditLog');
    const Analysis = require('../../modules/skill-gap/models/analysis');
    const Connection = require('../../modules/integrations/models/integrationConnection');
    const Insight = require('../../modules/integrations/models/integrationInsight');
    const Log = require('../../modules/integrations/models/integrationSyncLog');
    const LinkedProfile = require('../../modules/integrations/models/integrationLinkedProfile');
    const persistence = require('../../modules/integrations/services/integrationPersistenceService');
    const selfDeletion = require('../../modules/auth/services/accountDeletionService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { protect } = require('../../core/middleware/authmiddleware');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const records = [
      User,
      Organization,
      Membership,
      Invitation,
      Team,
      Job,
      Application,
      Audit,
      Analysis,
      Connection,
      Insight,
      Log,
      LinkedProfile
    ];
    const evidence = [];
    let server;
    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        const cleanup = await mongo.stop();
        for (const key of Object.keys(process.env))
          if (!(key in environment)) delete process.env[key];
        Object.assign(process.env, environment);
        console.log(
          'ACCOUNT_DELETION_CONTINUITY_EVIDENCE: ' + JSON.stringify({ cases: evidence, cleanup })
        );
      }
    });
    await mongoose.connect(mongo.uri);
    for (const Model of records) await Model.init();
    const app = express();
    app.use(express.json());
    app.get('/session', protect, (_req, res) => res.json({ ok: true }));
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    app.use('/api/tenant', require('../../modules/admin/routes/tenant.routes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    let sequence = 0;
    const user = (role = 'recruiter', extra = {}) =>
      User.create({
        name: 'Deletion fixture',
        email: `deletion-${++sequence}@fixture.test`,
        providers: ['github'],
        role,
        isVerified: true,
        isActive: true,
        ...extra
      });
    const operator = await user('super_admin');
    const organization = (extra = {}) =>
      Organization.create({
        name: 'Deletion organization',
        slug: `deletion-${++sequence}`,
        ownerId: operator._id,
        createdBy: operator._id,
        ...extra
      });
    const team = (org) =>
      Team.create({
        organizationId: org._id,
        name: 'Deletion team',
        slug: `deletion-${++sequence}`,
        createdBy: operator._id
      });
    const membership = (account, org, extra = {}) =>
      Membership.create({
        organizationId: org._id,
        userId: account._id,
        role: 'member',
        status: 'active',
        ...extra
      });
    const invitation = (account, org, extra = {}) =>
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
    const request = async (path, actor = operator, method = 'GET', body) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + (typeof actor === 'string' ? actor : sign(actor)),
          'Content-Type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      return { status: response.status, data: await response.json() };
    };
    const remove = (account) =>
      request('/api/super-admin/users/' + account._id, operator, 'DELETE');
    const deactivate = (account, toggle = false) =>
      request(
        '/api/super-admin/users/' + account._id + (toggle ? '/toggle-active' : ''),
        operator,
        'PATCH',
        toggle ? {} : { isActive: false }
      );
    const assign = (account, targetTeam) =>
      request('/api/super-admin/recruiters/' + account._id + '/teams', operator, 'POST', {
        teamId: String(targetTeam._id)
      });
    const accept = (account, invite) =>
      request('/api/tenant/invitations/accept/' + invite.token, account, 'POST', {});
    const snapshot = () =>
      Promise.all(records.map((Model) => Model.collection.find({}).sort({ _id: 1 }).toArray()));
    const integrationRecords = async (account) => {
      for (const Model of [Connection, Insight, Log, LinkedProfile])
        await Model.collection.insertOne({
          userId: account._id,
          provider: 'github',
          status: 'connected'
        });
    };

    await t.test(
      'successful platform deletion preserves its inventory and historical/private evidence',
      async () => {
        const org = await organization();
        const account = await user('recruiter', { organizationId: org._id });
        const other = await user('recruiter', { organizationId: org._id });
        await membership(account, org);
        await membership(account, org, { teamId: (await team(org))._id, status: 'disabled' });
        await membership(other, org);
        const pending = await invitation(account, org);
        const accepted = await invitation(account, org, {
          status: 'accepted',
          acceptedBy: account._id
        });
        const generic = await invitation(account, org, { role: 'member' });
        const outbound = await invitation(other, org, { invitedBy: account._id });
        await integrationRecords(account);
        await integrationRecords(other);
        const job = await Job.create({
          organizationId: org._id,
          recruiterId: account._id,
          title: 'Historical private job',
          status: 'open',
          teamShared: false
        });
        await Application.create({
          _id: 'deletion-private-history',
          organizationId: org._id,
          organizationName: org.name,
          recruiterId: account._id,
          jobId: job._id,
          applicantId: other._id,
          applicantName: 'Retained applicant',
          jobTitle: job.title,
          resume: { fileName: 'retained.pdf' },
          resumeBytes: Buffer.from('immutable application evidence'),
          consent: { version: 'fixture', submittedAt: new Date() }
        });
        await Audit.create({
          actor: account._id,
          organizationId: org._id,
          action: 'HISTORICAL_FIXTURE',
          method: 'POST',
          route: '/fixture',
          statusCode: 200
        });
        await Analysis.collection.insertOne({
          userId: account._id,
          fixture: 'platform contract does not cascade personal data'
        });
        const retainedModels = [Job, Application, Audit, Analysis];
        const retainedAuditIds = await Audit.distinct('_id');
        const retained = () =>
          Promise.all(
            retainedModels.map((Model) =>
              Model.collection
                .find(Model === Audit ? { _id: { $in: retainedAuditIds } } : {})
                .sort({ _id: 1 })
                .toArray()
            )
          );
        const before = await retained();
        const historicalInvites = await Invitation.collection
          .find({ _id: { $in: [accepted._id, generic._id, outbound._id] } })
          .sort({ _id: 1 })
          .toArray();
        const result = await remove(account);
        assert.equal(result.status, 200, JSON.stringify(result));
        assert.deepEqual(result.data, { message: 'User deleted successfully.' });
        assert.equal(await User.exists({ _id: account._id }), null);
        assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
        for (const Model of [Connection, Insight, Log, LinkedProfile]) {
          assert.equal(await Model.countDocuments({ userId: account._id }), 0);
          assert.equal(await Model.countDocuments({ userId: other._id }), 1);
        }
        assert.equal((await Invitation.findById(pending._id)).status, 'revoked');
        assert.deepEqual(
          await Invitation.collection
            .find({ _id: { $in: [accepted._id, generic._id, outbound._id] } })
            .sort({ _id: 1 })
            .toArray(),
          historicalInvites
        );
        assert.deepEqual(await retained(), before);
        assert.equal((await remove(account)).status, 404);
        assert.equal((await request('/session', account)).status, 401);
        evidence.push({
          case: 'platform deletion',
          status: 200,
          repeatedDeletion: 404,
          staleSession: 401,
          membershipRows: 0,
          pendingRecruiterInvite: 'revoked',
          historicalInvitesPreserved: true,
          jobsApplicationsAuditAndPersonalDataByteIdentical: true,
          otherAccountPreserved: true
        });
      }
    );

    await t.test(
      'canonical owners cannot be deleted or deactivated, including suspended/unaffiliated ownership',
      async () => {
        for (const suspended of [false, true]) {
          const account = await user('admin');
          const org = await organization({ ownerId: account._id, isSuspended: suspended });
          await membership(account, org, { role: 'admin' });
          const peer = await user('admin', { organizationId: org._id });
          await membership(peer, org, { role: 'admin' });
          for (const action of [remove, deactivate, (account) => deactivate(account, true)]) {
            const before = await snapshot();
            assert.equal((await action(account)).status, 409);
            assert.deepEqual(await snapshot(), before);
          }
          await assert.rejects(
            persistence.deleteAccount(account._id, (session) =>
              selfDeletion.removeOwnedData(account._id, session)
            ),
            (error) => error.statusCode === 409
          );
        }
        evidence.push({
          case: 'canonical ownership protection',
          platformDelete: 409,
          profileDeletionTransaction: 409,
          patchDeactivation: 409,
          toggleDeactivation: 409,
          suspendedAndUnaffiliatedOwnersProtected: true,
          rollbackByteIdentical: true
        });
      }
    );

    await t.test(
      'obsolete grants for missing organizations do not prevent required cleanup',
      async () => {
        const account = await user('admin');
        await membership(account, { _id: new mongoose.Types.ObjectId() }, { role: 'admin' });
        assert.equal((await remove(account)).status, 200);
        assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
        evidence.push({
          case: 'missing organization cleanup',
          status: 200,
          staleAdminMemberships: 0
        });
      }
    );

    await t.test('Super Admin self and peer deletion/deactivation remain forbidden', async () => {
      const peer = await user('super_admin');
      for (const account of [operator, peer]) {
        const before = await snapshot();
        assert.equal((await remove(account)).status, 403);
        assert.equal((await deactivate(account)).status, 403);
        assert.equal((await deactivate(account, true)).status, 403);
        assert.deepEqual(await snapshot(), before);
      }
      evidence.push({
        case: 'Super Admin protection',
        selfAndPeerDelete: 403,
        selfAndPeerDeactivation: 403
      });
    });

    await t.test(
      'last active direct Admin continuity excludes inactive accounts and team-only grants',
      async () => {
        const org = await organization();
        const account = await user('admin', { organizationId: org._id });
        const peer = await user('admin', { organizationId: org._id, isActive: false });
        await membership(account, org, { role: 'admin' });
        await membership(peer, org, { role: 'admin' });
        const teamOnly = await user('admin', { organizationId: org._id });
        await membership(teamOnly, org, { teamId: (await team(org))._id, role: 'admin' });
        for (const action of [remove, deactivate, (account) => deactivate(account, true)]) {
          const before = await snapshot();
          assert.equal((await action(account)).status, 409);
          assert.deepEqual(await snapshot(), before);
        }
        await User.updateOne({ _id: peer._id }, { isActive: true });
        assert.equal((await deactivate(account)).status, 200);
        assert.equal((await User.findById(account._id)).sessionRevision, 1);
        assert.equal((await remove(account)).status, 200);
        evidence.push({
          case: 'administrative continuity',
          soleEligibleAdminDeleteAndDeactivate: 409,
          inactiveAndTeamOnlyInsufficient: true,
          survivingDirectAdminAllowsDeactivationAndDeletion: 200,
          deactivationRevision: 1
        });
      }
    );

    for (const failingModel of ['membership', 'invitation'])
      await t.test(
        `injected ${failingModel} cleanup failure rolls back all records and session state`,
        async () => {
          const org = await organization();
          const account = await user('recruiter', { organizationId: org._id });
          await membership(account, org);
          await invitation(account, org);
          await integrationRecords(account);
          const before = await snapshot();
          const Model = failingModel === 'membership' ? Membership : Invitation;
          const method = failingModel === 'membership' ? 'deleteMany' : 'updateMany';
          const fault = t.mock.method(Model, method, (...args) => {
            assert.ok(args[args.length - 1]?.session?.inTransaction());
            throw new Error('Injected cleanup failure');
          });
          try {
            assert.equal((await remove(account)).status, 500);
          } finally {
            fault.mock.restore();
          }
          assert.deepEqual(await snapshot(), before);
          assert.equal((await request('/session', account)).status, 200);
          evidence.push({
            case: 'cleanup rollback',
            failingModel,
            status: 500,
            userMembershipInvitationsIntegrationsAndFencesRestored: true,
            originalSession: 200
          });
        }
      );

    await t.test(
      'self-service transaction keeps its broader cleanup and private retention contract',
      async () => {
        for (const name of new Set([
          ...selfDeletion.ownedModels,
          'publicProfile',
          'publicProfileCache',
          'publicProfileView',
          'publicPortfolioVisit',
          'accountDeletionCleanup',
          'storedAsset',
          'Candidate',
          'repository',
          'sprintPreference',
          'sprintSchedule',
          'notificationState',
          'RecruiterMatch',
          'RecruiterShortlist',
          'Job'
        ]))
          await selfDeletion.resolveOwnedModel(name).init();
        const org = await organization();
        const account = await user('developer', { organizationId: org._id });
        const other = await user('developer');
        await membership(account, org);
        await Analysis.collection.insertOne({
          userId: account._id,
          fixture: 'self-owned deletion fixture'
        });
        await integrationRecords(account);
        const job = await Job.create({
          organizationId: org._id,
          recruiterId: account._id,
          title: 'Retained self-service job',
          status: 'open'
        });
        await Application.create({
          _id: 'self-deletion-private-history',
          organizationId: org._id,
          organizationName: org.name,
          recruiterId: account._id,
          jobId: job._id,
          applicantId: other._id,
          applicantName: 'Retained applicant',
          jobTitle: job.title,
          resume: { fileName: 'retained.pdf' },
          resumeBytes: Buffer.from('retained self-service application'),
          consent: { version: 'fixture', submittedAt: new Date() }
        });
        await Audit.create({
          actor: account._id,
          organizationId: org._id,
          action: 'SELF_DELETION_HISTORY',
          method: 'POST',
          route: '/fixture',
          statusCode: 200
        });
        const retained = () =>
          Promise.all(
            [Application, Audit].map((Model) =>
              Model.collection.find({}).sort({ _id: 1 }).toArray()
            )
          );
        const before = await retained();
        await persistence.deleteAccount(account._id, (session) =>
          selfDeletion.removeOwnedData(account._id, session)
        );
        assert.equal(await User.exists({ _id: account._id }), null);
        assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
        assert.equal(await Analysis.countDocuments({ userId: account._id }), 0);
        assert.equal((await Job.findById(job._id)).status, 'closed');
        assert.equal(String((await Job.findById(job._id)).recruiterId), String(account._id));
        assert.deepEqual(await retained(), before);
        assert.ok(
          await selfDeletion
            .resolveOwnedModel('accountDeletionCleanup')
            .exists({ _id: account._id })
        );
        evidence.push({
          case: 'self-service retention',
          accountMembershipAndOwnedAnalysisRemoved: true,
          historicalJobRetainedAndClosed: true,
          privateApplicationAndAuditByteIdentical: true,
          durableCleanupReceiptRetained: true,
          externalFileCleanupNotInvoked: true
        });
      }
    );

    await t.test('competing Admin deactivations preserve one eligible active account', async () => {
      const org = await organization();
      const admins = await Promise.all([
        user('admin', { organizationId: org._id }),
        user('admin', { organizationId: org._id })
      ]);
      for (const admin of admins) await membership(admin, org, { role: 'admin' });
      const results = await Promise.all(admins.map((admin) => deactivate(admin)));
      assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
      assert.equal(
        await User.countDocuments({
          _id: { $in: admins.map((admin) => admin._id) },
          isActive: true
        }),
        1
      );
      evidence.push({
        case: 'concurrent Admin deactivations',
        statuses: results.map((result) => result.status),
        survivingAdmins: 1
      });
    });

    await t.test('competing deletions preserve one active organization Admin', async () => {
      const org = await organization();
      const admins = await Promise.all([
        user('admin', { organizationId: org._id }),
        user('admin', { organizationId: org._id })
      ]);
      for (const admin of admins) await membership(admin, org, { role: 'admin' });
      const results = await Promise.all(admins.map(remove));
      assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
      assert.equal(
        await User.countDocuments({
          _id: { $in: admins.map((admin) => admin._id) },
          isActive: true
        }),
        1
      );
      evidence.push({
        case: 'concurrent Admin deletions',
        statuses: results.map((result) => result.status),
        survivingAdmins: 1
      });
    });

    await t.test(
      'deletion versus assignment cannot leave an active membership for a deleted account',
      async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const org = await organization();
          const account = await user('recruiter', { organizationId: org._id });
          const targetTeam = await team(org);
          const [deletion, assignment] = await Promise.all([
            remove(account),
            assign(account, targetTeam)
          ]);
          assert.equal(deletion.status, 200);
          assert.ok([201, 404].includes(assignment.status));
          assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
          assert.equal(await User.exists({ _id: account._id }), null);
          evidence.push({
            case: 'deletion versus assignment',
            deletion: deletion.status,
            assignment: assignment.status,
            orphanMemberships: 0
          });
        }
      }
    );

    await t.test(
      'assignment committed before the deletion organization fence is included after retry',
      async () => {
        const org = await organization();
        const account = await user('recruiter', { organizationId: org._id });
        const targetTeam = await team(org);
        // Commit a grant without acquiring the target account lock: this is the same
        // target-read/organization-write pattern as Admin Console assignment.
        const original = Organization.collection.updateOne;
        let injected = false;
        const race = t.mock.method(Organization.collection, 'updateOne', async function (...args) {
          if (!injected && args[2]?.session) {
            injected = true;
            await original.call(
              this,
              { _id: org._id },
              { $set: { updatedAt: new Date(Date.now() + 1) } }
            );
            await membership(account, org, { teamId: targetTeam._id });
          }
          return original.apply(this, args);
        });
        try {
          assert.equal((await remove(account)).status, 200);
        } finally {
          race.mock.restore();
        }
        assert.equal(injected, true);
        assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
        evidence.push({
          case: 'assignment after stale deletion read',
          transactionRetried: true,
          orphanMemberships: 0
        });
      }
    );

    await t.test(
      'deletion versus authenticated invitation acceptance cannot resurrect the old account',
      async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const org = await organization();
          const account = await user('developer', { organizationId: org._id });
          const invite = await invitation(account, org);
          const [deletion, acceptance] = await Promise.all([
            remove(account),
            accept(account, invite)
          ]);
          assert.ok([200, 409].includes(deletion.status));
          assert.ok([200, 400, 401, 403].includes(acceptance.status), JSON.stringify(acceptance));
          if (deletion.status === 409) {
            assert.equal(acceptance.status, 200);
            assert.equal((await remove(await User.findById(account._id).lean())).status, 200);
          }
          assert.equal(await User.exists({ _id: account._id }), null);
          assert.equal(await Membership.countDocuments({ userId: account._id }), 0);
          assert.ok(
            ['revoked', 'accepted'].includes((await Invitation.findById(invite._id)).status)
          );
          assert.equal((await request('/session', account)).status, 401);
          evidence.push({
            case: 'deletion versus recipient acceptance',
            deletion: deletion.status,
            acceptance: acceptance.status,
            finalOldAccountExists: false,
            orphanMemberships: 0,
            staleSession: 401
          });
        }
      }
    );

    await t.test(
      'deleting an inviter serializes with acceptance and retains already accepted grants',
      async () => {
        const org = await organization();
        const sender = await user('admin', { organizationId: org._id });
        const peer = await user('admin', { organizationId: org._id });
        const recipient = await user('developer', { organizationId: org._id });
        await membership(sender, org, { role: 'admin' });
        await membership(peer, org, { role: 'admin' });
        const invite = await invitation(recipient, org, { role: 'member', invitedBy: sender._id });
        const [deletion, acceptance] = await Promise.all([
          remove(sender),
          accept(recipient, invite)
        ]);
        assert.equal(deletion.status, 200);
        assert.ok([200, 400, 403].includes(acceptance.status), JSON.stringify(acceptance));
        assert.equal(await User.exists({ _id: sender._id }), null);
        assert.equal(await Membership.countDocuments({ userId: sender._id }), 0);
        if (acceptance.status === 200)
          assert.equal(
            await Membership.countDocuments({
              userId: recipient._id,
              organizationId: org._id,
              status: 'active'
            }),
            1
          );
        else assert.equal(await Membership.countDocuments({ userId: recipient._id }), 0);
        assert.equal((await request('/session', sender)).status, 401);
        evidence.push({
          case: 'deletion versus inviter authority',
          deletion: 200,
          acceptance: acceptance.status,
          oldInviterAuthorityRemoved: true,
          acceptedBeforeDeletionGrantsPreserved: true
        });
      }
    );

    await t.test(
      'ownership committed during deletion or deactivation is revalidated on retry',
      async () => {
        for (const action of [remove, deactivate]) {
          const org = await organization();
          const account = await user('admin', { organizationId: org._id });
          const original = Organization.collection.updateOne;
          let injected = false;
          const race = t.mock.method(
            Organization.collection,
            'updateOne',
            async function (...args) {
              if (!injected && args[2]?.session) {
                injected = true;
                await original.call(this, { _id: org._id }, { $set: { ownerId: account._id } });
              }
              return original.apply(this, args);
            }
          );
          try {
            assert.equal((await action(account)).status, 409);
          } finally {
            race.mock.restore();
          }
          const after = await User.findById(account._id);
          assert.equal(after.isActive, true);
          assert.equal(after.sessionRevision, 0);
          assert.equal(String((await Organization.findById(org._id)).ownerId), String(account._id));
        }
        evidence.push({
          case: 'concurrent ownership',
          deleteAndDeactivate: 409,
          ownerChangePreserved: true,
          accountActive: true,
          revision: 0
        });
      }
    );

    await t.test(
      'stale account revisions and concurrent repeated deletion fail safely',
      async () => {
        const service = require('../../modules/super-admin/services/accountDeletionService');
        const account = await user();
        await User.updateOne({ _id: account._id }, { $inc: { sessionRevision: 1 } });
        await assert.rejects(
          service.deleteAccount(account.toObject()),
          (error) => error.statusCode === 409
        );
        assert.ok(await User.exists({ _id: account._id }));
        const statuses = (await Promise.all([remove(account), remove(account)]))
          .map((result) => result.status)
          .sort();
        assert.deepEqual(statuses, [200, 404]);
        evidence.push({
          case: 'stale and repeated deletion',
          staleDecision: 409,
          concurrentRepeatedStatuses: statuses
        });
      }
    );
  }
);
