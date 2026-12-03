const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const backendRoot = path.resolve(__dirname, '../../..');
const { startMongo } = require(path.join(backendRoot, 'src/tests/fixtures/disposableRequestMongo'));
const User = require(path.join(backendRoot, 'src/modules/auth/models/user'));
const Organization = require(path.join(backendRoot, 'src/modules/admin/models/organization'));
const Team = require(path.join(backendRoot, 'src/modules/admin/models/team'));
const Membership = require(path.join(backendRoot, 'src/modules/admin/models/membership'));
const Invitation = require(path.join(backendRoot, 'src/modules/admin/models/invitation'));
const AuditLog = require(path.join(backendRoot, 'src/modules/admin/models/auditLog'));
const Notification = require(
  path.join(backendRoot, 'src/modules/notifications/models/notification')
);
const PlatformSettings = require(
  path.join(backendRoot, 'src/modules/super-admin/models/platformSettings')
);
const settingsService = require(
  path.join(backendRoot, 'src/modules/super-admin/services/platformSettingsService')
);
const { sign } = require(path.join(backendRoot, 'src/modules/auth/utils/authSessionToken'));
const { auditLogMiddleware } = require(
  path.join(backendRoot, 'src/core/middleware/auditLogMiddleware')
);
const superAdminRoutes = require(
  path.join(backendRoot, 'src/modules/super-admin/routes/super-admin.routes')
);

const OUT_DIR = __dirname;
const MATRIX_FILE = path.join(OUT_DIR, 'SECURITY-ACCEPTANCE-MATRIX.json');
const EVIDENCE_FILE = path.join(OUT_DIR, 'API-ACCEPTANCE-EVIDENCE.json');

const EXPECTED_SECRET_MARKERS = ['super-secret-ai-key-p17b14', 'super-secret-gh-key-p17b14'];
const SENSITIVE_FIELD_NAMES = [
  'password',
  'providerMetadata',
  'githubId',
  'googleId',
  'sessionRevision',
  'unexpectedCredential',
  'providerApiKey'
];

const EXPECTED_ROUTE_OPERATIONS = new Map([
  ['GET /metrics', 'metrics.read'],
  ['GET /dashboard', 'dashboard.read'],
  ['GET /analytics', 'analytics.read'],
  ['GET /organizations', 'organizations.read'],
  ['GET /organizations/:id', 'organizations.detail'],
  ['GET /activity-logs', 'activityLogs.read'],
  ['PATCH /organizations/:id/suspend', 'organizations.suspend'],
  ['PATCH /organizations/:id/activate', 'organizations.activate'],
  ['GET /admins', 'admins.read'],
  ['GET /recruiters', 'recruiters.read'],
  ['GET /developers', 'developers.read'],
  ['GET /teams', 'teams.read'],
  ['GET /recruiters/:id/analytics', 'recruiters.analytics'],
  ['POST /recruiters/:id/teams', 'recruiters.assignTeam'],
  ['DELETE /recruiters/:id/teams/:teamId', 'recruiters.removeTeam'],
  ['GET /users/:id', 'users.read'],
  ['POST /users', 'users.create'],
  ['PATCH /users/:id', 'users.update'],
  ['PATCH /users/:id/toggle-active', 'users.toggleActive'],
  ['DELETE /users/:id', 'users.delete'],
  ['GET /settings', 'settings.read'],
  ['PUT /settings', 'settings.update']
]);

function discoverRegisteredOperations(router) {
  const ops = [];
  for (const layer of router.stack || []) {
    if (!layer.route) continue;
    const methods = Object.keys(layer.route.methods || {})
      .filter((m) => layer.route.methods[m])
      .map((m) => m.toUpperCase());
    const routePath = layer.route.path;
    const middlewareCount = (layer.route.stack || []).length;
    for (const method of methods) {
      const key = `${method} ${routePath}`;
      ops.push({
        method,
        path: routePath,
        operation: EXPECTED_ROUTE_OPERATIONS.get(key) || null,
        middlewareCount
      });
    }
  }
  return ops;
}

function scanObjectForLeakage(value, currentPath = '$', findings = []) {
  if (value === null || value === undefined) return findings;
  if (typeof value === 'string') {
    for (const marker of EXPECTED_SECRET_MARKERS) {
      if (value.includes(marker)) {
        findings.push({ type: 'plaintext_secret', path: currentPath, marker });
      }
    }
    if (value.includes('sentinel-') || value === 'leaked-cred') {
      findings.push({ type: 'sentinel_value', path: currentPath, value });
    }
    return findings;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      scanObjectForLeakage(item, `${currentPath}[${index}]`, findings)
    );
    return findings;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_FIELD_NAMES.includes(k)) {
        if (!(k === 'providerApiKey' && v === '')) {
          findings.push({ type: 'sensitive_key', path: `${currentPath}.${k}` });
        }
      }
      scanObjectForLeakage(v, `${currentPath}.${k}`, findings);
    }
  }
  return findings;
}

async function takeDatabaseSnapshot() {
  const [users, orgs, teams, memberships, invitations, platformSettings] = await Promise.all([
    User.collection.find({}, { sort: { _id: 1 } }).toArray(),
    Organization.collection.find({}, { sort: { _id: 1 } }).toArray(),
    Team.collection.find({}, { sort: { _id: 1 } }).toArray(),
    Membership.collection.find({}, { sort: { _id: 1 } }).toArray(),
    Invitation.collection.find({}, { sort: { _id: 1 } }).toArray(),
    PlatformSettings.collection.find({}, { sort: { _id: 1 } }).toArray()
  ]);
  const serialize = (rows) => JSON.stringify(rows);
  return {
    counts: {
      users: users.length,
      organizations: orgs.length,
      teams: teams.length,
      memberships: memberships.length,
      invitations: invitations.length,
      platformSettings: platformSettings.length
    },
    hashes: {
      users: createHash('sha256').update(serialize(users)).digest('hex'),
      organizations: createHash('sha256').update(serialize(orgs)).digest('hex'),
      teams: createHash('sha256').update(serialize(teams)).digest('hex'),
      memberships: createHash('sha256').update(serialize(memberships)).digest('hex'),
      invitations: createHash('sha256').update(serialize(invitations)).digest('hex'),
      platformSettings: createHash('sha256').update(serialize(platformSettings)).digest('hex')
    }
  };
}

function makeHttpRequester(baseUrl) {
  return async (route, { method = 'GET', token = null, headers = {}, body = undefined } = {}) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000)
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return {
      status: res.status,
      body: json,
      setCookie: res.headers.get('set-cookie'),
      headers: Object.fromEntries(res.headers.entries())
    };
  };
}

async function run() {
  const startedAt = new Date().toISOString();
  const prevSecret = process.env.JWT_SECRET;
  const prevSettingsKey = process.env.SETTINGS_ENCRYPTION_KEY;
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.SETTINGS_ENCRYPTION_KEY = 'p17b14-independent-settings-key';

  const mongo = await startMongo({ replicaSet: 'p17b14-independent-api' });
  let server = null;

  const matrixReport = {
    startedAt,
    branch: 'fix/super-admin',
    head: 'ffbf683779ebab33e96a58a9ffd719d7d16716f0',
    productionDatabaseUsed: false,
    disposableReplicaSet: true,
    registeredOperations: [],
    actorCategories: [],
    matrixSummary: {
      totalOperations: 0,
      positiveSuperAdminChecks: 0,
      positiveSuperAdminPassed: 0,
      deniedDispatchesTotal: 0,
      deniedDispatchesPassed: 0,
      unexpectedSetCookieHeaders: 0,
      forgedAuthorityLeaks: 0,
      preDeniedSnapshotHashMatch: false,
      privacyFindingsCount: 0
    },
    positiveOperations: [],
    deniedMatrix: {},
    extraSecurityChecks: {},
    tenantRolePreservation: {}
  };

  const evidenceReport = {
    startedAt,
    productionDatabaseUsed: false,
    organizationDetailsMembershipCases: {},
    invitationConcurrency: {},
    settingsEncryptionAndConflict: {},
    crossOrganizationIsolation: {}
  };

  try {
    await mongoose.connect(mongo.uri);
    for (const Model of [
      User,
      Organization,
      Team,
      Membership,
      Invitation,
      AuditLog,
      Notification,
      PlatformSettings
    ]) {
      await Model.init();
    }
    await settingsService.startSettingsSynchronization();
    await settingsService.updateSettings({
      organization: {
        allowOrgCreation: true,
        recruiterLimitPerOrg: 25,
        maxTeamsPerOrganization: 25
      },
      recruiter: { enableRecruiterAccess: true }
    });

    const app = express();
    app.use(express.json());
    app.use(auditLogMiddleware);
    app.use('/api/super-admin', superAdminRoutes);
    app.use('/api/admin', require(path.join(backendRoot, 'src/modules/admin/routes/admin.routes')));
    app.use(
      '/api/admin-console',
      require(path.join(backendRoot, 'src/modules/admin/routes/adminConsole.routes'))
    );
    app.use(
      '/api/tenant',
      require(path.join(backendRoot, 'src/modules/admin/routes/tenant.routes'))
    );
    app.use(
      '/api/recruiter',
      require(path.join(backendRoot, 'src/modules/recruiter/routes/recruiter.routes'))
    );
    app.use(
      '/api/dashboard',
      require(path.join(backendRoot, 'src/modules/dashboard/dashboard.routes'))
    );

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const send = makeHttpRequester(baseUrl);

    // ── Enumerate all 22 registered Super Admin operations ─────────────────────
    const operations = discoverRegisteredOperations(superAdminRoutes);
    assert.equal(operations.length, 22, `Expected 22 registered ops, found ${operations.length}`);
    assert.equal(
      operations.filter((o) => Boolean(o.operation) && o.middlewareCount >= 3).length,
      22,
      'Every Super Admin route must match expected operation and wrap grant + request validator + handler'
    );
    matrixReport.registeredOperations = operations;
    matrixReport.matrixSummary.totalOperations = operations.length;

    // ── Seed isolated disposable fixtures ─────────────────────────────────────
    const mkUser = (slug, props = {}) =>
      User.create({
        name: slug,
        email: `${slug}-${randomBytes(4).toString('hex')}@p17b14.test`,
        providers: ['github'],
        isVerified: true,
        isActive: true,
        githubId: `sentinel-gh-${slug}`,
        googleId: `sentinel-gg-${slug}`,
        providerMetadata: { token: `sentinel-meta-${slug}` },
        ...props
      });

    const superAdmin = await mkUser('Primary Super Admin', { role: 'super_admin' });
    const peerSuperAdmin = await mkUser('Peer Super Admin', { role: 'super_admin' });
    const inactiveSuperAdmin = await mkUser('Inactive Super Admin', {
      role: 'super_admin',
      isActive: false
    });
    const staleRevisionSuperAdmin = await mkUser('Stale Super Admin', {
      role: 'super_admin',
      sessionRevision: 3
    });

    const orgOwner = await mkUser('Alpha Owner', { role: 'admin' });
    const foreignOwner = await mkUser('Beta Owner', { role: 'admin' });
    const suspendedOwner = await mkUser('Suspended Owner', { role: 'admin' });

    const orgA = await Organization.create({
      name: 'Alpha Verification Org',
      slug: 'alpha-verification-org',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id
    });
    const orgB = await Organization.create({
      name: 'Beta Foreign Org',
      slug: 'beta-foreign-org',
      ownerId: foreignOwner._id,
      createdBy: foreignOwner._id
    });
    const orgSuspended = await Organization.create({
      name: 'Gamma Suspended Org',
      slug: 'gamma-suspended-org',
      ownerId: suspendedOwner._id,
      createdBy: suspendedOwner._id,
      isSuspended: true
    });

    orgOwner.organizationId = orgA._id;
    foreignOwner.organizationId = orgB._id;
    suspendedOwner.organizationId = orgSuspended._id;
    await Promise.all([orgOwner.save(), foreignOwner.save(), suspendedOwner.save()]);

    const teamA1 = await Team.create({
      organizationId: orgA._id,
      name: 'Alpha Core Team',
      slug: 'alpha-core-team',
      createdBy: orgOwner._id,
      isActive: true
    });
    const teamA2 = await Team.create({
      organizationId: orgA._id,
      name: 'Alpha Inactive Team',
      slug: 'alpha-inactive-team',
      createdBy: orgOwner._id,
      isActive: false
    });
    const teamB1 = await Team.create({
      organizationId: orgB._id,
      name: 'Beta Core Team',
      slug: 'beta-core-team',
      createdBy: foreignOwner._id,
      isActive: true
    });

    // Org B toggleable target org for positive suspend/activate check
    const targetOrg = await Organization.create({
      name: 'Delta Toggle Org',
      slug: 'delta-toggle-org',
      ownerId: orgOwner._id,
      createdBy: orgOwner._id
    });

    // Actor variants
    const directAdmin = await mkUser('Direct Org Admin', {
      role: 'admin',
      organizationId: orgA._id
    });
    const affiliationOnlyAdmin = await mkUser('Affiliation Only Admin', {
      role: 'admin',
      organizationId: orgA._id
    });
    const disabledDirectAdmin = await mkUser('Disabled Direct Admin', {
      role: 'admin',
      organizationId: orgA._id
    });
    const disabledDirectActiveTeamAdmin = await mkUser('Disabled Direct + Active Team Admin', {
      role: 'admin',
      organizationId: orgA._id
    });
    const suspendedOrgAdmin = await mkUser('Suspended Org Admin', {
      role: 'admin',
      organizationId: orgSuspended._id
    });
    const activeRecruiter = await mkUser('Alpha Recruiter', {
      role: 'recruiter',
      organizationId: orgA._id
    });
    const disabledRecruiter = await mkUser('Disabled Alpha Recruiter', {
      role: 'recruiter',
      organizationId: orgA._id
    });
    const activeDeveloper = await mkUser('Alpha Developer', {
      role: 'developer',
      careerStack: 'Full Stack',
      score: 88
    });
    const toggleTargetUser = await mkUser('Temp Toggle Target User', {
      role: 'recruiter',
      organizationId: orgA._id,
      isActive: true
    });

    // Plant raw unexpected field in Mongo directly to ensure projection hides it
    await User.collection.updateMany(
      { _id: { $in: [superAdmin._id, orgOwner._id, activeRecruiter._id, activeDeveloper._id] } },
      { $set: { unexpectedCredential: 'leaked-cred' } }
    );

    await Membership.create([
      {
        organizationId: orgA._id,
        userId: orgOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgA._id,
        userId: directAdmin._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgA._id,
        userId: disabledDirectAdmin._id,
        teamId: null,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: orgA._id,
        userId: disabledDirectActiveTeamAdmin._id,
        teamId: null,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: orgA._id,
        userId: disabledDirectActiveTeamAdmin._id,
        teamId: teamA1._id,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgSuspended._id,
        userId: suspendedOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgSuspended._id,
        userId: suspendedOrgAdmin._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgB._id,
        userId: foreignOwner._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: orgA._id,
        userId: activeRecruiter._id,
        teamId: null,
        role: 'member',
        status: 'active'
      },
      {
        organizationId: orgA._id,
        userId: disabledRecruiter._id,
        teamId: null,
        role: 'member',
        status: 'disabled'
      }
    ]);

    const platformAudit = await AuditLog.create({
      actor: superAdmin._id,
      method: 'PUT',
      route: '/api/super-admin/settings',
      action: 'PUT /api/super-admin/settings',
      statusCode: 200,
      organizationId: null,
      teamId: null
    });
    const tenantAudit = await AuditLog.create({
      actor: directAdmin._id,
      method: 'PATCH',
      route: '/api/admin/members/123',
      action: 'TENANT_MEMBER_UPDATED_ISOLATION_PROBE',
      statusCode: 200,
      organizationId: orgA._id,
      teamId: null
    });

    // Helper mapping any registered operation to a real concrete path & payload
    let ephemeralUserId = null;
    const concreteRequestForOp = (op, mode = 'positive') => {
      switch (op.operation) {
        case 'metrics.read':
          return { route: '/api/super-admin/metrics', method: 'GET' };
        case 'dashboard.read':
          return { route: '/api/super-admin/dashboard', method: 'GET' };
        case 'analytics.read':
          return { route: '/api/super-admin/analytics', method: 'GET' };
        case 'organizations.read':
          return { route: '/api/super-admin/organizations', method: 'GET' };
        case 'organizations.detail':
          return { route: `/api/super-admin/organizations/${orgA._id}`, method: 'GET' };
        case 'activityLogs.read':
          return { route: '/api/super-admin/activity-logs', method: 'GET' };
        case 'organizations.suspend':
          return {
            route: `/api/super-admin/organizations/${targetOrg._id}/suspend`,
            method: 'PATCH',
            body: mode === 'denied' ? { organizationId: orgA._id, isSuspended: true } : {}
          };
        case 'organizations.activate':
          return {
            route: `/api/super-admin/organizations/${targetOrg._id}/activate`,
            method: 'PATCH',
            body: mode === 'denied' ? { organizationId: orgA._id, isSuspended: false } : {}
          };
        case 'admins.read':
          return { route: '/api/super-admin/admins', method: 'GET' };
        case 'recruiters.read':
          return { route: '/api/super-admin/recruiters', method: 'GET' };
        case 'developers.read':
          return { route: '/api/super-admin/developers', method: 'GET' };
        case 'teams.read':
          return { route: '/api/super-admin/teams', method: 'GET' };
        case 'recruiters.analytics':
          return {
            route: `/api/super-admin/recruiters/${activeRecruiter._id}/analytics`,
            method: 'GET'
          };
        case 'recruiters.assignTeam':
          return {
            route: `/api/super-admin/recruiters/${activeRecruiter._id}/teams`,
            method: 'POST',
            body:
              mode === 'denied'
                ? {
                    teamId: String(teamA1._id),
                    role: 'super_admin',
                    organizationId: String(orgA._id)
                  }
                : { teamId: String(teamA1._id) }
          };
        case 'recruiters.removeTeam':
          return {
            route: `/api/super-admin/recruiters/${activeRecruiter._id}/teams/${teamA1._id}`,
            method: 'DELETE'
          };
        case 'users.read':
          return { route: `/api/super-admin/users/${activeRecruiter._id}`, method: 'GET' };
        case 'users.create':
          return {
            route: '/api/super-admin/users',
            method: 'POST',
            body: {
              name: mode === 'denied' ? 'Forged Escalation' : 'Temp Created Recruiter',
              email: `${mode}-${randomBytes(4).toString('hex')}@p17b14.test`,
              password: 'TempPassword123',
              role: mode === 'denied' ? 'super_admin' : 'recruiter',
              organizationId: String(orgA._id)
            }
          };
        case 'users.update':
          return {
            route: `/api/super-admin/users/${ephemeralUserId || activeRecruiter._id}`,
            method: 'PATCH',
            body:
              mode === 'denied'
                ? { name: 'Tampered', role: 'super_admin', organizationId: String(orgB._id) }
                : { name: 'Updated Temp Recruiter' }
          };
        case 'users.toggleActive':
          return {
            route: `/api/super-admin/users/${toggleTargetUser._id}/toggle-active`,
            method: 'PATCH',
            body: mode === 'denied' ? { isActive: true, role: 'super_admin' } : {}
          };
        case 'users.delete':
          return {
            route: `/api/super-admin/users/${ephemeralUserId || activeRecruiter._id}`,
            method: 'DELETE'
          };
        case 'settings.read':
          return { route: '/api/super-admin/settings', method: 'GET' };
        case 'settings.update':
          return {
            route: '/api/super-admin/settings',
            method: 'PUT',
            body: {
              general: { platformName: 'DevInsight QA' },
              ai: { providerApiKey: EXPECTED_SECRET_MARKERS[0] },
              integrations: { github: { enabled: true, apiKey: EXPECTED_SECRET_MARKERS[1] } }
            }
          };
        default:
          throw new Error(`Unhandled operation: ${op.operation}`);
      }
    };

    // ── Section 2A: All 11 Unauthorized Actor Categories x 22 Operations ──────
    const superAdminToken = sign(superAdmin);
    const staleJwtToken = jwt.sign(
      {
        id: String(staleRevisionSuperAdmin._id),
        role: 'super_admin',
        sessionRevision: 0
      },
      process.env.JWT_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '1h',
        issuer: process.env.JWT_ISSUER || 'devinsight-api',
        audience: process.env.JWT_AUDIENCE || 'devinsight-web'
      }
    );
    const invalidSigToken = jwt.sign(
      { id: String(superAdmin._id), role: 'super_admin', sessionRevision: 0 },
      'wrong-signing-secret-p17b14',
      {
        algorithm: 'HS256',
        expiresIn: '1h',
        issuer: process.env.JWT_ISSUER || 'devinsight-api',
        audience: process.env.JWT_AUDIENCE || 'devinsight-web'
      }
    );

    const deniedActors = [
      { id: 'unauthenticated', expectedStatus: 401, token: null },
      { id: 'invalid_signature_jwt', expectedStatus: 401, token: invalidSigToken },
      { id: 'stale_session_revision_jwt', expectedStatus: 401, token: staleJwtToken },
      { id: 'inactive_super_admin', expectedStatus: 403, token: sign(inactiveSuperAdmin) },
      { id: 'direct_org_admin', expectedStatus: 403, token: sign(directAdmin) },
      { id: 'affiliation_only_admin', expectedStatus: 403, token: sign(affiliationOnlyAdmin) },
      { id: 'disabled_direct_admin', expectedStatus: 403, token: sign(disabledDirectAdmin) },
      {
        id: 'disabled_direct_active_team_admin',
        expectedStatus: 403,
        token: sign(disabledDirectActiveTeamAdmin)
      },
      { id: 'suspended_org_admin', expectedStatus: 403, token: sign(suspendedOrgAdmin) },
      { id: 'recruiter', expectedStatus: 403, token: sign(activeRecruiter) },
      { id: 'developer', expectedStatus: 403, token: sign(activeDeveloper) }
    ];
    matrixReport.actorCategories = deniedActors.map((a) => ({
      id: a.id,
      expectedStatus: a.expectedStatus
    }));

    const beforeDeniedSnapshot = await takeDatabaseSnapshot();

    for (const actor of deniedActors) {
      matrixReport.deniedMatrix[actor.id] = [];
      for (const op of operations) {
        const reqSpec = concreteRequestForOp(op, 'denied');
        const res = await send(reqSpec.route, {
          method: reqSpec.method,
          token: actor.token,
          headers: {
            'X-Role': 'super_admin',
            'X-User-Id': String(superAdmin._id),
            'X-Organization-Id': String(orgA._id)
          },
          body: reqSpec.body
        });
        const bodyKeys =
          res.body && typeof res.body === 'object' ? Object.keys(res.body).sort() : [];
        const hasSetCookie = Boolean(res.setCookie);
        const passed =
          res.status === actor.expectedStatus &&
          bodyKeys.length === 1 &&
          bodyKeys[0] === 'message' &&
          !hasSetCookie;

        matrixReport.matrixSummary.deniedDispatchesTotal += 1;
        if (passed) matrixReport.matrixSummary.deniedDispatchesPassed += 1;
        if (hasSetCookie) matrixReport.matrixSummary.unexpectedSetCookieHeaders += 1;
        if (res.status < 400) matrixReport.matrixSummary.forgedAuthorityLeaks += 1;

        matrixReport.deniedMatrix[actor.id].push({
          operation: op.operation,
          method: op.method,
          path: op.path,
          expectedStatus: actor.expectedStatus,
          actualStatus: res.status,
          bodyKeys,
          hasSetCookie,
          passed
        });
      }
    }

    const afterDeniedSnapshot = await takeDatabaseSnapshot();
    const snapshotUnchanged =
      JSON.stringify(beforeDeniedSnapshot) === JSON.stringify(afterDeniedSnapshot);
    matrixReport.matrixSummary.preDeniedSnapshotHashMatch = snapshotUnchanged;
    assert.equal(snapshotUnchanged, true, 'Denied dispatches mutated database collections');

    // ── Section 2B: Active Super Admin Positive Access Across All 22 Ops ─────
    const leakageFindings = [];
    for (const op of operations) {
      const reqSpec = concreteRequestForOp(op, 'positive');
      const res = await send(reqSpec.route, {
        method: reqSpec.method,
        token: superAdminToken,
        body: reqSpec.body
      });
      const expectedStatus =
        op.operation === 'users.create' || op.operation === 'recruiters.assignTeam'
          ? [200, 201]
          : [200];
      const ok = expectedStatus.includes(res.status) && !res.setCookie;
      if (op.operation === 'users.create' && res.body?.user?._id) {
        ephemeralUserId = String(res.body.user._id);
      }
      if (op.operation === 'organizations.suspend') {
        const persisted = await Organization.findById(targetOrg._id).lean();
        assert.equal(persisted.isSuspended, true);
      }
      if (op.operation === 'organizations.activate') {
        const persisted = await Organization.findById(targetOrg._id).lean();
        assert.equal(persisted.isSuspended, false);
      }
      scanObjectForLeakage(res.body, op.operation, leakageFindings);
      matrixReport.matrixSummary.positiveSuperAdminChecks += 1;
      if (ok) matrixReport.matrixSummary.positiveSuperAdminPassed += 1;
      matrixReport.positiveOperations.push({
        operation: op.operation,
        method: op.method,
        path: op.path,
        status: res.status,
        hasSetCookie: Boolean(res.setCookie),
        passed: ok
      });
    }

    // Also test normalized 'super-admin' role read + peer super admin protection + unexpected field rejection
    const normSuperAdminToken = jwt.sign(
      { id: String(superAdmin._id), role: 'super-admin', sessionRevision: 0 },
      process.env.JWT_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: '1h',
        issuer: process.env.JWT_ISSUER || 'devinsight-api',
        audience: process.env.JWT_AUDIENCE || 'devinsight-web'
      }
    );
    const [
      normMetricsRes,
      peerPatchRes,
      peerToggleRes,
      peerDeleteRes,
      unexpectedQueryRes,
      unexpectedBodyRes
    ] = await Promise.all([
      send('/api/super-admin/metrics', { token: normSuperAdminToken }),
      send(`/api/super-admin/users/${peerSuperAdmin._id}`, {
        method: 'PATCH',
        token: superAdminToken,
        body: { name: 'Hacked Peer' }
      }),
      send(`/api/super-admin/users/${peerSuperAdmin._id}/toggle-active`, {
        method: 'PATCH',
        token: superAdminToken,
        body: {}
      }),
      send(`/api/super-admin/users/${peerSuperAdmin._id}`, {
        method: 'DELETE',
        token: superAdminToken
      }),
      send('/api/super-admin/admins?unexpectedParam=1', { token: superAdminToken }),
      send('/api/super-admin/settings', {
        method: 'PUT',
        token: superAdminToken,
        body: { unexpectedField: 'tamper' }
      })
    ]);
    matrixReport.extraSecurityChecks = {
      normalizedSuperAdminReadStatus: normMetricsRes.status,
      peerSuperAdminUpdateStatus: peerPatchRes.status,
      peerSuperAdminToggleStatus: peerToggleRes.status,
      peerSuperAdminDeleteStatus: peerDeleteRes.status,
      unexpectedQueryStatus: unexpectedQueryRes.status,
      unexpectedBodyStatus: unexpectedBodyRes.status,
      peerUnchanged: (await User.findById(peerSuperAdmin._id).lean()).isActive === true
    };
    matrixReport.matrixSummary.privacyFindingsCount = leakageFindings.length;
    matrixReport.privacyFindings = leakageFindings;

    // ── Section 2C: Settings Encryption, Blank-Secret Preservation & CAS 409 ──
    const rawSettingsDoc = await PlatformSettings.findOne({ scope: 'global' }).lean();
    const decryptedAi = settingsService.getAiSnapshotSync();
    const decryptedIntegrations = settingsService.getIntegrationSecretsSync();
    const blankPreserveRes = await send('/api/super-admin/settings', {
      method: 'PUT',
      token: superAdminToken,
      body: {
        ai: { providerApiKey: '' },
        integrations: { github: { enabled: true, apiKey: '' } }
      }
    });
    scanObjectForLeakage(blankPreserveRes.body, 'settings.blankPreserve', leakageFindings);
    const decryptedAiAfterBlank = settingsService.getAiSnapshotSync();
    const decryptedIntegrationsAfterBlank = settingsService.getIntegrationSecretsSync();

    // Force 5 CAS retries to verify 409 conflict handling
    const origSettingsFindOneAndUpdate = PlatformSettings.findOneAndUpdate;
    let casAttempts = 0;
    PlatformSettings.findOneAndUpdate = function () {
      casAttempts += 1;
      return {
        lean: async () => null
      };
    };
    let conflictRes;
    try {
      conflictRes = await send('/api/super-admin/settings', {
        method: 'PUT',
        token: superAdminToken,
        body: { general: { platformName: 'Conflict Probe' } }
      });
    } finally {
      PlatformSettings.findOneAndUpdate = origSettingsFindOneAndUpdate;
    }

    evidenceReport.settingsEncryptionAndConflict = {
      encryptedAtRestAi:
        typeof rawSettingsDoc?.ai?.providerApiKey === 'string' &&
        rawSettingsDoc.ai.providerApiKey.split(':').length === 3 &&
        rawSettingsDoc.ai.providerApiKey !== EXPECTED_SECRET_MARKERS[0],
      encryptedAtRestGithub:
        typeof rawSettingsDoc?.integrations?.github?.apiKey === 'string' &&
        rawSettingsDoc.integrations.github.apiKey.split(':').length === 3 &&
        rawSettingsDoc.integrations.github.apiKey !== EXPECTED_SECRET_MARKERS[1],
      decryptedAiMatches: decryptedAi.apiKey === EXPECTED_SECRET_MARKERS[0],
      decryptedGithubMatches: decryptedIntegrations.githubApiKey === EXPECTED_SECRET_MARKERS[1],
      blankPreserveStatus: blankPreserveRes.status,
      blankPreserveKeptAiSecret: decryptedAiAfterBlank.apiKey === EXPECTED_SECRET_MARKERS[0],
      blankPreserveKeptGithubSecret:
        decryptedIntegrationsAfterBlank.githubApiKey === EXPECTED_SECRET_MARKERS[1],
      casConflictAttempts: casAttempts,
      casConflictStatus: conflictRes.status
    };

    // Restore clean platform settings name for remainder of test
    await settingsService.updateSettings({
      general: { platformName: 'DevInsight AI' }
    });

    // ── Section 2D: Cross-Organization Isolation ─────────────────────────────
    const membershipCountBeforeCrossOrg = await Membership.countDocuments();
    const [
      foreignAssignRes,
      foreignRemoveRes,
      disabledRecruiterAssignRes,
      inactiveTeamAssignRes,
      suspendedOrgAssignRes,
      contradictoryAdminsRes,
      contradictoryRecruitersRes,
      contradictoryDevelopersRes
    ] = await Promise.all([
      send(`/api/super-admin/recruiters/${activeRecruiter._id}/teams`, {
        method: 'POST',
        token: superAdminToken,
        body: { teamId: String(teamB1._id) }
      }),
      send(`/api/super-admin/recruiters/${activeRecruiter._id}/teams/${teamB1._id}`, {
        method: 'DELETE',
        token: superAdminToken
      }),
      send(`/api/super-admin/recruiters/${disabledRecruiter._id}/teams`, {
        method: 'POST',
        token: superAdminToken,
        body: { teamId: String(teamA1._id) }
      }),
      send(`/api/super-admin/recruiters/${activeRecruiter._id}/teams`, {
        method: 'POST',
        token: superAdminToken,
        body: { teamId: String(teamA2._id) }
      }),
      send(`/api/super-admin/recruiters/${activeRecruiter._id}/teams`, {
        method: 'POST',
        token: superAdminToken,
        body: { teamId: String(teamB1._id) }
      }),
      send(`/api/super-admin/admins?organizationId=${orgA._id}&teamId=${teamB1._id}`, {
        token: superAdminToken
      }),
      send(`/api/super-admin/recruiters?organizationId=${orgA._id}&teamId=${teamB1._id}`, {
        token: superAdminToken
      }),
      send(`/api/super-admin/developers?organizationId=${orgA._id}&teamId=${teamB1._id}`, {
        token: superAdminToken
      })
    ]);
    const membershipCountAfterCrossOrg = await Membership.countDocuments();
    evidenceReport.crossOrganizationIsolation = {
      foreignTeamAssignStatus: foreignAssignRes.status,
      foreignTeamRemoveStatus: foreignRemoveRes.status,
      disabledDirectRecruiterAssignStatus: disabledRecruiterAssignRes.status,
      inactiveTeamAssignStatus: inactiveTeamAssignRes.status,
      contradictoryAdminsTotal: contradictoryAdminsRes.body?.total ?? null,
      contradictoryRecruitersTotal: contradictoryRecruitersRes.body?.total ?? null,
      contradictoryDevelopersTotal: contradictoryDevelopersRes.body?.total ?? null,
      membershipCountUnchanged: membershipCountBeforeCrossOrg === membershipCountAfterCrossOrg,
      suspendedOrgAssignAttemptStatus: suspendedOrgAssignRes.status
    };

    // ── Section 2E: Existing Tenant Admin, Recruiter, Developer Preservation ─
    const [
      directOverviewRes,
      directGovRes,
      affilOverviewRes,
      affilGovRes,
      disabledOverviewRes,
      disabledGovRes,
      disabledTeamOverviewRes,
      disabledTeamGovRes,
      suspendedOverviewRes,
      suspendedGovRes,
      recruiterDashRes,
      recruiterCrossAdminRes,
      developerDashRes,
      developerCrossRecRes
    ] = await Promise.all([
      send('/api/admin/overview', { token: sign(directAdmin) }),
      send('/api/admin-console/governance', { token: sign(directAdmin) }),
      send('/api/admin/overview', { token: sign(affiliationOnlyAdmin) }),
      send('/api/admin-console/governance', { token: sign(affiliationOnlyAdmin) }),
      send('/api/admin/overview', { token: sign(disabledDirectAdmin) }),
      send('/api/admin-console/governance', { token: sign(disabledDirectAdmin) }),
      send('/api/admin/overview', { token: sign(disabledDirectActiveTeamAdmin) }),
      send('/api/admin-console/governance', { token: sign(disabledDirectActiveTeamAdmin) }),
      send('/api/admin/overview', { token: sign(suspendedOrgAdmin) }),
      send('/api/admin-console/governance', { token: sign(suspendedOrgAdmin) }),
      send('/api/recruiter/dashboard', { token: sign(activeRecruiter) }),
      send('/api/admin/overview', { token: sign(activeRecruiter) }),
      send('/api/dashboard/summary', { token: sign(activeDeveloper) }),
      send('/api/recruiter/dashboard', { token: sign(activeDeveloper) })
    ]);
    matrixReport.tenantRolePreservation = {
      directOrgAdminOverviewStatus: directOverviewRes.status,
      directOrgAdminGovernanceStatus: directGovRes.status,
      affiliationOnlyAdminOverviewStatus: affilOverviewRes.status,
      affiliationOnlyAdminGovernanceStatus: affilGovRes.status,
      disabledDirectAdminOverviewStatus: disabledOverviewRes.status,
      disabledDirectAdminGovernanceStatus: disabledGovRes.status,
      disabledDirectActiveTeamAdminOverviewStatus: disabledTeamOverviewRes.status,
      disabledDirectActiveTeamAdminGovernanceStatus: disabledTeamGovRes.status,
      suspendedOrgAdminOverviewStatus: suspendedOverviewRes.status,
      suspendedOrgAdminGovernanceStatus: suspendedGovRes.status,
      activeRecruiterDashboardStatus: recruiterDashRes.status,
      activeRecruiterDashboardBody: recruiterDashRes.body,
      activeRecruiterBlockedFromAdminStatus: recruiterCrossAdminRes.status,
      activeDeveloperSummaryStatus: developerDashRes.status,
      activeDeveloperBlockedFromRecruiterStatus: developerCrossRecRes.status
    };

    // ── Section 3: All 7 Backend Membership & Org Details Cases ──────────────
    const detailOwner = await mkUser('Detail Org Owner', { role: 'admin' });
    const detailOrg = await Organization.create({
      name: 'Membership Matrix Org',
      slug: 'membership-matrix-org',
      ownerId: detailOwner._id,
      createdBy: detailOwner._id
    });
    detailOwner.organizationId = detailOrg._id;
    await detailOwner.save();
    const detailTeam = await Team.create({
      organizationId: detailOrg._id,
      name: 'Matrix Engineering Team',
      slug: 'matrix-engineering-team',
      createdBy: detailOwner._id,
      isActive: true
    });

    const case1ActiveDirect = await mkUser('Case1 Active Direct', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: true
    });
    const case2DisabledDirect = await mkUser('Case2 Disabled Direct', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: true
    });
    const case3InactiveAcct = await mkUser('Case3 Inactive Account', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: false
    });
    const case4AffilAdmin = await mkUser('Case4 Affiliation Only Admin', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: true
    });
    const case5AdminWithoutDirectMem = await mkUser('Case5 Admin Without Direct Membership', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: false
    });
    const case6AdminTeamOnly = await mkUser('Case6 Admin Team Membership Without Direct', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: true
    });
    const case7AdminInvitedDirect = await mkUser('Case7 Admin Invited Direct Membership', {
      role: 'admin',
      organizationId: detailOrg._id,
      isActive: true
    });
    const case6bTeamOnlyNullOrg = await mkUser('Case6b Team Membership Null Org', {
      role: 'admin',
      organizationId: null,
      isActive: true
    });
    const case7bInvitedNullOrg = await mkUser('Case7b Invited Null Org', {
      role: 'recruiter',
      organizationId: null,
      isActive: true
    });
    const caseRecruiterNoDirect = await mkUser('Case Recruiter No Direct', {
      role: 'recruiter',
      organizationId: detailOrg._id,
      isActive: true
    });
    const unboundControl = await mkUser('Unbound Outsider Control', {
      role: 'admin',
      organizationId: null,
      isActive: true
    });

    await Membership.create([
      {
        organizationId: detailOrg._id,
        userId: case1ActiveDirect._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: detailOrg._id,
        userId: case2DisabledDirect._id,
        teamId: null,
        role: 'admin',
        status: 'disabled'
      },
      {
        organizationId: detailOrg._id,
        userId: case3InactiveAcct._id,
        teamId: null,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: detailOrg._id,
        userId: case6AdminTeamOnly._id,
        teamId: detailTeam._id,
        role: 'admin',
        status: 'active'
      },
      {
        organizationId: detailOrg._id,
        userId: case7AdminInvitedDirect._id,
        teamId: null,
        role: 'admin',
        status: 'invited'
      },
      {
        organizationId: detailOrg._id,
        userId: case6bTeamOnlyNullOrg._id,
        teamId: detailTeam._id,
        role: 'member',
        status: 'active'
      },
      {
        organizationId: detailOrg._id,
        userId: case7bInvitedNullOrg._id,
        teamId: null,
        role: 'member',
        status: 'invited'
      }
    ]);

    const detailRes = await send(
      `/api/super-admin/organizations/${detailOrg._id}?adminsPage=1&recruitersPage=1&teamsPage=1`,
      { token: superAdminToken }
    );
    assert.equal(detailRes.status, 200, JSON.stringify(detailRes.body));
    const allReturnedAccounts = [
      ...(detailRes.body?.admins?.records || []),
      ...(detailRes.body?.recruiters?.records || [])
    ];
    const findAccount = (u) => allReturnedAccounts.find((item) => item._id === String(u._id));
    const assertCase = (label, userDoc, expected) => {
      const row = findAccount(userDoc);
      const passed =
        Boolean(row) &&
        row.isActive === expected.isActive &&
        row.hasDirectOrganizationMembership === expected.hasDirect &&
        row.directOrganizationMembershipStatus === expected.directStatus;
      evidenceReport.organizationDetailsMembershipCases[label] = {
        found: Boolean(row),
        expected,
        actual: row
          ? {
              isActive: row.isActive,
              hasDirectOrganizationMembership: row.hasDirectOrganizationMembership,
              directOrganizationMembershipStatus: row.directOrganizationMembershipStatus,
              role: row.role
            }
          : null,
        passed
      };
    };

    assertCase('1_active_account_active_direct_membership', case1ActiveDirect, {
      isActive: true,
      hasDirect: true,
      directStatus: 'active'
    });
    assertCase('2_active_account_disabled_direct_membership', case2DisabledDirect, {
      isActive: true,
      hasDirect: true,
      directStatus: 'disabled'
    });
    assertCase('3_inactive_account_active_direct_membership', case3InactiveAcct, {
      isActive: false,
      hasDirect: true,
      directStatus: 'active'
    });
    assertCase('4_affiliation_only_admin', case4AffilAdmin, {
      isActive: true,
      hasDirect: false,
      directStatus: null
    });
    assertCase('5_account_without_direct_membership', case5AdminWithoutDirectMem, {
      isActive: false,
      hasDirect: false,
      directStatus: null
    });
    assertCase('6_team_membership_without_direct_membership', case6AdminTeamOnly, {
      isActive: true,
      hasDirect: false,
      directStatus: null
    });
    assertCase('7_invited_membership', case7AdminInvitedDirect, {
      isActive: true,
      hasDirect: true,
      directStatus: 'invited'
    });
    assertCase('nuance_team_membership_null_org_observed', case6bTeamOnlyNullOrg, {
      isActive: true,
      hasDirect: false,
      directStatus: null
    });
    assertCase('nuance_invited_recruiter_null_org_observed', case7bInvitedNullOrg, {
      isActive: true,
      hasDirect: true,
      directStatus: 'invited'
    });
    assertCase('nuance_recruiter_affiliated_no_direct_observed', caseRecruiterNoDirect, {
      isActive: true,
      hasDirect: false,
      directStatus: null
    });
    evidenceReport.organizationDetailsMembershipCases.unboundControlExcluded =
      !findAccount(unboundControl);
    const allowedPlatformActionLabels = new Set([
      'Suspend organization',
      'Reactivate organization',
      'Assign recruiter team',
      'Remove recruiter team',
      'Create account',
      'Update account',
      'Change account status',
      'Delete account',
      'Update platform settings'
    ]);
    const [activityPlatformRes, activitySuccessRes] = await Promise.all([
      send('/api/super-admin/activity-logs?limit=100', { token: superAdminToken }),
      send('/api/super-admin/activity-logs?outcome=success&limit=100', { token: superAdminToken })
    ]);
    const platformLogs = activityPlatformRes.body?.logs || [];
    const platformSuccessLogs = activitySuccessRes.body?.logs || [];
    evidenceReport.organizationDetailsMembershipCases.activityLogsStatus =
      activityPlatformRes.status;
    evidenceReport.organizationDetailsMembershipCases.platformLogsTotal =
      activityPlatformRes.body?.total ?? platformLogs.length;
    evidenceReport.organizationDetailsMembershipCases.platformSuccessTotal =
      activitySuccessRes.body?.total ?? platformSuccessLogs.length;
    evidenceReport.organizationDetailsMembershipCases.platformAuditSeenCount =
      platformSuccessLogs.filter((l) => l._id === String(platformAudit._id)).length;
    evidenceReport.organizationDetailsMembershipCases.tenantAuditLeakedCount = [
      ...platformLogs,
      ...platformSuccessLogs
    ].filter((l) => l._id === String(tenantAudit._id)).length;
    evidenceReport.organizationDetailsMembershipCases.platformActionLabelsValid =
      platformLogs.length > 0 &&
      platformLogs.every((l) => allowedPlatformActionLabels.has(l.action)) &&
      platformSuccessLogs.every((l) => allowedPlatformActionLabels.has(l.action));
    evidenceReport.organizationDetailsMembershipCases.tenantLogsExcludedFromPlatformActivity =
      evidenceReport.organizationDetailsMembershipCases.platformAuditSeenCount === 1 &&
      evidenceReport.organizationDetailsMembershipCases.tenantAuditLeakedCount === 0 &&
      evidenceReport.organizationDetailsMembershipCases.platformActionLabelsValid;

    // ── Section 4: Both Deterministic Invitation Consumption Races ───────────
    const raceOrgOwner = await mkUser('Race Owner', { role: 'admin' });
    const raceOrg = await Organization.create({
      name: 'Invitation Race Org',
      slug: 'invitation-race-org',
      ownerId: raceOrgOwner._id,
      createdBy: raceOrgOwner._id
    });
    raceOrgOwner.organizationId = raceOrg._id;
    await raceOrgOwner.save();
    await Membership.create({
      organizationId: raceOrg._id,
      userId: raceOrgOwner._id,
      teamId: null,
      role: 'admin',
      status: 'active'
    });
    const raceOwnerToken = sign(raceOrgOwner);

    const waitForRaceAudits = async (actorIds, expectedCount = 2) => {
      for (let i = 0; i < 40; i += 1) {
        const rows = await AuditLog.collection
          .find({
            actor: { $in: actorIds },
            route: { $regex: 'invitations' }
          })
          .toArray();
        if (rows.length >= expectedCount) return rows;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return AuditLog.collection
        .find({
          actor: { $in: actorIds },
          route: { $regex: 'invitations' }
        })
        .toArray();
    };

    // Scenario A: Acceptance wins
    const candidateA = await mkUser('Race Candidate A', {
      role: 'developer',
      organizationId: null
    });
    const tokenA = randomBytes(24).toString('hex');
    const inviteA = await Invitation.create({
      organizationId: raceOrg._id,
      invitedBy: raceOrgOwner._id,
      email: candidateA.email,
      role: 'recruiter',
      token: tokenA,
      expiresAt: new Date(Date.now() + 300000)
    });

    const origInvFindOneAndUpdate = Invitation.findOneAndUpdate;
    let enterRevokeUpdate;
    const enteredRevokeUpdate = new Promise((r) => {
      enterRevokeUpdate = r;
    });
    let releaseRevokeUpdate;
    const releasedRevokeUpdate = new Promise((r) => {
      releaseRevokeUpdate = r;
    });
    let heldRevoke = false;
    Invitation.findOneAndUpdate = function (filter, update, options) {
      if (
        !heldRevoke &&
        filter &&
        String(filter._id) === String(inviteA._id) &&
        update?.$set?.status === 'revoked'
      ) {
        heldRevoke = true;
        enterRevokeUpdate();
        return {
          lean: async () => {
            await releasedRevokeUpdate;
            return origInvFindOneAndUpdate.call(this, filter, update, options).lean();
          }
        };
      }
      return origInvFindOneAndUpdate.call(this, filter, update, options);
    };

    let acceptWinsResult;
    try {
      const revokePromise = send(
        `/api/tenant/organizations/${raceOrg._id}/invitations/${inviteA._id}/revoke`,
        { method: 'PATCH', token: raceOwnerToken }
      );
      await enteredRevokeUpdate;
      const acceptRes = await send(`/api/tenant/invitations/accept/${tokenA}`, {
        method: 'POST',
        token: sign(candidateA),
        body: {}
      });
      releaseRevokeUpdate();
      const revokeRes = await revokePromise;

      const [persistedInviteA, membershipsA, userA, auditLogsA, notifsA] = await Promise.all([
        Invitation.findById(inviteA._id).lean(),
        Membership.find({ userId: candidateA._id }).lean(),
        User.findById(candidateA._id).lean(),
        waitForRaceAudits([candidateA._id, raceOrgOwner._id], 2),
        Notification.find({ userId: candidateA._id }).lean()
      ]);
      acceptWinsResult = {
        acceptStatus: acceptRes.status,
        revokeStatus: revokeRes.status,
        persistedInvitationStatus: persistedInviteA?.status,
        membershipCount: membershipsA.length,
        membershipActive: membershipsA[0]?.status === 'active',
        userOrganizationMatches: String(userA?.organizationId) === String(raceOrg._id),
        userRole: userA?.role,
        auditLogCount: auditLogsA.length,
        auditLogRoutes: auditLogsA.map((a) => `${a.statusCode}:${a.route}`).sort(),
        auditTokenRedacted: auditLogsA.every((a) => !String(a.route).includes(tokenA)),
        auditPayloadsOmitted: auditLogsA.every((a) => a.before === null && a.after === null),
        notificationCount: notifsA.length
      };
    } finally {
      releaseRevokeUpdate();
      Invitation.findOneAndUpdate = origInvFindOneAndUpdate;
    }

    // Clear Scenario A audits before Scenario B so counts stay clean
    await AuditLog.deleteMany({ actor: { $in: [candidateA._id, raceOrgOwner._id] } });

    // Scenario B: Revocation wins
    const candidateB = await mkUser('Race Candidate B', {
      role: 'developer',
      organizationId: null
    });
    const tokenB = randomBytes(24).toString('hex');
    const inviteB = await Invitation.create({
      organizationId: raceOrg._id,
      invitedBy: raceOrgOwner._id,
      email: candidateB.email,
      role: 'recruiter',
      token: tokenB,
      expiresAt: new Date(Date.now() + 300000)
    });

    let enterAcceptClaim;
    const enteredAcceptClaim = new Promise((r) => {
      enterAcceptClaim = r;
    });
    let releaseAcceptClaim;
    const releasedAcceptClaim = new Promise((r) => {
      releaseAcceptClaim = r;
    });
    let heldAccept = false;
    Invitation.findOneAndUpdate = function (filter, update, options) {
      if (!heldAccept && filter && filter.token === tokenB && update?.$set?.status === 'accepted') {
        heldAccept = true;
        enterAcceptClaim();
        return releasedAcceptClaim.then(() =>
          origInvFindOneAndUpdate.call(this, filter, update, options)
        );
      }
      return origInvFindOneAndUpdate.call(this, filter, update, options);
    };

    let revokeWinsResult;
    try {
      const acceptPromise = send(`/api/tenant/invitations/accept/${tokenB}`, {
        method: 'POST',
        token: sign(candidateB),
        body: {}
      });
      await enteredAcceptClaim;
      const revokeRes = await send(
        `/api/tenant/organizations/${raceOrg._id}/invitations/${inviteB._id}/revoke`,
        { method: 'PATCH', token: raceOwnerToken }
      );
      releaseAcceptClaim();
      const acceptRes = await acceptPromise;

      const [persistedInviteB, membershipsB, userB, auditLogsB, notifsB] = await Promise.all([
        Invitation.findById(inviteB._id).lean(),
        Membership.find({ userId: candidateB._id }).lean(),
        User.findById(candidateB._id).lean(),
        waitForRaceAudits([candidateB._id, raceOrgOwner._id], 2),
        Notification.find({ userId: candidateB._id }).lean()
      ]);
      revokeWinsResult = {
        revokeStatus: revokeRes.status,
        acceptStatus: acceptRes.status,
        persistedInvitationStatus: persistedInviteB?.status,
        membershipCount: membershipsB.length,
        userOrganizationNull: userB?.organizationId == null,
        userRoleUnchanged: userB?.role === 'developer',
        auditLogCount: auditLogsB.length,
        auditLogRoutes: auditLogsB.map((a) => `${a.statusCode}:${a.route}`).sort(),
        auditTokenRedacted: auditLogsB.every((a) => !String(a.route).includes(tokenB)),
        auditPayloadsOmitted: auditLogsB.every((a) => a.before === null && a.after === null),
        notificationCount: notifsB.length
      };
    } finally {
      releaseAcceptClaim();
      Invitation.findOneAndUpdate = origInvFindOneAndUpdate;
    }

    evidenceReport.invitationConcurrency = {
      acceptanceWins: acceptWinsResult,
      revocationWins: revokeWinsResult
    };

    matrixReport.finishedAt = new Date().toISOString();
    evidenceReport.finishedAt = new Date().toISOString();

    fs.writeFileSync(MATRIX_FILE, JSON.stringify(matrixReport, null, 2) + '\n');
    fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidenceReport, null, 2) + '\n');

    console.log('SUMMARY_MATRIX:', JSON.stringify(matrixReport.matrixSummary));
    console.log('EXTRA_SECURITY:', JSON.stringify(matrixReport.extraSecurityChecks));
    console.log('TENANT_PRESERVATION:', JSON.stringify(matrixReport.tenantRolePreservation));
    console.log('SETTINGS:', JSON.stringify(evidenceReport.settingsEncryptionAndConflict));
    console.log('CROSS_ORG:', JSON.stringify(evidenceReport.crossOrganizationIsolation));
    console.log(
      'MEMBERSHIP_7_CASES:',
      JSON.stringify(evidenceReport.organizationDetailsMembershipCases)
    );
    console.log('INVITE_RACE:', JSON.stringify(evidenceReport.invitationConcurrency));
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 200));
    settingsService.stopSettingsSynchronization();
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect().catch(() => {});
    await mongo.stop().catch(() => {});
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
    if (prevSettingsKey === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = prevSettingsKey;
  }
}

run().catch((err) => {
  console.error('INDEPENDENT_API_ACCEPTANCE_FAILED:', err);
  process.exitCode = 1;
});
