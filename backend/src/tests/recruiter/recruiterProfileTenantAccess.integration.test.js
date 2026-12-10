const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test('Recruiter Hub own profile uses verified tenant access', { timeout: 120000 }, async (t) => {
  t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.REDIS_URL = '';
  const User = require('../../modules/auth/models/user');
  const Organization = require('../../modules/admin/models/organization');
  const Team = require('../../modules/admin/models/team');
  const Membership = require('../../modules/admin/models/membership');
  const Settings = require('../../modules/super-admin/models/platformSettings');
  const AuditLog = require('../../modules/admin/models/auditLog');
  const settings = require('../../modules/super-admin/services/platformSettingsService');
  const { sign } = require('../../modules/auth/utils/authSessionToken');
  const {
    getRecruiterProfile,
    updateRecruiterProfile
  } = require('../../modules/recruiter/services/hub/recruiterProfileService');
  const mongo = await startMongo({ replicaSet: 'recruiter-profile-tenant-access' });
  const models = [User, Organization, Team, Membership, Settings, AuditLog];
  const checks = [];
  let server;

  t.after(async () => {
    try {
      server?.closeAllConnections();
      if (server) await new Promise((resolve) => server.close(resolve));
      settings.stopSettingsSynchronization();
      await mongoose.disconnect();
    } finally {
      const cleanup = await mongo.stop();
      console.log('RECRUITER_PROFILE_TENANT_EVIDENCE: ' + JSON.stringify({ checks, cleanup }));
    }
  });

  await mongoose.connect(mongo.uri);
  for (const Model of models) await Model.init();
  await Settings.create({ scope: 'global', recruiter: { enableRecruiterAccess: true } });
  await settings.startSettingsSynchronization();
  const app = express();
  app.use(express.json());
  app.use('/api/recruiter-hub', require('../../modules/recruiter/routes/hub/recruiterHubRoutes'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  let sequence = 0;
  const user = (attributes = {}) =>
    User.create({
      name: 'Profile fixture',
      email: 'profile-' + ++sequence + '@fixture.test',
      providers: ['github'],
      isVerified: true,
      role: 'recruiter',
      ...attributes
    });
  const owner = await user({ role: 'admin' });
  const createOrg = () =>
    Organization.create({
      name: 'Profile tenant ' + ++sequence,
      slug: 'profile-tenant-' + sequence,
      ownerId: owner._id,
      createdBy: owner._id
    });
  const org = await createOrg();
  const other = await createOrg();
  const team = await Team.create({
    name: 'Profile team',
    slug: 'profile-team',
    organizationId: org._id,
    createdBy: owner._id
  });
  const grant = (actor, attributes = {}) =>
    Membership.create({
      organizationId: org._id,
      userId: actor._id,
      status: 'active',
      role: 'member',
      ...attributes
    });
  const request = async (actor, payload) => {
    const response = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/recruiter-hub/profile',
      {
        method: payload ? 'PATCH' : 'GET',
        headers: {
          Authorization: 'Bearer ' + (typeof actor === 'string' ? actor : sign(actor)),
          'Content-Type': 'application/json'
        },
        ...(payload && { body: JSON.stringify(payload) })
      }
    );
    return { status: response.status, data: await response.json() };
  };
  const snapshot = () =>
    Promise.all(models.map((Model) => Model.collection.find({}).sort({ _id: 1 }).toArray()));

  for (const kind of ['affiliation', 'direct fallback', 'team fallback']) {
    await t.test(kind + ' reads and persists only the owned profile', async (subtest) => {
      const account = await user(kind === 'affiliation' ? { organizationId: org._id } : {});
      if (kind === 'direct fallback') await grant(account);
      if (kind === 'team fallback') await grant(account, { teamId: team._id });
      const rawBefore = await snapshot();
      const spies = models.flatMap((Model) =>
        ['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'insertOne'].map((method) =>
          subtest.mock.method(Model.collection, method)
        )
      );
      const get = await request(account);
      assert.equal(get.status, 200, JSON.stringify(get.data));
      assert.equal(get.data.profile.organization._id, String(org._id));
      assert.equal(get.data.profile.organizationId._id, String(org._id));
      assert.equal(get.data.profile._id, String(account._id));
      assert.equal(get.data.profile.teams.length, kind === 'team fallback' ? 1 : 0);
      assert.ok(spies.every((spy) => spy.mock.callCount() === 0));
      assert.deepEqual(await snapshot(), rawBefore);
      subtest.mock.restoreAll();

      const rawAccount = await User.collection.findOne({ _id: account._id });
      const patch = await request(account, {
        name: ' Updated profile ',
        jobTitle: 'Engineer',
        _id: owner._id,
        organizationId: other._id,
        role: 'admin'
      });
      assert.equal(patch.status, 200, JSON.stringify(patch.data));
      assert.equal(patch.data.profile.organization._id, String(org._id));
      const stored = await User.collection.findOne({ _id: account._id });
      assert.equal(stored.name, 'Updated profile');
      assert.equal(stored.jobTitle, 'Engineer');
      assert.deepEqual(stored.organizationId, rawAccount.organizationId);
      assert.equal(stored.role, 'recruiter');
      assert.equal((await User.findById(owner._id)).name, 'Profile fixture');
      assert.equal((await request(account)).data.profile.jobTitle, 'Engineer');
      const entries = await AuditLog.find({
        actor: account._id,
        action: 'RECRUITER_PROFILE_UPDATED'
      });
      assert.equal(entries.length, 1);
      assert.equal(String(entries[0].organizationId), String(org._id));
      assert.equal(
        entries[0].teamId ? String(entries[0].teamId) : null,
        kind === 'team fallback' ? String(team._id) : null
      );
      assert.equal(entries[0].before.name, 'Profile fixture');
      assert.equal(entries[0].after.name, 'Updated profile');
      checks.push({
        kind,
        get: 200,
        patch: 200,
        getModelWrites: 0,
        rawGetStateUnchanged: true,
        affiliationUnchanged: true,
        auditEvents: entries.length
      });
    });
  }

  await t.test('revoked, invited, suspended, stale and wrong-tenant scope deny', async () => {
    const denied = [];
    for (const status of ['disabled', 'invited']) {
      const account = await user();
      await grant(account, { status });
      await grant(account, { teamId: team._id });
      denied.push({ label: status + ' direct grant veto', account, status: 403 });
    }
    const suspended = await createOrg();
    await Organization.updateOne({ _id: suspended._id }, { $set: { isSuspended: true } });
    denied.push({
      label: 'suspended',
      account: await user({ organizationId: suspended._id }),
      status: 403
    });
    denied.push({ label: 'wrong role', account: owner, status: 403 });
    const stale = await user({ organizationId: org._id });
    const token = sign(stale);
    await User.collection.updateOne({ _id: stale._id }, { $inc: { sessionRevision: 1 } });
    denied.push({ label: 'stale', account: token, status: 401 });
    const wrongTenant = await user();
    await grant(wrongTenant);
    const before = await snapshot();
    for (const row of denied) {
      assert.equal((await request(row.account)).status, row.status, row.label);
      assert.equal(
        (await request(row.account, { name: 'Denied change' })).status,
        row.status,
        row.label
      );
    }
    const scope = { recruiterId: wrongTenant._id, organizationId: other._id, sessionRevision: 0 };
    await assert.rejects(getRecruiterProfile(scope), { statusCode: 403 });
    await assert.rejects(updateRecruiterProfile({ ...scope, payload: { name: 'Denied change' } }), {
      statusCode: 403
    });
    assert.deepEqual(await snapshot(), before);
    checks.push({
      case: 'denials',
      http: denied.map(({ label, status }) => ({ label, status })),
      wrongTenantServiceGetAndPatch: 403,
      rawStateUnchanged: true
    });
  });

  await t.test('an audit write failure rolls back the profile and fences', async (subtest) => {
    const account = await user();
    await grant(account);
    const before = await snapshot();
    subtest.mock.method(AuditLog, 'create', async () => {
      throw new Error('Fixture audit write failure');
    });
    assert.equal((await request(account, { name: 'Uncommitted profile' })).status, 500);
    assert.deepEqual(await snapshot(), before);
    checks.push({ case: 'audit failure', status: 500, rawStateUnchanged: true });
  });

  for (const change of [
    'direct revocation',
    'team revocation',
    'team deactivation',
    'suspension',
    'tenant move'
  ]) {
    await t.test('concurrent ' + change + ' prevents the profile update', async (subtest) => {
      const tenant = change === 'suspension' ? await createOrg() : org;
      const account = await user(
        change === 'suspension' || change === 'tenant move' ? { organizationId: tenant._id } : {}
      );
      const membership = change.endsWith('revocation')
        ? await grant(account, change === 'team revocation' ? { teamId: team._id } : {})
        : null;
      if (change === 'team deactivation') await grant(account, { teamId: team._id });
      const rawBefore = await User.collection.findOne({ _id: account._id });
      const original = Organization.collection.updateOne.bind(Organization.collection);
      let competingWrite = false;
      subtest.mock.method(Organization.collection, 'updateOne', async (filter, update, options) => {
        if (!competingWrite && options?.session && update.$inc?.recruiterJobAccessRevision) {
          competingWrite = true;
          if (membership) {
            await Membership.collection.updateOne(
              { _id: membership._id },
              { $set: { status: 'disabled' } }
            );
          } else if (change === 'team deactivation') {
            await Team.collection.updateOne({ _id: team._id }, { $set: { isActive: false } });
          } else if (change === 'suspension') {
            await original({ _id: tenant._id }, { $set: { isSuspended: true } });
          } else {
            await User.collection.updateOne(
              { _id: account._id },
              { $set: { organizationId: other._id }, $inc: { sessionRevision: 1 } }
            );
          }
        }
        return original(filter, update, options);
      });
      const result = await request(account, { name: 'Stale change' });
      assert.equal(result.status, 403, JSON.stringify(result.data));
      assert.equal(competingWrite, true);
      const stored = await User.collection.findOne({ _id: account._id });
      assert.equal(stored.name, rawBefore.name);
      assert.deepEqual(
        stored.organizationId,
        change === 'tenant move' ? other._id : rawBefore.organizationId
      );
      assert.equal(
        await AuditLog.countDocuments({ actor: account._id, action: 'RECRUITER_PROFILE_UPDATED' }),
        0
      );
      checks.push({ case: change, status: 403, profileUnchanged: true, profileAuditEvents: 0 });
    });
  }
});
