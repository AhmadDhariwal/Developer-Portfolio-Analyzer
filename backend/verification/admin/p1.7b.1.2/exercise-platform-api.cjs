const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function exerciseApi({
  context,
  origin,
  auth,
  orgId,
  ids,
  fixturePassword,
  mongoose,
  uri,
  results
}) {
  const operations = [];
  const evidence = { operations, productionDataUsed: false };
  const call = async (operation, endpoint, method = 'GET', body, expected = 200) => {
    const response = await context.request.fetch(origin + '/api/super-admin' + endpoint, {
      method,
      headers: auth,
      ...(body === undefined ? {} : { data: body })
    });
    const payload = await response.json();
    operations.push({
      operation,
      method,
      status: response.status(),
      expected,
      keys: Object.keys(payload).sort(),
      issuedCookie: Boolean(response.headers()['set-cookie'])
    });
    assert.equal(response.status(), expected, operation);
    assert.equal(response.headers()['set-cookie'], undefined);
    assert.doesNotMatch(
      JSON.stringify(payload),
      /"(?:password|providerMetadata|sessionRevision|token|accessToken)"/
    );
    return payload;
  };
  try {
    await mongoose.connect(uri.toString());
    const db = mongoose.connection.db;
    for (const route of [
      'metrics',
      'dashboard',
      'analytics',
      'organizations',
      'admins',
      'recruiters',
      'developers',
      'teams',
      'settings'
    ]) {
      await call(route + '.read', '/' + route);
    }
    await call('organizations.detail', '/organizations/' + orgId);
    const audit = await call('activityLogs.read', '/activity-logs?limit=1');
    assert.equal(audit.logs.length, 1);
    assert.deepEqual(Object.keys(audit.logs[0]).sort(), [
      '_id',
      'action',
      'method',
      'statusCode',
      'timestamp'
    ]);
    assert.equal(audit.logs[0].action, 'Update platform settings');
    assert.ok(Number.isFinite(Date.parse(audit.logs[0].timestamp)));
    const storedAudit = await db.collection('auditlogs').findOne({
      _id: new mongoose.Types.ObjectId(audit.logs[0]._id)
    });
    assert.equal(audit.logs[0].timestamp, storedAudit.timestamp.toISOString());
    await call('unknown route', '/independent-acceptance-unknown', 'GET', undefined, 404);
    await call(
      'missing organization',
      '/organizations/' + new mongoose.Types.ObjectId(),
      'GET',
      undefined,
      404
    );
    await call('invalid organization ID', '/organizations/invalid', 'GET', undefined, 400);

    for (const [operation, suffix, expected] of [
      ['organizations.suspend', 'suspend', true],
      ['organizations.activate', 'activate', false]
    ]) {
      await call(operation, '/organizations/' + ids.orgB + '/' + suffix, 'PATCH');
      assert.equal(
        (await db.collection('organizations').findOne({ _id: ids.orgB })).isSuspended,
        expected
      );
    }
    const email = 'independent-lifecycle@platform.test';
    const { user } = await call(
      'users.create',
      '/users',
      'POST',
      {
        name: 'Independent Lifecycle',
        role: 'recruiter',
        organizationId: orgId,
        email,
        password: fixturePassword
      },
      201
    );
    const documentId = new mongoose.Types.ObjectId(user._id);
    assert.equal((await db.collection('users').findOne({ _id: documentId })).email, email);
    await call('users.read', '/users/' + user._id);
    await call('users.update', '/users/' + user._id, 'PATCH', {
      name: 'Independent Lifecycle Edited'
    });
    assert.equal(
      (await db.collection('users').findOne({ _id: documentId })).name,
      'Independent Lifecycle Edited'
    );
    for (const active of [false, true]) {
      await call('users.toggleActive', '/users/' + user._id + '/toggle-active', 'PATCH');
      assert.equal((await db.collection('users').findOne({ _id: documentId })).isActive, active);
    }
    await call('recruiters.analytics', '/recruiters/' + user._id + '/analytics');
    await call(
      'out-of-scope recruiter team',
      '/recruiters/' + user._id + '/teams',
      'POST',
      { teamId: String(ids.teamB1) },
      404
    );
    const team = String(ids.teamA1);
    const membership = { userId: documentId, organizationId: ids.orgA, teamId: ids.teamA1 };
    await call(
      'recruiters.assignTeam',
      '/recruiters/' + user._id + '/teams',
      'POST',
      { teamId: team },
      201
    );
    assert.equal((await db.collection('memberships').findOne(membership)).status, 'active');
    await call('recruiters.removeTeam', '/recruiters/' + user._id + '/teams/' + team, 'DELETE');
    assert.equal(await db.collection('memberships').findOne(membership), null);
    await call('users.delete', '/users/' + user._id, 'DELETE');
    assert.equal(await db.collection('users').findOne({ _id: documentId }), null);

    const fixtureSecret = 'disposable-independent-acceptance-setting';
    const write = await call('settings.update', '/settings', 'PUT', {
      integrations: { github: { apiKey: fixtureSecret } }
    });
    assert.equal(write.settings.integrations.github.apiKey, '');
    assert.equal(write.settings.secretStatus.githubApiKey, 'configured');
    const settings = () => db.collection('platformsettings').findOne({ scope: 'global' });
    const encrypted = (await settings()).integrations.github.apiKey;
    assert.ok(
      typeof encrypted === 'string' && encrypted.length && !encrypted.includes(fixtureSecret)
    );
    await call('settings.blankPreservesCredential', '/settings', 'PUT', {
      integrations: { github: { apiKey: '' } }
    });
    assert.equal((await settings()).integrations.github.apiKey, encrypted);
    evidence.mutationPersistenceVerified = true;
    evidence.secretEncryptedMaskedAndPreserved = true;
    results.positiveApiOperations = operations.length;
  } catch (error) {
    evidence.failure = error.message;
    throw error;
  } finally {
    await mongoose.disconnect();
    const output = process.env.DPA_REMEDIATION_OUTPUT || __dirname;
    fs.writeFileSync(
      path.join(output, 'API-ACCEPTANCE-EVIDENCE.json'),
      JSON.stringify(evidence, null, 2) + '\n'
    );
  }
}
module.exports = { exerciseApi };
