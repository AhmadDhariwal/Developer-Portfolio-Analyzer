const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

// This preload is only for child processes started by the disposable fixture.
assert.equal(process.env.DPA_E2_FIXTURE, '1');
assert.match(process.env.MONGODB_URI, /^mongodb:\/\/127\.0\.0\.1:/);
require('dotenv').config = () => ({ parsed: {} });

const sendgrid = require('@sendgrid/mail');
sendgrid.setApiKey = () => {};
sendgrid.send = async ({ to }) => {
  assert.match(to, /^[a-z-]+@fixture\.invalid$/);
  const kind = to.split('@')[0];
  process.send?.({ type: 'invitationProvider', kind });
  if (kind === 'held') await new Promise(() => {});
  if (kind === 'draining') await delay(1200);
  if (kind === 'exhausted')
    throw Object.assign(Error('Fixture rate limit.'), { response: { statusCode: 429 } });
  return [{ statusCode: 202 }];
};
require('nodemailer').createTransport = () => {
  throw Error('SMTP network use is unavailable in this fixture.');
};

const snapshots = require('../../modules/integrations/services/integrationPublicSnapshotService');
snapshots.ingest = async () => {
  process.send?.({ type: 'integrationProvider' });
  return { profile: { publicRepos: 3 }, activity: {}, inferredSkills: [] };
};

const questions = require('../../modules/interview-prep/providers/interviewScraperProvider');
let ingestionCalls = 0;
questions.scrapeQuestionsForTopic = async () => {
  process.send?.({ type: 'interviewProvider' });
  if (process.env.DPA_E2_DEFAULT_LEASE && ++ingestionCalls === 1)
    throw Error('Controlled interview provider failure.');
  return [];
};
const interview = require('../../modules/interview-prep/services/interviewPrepService');
interview.maintainInterviewQuestionPools = async () => {
  process.send?.({ type: 'interviewMaintenance' });
  return { insertedTotal: 0 };
};

const jobs = require('../../modules/jobs/services/jobService');
jobs.refreshJobCache = async () => {
  process.send?.({ type: 'jobSourceProvider' });
  return { liveResult: { diagnostics: { liveJobsFetched: 0, sourceFailures: [] } } };
};

const newsPool = require('../../modules/news/services/newsPoolService');
newsPool.refreshPool = async () => {
  process.send?.({ type: 'newsPoolRefresh' });
  return { skipped: false };
};
const newsDiscovery = require('../../modules/news/services/newsDiscoveryService');
newsDiscovery.prewarm = async () => ({ skipped: false });

require('axios').head = async () => {
  process.send?.({ type: 'courseHead' });
  return { status: 200, headers: {} };
};
const courseAcquisition = require('../../modules/courses/services/courseCatalogAcquisitionService');
courseAcquisition.refresh = async () => {
  process.send?.({ type: 'courseAcquisition' });
};

const runtime = require('../../core/workers/workerRuntime');
const start = runtime.startWorkerRuntime;
runtime.startWorkerRuntime = (specs) =>
  start(specs, process.env.DPA_E2_DEFAULT_LEASE ? undefined : { heartbeatMs: 400, leaseMs: 3500 });

process.on('message', (message) => {
  if (message === 'drain') {
    process.disconnect?.();
    // Windows cannot deliver POSIX SIGTERM gracefully to a Node child. Invoke
    // the registered handler without pretending a forced kill was graceful.
    process.emit('SIGTERM');
  }
});
