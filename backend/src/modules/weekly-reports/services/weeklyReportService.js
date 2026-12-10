const notificationPersistence = require('../../notifications/services/notificationPersistenceService');
const { clampScore: clamp } = require('../../../core/scoring/math');
const developerContext = require('../../../core/developer-context/developerContextService');
const nodemailer = require('nodemailer');
const sendgrid = require('@sendgrid/mail');
const cron = require('node-cron');
const { localCycle, cronSlot } = require('../../../core/workers/workerRuntime');
const crypto = require('node:crypto');
const WeeklyReport = require('../models/weeklyReport');
const User = require('../../auth/models/user');
const Analysis = require('../../skill-gap/models/analysis');
const ResumeAnalysis = require('../../resume/models/resumeAnalysis');
const SkillGraph = require('../../skill-gap/models/skillGraph');
const CareerSprint = require('../../career-sprint/models/careerSprint');
const InterviewPrepSession = require('../../interview-prep/models/interviewPrepSession');
const Repository = require('../../github/models/repository');
const Recommendation = require('../../recommendations/models/recommendation');
const PublicProfile = require('../../public-portfolio/models/publicProfile');
const IntegrationConnection = require('../../integrations/models/integrationConnection');
const UserCourseProgress = require('../../courses/models/userCourseProgress');
const aiService = require('../../../core/ai/aiservice');
const {
  getDeveloperSignals,
  buildSignalsUsedSummary,
} = require('../../../core/developer-context/developerSignalService');
const { getWeeklyReportPrompt } = require('../prompts/weeklyReportPrompt');

const WEEKLY_REPORT_VERSION = 'weekly-report-v2';
let weeklyReportSchedulerTask = null;
let schedulerRun = null;
const SOURCE_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days — sources older than this are considered stale
const generationInflight = new Map();
const emailInflight = new Map();
const smartSkippedReports = new WeakSet();

const FRONTEND_BASE_URL = String(process.env.FRONTEND_BASE_URL || '').replace(/\/$/, '');
const APP_NAME = String(process.env.APP_NAME || 'DevInsight AI');

const clampPercent = clamp;
const toNumber = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const sumNumbers = (values = []) => values.reduce((sum, value) => sum + toNumber(value), 0);
const signed = (value) => `${toNumber(value) > 0 ? '+' : ''}${Math.round(toNumber(value))}`;
const toCleanStrings = (values = [], limit = 6) => {
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .slice(0, limit);
};

const getEmailProviders = () => {
  const providers = [];
  if (process.env.SENDGRID_API_KEY && process.env.SENDGRID_FROM_EMAIL) providers.push('sendgrid');
  if (
    process.env.SMTP_HOST &&
    process.env.SMTP_PORT &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS &&
    process.env.SMTP_FROM_EMAIL
  ) {
    providers.push('smtp');
  }
  return providers;
};

const sendWithSendGrid = async ({ to, subject, html, text }) => {
  sendgrid.setApiKey(process.env.SENDGRID_API_KEY);
  await sendgrid.send({ to, from: process.env.SENDGRID_FROM_EMAIL, subject, html, text });
};

const sendWithSmtp = async ({ to, subject, html, text }) => {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number.parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  await transporter.sendMail({
    from: process.env.SMTP_FROM_EMAIL,
    to,
    subject,
    html,
    text,
  });
};

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value && typeof value === 'object' && value._bsontype) return JSON.stringify(String(value));
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

const buildStableHash = (value) =>
  crypto.createHash('sha256').update(stableStringify(value)).digest('hex');

const updateWeeklyReportEmailStatus = async (
  reportId,
  { status = 'skipped', error = '', contentHash = undefined } = {},
) => {
  if (!reportId) return null;
  const existing = await WeeklyReport.findById(reportId).select('userId').lean();
  if (!existing) return null;
  return notificationPersistence.commit(
    existing.userId,
    (session) =>
      WeeklyReport.findOneAndUpdate(
        { _id: reportId, ...(contentHash !== undefined ? { 'meta.reportHash': contentHash } : {}) },
        {
          $set: {
            emailStatus: status,
            emailedAt: status === 'sent' ? new Date() : null,
            emailError: String(error || '')
              .trim()
              .slice(0, 300),
          },
        },
        { returnDocument: 'after', session },
      ),
    status === 'failed'
      ? (report) =>
          report
            ? {
                type: 'warning',
                title: 'Weekly Report Email Delivery Unconfirmed',
                message:
                  'Your report is ready, but email delivery could not be confirmed. Open the report online.',
                eventId: `weekly_email_failed:${reportId}:${report.meta?.reportHash || 'legacy'}`,
                preferenceKey: 'weeklyScoreReport',
                meta: { reportId: String(reportId), emailStatus: 'failed' },
              }
            : null
      : null,
  );
};

const { startOfWeek, endOfWeek, previousWeekRange } = require('./weeklyReportCalendar');
const { authorizedAiScope, getAiUsageScope } = require('../../../core/ai/aiUsageScope');

const computeResumeScore = (resumeAnalysis) => {
  if (!resumeAnalysis) return 0;
  const scores = [
    toNumber(resumeAnalysis.atsScore),
    toNumber(resumeAnalysis.keywordDensity),
    toNumber(resumeAnalysis.formatScore),
    toNumber(resumeAnalysis.contentQuality),
  ];
  if (!scores.length) return 0;
  return clampPercent(sumNumbers(scores) / scores.length);
};

const getSkillFocus = (skillGraph) => {
  if (Array.isArray(skillGraph?.weeklyRoadmap) && skillGraph.weeklyRoadmap.length) {
    return toCleanStrings(skillGraph.weeklyRoadmap[0].focusSkills || [], 6);
  }

  if (Array.isArray(skillGraph?.nodes) && skillGraph.nodes.length) {
    return skillGraph.nodes
      .filter((node) => node.kind === 'missing')
      .sort((a, b) => toNumber(b.demandScore) - toNumber(a.demandScore))
      .slice(0, 4)
      .map((node) => String(node.name || '').trim())
      .filter(Boolean);
  }

  return [];
};

const extractSkillSignals = (skillGraph) => {
  const nodes = Array.isArray(skillGraph?.nodes) ? skillGraph.nodes : [];
  const currentNodes = nodes.filter((node) => node.kind === 'current');
  const missingNodes = nodes.filter((node) => node.kind === 'missing');

  const strong = currentNodes
    .sort((a, b) => toNumber(b.proficiency) - toNumber(a.proficiency))
    .slice(0, 6)
    .map((node) => String(node.name || '').trim())
    .filter(Boolean);

  const missing = missingNodes
    .sort((a, b) => toNumber(b.demandScore) - toNumber(a.demandScore))
    .slice(0, 6)
    .map((node) => String(node.name || '').trim())
    .filter(Boolean);

  const averageProficiency = currentNodes.length
    ? Math.round(sumNumbers(currentNodes.map((node) => node.proficiency)) / currentNodes.length)
    : 0;

  const totalSkills = currentNodes.length + missingNodes.length;
  const ratioScore = totalSkills ? (currentNodes.length / totalSkills) * 100 : 0;
  const coverageScore = clampPercent(ratioScore * 0.7 + averageProficiency * 0.3);

  return {
    strong,
    missing,
    currentSkillCount: currentNodes.length,
    missingSkillCount: missingNodes.length,
    averageProficiency,
    coverageScore,
  };
};

const buildActivitySnapshot = require('./weeklyReportEvidence').activity;

const buildSprintSnapshot = (sprint, now = new Date()) => {
  const tasks = Array.isArray(sprint?.tasks) ? sprint.tasks : [];
  const tasksCompleted = tasks.filter((task) => Boolean(task?.isCompleted)).length;
  const tasksTotal = tasks.length;
  const tasksOverdue = tasks.filter((task) => {
    const deadline = task?.endDate || task?.deadline || task?.dueDate;
    return !task?.isCompleted && deadline && new Date(deadline) < now;
  }).length;
  const completionRate = tasksTotal ? Math.round((tasksCompleted / tasksTotal) * 100) : 0;

  return {
    tasksCompleted,
    tasksTotal,
    tasksOverdue,
    completionRate: clampPercent(completionRate),
    weeklyGoal: toNumber(sprint?.weeklyGoal),
    streak: toNumber(sprint?.streak),
  };
};

const buildInterviewSnapshot = (sessions = [], start, end) => {
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  return {
    sessions: safeSessions.length,
    questionsGenerated: sumNumbers(
      safeSessions.map((session) =>
        Array.isArray(session?.questions) &&
        (!start || (new Date(session.createdAt) >= start && new Date(session.createdAt) <= end))
          ? session.questions.length
          : 0,
      ),
    ),
  };
};

const buildRecommendationSnapshot = (recommendations = [], weeklyReportSignal = {}) => {
  const safeRecommendations = Array.isArray(recommendations) ? recommendations : [];
  const categoryCounts = safeRecommendations.reduce((accumulator, recommendation) => {
    const key = String(recommendation?.category || 'General').trim() || 'General';
    accumulator[key] = (accumulator[key] || 0) + 1;
    return accumulator;
  }, {});

  return {
    total: safeRecommendations.length,
    highPriority: safeRecommendations.filter(
      (recommendation) =>
        String(recommendation?.priorityType || recommendation?.priority || '').toLowerCase() ===
        'high',
    ).length,
    categories: Object.entries(categoryCounts)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 4)
      .map(([category]) => category),
    titles: safeRecommendations
      .slice(0, 4)
      .map((recommendation) => String(recommendation?.title || '').trim())
      .filter(Boolean),
    completedRecommendations: weeklyReportSignal?.completedRecommendations,
    missedRecommendations: weeklyReportSignal?.missedRecommendations,
  };
};

const buildPortfolioSnapshot = (profile, portfolioSignal = {}) => ({
  isPublic: Boolean(profile?.isPublic),
  completenessScore: clamp(portfolioSignal.completenessScore || 0),
  listedProjects: Number(portfolioSignal.listedProjects || 0),
  liveLinks: Number(portfolioSignal.liveLinks || 0),
  githubLinks: Number(portfolioSignal.githubLinks || 0),
  projectPresentationQuality: clamp(portfolioSignal.projectPresentationQuality || 0),
});

const buildIntegrationSnapshot = (connections = [], integrationSignal = {}) => {
  const safeConnections = Array.isArray(connections) ? connections : [];
  return {
    connectedProviders: safeConnections
      .filter((connection) => connection?.status === 'connected')
      .map((connection) => connection.provider),
    providerCount: safeConnections.filter((connection) => connection?.status === 'connected')
      .length,
    integrationScore: clamp(integrationSignal.integrationScore || 0),
    strongestProof: toCleanStrings(integrationSignal.strongestProof || [], 4),
    weakProof: toCleanStrings(integrationSignal.weakProof || [], 4),
  };
};

const buildLearningSnapshot = (courseProgress = [], weekStartDate, weekEndDate) => {
  const records = Array.isArray(courseProgress) ? courseProgress : [];
  const inWindow = (value) => {
    if (!value) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date >= weekStartDate && date <= weekEndDate;
  };
  return {
    totalTracked: records.length,
    savedCount: records.filter((item) => item?.status === 'saved').length,
    inProgressCount: records.filter((item) => item?.status === 'in_progress').length,
    completedCount: records.filter((item) => item?.status === 'completed').length,
    completedThisWeek: records.filter(
      (item) => item?.status === 'completed' && inWindow(item.completedAt || item.updatedAt),
    ).length,
    activeThisWeek: records.filter((item) => inWindow(item?.updatedAt || item?.createdAt)).length,
    progressSource: 'user-entered',
    completionSource: 'self-reported',
    updatedAt: records[0]?.updatedAt || records[0]?.createdAt || null,
  };
};

const buildWeeklySignalFromReports = (reports = []) => {
  const safeReports = Array.isArray(reports) ? reports.filter(Boolean) : [];
  const latest = safeReports[0];
  const previous = safeReports[1];

  if (!latest || latest.meta?.evidence?.scoreAvailable === false) {
    return {
      present: false,
      weeklyProgressScore: 0,
      status: 'No weekly report',
      completedRecommendations: null,
      missedRecommendations: null,
      skillsImprovedThisWeek: [],
      repeatedWeakAreas: [],
      trendDelta: 0,
      updatedAt: null,
    };
  }

  return {
    present: true,
    weeklyProgressScore: clamp(latest.score || 0),
    status:
      clamp(latest.score || 0) >= 75
        ? 'Strong'
        : clamp(latest.score || 0) >= 50
          ? 'Improving'
          : 'Needs Focus',
    completedRecommendations: null,
    missedRecommendations: null,
    skillsImprovedThisWeek: toCleanStrings(
      latest.meta?.skillFocus || latest.topAchievements || [],
      6,
    ),
    repeatedWeakAreas: toCleanStrings(
      safeReports.flatMap((report) => [report.biggestRiskArea, ...(report.recommendations || [])]),
      5,
    ),
    trendDelta: toNumber(
      latest?.meta?.comparisons?.scoreDelta ?? toNumber(latest.score) - toNumber(previous?.score),
    ),
    updatedAt: latest.weekEndDate || latest.updatedAt || null,
  };
};

const loadDefaultResumeAnalysis = (userId, user) =>
  developerContext.resolveResumeAnalysis(userId, user, {
    User,
    ResumeAnalysis,
    select:
      'atsScore keywordDensity formatScore contentQuality keyAchievements analyzedAt updatedAt createdAt fileId fileName',
  });

const toSourceFreshness = (lastAnalyzedAt) => {
  if (!lastAnalyzedAt) return 'unavailable';
  const timestamp = new Date(lastAnalyzedAt).getTime();
  if (!Number.isFinite(timestamp)) return 'unavailable';
  return Date.now() - timestamp <= SOURCE_STALE_MS ? 'fresh' : 'stale';
};

const buildDataSourcesUsed = ({
  analysis,
  resumeAnalysis,
  skillGraph,
  recommendations,
  currentSprint,
  currentInterviewSessions,
  latestInterviewSession,
  publicProfile,
  integrationConnections,
  courseProgress = [],
  developerSignals,
}) => {
  const portfolioSignal = developerSignals?.portfolioSignal || {};
  const integrationSignal = developerSignals?.integrationSignal || {};
  const sprintSignal = developerSignals?.careerSprintSignal || {};
  const learningRecords = Array.isArray(courseProgress) ? courseProgress : [];

  const sources = {
    github: {
      connected: Boolean(analysis),
      lastAnalyzedAt: analysis?.updatedAt || analysis?.createdAt || null,
      status: analysis ? 'Connected' : 'Unavailable',
    },
    resume: {
      analyzed: Boolean(resumeAnalysis),
      lastAnalyzedAt:
        resumeAnalysis?.analyzedAt ||
        resumeAnalysis?.updatedAt ||
        resumeAnalysis?.createdAt ||
        null,
      status: resumeAnalysis ? 'Analyzed' : 'Unavailable',
    },
    skillGap: {
      analyzed: Boolean(skillGraph || developerSignals?.skillGapSignals?.present),
      lastAnalyzedAt:
        skillGraph?.updatedAt ||
        skillGraph?.createdAt ||
        developerSignals?.skillGapSignals?.updatedAt ||
        null,
      status: skillGraph || developerSignals?.skillGapSignals?.present ? 'Analyzed' : 'Unavailable',
    },
    recommendations: {
      available: recommendations.length > 0,
      lastAnalyzedAt: recommendations[0]?.createdAt || null,
      status: recommendations.length ? `${recommendations.length} active` : 'Unavailable',
    },
    careerSprint: {
      connected: Boolean(currentSprint),
      lastAnalyzedAt:
        currentSprint?.updatedAt || currentSprint?.createdAt || sprintSignal?.updatedAt || null,
      status: currentSprint ? String(sprintSignal?.status || 'Active') : 'Unavailable',
    },
    interviewPrep: {
      analyzed: Boolean(latestInterviewSession),
      lastAnalyzedAt:
        latestInterviewSession?.updatedAt || latestInterviewSession?.createdAt || null,
      status: currentInterviewSessions.length
        ? `${currentInterviewSessions.length} sessions`
        : latestInterviewSession
          ? 'No activity this week'
          : 'No saved sessions',
    },
    learning: {
      available: learningRecords.length > 0,
      lastAnalyzedAt: learningRecords[0]?.updatedAt || learningRecords[0]?.createdAt || null,
      status: learningRecords.length
        ? `${learningRecords.length} tracked (self-reported)`
        : 'No tracked learning',
    },
    portfolio: {
      connected: Boolean(publicProfile || portfolioSignal?.present),
      lastAnalyzedAt: publicProfile?.updatedAt || portfolioSignal?.updatedAt || null,
      status: publicProfile ? (publicProfile.isPublic ? 'Public' : 'Draft') : 'Unavailable',
    },
    integrations: {
      connected: integrationConnections.some((connection) => connection?.status === 'connected'),
      lastAnalyzedAt:
        integrationConnections[0]?.lastSyncedAt ||
        integrationConnections[0]?.updatedAt ||
        integrationSignal?.updatedAt ||
        null,
      status: integrationConnections.some((connection) => connection?.status === 'connected')
        ? `${integrationConnections.filter((connection) => connection?.status === 'connected').length} connected`
        : 'Unavailable',
    },
  };

  // Attach freshness to each source
  Object.keys(sources).forEach((key) => {
    sources[key].freshness = toSourceFreshness(sources[key].lastAnalyzedAt);
    if (!sources[key].connected && !sources[key].analyzed && !sources[key].available)
      sources[key].status =
        key === 'learning'
          ? 'No tracked learning'
          : key === 'interviewPrep'
            ? 'No saved sessions'
            : 'No saved evidence';
  });

  return sources;
};

const buildSourceFreshnessWarning = (dataSourcesUsed) => {
  const staleSources = [];
  const criticalSources = ['github', 'resume', 'skillGap'];

  criticalSources.forEach((key) => {
    const source = dataSourcesUsed[key];
    const present = source && (source.connected || source.analyzed);
    if (present && source.freshness === 'stale') {
      staleSources.push(key);
    }
  });

  if (staleSources.length === 0) return null;

  const labels = {
    github: 'GitHub analysis',
    resume: 'Resume analysis',
    skillGap: 'Skill gap analysis',
  };
  const staleLabels = staleSources.map((key) => labels[key] || key);

  return {
    detection: true,
    staleSources: staleLabels,
    message: `${staleLabels.join(', ')} data is over 7 days old. Analysis refresh is recommended before trusting this report's insights.`,
    severity: staleSources.length >= 2 ? 'high' : 'medium',
    recommendation:
      'Run a fresh analysis from the Dashboard to update your GitHub, resume, and skill gap data before generating the next weekly report.',
  };
};

const buildBasePreviousSnapshot = ({ previousSprint, previousInterview }) => ({
  activity: {
    repositoriesTracked: 0,
    activeRepositories: 0,
    commits: 0,
    weeklyCommitSignal: 0,
    stars: 0,
    forks: 0,
  },
  skills: {
    focus: [],
    strong: [],
    missing: [],
    currentSkillCount: 0,
    missingSkillCount: 0,
    averageProficiency: 0,
    coverageScore: 0,
  },
  github: {
    score: 0,
    repos: 0,
    stars: 0,
    forks: 0,
    followers: 0,
    contributionCount: 0,
  },
  resume: {
    score: 0,
    atsScore: 0,
    keywordDensity: 0,
    formatScore: 0,
    contentQuality: 0,
    achievementsCount: 0,
  },
  sprint: previousSprint,
  interview: previousInterview,
  score: {
    overall: 0,
    readiness: 0,
  },
});

const buildSnapshotFromReport = (report) => {
  if (!report) return null;

  if (report.meta?.snapshot && typeof report.meta.snapshot === 'object') {
    return report.meta.snapshot;
  }

  return {
    activity: {
      ...report.meta?.activity,
    },
    skills: {
      focus: toCleanStrings(report.meta?.skillFocus || [], 6),
    },
    github: {
      score: toNumber(report.meta?.githubScore),
    },
    resume: {
      score: toNumber(report.meta?.resumeScore),
    },
    sprint: {
      ...report.meta?.sprint,
    },
    interview: {
      ...report.meta?.interview,
    },
    score: {
      overall: toNumber(report.score),
      readiness: toNumber(report.score),
    },
  };
};

const mergeSnapshots = (base, override = {}) => ({
  ...base,
  ...override,
  activity: { ...base.activity, ...override.activity },
  skills: { ...base.skills, ...override.skills },
  github: { ...base.github, ...override.github },
  resume: { ...base.resume, ...override.resume },
  sprint: { ...base.sprint, ...override.sprint },
  interview: { ...base.interview, ...override.interview },
  score: { ...base.score, ...override.score },
});

const computeOverallScore = ({
  githubScore,
  resumeScore,
  sprintCompletionRate,
  interviewSignal,
  skillCoverage,
}) => {
  return clampPercent(
    githubScore * 0.3 +
      resumeScore * 0.25 +
      sprintCompletionRate * 0.2 +
      interviewSignal * 0.15 +
      skillCoverage * 0.1,
  );
};

const buildComparisons = ({ current, previous }) => ({
  scoreDelta: toNumber(current?.score?.overall) - toNumber(previous?.score?.overall),
  readinessDelta: toNumber(current?.score?.readiness) - toNumber(previous?.score?.readiness),
  githubDelta: toNumber(current?.github?.score) - toNumber(previous?.github?.score),
  resumeDelta: toNumber(current?.resume?.score) - toNumber(previous?.resume?.score),
  sprintCompletionDelta:
    toNumber(current?.sprint?.completionRate) - toNumber(previous?.sprint?.completionRate),
  tasksCompletedDelta:
    toNumber(current?.sprint?.tasksCompleted) - toNumber(previous?.sprint?.tasksCompleted),
  interviewSessionsDelta:
    toNumber(current?.interview?.sessions) - toNumber(previous?.interview?.sessions),
  interviewQuestionsDelta:
    toNumber(current?.interview?.questionsGenerated) -
    toNumber(previous?.interview?.questionsGenerated),
  activityCommitsDelta:
    toNumber(current?.activity?.weeklyCommitSignal) -
    toNumber(previous?.activity?.weeklyCommitSignal || previous?.activity?.commits),
  activeReposDelta:
    toNumber(current?.activity?.activeRepositories) -
    toNumber(previous?.activity?.activeRepositories),
  missingSkillsDelta:
    toNumber(current?.skills?.missingSkillCount) - toNumber(previous?.skills?.missingSkillCount),
  coverageDelta:
    toNumber(current?.skills?.coverageScore) - toNumber(previous?.skills?.coverageScore),
});

const buildTopAchievements = ({ userData, previousData, comparisons }) => {
  const achievements = [];

  if (comparisons.githubDelta > 0) {
    achievements.push({
      impact: Math.abs(comparisons.githubDelta) + 25,
      text: `GitHub score improved from ${clampPercent(toNumber(previousData?.github?.score))}% to ${clampPercent(userData.github.score)}% (${signed(comparisons.githubDelta)}), with ${userData.activity.activeRepositories} active repositories this week.`,
    });
  }

  if (userData.sprint.tasksCompleted > 0) {
    achievements.push({
      impact: userData.sprint.tasksCompleted * 4 + Math.max(0, comparisons.sprintCompletionDelta),
      text: `Completed ${userData.sprint.tasksCompleted}/${userData.sprint.tasksTotal} sprint tasks (${userData.sprint.completionRate}%), shifting execution by ${signed(comparisons.sprintCompletionDelta)} points week-over-week.`,
    });
  }

  if (userData.interview.sessions > 0 || userData.interview.questionsGenerated > 0) {
    achievements.push({
      impact: userData.interview.sessions * 8 + userData.interview.questionsGenerated,
      text: `Ran ${userData.interview.sessions} interview prep sessions and practiced ${userData.interview.questionsGenerated} questions, a delta of ${signed(comparisons.interviewQuestionsDelta)} questions vs last week.`,
    });
  }

  if (comparisons.resumeDelta > 0) {
    achievements.push({
      impact: Math.abs(comparisons.resumeDelta) + 18,
      text: `Resume score climbed from ${clampPercent(toNumber(previousData?.resume?.score))}% to ${clampPercent(userData.resume.score)}% (${signed(comparisons.resumeDelta)}), improving recruiter-facing quality signals.`,
    });
  }

  if (comparisons.coverageDelta > 0 || comparisons.missingSkillsDelta < 0) {
    achievements.push({
      impact: Math.abs(comparisons.coverageDelta) + Math.abs(comparisons.missingSkillsDelta * 2),
      text: `Skill coverage rose by ${signed(comparisons.coverageDelta)} points and missing skills moved by ${signed(comparisons.missingSkillsDelta)}, indicating better stack alignment.`,
    });
  }

  if (userData.activity.weeklyCommitSignal > 0) {
    achievements.push({
      impact: Math.min(20, userData.activity.weeklyCommitSignal),
      text: `Sustained coding momentum with a weekly activity signal of ${userData.activity.weeklyCommitSignal} and ${userData.activity.repositoriesTracked} tracked repositories.`,
    });
  }

  const unique = [];
  const sortedAchievements = achievements.slice().sort((a, b) => b.impact - a.impact);
  sortedAchievements.forEach((item) => {
    if (!unique.includes(item.text)) unique.push(item.text);
  });

  if (unique.length >= 3) return unique.slice(0, 3);

  const fallback = [
    `Overall score is ${userData.score.overall}% based on the saved source evidence.`,
    `GitHub and resume signals now stand at ${userData.github.score}% and ${userData.resume.score}% respectively.`,
    `Sprint completion is ${userData.sprint.completionRate}% with ${userData.sprint.tasksCompleted} completed tasks.`,
  ];

  return [...unique, ...fallback.filter((item) => !unique.includes(item))].slice(0, 3);
};

const determineBiggestRiskArea = ({ userData, comparisons }) => {
  const risks = [];

  if (userData.sprint.completionRate < 50) {
    risks.push({
      severity: 90,
      message: `Sprint consistency risk: only ${userData.sprint.tasksCompleted}/${userData.sprint.tasksTotal} tasks completed (${userData.sprint.completionRate}%), which can reduce delivery credibility.`,
    });
  }

  if (userData.interview.sessions === 0) {
    risks.push({
      severity: 85,
      message:
        'Interview readiness risk: no interview sessions were logged this week, reducing short-term interview confidence.',
    });
  }

  if (comparisons.githubDelta < 0) {
    risks.push({
      severity: 75,
      message: `GitHub momentum risk: activity score dropped by ${Math.abs(Math.round(comparisons.githubDelta))} points from last week.`,
    });
  }

  if (comparisons.resumeDelta < 0) {
    risks.push({
      severity: 72,
      message: `Resume quality risk: resume score decreased by ${Math.abs(Math.round(comparisons.resumeDelta))} points, which can hurt shortlist probability.`,
    });
  }

  if (userData.skills.missingSkillCount >= 6) {
    risks.push({
      severity: 70,
      message: `${userData.skills.missingSkillCount} missing skills are still open, creating a stack-fit risk for current target roles.`,
    });
  }

  if (!risks.length) {
    return 'No critical risk flagged this week. Maintain consistency to protect momentum.';
  }

  risks.sort((a, b) => b.severity - a.severity);
  return risks[0].message;
};

const predictHiringReadinessNextWeek = ({ userData, comparisons }) => {
  const positiveMomentum =
    Math.max(0, comparisons.githubDelta) * 0.35 +
    Math.max(0, comparisons.resumeDelta) * 0.3 +
    Math.max(0, comparisons.sprintCompletionDelta) * 0.2 +
    Math.max(0, comparisons.interviewQuestionsDelta) * 0.12 +
    Math.max(0, comparisons.coverageDelta) * 0.15;

  let riskPenalty = 0;
  if (userData.sprint.completionRate < 50) riskPenalty += 6;
  if (userData.interview.sessions === 0) riskPenalty += 5;
  if (userData.skills.missingSkillCount >= 6) riskPenalty += 4;
  if (comparisons.githubDelta < 0) riskPenalty += 3;
  if (comparisons.resumeDelta < 0) riskPenalty += 3;

  const projected = clampPercent(userData.score.readiness + positiveMomentum - riskPenalty);
  const reason = `Projected from readiness ${userData.score.readiness}%, adjusted by momentum (+${Math.round(positiveMomentum)}) and risk penalty (-${riskPenalty}) based on this week's execution pattern.`;

  return { score: projected, reason };
};

const transformIntoAIInput = ({
  user,
  weekStartDate,
  weekEndDate,
  userData,
  previousData,
  comparisons,
  topAchievements,
  biggestRiskArea,
  predictedHiringReadiness,
  dataSourcesUsed,
  signalsUsedSummary,
}) => {
  return {
    reportingPeriod: {
      weekStart: weekStartDate.toISOString(),
      weekEnd: weekEndDate.toISOString(),
    },
    profile: {
      name: user?.name || 'Developer',
      careerStack: developerContext.resolveCareerStack(user) || 'Full Stack',
      experienceLevel: developerContext.resolveExperienceLevel(user) || 'Student',
    },
    current: userData,
    previous: previousData,
    deltas: comparisons,
    deterministicSignals: {
      topAchievements,
      biggestRiskArea,
      predictedHiringReadiness,
    },
    dataSourcesUsed,
    signalsUsedSummary,
    outputRequirements: [
      'Compare past vs present with concrete numbers.',
      'Use quantified language in every section.',
      'Stay personalized to the user data only.',
      'Top achievements must contain exactly three bullets.',
      'Include one clear biggest risk area.',
      'Predict next-week hiring readiness as a number and reason.',
      'Use AI only to summarize deterministic inputs and never invent source data.',
    ],
  };
};

const normalizeReadiness = (input, fallback) => {
  const fallbackScore = clampPercent(fallback?.score || 0);
  const fallbackReason = String(fallback?.reason || '').trim();

  if (input && typeof input === 'object') {
    return {
      score: clampPercent(input.score ?? input.value ?? fallbackScore),
      reason: String(input.reason || input.summary || fallbackReason).trim() || fallbackReason,
    };
  }

  if (Number.isFinite(Number(input))) {
    return {
      score: clampPercent(input),
      reason: fallbackReason,
    };
  }

  return {
    score: fallbackScore,
    reason: fallbackReason,
  };
};

const normalizeReport = (result, fallback) => {
  const safeResult = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
  const cleanNarratives = (values, limit, maxLength = 500) =>
    toCleanStrings(values, limit).map((value) => value.slice(0, maxLength));
  const progressSummary = String(safeResult.progressSummary || fallback.progressSummary || '')
    .trim()
    .slice(0, 1200);
  const insights = cleanNarratives(safeResult.insights, 4);
  const recommendations = cleanNarratives(safeResult.recommendations, 4);
  const achievements = cleanNarratives(safeResult.topAchievements, 3);

  const mergedInsights = insights.length ? insights : toCleanStrings(fallback.insights, 4);
  const mergedRecommendations = recommendations.length
    ? recommendations
    : toCleanStrings(fallback.recommendations, 4);
  const mergedAchievements = achievements.length
    ? achievements
    : toCleanStrings(fallback.topAchievements, 3);

  return {
    progressSummary: progressSummary || fallback.progressSummary,
    insights: mergedInsights,
    recommendations: mergedRecommendations,
    topAchievements: mergedAchievements,
    biggestRiskArea: fallback.biggestRiskArea,
    predictedHiringReadiness: normalizeReadiness(
      fallback.predictedHiringReadiness,
      fallback.predictedHiringReadiness,
    ),
  };
};

const generateWeeklyReportCore = async (userId, options = {}) => {
  const { forceRefresh = false } = options;

  const user = await User.findById(userId)
    .select(
      'name email githubUsername activeGithubUsername careerStack experienceLevel activeCareerStack activeExperienceLevel defaultResumeFileId notifications activeResumeFileId organizationId',
    )
    .lean();
  if (!user) return null;

  const weekStartDate = options.weekStartDate || startOfWeek();
  const weekEndDate = endOfWeek(weekStartDate);
  const previousWeek = previousWeekRange(weekStartDate);
  const saved = await WeeklyReport.findOne({ userId, weekStartDate, weekEndDate }).lean();
  if (options.targetId && String(saved?._id) !== options.targetId)
    throw Object.assign(Error('The current report changed. Reload before refreshing.'), {
      status: 409,
    });
  if (options.expectedHash && saved?.meta?.reportHash !== options.expectedHash)
    throw Object.assign(Error('The saved report changed. Reload before refreshing.'), {
      status: 409,
    });
  if (saved && !forceRefresh) {
    smartSkippedReports.add(saved);
    return saved;
  }

  const [analysis, resumeAnalysis, skillGraph, repositories] = await Promise.all([
    Analysis.findOne({ userId })
      .sort({ updatedAt: -1 })
      .select(
        'githubScore readinessScore githubStats githubSignals languageDistribution contributionActivity updatedAt createdAt',
      )
      .lean(),
    loadDefaultResumeAnalysis(userId, user),
    SkillGraph.findOne({ userId })
      .sort({ updatedAt: -1 })
      .select('weeklyRoadmap nodes updatedAt createdAt')
      .lean(),
    Repository.find({ ownerId: userId })
      .sort({ repoName: 1, _id: 1 })
      .select('repoName language stars forks commits lastUpdated')
      .lean(),
  ]);

  const [
    existingReport,
    recentReports,
    currentSprint,
    previousSprint,
    currentInterviewSessions,
    previousInterviewSessions,
    latestInterviewSession,
    recommendations,
    publicProfile,
    integrationConnections,
    courseProgressRecords,
    developerSignals,
  ] = await Promise.all([
    Promise.resolve(saved),
    WeeklyReport.find({ userId, weekEndDate: { $lt: weekStartDate } })
      .sort({ weekEndDate: -1 })
      .limit(4)
      .select(
        'score topAchievements biggestRiskArea recommendations weekStartDate weekEndDate updatedAt meta',
      )
      .lean(),
    CareerSprint.findOne({
      userId,
      weekStartDate: { $lte: weekEndDate },
      weekEndDate: { $gte: weekStartDate },
    })
      .sort({ updatedAt: -1 })
      .select('tasks weeklyGoal streak updatedAt createdAt')
      .lean(),
    CareerSprint.findOne({
      userId,
      weekStartDate: { $lte: previousWeek.end },
      weekEndDate: { $gte: previousWeek.start },
    })
      .sort({ updatedAt: -1 })
      .select('tasks weeklyGoal streak updatedAt createdAt')
      .lean(),
    InterviewPrepSession.find({
      userId,
      $or: [
        { createdAt: { $gte: weekStartDate, $lte: weekEndDate } },
        { updatedAt: { $gte: weekStartDate, $lte: weekEndDate } },
      ],
    })
      .sort({ updatedAt: -1, _id: -1 })
      .select('questions progress status completedAt updatedAt createdAt')
      .lean(),
    InterviewPrepSession.find({
      userId,
      $or: [
        { createdAt: { $gte: previousWeek.start, $lte: previousWeek.end } },
        { updatedAt: { $gte: previousWeek.start, $lte: previousWeek.end } },
      ],
    })
      .select('questions progress status completedAt updatedAt createdAt')
      .lean(),
    InterviewPrepSession.findOne({ userId })
      .sort({ updatedAt: -1, _id: -1 })
      .select('_id createdAt updatedAt')
      .lean(),
    Recommendation.find({ userId })
      .sort({ createdAt: -1 })
      .limit(8)
      .select('title priority priorityType category createdAt')
      .lean(),
    PublicProfile.findOne({ userId }).select('isPublic updatedAt projects skills').lean(),
    IntegrationConnection.find({ userId })
      .sort({ lastSyncedAt: -1, updatedAt: -1 })
      .select('provider status lastSyncedAt updatedAt')
      .lean(),
    UserCourseProgress.find({ userId }).sort({ updatedAt: -1, _id: -1 }).lean(),
    getDeveloperSignals(userId, {
      githubSource: { analysis, repositories },
      resumeAnalysis,
    }),
  ]);

  const previousReport =
    recentReports.find((report) =>
      require('./weeklyReportEvidence').adjacent(report, previousWeek),
    ) || null;
  const previousWeeklyReports = recentReports.filter(
    (report) => new Date(report.weekEndDate) < weekStartDate,
  );
  const previousWeeklySignal = buildWeeklySignalFromReports(previousWeeklyReports);
  const reportDeveloperSignals = {
    ...developerSignals,
    weeklyReportSignal: previousWeeklySignal,
    weeklyReportSignals: previousWeeklySignal,
  };

  const githubScore = clampPercent(toNumber(analysis?.githubScore));
  const resumeScore = computeResumeScore(resumeAnalysis);
  const skillSignals = extractSkillSignals(skillGraph);
  const skillFocus = getSkillFocus(skillGraph);
  const weeklySignal = previousWeeklySignal;
  const careerSprintSignal = reportDeveloperSignals?.careerSprintSignal || {};
  const portfolioSignal = reportDeveloperSignals?.portfolioSignal || {};
  const integrationSignal = reportDeveloperSignals?.integrationSignal || {};
  const activitySnapshot = buildActivitySnapshot(repositories, weekStartDate, weekEndDate);
  const sprintSnapshot = buildSprintSnapshot(currentSprint);
  const previousSprintSnapshot = buildSprintSnapshot(previousSprint);
  const interviewSnapshot = buildInterviewSnapshot(
    currentInterviewSessions,
    weekStartDate,
    weekEndDate,
  );
  const previousInterviewSnapshot = buildInterviewSnapshot(
    previousInterviewSessions,
    previousWeek.start,
    previousWeek.end,
  );
  const recommendationSnapshot = buildRecommendationSnapshot(recommendations, weeklySignal);
  const portfolioSnapshot = buildPortfolioSnapshot(publicProfile, portfolioSignal);
  const integrationSnapshot = buildIntegrationSnapshot(integrationConnections, integrationSignal);
  const learningSnapshot = buildLearningSnapshot(courseProgressRecords, weekStartDate, weekEndDate);

  const interviewSignal = clampPercent(
    interviewSnapshot.sessions * 20 + interviewSnapshot.questionsGenerated * 3,
  );
  const score = computeOverallScore({
    githubScore,
    resumeScore,
    sprintCompletionRate: sprintSnapshot.completionRate,
    interviewSignal,
    skillCoverage: skillSignals.coverageScore,
  });

  const readiness = clampPercent(
    require('./weeklyReportEvidence').finite(analysis?.readinessScore)
      ? analysis.readinessScore
      : score,
  );

  const contributionCount = sumNumbers(
    (analysis?.contributionActivity || []).map((entry) => entry.count),
  );

  const userData = {
    activity: activitySnapshot,
    skills: {
      focus: skillFocus,
      strong: skillSignals.strong,
      missing: skillSignals.missing,
      currentSkillCount: skillSignals.currentSkillCount,
      missingSkillCount: skillSignals.missingSkillCount,
      averageProficiency: skillSignals.averageProficiency,
      coverageScore: skillSignals.coverageScore,
    },
    github: {
      score: githubScore,
      repos: toNumber(analysis?.githubStats?.repos),
      stars: toNumber(analysis?.githubStats?.stars),
      forks: toNumber(analysis?.githubStats?.forks),
      followers: toNumber(analysis?.githubStats?.followers),
      contributionCount,
    },
    resume: {
      score: resumeScore,
      atsScore: clampPercent(toNumber(resumeAnalysis?.atsScore)),
      keywordDensity: clampPercent(toNumber(resumeAnalysis?.keywordDensity)),
      formatScore: clampPercent(toNumber(resumeAnalysis?.formatScore)),
      contentQuality: clampPercent(toNumber(resumeAnalysis?.contentQuality)),
      achievementsCount: toCleanStrings(resumeAnalysis?.keyAchievements, 10).length,
    },
    sprint: sprintSnapshot,
    interview: interviewSnapshot,
    learning: learningSnapshot,
    recommendations: recommendationSnapshot,
    portfolio: portfolioSnapshot,
    integrations: integrationSnapshot,
    jobsDemand: {
      sampledJobs: Number(reportDeveloperSignals?.jobsDemandSignal?.sampledJobs || 0),
      topSkills: Array.isArray(reportDeveloperSignals?.jobsDemandSignal?.topSkills)
        ? reportDeveloperSignals.jobsDemandSignal.topSkills.slice(0, 10)
        : [],
    },
    weeklySignals: {
      progressScore: clamp(weeklySignal.weeklyProgressScore || 0),
      trendDelta: toNumber(weeklySignal.trendDelta),
      skillsImprovedThisWeek: toCleanStrings(weeklySignal.skillsImprovedThisWeek || [], 5),
      repeatedWeakAreas: toCleanStrings(weeklySignal.repeatedWeakAreas || [], 5),
      recommendationCompletion: {
        completed: weeklySignal.completedRecommendations,
        missed: weeklySignal.missedRecommendations,
      },
    },
    consistency: {
      sprintConsistencyScore: clamp(
        careerSprintSignal.consistencyScore || sprintSnapshot.completionRate,
      ),
      streak: toNumber(careerSprintSignal.streak || sprintSnapshot.streak),
      activeLearningFocus: String(careerSprintSignal.activeLearningFocus || '').trim(),
    },
    score: {
      overall: score,
      readiness,
    },
  };

  const previousBase = buildBasePreviousSnapshot({
    previousSprint: previousSprintSnapshot,
    previousInterview: previousInterviewSnapshot,
  });

  const previousFromReport = buildSnapshotFromReport(previousReport);
  const previousData = mergeSnapshots(previousBase, previousFromReport || {});

  if (!require('./weeklyReportEvidence').finite(previousData.score.overall) && previousReport) {
    previousData.score.overall = toNumber(previousReport.score);
  }
  if (!require('./weeklyReportEvidence').finite(previousData.score.readiness)) {
    previousData.score.readiness = toNumber(previousData.score.overall);
  }

  const evidence = require('./weeklyReportEvidence').assess({
    analysis,
    resume: resumeAnalysis,
    graph: skillGraph,
    sprint: currentSprint,
    interviewPresent: Boolean(latestInterviewSession),
    scores: {
      github: githubScore,
      resume: resumeScore,
      sprint: sprintSnapshot.completionRate,
      interview: interviewSignal,
      skillCoverage: skillSignals.coverageScore,
    },
  });
  evidence.measuredScore = evidence.scoreAvailable ? score : null;
  const comparison = {
    available: Boolean(
      previousReport && previousReport.meta?.evidence?.scoreAvailable && evidence.scoreAvailable,
    ),
    baselineReportId: previousReport ? String(previousReport._id) : null,
    baselineWeekStartDate: previousReport?.weekStartDate || null,
    reason: !previousReport
      ? 'No saved report for the immediately preceding week.'
      : 'Comparison requires complete evidence in both adjacent weeks.',
  };
  if (comparison.available)
    comparison.reason = 'Compared with the immediately preceding saved week.';
  const comparisons = buildComparisons({ current: userData, previous: previousData });

  if (!comparison.available) {
    for (const key of [
      'scoreDelta',
      'readinessDelta',
      'githubDelta',
      'resumeDelta',
      'coverageDelta',
      'missingSkillsDelta',
      'sprintCompletionDelta',
      'tasksCompletedDelta',
      'interviewSessionsDelta',
      'interviewQuestionsDelta',
      'activityCommitsDelta',
      'activeReposDelta',
    ])
      comparisons[key] = 0;
  }
  const topAchievements = buildTopAchievements({ userData, previousData, comparisons });
  const biggestRiskArea = determineBiggestRiskArea({ userData, comparisons });
  const predictedHiringReadiness = predictHiringReadinessNextWeek({ userData, comparisons });
  const dataSourcesUsed = buildDataSourcesUsed({
    analysis,
    resumeAnalysis,
    skillGraph,
    recommendations,
    currentSprint,
    currentInterviewSessions,
    latestInterviewSession,
    publicProfile,
    integrationConnections,
    courseProgress: courseProgressRecords,
    developerSignals: reportDeveloperSignals,
  });
  const signalsUsedSummary = buildSignalsUsedSummary({
    username: developerContext.resolveGithubUsername(user) || (analysis ? 'github-connected' : ''),
    resumeInsights: {
      analyzed: Boolean(resumeAnalysis),
      analysisId: resumeAnalysis?._id ? String(resumeAnalysis._id) : '',
      fileName: resumeAnalysis?.fileName || '',
      lastAnalyzedAt:
        resumeAnalysis?.analyzedAt ||
        resumeAnalysis?.updatedAt ||
        resumeAnalysis?.createdAt ||
        null,
      skills: reportDeveloperSignals?.resumeSignals?.skills || [],
      atsScore: userData.resume.atsScore,
      experienceLevel: developerContext.resolveExperienceLevel(user) || '',
    },
    githubInsights: {
      repoCount: userData.github.repos,
      developerLevel:
        userData.github.score >= 75 ? 'Strong' : userData.github.score >= 50 ? 'Growing' : 'Early',
    },
    signals: reportDeveloperSignals,
  });

  const aiInput = transformIntoAIInput({
    user,
    weekStartDate,
    weekEndDate,
    userData,
    previousData,
    comparisons,
    topAchievements,
    biggestRiskArea,
    predictedHiringReadiness,
    dataSourcesUsed,
    signalsUsedSummary,
  });

  const signalHash = buildStableHash({
    version: WEEKLY_REPORT_VERSION,
    userId: String(userId),
    weekStartDate: weekStartDate.toISOString(),
    weekEndDate: weekEndDate.toISOString(),
    current: userData,
    previous: previousData,
    deltas: comparisons,
    dataSourcesUsed: Object.fromEntries(
      Object.entries(dataSourcesUsed).map(([key, { freshness, ...source }]) => [key, source]),
    ),
  });

  if (existingReport?.meta?.signalHash === signalHash) {
    smartSkippedReports.add(existingReport);
    return existingReport;
  }

  const prompt = getWeeklyReportPrompt({
    name: user.name,
    careerStack: developerContext.resolveCareerStack(user) || 'Full Stack',
    experienceLevel: developerContext.resolveExperienceLevel(user) || 'Student',
    aiInput,
  });

  const fallback = {
    progressSummary: comparison.available
      ? `Your overall score moved from ${clampPercent(previousData.score.overall)}% to ${userData.score.overall}% (${signed(comparisons.scoreDelta)}). GitHub is ${userData.github.score}% (${signed(comparisons.githubDelta)}), resume is ${userData.resume.score}% (${signed(comparisons.resumeDelta)}), and sprint completion is ${userData.sprint.completionRate}% with ${userData.sprint.tasksCompleted}/${userData.sprint.tasksTotal} tasks done.`
      : `This report establishes a saved baseline of ${userData.score.overall}%. GitHub is ${userData.github.score}% and resume is ${userData.resume.score}%. Future saved weeks will provide score comparisons.`,
    insights: [
      `GitHub momentum is ${userData.github.score}% with ${userData.activity.activeRepositories} active repositories and a commit signal of ${userData.activity.weeklyCommitSignal}.`,
      `Resume quality is ${userData.resume.score}% with ATS ${userData.resume.atsScore}% and content quality ${userData.resume.contentQuality}%.`,
      `Sprint completion changed by ${signed(comparisons.sprintCompletionDelta)} to ${userData.sprint.completionRate}%, indicating ${userData.sprint.completionRate >= 70 ? 'strong' : 'inconsistent'} execution cadence.`,
      `Interview prep logged ${userData.interview.sessions} sessions and ${userData.interview.questionsGenerated} questions (${signed(comparisons.interviewQuestionsDelta)} vs last period), while portfolio completeness is ${userData.portfolio.completenessScore}% and integrations score is ${userData.integrations.integrationScore}%.`,
    ],
    recommendations: [
      `Increase sprint completion to at least 70% by finishing ${Math.max(0, Math.ceil(0.7 * Math.max(1, userData.sprint.tasksTotal) - userData.sprint.tasksCompleted))} more tasks next week.`,
      `Run at least 2 interview sessions and solve 15+ questions to stabilize hiring readiness.`,
      `Prioritize one missing skill (${userData.skills.missing[0] || 'core stack skill'}) and ship one small project artifact around it.`,
      `Raise resume score by 5+ points by adding quantified outcomes from this week's work, and review ${userData.recommendations.titles[0] || 'your highest-priority recommendation'} for execution next week.`,
    ],
    topAchievements,
    biggestRiskArea,
    predictedHiringReadiness,
  };

  if (!evidence.scoreAvailable) {
    const missingInputs = Object.entries(evidence.inputs).filter(([, input]) => !input.available);
    const missing = missingInputs.map(([key]) => key);
    const evidenceActions = {
      github: 'Refresh saved GitHub analysis before interpreting weekly repository activity.',
      resume: 'Save or refresh resume analysis before measuring resume quality.',
      sprint: (input) =>
        input.reason === 'No tasks to assess'
          ? 'Add Career Sprint tasks before measuring weekly completion.'
          : 'Save a current Career Sprint before measuring weekly completion.',
      interview: 'Record Interview Prep activity for this reporting week before measuring it.',
      skillCoverage: 'Save a Skill Gap assessment before measuring skill coverage.',
    };
    fallback.progressSummary = `Overall score is not assessed because ${missing.join(', ')} evidence is missing. Missing evidence is not a measured zero.`;
    fallback.insights = Object.entries(evidence.inputs)
      .slice(0, 4)
      .map(
        ([key, input]) =>
          `${key}: ${input.available ? input.value + '/100 from saved evidence' : input.reason}.`,
      );
    fallback.topAchievements = [
      `Learning Hub: ${learningSnapshot.totalTracked} tracked courses; completion is self-reported.`,
      `Interview Prep: ${interviewSnapshot.sessions} sessions active in this reporting week.`,
      `Sprint: ${sprintSnapshot.tasksTotal ? sprintSnapshot.tasksCompleted + ' of ' + sprintSnapshot.tasksTotal + ' tasks complete' : 'no tasks to assess'}.`,
    ];
    fallback.biggestRiskArea = 'Complete missing evidence before interpreting an overall score.';
    fallback.recommendations = missingInputs.map(([key, input]) => {
      const action = evidenceActions[key];
      return typeof action === 'function' ? action(input) : action;
    });
    fallback.predictedHiringReadiness = {
      score: 0,
      reason: 'Not assessed: incomplete source evidence. This is not a hiring probability.',
    };
  }

  let aiResult = fallback;
  let narrativeSource = 'deterministic';
  let fallbackUsed = false;
  try {
    aiResult = await aiService.runAIAnalysis(
      prompt +
        '\nGrounded narrative: copy the progressSummary exactly and only reorder the supplied list entries. Never add or paraphrase facts.\n' +
        JSON.stringify(fallback),
      fallback,
      undefined,
      {
        feature: 'weekly-report',
        accountingScope: getAiUsageScope() || authorizedAiScope(user, 'worker'),
      },
    );
    const validAINarrative =
      aiResult !== fallback && require('./weeklyReportNarrative').isGrounded(aiResult, fallback);
    if (!validAINarrative) aiResult = fallback;
    narrativeSource = validAINarrative ? 'ai-enhanced' : 'deterministic';
    fallbackUsed = !validAINarrative;
  } catch {
    aiResult = fallback;
    fallbackUsed = true;
  }
  const normalized = normalizeReport(aiResult, fallback);

  const reportText = [
    normalized.progressSummary,
    '',
    'Top 3 Achievements:',
    ...normalized.topAchievements.map((achievement, index) => `${index + 1}. ${achievement}`),
    '',
    `Biggest Risk Area: ${normalized.biggestRiskArea}`,
    `Readiness indicator: ${evidence.scoreAvailable ? normalized.predictedHiringReadiness.score + '/100' : 'Not assessed'}`,
    `Reason: ${normalized.predictedHiringReadiness.reason}`,
    '',
    'Insights:',
    ...normalized.insights.map((insight) => `- ${insight}`),
    '',
    'Recommendations:',
    ...normalized.recommendations.map((recommendation) => `- ${recommendation}`),
  ].join('\n');

  const scoreBreakdown = {
    github: { label: 'GitHub', score: githubScore, weight: 30 },
    resume: { label: 'Resume', score: resumeScore, weight: 25 },
    sprint: { label: 'Sprint completion', score: sprintSnapshot.completionRate, weight: 20 },
    interview: { label: 'Interview prep', score: interviewSignal, weight: 15 },
    skillCoverage: { label: 'Skill coverage', score: skillSignals.coverageScore, weight: 10 },
  };

  const reportHash = buildStableHash({
    signalHash,
    score,
    normalized,
    reportText,
  });

  const payload = {
    userId,
    weekStartDate,
    weekEndDate,
    score,
    progressSummary: normalized.progressSummary,
    insights: normalized.insights,
    recommendations: normalized.recommendations,
    topAchievements: normalized.topAchievements,
    biggestRiskArea: normalized.biggestRiskArea,
    predictedHiringReadiness: normalized.predictedHiringReadiness,
    emailStatus: 'skipped',
    emailedAt: null,
    emailError: '',
    reportText,
    meta: {
      evidence,
      comparison,
      provenance: {
        assessedAt: new Date(),
        brand: APP_NAME,
        timezone:
          process.env.WEEKLY_REPORT_TIMEZONE ||
          require('@js-temporal/polyfill').Temporal.Now.timeZoneId(),
        activityBasis:
          'Repository commits are lifetime counters; weekly commit count is not available.',
        interviewBasis:
          'Sessions created or practiced during the week; generated questions counted only for sessions created in the week.',
      },
      githubScore,
      resumeScore,
      skillFocus,
      activity: activitySnapshot,
      sprint: sprintSnapshot,
      interview: interviewSnapshot,
      learning: learningSnapshot,
      comparisons,
      dataSourcesUsed,
      signalHash,
      reportHash,
      narrativeSource,
      usesAI: narrativeSource === 'ai-enhanced',
      deterministicScore: true,
      guaranteed: false,
      fallbackUsed,
      dataSourceFreshness: Object.fromEntries(
        Object.entries(dataSourcesUsed).map(([key, source]) => [key, source.freshness]),
      ),
      scoreBreakdown,
      sourceFreshness: buildSourceFreshnessWarning(dataSourcesUsed),
      snapshot: userData,
    },
  };

  const savedReport = await notificationPersistence.commit(
    userId,
    async (session) => {
      await options.fence?.(session);
      const current = await WeeklyReport.findOne({ userId, weekStartDate, weekEndDate })
        .session(session)
        .lean();
      const Revision = require('../models/weeklyReportRevision');
      if (current) {
        const contentHash = current.meta?.reportHash || buildStableHash(current);
        const snapshot = {
          ...current,
          meta: { ...current.meta, reportHash: contentHash, version: current.meta?.version || 1 },
        };
        await Revision.updateOne(
          { reportId: current._id, contentHash },
          { $setOnInsert: { userId, snapshot } },
          { upsert: true, session },
        );
      }
      payload.meta.version = Number(current?.meta?.version || (current ? 1 : 0)) + 1;
      const unresolved = ['processing', 'uncertain'].includes(current?.emailDelivery?.status);
      const deliveredSame =
        current?.meta?.reportHash === reportHash &&
        (current.emailStatus === 'sent' || current.emailDelivery?.status === 'sent');
      let delivery = unresolved
        ? {
            ...current.emailDelivery,
            pendingContentHash:
              current.emailDelivery.contentHash === reportHash ? undefined : reportHash,
          }
        : deliveredSame
          ? { ...current.emailDelivery, status: 'sent', contentHash: reportHash }
          : current?.emailDelivery?.contentHash === reportHash &&
              ['failed', 'retrying'].includes(current.emailDelivery.status)
            ? current.emailDelivery
            : {
                status: 'pending',
                history: current?.emailDelivery?.history || [],
                contentHash: reportHash,
                attempts: 0,
                nextAttemptAt: new Date(),
              };
      if (options.emailIntent === false && current)
        delivery = { ...current.emailDelivery, pendingContentHash: undefined };
      const report = await WeeklyReport.findOneAndUpdate(
        { userId, weekStartDate, weekEndDate },
        {
          $set: {
            ...payload,
            emailStatus:
              options.emailIntent === false && current
                ? current.emailStatus
                : deliveredSame
                  ? 'sent'
                  : payload.emailStatus,
            emailedAt:
              (deliveredSame || options.emailIntent === false) && current
                ? current.emailedAt
                : null,
            emailDelivery: delivery,
            emailError: unresolved
              ? 'Previous email delivery needs reconciliation. The latest report remains available online.'
              : payload.emailError,
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session },
      );
      await Revision.updateOne(
        { reportId: report._id, contentHash: reportHash },
        { $setOnInsert: { userId, snapshot: report.toObject() } },
        { upsert: true, session },
      );
      return report;
    },
    (report) => ({
      type: 'career_update',
      title: 'Weekly Report Ready',
      message: 'Your latest weekly progress report is ready.',
      eventId: `weekly_report:${report._id}:${reportHash}`,
      preferenceKey: 'weeklyScoreReport',
      meta: { reportId: report._id, emailStatus: 'generated' },
    }),
  );

  try {
    const { invalidateDashboardSummaryCache } = require('../../dashboard/dashboardcontroller');
    invalidateDashboardSummaryCache(userId);
  } catch (error) {
    console.error('[WeeklyReport] cache invalidation failed:', error.message);
  }

  return savedReport;
};

const generateWeeklyReport = (userId, options = {}) => {
  const weekStartDate = startOfWeek();
  const weekKey = `${String(userId)}:${weekStartDate.toISOString()}`;
  if (generationInflight.has(weekKey)) return generationInflight.get(weekKey);
  const pending = require('./weeklyReportCoordinationService')
    .withLease(`generation:${weekKey}`, (fence) =>
      generateWeeklyReportCore(userId, {
        ...options,
        weekStartDate,
        fence: async (session) => {
          await options.fence?.(session);
          await fence(session);
        },
      }),
    )
    .finally(() => generationInflight.delete(weekKey));
  generationInflight.set(weekKey, pending);
  return pending;
};

const wasWeeklyReportSmartSkipped = (report) => Boolean(report && smartSkippedReports.has(report));

const sendWeeklyReportEmailCore = async (report, user, { resend = false } = {}) => {
  if (!report || !user?.email) {
    await updateWeeklyReportEmailStatus(report?._id, {
      contentHash: report?.meta?.reportHash || null,
      status: 'skipped',
      error: 'Missing report or recipient email.',
    });
    return { sent: false, reason: 'Missing report or email.' };
  }

  if (report.emailStatus === 'sent' && !resend) {
    return { sent: false, reason: 'Report email already sent.' };
  }

  const providers = getEmailProviders();
  if (!providers.length) {
    await updateWeeklyReportEmailStatus(report._id, {
      contentHash: report?.meta?.reportHash || null,
      status: 'skipped',
      error: 'No email provider configured.',
    });
    return { sent: false, reason: 'No email provider configured.' };
  }

  let base;
  try {
    base = new URL(FRONTEND_BASE_URL);
    if (!['https:', 'http:'].includes(base.protocol)) throw Error('Invalid report origin');
  } catch {
    return { sent: false, reason: 'Saved report link is not configured.' };
  }
  const reportLink = `${FRONTEND_BASE_URL}/app/weekly-reports?report=${encodeURIComponent(String(report._id))}&version=${encodeURIComponent(report.meta?.reportHash || '')}`;
  const presentation = require('./weeklyReportPresentation');
  const body = presentation.email(report, user.name, reportLink);
  const message = {
    to: user.email,
    subject: `Your weekly progress · ${presentation.view(report).period}`,
    ...body,
  };

  let lastError = null;
  for (const provider of providers) {
    try {
      if (provider === 'sendgrid') await sendWithSendGrid(message);
      else await sendWithSmtp(message);
      await updateWeeklyReportEmailStatus(report._id, {
        status: 'sent',
        error: '',
        contentHash: report.meta?.reportHash || null,
      });
      return { sent: true, provider };
    } catch (error) {
      lastError = error;
      console.warn('[WeeklyReportEmail] provider delivery failed.');
      // Trying another provider after an ambiguous timeout can send twice.
      if (
        !['EAUTH', 'ENOTFOUND', 'ECONNREFUSED'].includes(error.code) &&
        ![400, 401, 403, 429].includes(error.response?.status || error.code)
      )
        break;
    }
  }

  await updateWeeklyReportEmailStatus(report._id, {
    contentHash: report.meta?.reportHash || null,
    status: 'failed',
    error:
      'Weekly report email delivery could not be confirmed. Check provider status before resending.',
  });
  throw lastError || new Error('Email send failed.');
};
const sendWeeklyReportEmail = (report, user, options = {}) => {
  const reportId = String(report?._id || 'missing');
  if (emailInflight.has(reportId))
    return options.resend
      ? Promise.resolve({ sent: false, reason: 'Another delivery is already processing.' })
      : emailInflight.get(reportId);
  const pending = require('./weeklyReportDeliveryService')
    .deliver(report, user, sendWeeklyReportEmailCore, options)
    .finally(() => emailInflight.delete(reportId));
  emailInflight.set(reportId, pending);
  return pending;
};
require('./weeklyReportDeliveryService').registerSendReportEmail?.(sendWeeklyReportEmail);
const positiveEnvInt = (value, fallback, max) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

const runWeeklyReportBatchCore = async ({
  dryRun = isEnabledFlag(process.env.WEEKLY_REPORT_DRY_RUN) ||
    isEnabledFlag(process.env.WEEKLY_REPORT_SCHEDULER_DRY_RUN),
  usersOverride = null,
  generate = generateWeeklyReport,
  sendEmail = sendWeeklyReportEmail,
  updateEmailStatus = updateWeeklyReportEmailStatus,
  fence = async () => {},
} = {}) => {
  const batchLimit = positiveEnvInt(process.env.WEEKLY_REPORT_BATCH_LIMIT, 100, 1000);
  const concurrency = positiveEnvInt(process.env.WEEKLY_REPORT_CONCURRENCY, 3, 10);
  const users = Array.isArray(usersOverride)
    ? usersOverride.slice(0, batchLimit)
    : await User.find({ 'notifications.weeklyScoreReport': { $ne: false } })
        .select(
          'name email notifications careerStack experienceLevel activeCareerStack activeExperienceLevel',
        )
        .limit(batchLimit)
        .lean();
  const stats = {
    usersScanned: users.length,
    generated: 0,
    skipped: 0,
    emailed: 0,
    failed: 0,
    dryRun,
  };

  console.log('[WeeklyReportScheduler] batch started', {
    usersScanned: stats.usersScanned,
    batchLimit,
    concurrency,
    dryRun,
  });
  for (let index = 0; index < users.length; index += concurrency) {
    await fence();
    const batch = users.slice(index, index + concurrency);
    await Promise.all(
      batch.map(async (user) => {
        if (dryRun) {
          stats.skipped += 1;
          return;
        }
        try {
          const report = await generate(user._id, { fence });
          if (!report || wasWeeklyReportSmartSkipped(report)) {
            stats.skipped += 1;
            return;
          }
          stats.generated += 1;
          await fence();
          const emailResult = user?.email
            ? await sendEmail(report, user)
            : await updateEmailStatus(report._id, {
                status: 'skipped',
                error: 'No user email is configured.',
              }).then(() => ({ sent: false }));
          if (emailResult?.sent) stats.emailed += 1;
          else stats.skipped += 1;
        } catch (error) {
          stats.failed += 1;
          console.error('[WeeklyReportScheduler] user failed', {
            userId: String(user?._id || ''),
            error: error.message,
          });
        }
      }),
    );
  }

  console.log('[WeeklyReportScheduler] batch completed', stats);
  return stats;
};

const runWeeklyReportBatch = (options = {}) => {
  if (options.usersOverride) return runWeeklyReportBatchCore(options);
  return require('./weeklyReportCoordinationService').withLease('scheduler', async (renew) => {
    const State = require('../models/weeklyReportCoordination');
    const week = startOfWeek();
    const fence = async (session) => {
      if (options.shouldContinue && (!options.shouldContinue() || +startOfWeek() !== +week))
        throw Error('Weekly report scheduler stopped or changed reporting period.');
      await renew(session);
    };
    const checkpointId = `scheduler-week:${week.toISOString()}`;
    const dryRun =
      options.dryRun ??
      (isEnabledFlag(process.env.WEEKLY_REPORT_DRY_RUN) ||
        isEnabledFlag(process.env.WEEKLY_REPORT_SCHEDULER_DRY_RUN));
    const checkpoint = dryRun ? null : await State.findById(checkpointId).lean();
    const total = { usersScanned: 0, generated: 0, skipped: 0, emailed: 0, failed: 0 };
    if (checkpoint?.completed) return { ...total, dryRun };
    const limit = positiveEnvInt(process.env.WEEKLY_REPORT_BATCH_LIMIT, 100, 1000);
    let cursor = checkpoint?.cursor;
    const saveProgress = async (completed) => {
      if (dryRun) return;
      await notificationPersistence.transaction(async (session) => {
        await fence(session);
        await State.updateOne(
          { _id: checkpointId },
          {
            $set: {
              cursor,
              completed,
              expiresAt: new Date(endOfWeek(week).getTime() + 7 * 86400000),
            },
          },
          { upsert: true, session },
        );
      });
    };
    for (;;) {
      await fence();
      const users = await User.find({
        isActive: { $ne: false },
        'notifications.weeklyScoreReport': { $ne: false },
        ...(cursor ? { _id: { $gt: cursor } } : {}),
      })
        .sort({ _id: 1 })
        .limit(limit)
        .select('name email notifications')
        .lean();
      if (!users.length) {
        await saveProgress(true);
        break;
      }
      const page = await runWeeklyReportBatchCore({ ...options, usersOverride: users, fence });
      for (const key of Object.keys(total)) total[key] += page[key];
      if (page.failed) break; // Retry this page on the worker's next sweep.
      cursor = users[users.length - 1]._id;
      await saveProgress(false);
    }
    return { ...total, dryRun };
  });
};

const isEnabledFlag = (value) =>
  ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase(),
  );

let schedulerRetryTimer;
const startWeeklyReportScheduler = ({
  run = localCycle,
  recovery,
  recoveredSlot,
  catchup,
  startupCatchup,
} = {}) => {
  const scheduleExpr = process.env.WEEKLY_REPORT_CRON || '0 8 * * 1';
  const timezone = String(process.env.WEEKLY_REPORT_TIMEZONE || '').trim();
  const dryRun =
    isEnabledFlag(process.env.WEEKLY_REPORT_DRY_RUN) ||
    isEnabledFlag(process.env.WEEKLY_REPORT_SCHEDULER_DRY_RUN);

  if (
    String(process.env.NODE_ENV || '')
      .trim()
      .toLowerCase() === 'test'
  ) {
    console.info('[WeeklyReports] Scheduler skipped in test mode.');
    return null;
  }

  if (!isEnabledFlag(process.env.WEEKLY_REPORT_SCHEDULER_ENABLED)) {
    console.info('[WeeklyReports] Scheduler disabled by WEEKLY_REPORT_SCHEDULER_ENABLED.');
    return null;
  }

  if (weeklyReportSchedulerTask) {
    console.info('[WeeklyReports] Scheduler already enabled; duplicate start skipped.');
    return weeklyReportSchedulerTask;
  }

  let retrySlot;
  const tick = (slot) => {
    if (schedulerRun) return schedulerRun;
    schedulerRun = Promise.resolve(
      run(async ({ shouldContinue }) => {
        const scheduledAt = new Date(slot);
        if (!Number.isFinite(+scheduledAt) || +startOfWeek(scheduledAt) !== +startOfWeek())
          return { skipped: true };
        try {
          const result = await runWeeklyReportBatch({ dryRun, shouldContinue });
          return { degraded: result.failed > 0 };
        } catch (error) {
          if (shouldContinue()) throw error;
          return { degraded: true };
        }
      }, slot),
    )
      .then((result) => {
        retrySlot = result?.degraded ? slot : undefined;
      })
      .catch((error) => {
        retrySlot = slot;
        console.error('[WeeklyReportScheduler] batch failed', { error: error.message });
      })
      .finally(() => {
        schedulerRun = null;
      });
    return schedulerRun;
  };
  weeklyReportSchedulerTask = cron.schedule(
    scheduleExpr,
    // Node-cron 3 can pass a timezone-adjusted Date or a manual trigger
    // marker. Generate the UTC slot key at the live callback boundary.
    () => tick(cronSlot(scheduleExpr)),
    timezone ? { timezone } : undefined,
  );
  schedulerRetryTimer = setInterval(() => {
    if (retrySlot !== undefined) tick(retrySlot);
  }, 60000);
  schedulerRetryTimer.unref?.();
  if (catchup || recovery || startupCatchup) {
    const now = new Date();
    const week = startOfWeek(now);
    const interrupted =
      recovery && Number.isFinite(recoveredSlot) && recoveredSlot >= +week && recoveredSlot <= +now;
    const dueSlot = interrupted
      ? recoveredSlot
      : require('./weeklyReportDueSlot').latestDueSlot(scheduleExpr, timezone, week, now);
    if (dueSlot !== null || startupCatchup) tick(dueSlot ?? cronSlot(scheduleExpr));
  }

  console.info(
    `[WeeklyReports] Scheduler enabled (${scheduleExpr})${timezone ? ` in ${timezone}` : ' using server timezone'}${dryRun ? ' in dry-run mode' : ''}.`,
  );
  return weeklyReportSchedulerTask;
};
const stopWeeklyReportScheduler = () => {
  clearInterval(schedulerRetryTimer);
  schedulerRetryTimer = null;
  weeklyReportSchedulerTask?.stop();
  weeklyReportSchedulerTask?.destroy?.();
  cron.getTasks?.()?.delete?.(weeklyReportSchedulerTask?.options?.name);
  weeklyReportSchedulerTask = null;
  return schedulerRun;
};
const getWeeklyReportSchedulerStatus = () => ({
  running: Boolean(weeklyReportSchedulerTask),
  activeRun: Boolean(schedulerRun),
  enabled: isEnabledFlag(process.env.WEEKLY_REPORT_SCHEDULER_ENABLED),
});
module.exports = {
  stopWeeklyReportScheduler,
  __test: {
    loadDefaultResumeAnalysis,
    buildLearningSnapshot,
    buildSprintSnapshot,
    computeOverallScore,
    buildDataSourcesUsed,
    buildInterviewSnapshot,
  },
  generateWeeklyReport,
  wasWeeklyReportSmartSkipped,
  sendWeeklyReportEmail,
  updateWeeklyReportEmailStatus,
  startWeeklyReportScheduler,
  runWeeklyReportBatch,
  getWeeklyReportSchedulerStatus,
};
