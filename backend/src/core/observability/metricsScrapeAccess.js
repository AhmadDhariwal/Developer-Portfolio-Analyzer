const { createHash, timingSafeEqual } = require('node:crypto');

const digest = (value) => createHash('sha256').update(value).digest();
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const forwardedHeader = /^(?:forwarded|x-forwarded-.*|x-real-ip|via)$/i;

function authorizeMetricsScrape(req) {
  const configured = process.env.METRICS_SCRAPE_TOKEN;
  if (configured !== undefined && configured !== '') {
    if (!/^[A-Za-z0-9._~+/-]{32,256}={0,2}$/.test(configured)) return false;
    const supplied = req.headers.authorization;
    return (
      typeof supplied === 'string' &&
      /^Bearer [A-Za-z0-9._~+/-]{32,256}={0,2}$/i.test(supplied) &&
      timingSafeEqual(digest(supplied.slice(7)), digest(configured))
    );
  }
  // Compatible with direct local development probes. An unconfigured
  // production process is closed, even behind a loopback reverse proxy.
  return (
    process.env.NODE_ENV !== 'production' &&
    loopback.has(req.socket.remoteAddress) &&
    !Object.keys(req.headers).some((name) => forwardedHeader.test(name))
  );
}

module.exports = authorizeMetricsScrape;
