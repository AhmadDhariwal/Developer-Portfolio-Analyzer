const cron = require('node-cron');
const logger = require('../../../core/observability/logger');
const { localCycle, cronSlot } = require('../../../core/workers/workerRuntime');
const { runInterviewJob } = require('./interviewJobService');
const { invalidateInterviewPrepCache } = require('../../../core/cache/redisCacheService');
const { normalizeTopicInput, listImportantTopics } = require('./interviewTopicNormalizer');
const { scrapeQuestionsForTopic } = require('../providers/interviewScraperProvider');
const { upsertQuestions } = require('../repositories/interviewQuestionRepository');
const {
  computeConfidenceScore,
  normalizeComparableText,
  normalizeQuestionText,
  normalizeAnswerText,
  sanitizeDifficulty,
  sanitizeTags,
  isQualityQuestionAnswer,
  validateInterviewQuestionQuality
} = require('./interviewQuestionQualityService');

const INGEST_CRON_EXPR = process.env.INTERVIEW_QUESTION_INGEST_CRON || '0 */6 * * *';

const normalizeTopicRecord = (item = {}, topic = {}) => {
  const question = normalizeQuestionText(item.question || '');
  const answer = normalizeAnswerText(item.answer || '');
  const quality = validateInterviewQuestionQuality({
    ...item,
    question,
    answer,
    topicKey: topic.topicKey,
    sourceType: 'scraped'
  });
  if (
    !isQualityQuestionAnswer({ question, answer, topicKey: topic.topicKey }) ||
    !quality.isValid
  ) {
    return null;
  }

  return {
    topicKey: topic.topicKey,
    topicType: topic.topicType,
    topicDimensions: topic.topicDimensions,
    skill: topic.skill,
    question,
    answer,
    normalizedQuestion: normalizeComparableText(question),
    normalizedAnswer: normalizeComparableText(answer),
    difficulty: sanitizeDifficulty(item.difficulty),
    tags: sanitizeTags([...(item.tags || []), topic.topicKey, topic.topicType, 'scraped']),
    source: 'scraped',
    sourceType: 'scraped',
    sourceMeta: {
      ...(item.sourceMeta || {}),
      verificationStatus: 'unverified',
      channel: 'scheduled-ingestion',
      ingestedAt: new Date().toISOString()
    },
    confidenceScore: computeConfidenceScore({ sourceType: 'scraped', question, answer }),
    qualityState: 'review',
    qualityStatus: 'pending',
    reviewStatus: 'pending',
    isApproved: false,
    relevanceScore: quality.relevanceScore,
    popularity: 15,
    usageCount: 0,
    lastUsedAt: null
  };
};

const resolveIngestionTopics = () => {
  const envValue = String(process.env.INTERVIEW_QUESTION_INGEST_TOPICS || '').trim();
  if (envValue) {
    return [
      ...new Set(
        envValue
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      )
    ].slice(0, 31);
  }

  return listImportantTopics()
    .slice(0, 10)
    .map((topic) => topic.key);
};

const runInterviewQuestionIngestion = async ({
  reportProgress = false,
  canContinue = () => true
} = {}) =>
  runInterviewJob(async ({ shouldContinue }) => {
    let totalInserted = 0;
    let degraded = false;
    const topics = resolveIngestionTopics();

    for (const topicInput of topics) {
      if (!shouldContinue() || !canContinue()) {
        degraded = true;
        break;
      }
      try {
        const topic = normalizeTopicInput({ topic: topicInput });
        const scraped = await scrapeQuestionsForTopic({
          topicKey: topic.topicKey,
          topicType: topic.topicType,
          count: 10
        });
        if (!shouldContinue() || !canContinue()) {
          degraded = true;
          break;
        }

        const records = scraped.map((item) => normalizeTopicRecord(item, topic)).filter(Boolean);

        const result = await upsertQuestions(records);
        totalInserted += Number(result.insertedCount || 0);
      } catch (error) {
        degraded = true;
        logger.warn('interview-ingestion topic failed', {
          topic: topicInput,
          message: error.message
        });
      }
    }

    if (totalInserted > 0) {
      await invalidateInterviewPrepCache();
    }

    return reportProgress ? { inserted: totalInserted, degraded } : totalInserted;
  });

let schedulerTask;
let activeTick;

const startInterviewQuestionIngestionScheduler = ({
  run = localCycle,
  recovery,
  recoveredSlot
} = {}) => {
  if (schedulerTask) return schedulerTask;
  const tick = (slot) => {
    if (activeTick) return activeTick;
    activeTick = (async () => {
      try {
        const result = await run(
          ({ shouldContinue }) =>
            runInterviewQuestionIngestion({ reportProgress: true, canContinue: shouldContinue }),
          slot
        );
        if (result)
          logger.info('interview-ingestion completed', { inserted: result.inserted || 0 });
      } catch (error) {
        logger.error('interview-ingestion cron error', { message: error.message });
      }
    })().finally(() => {
      activeTick = null;
    });
    return activeTick;
  };
  schedulerTask = cron.schedule(INGEST_CRON_EXPR, () => tick(cronSlot(INGEST_CRON_EXPR)));
  if (recovery) tick(recoveredSlot);

  logger.info('interview-ingestion scheduler started', { cron: INGEST_CRON_EXPR });
};

const stopInterviewQuestionIngestionScheduler = () => {
  schedulerTask?.stop();
  schedulerTask?.destroy?.();
  cron.getTasks?.()?.delete?.(schedulerTask?.options?.name);
  schedulerTask = null;
  return activeTick;
};

const getInterviewQuestionIngestionStatus = () => ({
  running: Boolean(schedulerTask),
  activeRun: Boolean(activeTick),
  cron: INGEST_CRON_EXPR
});

module.exports = {
  stopInterviewQuestionIngestionScheduler,
  runInterviewQuestionIngestion,
  startInterviewQuestionIngestionScheduler,
  getInterviewQuestionIngestionStatus
};
