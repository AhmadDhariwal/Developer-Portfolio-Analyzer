const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const ts = require('../../../../frontend/node_modules/typescript');
const { Observable, of, lastValueFrom } = require('../../../../frontend/node_modules/rxjs');

const file = path.resolve(
  __dirname,
  '../../../../frontend/src/app/features/super-admin/shared/platform-directory-pages.ts'
);
const artifact = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const input = new Module(file, module);
input.filename = file;
input.paths = Module._nodeModulePaths(path.dirname(file));
input._compile(artifact, file);
const { readPlatformDirectory } = input.exports;

test('directory helpers retain scope, retrieve all pages once, and reset accumulation per subscriber', async () => {
  const requests = [];
  const expected = Array.from({ length: 205 }, (_, i) => 'actor-' + i);
  const read = readPlatformDirectory(
    (query) => {
      requests.push(query);
      const start = (Number(query.page) - 1) * 100;
      return of({ items: expected.slice(start, start + 100), totalPages: 3 });
    },
    { organizationId: 'fixture-organization', teamId: 'fixture-team', search: 'QA', limit: '200' }
  );
  assert.deepEqual(await lastValueFrom(read), expected);
  assert.deepEqual(await lastValueFrom(read), expected);
  assert.deepEqual(
    requests.map(({ page }) => page),
    ['1', '2', '3', '1', '2', '3']
  );
  assert.ok(
    requests.every(
      ({ limit, organizationId, teamId, search }) =>
        limit === '100' &&
        organizationId === 'fixture-organization' &&
        teamId === 'fixture-team' &&
        search === 'QA'
    )
  );
  assert.equal(new Set(expected).size, 205);
});

test('unsubscribing while another directory page loads cancels that request and suppresses stale results', async () => {
  const requests = [];
  const canceled = [];
  let pending;
  let emissions = 0;
  const stream = readPlatformDirectory((query) => {
    requests.push(query.page);
    if (query.page === '1') return of({ items: ['first'], totalPages: 2 });
    return new Observable((observer) => {
      pending = observer;
      return () => canceled.push(query.page);
    });
  });
  const subscription = stream.subscribe(() => {
    emissions += 1;
  });
  subscription.unsubscribe();
  pending.next({ items: ['stale'], totalPages: 2 });
  pending.complete();
  assert.deepEqual(requests, ['1', '2']);
  assert.deepEqual(canceled, ['2']);
  assert.equal(emissions, 0);
});
