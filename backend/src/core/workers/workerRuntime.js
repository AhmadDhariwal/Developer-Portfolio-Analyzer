const { randomUUID } = require('node:crypto');
const State = require('../../modules/interview-prep/models/interviewCoordination');

const PREFIX = 'platform-worker:v1:';
const HEARTBEAT_MS = 5000;
const LEASE_MS = 45000;
const HISTORY_MS = 7 * 86400000;
const options = { maxTimeMS: 2000, updatePipeline: true, writeConcern: { w: 'majority' } };
const id = (key) => PREFIX + key;
const utcSlot = (ms) => Math.floor(Date.now() / ms) * ms;
const cronSlot = (expression) =>
  utcSlot(expression.trim().split(/\s+/).length === 6 ? 1000 : 60000);

async function claim(key, token, leaseMs, renewing) {
  const _id = id(key);
  if (!renewing) {
    try {
      await State.updateOne(
        { _id },
        {
          $setOnInsert: { expiresAt: new Date(Date.now() + HISTORY_MS) }
        },
        { upsert: true, maxTimeMS: options.maxTimeMS, writeConcern: options.writeConcern }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  try {
    return await State.findOneAndUpdate(
      renewing
        ? ownerFilter(key, token)
        : {
            _id,
            $expr: { $lte: [{ $ifNull: ['$value.leaseUntil', new Date(0)] }, '$$NOW'] }
          },
      [
        {
          $set: {
            token,
            'value.heartbeatAt': '$$NOW',
            'value.leaseUntil': { $add: ['$$NOW', leaseMs] },
            'value.stopped': false,
            expiresAt: { $add: ['$$NOW', HISTORY_MS] }
          }
        }
      ],
      { ...options, returnDocument: 'after' }
    ).lean();
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
}

const ownerFilter = (key, token) => ({
  _id: id(key),
  token,
  $expr: { $gt: ['$value.leaseUntil', '$$NOW'] }
});

const release = (key, token) =>
  State.updateOne(
    { _id: id(key), token },
    [
      {
        $set: { token: null, 'value.stopped': true, 'value.leaseUntil': '$$NOW' }
      }
    ],
    options
  );

function startWorkerRuntime(specs, { heartbeatMs = HEARTBEAT_MS, leaseMs = LEASE_MS } = {}) {
  const handles = new Map();
  const draining = new Map();
  let stopping = false;
  let supervision;
  let shutdown;

  function runOwnedCycle(key, handle, operation, slot) {
    if (stopping || handles.get(key) !== handle || handle.active) return;
    handle.active = (async () => {
      const filter = ownerFilter(key, handle.token);
      if (slot != null) {
        filter.$or = [
          { 'value.lastCompletedSlot': null },
          { 'value.lastCompletedSlot': { $lt: slot } }
        ];
      }
      const began = await State.updateOne(
        filter,
        [
          {
            $set: {
              'value.startedAt': '$$NOW',
              'value.active': true,
              'value.activeToken': handle.token,
              'value.activeSlot': slot ?? null
            }
          }
        ],
        options
      );
      if (!began.matchedCount) return;

      let successful = false;
      const shouldContinue = () =>
        !stopping && handles.get(key) === handle && performance.now() < handle.deadline;
      try {
        if (!shouldContinue()) return;
        const outcome = await operation({ shouldContinue });
        successful = !(outcome?.degraded || outcome?.error || outcome?.skipped || outcome?.busy);
        return outcome;
      } finally {
        await State.updateOne(
          ownerFilter(key, handle.token),
          [
            {
              $set: {
                'value.active': false,
                'value.activeToken': null,
                'value.finishedAt': '$$NOW',
                'value.degraded': !successful,
                ...(successful && {
                  'value.lastSuccessAt': '$$NOW',
                  ...(slot != null && { 'value.lastCompletedSlot': slot })
                })
              }
            }
          ],
          options
        );
      }
    })().finally(() => {
      handle.active = null;
    });
    return handle.active;
  }

  async function relinquish(spec, handle, releaseOwnership) {
    handles.delete(spec.key);
    const results = await Promise.allSettled([Promise.resolve().then(spec.stop), handle.active]);
    if (results.some(({ status }) => status === 'rejected'))
      throw Error('Worker cycle drain failed.');
    if (releaseOwnership) await release(spec.key, handle.token);
  }

  function queueDrain(spec, handle, releaseOwnership) {
    const task = relinquish(spec, handle, releaseOwnership).finally(() =>
      draining.delete(spec.key)
    );
    draining.set(spec.key, { task, handle, releaseOwnership });
    task.catch(() => console.warn('Worker scheduler drain failed.'));
    return task;
  }

  async function reconcile(spec) {
    const drain = draining.get(spec.key);
    if (drain) {
      if (drain.releaseOwnership) await claim(spec.key, drain.handle.token, leaseMs, true);
      return;
    }
    if (stopping) return;
    const handle = handles.get(spec.key);
    if (!spec.enabled()) {
      if (handle) queueDrain(spec, handle, true);
      return;
    }
    const token = handle?.token || randomUUID();
    // Start the local clock before contacting MongoDB, so network latency
    // cannot extend a paused owner's permission past the server-side lease.
    const deadline = performance.now() + leaseMs;
    let row;
    try {
      row = await claim(spec.key, token, leaseMs, Boolean(handle));
    } catch (error) {
      if (handle) queueDrain(spec, handle, false);
      throw error;
    }
    if (!row) {
      if (handle) queueDrain(spec, handle, false);
      return;
    }
    if (handle) {
      handle.deadline = deadline;
      return;
    }
    if (stopping) {
      await release(spec.key, token);
      return;
    }
    const next = { token, deadline, active: null };
    handles.set(spec.key, next);
    try {
      await spec.start({
        run: (operation, slot) => runOwnedCycle(spec.key, next, operation, slot),
        recovery: row.value?.active === true || row.value?.degraded === true,
        recoveredSlot: row.value?.activeSlot ?? null
      });
    } catch (error) {
      queueDrain(spec, next, true);
      throw error;
    }
  }

  const tick = () => {
    if (supervision) return supervision;
    supervision = Promise.allSettled(specs.map(reconcile))
      .then((results) => {
        if (results.some(({ status }) => status === 'rejected')) {
          console.warn('Worker scheduler coordination degraded.');
        }
      })
      .finally(() => {
        supervision = null;
      });
    return supervision;
  };
  const timer = setInterval(tick, heartbeatMs);
  // The supervisor is the liveness handle for a dedicated process with no HTTP server.
  const ready = tick();
  return {
    ready,
    stop() {
      if (shutdown) return shutdown;
      stopping = true;
      shutdown = (async () => {
        await supervision;
        const jobs = specs.filter((spec) => handles.has(spec.key));
        const results = await Promise.allSettled([
          ...Array.from(draining.values(), ({ task }) => task),
          ...jobs.map((spec) => queueDrain(spec, handles.get(spec.key), true))
        ]);
        if (results.some(({ status }) => status === 'rejected'))
          throw Error('Worker drain failed.');
      })().finally(() => clearInterval(timer));
      return shutdown;
    }
  };
}

const readWorkerProgress = (keys) =>
  State.aggregate([
    { $match: { _id: { $in: keys.map(id) } } },
    {
      $project: {
        'value.heartbeatAt': 1,
        'value.leaseUntil': 1,
        'value.stopped': 1,
        'value.degraded': 1,
        'value.lastSuccessAt': 1,
        'value.current': {
          $and: [{ $ne: ['$value.stopped', true] }, { $gt: ['$value.leaseUntil', '$$NOW'] }]
        },
        'value.active': {
          $and: ['$value.active', { $eq: ['$value.activeToken', '$token'] }]
        }
      }
    }
  ])
    .option({ maxTimeMS: 1500 })
    .then((rows) => new Map(rows.map((row) => [row._id.slice(PREFIX.length), row.value])));

const localCycle = (operation) => operation({ shouldContinue: () => true });

module.exports = { startWorkerRuntime, readWorkerProgress, utcSlot, cronSlot, localCycle };
