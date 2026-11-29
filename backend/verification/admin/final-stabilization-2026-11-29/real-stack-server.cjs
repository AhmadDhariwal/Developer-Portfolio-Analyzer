'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('../../../node_modules/mongoose');
const bcrypt = require('../../../node_modules/bcryptjs');
const { startMongo } = require('../../../src/tests/fixtures/disposableRequestMongo');

const repositoryRoot = path.resolve(__dirname, '../../../../');
const backendRoot = path.join(repositoryRoot, 'backend');
const frontendRoot = path.join(repositoryRoot, 'frontend', 'dist', 'frontend', 'browser');
const fixturePassword = 'QaOnly!Dpa2026';
const databaseName = 'dpa_final_admin_acceptance_2026_11_29';
const apiSuccesses = [];
const apiFailures = [];
let cleanupOnExit;

const User = require('../../../src/modules/auth/models/user');
const Organization = require('../../../src/modules/admin/models/organization');
const Membership = require('../../../src/modules/admin/models/membership');
const Team = require('../../../src/modules/admin/models/team');
const Job = require('../../../src/modules/recruiter/models/Job');
const Analysis = require('../../../src/modules/skill-gap/models/analysis');
const AuditLog = require('../../../src/modules/admin/models/auditLog');
const Invitation = require('../../../src/modules/admin/models/invitation');
const Notification = require('../../../src/modules/notifications/models/notification');

function getPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function createUser({ id, name, email, role, organizationId, passwordHash, isPublic = false }) {
  return new User({
    _id: id,
    name,
    email,
    role,
    organizationId: organizationId || null,
    password: passwordHash,
    authProvider: 'local',
    providers: ['local'],
    isVerified: true,
    emailVerified: true,
    isActive: true,
    isPublic,
    githubUsername: '',
    activeGithubUsername: '',
    jobTitle:
      role === 'developer'
        ? 'Software Engineer'
        : role === 'recruiter'
          ? 'Recruiter'
          : 'Organization Admin',
    bio: role === 'recruiter' ? 'Synthetic acceptance fixture recruiter' : '',
    phoneNumber: role === 'recruiter' ? '2025550101' : '',
    linkedin: role === 'recruiter' ? 'https://www.linkedin.com/in/qa-fixture' : '',
    score: role === 'developer' ? 82 : 0,
    careerStack: 'Full Stack',
    activeCareerStack: 'Full Stack',
    experienceLevel: '3-5 years',
    activeExperienceLevel: '3-5 years',
    onboardingCompleted: true
  });
}

async function seedDatabase() {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10000
  });
  await Promise.all([
    User.init(),
    Organization.init(),
    Membership.init(),
    Team.init(),
    Job.init(),
    Analysis.init(),
    AuditLog.init(),
    Invitation.init(),
    Notification.init()
  ]);

  const passwordHash = await bcrypt.hash(fixturePassword, 10);
  const ids = Object.fromEntries(
    [
      'orgA',
      'orgB',
      'adminA',
      'adminB',
      'platformAdmin',
      'recruiterA',
      'recruiterB',
      'developerA1',
      'developerA2',
      'developerB',
      'teamA1',
      'teamA2',
      'teamB1',
      'jobA1',
      'jobA2',
      'jobB',
      'inviteA'
    ].map((key) => [key, new mongoose.Types.ObjectId()])
  );

  await Organization.create([
    {
      _id: ids.orgA,
      name: 'Northwind Analytics QA',
      slug: 'northwind-analytics-qa',
      description: 'Disposable Admin acceptance organization A.',
      industry: 'Technology',
      ownerId: ids.adminA,
      createdBy: ids.adminA,
      dashboardConfig: {
        preferredDateRangeDays: 30,
        defaultTeamId: ids.teamA1,
        showKpiCards: true,
        showTeamAnalytics: true,
        showRecruiterPerformance: true,
        showJobTrends: true,
        showActivityFeed: true
      }
    },
    {
      _id: ids.orgB,
      name: 'Contoso Isolation QA',
      slug: 'contoso-isolation-qa',
      description: 'Disposable Admin acceptance organization B.',
      industry: 'Technology',
      ownerId: ids.adminB,
      createdBy: ids.adminB
    }
  ]);

  await User.create([
    createUser({
      id: ids.adminA,
      name: 'Northwind QA Admin',
      email: 'admin@northwind-qa.example.test',
      role: 'admin',
      organizationId: ids.orgA,
      passwordHash
    }),
    createUser({
      id: ids.adminB,
      name: 'Contoso QA Admin',
      email: 'admin@contoso-qa.example.test',
      role: 'admin',
      organizationId: ids.orgB,
      passwordHash
    }),
    createUser({
      id: ids.platformAdmin,
      name: 'Platform QA Admin',
      email: 'platform-admin@qa.example.test',
      role: 'super_admin',
      passwordHash
    }),
    createUser({
      id: ids.recruiterA,
      name: 'Avery Recruiter',
      email: 'avery@northwind-qa.example.test',
      role: 'recruiter',
      organizationId: ids.orgA,
      passwordHash
    }),
    createUser({
      id: ids.recruiterB,
      name: 'Morgan Recruiter',
      email: 'morgan@northwind-qa.example.test',
      role: 'recruiter',
      organizationId: ids.orgA,
      passwordHash
    }),
    createUser({
      id: ids.developerA1,
      name: 'Jordan Developer',
      email: 'jordan@northwind-qa.example.test',
      role: 'developer',
      organizationId: ids.orgA,
      passwordHash,
      isPublic: true
    }),
    createUser({
      id: ids.developerA2,
      name: 'Casey Developer',
      email: 'casey@northwind-qa.example.test',
      role: 'developer',
      organizationId: ids.orgA,
      passwordHash,
      isPublic: true
    }),
    createUser({
      id: ids.developerB,
      name: 'Taylor Developer',
      email: 'taylor@contoso-qa.example.test',
      role: 'developer',
      organizationId: ids.orgB,
      passwordHash,
      isPublic: true
    })
  ]);

  await Team.create([
    {
      _id: ids.teamA1,
      organizationId: ids.orgA,
      name: 'Platform Team',
      slug: 'platform-team',
      description: 'First scoped team.',
      createdBy: ids.adminA
    },
    {
      _id: ids.teamA2,
      organizationId: ids.orgA,
      name: 'Product Team',
      slug: 'product-team',
      description: 'Second scoped team.',
      createdBy: ids.adminA
    },
    {
      _id: ids.teamB1,
      organizationId: ids.orgB,
      name: 'Contoso Team',
      slug: 'contoso-team',
      createdBy: ids.adminB
    }
  ]);

  await Membership.create([
    {
      organizationId: ids.orgA,
      userId: ids.adminA,
      role: 'admin',
      status: 'active'
    },
    {
      organizationId: ids.orgA,
      userId: ids.recruiterA,
      teamId: ids.teamA1,
      role: 'member',
      status: 'active'
    },
    {
      organizationId: ids.orgA,
      userId: ids.recruiterB,
      teamId: ids.teamA2,
      role: 'member',
      status: 'active'
    },
    {
      organizationId: ids.orgA,
      userId: ids.developerA1,
      teamId: ids.teamA1,
      role: 'member',
      status: 'active'
    },
    {
      organizationId: ids.orgA,
      userId: ids.developerA2,
      teamId: ids.teamA2,
      role: 'member',
      status: 'active'
    },
    {
      organizationId: ids.orgB,
      userId: ids.adminB,
      role: 'admin',
      status: 'active'
    },
    {
      organizationId: ids.orgB,
      userId: ids.developerB,
      teamId: ids.teamB1,
      role: 'member',
      status: 'active'
    }
  ]);

  await Job.create([
    {
      _id: ids.jobA1,
      organizationId: ids.orgA,
      recruiterId: ids.recruiterA,
      teamId: ids.teamA1,
      title: 'QA Platform Engineer',
      role: 'Platform Engineer',
      description: 'Synthetic job record for Admin acceptance.',
      stack: 'Backend',
      requiredSkills: ['Node.js', 'MongoDB', 'Docker'],
      preferredSkills: ['Kubernetes'],
      minExperienceYears: 3,
      location: 'Remote',
      status: 'open',
      published: true,
      teamShared: true
    },
    {
      _id: ids.jobA2,
      organizationId: ids.orgA,
      recruiterId: ids.recruiterB,
      teamId: ids.teamA2,
      title: 'QA Product Engineer',
      role: 'Full Stack Engineer',
      description: 'Synthetic second job record for team filtering.',
      stack: 'Full Stack',
      requiredSkills: ['Angular', 'TypeScript', 'System Design'],
      status: 'draft',
      published: false
    },
    {
      _id: ids.jobB,
      organizationId: ids.orgB,
      recruiterId: ids.adminB,
      teamId: ids.teamB1,
      title: 'Contoso Private QA Role',
      role: 'Engineer',
      stack: 'AI/ML',
      requiredSkills: ['Python'],
      status: 'open',
      published: true
    }
  ]);

  const now = Date.now();
  await Analysis.create([
    {
      userId: ids.developerA1,
      skillScore: 78,
      readinessScore: 74,
      missingSkills: ['Kubernetes', 'System Design'],
      createdAt: new Date(now - 2 * 86400000),
      updatedAt: new Date(now - 2 * 86400000)
    },
    {
      userId: ids.developerA2,
      skillScore: 85,
      readinessScore: 80,
      missingSkills: ['Kubernetes'],
      createdAt: new Date(now - 86400000),
      updatedAt: new Date(now - 86400000)
    },
    {
      userId: ids.developerB,
      skillScore: 90,
      readinessScore: 92,
      missingSkills: ['Python'],
      createdAt: new Date(now - 86400000),
      updatedAt: new Date(now - 86400000)
    }
  ]);

  await Invitation.create({
    _id: ids.inviteA,
    organizationId: ids.orgA,
    teamId: ids.teamA1,
    name: 'Pending QA Member',
    email: 'pending-member@northwind-qa.example.test',
    role: 'member',
    token: 'qa-only-admin-final-invitation-token',
    status: 'pending',
    invitedBy: ids.adminA,
    expiresAt: new Date(now + 7 * 86400000)
  });

  await AuditLog.create([
    {
      actor: ids.adminA,
      organizationId: ids.orgA,
      teamId: ids.teamA1,
      action: 'QA_FIXTURE_CREATED',
      method: 'POST',
      route: '/api/admin/qa-fixture',
      statusCode: 201,
      timestamp: new Date(now - 60000),
      after: { fixture: true }
    },
    {
      actor: ids.adminB,
      organizationId: ids.orgB,
      teamId: ids.teamB1,
      action: 'CONTOSO_QA_FIXTURE_CREATED',
      method: 'POST',
      route: '/api/admin/qa-fixture',
      statusCode: 201,
      timestamp: new Date(now - 50000),
      after: { fixture: true }
    }
  ]);

  await Notification.create({
    userId: ids.adminA,
    organizationId: ids.orgA,
    teamId: ids.teamA1,
    type: 'info',
    title: 'QA notification navigation',
    message: 'Open the activity log for the seeded organization event.',
    isRead: false,
    meta: { target: '/app/admin/activity-logs' }
  });

  return {
    databaseName,
    organizationA: { id: String(ids.orgA), name: 'Northwind Analytics QA' },
    organizationB: { id: String(ids.orgB), name: 'Contoso Isolation QA' },
    adminLogin: {
      email: 'admin@northwind-qa.example.test',
      password: fixturePassword
    },
    platformAdminLogin: {
      email: 'platform-admin@qa.example.test',
      password: fixturePassword
    },
    seeded: {
      teams: 3,
      recruiters: 2,
      developers: 3,
      jobs: 3,
      pendingInvitations: 1,
      analyses: 3,
      auditEvents: 2,
      notifications: 1,
      defaultDashboardTeamId: String(ids.teamA1)
    }
  };
}

function getContentType(file) {
  const extension = path.extname(file).toLowerCase();
  return (
    new Map([
      ['.html', 'text/html; charset=utf-8'],
      ['.js', 'text/javascript; charset=utf-8'],
      ['.css', 'text/css; charset=utf-8'],
      ['.json', 'application/json; charset=utf-8'],
      ['.svg', 'image/svg+xml'],
      ['.png', 'image/png'],
      ['.jpg', 'image/jpeg'],
      ['.jpeg', 'image/jpeg'],
      ['.ico', 'image/x-icon'],
      ['.woff2', 'font/woff2']
    ]).get(extension) || 'application/octet-stream'
  );
}

function sendFile(res, file) {
  res.writeHead(200, {
    'Content-Type': getContentType(file),
    'Cache-Control': 'no-store'
  });
  fs.createReadStream(file).pipe(res);
}

async function startStaticProxy(apiPort) {
  const server = http.createServer((req, res) => {
    const requestPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (requestPath.startsWith('/api/')) {
      const proxyRequest = http.request(
        {
          hostname: 'localhost',
          port: apiPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `localhost:${apiPort}` }
        },
        (proxyResponse) => {
          const entry = {
            method: req.method,
            path: requestPath,
            status: proxyResponse.statusCode || 0
          };
          (entry.status >= 400 ? apiFailures : apiSuccesses).push(entry);
          if (entry.status >= 400)
            console.warn(`[API ${entry.status}] ${entry.method} ${entry.path}`);
          res.writeHead(proxyResponse.statusCode || 502, proxyResponse.headers);
          proxyResponse.pipe(res);
        }
      );
      proxyRequest.on('error', (error) => {
        apiFailures.push({
          method: req.method,
          path: requestPath,
          status: 502,
          error: error.message
        });
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Disposable API proxy failed.' }));
      });
      req.pipe(proxyRequest);
      return;
    }

    const relativePath = decodeURIComponent(requestPath).replace(/^\/+/, '');
    const candidate = path.resolve(frontendRoot, relativePath || 'index.html');
    if (
      !candidate.startsWith(`${frontendRoot}${path.sep}`) &&
      candidate !== path.join(frontendRoot, 'index.html')
    ) {
      res.writeHead(400).end('Invalid path');
      return;
    }
    const resolvedFile =
      fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()
        ? path.join(candidate, 'index.html')
        : candidate;
    sendFile(
      res,
      fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()
        ? resolvedFile
        : path.join(frontendRoot, 'index.html')
    );
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, port: server.address().port };
}

async function waitForApi(port, child) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`Express exited during startup (${child.exitCode}).`);
    try {
      await new Promise((resolve, reject) => {
        const request = http.get({ hostname: 'localhost', port, path: '/' }, (response) => {
          response.resume();
          response.statusCode === 200
            ? resolve()
            : reject(new Error(`API status ${response.statusCode}`));
        });
        request.once('error', reject);
        request.setTimeout(1000, () => request.destroy(new Error('API readiness timeout')));
      });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error('Express did not become ready within 60 seconds.');
}

async function main() {
  if (!fs.existsSync(path.join(frontendRoot, 'index.html'))) {
    throw new Error('Build the Angular production app before running this harness.');
  }

  const mongo = await startMongo({ replicaSet: 'dpa-final-admin-qa' });
  const resources = { mongo, apiChild: null, frontend: null };
  let seed;
  let stopping;
  const cleanup = async () => {
    if (stopping) return stopping;
    stopping = (async () => {
      if (resources.frontend?.server) {
        resources.frontend.server.closeAllConnections?.();
        await new Promise((resolve) => resources.frontend.server.close(resolve));
      }
      const apiChild = resources.apiChild;
      if (apiChild && apiChild.exitCode === null && apiChild.signalCode === null) {
        const exited = new Promise((resolve) => apiChild.once('exit', resolve));
        apiChild.kill('SIGTERM');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 20000))]);
      }
      if (
        resources.apiChild &&
        resources.apiChild.exitCode === null &&
        resources.apiChild.signalCode === null
      ) {
        throw new Error('Express did not complete its graceful shutdown.');
      }
      await mongoose.disconnect();
      const mongoCleanup = await resources.mongo.stop();
      const evidencePath = path.join(__dirname, 'real-stack-api-evidence-current.json');
      fs.writeFileSync(
        evidencePath,
        `${JSON.stringify(
          {
            databaseName: seed?.databaseName || databaseName,
            productionDatabaseUsed: false,
            productionMutations: false,
            successCount: apiSuccesses.length,
            failureCount: apiFailures.length,
            apiSuccesses,
            apiFailures,
            mongoCleanup
          },
          null,
          2
        )}\n`
      );
      console.log(`REAL_STACK_STOPPED evidence=${evidencePath}`);
      console.log(
        JSON.stringify({
          mongoCleanup,
          apiSuccessCount: apiSuccesses.length,
          apiFailureCount: apiFailures.length
        })
      );
    })();
    return stopping;
  };
  cleanupOnExit = cleanup;
  const disposableUri = new URL(mongo.uri);
  disposableUri.pathname = `/${databaseName}`;
  process.env.MONGODB_URI = disposableUri.toString();
  seed = await seedDatabase();
  const apiPort = await getPort();
  const childEnvironment = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(apiPort),
    MONGODB_URI: disposableUri.toString(),
    MONGO_URI: disposableUri.toString(),
    JWT_SECRET: 'disposable-only-dpa-final-admin-acceptance-signing-secret',
    JWT_ISSUER: 'devinsight-api',
    JWT_AUDIENCE: 'devinsight-web',
    REDIS_URL: '',
    UPSTASH_REDIS_HOST: '',
    UPSTASH_REDIS_TOKEN: '',
    FRONTEND_BASE_URL: '',
    API_BASE_URL: '',
    PUBLIC_API_ORIGIN: '',
    WEEKLY_REPORT_PROCESS_ROLE: 'api',
    OTEL_TRACES_EXPORTER: 'none',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none'
  };
  delete childEnvironment.UPSTASH_REDIS_PORT;
  resources.apiChild = spawn(process.execPath, [path.join(backendRoot, 'index.js'), '--api-only'], {
    cwd: backendRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnvironment
  });
  const apiChild = resources.apiChild;
  apiChild.stdout.on('data', (chunk) => process.stdout.write(`[express] ${chunk}`));
  apiChild.stderr.on('data', (chunk) => process.stderr.write(`[express] ${chunk}`));
  await waitForApi(apiPort, apiChild);
  resources.frontend = await startStaticProxy(apiPort);
  const frontend = resources.frontend;

  console.log('REAL_STACK_READY');
  console.log(
    JSON.stringify(
      {
        frontendUrl: `http://127.0.0.1:${frontend.port}/auth/login?returnUrl=%2Fapp%2Fadmin%2Fdashboard`,
        apiUrl: `http://localhost:${apiPort}`,
        databaseName: seed.databaseName,
        disposableMongoPid: mongo.pid,
        expressPid: apiChild.pid,
        browserLogin: seed.adminLogin,
        platformAdminLogin: seed.platformAdminLogin,
        organizations: {
          organizationA: seed.organizationA,
          organizationB: seed.organizationB
        },
        seeded: seed.seeded,
        productionDatabaseUsed: false,
        productionMutations: false
      },
      null,
      2
    )
  );

  process.once('SIGINT', async () => {
    try {
      await cleanup();
      process.exitCode = 0;
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  });
  process.once('SIGTERM', async () => {
    try {
      await cleanup();
      process.exitCode = 0;
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  });
}

main().catch(async (error) => {
  console.error(error);
  if (cleanupOnExit) await cleanupOnExit().catch((cleanupError) => console.error(cleanupError));
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
