import { z } from 'zod';

/**
 * Typed view of the single security_policies row (research doc 8.2 / B8).
 * The jsonb columns are validated here; invalid or missing values fall back to
 * the safe defaults below, so a bad edit can never weaken the rules silently.
 */

export const passwordPolicySchema = z.object({
  /** Doc 9.2: 12-character minimum (password always paired with a device factor). */
  minLength: z.number().int().min(8).max(64).default(12),
  /** NIST: allow at least 64 characters. */
  maxLength: z.number().int().min(64).max(1024).default(128),
  /** Check against the bundled common-password list (doc 9.10). */
  blocklist: z.boolean().default(true),
});

export const lockoutPolicySchema = z.object({
  /** Failed logins before the account is delayed. */
  maxFailedAttempts: z.number().int().min(3).max(50).default(5),
  /** First delay; doubles with each further failure (progressive, never permanent). */
  baseLockSeconds: z.number().int().min(1).max(3600).default(60),
  /** Upper bound for the delay. */
  maxLockSeconds: z.number().int().min(60).max(86_400).default(900),
  /** Failed logins from one IP (any account) within ipWindowSeconds before delays start. */
  ipMaxFailedAttempts: z.number().int().min(5).max(1000).default(20),
  ipWindowSeconds: z.number().int().min(60).max(86_400).default(900),
  /**
   * MFA fatigue (doc 9.x): push denials within approvalDenialWindowSeconds
   * before the account is locked for approvalLockSeconds.
   */
  approvalMaxDenials: z.number().int().min(2).max(50).default(3),
  approvalDenialWindowSeconds: z
    .number()
    .int()
    .min(60)
    .max(86_400)
    .default(900),
  approvalLockSeconds: z.number().int().min(60).max(86_400).default(900),
  /** "This wasn't me" locks the account at once (doc 4.6) for this long. */
  notMeLockSeconds: z.number().int().min(60).max(86_400).default(1_800),
});

export const sessionPolicySchema = z.object({
  /** Doc 4.10: refresh token idle lifetime 30 days. */
  refreshIdleDays: z.number().int().min(1).max(90).default(30),
  /** Doc 4.10: absolute lifetime 180 days. */
  refreshAbsoluteDays: z.number().int().min(1).max(365).default(180),
  /** Doc 9.3: a refresh token reused within this window is a benign race, not theft. */
  refreshReuseGraceSeconds: z.number().int().min(0).max(60).default(10),
});

const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'must be MAJOR.MINOR.PATCH');

export const minAppVersionSchema = z.object({
  android: semver.default('0.0.0'),
  ios: semver.default('0.0.0'),
});

export const allowedDomainsSchema = z.array(
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'must be a domain like correm.com'),
);

export type PasswordPolicy = z.output<typeof passwordPolicySchema>;
export type LockoutPolicy = z.output<typeof lockoutPolicySchema>;
export type SessionPolicy = z.output<typeof sessionPolicySchema>;
export type MinAppVersion = z.output<typeof minAppVersionSchema>;

export interface SecurityPolicies {
  id: string | null;
  selfSignup: boolean;
  allowedEmailDomains: string[];
  maxDevices: number;
  attestationMode: 'off' | 'monitor' | 'enforce';
  passwordPolicy: PasswordPolicy;
  lockoutPolicy: LockoutPolicy;
  sessionPolicy: SessionPolicy;
  minAppVersion: MinAppVersion;
}

/** Values used by the seed and whenever the row is missing (doc defaults). */
export const DEFAULT_POLICIES: SecurityPolicies = {
  id: null,
  selfSignup: false,
  allowedEmailDomains: [],
  maxDevices: 3,
  attestationMode: 'off',
  passwordPolicy: passwordPolicySchema.parse({}),
  lockoutPolicy: lockoutPolicySchema.parse({}),
  sessionPolicy: sessionPolicySchema.parse({}),
  minAppVersion: minAppVersionSchema.parse({}),
};

/** Parses a jsonb value; falls back to defaults on invalid data. */
export function parseJsonPolicy<T extends z.ZodType>(
  schema: T,
  value: unknown,
  /** Value used when the stored one is invalid (default: the schema defaults). */
  fallback?: z.output<T>,
): { value: z.output<T>; valid: boolean } {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return { value: parsed.data, valid: true };
  // Array schemas (domain list) cannot build their default from parse({}).
  const safeDefault =
    fallback ??
    (schema instanceof z.ZodArray ? ([] as z.output<T>) : schema.parse({}));
  return { value: safeDefault, valid: false };
}

/** Compares MAJOR.MINOR.PATCH versions; returns <0, 0 or >0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
