'use strict';

const cron = require('node-cron');
const mongoose = require('mongoose');
const axios = require('axios');
const catalog = require('./sharedCourseCatalogService');
const { safeCourseUrl, digest } = require('../utils/courseIdentity');
const { acquirePoolLease, fencePoolLease, releasePoolLease } = require('./courseGovernanceService');
const { transaction } = require('../../integrations/services/integrationMongoGovernanceService');
const { localCycle, utcSlot } = require('../../../core/workers/workerRuntime');
let task;
let discoveryTask;
let maintenanceRun;
let discoveryRun;
let running = false;

// Only public allowlisted destinations; no page content is downloaded or republished.
// Redirects are checked manually so an approved host cannot redirect a probe to a private IP.
async function probe(url, platform) {
  let current = safeCourseUrl(url, platform);
  if (!current) return { status: 'invalid' };
  for (let hop = 0; hop < 5; hop++) {
    const response = await axios.head(current, {
      timeout: 5000,
      maxRedirects: 0,
      validateStatus: () => true,
    });
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      const next = safeCourseUrl(new URL(response.headers.location, current).href, platform);
      if (!next) return { status: 'redirect-review', url: current };
      current = next;
      continue;
    }
    return { status: response.status, url: current, redirected: current !== url };
  }
  return { status: 'redirect-review', url: current };
}

async function maintain({ probeCourse = probe, shouldContinue = () => true } = {}) {
  if (running || mongoose.connection.readyState !== 1) return { skipped: true };
  running = true;
  let lease;
  try {
    await catalog.initialize();
    lease = await acquirePoolLease('catalog-maintenance', 180_000);
    if (!lease.acquired || !lease.token) return { skipped: true };
    const courses = require('./courseService');
    const source = [...require('../data/courseCatalog'), ...require('../data/openLearningCatalog')];
    await catalog.getCurated(courses.buildFallbackPool('All', 200), digest(source));
    const db = mongoose.connection.db.collection('shared_course_catalog');
    const row = await db.findOne({ _id: 'curated' }, { timeoutMS: 5000 });
    const due = row.courses
      .filter(
        (course) =>
          !row.audits?.[course.id]?.checkedAt ||
          Date.now() - new Date(row.audits[course.id].checkedAt).getTime() > 7 * 86_400_000,
      )
      .slice(0, 4);
    for (const course of due) {
      if (!shouldContinue()) return { degraded: true };
      let audit;
      try {
        audit = await probeCourse(course.url, course.platform);
      } catch {
        audit = { status: 'unreachable' };
      }
      const previous = row.audits?.[course.id];
      const missing = [404, 410].includes(audit.status);
      const failures = missing ? Number(previous?.missingCount || 0) + 1 : 0;
      // Two scheduled observations separated by a week; authentication/429/5xx never retire a course.
      const archived = missing
        ? failures >= 2
        : audit.status === 200
          ? false
          : previous?.archived === true;
      const applied = await transaction(async (session) => {
        if (
          !shouldContinue() ||
          !(await fencePoolLease('catalog-maintenance', lease.token, session))
        )
          return false;
        const result = await db.updateOne(
          { _id: 'curated', version: row.version },
          {
            $set: {
              auditRevision: new Date().toISOString(),
              [`audits.${course.id}`]: {
                ...audit,
                missingCount: failures,
                archived,
                checkedAt: new Date(),
              },
            },
          },
          { session },
        );
        return result.matchedCount === 1;
      });
      if (!applied) return { degraded: true };
    }
    if (!shouldContinue()) return { degraded: true };
    catalog.clearMemory();
    await require('./courseCatalogCoverageService').auditInventory({
      requestDiscovery: require('./courseCatalogSearchService').recordGap,
    });
    if (process.env.COURSES_BACKGROUND_INGESTION === 'true' && process.env.YOUTUBE_API_KEY) {
      // Two existing stale coverages per tick; no speculative crawling or unbounded queue.
      const stale = await db
        .find({ _id: /^youtube:/, version: catalog.VERSION, freshUntil: { $lte: new Date() } })
        .sort({ freshUntil: 1, _id: 1 })
        .limit(2)
        .maxTimeMS(5000)
        .toArray();
      for (const item of stale) {
        if (!shouldContinue()) return { degraded: true };
        await catalog
          .getYouTube({
            topic: item.topic,
            fingerprint: courses.providerConfigurationFingerprint(),
            fetchProvider: courses.fetchYouTubeCourses,
            background: true,
            admittedTopic: true,
          })
          .catch(() => {});
      }
    }
  } finally {
    if (lease?.token) await releasePoolLease('catalog-maintenance', lease.token);
    running = false;
  }
}

function startMaintenance({ run = localCycle, recovery, recoveredSlot } = {}) {
  if (task || process.env.COURSES_MAINTENANCE_ENABLED === 'false') return null;
  const tick = (slot) => {
    if (maintenanceRun) return maintenanceRun;
    maintenanceRun = Promise.resolve(run(maintain, slot))
      .catch(() => console.warn('[Courses] Catalog maintenance deferred.'))
      .finally(() => {
        maintenanceRun = null;
      });
    return maintenanceRun;
  };
  task = cron.schedule('17 * * * *', () => tick(utcSlot(3600000)));
  if (recovery) tick(recoveredSlot);
}
function startDiscovery({ run = localCycle } = {}) {
  if (
    discoveryTask ||
    process.env.COURSES_MAINTENANCE_ENABLED === 'false' ||
    process.env.COURSES_GAP_DISCOVERY_ENABLED === 'false'
  )
    return null;
  const tick = () => {
    if (discoveryRun) return discoveryRun;
    discoveryRun = Promise.resolve(
      run(async () => {
        await require('./courseCatalogAcquisitionService').refresh();
        await require('./courseCatalogSearchService').processDiscoveryQueue();
      }),
    )
      .catch(() => console.warn('[Courses] Shared topic discovery deferred.'))
      .finally(() => {
        discoveryRun = null;
      });
    return discoveryRun;
  };
  discoveryTask = cron.schedule('* * * * *', tick);
  tick();
}
function start() {
  startMaintenance();
  startDiscovery();
}
function stopMaintenance() {
  task?.stop();
  cron.getTasks?.()?.delete?.(task?.options?.name);
  task = null;
  return maintenanceRun;
}
function stopDiscovery() {
  discoveryTask?.stop();
  cron.getTasks?.()?.delete?.(discoveryTask?.options?.name);
  discoveryTask = null;
  return discoveryRun;
}
function stop() {
  return Promise.allSettled([stopMaintenance(), stopDiscovery()]);
}
async function coverageReport() {
  await catalog.initialize();
  const rows = await mongoose.connection.db
    .collection('shared_course_catalog')
    .find({ courses: { $exists: true } })
    .limit(require('./courseCatalogSearchService').MAX_COVERAGE_DOCUMENTS + 1)
    .maxTimeMS(5000)
    .toArray();
  if (rows.length > require('./courseCatalogSearchService').MAX_COVERAGE_DOCUMENTS)
    throw Error('Catalog coverage admission bound exceeded.');
  const active = await require('./courseCatalogCoverageService').inventory();
  const service = require('./courseService');
  const courses = service.dedupeCourses(active.map(service.normaliseCourse).filter(Boolean));
  const duplicateRows = active.length - courses.length;
  const providers = {};
  const topics = {};
  for (const course of courses) {
    providers[course.platform] = (providers[course.platform] || 0) + 1;
    for (const topic of course.topics || []) topics[topic] = (topics[topic] || 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    catalogVersion: catalog.VERSION,
    coverageDocuments: rows.length,
    uniqueCourses: courses.length,
    overlappingCoverageRows: duplicateRows,
    providers,
    topics,
    uncoveredTopics: catalog.TOPICS.filter((topic) => !topics[topic]),
    coverage: rows.map((row) => ({
      key: row._id,
      version: row.version,
      count: row.courses.length,
      freshUntil: row.freshUntil || null,
      staleUntil: row.staleUntil || null,
    })),
    urlAudits: rows.find((row) => row._id === 'curated')?.audits || {},
    providerCoverage: await require('./courseCatalogCoverageService').report(),
  };
}
function getStatus() {
  return {
    running: Boolean(task),
    discoveryRunning: Boolean(discoveryTask),
    activeRun: Boolean(running),
    enabled: process.env.COURSES_MAINTENANCE_ENABLED !== 'false',
  };
}
module.exports = {
  start,
  stop,
  startMaintenance,
  stopMaintenance,
  startDiscovery,
  stopDiscovery,
  maintain,
  probe,
  coverageReport,
  getStatus,
};
