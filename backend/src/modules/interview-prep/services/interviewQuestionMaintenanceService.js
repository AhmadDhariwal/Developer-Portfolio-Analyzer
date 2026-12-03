const cron = require('node-cron');
const logger = require('../../../core/observability/logger');
const { localCycle, cronSlot } = require('../../../core/workers/workerRuntime');
const { runInterviewJob } = require('./interviewJobService');
const {
  maintainInterviewQuestionPools,
  MIN_TOPIC_QUESTION_POOL
} = require('./interviewPrepService');

const MAINTENANCE_CRON_EXPR = process.env.INTERVIEW_QUESTION_MAINTENANCE_CRON || '30 */4 * * *';

let schedulerTask;
let activeTick;

const startInterviewQuestionMaintenanceScheduler = ({
  run = localCycle,
  recovery,
  recoveredSlot
} = {}) => {
  if (schedulerTask) return schedulerTask;
  const tick = (slot) => {
    if (activeTick) return activeTick;
    activeTick = (async () => {
      try {
        const minimumPerTopic = Number(
          process.env.INTERVIEW_QUESTION_MIN_PER_TOPIC || MIN_TOPIC_QUESTION_POOL
        );
        const result = await run(
          ({ shouldContinue: ownsScheduler }) =>
            runInterviewJob(async ({ shouldContinue }) => {
              if (!shouldContinue()) return { skipped: true };
              const result = await maintainInterviewQuestionPools({
                minimumPerTopic,
                shouldContinue: () => shouldContinue() && ownsScheduler()
              });
              return { ...result, degraded: !shouldContinue() || !ownsScheduler() };
            }),
          slot
        );
        if (result) logger.info('interview-maintenance completed', result);
      } catch (error) {
        logger.error('interview-maintenance cron error', { message: error.message });
      }
    })().finally(() => {
      activeTick = null;
    });
    return activeTick;
  };
  schedulerTask = cron.schedule(MAINTENANCE_CRON_EXPR, () => tick(cronSlot(MAINTENANCE_CRON_EXPR)));
  if (recovery) tick(recoveredSlot);

  logger.info('interview-maintenance scheduler started', { cron: MAINTENANCE_CRON_EXPR });
};

const stopInterviewQuestionMaintenanceScheduler = () => {
  schedulerTask?.stop();
  schedulerTask?.destroy?.();
  cron.getTasks?.()?.delete?.(schedulerTask?.options?.name);
  schedulerTask = null;
  return activeTick;
};

const getInterviewQuestionMaintenanceStatus = () => ({
  running: Boolean(schedulerTask),
  activeRun: Boolean(activeTick),
  cron: MAINTENANCE_CRON_EXPR
});

module.exports = {
  stopInterviewQuestionMaintenanceScheduler,
  startInterviewQuestionMaintenanceScheduler,
  getInterviewQuestionMaintenanceStatus
};
