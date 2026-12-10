const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

assert.equal(process.env.DPA_E21_FIXTURE, '1');
assert.match(process.env.MONGODB_URI, /^mongodb:\/\/127\.0\.0\.1:/);
require('dotenv').config = () => ({ parsed: {} });

function send(type, details = {}) {
  process.send?.({ type, ...details });
}

if (require.main !== module) {
  require('./platformWorkerRuntimePreload.cjs');
  const mongoFailures = {};
  const poolFailures = {};
  const count = (target, key) => {
    target[key] = (target[key] || 0) + 1;
  };
  if (process.env.DPA_E21_MEASURE === '1') {
    const connect = mongoose.connect.bind(mongoose);
    mongoose.connect = async (uri, options) => {
      const result = await connect(uri, { ...options, monitorCommands: true });
      const client = result.connection.getClient();
      client.on('commandFailed', ({ commandName, failure }) => {
        const reason = Number.isInteger(failure.code)
          ? failure.code
          : failure.name === 'MongoOperationTimeoutError'
            ? 'timeout'
            : 'other';
        count(mongoFailures, `${commandName}:${reason}`);
      });
      client.on('connectionCheckOutFailed', ({ reason }) => count(poolFailures, reason));
      return result;
    };
  }
  const mail = require('@sendgrid/mail');
  const sendMail = mail.send;
  mail.send = async (message) => {
    if (message.to.startsWith('load-')) await delay(180);
    return sendMail(message);
  };
  process.on('message', (message) => {
    if (message === 'stats')
      send('stats', {
        cpu: process.cpuUsage(),
        rss: process.memoryUsage.rss(),
        activeLoopMs: performance.eventLoopUtilization().active,
        mongoFailures,
        poolFailures
      });
  });
} else {
  async function main() {
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 1500 });
    if (process.argv[2].startsWith('course-')) {
      const {
        maintain
      } = require('../../modules/courses/services/courseCatalogMaintenanceService');
      const hold = process.argv[2] === 'course-held';
      const gate = Promise.withResolvers();
      process.on('message', (message) => {
        if (message === 'release') gate.resolve();
      });
      let first = true;
      const result = await maintain({
        probeCourse: async (url) => {
          if (first) {
            first = false;
            send('courseProbe', { url });
            if (hold) await gate.promise;
          }
          return { status: hold ? 404 : 200 };
        }
      });
      send('courseResult', { degraded: Boolean(result?.degraded) });
      await mongoose.disconnect();
      process.disconnect?.();
      return;
    }

    const { startWorkerRuntime } = require('../../core/workers/workerRuntime');
    const paused = process.argv[2] === 'paused';
    const runtime = startWorkerRuntime(
      [
        {
          key: 'fixtureResilience',
          enabled: () => true,
          start({ run }) {
            void run(
              ({ shouldContinue }) => {
                if (paused) {
                  send('paused');
                  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 14000);
                  send('resumed', { allowed: shouldContinue() });
                } else {
                  send('successor', { allowed: shouldContinue() });
                }
              },
              paused ? 1 : 2
            )
              .then(() => send('settled'))
              .catch(() => send('storageInterrupted'));
          },
          stop() {}
        }
      ],
      { heartbeatMs: 400, leaseMs: 5000 }
    );
    process.on('message', async (message) => {
      if (message !== 'drain') return;
      await runtime.stop();
      await mongoose.disconnect();
      process.disconnect?.();
    });
  }
  main().catch(async (error) => {
    console.error(error.message);
    await mongoose.disconnect();
    process.exit(1);
  });
}
