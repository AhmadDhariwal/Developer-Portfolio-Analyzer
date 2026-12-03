const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'invitation delivery is durable and retries only a known unaccepted attempt',
  { timeout: 120000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    for (const key of Object.keys(process.env)) {
      if (/^(?:SENDGRID_|SMTP_|EMAIL_|REDIS_|UPSTASH_)/.test(key)) delete process.env[key];
    }
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    const enableMail = () => {
      process.env.SENDGRID_API_KEY = 'SG.fixture-no-network';
      process.env.SENDGRID_FROM_EMAIL = 'sender@fixture.invalid';
    };
    enableMail();
    const sendgrid = require('@sendgrid/mail');
    t.mock.method(sendgrid, 'setApiKey', () => {});
    const calls = [];
    let provider = async () => [{ statusCode: 202 }];
    t.mock.method(sendgrid, 'send', async (message) => {
      assert.ok(message.to.endsWith('@fixture.invalid'));
      calls.push(message.to);
      return provider();
    });
    const fresh = process.env.DPA_E1_FRESH === '1';
    const mongo = await startMongo({
      replicaSet: fresh ? 'invitation-delivery-final' : 'invitation-delivery'
    });
    const User = require('../../modules/auth/models/user');
    const Org = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Invitation = require('../../modules/admin/models/invitation');
    const Audit = require('../../modules/admin/models/auditLog');
    const Job = require('../../core/messaging/models/emailDeliveryJob');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const queue = require('../../core/messaging/emailRetryQueueService');
    const { auditLogMiddleware } = require('../../core/middleware/auditLogMiddleware');
    let server;
    const evidence = {};
    t.after(async () => {
      server?.closeAllConnections();
      if (server) await new Promise((resolve) => server.close(resolve));
      await mongoose.disconnect();
      const cleanup = await mongo.stop();
      console.log('E1_EVIDENCE ' + JSON.stringify({ fresh, ...evidence, cleanup }));
    });
    await mongoose.connect(mongo.uri);
    for (const Model of [User, Org, Team, Membership, Invitation, Audit, Job]) await Model.init();
    const fixture = (label) => (fresh ? 'final-' : 'initial-') + label + '@fixture.invalid';
    const account = (label, role) =>
      User.create({
        name: label,
        email: fixture(label),
        role,
        providers: ['github'],
        isVerified: true
      });
    const owner = await account('owner', 'admin');
    const foreignOwner = await account('foreign-owner', 'admin');
    const organization = await Org.create({
      name: 'Delivery org',
      slug: 'delivery-org',
      createdBy: owner._id,
      ownerId: owner._id
    });
    const foreign = await Org.create({
      name: 'Foreign org',
      slug: 'foreign-org',
      createdBy: foreignOwner._id,
      ownerId: foreignOwner._id
    });
    const team = await Team.create({
      name: 'Delivery team',
      slug: 'delivery-team',
      organizationId: organization._id,
      createdBy: owner._id
    });
    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.use('/api/admin', require('../../modules/admin/routes/admin.routes'));
    app.use('/api/tenant', require('../../modules/admin/routes/tenant.routes'));
    const browserBuild = process.env.DPA_E1_BROWSER_BUILD;
    if (browserBuild) {
      const assets = resolve(browserBuild, 'browser');
      app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
      app.use('/api', (_req, res) => res.json({}));
      app.use(express.static(assets));
      app.use((_req, res) => res.sendFile(resolve(assets, 'index.html')));
    }
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const request = async (actor, method, path, expected, body) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
        method,
        headers: { Authorization: 'Bearer ' + sign(actor), 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) })
      });
      const result = await response.json();
      assert.equal(
        response.status,
        expected,
        method + ' ' + path.replace(/accept\/[^/]+/, 'accept/:token')
      );
      return result;
    };
    const adminInvite = (label, status = 201, path = '/api/admin/invite-recruiter') =>
      request(owner, 'POST', path, status, {
        name: label,
        email: fixture(label),
        teamId: team._id
      });
    const tenantPath = '/api/tenant/organizations/' + organization._id + '/invitations';
    const tenantInvite = (label, status = 201) =>
      request(owner, 'POST', tenantPath, status, {
        email: fixture(label),
        role: 'member',
        teamId: team._id
      });
    const resend = (id, actor = owner, code = 200) =>
      request(actor, 'POST', '/api/admin/invitations/' + id + '/resend', code);
    const jobFor = (id) => Job.findOne({ invitationId: id }).lean();
    const due = (id) =>
      Job.updateOne({ invitationId: id }, { $set: { nextAttemptAt: new Date(0) } });
    const count = (label) => calls.filter((email) => email === fixture(label)).length;

    await t.test(
      'rollback clears invitation and intent while both create families share the dispatcher',
      async () => {
        const upsert = Job.findOneAndUpdate;
        const failure = t.mock.method(Job, 'findOneAndUpdate', function (filter, update, options) {
          const query = upsert.call(this, filter, update, options);
          if (options?.session && update.$setOnInsert) {
            const lean = query.lean.bind(query);
            query.lean = async () => {
              await lean();
              throw new Error('fixture rollback');
            };
          }
          return query;
        });
        await adminInvite('rollback', 500);
        failure.mock.restore();
        assert.equal(await Invitation.countDocuments({ email: fixture('rollback') }), 0);
        assert.equal(await Job.countDocuments({ to: fixture('rollback') }), 0);
        assert.equal(count('rollback'), 0);
        const tenant = await tenantInvite('tenant');
        assert.equal(tenant.emailDelivery.sent, true);
        const recruiter = await adminInvite('alias', 201, '/api/admin/recruiter');
        assert.equal(recruiter.email.sent, true);
        assert.equal(count('alias'), 1);
        assert.equal((await jobFor(recruiter.invitation._id)).status, 'sent');
        const record = await Audit.findOne({
          action: 'EMAIL_INVITATION_DELIVERY',
          'before.invitationId': recruiter.invitation._id
        }).lean();
        assert.equal(String(record.actor), String(owner._id));
        assert.equal(String(record.organizationId), String(organization._id));
        assert.equal(record.after.deliveryStatus, 'delivered');
        assert.equal(record.before.email, undefined);
        assert.equal((await jobFor(recruiter.invitation._id)).payload.token, undefined);
        await resend(recruiter.invitation._id, foreignOwner, 404);
        await Promise.all([resend(recruiter.invitation._id), resend(recruiter.invitation._id)]);
        assert.equal(count('alias'), 1);
        evidence.atomicRollback = true;
        evidence.authorizedAuditAndSingleSend = true;
      }
    );

    // Rebuild a request-side disconnect after the invitation and intent committed.
    const crashBeforeClaim = async (label) => {
      const original = Job.findOneAndUpdate;
      const fault = t.mock.method(Job, 'findOneAndUpdate', function (filter, update, options) {
        if (filter._id && update.$set?.status === 'processing')
          throw new Error('fixture interruption');
        return original.call(this, filter, update, options);
      });
      try {
        const result = await adminInvite(label);
        assert.match(result.email.reason, /queued/);
        return result.invitation._id;
      } finally {
        fault.mock.restore();
      }
    };

    await t.test(
      'committed intent recovers, and an expired pre-send claim is safe to reclaim',
      async () => {
        const id = await crashBeforeClaim('recover');
        const job = await jobFor(id);
        assert.equal(job.status, 'pending');
        assert.equal(count('recover'), 0);
        const claims = await Promise.all([
          queue.markJobInProgress(job._id),
          queue.markJobInProgress(job._id)
        ]);
        assert.equal(claims.filter(Boolean).length, 1);
        await due(id);
        const modulePath = require.resolve('../../core/messaging/emailRetryQueueService');
        const previousModule = require.cache[modulePath];
        delete require.cache[modulePath];
        let restarted;
        try {
          restarted = require(modulePath);
        } finally {
          require.cache[modulePath] = previousModule;
        }
        await restarted.processDueJobs();
        assert.equal((await jobFor(id)).status, 'pending');
        await Promise.all([restarted.processDueJobs(), resend(id), resend(id)]);
        assert.equal(count('recover'), 1);
        assert.equal((await jobFor(id)).attempts, 1);
        evidence.postCommitAndLeaseRecovery = true;
      }
    );

    await t.test('resend cannot replace the live provider claim', async () => {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      provider = async () => {
        started.resolve();
        await release.promise;
        return [{ statusCode: 202 }];
      };
      const creating = adminInvite('inflight');
      try {
        await Promise.race([
          started.promise,
          creating.then(() => assert.fail('Provider was not called'))
        ]);
        const invitation = await Invitation.findOne({ email: fixture('inflight') }).lean();
        const owned = await jobFor(invitation._id);
        assert.equal(owned.status, 'processing');
        const retries = await Promise.all([resend(invitation._id), resend(invitation._id)]);
        assert.ok(retries.every((item) => !item.email.sent && /queued/.test(item.email.reason)));
        assert.deepEqual((await jobFor(invitation._id)).updatedAt, owned.updatedAt);
        assert.equal(count('inflight'), 1);
      } finally {
        release.resolve();
      }
      assert.equal((await creating).email.sent, true);
      evidence.inFlightResendDeduplicated = true;
    });

    await t.test(
      'known retry, uncertain timeout and lost acknowledgement settle separately',
      async () => {
        provider = async () => {
          throw Object.assign(new Error('provider-private-canary'), {
            response: { statusCode: 429 }
          });
        };
        const retry = await tenantInvite('retry', 502);
        assert.equal(retry.emailDelivery.retryQueued, true);
        assert.equal((await jobFor(retry.invitation._id)).status, 'retrying');
        assert.ok((await jobFor(retry.invitation._id)).nextAttemptAt > new Date());
        await due(retry.invitation._id);
        provider = async () => [{ statusCode: 202 }];
        await queue.processDueJobs();
        assert.equal(count('retry'), 2);
        assert.equal((await jobFor(retry.invitation._id)).status, 'sent');

        provider = async () => {
          throw Object.assign(new Error('provider-private-canary'), { code: 'ETIMEDOUT' });
        };
        const ambiguous = await adminInvite('ambiguous');
        assert.match(ambiguous.email.reason, /outcome unknown/);
        await resend(ambiguous.invitation._id);
        assert.equal(count('ambiguous'), 1);
        assert.equal((await jobFor(ambiguous.invitation._id)).status, 'failed');

        provider = async () => {
          throw Object.assign(new Error('fixture rejected'), { response: { statusCode: 429 } });
        };
        const exhausted = await adminInvite('exhausted');
        await Job.updateOne(
          { invitationId: exhausted.invitation._id },
          { $set: { maxAttempts: 2 } }
        );
        await due(exhausted.invitation._id);
        await queue.processDueJobs();
        assert.equal((await jobFor(exhausted.invitation._id)).status, 'failed');
        await resend(exhausted.invitation._id);
        assert.equal(count('exhausted'), 2);

        provider = async () => [{ statusCode: 202 }];
        const update = Job.updateOne;
        const lost = t.mock.method(Job, 'updateOne', function (filter, changes, options) {
          if (changes.$set?.status === 'sent') throw new Error('fixture acknowledgement lost');
          return update.call(this, filter, changes, options);
        });
        const unconfirmed = await adminInvite('unconfirmed');
        lost.mock.restore();
        assert.equal((await jobFor(unconfirmed.invitation._id)).status, 'processing');
        await due(unconfirmed.invitation._id);
        await queue.processDueJobs();
        assert.match((await jobFor(unconfirmed.invitation._id)).lastError, /outcome unknown/);
        assert.equal(count('unconfirmed'), 1);
        assert.doesNotMatch(
          JSON.stringify(await Audit.find({ action: 'EMAIL_INVITATION_DELIVERY' }).lean()),
          /provider-private-canary/
        );
        evidence.knownRetryTimeoutAndUnconfirmedCrash = true;
      }
    );

    await t.test('revocation, expiry and acceptance invalidate outstanding intents', async () => {
      const overlappingId = await crashBeforeClaim('revoked-during-claim');
      const originalClaim = Job.findOneAndUpdate;
      const revokeDuringClaim = t.mock.method(
        Job,
        'findOneAndUpdate',
        function (filter, update, options) {
          const query = originalClaim.call(this, filter, update, options);
          if (filter._id && update.$set?.status === 'processing') {
            const lean = query.lean.bind(query);
            query.lean = async () => {
              const claimed = await lean();
              if (claimed && String(claimed.invitationId) === overlappingId) {
                await request(
                  owner,
                  'PATCH',
                  '/api/admin/invitations/' + overlappingId + '/revoke',
                  200
                );
              }
              return claimed;
            };
          }
          return query;
        }
      );
      try {
        await resend(overlappingId);
      } finally {
        revokeDuringClaim.mock.restore();
      }
      assert.match((await jobFor(overlappingId)).lastError, /no longer eligible/);
      assert.equal(count('revoked-during-claim'), 0);

      const revoked = await crashBeforeClaim('revoked');
      await request(owner, 'PATCH', '/api/admin/invitations/' + revoked + '/revoke', 200);
      const expired = await crashBeforeClaim('expired');
      await request(owner, 'PATCH', '/api/admin/invitations/' + expired + '/expire', 200);
      const accepted = await crashBeforeClaim('recipient');
      const recipient = await account('recipient', 'developer');
      const invite = await Invitation.findById(accepted).lean();
      await request(foreignOwner, 'POST', '/api/tenant/invitations/accept/' + invite.token, 403);
      await request(recipient, 'POST', '/api/tenant/invitations/accept/' + invite.token, 200);
      await queue.processDueJobs();
      for (const [id, label] of [
        [revoked, 'revoked'],
        [expired, 'expired'],
        [accepted, 'recipient']
      ]) {
        assert.match((await jobFor(id)).lastError, /no longer eligible/);
        assert.equal(count(label), 0);
      }
      assert.equal(
        String((await User.findById(recipient._id)).organizationId),
        String(organization._id)
      );
      assert.equal(await Audit.exists({ route: new RegExp(invite.token) }), null);
      evidence.invalidatedIntents = true;
    });

    await t.test('manual links remain available without an email provider', async () => {
      delete process.env.SENDGRID_API_KEY;
      const manual = await adminInvite('manual');
      assert.equal(manual.email.sent, false);
      assert.match(manual.invitationLink, /\/invitations\/accept\//);
      assert.equal(await jobFor(manual.invitation._id), null);
      assert.equal(count('manual'), 0);
      enableMail();
      await Promise.all([resend(manual.invitation._id), resend(manual.invitation._id)]);
      assert.equal(count('manual'), 1);
      assert.equal(await Job.countDocuments({ invitationId: manual.invitation._id }), 1);
      evidence.manualMode = true;
    });

    await t.test('legacy SMTP settings still deliver through the shared queue', async () => {
      process.env.EMAIL_USER = 'legacy-sender@fixture.invalid';
      process.env.EMAIL_PASS = 'fixture-no-network';
      const requests = [];
      const smtp = t.mock.method(require('nodemailer'), 'createTransport', (config) => ({
        sendMail: async (message) => {
          requests.push({ to: message.to, host: config.host });
          return { accepted: [message.to] };
        }
      }));
      try {
        const result = await adminInvite('legacy-smtp');
        assert.equal(result.email.sent, true);
        assert.deepEqual(requests, [{ to: fixture('legacy-smtp'), host: 'smtp.gmail.com' }]);
        assert.equal((await jobFor(result.invitation._id)).lastProvider, 'smtp');
        assert.equal(count('legacy-smtp'), 0);
        evidence.legacySmtp = true;
      } finally {
        smtp.mock.restore();
        delete process.env.EMAIL_USER;
        delete process.env.EMAIL_PASS;
      }
    });
    if (browserBuild) {
      await t.test(
        'built Angular Recruiter invitations distinguish queued and manual delivery',
        async () => {
          const grants = await request(owner, 'GET', '/api/admin-console/capabilities', 200);
          assert.equal(grants.capabilities.invitationCreation.allowed, true);
          const { startBrowser } = require('../fixtures/disposableBrowser');
          const browser = await startBrowser();
          const origin = 'http://127.0.0.1:' + server.address().port;
          const session = {
            _id: owner._id,
            name: owner.name,
            role: owner.role,
            organizationId: organization._id
          };
          const page = await browser.page({
            init: `if (location.origin === ${JSON.stringify(origin)}) {
            globalThis.__DEVINSIGHT_API_ORIGIN__ = location.origin;
            localStorage.setItem('token', ${JSON.stringify(sign(owner))});
            localStorage.setItem('user', ${JSON.stringify(JSON.stringify(session))});
            localStorage.setItem('loginExpiry', String(Date.now() + 600000));
          }`
          });
          const button =
            "document.querySelector('#inv-email')?.closest('article')?.querySelector('button.btn-primary')";
          const submit = async (label, notice) => {
            await page.wait(button + ' && !(' + button + ').disabled', 'invitation form enabled');
            await page.evaluate(`(() => {
            for (const [key, value] of [['#inv-name', ${JSON.stringify(label)}], ['#inv-email', ${JSON.stringify(fixture(label))}]]) {
              const field = document.querySelector(key);
              field.value = value;
              field.dispatchEvent(new Event('input', { bubbles: true }));
            }
            (${button}).click();
          })()`);
            await page.wait(`document.body.innerText.includes(${JSON.stringify(notice)})`, notice);
          };
          try {
            await page.navigate(origin + '/app/admin/recruiters');
            await page.wait(
              `(${button}) && !document.querySelector('.page-progress')`,
              'Recruiter Console loaded'
            );
            await page.evaluate(
              `document.querySelector('app-organization-policy-notice aside button:not([disabled])')?.click()`
            );
            provider = async () => {
              throw Object.assign(new Error('fixture rejected'), { response: { statusCode: 429 } });
            };
            await submit('browser-queued', 'Email delivery is queued.');
            assert.equal(count('browser-queued'), 1);
            assert.equal(
              await page.evaluate(
                "document.body.innerText.includes('Recruiter invitation sent successfully.')"
              ),
              false
            );
            delete process.env.SENDGRID_API_KEY;
            await submit('browser-manual', 'Share this link manually');
            assert.equal(count('browser-manual'), 0);
            evidence.browser = ['queued delivery notice', 'manual share link'];
          } catch (error) {
            const browserState = await page.evaluate(`({
              path: location.pathname,
              heading: document.querySelector('h1')?.innerText,
              notice: document.querySelector('app-organization-policy-notice aside p')?.innerText,
              loading: Boolean(document.querySelector('.page-progress')),
              buttonDisabled: (${button})?.disabled
            })`);
            throw new Error(error.message + ' ' + JSON.stringify(browserState), { cause: error });
          } finally {
            await page.close();
            await browser.stop();
          }
        }
      );
    }
    evidence.providerCalls = calls.length;
    assert.equal(await Org.countDocuments({ _id: foreign._id }), 1);
  }
);
