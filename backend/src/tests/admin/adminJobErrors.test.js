const test = require('node:test');
const assert = require('node:assert/strict');

// Exercise the controller after authorization to cover service errors that middleware
// denial alone cannot reach. No database or external providers are used.
test('Admin job creation preserves expected errors and sanitizes internal failures', async (t) => {
  const dotenv = require('dotenv');
  t.mock.method(dotenv, 'config', () => ({ parsed: {} }));
  const matching = require('../../modules/recruiter/services/matching/matchingService');
  let failure;
  t.mock.method(matching, 'createJob', async () => {
    if (failure) throw failure;
    return { _id: 'created-job' };
  });
  const { createAdminJob } = require('../../modules/admin/controllers/jobController');
  const send = async (body = { title: 'Engineer', description: 'Build useful software' }) => {
    const response = {
      status(code) {
        this.code = code;
        return this;
      },
      json(data) {
        this.data = data;
        return this;
      }
    };
    await createAdminJob(
      { body, user: { _id: 'actor' }, organizationId: 'organization' },
      response
    );
    return response;
  };
  assert.equal((await send()).code, 201);
  for (const field of ['statusCode', 'status', 'code']) {
    failure = Object.assign(new Error('Organization access denied.'), { [field]: 403 });
    const result = await send();
    assert.equal(result.code, 403);
    assert.deepEqual(result.data, { message: 'Organization access denied.' });
  }
  failure = null;
  for (const body of [
    {},
    { title: ' ', description: 'Description' },
    { title: {}, description: [] }
  ]) {
    assert.equal((await send(body)).code, 400);
  }
  failure = Object.assign(new Error('private schema details'), { name: 'ValidationError' });
  assert.deepEqual((await send()).data, { message: 'Invalid organization job.' });
  failure = new Error('private database failure and stack');
  t.mock.method(console, 'error', () => {});
  const internal = await send();
  assert.equal(internal.code, 500);
  assert.deepEqual(internal.data, { message: 'Failed to create organization job.' });
});
