const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { startMongo } = require('../fixtures/disposableRequestMongo');

test(
  'canonical recruiting facts and recorded team attribution agree across authorized surfaces',
  { timeout: 150000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.REDIS_URL = '';
    const verify = process.env.DPA_C1_FINAL_FIXTURE === '1';
    const mongo = await startMongo({ replicaSet: verify ? 'reporting-c1-final' : 'reporting-c1' });
    const User = require('../../modules/auth/models/user');
    const Org = require('../../modules/admin/models/organization');
    const Team = require('../../modules/admin/models/team');
    const Membership = require('../../modules/admin/models/membership');
    const Job = require('../../modules/recruiter/models/Job');
    const Match = require('../../modules/recruiter/models/RecruiterMatch');
    const Shortlist = require('../../modules/recruiter/models/RecruiterShortlist');
    const Application = require('../../modules/jobs/models/jobApplication');
    const Audit = require('../../modules/admin/models/auditLog');
    const Settings = require('../../modules/super-admin/models/platformSettings');
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const {
      loadRecruiterMetricFacts,
      utcReportingWindow
    } = require('../../modules/recruiter/services/hub/recruiterReportingService');
    let server;
    let evidence;
    t.after(async () => {
      server?.closeAllConnections();
      if (server) await new Promise((resolve) => server.close(resolve));
      settings.stopSettingsSynchronization();
      await mongoose.disconnect();
      const cleanup = await mongo.stop();
      if (evidence) console.log('C1_PARITY ' + JSON.stringify({ ...evidence, cleanup }));
    });
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Org,
      Team,
      Membership,
      Job,
      Match,
      Shortlist,
      Application,
      Audit,
      Settings
    ])
      await Model.init();
    await Settings.create({
      scope: 'global',
      recruiter: { enableRecruiterAccess: true, candidateVisibility: 'organization' }
    });
    await settings.startSettingsSynchronization();
    const app = express();
    app.use('/api/recruiter-hub', require('../../modules/recruiter/routes/hub/recruiterHubRoutes'));
    app.use('/api/admin-console', require('../../modules/admin/routes/adminConsole.routes'));
    app.use('/api/super-admin', require('../../modules/super-admin/routes/super-admin.routes'));
    app.use('/api/dashboard', require('../../modules/dashboard/dashboard.routes'));
    const browserBuild = process.env.DPA_C1_BROWSER_BUILD;
    if (browserBuild) {
      const staticRoot = resolve(browserBuild, 'browser');
      app.use('/api', (_req, res) => res.json({}));
      app.use(express.static(staticRoot));
      app.use((_req, res) => res.sendFile(resolve(staticRoot, 'index.html')));
    }
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const request = async (actor, path, expected = 200) => {
      const res = await fetch(origin + path, {
        headers: { Authorization: 'Bearer ' + sign(actor) }
      });
      const body = await res.json();
      assert.equal(res.status, expected, path + ': ' + JSON.stringify(body));
      return body;
    };

    let seq = 0;
    const user = (role, extra = {}) =>
      User.create({
        role,
        name: 'Reporting actor ' + ++seq,
        email: 'reporting-' + seq + '@fixture.test',
        providers: ['github'],
        isVerified: true,
        ...extra
      });
    const operator = await user('super_admin');
    const owner = await user('admin');
    const otherOwner = await user('admin');
    const org = (slug, actor) =>
      Org.create({ slug, name: slug, ownerId: actor._id, createdBy: actor._id });
    const alpha = await org('alpha', owner);
    const beta = await org('beta', otherOwner);
    const empty = await org('empty', operator);
    await User.updateOne({ _id: owner._id }, { organizationId: alpha._id });
    await User.updateOne({ _id: otherOwner._id }, { organizationId: beta._id });
    const recruit = await user('recruiter', { organizationId: alpha._id });
    const colleague = await user('recruiter', { organizationId: alpha._id });
    const outsider = await user('recruiter', { organizationId: beta._id });
    const developer = await user('developer', { organizationId: alpha._id, isPublic: true });
    const hidden = await user('developer', {
      organizationId: alpha._id,
      isPublic: false,
      name: 'PRIVATE_EVIDENCE_CANARY'
    });
    const team = (slug) =>
      Team.create({ slug, name: slug, organizationId: alpha._id, createdBy: owner._id });
    const red = await team('red');
    const blue = await team('blue');
    for (const [actor, assigned, role] of [
      [owner, null, 'admin'],
      [recruit, red, 'member'],
      [recruit, blue, 'member'],
      [colleague, blue, 'member']
    ]) {
      await Membership.create({
        organizationId: alpha._id,
        userId: actor._id,
        teamId: assigned?._id,
        role,
        status: 'active'
      });
    }
    const today = new Date();
    const todayMidnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const afterStart = new Date(todayMidnight - 2 * 86400000);
    const jobs = [];
    for (const [status, assignee, assigned, tenant] of [
      ['closed', recruit, red, alpha],
      ['open', recruit, red, alpha],
      ['closed', recruit, blue, alpha],
      ['draft', recruit, null, alpha],
      [verify ? 'open' : 'closed', recruit, { _id: new mongoose.Types.ObjectId() }, alpha],
      ['open', colleague, blue, alpha],
      ['closed', outsider, null, beta]
    ]) {
      const row = {
        status,
        title: 'Role ' + jobs.length,
        stack: 'Backend',
        recruiterId: assignee._id,
        organizationId: tenant._id,
        teamId: assigned?._id || null,
        archivedAt: jobs.length === 2 ? afterStart : null,
        createdAt: afterStart
      };
      const { insertedId } = await Job.collection.insertOne(row);
      jobs.push({ ...row, _id: insertedId });
    }
    await Match.collection.insertMany(
      jobs.slice(0, 3).map((job, i) => ({
        organizationId: alpha._id,
        recruiterId: recruit._id,
        jobId: job._id,
        teamId: job.teamId,
        candidateId: developer._id,
        status: i === 0 || (verify && i === 1) ? 'shortlisted' : 'generated',
        createdAt: afterStart,
        updatedAt: afterStart
      }))
    );
    await Shortlist.collection.insertMany([
      {
        organizationId: alpha._id,
        recruiterId: recruit._id,
        jobId: jobs[0]._id,
        teamId: red._id,
        candidateId: developer._id,
        status: 'shortlisted',
        createdAt: afterStart
      },
      {
        organizationId: alpha._id,
        recruiterId: recruit._id,
        jobId: jobs[1]._id,
        teamId: red._id,
        candidateId: hidden._id,
        applicationId: 'a'.repeat(64),
        status: 'shortlisted',
        createdAt: afterStart
      }
    ]);
    await Application.collection.insertMany(
      ['submitted', 'reviewing', 'rejected', 'withdrawn'].map((status, i) => ({
        _id: String(i + 10).repeat(32),
        applicantId: hidden._id,
        recruiterId: recruit._id,
        organizationId: alpha._id,
        jobId: jobs[i]._id,
        status,
        resumeBytes: Buffer.from('PRIVATE_EVIDENCE_CANARY'),
        createdAt: afterStart
      }))
    );
    const audit = (extra) => ({
      organizationId: alpha._id,
      actor: recruit._id,
      action: 'RECRUITER_CANDIDATE_ANALYZED',
      timestamp: afterStart,
      statusCode: 200,
      after: { candidateId: developer._id },
      ...extra
    });
    await Audit.collection.insertMany([
      audit({ teamId: red._id, route: '/scoped/analysis' }),
      audit({
        teamId: blue._id,
        route: '/api/recruiter-hub/candidates/opaque/analyze',
        after: { candidateId: hidden._id }
      }),
      audit({ teamId: red._id, statusCode: 500 }),
      audit({ teamId: red._id, deleted: true }),
      audit({
        teamId: red._id,
        action: 'POST /api/recruiter/match',
        route: '/api/recruiter/match'
      }),
      audit({ organizationId: beta._id, actor: outsider._id })
    ]);
    const snapshot = () =>
      Promise.all(
        [Job, Match, Shortlist, Application, Audit].map((Model) =>
          Model.collection.find({}).sort({ _id: 1 }).toArray()
        )
      );
    const before = await snapshot();
    const orgQuery = '?organizationId=' + alpha._id;
    const dashboard = await request(recruit, '/api/recruiter-hub/analytics/dashboard');
    const admin = await request(owner, '/api/admin-console/performance');
    const platform = await request(operator, '/api/super-admin/analytics' + orgQuery);
    const directory = await request(
      operator,
      '/api/super-admin/recruiters/' + recruit._id + '/analytics'
    );
    const recl = dashboard.reporting;
    const closure = verify ? 40 : 60;
    const alphaClosure = verify ? 33 : 50;
    assert.deepEqual(recl, directory.analytics.reporting);
    assert.deepEqual(recl.jobs, { total: 5, closed: verify ? 2 : 3, closureRate: closure });
    assert.deepEqual(recl.matches, {
      total: 3,
      shortlisted: verify ? 2 : 1,
      shortlistConversion: verify ? 67 : 33
    });
    assert.deepEqual(recl.shortlists, { candidate: 1, applicationLinked: 1 });
    assert.deepEqual(recl.applications, {
      total: 4,
      submitted: 1,
      reviewing: 1,
      rejected: 1,
      withdrawn: 1
    });
    assert.equal(recl.analysisEvents, 2);
    assert.equal(directory.analytics.hiringRate, closure);
    assert.deepEqual(admin.reporting.snapshot, platform.summary.recruiterPerformance.reporting);
    assert.equal(admin.reporting.snapshot.jobs.closureRate, alphaClosure);
    assert.equal(admin.reporting.snapshot.jobs.total, 6);
    assert.equal(admin.reporting.unattributedJobs, 2);
    assert.equal(
      admin.recruiterMetrics.find((row) => String(row._id) === String(recruit._id)).shortlists,
      1
    );
    assert.equal(admin.candidateAnalytics.aiEnhancementVerified, false);
    for (const assigned of [red, blue]) {
      const metric = admin.teamMetrics.find((row) => row.name === assigned.name);
      assert.equal(metric.totalJobs, 2);
      assert.equal(metric.jobClosureRate, 50);
    }
    const scopedTeam = () => request(owner, '/api/admin-console/performance?teamId=' + red._id);
    const firstTeam = await scopedTeam();
    assert.equal(firstTeam.reporting.snapshot.analysisEvents, 1);
    assert.equal(firstTeam.reporting.snapshot.applications, null);
    assert.ok(
      firstTeam.recentActivity.every(
        (event) => !event.route.startsWith('/api/recruiter-hub/candidates/')
      )
    );
    await Membership.updateOne({ userId: recruit._id, teamId: red._id }, { status: 'disabled' });
    const afterMove = await scopedTeam();
    assert.deepEqual(afterMove.reporting, firstTeam.reporting);
    assert.equal(afterMove.teamMetrics[0].totalJobs, 2);
    assert.equal(afterMove.teamMetrics[0].activeMembers, 0);
    assert.equal(afterMove.teamMetrics[0].candidatesAnalyzed, 1);
    const teamDirectory = await request(owner, '/api/admin-console/teams?page=1');
    const redTeam = teamDirectory.teams.find((row) => row.name === red.name);
    assert.equal(redTeam.jobClosureRate, 50);
    assert.equal(redTeam.totalJobs, 2);
    assert.equal(redTeam.activeMembers, 0);
    assert.equal(redTeam.candidatesAnalyzed, 1);
    assert.ok(
      !JSON.stringify([dashboard, admin, platform, directory]).includes('PRIVATE_EVIDENCE_CANARY')
    );
    await request(owner, '/api/super-admin/analytics' + orgQuery, 403);
    await request(otherOwner, '/api/admin-console/performance?teamId=' + red._id, 404);
    const dev = await request(developer, '/api/dashboard/summary');
    assert.ok(!JSON.stringify(dev).includes('PRIVATE_EVIDENCE_CANARY'));
    assert.deepEqual(await snapshot(), before);
    const browserRoutes = [];
    if (browserBuild) {
      const { startBrowser } = require('../fixtures/disposableBrowser');
      const browser = await startBrowser();
      try {
        for (const [actor, path, label, value] of [
          [
            recruit,
            '/app/recruiter/analytics',
            'Match-to-shortlist conversion',
            verify ? '67%' : '33%'
          ],
          [owner, '/app/admin/performance?tab=teams', 'Job closure rate', '50%'],
          [operator, '/super-admin/analytics', 'Job closure rate', verify ? '43%' : '57%']
        ]) {
          const session = { _id: actor._id, id: actor._id, name: actor.name, role: actor.role };
          const page = await browser.page({
            init: `if (location.origin === ${JSON.stringify(origin)}) {
              globalThis.__DEVINSIGHT_API_ORIGIN__ = location.origin;
              localStorage.setItem('token', ${JSON.stringify(sign(actor))});
              localStorage.setItem('user', ${JSON.stringify(JSON.stringify(session))});
              localStorage.setItem('loginExpiry', String(Date.now() + 600000));
            }`
          });
          try {
            await page.navigate(origin + path);
            await page.wait(
              `document.body.innerText.includes(${JSON.stringify(label)}) &&
                document.body.innerText.includes(${JSON.stringify(value)})`,
              path + ' shows ' + label + ' and ' + value
            );
            browserRoutes.push({ path, label, value });
          } finally {
            await page.close();
          }
        }
      } finally {
        await browser.stop();
      }
    }

    const window = utcReportingWindow(7, new Date('2026-03-08T16:00:00-08:00'));
    assert.equal(window.since.toISOString(), '2026-03-03T00:00:00.000Z');
    assert.equal(window.until.toISOString(), '2026-03-10T00:00:00.000Z');
    await Audit.collection.insertMany([
      audit({ timestamp: new Date('2026-03-02T23:59:59.999Z') }),
      audit({ timestamp: new Date('2026-03-03T00:00:00.000Z') }),
      audit({ timestamp: new Date('2026-03-09T23:59:59.999Z') }),
      audit({ timestamp: new Date('2026-03-10T00:00:00.000Z') })
    ]);
    const historic = await loadRecruiterMetricFacts({ organizationId: alpha._id, window });
    assert.equal(historic.analysisEvents, 2);
    const emptyFacts = await loadRecruiterMetricFacts({ organizationId: empty._id });
    assert.deepEqual(emptyFacts.jobs, { total: 0, closed: 0, closureRate: null });
    assert.equal(emptyFacts.matches.shortlistConversion, null);
    evidence = {
      variant: verify ? 'fresh-final' : 'implementation',
      expected: { closure, alphaClosure, shortlistedMatches: verify ? 2 : 1 },
      observed: {
        recruiter: recl,
        organization: admin.reporting.snapshot,
        red: firstTeam.reporting.snapshot,
        historic,
        empty: emptyFacts
      },
      historicalTeamInvariant: true,
      teamDirectoryParity: true,
      browserRoutes,
      ownRoleBoundaries: true,
      privateEvidenceExcluded: true,
      sourceFactsUnchangedOnReads: true
    };
  }
);
