import type { EditablePolicies } from '../api/types';

/** Same limits as backend/src/policies/policy.schema.ts (server validates again). */
export const LIMITS = {
  maxDevices: [1, 10],
  'passwordPolicy.minLength': [8, 64],
  'passwordPolicy.maxLength': [64, 1024],
  'lockoutPolicy.maxFailedAttempts': [3, 50],
  'lockoutPolicy.baseLockSeconds': [1, 3600],
  'lockoutPolicy.maxLockSeconds': [60, 86_400],
  'lockoutPolicy.approvalMaxDenials': [2, 50],
  'lockoutPolicy.notMeLockSeconds': [60, 86_400],
  'sessionPolicy.adminIdleMinutes': [5, 15],
  'sessionPolicy.adminAbsoluteHours': [1, 12],
  'sessionPolicy.refreshIdleDays': [1, 90],
  'sessionPolicy.refreshAbsoluteDays': [1, 365],
  'recoveryPolicy.assistedDelayHours': [1, 720],
  'recoveryPolicy.requestTtlHours': [24, 2160],
  'recoveryPolicy.ticketTtlHours': [1, 168],
} as const;

/** Phase 7 risk rules: same limits as backend riskPolicySchema. */
export const RISK_LIMITS = {
  'riskPolicy.denialAlertThreshold': [2, 100],
  'riskPolicy.denialWindowMinutes': [5, 1440],
  'riskPolicy.deviceBurstThreshold': [2, 50],
  'riskPolicy.deviceBurstWindowMinutes': [5, 10_080],
  'riskPolicy.impossibleTravelWindowMinutes': [5, 1440],
  'riskPolicy.stuffingAccountsPerIp': [3, 1000],
  'riskPolicy.stuffingIpsPerAccount': [3, 1000],
  'riskPolicy.stuffingWindowMinutes': [5, 1440],
  'riskPolicy.stuffingLockMinutes': [1, 1440],
  'riskPolicy.alertEmailIntervalMinutes': [1, 1440],
} as const;

export const ALL_LIMITS = { ...LIMITS, ...RISK_LIMITS } as const;

export type LimitKey = keyof typeof ALL_LIMITS;

const SEMVER = /^\d+\.\d+\.\d+$/;
const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;

export function readPath(p: EditablePolicies, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], p);
}

export function validatePolicies(p: EditablePolicies): Record<string, string> {
  const errors: Record<string, string> = {};
  const limits = p.riskPolicy ? ALL_LIMITS : LIMITS;
  for (const [path, [min, max]] of Object.entries(limits)) {
    const value = readPath(p, path);
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      errors[path] = `Enter a whole number from ${min} to ${max}.`;
    }
  }
  if (
    !errors['lockoutPolicy.baseLockSeconds'] &&
    p.lockoutPolicy.baseLockSeconds > p.lockoutPolicy.maxLockSeconds
  ) {
    errors['lockoutPolicy.baseLockSeconds'] = 'Must not be longer than the maximum lock.';
  }
  if (
    !errors['sessionPolicy.refreshIdleDays'] &&
    p.sessionPolicy.refreshIdleDays > p.sessionPolicy.refreshAbsoluteDays
  ) {
    errors['sessionPolicy.refreshIdleDays'] = 'Must not be longer than the absolute lifetime.';
  }
  for (const platform of ['android', 'ios'] as const) {
    if (!SEMVER.test(p.minAppVersion[platform]))
      errors[`minAppVersion.${platform}`] = 'Use MAJOR.MINOR.PATCH, e.g. 1.4.0.';
  }
  if (p.allowedEmailDomains.length > 50) errors.allowedEmailDomains = 'At most 50 domains.';
  return errors;
}

export function normaliseDomain(value: string): { domain: string | null; error: string | null } {
  const domain = value.trim().toLowerCase().replace(/^@/, '');
  if (!domain) return { domain: null, error: null };
  if (!DOMAIN.test(domain)) return { domain: null, error: 'Enter a domain like correm.com.' };
  return { domain, error: null };
}

const GROUP_LABELS: Record<keyof EditablePolicies, string> = {
  selfSignup: 'Self sign-up',
  allowedEmailDomains: 'Allowed email domains',
  maxDevices: 'Max devices per user',
  attestationMode: 'Attestation mode',
  passwordPolicy: 'Password rules',
  lockoutPolicy: 'Lockout rules',
  sessionPolicy: 'Session timeouts',
  minAppVersion: 'Minimum app versions',
  recoveryPolicy: 'Assisted recovery',
  riskPolicy: 'Risk & abuse rules',
};

export function changedGroups(before: EditablePolicies, after: EditablePolicies): string[] {
  return (Object.keys(GROUP_LABELS) as Array<keyof EditablePolicies>)
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((key) => GROUP_LABELS[key]);
}
