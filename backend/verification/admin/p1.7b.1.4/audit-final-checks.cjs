'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execSync } = require('node:child_process');

const outDir = __dirname;
const repoRoot = path.resolve(outDir, '../../../..');

function sha256(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function summarizeTapLog(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const suites = [...text.matchAll(/^===== (.+?) \(exit=(\d+), (\d+)ms\) =====$/gm)].map((m) => ({
    file: m[1],
    exitCode: Number(m[2]),
    durationMs: Number(m[3])
  }));
  const sumMatches = (re) => [...text.matchAll(re)].reduce((acc, m) => acc + Number(m[1]), 0);
  return {
    fileCount: suites.length,
    failedSuites: suites.filter((s) => s.exitCode !== 0),
    tests: sumMatches(/^ℹ tests (\d+)$/gm),
    pass: sumMatches(/^ℹ pass (\d+)$/gm),
    fail: sumMatches(/^ℹ fail (\d+)$/gm),
    cancelled: sumMatches(/^ℹ cancelled (\d+)$/gm),
    skipped: sumMatches(/^ℹ skipped (\d+)$/gm)
  };
}

function parseRedisRepLog(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const tests = [...text.matchAll(/^ℹ tests (\d+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
  const pass = [...text.matchAll(/^ℹ pass (\d+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
  const fail = [...text.matchAll(/^ℹ fail (\d+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
  const skipped = [...text.matchAll(/^ℹ skipped (\d+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
  const coldStartMatches = [...text.matchAll(/COLD_START_EVIDENCE:\s*(\{.*\})/g)].map((m) =>
    JSON.parse(m[1])
  );
  const readyTimings = [...text.matchAll(/TIMING worker (\d+) ready (\d+)ms/g)].map((m) => ({
    worker: Number(m[1]),
    readyMs: Number(m[2])
  }));
  const fallbackMatch = text.match(
    /Redis fallback after missed notification \((\d+(?:\.\d+)?)ms\)/
  );
  return {
    tests,
    pass,
    fail,
    skipped,
    coldStartMatches,
    readyTimings,
    fallbackMs: fallbackMatch ? Number(fallbackMatch[1]) : null
  };
}

function run() {
  const pre = JSON.parse(fs.readFileSync(path.join(outDir, 'git-preflight.json'), 'utf8'));
  const p13Inv = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, 'backend/verification/admin/p1.7b.1.3/file-inventory.json'),
      'utf8'
    )
  );
  const p12Inv = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, 'backend/verification/admin/p1.7b.1.2/file-inventory.json'),
      'utf8'
    )
  );

  const stagedNow = execSync('git diff --cached --name-only', { cwd: repoRoot, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const unstagedNow = execSync('git diff --name-only', { cwd: repoRoot, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const untrackedNow = execSync('git ls-files --others --exclude-standard', {
    cwd: repoRoot,
    encoding: 'utf8'
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);

  const baselineMatched = [];
  const baselineMissing = [];
  const baselineMismatched = [];
  for (const [rel, meta] of Object.entries(pre.baselineSnapshot || {})) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) baselineMissing.push(rel);
    else {
      const h = sha256(abs).toLowerCase();
      const expected = String(meta.sha256 || '').toLowerCase();
      if (h === expected) baselineMatched.push(rel);
      else baselineMismatched.push({ path: rel, pre: expected, now: h });
    }
  }

  const checkManifest = (inv) => {
    const items = inv.files || inv.artifacts || [];
    const matched = [];
    const missing = [];
    const mismatched = [];
    for (const item of items) {
      const rel = typeof item === 'string' ? item : item?.path || item?.relativePath || item?.file;
      if (!rel) continue;
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs)) missing.push(rel);
      else {
        const h = sha256(abs).toLowerCase();
        const expected = String(item.sha256 || '').toLowerCase();
        if (h === expected) matched.push(rel);
        else mismatched.push({ path: rel, expected, actual: h });
      }
    }
    return {
      total: items.length,
      matchedCount: matched.length,
      missingCount: missing.length,
      mismatchedCount: mismatched.length,
      missing,
      mismatched
    };
  };

  const regDir = path.join(outDir, 'regression-logs');
  const regFiles = [
    'admin-and-super-admin.log',
    'core-platform-audit-cache.log',
    'support.log',
    'notifications.log',
    'recruiter.log'
  ];
  const regressions = {};
  for (const f of regFiles) {
    regressions[f] = summarizeTapLog(path.join(regDir, f));
  }
  const optionalSubtestsLog = summarizeTapLog(path.join(regDir, 'redis-optional-subtests.log'));

  const redisReps = [1, 2, 3].map((n) => ({
    rep: n,
    ...parseRedisRepLog(path.join(outDir, `redis-rep${n}.log`))
  }));

  let sharedRedis = null;
  try {
    const dbSizeRaw = execSync('wsl.exe -- redis-cli -h 127.0.0.1 -p 6379 DBSIZE', {
      encoding: 'utf8'
    }).trim();
    sharedRedis = { reachable: true, dbSizeRaw };
  } catch (err) {
    sharedRedis = { reachable: false, error: err.message };
  }

  const gitFinal = {
    capturedUtc: new Date().toISOString(),
    branch: execSync('git branch --show-current', { cwd: repoRoot, encoding: 'utf8' }).trim(),
    head: execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim(),
    stagedCount: stagedNow.length,
    stagedMatchesPreflightExact: JSON.stringify(stagedNow) === JSON.stringify(pre.stagedPaths),
    unstagedOnlyPaths: unstagedNow,
    p17b14UntrackedCount: untrackedNow.filter((p) =>
      p.startsWith('backend/verification/admin/p1.7b.1.4/')
    ).length,
    nonP17b14UntrackedPaths: untrackedNow.filter(
      (p) => !p.startsWith('backend/verification/admin/p1.7b.1.4/')
    ),
    baselineSnapshot: {
      totalChecked: Object.keys(pre.baselineSnapshot || {}).length,
      matchedCount: baselineMatched.length,
      missingCount: baselineMissing.length,
      mismatchedCount: baselineMismatched.length,
      mismatched: baselineMismatched,
      missingByFolder: baselineMissing.reduce((acc, p) => {
        const parts = p.split('/');
        const folder = parts.slice(0, 4).join('/');
        acc[folder] = (acc[folder] || 0) + 1;
        return acc;
      }, {}),
      missingSample: baselineMissing.slice(0, 15)
    },
    p13ManifestCheck: checkManifest(p13Inv),
    p12ManifestCheck: checkManifest(p12Inv),
    sharedRedis
  };

  fs.writeFileSync(path.join(outDir, 'git-final.json'), JSON.stringify(gitFinal, null, 2) + '\n');

  console.log(
    JSON.stringify(
      {
        gitFinalSummary: {
          branch: gitFinal.branch,
          head: gitFinal.head,
          stagedCount: gitFinal.stagedCount,
          stagedMatchesPreflightExact: gitFinal.stagedMatchesPreflightExact,
          unstagedCount: gitFinal.unstagedOnlyPaths.length,
          nonP17b14UntrackedCount: gitFinal.nonP17b14UntrackedPaths.length,
          baselineMatched: gitFinal.baselineSnapshot.matchedCount,
          baselineMissing: gitFinal.baselineSnapshot.missingCount,
          baselineMismatched: gitFinal.baselineSnapshot.mismatchedCount,
          missingByFolder: gitFinal.baselineSnapshot.missingByFolder,
          p13Manifest: {
            total: gitFinal.p13ManifestCheck.total,
            matched: gitFinal.p13ManifestCheck.matchedCount,
            missing: gitFinal.p13ManifestCheck.missingCount,
            mismatched: gitFinal.p13ManifestCheck.mismatchedCount
          },
          sharedRedis: gitFinal.sharedRedis
        },
        regressions,
        optionalSubtestsLog,
        redisReps
      },
      null,
      2
    )
  );
}

run();
