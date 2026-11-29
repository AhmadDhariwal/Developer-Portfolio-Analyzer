const Module = require('node:module');
const path = require('node:path');

// Opt-in diagnostic preload for the disposable API process only.
if (path.resolve(process.argv[1] || '') === path.resolve(__dirname, '../../index.js')) {
  const started = performance.now();
  const originalLoad = Module._load;
  let depth = 0;
  Module._load = function (request, ...args) {
    const begin = performance.now();
    depth += 1;
    try {
      return originalLoad.call(this, request, ...args);
    } finally {
      depth -= 1;
      const elapsedMs = Math.round(performance.now() - begin);
      if (depth === 1 && elapsedMs >= 100) {
        process.stderr.write(JSON.stringify({ phase: 'module', request, elapsedMs }) + '\n');
      }
    }
  };
  const originalLog = console.log;
  console.log = (...args) => {
    const message = args.map(String).join(' ');
    for (const phase of ['MongoDB Connected:', '[redis] connected', 'server started']) {
      if (message.includes(phase)) {
        process.stderr.write(
          JSON.stringify({ phase, elapsedMs: Math.round(performance.now() - started) }) + '\n'
        );
      }
    }
    originalLog(...args);
  };
  setImmediate(() => {
    process.stderr.write(
      JSON.stringify({
        phase: 'imports-complete',
        elapsedMs: Math.round(performance.now() - started)
      }) + '\n'
    );
  });
}
