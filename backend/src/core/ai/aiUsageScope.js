const { AsyncLocalStorage } = require('node:async_hooks');
const { createHmac } = require('node:crypto');

const context = new AsyncLocalStorage();
const features = new Set([
  'career-sprint',
  'github-analysis',
  'interview-prep',
  'portfolio-score',
  'recommendations',
  'resume-analysis',
  'skill-gap',
  'weekly-report',
  'workflow-skill-gap',
  'workflow-recommendations',
  'workflow-portfolio'
]);
const featureLabel = (value) => (features.has(value) ? value : 'unattributed');

function authorizedAiScope(user, source = 'request') {
  const key = process.env.AI_USAGE_SCOPE_KEY || process.env.JWT_SECRET;
  const hash = (type, id) => {
    const value = String(id || '');
    return key && /^[\da-f]{24}$/i.test(value)
      ? createHmac('sha256', key)
          .update('ai-usage:' + type + ':' + value.toLowerCase())
          .digest('hex')
      : null;
  };
  return { actor: hash('actor', user?._id), tenant: hash('tenant', user?.organizationId), source };
}

const withAuthorizedAiActor = (user, next) =>
  user ? context.run(authorizedAiScope(user), next) : next();
const getAiUsageScope = () => context.getStore();
const scopeLabel = (scope) => {
  const digest = (value) =>
    typeof value === 'string' && /^[\da-f]{64}$/.test(value) ? value : null;
  return {
    actor: digest(scope?.actor),
    tenant: digest(scope?.tenant),
    source: ['request', 'worker'].includes(scope?.source) ? scope.source : 'unattributed'
  };
};

module.exports = {
  authorizedAiScope,
  featureLabel,
  getAiUsageScope,
  scopeLabel,
  withAuthorizedAiActor
};
