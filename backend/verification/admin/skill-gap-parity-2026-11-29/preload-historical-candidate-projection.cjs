const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const Module = require("node:module");
const path = require("node:path");

const root = path.resolve(__dirname, "../../../..");
const relativePath =
  "backend/src/modules/recruiter/services/matching/matchingService.js";
const filename = path.join(root, relativePath);
const revision = "174c66edb585ebd5ce61b185043c5d2d5546ead3";
const historicalSource = execFileSync(
  "git",
  ["show", revision + ":" + relativePath],
  {
    cwd: root,
    encoding: "utf8",
  },
);
assert.ok(
  !require.cache[filename],
  "Load the historical module before the test imports it",
);

// Keep the Express route, database fixture and assertions identical across both test runs.
const historicalModule = new Module(filename, module);
historicalModule.filename = filename;
historicalModule.paths = module.paths;
require.cache[filename] = historicalModule;
historicalModule._compile(historicalSource, filename);
