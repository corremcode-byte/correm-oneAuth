import { randomBytes } from 'node:crypto';
import {
  EnvValidationError,
  isSpkiPin,
  isTestDatabase,
  validateEnv,
} from './env.schema.js';

const KEK = randomBytes(32).toString('base64');
const PEPPER = randomBytes(32).toString('base64');
const COOKIE = randomBytes(48).toString('base64url');

function validRaw(): Record<string, string> {
  return {
    NODE_ENV: 'development',
    PUBLIC_BASE_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/oneauth',
    REDIS_URL: 'redis://:p@localhost:6379/0',
    KEK_SOURCE: 'env',
    KEK,
    COOKIE_SECRETS: COOKIE,
    PASSWORD_PEPPER: PEPPER,
    JWT_ISSUER: 'http://localhost:3000',
    EMAIL_FROM: 'OneAuth <no-reply@oneauth.local>',
    EMAIL_SMTP_HOST: 'localhost',
    EMAIL_SMTP_PORT: '1025',
  };
}

function problemsOf(raw: Record<string, unknown>): string[] {
  try {
    validateEnv(raw);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return (error as EnvValidationError).problems;
  }
  throw new Error('expected validation to fail');
}

describe('validateEnv', () => {
  it('accepts a minimal valid environment and applies defaults', () => {
    const env = validateEnv(validRaw());
    expect(env.PORT).toBe(4710);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.JWT_SIGNING_ALG).toBe('ES256');
    expect(env.JWT_ACCESS_TOKEN_TTL_SECONDS).toBe(600);
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.EMAIL_SMTP_SECURE).toBe(false);
    expect(env.COOKIE_SECRETS).toEqual([COOKIE]);
    expect(env.FCM_PROJECT_ID).toBeUndefined();
  });

  it('coerces numbers, booleans and comma lists', () => {
    const env = validateEnv({
      ...validRaw(),
      PORT: '4000',
      EMAIL_SMTP_SECURE: 'true',
      CORS_ORIGINS: 'http://localhost:5173, https://admin.auth.correm.com',
      COOKIE_SECRETS: `${COOKIE},${COOKIE}x`,
    });
    expect(env.PORT).toBe(4000);
    expect(env.EMAIL_SMTP_SECURE).toBe(true);
    expect(env.CORS_ORIGINS).toEqual([
      'http://localhost:5173',
      'https://admin.auth.correm.com',
    ]);
    expect(env.COOKIE_SECRETS).toHaveLength(2);
  });

  it('lists EVERY missing required variable by name', () => {
    const problems = problemsOf({});
    for (const name of [
      'NODE_ENV',
      'PUBLIC_BASE_URL',
      'DATABASE_URL',
      'REDIS_URL',
      'KEK_SOURCE',
      'COOKIE_SECRETS',
      'PASSWORD_PEPPER',
      'JWT_ISSUER',
      'EMAIL_FROM',
      'EMAIL_SMTP_HOST',
      'EMAIL_SMTP_PORT',
    ]) {
      expect(problems).toContain(`${name}: is required but missing`);
    }
  });

  it('reports a missing enum variable as missing (not as a bad option)', () => {
    const { NODE_ENV: _n, KEK_SOURCE: _k, ...rest } = validRaw();
    const problems = problemsOf(rest);
    expect(problems).toEqual([
      'NODE_ENV: is required but missing',
      'KEK_SOURCE: is required but missing',
    ]);
  });

  it('names the list variable and the failing item number', () => {
    const problems = problemsOf({
      ...validRaw(),
      COOKIE_SECRETS: `${COOKIE},too-short`,
    });
    expect(problems).toEqual([
      'COOKIE_SECRETS: item #2 each secret must be at least 32 characters',
    ]);
  });

  it('treats empty strings as missing', () => {
    const problems = problemsOf({ ...validRaw(), DATABASE_URL: '  ' });
    expect(problems).toEqual(['DATABASE_URL: is required but missing']);
  });

  it('never includes secret values in the error message', () => {
    const badKek = randomBytes(16).toString('base64');
    const shortCookie = 'short-cookie-secret-value';
    try {
      validateEnv({
        ...validRaw(),
        KEK: badKek,
        COOKIE_SECRETS: shortCookie,
        // secret-scan:allow (made-up URL: tests the postgres-only rule)
        DATABASE_URL: 'mysql://user:topsecretpw@db/x',
      });
      throw new Error('expected failure');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(badKek);
      expect(message).not.toContain(shortCookie);
      expect(message).not.toContain('topsecretpw');
      expect(message).toContain('KEK:');
      expect(message).toContain('COOKIE_SECRETS');
      expect(message).toContain('DATABASE_URL:');
    }
  });

  it.each([
    ['KEK too short', { KEK: randomBytes(16).toString('base64') }, 'KEK'],
    ['KEK not base64', { KEK: '!!!not-base64!!!' }, 'KEK'],
    [
      'pepper too short',
      { PASSWORD_PEPPER: randomBytes(8).toString('base64') },
      'PASSWORD_PEPPER',
    ],
    ['cookie secret too short', { COOKIE_SECRETS: 'abc' }, 'COOKIE_SECRETS'],
    ['bad NODE_ENV', { NODE_ENV: 'staging' }, 'NODE_ENV'],
    ['port out of range', { PORT: '70000' }, 'PORT'],
    ['port not a number', { PORT: 'abc' }, 'PORT'],
    ['bad boolean', { EMAIL_SMTP_SECURE: 'yes' }, 'EMAIL_SMTP_SECURE'],
    ['non-postgres DB URL', { DATABASE_URL: 'mysql://x@y/z' }, 'DATABASE_URL'],
    ['non-redis URL', { REDIS_URL: 'http://localhost:6379' }, 'REDIS_URL'],
    ['bad log level', { LOG_LEVEL: 'verbose' }, 'LOG_LEVEL'],
    [
      'JWT alg other than ES256',
      { JWT_SIGNING_ALG: 'HS256' },
      'JWT_SIGNING_ALG',
    ],
    [
      'access TTL too long',
      { JWT_ACCESS_TOKEN_TTL_SECONDS: '86400' },
      'JWT_ACCESS_TOKEN_TTL_SECONDS',
    ],
    ['wildcard CORS', { CORS_ORIGINS: '*' }, 'CORS_ORIGINS'],
    [
      'CORS origin with path',
      { CORS_ORIGINS: 'http://localhost:5173/admin' },
      'CORS_ORIGINS',
    ],
  ])('rejects %s', (_label, override, field) => {
    const problems = problemsOf({ ...validRaw(), ...override });
    expect(problems.some((p) => p.startsWith(`${field}:`))).toBe(true);
  });

  it('requires KEK when KEK_SOURCE=env', () => {
    const raw = validRaw();
    delete raw.KEK;
    expect(problemsOf(raw)).toEqual(['KEK: is required when KEK_SOURCE=env']);
  });

  it('refuses NODE_ENV=test against a non-test database', () => {
    const problems = problemsOf({ ...validRaw(), NODE_ENV: 'test' });
    expect(problems[0]).toMatch(/^DATABASE_URL: NODE_ENV=test requires/);
    expect(() =>
      validateEnv({
        ...validRaw(),
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/oneauth_test',
      }),
    ).not.toThrow();
  });

  it('refuses SEED_SUPERADMIN_SKIP_POLICY=true in production', () => {
    const problems = problemsOf({
      ...validRaw(),
      NODE_ENV: 'production',
      SEED_SUPERADMIN_SKIP_POLICY: 'true',
    });
    expect(problems).toContain(
      'SEED_SUPERADMIN_SKIP_POLICY: must not be true in production',
    );
    // Outside production the flag is accepted (dev-only override).
    const dev = validateEnv({
      ...validRaw(),
      SEED_SUPERADMIN_SKIP_POLICY: 'true',
    });
    expect(dev.SEED_SUPERADMIN_SKIP_POLICY).toBe(true);
    expect(validateEnv(validRaw()).SEED_SUPERADMIN_SKIP_POLICY).toBe(false);
  });

  it('requires https PUBLIC_BASE_URL in production', () => {
    const problems = problemsOf({ ...validRaw(), NODE_ENV: 'production' });
    expect(problems).toContain('PUBLIC_BASE_URL: must use https in production');
  });

  it('keeps optional push/attestation variables optional in development', () => {
    expect(() => validateEnv(validRaw())).not.toThrow();
  });

  it('requires the whole group when part of an integration is configured', () => {
    const problems = problemsOf({ ...validRaw(), APNS_KEY_ID: 'ABC123DEFG' });
    expect(problems).toEqual(
      expect.arrayContaining([
        'APNS_TEAM_ID: is required because other APNS variables are set',
        'APNS_KEY_PATH: is required because other APNS variables are set',
        'APNS_BUNDLE_ID: is required because other APNS variables are set',
        'APNS_ENV: is required because other APNS variables are set',
      ]),
    );
  });

  it('formats a readable multi-line error', () => {
    try {
      validateEnv({});
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toMatch(
        /^Invalid environment configuration \(\d+ problems\):/,
      );
      expect(message).toContain('backend/.env.example');
    }
  });
});

describe('isTestDatabase', () => {
  it.each([
    ['postgresql://u:p@h:5432/oneauth_test', true],
    ['postgresql://u:p@h:5432/oneauth', false],
    ['postgresql://u:p@h:5432/oneauth_test_backup', false],
    ['not a url', false],
  ])('%s -> %s', (url, expected) => {
    expect(isTestDatabase(url)).toBe(expected);
  });
});

describe('Phase 7: certificate pinning variables', () => {
  const pin = (byte: number) => Buffer.alloc(32, byte).toString('base64');

  it('defaults to pinning off with no pins', () => {
    const env = validateEnv(validRaw());
    expect(env.CERT_PINNING_ENFORCE).toBe(false);
    expect(env.CERT_PINNING_SPKI_SHA256).toEqual([]);
  });

  it('accepts two pins with enforcement on', () => {
    const env = validateEnv({
      ...validRaw(),
      CERT_PINNING_ENFORCE: 'true',
      CERT_PINNING_SPKI_SHA256: `${pin(1)}, ${pin(2)}`,
    });
    expect(env.CERT_PINNING_SPKI_SHA256).toEqual([pin(1), pin(2)]);
  });

  it('requires a backup pin when enforcing', () => {
    const problems = problemsOf({
      ...validRaw(),
      CERT_PINNING_ENFORCE: 'true',
      CERT_PINNING_SPKI_SHA256: `${pin(1)},${pin(1)}`,
    });
    expect(problems.join('\n')).toMatch(/CERT_PINNING_SPKI_SHA256.*at least 2/);
  });

  it('refuses a pin that is not a base64 SHA-256 digest', () => {
    const problems = problemsOf({
      ...validRaw(),
      CERT_PINNING_SPKI_SHA256: 'abc',
    });
    expect(problems.join('\n')).toMatch(/not a base64 SHA-256 digest/);
    expect(isSpkiPin(pin(3))).toBe(true);
    expect(isSpkiPin(Buffer.alloc(31).toString('base64'))).toBe(false);
  });
});
