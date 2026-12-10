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
  /**
   * Phase 6 - web admin session (doc 4.10 / 9.9, NIST AAL3): idle at most
   * 15 min, absolute at most 12 h. Policies can only shorten them.
   */
  adminIdleMinutes: z.number().int().min(5).max(15).default(15),
  adminAbsoluteHours: z.number().int().min(1).max(12).default(12),
});

/**
 * Phase 5 - superadmin-assisted recovery (doc 4.8 / 9.12: "superadmin-assisted
 * flow with delay, notifications"). Recovery must never be easier than login.
 */
export const recoveryPolicySchema = z.object({
  /** A superadmin can approve a request only after this delay (doc 4.8). */
  assistedDelayHours: z.number().int().min(1).max(720).default(24),
  /** A request nobody decided expires after this time. */
  requestTtlHours: z.number().int().min(24).max(2_160).default(168),
  /** The one-time recovery ticket mailed on approval is valid this long. */
  ticketTtlHours: z.number().int().min(1).max(168).default(48),
});

/**
 * Phase 7 - risk / abuse rules (doc 9.x). Every rule writes an audit event,
 * shows up as an alert on the admin dashboard and (rate-limited) emails every
 * superadmin. Only credential stuffing blocks (a temporary IP / account lock);
 * the others are signals for a human.
 */
export const riskPolicySchema = z.object({
  /** Master switch for every rule below. */
  enabled: z.boolean().default(true),
  /** Push denials by one user within the window that raise an alert. */
  denialAlertThreshold: z.number().int().min(2).max(100).default(5),
  denialWindowMinutes: z.number().int().min(5).max(1_440).default(60),
  /** Devices registered by one user within the window that raise an alert. */
  deviceBurstThreshold: z.number().int().min(2).max(50).default(3),
  deviceBurstWindowMinutes: z.number().int().min(5).max(10_080).default(1_440),
  /**
   * Best-effort impossible travel WITHOUT GeoIP: a sign-in / token refresh from
   * a different network (IPv4 /16, IPv6 /48) within this many minutes of the
   * previous one is reported (alert only, never blocks).
   */
  impossibleTravelEnabled: z.boolean().default(true),
  impossibleTravelWindowMinutes: z.number().int().min(5).max(1_440).default(60),
  /** Credential stuffing: distinct accounts failing from one IP ... */
  stuffingAccountsPerIp: z.number().int().min(3).max(1_000).default(10),
  /** ... or distinct IPs failing on one account, within the window ... */
  stuffingIpsPerAccount: z.number().int().min(3).max(1_000).default(10),
  stuffingWindowMinutes: z.number().int().min(5).max(1_440).default(15),
  /** ... locks that IP / account for this long. */
  stuffingLockMinutes: z.number().int().min(1).max(1_440).default(30),
  /** Alert emails to superadmins: at most one per rule per interval. */
  alertEmailEnabled: z.boolean().default(true),
  alertEmailIntervalMinutes: z.number().int().min(1).max(1_440).default(30),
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

/**
 * Phase 6: the whole policy as edited in the web admin (PUT /admin/policies).
 * Every group is strict (unknown keys are refused) and fully specified.
 */
export const updatePoliciesSchema = z
  .object({
    selfSignup: z.boolean(),
    allowedEmailDomains: allowedDomainsSchema
      .max(50)
      .refine(
        (list) => new Set(list).size === list.length,
        'must not repeat a domain',
      ),
    maxDevices: z.number().int().min(1).max(10),
    attestationMode: z.enum(['off', 'monitor', 'enforce']),
    passwordPolicy: passwordPolicySchema.strict(),
    lockoutPolicy: lockoutPolicySchema.strict(),
    sessionPolicy: sessionPolicySchema.strict(),
    minAppVersion: minAppVersionSchema.strict(),
    recoveryPolicy: recoveryPolicySchema.strict(),
    /** Phase 7: optional so older admin clients keep working (omitted = unchanged). */
    riskPolicy: riskPolicySchema.strict().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.passwordPolicy.minLength > value.passwordPolicy.maxLength) {
      ctx.addIssue({
        code: 'custom',
        path: ['passwordPolicy', 'minLength'],
        message: 'must not be greater than maxLength',
      });
    }
    if (
      value.lockoutPolicy.baseLockSeconds > value.lockoutPolicy.maxLockSeconds
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['lockoutPolicy', 'baseLockSeconds'],
        message: 'must not be greater than maxLockSeconds',
      });
    }
    if (
      value.sessionPolicy.refreshIdleDays >
      value.sessionPolicy.refreshAbsoluteDays
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['sessionPolicy', 'refreshIdleDays'],
        message: 'must not be greater than refreshAbsoluteDays',
      });
    }
  });
export type UpdatePoliciesInput = z.output<typeof updatePoliciesSchema>;

export type PasswordPolicy = z.output<typeof passwordPolicySchema>;
export type LockoutPolicy = z.output<typeof lockoutPolicySchema>;
export type SessionPolicy = z.output<typeof sessionPolicySchema>;
export type MinAppVersion = z.output<typeof minAppVersionSchema>;
export type RecoveryPolicy = z.output<typeof recoveryPolicySchema>;
export type RiskPolicy = z.output<typeof riskPolicySchema>;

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
  recoveryPolicy: RecoveryPolicy;
  riskPolicy: RiskPolicy;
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
  recoveryPolicy: recoveryPolicySchema.parse({}),
  riskPolicy: riskPolicySchema.parse({}),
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
