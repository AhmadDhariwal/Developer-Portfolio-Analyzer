const fs = require('node:fs');
const path = require('node:path');
const { normalizeBillingEvidence } = require('../core/ai/aiBillingNormalization');

function parseCliArgs(argv) {
  let from;
  let to;
  const files = [];
  let attemptsPath;
  let outPath;
  let overwrite = false;
  let allowUnknownCost = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--from') {
      from = argv[++index];
    } else if (arg === '--to') {
      to = argv[++index];
    } else if (arg === '--input') {
      const next = argv[++index];
      if (!next || next.startsWith('-')) {
        throw new Error('Expected a file path after --input.');
      }
      files.push(next);
    } else if (arg === '--attempts') {
      attemptsPath = argv[++index];
    } else if (arg === '--out') {
      outPath = argv[++index];
    } else if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--allow-unknown-report') {
      allowUnknownCost = true;
    } else {
      throw new Error(`Unsupported CLI option: ${arg}`);
    }
  }

  if (!from || !to || !files.length) {
    throw new Error('Required options: --from <UTC-ISO> --to <UTC-ISO> --input <file> ...');
  }

  return { from, to, files, attemptsPath, outPath, overwrite, allowUnknownCost };
}

function main() {
  const options = parseCliArgs(process.argv.slice(2));
  let attempts = null;
  if (options.attemptsPath) {
    const resolvedAttempts = path.resolve(options.attemptsPath);
    const stat = fs.statSync(resolvedAttempts);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) {
      throw new Error('Attempts file must be a regular JSON file under 32 MiB.');
    }
    attempts = JSON.parse(fs.readFileSync(resolvedAttempts, 'utf8'));
  }

  const normalized = normalizeBillingEvidence({
    from: options.from,
    to: options.to,
    files: options.files,
    attempts,
    allowUnknownCost: options.allowUnknownCost
  });

  const serialized = JSON.stringify(normalized, null, 2) + '\n';
  if (options.outPath) {
    const resolvedOut = path.resolve(options.outPath);
    fs.writeFileSync(resolvedOut, serialized, {
      encoding: 'utf8',
      flag: options.overwrite ? 'w' : 'wx'
    });
    process.stdout.write(
      JSON.stringify(
        {
          outputPath: resolvedOut,
          from: normalized.from,
          to: normalized.to,
          normalizationMetadata: normalized.normalizationMetadata
        },
        null,
        2
      ) + '\n'
    );
  } else {
    process.stdout.write(serialized);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error?.message || 'Billing normalization failed.'}\n`);
    process.exitCode = 1;
  }
}

module.exports = { parseCliArgs };
