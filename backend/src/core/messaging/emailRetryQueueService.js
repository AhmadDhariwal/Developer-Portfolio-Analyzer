const mongoose = require('mongoose');

const EmailDeliveryJob = require('./models/emailDeliveryJob');
const Invitation = require('../../modules/admin/models/invitation');
const Team = require('../../modules/admin/models/team');
const User = require('../../modules/auth/models/user');
const governance = require('../../modules/admin/services/organizationGovernanceService');
const {
  assertInviterAuthority
} = require('../../modules/admin/services/invitationAcceptanceService');
const {
  withOrganizationCapacityFence
} = require('../../modules/admin/services/teamCapacityService');
const invitationEmail = require('./invitationEmailService');
const { logEmailDeliveryAudit } = require('./emailAuditService');
const { localCycle } = require('../workers/workerRuntime');

const RETRY_INTERVAL_MS = Math.max(
  5000,
  Number.parseInt(process.env.EMAIL_RETRY_INTERVAL_MS || '30000', 10)
);
const PROCESSING_LEASE_MS = 120 * 1000;
const PREPARING = 'Preparing invitation delivery.';
const UNCERTAIN_DELIVERY = 'Delivery outcome unknown. Automatic resend skipped.';
const INELIGIBLE = 'Invitation is no longer eligible for delivery.';
const FAILED = 'Email provider did not accept the invitation.';
const QUEUED = 'Email delivery is queued.';
const scrubLegacyToken = { 'payload.token': '' };

let timer = null;
let activeTick = null;
let stopping = false;
let isRunning = false;

const calcBackoff = (attempts) => Math.min(3600000, 60000 * 2 ** Math.max(0, attempts - 1));

const enqueueInvitationRetry = async ({ invitationId, to, payload, maxAttempts = 5, session }) => {
  if (!invitationId || !to || !payload) return null;
  const now = new Date();

  return EmailDeliveryJob.findOneAndUpdate(
    { invitationId },
    {
      $setOnInsert: {
        invitationId,
        to,
        payload,
        status: 'pending',
        attempts: 0,
        maxAttempts: Math.max(1, Math.min(20, maxAttempts)),
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now
      }
    },
    { returnDocument: 'after', upsert: true, session, timestamps: false }
  ).lean();
};

const persistInvitationDelivery = async ({ invitation, actorId, session }) => {
  if (!session?.inTransaction()) throw new TypeError('Invitation delivery requires a transaction.');
  if (!invitationEmail.getEmailProviderStatus(invitation.role === 'recruiter').configured) {
    return EmailDeliveryJob.findOne({ invitationId: invitation._id }).session(session).lean();
  }
  return enqueueInvitationRetry({
    invitationId: invitation._id,
    to: invitation.email,
    payload: {
      actorId,
      organizationId: invitation.organizationId,
      teamId: invitation.teamId ?? null,
      role: invitation.role
    },
    session
  });
};

const staleProcessing = (now) => ({
  status: 'processing',
  nextAttemptAt: { $lte: now }
});

const markJobInProgress = async (jobId) => {
  const now = new Date();
  return EmailDeliveryJob.findOneAndUpdate(
    { _id: jobId, status: { $in: ['pending', 'retrying'] }, nextAttemptAt: { $lte: now } },
    {
      $set: {
        status: 'processing',
        lastError: PREPARING,
        updatedAt: now,
        nextAttemptAt: new Date(now.getTime() + PROCESSING_LEASE_MS)
      }
    },
    { returnDocument: 'after', timestamps: false }
  ).lean();
};

const currentOutcome = (job, recruiter) => {
  if (!job) {
    const provider = invitationEmail.getEmailProviderStatus(recruiter);
    return {
      sent: false,
      provider: provider.provider,
      reason: provider.reason,
      retryQueued: false
    };
  }
  const retryQueued = ['pending', 'retrying', 'processing'].includes(job.status);
  return {
    sent: job.status === 'sent',
    provider: job.lastProvider || null,
    reason: job.status === 'sent' ? null : retryQueued ? QUEUED : job.lastError || FAILED,
    retryQueued,
    deliveryFailed: ['retrying', 'failed'].includes(job.status)
  };
};

const recordDelivery = (job, result, attemptNumber = job.attempts) =>
  logEmailDeliveryAudit({
    actor: job.payload?.actorId || null,
    organizationId: job.payload?.organizationId,
    teamId: job.payload?.teamId,
    invitationId: String(job.invitationId),
    role: job.payload?.role,
    provider: result.provider,
    result,
    attemptType: attemptNumber > 1 ? 'retry' : 'initial',
    attemptNumber
  });

const recoverExpiredClaim = async (job) => {
  const preparing = job.lastError === PREPARING;
  const recovered = await EmailDeliveryJob.findOneAndUpdate(
    {
      _id: job._id,
      updatedAt: job.updatedAt,
      lastError: job.lastError ?? null,
      ...staleProcessing(new Date())
    },
    {
      $set: {
        status: preparing ? 'pending' : 'failed',
        lastError: preparing ? null : UNCERTAIN_DELIVERY
      },
      ...(preparing ? {} : { $unset: scrubLegacyToken })
    },
    { returnDocument: 'after' }
  ).lean();
  if (recovered && !preparing) {
    await recordDelivery(recovered, {
      sent: false,
      deliveryUncertain: true,
      provider: recovered.lastProvider
    });
  }
};

async function prepareDispatch(job, ownership) {
  const { organizationId, teamId, role } = job.payload || {};
  if (!mongoose.isObjectIdOrHexString(organizationId) || !role) return null;
  return withOrganizationCapacityFence({
    organizationId,
    mutate: async (session) => {
      const invitation = await Invitation.findOne({
        _id: job.invitationId,
        organizationId,
        teamId: teamId ?? null,
        email: job.to,
        role,
        status: 'pending',
        expiresAt: { $gt: new Date() }
      })
        .session(session)
        .lean();
      if (!invitation || (job.payload.token && job.payload.token !== invitation.token))
        throw governance.fail(409, INELIGIBLE);
      const organization = await governance.organizationPolicyInSession(
        organizationId,
        session,
        'invitationCreation'
      );
      const platform = await governance.platformInSession(session);
      const { inviter } = await assertInviterAuthority({
        invitation,
        organization,
        platform,
        session
      });
      const team = invitation.teamId
        ? await Team.findOne({ _id: invitation.teamId, organizationId, isActive: { $ne: false } })
            .select('name')
            .session(session)
            .lean()
        : null;
      if (invitation.teamId && !team) throw governance.fail(409, INELIGIBLE);
      const senderId = job.payload.actorId || invitation.invitedBy;
      const sender = await User.findById(senderId).select('name').session(session).lean();
      const now = new Date();
      // Advance the existing timestamp even when two operations occur in one
      // millisecond. This shares the write fence with accept, revoke and delete.
      const updatedAt = new Date(Math.max(+now, (+invitation.updatedAt || 0) + 1));
      const fenced = await Invitation.updateOne(
        { _id: invitation._id, status: 'pending', expiresAt: { $gt: now } },
        { $set: { updatedAt } },
        { session, timestamps: false }
      );
      if (!fenced.matchedCount) throw governance.fail(409, INELIGIBLE);
      const began = await EmailDeliveryJob.updateOne(
        { ...ownership, lastError: PREPARING, nextAttemptAt: { $gt: now } },
        {
          $set: { lastError: null, nextAttemptAt: new Date(now.getTime() + PROCESSING_LEASE_MS) },
          $inc: { attempts: 1 },
          $unset: scrubLegacyToken
        },
        { session, timestamps: false }
      );
      if (!began.matchedCount) throw governance.fail(409, INELIGIBLE);
      return {
        to: invitation.email,
        token: invitation.token,
        role: invitation.role,
        organizationName: organization.name,
        teamName: team?.name,
        inviterName: sender?.name || inviter.name
      };
    }
  });
}

async function handleSingleJob(job) {
  if (job.status === 'processing') {
    await recoverExpiredClaim(job);
    return;
  }
  const locked = await markJobInProgress(job._id);
  if (!locked) return;
  const ownership = { _id: locked._id, status: 'processing', updatedAt: locked.updatedAt };
  let payload;
  try {
    if (locked.attempts < locked.maxAttempts) payload = await prepareDispatch(locked, ownership);
  } catch (error) {
    if (![403, 404, 409].includes(error.statusCode || error.status)) throw error;
  }

  if (!payload) {
    const saved = await EmailDeliveryJob.updateOne(
      { ...ownership, lastError: PREPARING },
      { $set: { status: 'failed', lastError: INELIGIBLE }, $unset: scrubLegacyToken }
    );
    if (saved.matchedCount) await recordDelivery(locked, { sent: false, skipped: true });
    return;
  }

  // Only the transaction that marks provider start may call the provider.
  // The transport deadline is shorter than the renewed lease.
  const result = await invitationEmail.sendInvitationEmail(payload);
  const attemptNumber = locked.attempts + 1;
  const retry =
    !result.sent &&
    !result.deliveryUncertain &&
    result.retryable &&
    attemptNumber < locked.maxAttempts;
  const state = result.sent
    ? { status: 'sent', sentAt: new Date(), lastError: null }
    : {
        status: retry ? 'retrying' : 'failed',
        ...(retry && { nextAttemptAt: new Date(Date.now() + calcBackoff(attemptNumber)) }),
        lastError: result.deliveryUncertain ? UNCERTAIN_DELIVERY : result.reason || FAILED
      };
  const saved = await EmailDeliveryJob.updateOne(ownership, {
    $set: { ...state, lastProvider: result.provider || null }
  });
  if (saved.matchedCount) await recordDelivery(locked, result, attemptNumber);
}

async function dispatchInvitationDelivery(intent, recruiter = false) {
  if (!intent) return currentOutcome(null, recruiter);
  try {
    await handleSingleJob(intent);
    const current = await EmailDeliveryJob.findById(intent._id)
      .select('status lastProvider lastError')
      .lean();
    return currentOutcome(current, recruiter);
  } catch {
    // The invitation and durable intent already committed. The worker will recover
    // an unstarted claim or quarantine an attempt whose acknowledgement is unknown.
    return { sent: false, provider: null, reason: QUEUED, retryQueued: true };
  }
}

const processDueJobs = async ({
  includeWeeklyDelivery = true,
  shouldContinue = () => true
} = {}) => {
  if (isRunning) return;
  if (mongoose.connection.readyState !== 1) return;

  isRunning = true;
  let degraded = false;

  try {
    const now = new Date();
    const jobs = await EmailDeliveryJob.find({
      $or: [
        { status: { $in: ['pending', 'retrying'] }, nextAttemptAt: { $lte: now } },
        staleProcessing(now)
      ]
    })
      .sort({ nextAttemptAt: 1 })
      .limit(5)
      .lean();

    for (const job of jobs) {
      if (stopping || !shouldContinue()) return { degraded: true };
      try {
        await handleSingleJob(job);
      } catch {
        degraded = true;
        console.error('Invitation delivery processing failed.');
      }
    }
    if (stopping || !shouldContinue()) return { degraded: true };
    await require('../../modules/support/services/supportNotificationDeliveryService').processDue();
    if (stopping || !shouldContinue()) return { degraded: true };
    if (includeWeeklyDelivery)
      await require('../../modules/weekly-reports/services/weeklyReportDeliveryService').processDue();
    return { degraded };
  } catch {
    console.error('Email retry worker failed.');
    return { degraded: true };
  } finally {
    isRunning = false;
  }
};

const startEmailRetryWorker = ({ run = localCycle, includeWeeklyDelivery = true } = {}) => {
  if (timer) return timer;
  stopping = false;

  const tick = () => {
    if (activeTick) return;
    activeTick = Promise.resolve(
      run(({ shouldContinue }) => processDueJobs({ includeWeeklyDelivery, shouldContinue }))
    )
      .catch(() => {
        console.error('Email retry worker tick failed.');
      })
      .finally(() => {
        activeTick = null;
      });
  };
  timer = setInterval(tick, RETRY_INTERVAL_MS);
  tick();

  // Avoid keeping process alive only for this timer.
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  console.log(`Email retry worker started. Interval: ${RETRY_INTERVAL_MS}ms`);
};

const stopEmailRetryWorker = () => {
  stopping = true;
  clearInterval(timer);
  timer = null;
  return activeTick;
};

const getEmailRetryWorkerStatus = () => ({
  running: Boolean(timer),
  activeRun: Boolean(isRunning),
  intervalMs: RETRY_INTERVAL_MS
});

module.exports = {
  stopEmailRetryWorker,
  enqueueInvitationRetry,
  persistInvitationDelivery,
  dispatchInvitationDelivery,
  markJobInProgress,
  processDueJobs,
  startEmailRetryWorker,
  getEmailRetryWorkerStatus
};
