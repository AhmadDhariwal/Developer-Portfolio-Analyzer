const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createPlatformOversightFixture } = require('../fixtures/platformOversightFixture');

test(
  'platform oversight reads distinguish account affiliation and direct authority',
  { timeout: 180000 },
  async (t) => {
    t.mock.method(require('dotenv'), 'config', () => ({ parsed: {} }));
    const fixture = await createPlatformOversightFixture();
    const { sign } = require('../../modules/auth/utils/authSessionToken');
    const server = fixture.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}/api/super-admin`;
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      console.log('OVERSIGHT_CLEANUP: ' + JSON.stringify(await fixture.stop()));
    });
    const request = async (path, actor = fixture.operator) => {
      const response = await fetch(origin + path, {
        headers: actor ? { Authorization: 'Bearer ' + sign(actor) } : {}
      });
      return { status: response.status, data: await response.json() };
    };
    const { User, Organization, Membership, Team } = fixture.models;
    const before = await Promise.all(
      [User, Organization, Membership, Team].map((model) =>
        model.collection.find({}).sort({ _id: 1 }).toArray()
      )
    );

    await t.test('all oversight readers keep explicit platform authorization', async () => {
      for (const actor of [
        fixture.admin,
        fixture.developer,
        fixture.people['Active Direct'],
        null
      ]) {
        for (const path of [
          '/organizations',
          '/organizations/' + fixture.alpha._id,
          '/admins',
          '/recruiters',
          '/developers',
          '/teams'
        ])
          assert.equal((await request(path, actor)).status, actor ? 403 : 401);
      }
    });
    await t.test(
      'affiliation includes missing and non-active direct grants; existing membership filter stays distinct',
      async () => {
        const page = await request(
          `/recruiters?affiliationId=${fixture.alpha._id}&limit=100&sort=name&sortOrder=asc`
        );
        assert.equal(page.status, 200);
        assert.equal(page.data.total, 33);
        const byName = new Map(page.data.recruiters.map((row) => [row.name, row]));
        for (const [name, status] of [
          ['Active Direct', 'active'],
          ['Disabled Direct', 'disabled'],
          ['Invited Direct', 'invited'],
          ['Inactive Account', 'active'],
          ['Affiliation Only', null]
        ]) {
          const row = byName.get(name);
          assert.equal(row.directOrganizationMembershipStatus, status);
          assert.equal(row.hasDirectOrganizationMembership, status !== null);
          assert.equal(row.isActive, name !== 'Inactive Account');
          assert.equal(row.organizationId._id, String(fixture.alpha._id));
        }
        assert.ok(!byName.has('Foreign Recruiter'));
        assert.equal(
          (await request(`/recruiters?organizationId=${fixture.alpha._id}`)).data.total,
          2
        );
        assert.equal(
          (await request(`/recruiters?affiliationId=${fixture.alpha._id}&active=false`)).data.total,
          1
        );
        assert.equal(
          (
            await request(
              `/recruiters?affiliationId=${fixture.alpha._id}&teamId=${fixture.foreignTeam._id}`
            )
          ).data.total,
          0
        );
        assert.deepEqual(
          page.data.recruiters.map((row) => row.name),
          page.data.recruiters.map((row) => row.name).sort((a, b) => a.localeCompare(b))
        );
        assert.doesNotMatch(
          JSON.stringify(page.data),
          /PRIVATE_OVERSIGHT_SENTINEL|password|providerMetadata|accessToken|sessionRevision|resume|applicationBody/
        );
      }
    );
    await t.test(
      'bounded paging is stable and filters/sort reject unrecognized values',
      async () => {
        const first = await request('/recruiters?limit=30&sort=name&sortOrder=asc');
        const second = await request('/recruiters?limit=30&page=2&sort=name&sortOrder=asc');
        assert.equal(first.data.recruiters.length, 30);
        assert.equal(second.data.recruiters.length, 4);
        assert.equal(first.data.totalPages, 2);
        assert.ok(
          second.data.recruiters.every(
            (row) => !first.data.recruiters.some((other) => other._id === row._id)
          )
        );
        for (const path of [
          '/teams?sort=password',
          '/admins?affiliationId=bad',
          '/developers?sortOrder=up',
          '/organizations?limit=101'
        ])
          assert.equal((await request(path)).status, 400);
      }
    );
    await t.test(
      'organization detail labels Recruiter memberships and exposes a minimal owner',
      async () => {
        const page = await request('/organizations/' + fixture.alpha._id);
        assert.equal(page.status, 200);
        assert.equal(page.data.organization.ownerId.name, 'Organization Owner');
        assert.equal(page.data.recruiters.total, 33);
        const row = page.data.recruiters.records.find((entry) => entry.name === 'Disabled Direct');
        assert.equal(row.isActive, true);
        assert.equal(row.directOrganizationMembershipStatus, 'disabled');
        assert.deepEqual(page.data.statistics, { openJobs: 0 });
        assert.doesNotMatch(JSON.stringify(page.data), /email|password|PRIVATE_OVERSIGHT_SENTINEL/);
      }
    );
    await t.test('operational counts have explicit affiliation and grant semantics', async () => {
      const organizations = (await request('/organizations?sort=name&sortOrder=asc')).data
        .organizations;
      assert.deepEqual(organizations.find((row) => row._id === String(fixture.alpha._id)).counts, {
        admins: 2,
        recruiters: 33,
        developers: 1,
        teams: 1
      });
      const teams = (await request(`/teams?organizationId=${fixture.alpha._id}`)).data;
      assert.equal(teams.total, 1);
      assert.equal(teams.teams[0].activeMemberships, 1);
      assert.equal(teams.teams[0].organizationId.name, fixture.alpha.name);
      const detail = (await request('/users/' + fixture.people['Disabled Direct']._id)).data;
      assert.equal(detail.user.directOrganizationMembershipStatus, 'disabled');
      assert.equal(detail.memberships.length, 0);
    });
    assert.deepEqual(
      await Promise.all(
        [User, Organization, Membership, Team].map((model) =>
          model.collection.find({}).sort({ _id: 1 }).toArray()
        )
      ),
      before
    );
  }
);
