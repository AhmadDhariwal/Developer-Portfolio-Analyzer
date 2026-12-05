const mongoose = require('mongoose');
const { refreshJobCache } = require('./jobService');
const { localCycle, utcSlot } = require('../../../core/workers/workerRuntime');

const JOB_SYNC_INTERVAL_MS = Math.max(
  60 * 60 * 1000,
  Number.parseInt(process.env.JOB_SOURCE_SYNC_INTERVAL_MS || String(4 * 60 * 60 * 1000), 10)
);

const SYNC_PROFILES = [
  { careerStack: 'Full Stack', skills: '' },
  { careerStack: 'Frontend', skills: 'frontend' },
  { careerStack: 'Backend', skills: 'backend' },
  { careerStack: 'AI/ML', skills: 'machine learning' },
  { careerStack: 'DevOps', skills: 'devops' },
  { careerStack: 'Cloud', skills: 'cloud' },
  { careerStack: 'Data Engineering', skills: 'data engineering' },
  { careerStack: 'Cyber Security', skills: 'cyber security' },
  { careerStack: 'Mobile', skills: 'mobile' },
  { careerStack: 'QA Automation', skills: 'qa automation' }
];

let timer = null;
let activeTick = null;
let isRunning = false;

async function runJobSourceSync(reason = 'scheduled') {
  if (isRunning) return { skipped: true, reason: 'already_running' };
  if (mongoose.connection.readyState !== 1) return { skipped: true, reason: 'mongo_not_ready' };

  isRunning = true;
  const results = [];

  try {
    // The same time bucket selects the same profile on every worker. Admission
    // leases and provider intervals prevent multiplied traffic across workers.
    const profile =
      SYNC_PROFILES[Math.floor(Date.now() / JOB_SYNC_INTERVAL_MS) % SYNC_PROFILES.length];
    const result = await refreshJobCache({
      careerStack: profile.careerStack,
      knownSkills: [],
      resumeSkills: [],
      platform: 'All',
      location: 'All',
      skills: profile.skills,
      jobType: 'All',
      expLevel: 'All'
    });

    results.push({
      skipped: Boolean(result.skipped),
      reason,
      careerStack: profile.careerStack,
      skills: profile.skills,
      jobsFetched: Number(result.liveResult?.diagnostics?.liveJobsFetched || 0),
      cacheWrite: result.cacheWrite,
      sourceFailures: result.liveResult?.diagnostics?.sourceFailures || []
    });

    return { skipped: false, results };
  } catch (error) {
    console.error('[JobSourceSync] Sync failed:', error.message);
    return { skipped: false, error: error.message, results };
  } finally {
    isRunning = false;
  }
}

function startJobSourceSyncWorker({ run = localCycle } = {}) {
  if (timer) return timer;

  const tick = (reason) => {
    if (activeTick) return;
    activeTick = Promise.resolve(
      run(async () => {
        const result = await runJobSourceSync(reason);
        return {
          degraded: Boolean(
            result.error ||
            result.skipped ||
            result.results?.some((profile) => profile.skipped || profile.sourceFailures.length)
          )
        };
      }, utcSlot(JOB_SYNC_INTERVAL_MS))
    )
      .catch((error) => {
        console.error('[JobSourceSync] Scheduled tick failed:', error.message);
      })
      .finally(() => {
        activeTick = null;
      });
  };
  timer = setInterval(() => tick('scheduled'), JOB_SYNC_INTERVAL_MS);

  if (typeof timer.unref === 'function') timer.unref();
  tick('prewarm');
  console.log(`Job source sync worker started. Interval: ${JOB_SYNC_INTERVAL_MS}ms`);
}

function stopJobSourceSyncWorker() {
  clearInterval(timer);
  timer = null;
  return activeTick;
}
function getJobSourceSyncWorkerStatus() {
  return {
    running: Boolean(timer),
    activeRun: Boolean(isRunning),
    intervalMs: JOB_SYNC_INTERVAL_MS
  };
}
module.exports = {
  stopJobSourceSyncWorker,
  startJobSourceSyncWorker,
  runJobSourceSync,
  getJobSourceSyncWorkerStatus
};
