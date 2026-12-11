require('dotenv').config();

/**
 * Idempotent AnalysisCache index migration for Learning Hub lookups.
 * Safe to re-run; does not drop unrelated indexes or rewrite documents.
 */
const INDEXES = [
  {
    name: 'course_pool_evidence_lookup',
    keys: {
      userId: 1,
      analysisVersion: 1,
      signalHash: 1,
      updatedAt: -1,
    },
    options: {
      partialFilterExpression: { analysisVersion: 'courses_pool_v6_evidence' },
    },
  },
  {
    name: 'course_skill_evidence_lookup',
    keys: {
      userId: 1,
      careerStack: 1,
      experienceLevel: 1,
      updatedAt: -1,
    },
    options: {
      partialFilterExpression: {
        'analysisData.ruleVersion': 'skill-evidence-coverage-v1',
      },
    },
  },
];

const sameKey = (left = {}, right = {}) => {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);
  if (leftEntries.length !== rightEntries.length) return false;
  return leftEntries.every(
    ([key, value], index) => rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
  );
};

const samePartial = (left = null, right = null) =>
  JSON.stringify(left || null) === JSON.stringify(right || null);

const ensureIndex = async (collection, index) => {
  let existing;
  try {
    existing = await collection.indexes();
  } catch (error) {
    // A fresh database has no namespace yet; createIndex safely creates it.
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
    existing = [];
  }
  const byName = existing.find((item) => item.name === index.name);
  if (
    byName &&
    sameKey(byName.key, index.keys) &&
    samePartial(byName.partialFilterExpression, index.options?.partialFilterExpression)
  ) {
    return { name: index.name, action: 'exists' };
  }
  if (byName) {
    await collection.dropIndex(index.name);
  }
  const duplicateKey = existing.find(
    (item) =>
      item.name !== index.name &&
      sameKey(item.key, index.keys) &&
      samePartial(item.partialFilterExpression, index.options?.partialFilterExpression),
  );
  if (duplicateKey) {
    return { name: index.name, action: 'covered_by', coveredBy: duplicateKey.name };
  }
  await collection.createIndex(index.keys, {
    name: index.name,
    background: true,
    ...(index.options || {}),
  });
  return { name: index.name, action: 'created' };
};

const migrateCourseIndexes = async (AnalysisCache, UserCourseProgress) => {
  const collection = AnalysisCache.collection;
  const results = [];
  for (const index of INDEXES) {
    results.push(await ensureIndex(collection, index));
  }

  if (UserCourseProgress) {
    await UserCourseProgress.createIndexes();
    results.push(
      { name: 'user_course_identity', action: 'ensured' },
      { name: 'user_course_status', action: 'ensured' },
    );
  }
  let explain = null;
  if (typeof collection.find === 'function') {
    try {
      const cursor = collection
        .find({
          userId: '000000000000000000000000',
          analysisVersion: 'courses_pool_v6_evidence',
          signalHash: 'probe',
        })
        .sort({ updatedAt: -1 })
        .limit(1);
      if (typeof cursor.explain === 'function') {
        explain = await cursor.explain('executionStats');
      }
    } catch (_) {
      explain = null;
    }
  }

  return { results, explain };
};

module.exports = {
  INDEXES,
  migrateCourseIndexes,
};

if (require.main === module) {
  (async () => {
    const mongoose = require('mongoose');
    const AnalysisCache = require('../modules/skill-gap/models/analysisCache');
    const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
    const { uri } = resolveMongoUri(process.env);
    await mongoose.connect(uri);
    const report = await migrateCourseIndexes(
      AnalysisCache,
      require('../modules/courses/models/userCourseProgress'),
    );
    console.log(JSON.stringify(report, null, 2));
    await mongoose.disconnect();
  })().catch((error) => {
    const { sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
    console.error(sanitizeMongoErrorMessage(error));
    process.exitCode = 1;
  });
}
