const mongoose = require('mongoose');

const pick = (record, fields) =>
  Object.fromEntries(
    fields.flatMap((key) => {
      const value = record?.[key];
      if (value instanceof mongoose.Types.ObjectId) return [[key, String(value)]];
      if (
        value instanceof Date ||
        value === null ||
        ['string', 'number', 'boolean'].includes(typeof value)
      )
        return [[key, value]];
      return [];
    })
  );

const relation = (value, fields = ['_id', 'name']) => {
  if (value == null) return value;
  if (typeof value === 'string' || value instanceof mongoose.Types.ObjectId) return String(value);
  return pick(value, fields);
};

const accountFields = [
  '_id',
  'name',
  'email',
  'role',
  'isActive',
  'createdAt',
  'careerStack',
  'experienceLevel',
  'score'
];
const detailFields = [
  'countryCode',
  'phoneNumber',
  'githubUsername',
  'linkedin',
  'website',
  'bio',
  'location',
  'jobTitle'
];
const accountProjection = [...accountFields, 'organizationId', ...detailFields].join(' ');
const directoryProjection = [...accountFields, 'organizationId'].join(' ');
const account = (user) => ({
  ...pick(user, accountFields),
  organizationId: relation(user.organizationId)
});
const accountDetail = (user) => ({
  ...account(user),
  ...pick(user, detailFields),
  organizationId: relation(user.organizationId, ['_id', 'name', 'isSuspended', 'createdAt'])
});
const organization = (org) => ({
  ...pick(org, ['_id', 'name', 'slug', 'isSuspended', 'createdAt']),
  ownerId: relation(org.ownerId)
});
const team = (row) => ({
  ...pick(row, ['_id', 'name', 'slug', 'isActive', 'createdAt']),
  organizationId: relation(row.organizationId)
});
const membership = (row) => ({
  ...pick(row, ['_id', 'userId', 'role', 'status']),
  organizationId: relation(row.organizationId),
  teamId: relation(row.teamId)
});
const reporting = (row) => ({
  ...pick(row, [
    'totalCandidatesAnalyzed',
    'matchesGenerated',
    'hiringRate',
    'activityScore',
    'lastActive'
  ]),
  ...(row.reporting !== undefined ? { reporting: row.reporting } : {})
});
const summaryAccount = (user) =>
  pick(user, [
    '_id',
    'name',
    'score',
    'careerStack',
    'experienceLevel',
    'organizationId',
    'createdAt'
  ]);

module.exports = {
  account,
  accountDetail,
  accountProjection,
  directoryProjection,
  organization,
  team,
  membership,
  reporting,
  summaryAccount
};
