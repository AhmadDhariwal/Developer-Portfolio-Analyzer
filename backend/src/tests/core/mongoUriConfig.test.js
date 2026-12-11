const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../../core/config/mongoUriConfig');
const { load } = require('../fixtures/publicPortfolioFixture');

const backendRoot = path.resolve(__dirname, '../../..');

function runNode(scriptPath, args = [], envOverrides = {}) {
  return new Promise((resolve) => {
    const cleanEnv = {
      ...Object.fromEntries(
        ['SystemRoot', 'PATH', 'TEMP', 'TMP', 'WINDIR']
          .filter((key) => process.env[key] !== undefined)
          .map((key) => [key, process.env[key]])
      ),
      ...envOverrides
    };
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: backendRoot,
      env: cleanEnv,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 10000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('resolveMongoUri handles canonical, legacy, conflicting, missing and all supported MongoDB formats safely', () => {
  assert.throws(
    () => resolveMongoUri({}),
    (error) => error.code === 'MONGODB_CONFIG_MISSING' && !/mongodb:\/\//i.test(error.message)
  );
  assert.deepEqual(resolveMongoUri({}, { required: false }), {
    uri: null,
    source: null,
    legacyFallback: false
  });

  const canonical = 'mongodb://127.0.0.1:27017/devinsight';
  assert.deepEqual(resolveMongoUri({ MONGODB_URI: `  ${canonical}  ` }), {
    uri: canonical,
    source: 'MONGODB_URI',
    legacyFallback: false
  });

  assert.deepEqual(resolveMongoUri({ MONGO_URI: canonical }), {
    uri: canonical,
    source: 'MONGO_URI',
    legacyFallback: true
  });

  assert.deepEqual(resolveMongoUri({ MONGODB_URI: canonical, MONGO_URI: canonical }), {
    uri: canonical,
    source: 'MONGODB_URI',
    legacyFallback: false
  });

  const secretPrimary = 'mongodb://alice:super-secret-pass@db1.example.internal:27017/app';
  const secretLegacy = 'mongodb://bob:other-secret-pass@db2.example.internal:27017/legacy';
  assert.throws(
    () => resolveMongoUri({ MONGODB_URI: secretPrimary, MONGO_URI: secretLegacy }),
    (error) => {
      assert.equal(error.code, 'MONGODB_CONFIG_CONFLICT');
      assert.doesNotMatch(error.message, /super-secret-pass|other-secret-pass|alice|bob|db1|db2/);
      return true;
    }
  );

  const supportedFormats = [
    'mongodb://127.0.0.1:27017/devinsight',
    'mongodb://127.0.0.1:27141/?replicaSet=profileB2Security',
    'mongodb://user:pass@host1.internal:27017,host2.internal:27017/devinsight?replicaSet=rs0&w=majority',
    'mongodb://[::1]:27017/devinsight',
    'mongodb+srv://appuser:pass@cluster0.example.mongodb.net/devinsight?retryWrites=true&w=majority',
    'mongodb://%2Fvar%2Frun%2Fmongodb-27017.sock/devinsight'
  ];
  for (const uri of supportedFormats) {
    assert.equal(resolveMongoUri({ MONGODB_URI: uri }).uri, uri);
  }

  for (const invalid of [
    'http://127.0.0.1:27017/devinsight',
    'mongodb://bad host/devinsight',
    'mongodb://127.0.0.1:27017/devinsight\nextra'
  ]) {
    assert.throws(
      () => resolveMongoUri({ MONGODB_URI: invalid }),
      (error) => error.code === 'MONGODB_CONFIG_INVALID' && !error.message.includes('bad host')
    );
  }
});

test('sanitizeMongoErrorMessage redacts MongoDB URIs and embedded credentials', () => {
  const error = new Error(
    'Failed connecting to mongodb+srv://svc:TopSecret123@cluster0.example.net/prod?w=majority via user:pw@host'
  );
  const sanitized = sanitizeMongoErrorMessage(error);
  assert.doesNotMatch(sanitized, /TopSecret123|svc|cluster0|pw|user/);
  assert.match(sanitized, /\[REDACTED_MONGODB_URI\]/);
  assert.match(sanitized, /\[REDACTED_CREDENTIALS\]@/);
});

test('validateEnv enforces canonical/legacy/conflict DB rules before startup without exposing URIs', (t) => {
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  });

  process.env.JWT_SECRET = 'validate-env-test-secret-over-24-chars';
  process.env.STORAGE_DRIVER = 'filesystem';
  delete process.env.MONGODB_URI;
  delete process.env.MONGO_URI;
  delete process.env.WORKER_METRICS_PORT;
  delete process.env.WORKER_METRICS_HOST;

  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));

  const envModule = load('core/config/env.js', {
    './newsConfig': {
      newsEnvShape: {},
      validateNewsRelationships() {},
      auditNewsConfiguration: () => ({ missing: [], deprecated: [] })
    }
  });

  assert.throws(() => envModule.validateEnv(), /Set MONGODB_URI/);

  process.env.MONGO_URI = 'mongodb://legacy-user:legacy-pass@127.0.0.1:27017/legacy_db';
  const legacyEnv = envModule.validateEnv();
  assert.equal(legacyEnv.MONGODB_URI, process.env.MONGO_URI);
  assert.ok(warns.some((line) => line.includes('MONGO_URI is deprecated')));
  assert.ok(!warns.join(' ').includes('legacy-pass'));
  assert.ok(!logs.join(' ').includes('legacy-pass'));
  assert.match(logs.join(' '), /DB=configured/);

  process.env.MONGODB_URI = 'mongodb://primary-user:primary-pass@127.0.0.1:27017/primary_db';
  assert.throws(
    () => envModule.validateEnv(),
    (error) =>
      error.code === 'MONGODB_CONFIG_CONFLICT' && !/primary-pass|legacy-pass/.test(error.message)
  );
});

test('runtime entry points and operational scripts fail safely on missing or conflicting database configuration', async () => {
  const baseEnv = {
    NODE_ENV: 'development',
    JWT_SECRET: 'startup-validation-secret-minimum-24-chars',
    OTEL_SDK_DISABLED: 'true',
    WEEKLY_REPORT_SCHEDULER_ENABLED: 'true'
  };

  for (const [label, scriptPath, extraEnv] of [
    ['combined', path.join(backendRoot, 'index.js'), { APP_PROCESS_ROLE: 'combined' }],
    ['api', path.join(backendRoot, 'index.js'), { APP_PROCESS_ROLE: 'api' }],
    ['worker', path.join(backendRoot, 'index.js'), { APP_PROCESS_ROLE: 'worker' }],
    [
      'weeklyReports',
      path.join(backendRoot, 'src/modules/weekly-reports/workers/weeklyReports.js'),
      {}
    ],
    ['auditCourseCatalog', path.join(backendRoot, 'src/scripts/auditCourseCatalog.js'), {}],
    ['migrateCourseIndexes', path.join(backendRoot, 'src/scripts/migrateCourseIndexes.js'), {}]
  ]) {
    const missing = await runNode(scriptPath, [], {
      ...baseEnv,
      ...extraEnv,
      MONGODB_URI: '',
      MONGO_URI: ''
    });
    assert.notEqual(missing.code, 0, `${label} must fail when DB URI is missing`);

    const conflict = await runNode(scriptPath, [], {
      ...baseEnv,
      ...extraEnv,
      MONGODB_URI: 'mongodb://u1:secretA@127.0.0.1:27017/one',
      MONGO_URI: 'mongodb://u2:secretB@127.0.0.1:27017/two'
    });
    assert.notEqual(conflict.code, 0, `${label} must fail on conflicting URIs`);
    assert.doesNotMatch(conflict.stdout + conflict.stderr, /secretA|secretB/);
  }
});
