const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'Super Admin account lifecycle permanently invalidates prior sessions',
  { timeout: 120000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const priorEnvironment = { ...process.env };
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const mongo = await startMongo({ replicaSet: 'account-session-lifecycle' });
    const User = require('../../modules/auth/models/user');
    const Organization = require('../../modules/admin/models/organization');
    const Membership = require('../../modules/admin/models/membership');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const { protect, authorizeRoles } = require('../../core/middleware/authmiddleware');
    let server;
    const evidence = [];
    t.after(async () => {
      try {
        server?.closeAllConnections();
        if (server) await new Promise((resolve) => server.close(resolve));
        settings.stopSettingsSynchronization();
        await mongoose.disconnect();
      } finally {
        await mongo.stop();
        for (const key of Object.keys(process.env))
          if (!(key in priorEnvironment)) delete process.env[key];
        Object.assign(process.env, priorEnvironment);
      }
      console.log('ACCOUNT_SESSION_EVIDENCE: ' + JSON.stringify(evidence));
    });
    await mongoose.connect(mongo.uri);
    await settings.startSettingsSynchronization();
    const app = express();
    app.use(express.json());
    app.post('/login', require('../../modules/auth/authcontroller').loginUser);
    app.get('/session', protect, (req, res) => res.json({ role: req.user.role }));
    for (const role of ['admin', 'recruiter', 'developer']) {
      app.get('/role/' + role, protect, authorizeRoles(role), (_req, res) =>
        res.json({ ok: true })
      );
    }
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const password = 'FixtureOnly!Session2026';
    const passwordHash = await bcrypt.hash(password, 4);
    const user = (role, extra = {}) =>
      User.create({
        name: role,
        email: randomBytes(6).toString('hex') + '@session.test',
        password: passwordHash,
        providers: ['local'],
        role,
        isVerified: true,
        ...extra
      });
    const operator = await user('super_admin');
    const operatorToken = sign(operator);
    const request = async (path, token, body, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      return { status: response.status, data: await response.json() };
    };
    const patch = (account, body, suffix = '') =>
      request('/api/super-admin/users/' + account._id + suffix, operatorToken, body, 'PATCH');
    const login = (account, secret = password) =>
      request('/login', null, { email: account.email, password: secret });

    for (const role of ['admin', 'recruiter', 'developer']) {
      for (const route of ['toggle', 'update']) {
        await t.test(`${role}: ${route} deactivation and reactivation`, async () => {
          const account = await user(role);
          const oldToken = (await login(account)).data.token;
          assert.ok(oldToken);
          assert.equal((await request('/role/' + role, oldToken)).status, 200);
          const mutate = (active) =>
            route === 'toggle'
              ? patch(account, {}, '/toggle-active')
              : patch(account, { isActive: active });
          assert.equal((await mutate(false)).status, 200);
          const inactive = await User.findById(account._id).lean();
          assert.equal(inactive.isActive, false);
          assert.equal(inactive.sessionRevision, 1);
          assert.equal((await request('/session', oldToken)).status, 401);
          assert.equal((await request('/session', sign(inactive))).status, 403);
          assert.equal((await login(account)).status, 403);
          assert.equal((await mutate(true)).status, 200);
          const active = await User.findById(account._id).lean();
          assert.equal(active.isActive, true);
          assert.equal(active.sessionRevision, 1);
          assert.equal((await request('/session', oldToken)).status, 401);
          const fresh = await login(account);
          assert.equal(fresh.status, 200);
          assert.equal((await request('/role/' + role, fresh.data.token)).status, 200);
          assert.equal(
            (await request('/api/super-admin/users/' + account._id, fresh.data.token)).status,
            403
          );
          assert.equal((await request('/role/' + role, operatorToken)).status, 200);
          evidence.push({
            role,
            route,
            inactiveRevision: 1,
            reactivatedRevision: 1,
            staleJwtWhileInactive: 401,
            staleJwtAfterReactivation: 401,
            currentRevisionWhileInactive: 403,
            inactiveLogin: 403,
            freshLogin: 200,
            freshRoleAccess: 200,
            platformDenied: 403
          });
        });
      }
    }

    await t.test(
      'security-sensitive updates invalidate sessions; profile and identical updates do not',
      async () => {
        const account = await user('developer');
        const organization = await Organization.create({
          name: 'Session fixture',
          slug: 'session-fixture',
          ownerId: operator._id,
          createdBy: operator._id
        });
        let currentPassword = password;
        for (const [field, body] of [
          ['role', { role: 'recruiter' }],
          ['organizationId', { organizationId: String(organization._id) }],
          ['email', { email: 'changed@session.test' }],
          ['password', { password: 'Changed!Session2026' }]
        ]) {
          const before = await User.findById(account._id).lean();
          const token = sign(before);
          const response = await patch(account, body);
          assert.equal(response.status, 200);
          assert.equal(response.data.user.sessionRevision, undefined);
          const after = await User.findById(account._id).lean();
          assert.equal(after.sessionRevision, before.sessionRevision + 1);
          assert.equal((await request('/session', token)).status, 401);
          if (field === 'password') currentPassword = body.password;
          const authenticated = await login(after, currentPassword);
          assert.equal(authenticated.status, 200);
          assert.equal((await request('/session', authenticated.data.token)).status, 200);
          evidence.push({
            field,
            priorRevision: before.sessionRevision,
            currentRevision: after.sessionRevision,
            staleJwt: 401,
            freshLogin: 200
          });
        }
        const before = await User.findById(account._id).lean();
        const token = sign(before);
        const memberships = await Membership.find({ userId: account._id })
          .select('-updatedAt')
          .lean();
        assert.equal(
          (
            await patch(account, {
              name: 'Updated profile',
              role: before.role,
              email: before.email,
              organizationId: String(before.organizationId),
              isActive: true
            })
          ).status,
          200
        );
        assert.equal((await User.findById(account._id)).sessionRevision, before.sessionRevision);
        assert.equal((await request('/session', token)).status, 200);
        assert.deepEqual(
          await Membership.find({ userId: account._id }).select('-updatedAt').lean(),
          memberships
        );
      }
    );

    await t.test(
      'a concurrent authority change cannot be overwritten by a stale account update',
      async () => {
        for (const route of ['toggle', 'update']) {
          const account = await user('developer');
          const original = User.findOneAndUpdate;
          const fence = t.mock.method(User, 'findOneAndUpdate', function (...args) {
            const query = original.apply(this, args);
            const execute = query.exec.bind(query);
            query.exec = async (...execArgs) => {
              await User.updateOne(
                { _id: account._id },
                { $set: { role: 'admin' }, $inc: { sessionRevision: 1 } }
              );
              return execute(...execArgs);
            };
            return query;
          });
          try {
            const response =
              route === 'toggle'
                ? await patch(account, {}, '/toggle-active')
                : await patch(account, { role: 'recruiter' });
            assert.equal(response.status, 409);
            const persisted = await User.findById(account._id).lean();
            assert.equal(persisted.role, 'admin');
            assert.equal(persisted.isActive, true);
            assert.equal(persisted.sessionRevision, 1);
            evidence.push({
              route,
              concurrentAuthorityChange: 409,
              persistedRole: 'admin',
              persistedRevision: 1
            });
          } finally {
            fence.mock.restore();
          }
        }
      }
    );

    await t.test('legacy revision-zero accounts and protected Super Admin accounts', async () => {
      const legacy = await user('developer');
      await User.updateOne({ _id: legacy._id }, { $unset: { sessionRevision: 1 } });
      const jwt = require('jsonwebtoken');
      const token = jwt.sign({ id: String(legacy._id) }, process.env.JWT_SECRET, {
        algorithm: 'HS256',
        issuer: process.env.JWT_ISSUER || 'devinsight-api',
        audience: process.env.JWT_AUDIENCE || 'devinsight-web',
        expiresIn: '5m'
      });
      assert.equal((await request('/session', token)).status, 200);
      assert.equal((await patch(legacy, {}, '/toggle-active')).status, 200);
      assert.equal((await patch(legacy, {}, '/toggle-active')).status, 200);
      assert.equal((await request('/session', token)).status, 401);
      assert.equal((await User.findById(legacy._id)).sessionRevision, 1);
      assert.equal((await patch(operator, {}, '/toggle-active')).status, 403);
      assert.equal((await patch(operator, { isActive: false })).status, 403);
      assert.equal((await request('/session', operatorToken)).status, 200);
      const inactiveOperator = await user('super_admin', { isActive: false });
      assert.equal((await request('/session', sign(inactiveOperator))).status, 403);
      assert.equal((await login(inactiveOperator)).status, 403);
    });
  }
);
