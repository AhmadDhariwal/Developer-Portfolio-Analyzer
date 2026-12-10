const mountPrefix = Symbol('metricMountPrefix');
const pathTemplate = /^(?:\/(?:[a-z][a-z0-9_-]*|:[a-z][a-z0-9_]*))*\/?$/i;
const literalMount = /^\/[a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)*$/;
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const unmatched = 'unmatched';

// Register only literal, source-controlled mount segments. Express baseUrl is
// a concrete request value and is used only to confirm the registered prefix.
function mountMetricsRouter(parent, path, router) {
  if (!literalMount.test(path)) throw new TypeError('Metrics router mounts must be literal paths.');
  parent.use(
    path,
    (req, _res, next) => {
      req[mountPrefix] = path;
      // Set from registration, never from matched URL segments. For nested
      // routers require the parent to have explicitly marked its own mount.
      next();
    },
    router
  );
}

function mountMetricsChild(parent, parentPath, path, router) {
  if (!literalMount.test(parentPath) || !literalMount.test(path))
    throw new TypeError('Metrics router mounts must be literal paths.');
  parent.use(
    path,
    (req, _res, next) => {
      req[mountPrefix] = req[mountPrefix] === parentPath ? parentPath + path : undefined;
      next();
    },
    router
  );
}

function routeLabel(req) {
  const template = req.route?.path;
  if (typeof template !== 'string' || !pathTemplate.test(template)) return unmatched;
  const base = req.baseUrl || '';
  const declared = req[mountPrefix] || '';
  if (base.toLowerCase() !== declared) return unmatched;
  return (declared + template).replace(/\/$/, '') || '/';
}

const methodLabel = (method) => (methods.has(method) ? method : 'OTHER');
const statusLabel = (status) => (status >= 100 && status <= 599 ? String(status) : 'other');

module.exports = { mountMetricsRouter, mountMetricsChild, routeLabel, methodLabel, statusLabel };
