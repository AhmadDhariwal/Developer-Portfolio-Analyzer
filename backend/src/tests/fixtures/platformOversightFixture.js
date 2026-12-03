const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { randomBytes } = require('node:crypto');
const { startMongo } = require('./disposableRequestMongo');

async function createPlatformOversightFixture() {
  const environment = { ...process.env };
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.REDIS_URL = '';
  process.env.NODE_ENV = 'test';
  const mongo = await startMongo({ replicaSet: 'platform-oversight' });
  const User = require('../../modules/auth/models/user');
  const Organization = require('../../modules/admin/models/organization');
  const Team = require('../../modules/admin/models/team');
  const Membership = require('../../modules/admin/models/membership');
  const Audit = require('../../modules/admin/models/auditLog');
  const Settings = require('../../modules/super-admin/models/platformSettings');
  const settings = require('../../modules/super-admin/services/platformSettingsService');
  const app = express();
  app.use(express.json());
  app.post('/api/auth/login', require('../../modules/auth/authcontroller').loginUser);
  app.use(require('../../core/middleware/auditLogMiddleware').auditLogMiddleware);
  app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
  const pending = new Set();
  const createAudit = Audit.create;
  Audit.create = function (...args) {
    const result = createAudit.apply(this, args);
    if (!args[1]?.session) pending.add(result);
    return result;
  };
  async function drain() {
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all([...pending]);
    pending.clear();
  }
  async function stop() {
    let cleanup;
    try {
      await drain();
      settings.stopSettingsSynchronization();
    } finally {
      await mongoose.disconnect();
      Audit.create = createAudit;
      cleanup = await mongo.stop();
      for (const key of Object.keys(process.env))
        if (!(key in environment)) delete process.env[key];
      Object.assign(process.env, environment);
    }
    return { ...cleanup, pendingAuditWrites: pending.size };
  }
  try {
    await mongoose.connect(mongo.uri);
    for (const Model of Object.values(mongoose.models)) await Model.init();
    await Settings.create({ scope: 'global', organization: { recruiterLimitPerOrg: 100 } });
    const password = 'Disposable-Oversight!2026';
    const passwordHash = await bcrypt.hash(password, 4);
    let sequence = 0;
    const user = (name, role, organizationId = null, extra = {}) =>
      User.create({
        name,
        role,
        organizationId,
        email: `oversight-${++sequence}@fixture.test`,
        password: passwordHash,
        providers: ['local'],
        isVerified: true,
        isActive: true,
        providerMetadata: { accessToken: 'PRIVATE_OVERSIGHT_SENTINEL' },
        ...extra
      });
    const operator = await user('Platform Operator', 'super_admin');
    const owner = await user('Organization Owner', 'admin');
    const alpha = await Organization.create({
      name: 'Northwind Oversight',
      slug: 'northwind-oversight',
      ownerId: owner._id,
      createdBy: operator._id
    });
    const beta = await Organization.create({
      name: 'Contoso Oversight',
      slug: 'contoso-oversight',
      ownerId: operator._id,
      createdBy: operator._id
    });
    await User.updateOne({ _id: owner._id }, { $set: { organizationId: alpha._id } });
    const admin = await user('Active Admin', 'admin', alpha._id);
    const developer = await user('Private Developer', 'developer', alpha._id);
    const team = await Team.create({
      name: 'Platform Engineering',
      slug: 'platform-engineering',
      organizationId: alpha._id,
      createdBy: operator._id
    });
    const foreignTeam = await Team.create({
      name: 'Foreign Team',
      slug: 'foreign-team',
      organizationId: beta._id,
      createdBy: operator._id
    });
    await Membership.create([
      {
        userId: owner._id,
        organizationId: alpha._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        userId: admin._id,
        organizationId: alpha._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      }
    ]);
    const people = {};
    for (const [name, status, active] of [
      ['Active Direct', 'active', true],
      ['Disabled Direct', 'disabled', true],
      ['Invited Direct', 'invited', true],
      ['Affiliation Only', null, true],
      ['Inactive Account', 'active', false]
    ]) {
      const account = await user(name, 'recruiter', alpha._id, { isActive: active });
      people[name] = account;
      if (status)
        await Membership.create({
          userId: account._id,
          organizationId: alpha._id,
          teamId: null,
          role: 'member',
          status
        });
    }
    await Membership.create({
      userId: people['Active Direct']._id,
      organizationId: alpha._id,
      teamId: team._id,
      role: 'member',
      status: 'active'
    });
    // A historical foreign direct grant must never describe current affiliation.
    await Membership.create({
      userId: people['Affiliation Only']._id,
      organizationId: beta._id,
      teamId: null,
      role: 'manager',
      status: 'disabled'
    });
    for (let index = 0; index < 28; index++)
      await user(`Roster Recruiter ${String(index).padStart(2, '0')}`, 'recruiter', alpha._id);
    const foreignRecruiter = await user('Foreign Recruiter', 'recruiter', beta._id);
    return {
      app,
      mongo,
      mongoose,
      models: { User, Organization, Team, Membership, Audit, Settings },
      operator,
      owner,
      admin,
      developer,
      people,
      foreignRecruiter,
      alpha,
      beta,
      team,
      foreignTeam,
      password,
      drain,
      stop
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { createPlatformOversightFixture };
