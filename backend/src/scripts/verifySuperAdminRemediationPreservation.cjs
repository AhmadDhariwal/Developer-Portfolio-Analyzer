const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const directory = 'backend/verification/admin/p1.7b.1.3';
const resolve = (file) => path.join(root, file);
const read = (file) => JSON.parse(fs.readFileSync(resolve(file), 'utf8').replace(/^\uFEFF/, ''));
const hash = (file) =>
  createHash('sha256')
    .update(fs.readFileSync(resolve(file)))
    .digest('hex');
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trimEnd();
const write = (file, value) =>
  fs.writeFileSync(resolve(directory + '/' + file), JSON.stringify(value, null, 2) + '\n');
const changed = [
  ...read(directory + '/source-preflight.json').map((record) => record.path),
  read(directory + '/fixture-preflight.json').path
];
const addedSource = [
  'backend/src/scripts/platformColdStartProbe.cjs',
  'backend/src/scripts/diagnosePlatformColdStart.cjs',
  'backend/src/scripts/verifySuperAdminRemediation.cjs',
  'backend/src/scripts/verifySuperAdminMembershipBrowser.cjs',
  'backend/src/scripts/verifySuperAdminRemediationPreservation.cjs',
  'frontend/scripts/super-admin-remediation.vitest.config.mjs'
];

function verifyHistorical() {
  const inventories = execFileSync(
    'rg',
    [
      '--files',
      'backend/verification/admin',
      '-g',
      'file-inventory.json',
      '-g',
      'FILE-INVENTORY.json'
    ],
    { cwd: root, encoding: 'utf8' }
  )
    .trim()
    .split(/\r?\n/)
    .filter((file) => !file.replaceAll('\\', '/').includes('/p1.7b.1.3/'));
  const results = [];
  for (const inventory of inventories) {
    const data = read(inventory);
    const unique = new Map();
    function collect(value) {
      if (!value || typeof value !== 'object') return;
      if (typeof value.path === 'string' && typeof value.sha256 === 'string') {
        let file = value.path.replaceAll('\\', '/');
        const marker = '/Developer-Portfolio-Analyzer/';
        if (file.includes(marker)) file = file.slice(file.lastIndexOf(marker) + marker.length);
        unique.set(file + ':' + value.sha256.toLowerCase(), { path: file, sha256: value.sha256 });
      }
      for (const child of Object.values(value)) collect(child);
    }
    collect(data);
    const records = [...unique.values()];
    const comparisons = records
      .filter((record) => record.path && record.sha256)
      .map((record) => ({
        path: record.path,
        expected: record.sha256.toLowerCase(),
        actual: fs.existsSync(resolve(record.path)) ? hash(record.path) : null
      }));
    results.push({
      inventory,
      total: comparisons.length,
      matched: comparisons.filter((record) => record.actual === record.expected).length,
      differences: comparisons.filter((record) => record.actual !== record.expected)
    });
  }
  write('historical-inventory-verification.json', results);
  return results;
}

if (process.argv[2] === 'capture') {
  const prior = read('backend/verification/admin/p1.7b.1.2/git-preflight.json');
  assert.equal(git('branch', '--show-current'), 'fix/super-admin');
  assert.equal(git('rev-parse', 'HEAD'), prior.head);
  assert.equal(git('ls-files', '--stage'), prior.index.join('\n'));
  const paths = git('ls-files', '--cached', '--others', '--exclude-standard')
    .split(/\r?\n/)
    .filter((file) => !file.startsWith(directory + '/') && !addedSource.includes(file));
  const files = paths
    .filter(
      (file) =>
        !changed.includes(file) &&
        fs.existsSync(resolve(file)) &&
        fs.statSync(resolve(file)).isFile()
    )
    .map((file) => ({ path: file, sha256: hash(file) }));
  const priorComparisons = prior.files
    .filter((record) => !changed.includes(record.path))
    .map((record) => ({
      path: record.path,
      expected: record.sha256.toLowerCase(),
      actual: fs.existsSync(resolve(record.path)) ? hash(record.path) : null
    }));
  write('preservation-baseline.json', {
    branch: prior.branch,
    head: prior.head,
    target: 'not applicable',
    index: prior.index,
    status: git('status', '--porcelain=v1').split('\n'),
    note: 'Git branch/status were inspected before edits. Source-preflight and fixture-preflight retain before-edit source hashes. This broad hash snapshot was captured during verification; historical preflight comparisons cover pre-existing user changes. The initial sandbox-wide PowerShell hash scan was too slow and was superseded.',
    files,
    priorDifferences: priorComparisons.filter((record) => record.expected !== record.actual)
  });
  verifyHistorical();
  console.log(
    JSON.stringify({
      captured: files.length,
      priorDifferences: priorComparisons.filter((record) => record.expected !== record.actual)
        .length
    })
  );
} else if (process.argv[2] === 'recover-test-evidence') {
  // These exact files were clean at the initial Git preflight. Legacy suites
  // rewrote them before their opt-in output destinations were configured.
  // Preserve this run's results, then recover only these task-caused overwrites.
  const expected = {
    'backend/verification/admin/p1.6a.2/raw-audit-inspection.json':
      '6fafb33d9984ee3a483658959d0cacad832cf1a6039bd4650fc8029fac6ac436',
    'backend/verification/admin/p1.6c.3.1/backend-evidence.json':
      'ce0a66769862ca1e612d80a473b5c1130c6230ba26942b04fd838d43985c6299',
    'backend/verification/notifications/integration-results.json':
      '0392a069c5f7d06f5a722f98941857430e051167faff07f48d10f896e6213001',
    'backend/verification/architecture/request-flow-governance-results.json':
      'd6662b72cc22715009291d78f85667924a96ca9e39c2e5dffba123675bd89d50',
    'backend/verification/jobs-hub/p1.4b-workflow-tests.json':
      '294d436750146d0aaf86007fbaa1a716f32c8e6cc57d9e49df801fdb75ad02ea',
    'backend/verification/jobs-hub/p1.5b/concurrency-tests.json':
      '570f39cf6a521fc8ad987d7f4f47bbe1315518ee093f24b28332b84d71473621'
  };
  const baseline = read(directory + '/preservation-baseline.json');
  const recovered = fs.existsSync(resolve(directory + '/legacy-test-evidence-recovery.json'))
    ? read(directory + '/legacy-test-evidence-recovery.json')
    : [];
  for (const source of read(directory + '/source-preflight.json')) {
    const entry = baseline.files.find((record) => record.path === source.path);
    if (entry) {
      assert.equal(entry.sha256, source.sha256.toLowerCase());
      baseline.files = baseline.files.filter((record) => record !== entry);
    }
  }
  for (const [file, expectedHash] of Object.entries(expected)) {
    if (recovered.some((record) => record.path === file)) {
      assert.equal(hash(file), expectedHash);
      continue;
    }
    assert.equal(git('diff', '--cached', '--name-only', '--', file), '');
    const original = execFileSync('git', ['show', 'HEAD:' + file], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024
    });
    assert.equal(createHash('sha256').update(original).digest('hex'), expectedHash);
    const retained = directory + '/recovered-run-' + path.basename(file);
    fs.copyFileSync(resolve(file), resolve(retained));
    const runHash = hash(file);
    // Windows indexers can briefly hold a verification file without write sharing.
    for (let attempt = 0; ; attempt++) {
      try {
        fs.writeFileSync(resolve(file), original);
        break;
      } catch (error) {
        if (attempt >= 19 || !['UNKNOWN', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    }
    const entry = baseline.files.find((record) => record.path === file);
    assert.ok(entry);
    entry.sha256 = expectedHash;
    recovered.push({
      path: file,
      retained,
      runHash,
      recoveredSha256: hash(file),
      source:
        'HEAD, clean at initial preflight; digest corroborated by retained historical inventories'
    });
  }
  write('legacy-test-evidence-recovery.json', recovered);
  write('preservation-baseline.json', baseline);
  verifyHistorical();
  console.log(JSON.stringify({ recovered: recovered.length }));
} else if (process.argv[2] === 'summary') {
  const contents = (name) => fs.readFileSync(resolve(directory + '/' + name), 'utf8');
  const counts = (name) => {
    const value = contents(name);
    const result = { log: name };
    for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
      const matches = [...value.matchAll(new RegExp(`^[ℹ#]\\s+${key}\\s+(\\d+)`, 'gm'))];
      result[key] = matches.length ? Number(matches.at(-1)[1]) : null;
    }
    return result;
  };
  const extract = (name, marker) =>
    contents(name)
      .split(/\r?\n/)
      .filter((line) => line.includes(marker))
      .map((line) => JSON.parse(line.slice(line.indexOf(marker) + marker.length)));
  const coldStarts = [1, 2, 3].map((index) => ({
    run: index,
    ...extract('redis-clean-' + index + '.log', 'COLD_START_EVIDENCE: ')[0]
  }));
  const angularCounts = (name) => {
    const value = contents(name);
    const tests = value.match(/^\s*Tests\s+(.+)$/m)?.[1];
    const files = value.match(/^\s*Test Files\s+(.+)$/m)?.[1];
    assert.ok(tests && files, 'Angular run must have a complete summary: ' + name);
    return {
      log: name,
      tests: Number(tests.match(/\((\d+)\)/)[1]),
      passed: Number(tests.match(/(\d+) passed/)?.[1] || 0),
      failed: Number(tests.match(/(\d+) failed/)?.[1] || 0),
      files: Number(files.match(/\((\d+)\)/)[1])
    };
  };
  const membership = extract('backend-final-focused.log', 'MEMBERSHIP_API_EVIDENCE: ');
  const invitation = extract('backend-final-focused.log', 'INVITATION_CONCURRENCY_EVIDENCE: ');
  assert.equal(membership.length, 1);
  assert.deepEqual(invitation.map((record) => record.winner).sort(), ['accepted', 'revoked']);
  write('membership-status-api-evidence.json', membership[0]);
  write('invitation-concurrency-evidence.json', invitation);
  const results = {
    backend: counts('backend-regression.log'),
    finalFocusedBackend: counts('backend-final-focused.log'),
    finalApplicationConcurrency: counts('application-concurrency-final.log'),
    dedicatedRedis: counts('redis-clean-1.log'),
    redisRepetitions: [counts('redis-clean-2.log'), counts('redis-clean-3.log')],
    coldStarts,
    angular: {
      defaultRun: angularCounts('angular.log'),
      controlledRun: angularCounts('angular-controlled.log'),
      finalRun: angularCounts('angular-final.log'),
      testDeadlinesChanged: false,
      runner: 'scripts/super-admin-remediation.vitest.config.mjs'
    },
    browser: read(directory + '/browser/membership-ui-evidence.json')
  };
  assert.equal(results.angular.finalRun.failed, 0);
  assert.equal(results.angular.finalRun.passed, results.angular.finalRun.tests);
  for (const result of [
    results.backend,
    results.finalFocusedBackend,
    results.finalApplicationConcurrency,
    results.dedicatedRedis,
    ...results.redisRepetitions
  ]) {
    assert.ok(result.tests > 0);
    assert.equal(result.fail, 0);
    assert.equal(result.cancelled, 0);
  }
  write('regression-results.json', results);
  verifyHistorical();
  console.log(
    JSON.stringify({
      backend: results.backend,
      focused: results.finalFocusedBackend,
      redis: results.dedicatedRedis,
      coldStarts
    })
  );
} else if (process.argv[2] === 'final') {
  const baseline = read(directory + '/preservation-baseline.json');
  const unexpected = baseline.files.filter(
    (record) => !fs.existsSync(resolve(record.path)) || hash(record.path) !== record.sha256
  );
  assert.deepEqual(unexpected, []);
  assert.equal(git('ls-files', '--stage'), baseline.index.join('\n'));
  assert.equal(git('branch', '--show-current'), baseline.branch);
  assert.equal(git('rev-parse', 'HEAD'), baseline.head);
  write('git-final.json', {
    branch: baseline.branch,
    head: baseline.head,
    indexUnchanged: true,
    preservedFiles: baseline.files.length,
    unexpected,
    status: git('status', '--porcelain=v1').split('\n')
  });
  const artifacts = [];
  function walk(relative) {
    for (const entry of fs.readdirSync(resolve(relative), { withFileTypes: true })) {
      const target = relative + '/' + entry.name;
      if (entry.isDirectory()) walk(target);
      else if (target !== directory + '/file-inventory.json') artifacts.push(target);
    }
  }
  walk(directory);
  write('file-inventory.json', {
    scope:
      'Task source and retained evidence; ignored Angular production output is regenerated by the documented build and is not part of this source/evidence inventory.',
    branch: baseline.branch,
    head: baseline.head,
    modified: changed,
    addedSource,
    artifacts: artifacts.sort(),
    moved: [],
    deleted: read(directory + '/cleanup.json').map((record) => record.path),
    inventoryExcludesItself: true,
    files: [...changed, ...addedSource, ...artifacts]
      .sort()
      .map((file) => ({ path: file, bytes: fs.statSync(resolve(file)).size, sha256: hash(file) }))
  });
  console.log(
    JSON.stringify({
      preservedFiles: baseline.files.length,
      indexUnchanged: true,
      taskFiles: changed.length + addedSource.length + artifacts.length
    })
  );
} else throw Error('Expected capture, recover-test-evidence, summary or final');
