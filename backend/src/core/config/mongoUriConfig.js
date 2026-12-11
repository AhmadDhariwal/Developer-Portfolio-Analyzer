const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MONGODB_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/[^/\s?]+(?:[/?][^\s]*)?$/;

function resolveMongoUri(env = process.env, { required = true } = {}) {
  const rawPrimary = typeof env?.MONGODB_URI === 'string' ? env.MONGODB_URI : '';
  const rawLegacy = typeof env?.MONGO_URI === 'string' ? env.MONGO_URI : '';

  if (CONTROL_CHARS.test(rawPrimary) || CONTROL_CHARS.test(rawLegacy)) {
    throw Object.assign(
      new Error('Invalid database configuration format. Control characters are not allowed.'),
      { code: 'MONGODB_CONFIG_INVALID' }
    );
  }

  const primary = rawPrimary.trim();
  const legacy = rawLegacy.trim();

  if (!primary && !legacy) {
    if (!required) {
      return { uri: null, source: null, legacyFallback: false };
    }
    throw Object.assign(new Error('Required database configuration is missing. Set MONGODB_URI.'), {
      code: 'MONGODB_CONFIG_MISSING'
    });
  }

  if (primary && legacy && primary !== legacy) {
    throw Object.assign(
      new Error(
        'Conflicting database configuration: MONGODB_URI and legacy MONGO_URI differ. Configure MONGODB_URI only or set both to the same target.'
      ),
      { code: 'MONGODB_CONFIG_CONFLICT' }
    );
  }

  const uri = primary || legacy;
  const source = primary ? 'MONGODB_URI' : 'MONGO_URI';
  const legacyFallback = !primary && Boolean(legacy);

  if (!MONGODB_URI_PATTERN.test(uri)) {
    throw Object.assign(
      new Error(
        'Invalid database configuration format. Expected a valid mongodb:// or mongodb+srv:// URI.'
      ),
      { code: 'MONGODB_CONFIG_INVALID' }
    );
  }

  return { uri, source, legacyFallback };
}

function sanitizeMongoErrorMessage(error, fallback = 'Database operation failed.') {
  const raw =
    typeof error?.message === 'string' && error.message.trim()
      ? error.message.trim().replace(/\s+/g, ' ')
      : fallback;
  return raw
    .replace(/mongodb(?:\+srv)?:\/\/[^\s'"<>]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/([^\s:/'"<>]+):([^\s@'"<>]+)@/g, '[REDACTED_CREDENTIALS]@');
}

module.exports = {
  MONGODB_URI_PATTERN,
  resolveMongoUri,
  sanitizeMongoErrorMessage
};
