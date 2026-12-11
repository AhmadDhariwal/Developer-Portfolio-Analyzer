const mongoose = require('mongoose');
const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
const {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_RECORDS,
  exportAiUsageAccounting,
  writeExportFile
} = require('../core/ai/aiUsageExport');

function parseCliArgs(argv) {
  let from;
  let to;
  let outPath;
  let overwrite = false;
  let maxRecords = DEFAULT_MAX_RECORDS;
  let maxBytes = DEFAULT_MAX_BYTES;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--from') {
      from = argv[++index];
    } else if (arg === '--to') {
      to = argv[++index];
    } else if (arg === '--out') {
      outPath = argv[++index];
    } else if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--max-records') {
      maxRecords = Number(argv[++index]);
    } else if (arg === '--max-bytes') {
      maxBytes = Number(argv[++index]);
    } else {
      throw new Error(`Unsupported CLI option: ${arg}`);
    }
  }

  if (!from || !to) {
    throw new Error('Both --from <UTC-ISO> and --to <UTC-ISO> are required.');
  }

  return { from, to, outPath, overwrite, maxRecords, maxBytes };
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const { uri } = resolveMongoUri(process.env);
  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 15000
  });

  try {
    const { payload, serialized } = await exportAiUsageAccounting({
      from: options.from,
      to: options.to,
      maxRecords: options.maxRecords,
      maxBytes: options.maxBytes
    });
    if (options.outPath) {
      const writtenPath = writeExportFile(options.outPath, serialized, {
        overwrite: options.overwrite
      });
      process.stdout.write(
        JSON.stringify(
          {
            outputPath: writtenPath,
            from: payload.from,
            to: payload.to,
            exportMetadata: payload.exportMetadata
          },
          null,
          2
        ) + '\n'
      );
    } else {
      process.stdout.write(serialized);
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${sanitizeMongoErrorMessage(error, 'Accounting export failed.')}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseCliArgs };
