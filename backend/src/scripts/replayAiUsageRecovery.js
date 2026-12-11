const mongoose = require('mongoose');
const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
const { RECOVERY_ACK, runRecoveryReplay } = require('../core/ai/aiUsageRecoveryReplay');

function parseCliArgs(argv, env = process.env) {
  const files = [];
  let dryRunFlag = false;
  let applyFlag = false;
  let ackValue =
    typeof env?.AI_USAGE_RECOVERY_REPLAY_ACK === 'string'
      ? env.AI_USAGE_RECOVERY_REPLAY_ACK.trim()
      : '';

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--dry-run') {
      dryRunFlag = true;
    } else if (arg === '--apply') {
      applyFlag = true;
    } else if (arg === '--input') {
      const next = argv[++index];
      if (!next || next.startsWith('-')) {
        throw new Error('Expected a file path after --input.');
      }
      files.push(next);
    } else if (arg === '--ack') {
      const next = argv[++index];
      if (!next || next.startsWith('-')) {
        throw new Error('Expected an authorization token after --ack.');
      }
      ackValue = next.trim();
    } else if (arg.startsWith('-')) {
      throw new Error(`Unsupported CLI option: ${arg}`);
    } else {
      files.push(arg);
    }
  }

  if (dryRunFlag && applyFlag) {
    throw new Error('Cannot combine --dry-run and --apply.');
  }
  if (!files.length) {
    throw new Error('Specify at least one recovery evidence file.');
  }

  const apply = applyFlag;
  const authorized = apply && ackValue === RECOVERY_ACK;
  if (apply && !authorized) {
    throw new Error(
      `Database-writing replay requires --ack ${RECOVERY_ACK} or AI_USAGE_RECOVERY_REPLAY_ACK=${RECOVERY_ACK}.`
    );
  }

  return { files, apply, authorized };
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2), process.env);
  const { uri } = resolveMongoUri(process.env);
  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 15000
  });

  try {
    const report = await runRecoveryReplay({
      files: options.files,
      apply: options.apply,
      authorized: options.authorized,
      shouldStop: () => interrupted
    });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.writeFailures > 0 || report.interrupted) {
      process.exitCode = 1;
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${sanitizeMongoErrorMessage(error, 'Recovery replay failed.')}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseCliArgs };
