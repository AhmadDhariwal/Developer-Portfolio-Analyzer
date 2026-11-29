const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const filename = path.resolve(__dirname, '../tests/core/platformSettingsWorkers.test.js');
const original = path.resolve(
  __dirname,
  '../../verification/admin/p1.7b.1.3/original-platformSettingsWorkers.test.js.txt'
);
let source = fs.readFileSync(original, 'utf8').replace(/\r\n/g, '\n');
const anchor = '      let response;\n      for (let attempt = 0; attempt < 100; attempt++) {';
assert.ok(source.includes(anchor), 'Diagnostic applies only to the original cold-start poll');
source = source
  .replace(
    anchor,
    `      let response;
      const startupStart = Date.now();
      let connectionErrors = 0;
      for (let attempt = 0; attempt < ${process.env.DPA_COLD_START_OBSERVE ? 600 : 100}; attempt++) {`
  )
  .replace(
    '        } catch {\n          await delay(100);',
    '        } catch {\n          connectionErrors++;\n          await delay(100);'
  )
  .replace(
    '      assert.equal(\n        response?.status,',
    `      console.log('COLD_START_EVIDENCE: ' + JSON.stringify({elapsedMs: Date.now() - startupStart, connectionErrors, status: response?.status ?? null, originalPollBudgetMs: 10000}));
      assert.equal(
        response?.status,`
  );
const copy = new Module(filename, module);
copy.filename = filename;
copy.paths = Module._nodeModulePaths(path.dirname(filename));
copy._compile(source, filename);
