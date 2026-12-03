const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const evidenceRoot = 'backend/verification/admin/p1.6c.3.1';
const baseline = JSON.parse(fs.readFileSync(path.join(root, evidenceRoot, 'git-baseline.json')));
const git = (...args) =>
  execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString();
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const modified = [
  'backend/src/core/middleware/orgMiddleware.js',
  'backend/src/modules/admin/controllers/jobController.js',
  'backend/src/modules/notifications/services/notificationService.js',
  'frontend/src/app/app.routes.ts',
  'frontend/src/app/features/admin/admin-routing.module.spec.ts',
  'frontend/src/app/features/admin/guards/organization-admin.guard.ts',
  'frontend/src/app/features/admin/styles/_organization-page.scss',
  'frontend/src/app/shared/utils/notification-navigation.spec.ts',
  'frontend/src/app/shared/utils/notification-navigation.ts'
];
const addedSource = [
  'backend/src/tests/admin/adminSecurityRemediation.integration.test.js',
  'backend/src/tests/admin/adminJobErrors.test.js',
  'backend/src/scripts/verifyAdminRemediationPreservation.js',
  'frontend/scripts/admin-remediation-harness.cjs',
  'frontend/scripts/verify-admin-remediation.cjs'
];
const expected = new Set([...modified, ...addedSource]);
const unexpectedChanges = [];
const deleted = [];
let preservedFiles = 0;
for (const [relative, original] of Object.entries(baseline.files)) {
  if (expected.has(relative)) continue;
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) deleted.push(relative);
  else if (hash(fs.readFileSync(absolute)) !== original) unexpectedChanges.push(relative);
  else preservedFiles++;
}
assert.deepEqual(unexpectedChanges, []);
assert.deepEqual(deleted, []);
assert.equal(
  git('ls-files', '--stage'),
  baseline.index,
  'The complete index must remain unchanged'
);
assert.equal(git('branch', '--show-current').trim(), baseline.branch);
assert.equal(git('rev-parse', 'HEAD').trim(), baseline.head);
assert.deepEqual(
  git('diff', '--name-only').trim().split('\n').filter(Boolean).sort(),
  [...modified].sort(),
  'Tracked edits must stay within the approved source inventory'
);
assert.equal(fs.existsSync(path.join(root, evidenceRoot, 'prepare.cjs')), false);
const artifacts = [];
for (const directory of [evidenceRoot, 'frontend/verification/admin/p1.6c.3.1']) {
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const target = relative + '/' + entry.name;
      if (entry.isDirectory()) walk(target);
      else artifacts.push(target);
    }
  };
  walk(directory);
}
const indexPath = evidenceRoot + '/file-inventory.json';
const inventory = {
  branch: baseline.branch,
  head: baseline.head,
  targetBranch: 'not applicable; no PR or integration requested',
  snapshotNote:
    'Hash baseline captured before application edits, after creating the task-owned regression scaffold. The seven staged QA files are pre-existing user work.',
  indexUnchanged: true,
  indexSha256: hash(baseline.index),
  preservedFiles,
  dependenciesExcludedFromContentHashing: true,
  preExistingStagedFiles: baseline.status
    .split('\n')
    .filter((line) => line.startsWith('A  '))
    .map((line) => line.slice(3)),
  modified,
  addedSource,
  artifacts: [...new Set([...artifacts, indexPath])].sort(),
  files: [...modified, ...addedSource, ...artifacts.filter((p) => p !== indexPath)].map(
    (relative) => ({
      path: relative,
      sha256: hash(fs.readFileSync(path.join(root, relative)))
    })
  ),
  moved: [],
  deletedSourceOrHistoricalFiles: [],
  deletedTaskOwnedTemporaryFiles: ['backend/verification/admin/p1.6c.3.1/prepare.cjs'],
  unexpectedChanges,
  missingBaselineFiles: deleted
};
fs.writeFileSync(path.join(root, indexPath), JSON.stringify(inventory, null, 2) + '\n');
console.log(
  JSON.stringify({
    indexUnchanged: true,
    preservedFiles,
    modified: modified.length,
    addedSource: addedSource.length,
    artifacts: inventory.artifacts.length,
    unexpectedChanges,
    deleted
  })
);
