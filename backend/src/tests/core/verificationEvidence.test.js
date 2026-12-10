const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { evidenceWriter } = require('../fixtures/verificationEvidence');

test('default evidence is isolated and removed while explicit evidence is retained exclusively', () => {
  const hooks = [];
  const scope = { after: (hook) => hooks.push(hook) };
  const emit = evidenceWriter(scope, 'temporary-fixture.json');
  const temporary = emit({ temporary: true });
  const preserved = path.join(path.dirname(temporary), 'explicit-fixture.json');
  let retained = false;
  try {
    const writeExplicit = evidenceWriter(scope, 'unused.json', preserved);
    writeExplicit({ first: true });
    retained = true;
    writeExplicit({ final: true });
    const overwrite = evidenceWriter(scope, 'unused.json', preserved);
    assert.throws(() => overwrite({ overwritten: true }), { code: 'EEXIST' });
    assert.deepEqual(JSON.parse(fs.readFileSync(preserved)), { final: true });
    hooks.pop()();
    hooks.pop()();
    assert.equal(fs.existsSync(preserved), true);
  } finally {
    if (retained) fs.unlinkSync(preserved);
    for (const hook of hooks.reverse()) hook();
  }
  assert.equal(fs.existsSync(temporary), false);
  assert.equal(fs.existsSync(path.dirname(temporary)), false);
});
