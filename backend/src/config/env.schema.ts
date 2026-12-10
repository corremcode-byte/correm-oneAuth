import { z } from 'zod';

/**
 * Environment schema - single source of truth for backend configuration.
 *
 * Rules:
 * - Every variable here must also be documented in backend/.env.example.
 * - Empty strings are treated as "not set" (so `FOO=` in .env means unset).
 * - Validation errors NEVER print values (they may be secrets), only names + reasons.
 */

const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;

const booleanString = z
  .enum(['true', 'false'], { error: 'must be "true" or "false"' })
  .transform((value) => value === 'true');

const port = z.coerce
  .number({ error: 'must be a number' })
  .int('must be an integer')
  .min(1, 'must be between 1 and 65535')
  .max(65535, 'must be between 1 and 65535');

const httpUrl = z.url({
  protocol: /^https?$/,
  error: 'must be a valid http(s) URL',
});

const postgresUrl = z
  .string()
  .refine(
    (value) => /^postgres(ql)?:\/\/.+/.test(value) && URL.canParse(value),
    'must be a postgresql:// connection URL',
  );

const redisUrl = z
  .string()
  .refine(
    (value) => /^rediss?:\/\/.+/.test(value) && URL.canParse(value),
    'must be a redis:// or rediss:// URL',
  );

/** Base64 string that must decode to at least / exactly `bytes` bytes. */
const base64Key = (bytes: number, exact: boolean) =>
  z.string().refine(
    (value) => {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
      const length = Buffer.from(value, 'base64').length;
      return exact ? length === bytes : length >= bytes;
    },
    `must be base64 that decodes to ${exact ? 'exactly' : 'at least'} ${bytes} bytes`,
  );

/** base64 (standard alphabet) of exactly 32 bytes. */
export function isSpkiPin(value: string): boolean {
  return (
    /^[A-Za-z0-9+/]{43}=$/.test(value) &&
    Buffer.from(value, 'base64').length === 32
  );
}

const commaList = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0),
);

export const envSchema = z
  .object({
    // ---- Runtime ----
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: port.default(4710),
    PUBLIC_BASE_URL: httpUrl,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    CORS_ORIGINS: commaList.default([]),

    // ---- Data stores ----
    DATABASE_URL: postgresUrl,
    TEST_DATABASE_URL: postgresUrl.optional(),
    REDIS_URL: redisUrl,
    TEST_REDIS_URL: redisUrl.optional(),

    // ---- Keys and secrets ----
    KEK_SOURCE: z.enum(['env'], {
      error: 'must be "env" (secret-manager sources are added later)',
    }),
    KEK_ID: z.string().min(1).default('dev-kek-1'),
    KEK: base64Key(32, true).optional(),
    COOKIE_SECRETS: commaList.pipe(
      z
        .array(z.string().min(32, 'each secret must be at least 32 characters'))
        .min(1, 'at least one secret is required'),
    ),
    PASSWORD_PEPPER: base64Key(32, false),

    // ---- JWT (keys themselves live in the Key Service, encrypted with the KEK) ----
    JWT_ISSUER: httpUrl,
    JWT_AUDIENCE: z.string().min(1).default('oneauth-api'),
    JWT_SIGNING_ALG: z
      .enum(['ES256'], { error: 'only ES256 is allowed' })
      .default('ES256'),
    JWT_ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(600),
    JWT_KEY_ROTATION_DAYS: z.coerce.number().int().min(1).max(365).default(90),

    // ---- Passwords: Argon2id (OWASP minimum: 19 MiB, 2 iterations, p=1) ----
    ARGON2_MEMORY_KIB: z.coerce
      .number()
      .int()
      .min(19_456, 'must be at least 19456 (19 MiB, OWASP minimum)')
      .max(4_194_304)
      .default(19_456),
    ARGON2_TIME_COST: z.coerce
      .number()
      .int()
      .min(2, 'must be at least 2 (OWASP minimum)')
      .max(20)
      .default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),

    // ---- Email OTP (stored hashed in Valkey, never in the database) ----
    OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    OTP_RESEND_COOLDOWN_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(600)
      .default(60),
    OTP_MAX_RESENDS: z.coerce.number().int().min(0).max(10).default(3),

    // ---- Device registration + device-signed requests ----
    REGISTRATION_TICKET_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(1800)
      .default(600),
    DEVICE_SIGNATURE_MAX_SKEW_SECONDS: z.coerce
      .number()
      .int()
      .min(5)
      .max(300)
      .default(60),

    // ---- Email links (invite / password reset) ----
    APP_LINK_BASE_URL: httpUrl.optional(),
    INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(72),
    PASSWORD_RESET_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .max(240)
      .default(30),

    // ---- Encrypted backups (Phase 5, doc 4.7 / 9.8) ----
    /** Max ciphertext size of one backup in bytes (the JSON body limit follows it). */
    BACKUP_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(4_096)
      .max(8_388_608)
      .default(262_144),
    /** Versions kept per user (doc 4.7: "keep last N versions, e.g. 5"). */
    BACKUP_KEEP_VERSIONS: z.coerce.number().int().min(1).max(50).default(5),

    // ---- Web admin sessions (Phase 6, doc 9.9) ----
    // false only for plain-http development on a non-localhost host: the cookie
    // is then sent without Secure and without the __Host- prefix.
    ADMIN_COOKIE_SECURE: booleanString.default(true),
    // Sensitive admin actions need a fresh push re-approval within this time.
    ADMIN_REAUTH_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
    // Upper bound on rows in one audit CSV export.
    ADMIN_AUDIT_EXPORT_MAX_ROWS: z.coerce
      .number()
      .int()
      .min(100)
      .max(100_000)
      .default(50_000),

    // ---- Seed only (npm run seed): first superadmin. Never logged. ----
    SEED_SUPERADMIN_EMAIL: z.email('must be a valid email').optional(),
    SEED_SUPERADMIN_PASSWORD: z.string().optional(),
    /** Dev-only escape hatch: seed the superadmin even if the password breaks the policy. */
    SEED_SUPERADMIN_SKIP_POLICY: booleanString.default(false),

    // ---- Rate limiting (global default; auth endpoints get stricter limits) ----
    RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().min(1).default(60),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),

    // ---- Email ----
    EMAIL_PROVIDER: z.enum(['smtp']).default('smtp'),
    EMAIL_FROM: z.string().min(3),
    EMAIL_SMTP_HOST: z.string().min(1),
    EMAIL_SMTP_PORT: port,
    EMAIL_SMTP_SECURE: booleanString.default(false),
    EMAIL_SMTP_USER: z.string().optional(),
    EMAIL_SMTP_PASSWORD: z.string().optional(),

    // ---- Push approvals / challenges (doc 4.6, 9.x MFA fatigue) ----
    CHALLENGE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(30)
      .max(600)
      .default(120),
    CHALLENGE_MAX_OPEN: z.coerce.number().int().min(1).max(10).default(3),
    CHALLENGE_MAX_NUMBER_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(3),
    CHALLENGE_CREATE_LIMIT_PER_15_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),
    PUSH_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
    PUSH_RETRY_BASE_DELAY_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60_000)
      .default(2_000),
    // ---- Push: FCM (Android) - optional (pull-only approvals without it) ----
    FCM_PROJECT_ID: z.string().optional(),
    FCM_SERVICE_ACCOUNT_PATH: z.string().optional(),

    // ---- Push: APNs (iOS) - optional ----
    APNS_KEY_ID: z.string().optional(),
    APNS_TEAM_ID: z.string().optional(),
    APNS_KEY_PATH: z.string().optional(),
    APNS_BUNDLE_ID: z.string().optional(),
    APNS_ENV: z.enum(['development', 'production']).optional(),

    // ---- App attestation - optional until Phase 7 ----
    PLAY_INTEGRITY_PACKAGE_NAME: z.string().optional(),
    PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH: z.string().optional(),
    APP_ATTEST_TEAM_ID: z.string().optional(),
    APP_ATTEST_BUNDLE_ID: z.string().optional(),
    APP_ATTEST_ENV: z.enum(['development', 'production']).optional(),
    /**
     * Final phase: Android key attestation revocation status list (Google).
     * `off` disables the check (tests / air-gapped); otherwise an http(s) URL.
     */
    ATTESTATION_STATUS_URL: z
      .string()
      .trim()
      .default('https://android.googleapis.com/attestation/status')
      .refine((v) => v === 'off' || /^https?:\/\/\S+$/.test(v), {
        message: 'must be "off" or an http(s) URL',
      }),

    // ---- Phase 7: mobile TLS certificate pinning (served by GET /app/config) ----
    /** Remote switch: the app enforces the pins only when this is true. */
    CERT_PINNING_ENFORCE: booleanString.default(false),
    /** Base64 SHA-256 of the server SPKI: current key + at least one backup. */
    CERT_PINNING_SPKI_SHA256: commaList.default([]),

    // ---- Observability ----
    OTEL_EXPORTER_OTLP_ENDPOINT: httpUrl.optional(),
  })
  .superRefine((env, ctx) => {
    if (env.KEK_SOURCE === 'env' && env.KEK === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['KEK'],
        message: 'is required when KEK_SOURCE=env',
      });
    }

    // Tests must never touch a non-test database.
    if (env.NODE_ENV === 'test' && !isTestDatabase(env.DATABASE_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message:
          'NODE_ENV=test requires a database whose name ends with "_test"',
      });
    }

    if (env.NODE_ENV === 'production') {
      if (env.SEED_SUPERADMIN_SKIP_POLICY) {
        ctx.addIssue({
          code: 'custom',
          path: ['SEED_SUPERADMIN_SKIP_POLICY'],
          message: 'must not be true in production',
        });
      }
      if (!env.ADMIN_COOKIE_SECURE) {
        ctx.addIssue({
          code: 'custom',
          path: ['ADMIN_COOKIE_SECURE'],
          message: 'must be true in production',
        });
      }
      if (!env.PUBLIC_BASE_URL.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_BASE_URL'],
          message: 'must use https in production',
        });
      }
    }

    // Explicit origins only ("*" is never allowed: the admin uses credentials).
    for (const origin of env.CORS_ORIGINS) {
      if (!isOrigin(origin)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGINS'],
          message: `"${origin}" is not an origin (scheme://host[:port], no path)`,
        });
      }
    }

    // Phase 7: pins are base64 SHA-256 digests; enforcing needs a backup pin
    // (a single pin bricks every installed app when the key rotates).
    for (const pin of env.CERT_PINNING_SPKI_SHA256) {
      if (!isSpkiPin(pin)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CERT_PINNING_SPKI_SHA256'],
          message: `"${pin}" is not a base64 SHA-256 digest (44 characters)`,
        });
      }
    }
    if (
      env.CERT_PINNING_ENFORCE &&
      new Set(env.CERT_PINNING_SPKI_SHA256).size < 2
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['CERT_PINNING_SPKI_SHA256'],
        message:
          'needs at least 2 different pins (current + backup) when CERT_PINNING_ENFORCE=true',
      });
    }

    // Integration groups: either configure all variables of a group or none.
    const groups: Record<string, (keyof typeof env)[]> = {
      FCM: ['FCM_PROJECT_ID', 'FCM_SERVICE_ACCOUNT_PATH'],
      APNS: [
        'APNS_KEY_ID',
        'APNS_TEAM_ID',
        'APNS_KEY_PATH',
        'APNS_BUNDLE_ID',
        'APNS_ENV',
      ],
      PLAY_INTEGRITY: [
        'PLAY_INTEGRITY_PACKAGE_NAME',
        'PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH',
      ],
      APP_ATTEST: [
        'APP_ATTEST_TEAM_ID',
        'APP_ATTEST_BUNDLE_ID',
        'APP_ATTEST_ENV',
      ],
      EMAIL_SMTP_AUTH: ['EMAIL_SMTP_USER', 'EMAIL_SMTP_PASSWORD'],
      SEED_SUPERADMIN: ['SEED_SUPERADMIN_EMAIL', 'SEED_SUPERADMIN_PASSWORD'],
    };
    for (const [group, keys] of Object.entries(groups)) {
      const set = keys.filter((key) => env[key] !== undefined);
      if (set.length > 0 && set.length < keys.length) {
        for (const key of keys.filter((k) => env[k] === undefined)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `is required because other ${group} variables are set`,
          });
        }
      }
    }
  });

export type Env = z.output<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      [
        `Invalid environment configuration (${problems.length} problem${problems.length === 1 ? '' : 's'}):`,
        ...problems.map((problem) => `  - ${problem}`),
        'Fix backend/.env (see backend/.env.example) and restart.',
      ].join('\n'),
    );
    this.name = 'EnvValidationError';
  }
}

/**
 * Validates raw environment variables. Throws EnvValidationError listing
 * every problem (names and reasons only - never values).
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const cleaned = Object.fromEntries(
    Object.entries(raw).filter(
      ([, value]) => !(typeof value === 'string' && value.trim() === ''),
    ),
  );
  const result = envSchema.safeParse(cleaned);
  if (result.success) {
    return result.data;
  }

  const problems = result.error.issues.map((issue) => {
    // Always report the variable name (first path segment). List variables
    // (e.g. COOKIE_SECRETS) get the failing item number in the message instead.
    const name = issue.path.length > 0 ? String(issue.path[0]) : '(root)';
    const item = issue.path[1];
    // zod 4 reports a missing value as `invalid_type` (strings/numbers) or
    // `invalid_value` (enums); cross-field rules (`custom`) keep their message.
    const missing =
      issue.path.length === 1 &&
      cleaned[name] === undefined &&
      issue.code !== 'custom';
    if (missing) return `${name}: is required but missing`;
    return typeof item === 'number'
      ? `${name}: item #${item + 1} ${issue.message}`
      : `${name}: ${issue.message}`;
  });
  throw new EnvValidationError([...new Set(problems)]);
}

export function isTestDatabase(databaseUrl: string): boolean {
  try {
    const name = new URL(databaseUrl).pathname.replace(/^\//, '');
    return name.endsWith('_test');
  } catch {
    return false;
  }
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.origin === value
    );
  } catch {
    return false;
  }
}
