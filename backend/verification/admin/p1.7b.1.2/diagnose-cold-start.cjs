const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const filename = path.resolve(__dirname, '../../../src/tests/core/platformSettingsWorkers.test.js');
const source = fs.readFileSync(filename, 'utf8');
const anchor = '      let response;\n      for (let attempt = 0; attempt < 100; attempt++) {';
const normalized = source.replace(/\r\n/g, '\n');
assert.ok(normalized.includes(anchor), 'Expected production-equivalent cold-start fixture');
const diagnostic = normalized
  .replace(
    anchor,
    '      let response;\n      const readinessStart = Date.now();\n      let connectionErrors = 0;\n      api.on("exit", (code, signal) => console.log(JSON.stringify({ coldStartExit: code, signal })));\n      for (let attempt = 0; attempt < 450; attempt++) {'
  )
  .replace(
    '        } catch {\n          await delay(100);\n        }',
    '        } catch {\n          connectionErrors++;\n          await delay(100);\n        }'
  )
  .replace(
    '      assert.equal(\n        response?.status,',
    '      console.log(JSON.stringify({ coldStartElapsedMs: Date.now() - readinessStart, connectionErrors, status: response?.status ?? null, originalPollBudgetMs: 10000 }));\n      assert.equal(\n        response?.status,'
  );
const copy = new Module(filename, module);
copy.filename = filename;
copy.paths = Module._nodeModulePaths(path.dirname(filename));
copy._compile(diagnostic, filename);
