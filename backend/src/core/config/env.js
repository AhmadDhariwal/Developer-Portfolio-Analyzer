const { z } = require('zod');
const { newsEnvShape, validateNewsRelationships } = require('../../modules/news/config/newsConfig');
const { resolveMongoUri } = require('./mongoUriConfig');
const { parseWorkerMetricsConfig } = require('../observability/workerMetricsServer');

const envSchema = z.object({
  ...newsEnvShape,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  JWT_SECRET: z.string().min(8),
  JWT_EXPIRES_IN: z.string().default('20h'),
  JWT_ISSUER: z.string().default('devinsight-api'),
  JWT_AUDIENCE: z.string().default('devinsight-web'),
  SETTINGS_ENCRYPTION_KEY: z.string().optional(),
  REDIS_URL: z.string().optional(),
  UPSTASH_REDIS_HOST: z.string().optional(),
  UPSTASH_REDIS_PORT: z.coerce.number().int().positive().max(65535).optional(),
  UPSTASH_REDIS_TOKEN: z.string().optional(),
  INTERVIEW_QUESTION_INGEST_CRON: z.string().optional(),
  SECURITY_STRICT_ENV: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().default('developer-portfolio-analyzer-api'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  METRICS_ALERT_LATENCY_MS: z.coerce.number().int().positive().default(1800),
  METRICS_ALERT_ERROR_RATE: z.coerce.number().min(0).max(1).default(0.2),
  NEWS_API_KEY: z.string().optional(),
  GNEWS_API_KEY: z.string().optional(),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASS: z.string().optional(),
  TWILIO_SID: z.string().optional(),
  TWILIO_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(),
  MONGODB_URI: z.string().optional(),
  MONGO_URI: z.string().optional(),
  WORKER_METRICS_HOST: z.string().optional(),
  WORKER_METRICS_PORT: z.string().optional()
});

const validateEnv = () => {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Environment validation failed: ${issues.join('; ')}`);
  }

  const mongoConfig = resolveMongoUri(process.env);
  parseWorkerMetricsConfig(process.env);
  require('../storage/b2ObjectStorageService').configuration(process.env);
  const env = { ...parsed.data, MONGODB_URI: mongoConfig.uri };
  if (mongoConfig.legacyFallback) {
    console.warn(
      '[config] MONGO_URI is deprecated; set MONGODB_URI as the canonical database variable.'
    );
  }
  validateNewsRelationships(env);
  const fs = require('node:fs');
  const path = require('node:path');
  const filename = path.resolve(__dirname, '../../../.env');
  const audit = require('../../modules/news/config/newsConfig').auditNewsConfiguration(
    process.env,
    fs.existsSync(filename) ? fs.readFileSync(filename, 'utf8') : ''
  );
  if (audit.missing.length || audit.deprecated.length)
    console.warn('[news config]', JSON.stringify(audit));
  const weakSecret = String(env.JWT_SECRET || '').length < 24;
  const strictMode = String(env.SECURITY_STRICT_ENV || '').toLowerCase() === 'true';

  if (weakSecret && strictMode) {
    throw new Error('JWT_SECRET is too weak. Use at least 24 characters in strict mode.');
  }

  if (weakSecret) {
    console.warn('[security] JWT_SECRET appears weak. Use 24+ chars for production hardening.');
  }

  console.log(
    `[config] env loaded: NODE_ENV=${env.NODE_ENV}, PORT=${env.PORT}, JWT_ISSUER=${env.JWT_ISSUER}, JWT_AUDIENCE=${env.JWT_AUDIENCE}, JWT_SECRET=configured, DB=configured`
  );
  return env;
};

module.exports = { validateEnv };
