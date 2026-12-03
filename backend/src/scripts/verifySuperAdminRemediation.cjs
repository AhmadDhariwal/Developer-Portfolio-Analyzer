const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createClient } = require('redis');

const root = path.resolve(__dirname, '../../..');
const output = path.join(root, 'backend/verification/admin/p1.7b.1.3');
const mode = process.argv[2];
const environment = {
  ...process.env,
  ADMIN_AUDIT_VERIFICATION_OUTPUT: path.join(output, 'admin-audit-evidence.json'),
  DPA_ADMIN_REMEDIATION_EVIDENCE_DIR: path.join(output, 'admin-security'),
  NOTIFICATION_VERIFICATION_DIRECTORY: path.join(output, 'notifications'),
  REQUEST_FLOW_VERIFICATION_OUTPUT: path.join(output, 'request-flow'),
  APPLICATION_WORKFLOW_EVIDENCE_FILE: path.join(output, 'application-workflow-evidence.json'),
  APPLICATION_CONCURRENCY_EVIDENCE_FILE: path.join(output, 'application-concurrency-evidence.json'),
  REDIS_URL: '',
  UPSTASH_REDIS_HOST: '',
  UPSTASH_REDIS_TOKEN: '',
  SETTINGS_TEST_REDIS_URL: '',
  RECRUITER_TEST_REDIS_URL: '',
  RECRUITER_TEST_REDIS_DISPOSABLE: ''
};
delete environment.UPSTASH_REDIS_PORT;

async function run(name, args, extra = {}) {
  const log = fs.createWriteStream(path.join(output, name + '.log'));
  const start = Date.now();
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...environment, ...extra },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  await new Promise((resolve) => log.end(resolve));
  const result = { name, args, code, elapsedMs: Date.now() - start };
  console.log(JSON.stringify(result));
  return result;
}

async function withRedis(action, requestedPort = 0) {
  // Only the legacy infrastructure suite requires 27392; other runs use fresh ports.
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(requestedPort, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const redis = spawn(
    'wsl.exe',
    [
      '--',
      'redis-server',
      '--port',
      String(port),
      '--bind',
      '127.0.0.1',
      '--save',
      '',
      '--appendonly',
      'no'
    ],
    { windowsHide: true, stdio: 'ignore' }
  );
  const url = `redis://127.0.0.1:${port}`;
  const client = createClient({ url, socket: { reconnectStrategy: false, connectTimeout: 1000 } });
  client.on('error', () => {});
  try {
    const deadline = Date.now() + 20000;
    while (!client.isReady && Date.now() < deadline) {
      await client.connect().catch(() => {});
      if (!client.isReady) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(client.isReady, 'Owned disposable Redis must be ready');
    await action({
      REDIS_URL: url,
      SETTINGS_TEST_REDIS_URL: url,
      RECRUITER_TEST_REDIS_URL: url,
      RECRUITER_TEST_REDIS_DISPOSABLE: 'true'
    });
  } finally {
    // Only the listener started above is eligible for shutdown.
    if (client.isReady) await client.sendCommand(['SHUTDOWN', 'NOSAVE']).catch(() => {});
    if (client.isOpen) await client.disconnect();
    redis.kill();
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(path.join(output, 'admin-security'), { recursive: true });
  const results = [];
  if (mode === 'original' || mode === 'observe') {
    await withRedis(async (env) =>
      results.push(
        await run('redis-' + mode, ['backend/src/scripts/diagnosePlatformColdStart.cjs'], {
          ...env,
          NODE_OPTIONS: `--require=${path.join(__dirname, 'platformColdStartProbe.cjs')}`,
          DPA_COLD_START_OBSERVE: mode === 'observe' ? 'true' : ''
        })
      )
    );
  } else if (mode === 'redis' || mode === 'redis-settings') {
    for (let index = mode === 'redis-settings' ? 2 : 1; index <= 3; index++) {
      await withRedis(
        async (env) =>
          results.push(
            await run(
              'redis-clean-' + index,
              [
                '--test',
                '--test-reporter=spec',
                '--test-concurrency=1',
                'backend/src/tests/core/platformSettingsWorkers.test.js',
                ...(index === 1
                  ? [
                      'backend/src/tests/core/infrastructureWorkers.test.js',
                      'backend/src/tests/recruiter/recruiterAcceptance.integration.test.js',
                      'backend/src/tests/recruiter/recruiterSummaryRedis.integration.test.js'
                    ]
                  : [])
              ],
              {
                ...env,
                NODE_OPTIONS: `--require=${path.join(__dirname, 'platformColdStartProbe.cjs')}`
              }
            )
          ),
        index === 1 ? 27392 : 0
      );
      fs.writeFileSync(
        path.join(output, mode + '-results.json'),
        JSON.stringify(results, null, 2) + '\n'
      );
    }
  } else if (mode === 'backend') {
    const paths = execFileSync('rg', ['--files', 'backend/src/tests'], {
      cwd: root,
      encoding: 'utf8'
    })
      .trim()
      .split(/\r?\n/);
    const files = paths.filter(
      (file) =>
        /\.test\.js$/.test(file) &&
        (/[/\\](admin|notifications|recruiter)[/\\]/.test(file) ||
          /[/\\](tenantAudit\.integration|auditLogSerialization|requestFlowGovernance|platformSettingsSession\.integration)\.test\.js$/.test(
            file
          )) &&
        !/recruiterAcceptance|recruiterSummaryRedis/.test(file)
    );
    results.push(
      await run('backend-regression', [
        '--test',
        '--test-reporter=spec',
        '--test-concurrency=1',
        ...files
      ])
    );
  } else throw Error('Expected original, observe, redis or backend');
  fs.writeFileSync(
    path.join(output, mode + '-results.json'),
    JSON.stringify(results, null, 2) + '\n'
  );
  process.exitCode = results.some((result) => result.code !== 0) ? 1 : 0;
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
