const { DEFAULT_SETTINGS } = require('../services/platformSettingsService');

const id = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const text = (size) => (value) => typeof value === 'string' && value.length <= size;
const oneOf =
  (...values) =>
  (value) =>
    values.includes(value);
const bool = oneOf('true', 'false');
const range = (max) => (value) =>
  typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value) && Number(value) <= max;
const date = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value.slice(0, 10);
const role = oneOf('admin', 'recruiter', 'developer');
const page = { page: range(10000), limit: range(100), search: text(120) };
const ordering = { sort: oneOf('createdAt', 'name'), sortOrder: oneOf('asc', 'desc') };
const people = {
  ...page,
  ...ordering,
  organizationId: id,
  affiliationId: id,
  teamId: id,
  active: bool
};
const queryRules = {
  'organizations.read': { ...page, ...ordering, suspended: bool },
  'organizations.detail': {
    teamsPage: page.page,
    adminsPage: page.page,
    recruitersPage: page.page
  },
  'activityLogs.read': {
    page: page.page,
    limit: page.limit,
    method: oneOf('POST', 'PUT', 'PATCH', 'DELETE'),
    outcome: oneOf('success', 'failure'),
    dateFrom: date,
    dateTo: date
  },
  'admins.read': people,
  'developers.read': {
    ...people,
    sort: oneOf('createdAt', 'name', 'score'),
    careerStack: text(100),
    experienceLevel: text(100)
  },
  'recruiters.read': {
    ...people,
    stack: text(100),
    joinedFrom: date,
    joinedTo: date,
    sort: oneOf('createdAt', 'name', 'activityScore', 'hiringRate'),
    sortOrder: oneOf('asc', 'desc')
  },
  'teams.read': { ...page, ...ordering, organizationId: id },
  'analytics.read': { organizationId: id, stack: text(100), role, dateFrom: date, dateTo: date },
  'capacity.read': {
    organizationId: id,
    status: oneOf('within_limit', 'near_limit', 'at_limit', 'exceeded'),
    page: page.page,
    limit: page.limit
  },
  'security.read': { dateFrom: date, dateTo: date },
  'health.read': {}
};

const accountFields = {
  name: (value) => text(120)(value) && Boolean(value.trim()),
  email: (value) => text(254)(value) && /^[^\s@]+@[^\s@]+$/.test(value.trim()),
  password: (value) => text(72)(value) && Buffer.byteLength(value, 'utf8') <= 72,
  role,
  organizationId: (value) => value === null || id(value),
  isActive: (value) => typeof value === 'boolean',
  careerStack: text(100),
  experienceLevel: text(100)
};
const bodyRules = {
  'users.create': accountFields,
  'users.update': {
    ...accountFields,
    phoneNumber: text(40),
    countryCode: text(12),
    githubUsername: text(100),
    linkedin: text(2048),
    website: text(2048),
    bio: text(5000),
    location: text(200),
    jobTitle: text(200)
  },
  'recruiters.assignTeam': { teamId: id }
};

const validObject = (value, rules) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.entries(value).every(([key, field]) => Object.hasOwn(rules, key) && rules[key](field));

const settingsRules = (shape) =>
  Object.fromEntries(
    Object.entries(shape).map(([key, sample]) => [
      key,
      typeof sample === 'object'
        ? (value) => validObject(value, settingsRules(sample))
        : (value) =>
            typeof value === typeof sample &&
            (typeof value !== 'string' || value.length <= 20000) &&
            (typeof value !== 'number' || Number.isSafeInteger(value))
    ])
  );
bodyRules['settings.update'] = settingsRules(DEFAULT_SETTINGS);

const validatePlatformRequest = (operation) => (req, res, next) => {
  const query = req.query;
  const body = req.body === undefined ? {} : req.body;
  if (
    !Object.values(req.params).every(id) ||
    !validObject(query, queryRules[operation] || {}) ||
    !validObject(body, bodyRules[operation] || {})
  ) {
    return res.status(400).json({ message: 'Invalid platform request.' });
  }
  const dates = [
    [query.dateFrom, query.dateTo],
    [query.joinedFrom, query.joinedTo]
  ];
  const analyticsEnd = query.dateTo === undefined ? Date.now() : Date.parse(query.dateTo);
  const analyticsSpan =
    query.dateFrom === undefined ? 0 : analyticsEnd - Date.parse(query.dateFrom);
  if (
    dates.some(([from, to]) => from && to && Date.parse(from) > Date.parse(to)) ||
    (['analytics.read', 'security.read'].includes(operation) &&
      (analyticsSpan < 0 || analyticsSpan > 3660 * 86400000)) ||
    (operation === 'recruiters.assignTeam' && !body.teamId)
  ) {
    return res.status(400).json({ message: 'Invalid platform request.' });
  }
  return next();
};

module.exports = { validatePlatformRequest };
