'use strict';

/**
 * Idempotent Career Sprint index ensure.
 * Safe to re-run against existing data.
 */
const CareerSprint = require('../modules/career-sprint/models/careerSprint');

const REQUIRED_INDEXES = [
  {
    key: { userId: 1, occupiedDays: 1 },
    name: 'career_sprint_occupied_days',
    unique: true,
    partialFilterExpression: { 'occupiedDays.0': { $exists: true } }
  },
  {
    key: { userId: 1, creationKey: 1 },
    name: 'career_sprint_creation_key',
    unique: true,
    partialFilterExpression: { creationKey: { $type: 'string' } }
  },
  { key: { userId: 1, updatedAt: -1 }, name: 'career_sprint_user_updated_at' },
  {
    key: { userId: 1, sprintStartDate: 1, sprintEndDate: 1 },
    name: 'career_sprint_user_sprint_window'
  },
  { key: { userId: 1, weekStartDate: -1 }, name: 'career_sprint_user_week_start_desc' },
  { key: { userId: 1, weekStartDate: 1, weekEndDate: 1 }, name: 'career_sprint_user_week_window' },
  {
    key: { userId: 1, 'tasks.isCompleted': 1, 'tasks.endDate': 1 },
    name: 'career_sprint_user_task_completion'
  }
];

const ensureCareerSprintIndexes = async (model = CareerSprint) => {
  const collection = model.collection;
  const existing = await collection.indexes();
  const created = [];
  const skipped = [];

  for (const index of REQUIRED_INDEXES) {
    const matched = existing.find(
      (item) => item.name === index.name || JSON.stringify(item.key) === JSON.stringify(index.key)
    );
    if (matched) {
      if (
        JSON.stringify(matched.key) !== JSON.stringify(index.key) ||
        (index.unique &&
          (matched.unique !== true ||
            JSON.stringify(matched.partialFilterExpression) !==
              JSON.stringify(index.partialFilterExpression)))
      ) {
        throw new Error(
          `Index ${index.name} requires an explicit safe deployment migration; existing index constraints differ.`
        );
      }
      skipped.push(index.name);
      continue;
    }
    await collection.createIndex(index.key, {
      name: index.name,
      background: true,
      ...(index.unique
        ? { unique: true, partialFilterExpression: index.partialFilterExpression }
        : {})
    });
    created.push(index.name);
  }

  return {
    created,
    skipped,
    totalRequired: REQUIRED_INDEXES.length
  };
};

const explainCareerSprintQueryPlans = async (model = CareerSprint) => {
  const userId = new (require('mongoose').Types.ObjectId)();
  const now = new Date();
  const current = await model
    .findOne({
      userId,
      $or: [
        { sprintStartDate: { $lte: now }, sprintEndDate: { $gte: now } },
        { weekStartDate: { $lte: now }, weekEndDate: { $gte: now } }
      ]
    })
    .sort({ updatedAt: -1 })
    .lean()
    .explain('executionStats');

  const previous = await model
    .findOne({
      userId,
      weekStartDate: { $lt: now }
    })
    .sort({ weekStartDate: -1 })
    .lean()
    .explain('executionStats');

  return { current, previous };
};

module.exports = {
  ensureCareerSprintIndexes,
  explainCareerSprintQueryPlans,
  REQUIRED_INDEXES
};

if (require.main === module) {
  const mongoose = require('mongoose');
  const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
  try {
    const { uri } = resolveMongoUri(process.env);
    mongoose
      .connect(uri)
      .then(async () => {
        const result = await ensureCareerSprintIndexes();
        console.log(JSON.stringify(result, null, 2));
        await mongoose.disconnect();
      })
      .catch((error) => {
        console.error(sanitizeMongoErrorMessage(error));
        process.exit(1);
      });
  } catch (error) {
    console.error(sanitizeMongoErrorMessage(error));
    process.exit(1);
  }
}
