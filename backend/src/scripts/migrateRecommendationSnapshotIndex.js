'use strict';

const migrate = async (Recommendation) =>
  Recommendation.collection.createIndex(
    { userId: 1, snapshotVersion: 1, contextHash: 1 },
    {
      name: 'recommendation_evidence_snapshot',
      unique: true,
      partialFilterExpression: { snapshotVersion: 'recommendations-evidence-v1' },
    },
  );

if (require.main === module) {
  require('dotenv').config();
  const mongoose = require('mongoose');
  const { resolveMongoUri, sanitizeMongoErrorMessage } = require('../core/config/mongoUriConfig');
  (async () => {
    try {
      const { uri } = resolveMongoUri(process.env);
      await mongoose.connect(uri);
      console.log(await migrate(require('../modules/recommendations/models/recommendation')));
    } finally {
      await mongoose.disconnect();
    }
  })().catch((error) => {
    console.error(sanitizeMongoErrorMessage(error));
    process.exitCode = 1;
  });
}

module.exports = { migrate };
