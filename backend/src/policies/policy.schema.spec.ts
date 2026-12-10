import {
  allowedDomainsSchema,
  compareVersions,
  DEFAULT_POLICIES,
  lockoutPolicySchema,
  minAppVersionSchema,
  parseJsonPolicy,
  passwordPolicySchema,
  sessionPolicySchema,
  riskPolicySchema,
  updatePoliciesSchema,
} from './policy.schema.js';

describe('DEFAULT_POLICIES', () => {
  it('matches the research doc defaults', () => {
    expect(DEFAULT_POLICIES).toEqual({
      id: null,
      selfSignup: false,
      allowedEmailDomains: [],
      maxDevices: 3,
      attestationMode: 'off',
      passwordPolicy: { minLength: 12, maxLength: 128, blocklist: true },
      lockoutPolicy: {
        maxFailedAttempts: 5,
        baseLockSeconds: 60,
        maxLockSeconds: 900,
        ipMaxFailedAttempts: 20,
        ipWindowSeconds: 900,
        approvalMaxDenials: 3,
        approvalDenialWindowSeconds: 900,
        approvalLockSeconds: 900,
        notMeLockSeconds: 1_800,
      },
      sessionPolicy: {
        refreshIdleDays: 30,
        refreshAbsoluteDays: 180,
        refreshReuseGraceSeconds: 10,
        adminIdleMinutes: 15,
        adminAbsoluteHours: 12,
      },
      minAppVersion: { android: '0.0.0', ios: '0.0.0' },
      recoveryPolicy: {
        assistedDelayHours: 24,
        requestTtlHours: 168,
        ticketTtlHours: 48,
      },
      riskPolicy: {
        enabled: true,
        denialAlertThreshold: 5,
        denialWindowMinutes: 60,
        deviceBurstThreshold: 3,
        deviceBurstWindowMinutes: 1_440,
        impossibleTravelEnabled: true,
        impossibleTravelWindowMinutes: 60,
        stuffingAccountsPerIp: 10,
        stuffingIpsPerAccount: 10,
        stuffingWindowMinutes: 15,
        stuffingLockMinutes: 30,
        alertEmailEnabled: true,
        alertEmailIntervalMinutes: 30,
      },
    });
  });
});

describe('Phase 7: riskPolicySchema', () => {
  it('fills missing fields with defaults', () => {
    expect(riskPolicySchema.parse({ stuffingLockMinutes: 5 })).toEqual({
      ...DEFAULT_POLICIES.riskPolicy,
      stuffingLockMinutes: 5,
    });
  });

  it.each([
    ['threshold below 2', { denialAlertThreshold: 1 }],
    ['stuffing per IP below 3', { stuffingAccountsPerIp: 2 }],
    ['lock 0 minutes', { stuffingLockMinutes: 0 }],
    ['window of a week for travel', { impossibleTravelWindowMinutes: 10_080 }],
    ['not a boolean', { enabled: 'yes' }],
  ])('rejects %s', (_label, value) => {
    expect(riskPolicySchema.safeParse(value).success).toBe(false);
  });
});

describe('passwordPolicySchema', () => {
  it('fills missing fields with defaults', () => {
    expect(passwordPolicySchema.parse({ minLength: 16 })).toEqual({
      minLength: 16,
      maxLength: 128,
      blocklist: true,
    });
  });

  it.each([
    ['minLength below 8', { minLength: 7 }],
    ['minLength above 64', { minLength: 65 }],
    ['maxLength below 64 (NIST)', { maxLength: 63 }],
    ['maxLength above 1024', { maxLength: 1025 }],
    ['non-integer minLength', { minLength: 12.5 }],
    ['string minLength', { minLength: '12' }],
    ['non-boolean blocklist', { blocklist: 'yes' }],
  ])('rejects %s', (_label, value) => {
    expect(passwordPolicySchema.safeParse(value).success).toBe(false);
  });

  it('accepts the boundaries', () => {
    expect(
      passwordPolicySchema.safeParse({ minLength: 8, maxLength: 64 }).success,
    ).toBe(true);
    expect(
      passwordPolicySchema.safeParse({ minLength: 64, maxLength: 1024 })
        .success,
    ).toBe(true);
  });
});

describe('lockoutPolicySchema / sessionPolicySchema', () => {
  it.each([
    [{ maxFailedAttempts: 2 }],
    [{ maxFailedAttempts: 51 }],
    [{ baseLockSeconds: 0 }],
    [{ maxLockSeconds: 59 }],
    [{ ipMaxFailedAttempts: 4 }],
    [{ ipWindowSeconds: 86_401 }],
    [{ approvalMaxDenials: 1 }],
    [{ approvalLockSeconds: 30 }],
    [{ notMeLockSeconds: 86_401 }],
  ])('lockout rejects out-of-range %j', (value) => {
    expect(lockoutPolicySchema.safeParse(value).success).toBe(false);
  });

  it.each([
    [{ refreshIdleDays: 0 }],
    [{ refreshAbsoluteDays: 366 }],
    [{ refreshReuseGraceSeconds: 61 }],
  ])('session rejects out-of-range %j', (value) => {
    expect(sessionPolicySchema.safeParse(value).success).toBe(false);
  });
});

describe('minAppVersionSchema', () => {
  it('accepts MAJOR.MINOR.PATCH', () => {
    expect(minAppVersionSchema.parse({ android: '1.2.3' })).toEqual({
      android: '1.2.3',
      ios: '0.0.0',
    });
  });

  it.each(['1.2', '1.2.3-beta', 'v1.2.3', '', '1.2.3.4'])(
    'rejects %j',
    (version) => {
      expect(minAppVersionSchema.safeParse({ android: version }).success).toBe(
        false,
      );
    },
  );
});

describe('allowedDomainsSchema', () => {
  it('trims and lower-cases domains', () => {
    expect(
      allowedDomainsSchema.parse([' Correm.COM ', 'sub.example.co.in']),
    ).toEqual(['correm.com', 'sub.example.co.in']);
  });

  it.each([
    'not a domain',
    'correm',
    '@correm.com',
    'correm.c',
    'http://correm.com',
  ])('rejects %j', (domain) => {
    expect(allowedDomainsSchema.safeParse([domain]).success).toBe(false);
  });
});

describe('parseJsonPolicy', () => {
  it('returns parsed data with valid: true for a valid value', () => {
    expect(
      parseJsonPolicy(passwordPolicySchema, {
        minLength: 14,
        maxLength: 200,
        blocklist: false,
      }),
    ).toEqual({
      value: { minLength: 14, maxLength: 200, blocklist: false },
      valid: true,
    });
  });

  it('fills defaults for a partial value', () => {
    expect(parseJsonPolicy(passwordPolicySchema, { minLength: 20 })).toEqual({
      value: { minLength: 20, maxLength: 128, blocklist: true },
      valid: true,
    });
  });

  it.each([null, undefined])(
    'treats %j as an empty object (all defaults, valid)',
    (value) => {
      expect(parseJsonPolicy(passwordPolicySchema, value)).toEqual({
        value: DEFAULT_POLICIES.passwordPolicy,
        valid: true,
      });
    },
  );

  it.each([
    ['an out-of-range value (would weaken the rule)', { minLength: 4 }],
    ['a wrong type', { minLength: 'twelve' }],
    ['a JSON string', 'oops'],
    ['a number', 42],
    ['an array', [1, 2, 3]],
  ])('falls back to ALL defaults with valid: false for %s', (_label, value) => {
    expect(parseJsonPolicy(passwordPolicySchema, value)).toEqual({
      value: DEFAULT_POLICIES.passwordPolicy,
      valid: false,
    });
  });

  it('falls back for the other object schemas too', () => {
    expect(
      parseJsonPolicy(lockoutPolicySchema, { maxFailedAttempts: 0 }),
    ).toEqual({
      value: DEFAULT_POLICIES.lockoutPolicy,
      valid: false,
    });
    expect(parseJsonPolicy(sessionPolicySchema, 'bad')).toEqual({
      value: DEFAULT_POLICIES.sessionPolicy,
      valid: false,
    });
    expect(parseJsonPolicy(minAppVersionSchema, { ios: 'latest' })).toEqual({
      value: DEFAULT_POLICIES.minAppVersion,
      valid: false,
    });
  });

  it('parses a valid domain list', () => {
    expect(parseJsonPolicy(allowedDomainsSchema, ['Correm.com'])).toEqual({
      value: ['correm.com'],
      valid: true,
    });
  });

  // Regression (fixed): policy.schema.ts:97 - the fallback is `schema.parse({})`, which only
  // works for OBJECT schemas. allowedDomainsSchema is an ARRAY schema, so for
  // an invalid domain list (or a null jsonb value, which becomes `{}`) the
  // fallback itself throws a ZodError instead of returning the default `[]`.
  // PoliciesService.get() therefore throws for every request once one bad
  // domain is stored, instead of "falling back to safe defaults".
  it.each([
    ['an invalid domain entry', ['not a domain']],
    ['a non-array value', { domain: 'correm.com' }],
    ['null', null],
  ])('falls back to [] for an invalid domain list (%s)', (_label, value) => {
    expect(parseJsonPolicy(allowedDomainsSchema, value)).toEqual({
      value: [],
      valid: false,
    });
  });
});

describe('compareVersions', () => {
  it.each([
    ['1.2.3', '1.2.3', 0],
    ['0.0.0', '0.0.0', 0],
    ['1.2', '1.2.0', 0],
  ])('%s vs %s is equal', (a, b) => {
    expect(compareVersions(a, b)).toBe(0);
  });

  it.each([
    ['1.2.4', '1.2.3'],
    ['1.3.0', '1.2.99'],
    ['2.0.0', '1.99.99'],
    ['1.10.0', '1.9.9'], // numeric, not lexical
    ['10.0.0', '9.0.0'],
  ])('%s is newer than %s', (newer, older) => {
    expect(compareVersions(newer, older)).toBeGreaterThan(0);
    expect(compareVersions(older, newer)).toBeLessThan(0);
  });

  it('treats non-numeric parts as 0', () => {
    expect(compareVersions('x.y.z', '0.0.0')).toBe(0);
    expect(compareVersions('1.x.5', '1.0.5')).toBe(0);
  });

  it('ignores parts after PATCH', () => {
    expect(compareVersions('1.2.3.9', '1.2.3')).toBe(0);
  });
});

describe('Phase 6: updatePoliciesSchema (PUT /admin/policies)', () => {
  const valid = {
    selfSignup: true,
    allowedEmailDomains: ['correm.com', 'correm-labs.com'],
    maxDevices: 3,
    attestationMode: 'monitor',
    passwordPolicy: { minLength: 14, maxLength: 128, blocklist: true },
    lockoutPolicy: lockoutPolicySchema.parse({}),
    sessionPolicy: sessionPolicySchema.parse({}),
    minAppVersion: { android: '1.2.0', ios: '1.2.0' },
    recoveryPolicy: {
      assistedDelayHours: 24,
      requestTtlHours: 168,
      ticketTtlHours: 48,
    },
  };

  it('Phase 7: riskPolicy is optional, strict when present', () => {
    expect(updatePoliciesSchema.parse(valid).riskPolicy).toBeUndefined();
    expect(
      updatePoliciesSchema.parse({
        ...valid,
        riskPolicy: { ...riskPolicySchema.parse({}), stuffingLockMinutes: 60 },
      }).riskPolicy?.stuffingLockMinutes,
    ).toBe(60);
    expect(
      updatePoliciesSchema.safeParse({
        ...valid,
        riskPolicy: { ...riskPolicySchema.parse({}), extra: 1 },
      }).success,
    ).toBe(false);
  });

  it('accepts a full, valid policy (domains are lower-cased)', () => {
    const parsed = updatePoliciesSchema.parse({
      ...valid,
      allowedEmailDomains: ['Correm.COM'],
    });
    expect(parsed.allowedEmailDomains).toEqual(['correm.com']);
  });

  it.each([
    ['unknown top-level key', { extra: 1 }],
    [
      'unknown nested key',
      { passwordPolicy: { ...valid.passwordPolicy, special: true } },
    ],
    ['missing group', { lockoutPolicy: undefined }],
    ['maxDevices 0', { maxDevices: 0 }],
    ['maxDevices 11', { maxDevices: 11 }],
    ['attestation "strict"', { attestationMode: 'strict' }],
    ['bad domain', { allowedEmailDomains: ['not a domain'] }],
    ['repeated domain', { allowedEmailDomains: ['a.com', 'A.com'] }],
    [
      '51 domains',
      {
        allowedEmailDomains: Array.from({ length: 51 }, (_, i) => `d${i}.com`),
      },
    ],
    [
      'maxLength 63',
      { passwordPolicy: { minLength: 14, maxLength: 63, blocklist: true } },
    ],
    [
      'password min 7',
      { passwordPolicy: { ...valid.passwordPolicy, minLength: 7 } },
    ],
    [
      'baseLock > maxLock',
      {
        lockoutPolicy: {
          ...valid.lockoutPolicy,
          baseLockSeconds: 3600,
          maxLockSeconds: 600,
        },
      },
    ],
    [
      'refresh idle > absolute',
      {
        sessionPolicy: {
          ...valid.sessionPolicy,
          refreshIdleDays: 90,
          refreshAbsoluteDays: 30,
        },
      },
    ],
    [
      'admin idle 16 min (NIST AAL3 max 15)',
      { sessionPolicy: { ...valid.sessionPolicy, adminIdleMinutes: 16 } },
    ],
    [
      'admin absolute 13 h (max 12)',
      { sessionPolicy: { ...valid.sessionPolicy, adminAbsoluteHours: 13 } },
    ],
    [
      'admin idle 4 min',
      { sessionPolicy: { ...valid.sessionPolicy, adminIdleMinutes: 4 } },
    ],
    [
      'bad min app version',
      { minAppVersion: { android: '1.2', ios: '1.2.0' } },
    ],
    ['string number', { maxDevices: '3' }],
  ])('rejects %s', (_label, patch) => {
    expect(updatePoliciesSchema.safeParse({ ...valid, ...patch }).success).toBe(
      false,
    );
  });
});
