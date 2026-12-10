import { Logger } from '@nestjs/common';
import { PoliciesService } from './policies.service.js';
import { DEFAULT_POLICIES } from './policy.schema.js';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '01890a5d-ac96-774b-bcce-b302099a8057',
    selfSignup: true,
    allowedEmailDomains: ['correm.com'],
    maxDevices: 5,
    attestationMode: 'monitor',
    passwordPolicy: { minLength: 14, maxLength: 200, blocklist: true },
    lockoutPolicy: { maxFailedAttempts: 10 },
    sessionPolicy: { refreshIdleDays: 14 },
    minAppVersion: { android: '1.2.3', ios: '2.0.0' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    updatedBy: null,
    ...overrides,
  };
}

function setup(row: unknown = makeRow()) {
  const prisma = {
    securityPolicy: { findFirst: vi.fn().mockResolvedValue(row) },
  };
  return {
    service: new PoliciesService(prisma as never),
    findFirst: prisma.securityPolicy.findFirst,
  };
}

describe('PoliciesService', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the oldest policy row', async () => {
    const { service, findFirst } = setup();
    await service.get();
    expect(findFirst).toHaveBeenCalledWith({ orderBy: { createdAt: 'asc' } });
  });

  it('maps the row and fills missing json fields with defaults', async () => {
    const { service } = setup();
    expect(await service.get()).toEqual({
      id: '01890a5d-ac96-774b-bcce-b302099a8057',
      selfSignup: true,
      allowedEmailDomains: ['correm.com'],
      maxDevices: 5,
      attestationMode: 'monitor',
      passwordPolicy: { minLength: 14, maxLength: 200, blocklist: true },
      lockoutPolicy: {
        ...DEFAULT_POLICIES.lockoutPolicy,
        maxFailedAttempts: 10,
      },
      sessionPolicy: { ...DEFAULT_POLICIES.sessionPolicy, refreshIdleDays: 14 },
      minAppVersion: { android: '1.2.3', ios: '2.0.0' },
      recoveryPolicy: DEFAULT_POLICIES.recoveryPolicy,
      riskPolicy: DEFAULT_POLICIES.riskPolicy,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('Phase 7: reads risk_policy with defaults; an invalid one falls back and warns', async () => {
    const partial = setup(makeRow({ riskPolicy: { stuffingLockMinutes: 5 } }));
    expect((await partial.service.get()).riskPolicy).toEqual({
      ...DEFAULT_POLICIES.riskPolicy,
      stuffingLockMinutes: 5,
    });
    const invalid = setup(makeRow({ riskPolicy: { stuffingLockMinutes: 0 } }));
    expect((await invalid.service.get()).riskPolicy).toEqual(
      DEFAULT_POLICIES.riskPolicy,
    );
    expect(warn).toHaveBeenCalledWith(
      'security_policies.risk is invalid: using defaults for it.',
    );
  });

  it('Phase 5: reads recovery_policy, filling missing fields with defaults', async () => {
    const { service } = setup(
      makeRow({ recoveryPolicy: { assistedDelayHours: 48 } }),
    );
    expect((await service.get()).recoveryPolicy).toEqual({
      ...DEFAULT_POLICIES.recoveryPolicy,
      assistedDelayHours: 48,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('Phase 5: an invalid recovery_policy (delay below 1 h) falls back to the safe defaults and warns', async () => {
    const { service } = setup(
      makeRow({ recoveryPolicy: { assistedDelayHours: 0 } }),
    );
    expect((await service.get()).recoveryPolicy).toEqual(
      DEFAULT_POLICIES.recoveryPolicy,
    );
    expect(warn).toHaveBeenCalledWith(
      'security_policies.recovery is invalid: using defaults for it.',
    );
  });

  it('falls back to the built-in defaults (and warns) when there is no row', async () => {
    const { service } = setup(null);
    expect(await service.get()).toEqual(DEFAULT_POLICIES);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('No security_policies row found'),
    );
  });

  it('uses defaults for an invalid json part only, and warns naming the part', async () => {
    const { service } = setup(
      makeRow({ passwordPolicy: { minLength: 4 }, sessionPolicy: 'garbage' }),
    );
    const policies = await service.get();
    expect(policies.passwordPolicy).toEqual(DEFAULT_POLICIES.passwordPolicy);
    expect(policies.sessionPolicy).toEqual(DEFAULT_POLICIES.sessionPolicy);
    expect(policies.lockoutPolicy.maxFailedAttempts).toBe(10); // valid part kept
    expect(warn).toHaveBeenCalledWith(
      'security_policies.password is invalid: using defaults for it.',
    );
    expect(warn).toHaveBeenCalledWith(
      'security_policies.session is invalid: using defaults for it.',
    );
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('treats null json values as defaults (not invalid)', async () => {
    const { service } = setup(
      makeRow({ lockoutPolicy: null, minAppVersion: null }),
    );
    const policies = await service.get();
    expect(policies.lockoutPolicy).toEqual(DEFAULT_POLICIES.lockoutPolicy);
    expect(policies.minAppVersion).toEqual(DEFAULT_POLICIES.minAppVersion);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([0, -3])(
    'never allows fewer than 1 device (maxDevices %i -> 1)',
    async (maxDevices) => {
      const { service } = setup(makeRow({ maxDevices }));
      expect((await service.get()).maxDevices).toBe(1);
    },
  );

  // Regression (fixed): policy.schema.ts:97 (parseJsonPolicy) - for the array schema
  // allowedDomainsSchema the fallback `schema.parse({})` throws, so one bad
  // domain in security_policies.allowed_email_domains makes get() reject for
  // every request instead of falling back to [] with a warning.
  it('falls back to [] when allowedEmailDomains is invalid', async () => {
    const { service } = setup(
      makeRow({ allowedEmailDomains: ['not a domain'] }),
    );
    const policies = await service.get();
    expect(policies.allowedEmailDomains).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      'security_policies.domains is invalid: using defaults for it.',
    );
  });

  describe('cache (30 s)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    });

    it('serves repeated calls from the cache', async () => {
      const { service, findFirst } = setup();
      const first = await service.get();
      const second = await service.get();
      expect(second).toBe(first);
      expect(findFirst).toHaveBeenCalledTimes(1);
    });

    it('still uses the cache just before 30 s', async () => {
      const { service, findFirst } = setup();
      await service.get();
      vi.advanceTimersByTime(29_999);
      await service.get();
      expect(findFirst).toHaveBeenCalledTimes(1);
    });

    it('reloads after 30 s', async () => {
      const { service, findFirst } = setup();
      await service.get();
      vi.advanceTimersByTime(30_000);
      await service.get();
      expect(findFirst).toHaveBeenCalledTimes(2);
    });

    it('picks up a changed row after expiry', async () => {
      const { service, findFirst } = setup();
      expect((await service.get()).maxDevices).toBe(5);
      findFirst.mockResolvedValue(makeRow({ maxDevices: 2 }));
      expect((await service.get()).maxDevices).toBe(5); // still cached
      vi.advanceTimersByTime(30_001);
      expect((await service.get()).maxDevices).toBe(2);
    });

    it('caches the defaults too when there is no row', async () => {
      const { service, findFirst } = setup(null);
      await service.get();
      await service.get();
      expect(findFirst).toHaveBeenCalledTimes(1);
    });

    it('invalidate() forces a reload on the next call', async () => {
      const { service, findFirst } = setup();
      await service.get();
      findFirst.mockResolvedValue(makeRow({ selfSignup: false }));
      service.invalidate();
      expect((await service.get()).selfSignup).toBe(false);
      expect(findFirst).toHaveBeenCalledTimes(2);
    });

    it('invalidate() on an empty cache is harmless', async () => {
      const { service, findFirst } = setup();
      service.invalidate();
      await service.get();
      expect(findFirst).toHaveBeenCalledTimes(1);
    });

    it('does not cache a database failure: the next call retries', async () => {
      const { service, findFirst } = setup();
      findFirst.mockRejectedValueOnce(new Error('db down'));
      await expect(service.get()).rejects.toThrow('db down');
      await expect(service.get()).resolves.toMatchObject({ maxDevices: 5 });
      expect(findFirst).toHaveBeenCalledTimes(2);
    });
  });
});

describe('Phase 6: PoliciesService.save', () => {
  const input = {
    selfSignup: false,
    allowedEmailDomains: ['correm.com'],
    maxDevices: 4,
    attestationMode: 'enforce' as const,
    passwordPolicy: { minLength: 16, maxLength: 128, blocklist: true },
    lockoutPolicy: { ...DEFAULT_POLICIES.lockoutPolicy },
    sessionPolicy: { ...DEFAULT_POLICIES.sessionPolicy, adminIdleMinutes: 10 },
    minAppVersion: { android: '1.0.0', ios: '1.0.0' },
    recoveryPolicy: { ...DEFAULT_POLICIES.recoveryPolicy },
  };

  it('updates the existing row, drops the cache and returns before / after', async () => {
    let current: Record<string, unknown> = makeRow();
    const prisma = {
      securityPolicy: {
        findFirst: vi.fn(() => Promise.resolve(current)),
        update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
          current = { ...current, ...data };
          return Promise.resolve(current);
        }),
        create: vi.fn(),
      },
    };
    const service = new PoliciesService(prisma as never);
    await service.get(); // cached
    const { before, after } = await service.save(input, 'admin-1');
    expect(prisma.securityPolicy.update).toHaveBeenCalledWith({
      where: { id: makeRow().id },
      data: expect.objectContaining({ maxDevices: 4, updatedBy: 'admin-1' }),
    });
    expect(prisma.securityPolicy.create).not.toHaveBeenCalled();
    expect(before.maxDevices).toBe(5);
    expect(after.maxDevices).toBe(4);
    expect(after.sessionPolicy.adminIdleMinutes).toBe(10);
    expect(after.attestationMode).toBe('enforce');
    // Phase 7: an older client without riskPolicy keeps the stored value.
    expect(prisma.securityPolicy.update).toHaveBeenCalledWith({
      where: { id: makeRow().id },
      data: expect.objectContaining({ riskPolicy: DEFAULT_POLICIES.riskPolicy }),
    });
  });

  it('Phase 7: saves a new riskPolicy', async () => {
    let current: Record<string, unknown> = makeRow();
    const prisma = {
      securityPolicy: {
        findFirst: vi.fn(() => Promise.resolve(current)),
        update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
          current = { ...current, ...data };
          return Promise.resolve(current);
        }),
        create: vi.fn(),
      },
    };
    const service = new PoliciesService(prisma as never);
    const riskPolicy = { ...DEFAULT_POLICIES.riskPolicy, enabled: false };
    const { after } = await service.save({ ...input, riskPolicy }, 'admin-1');
    expect(after.riskPolicy.enabled).toBe(false);
  });

  it('creates the row when none exists yet', async () => {
    const prisma = {
      securityPolicy: {
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn(),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new PoliciesService(prisma as never);
    await service.save(input, 'admin-1');
    expect(prisma.securityPolicy.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ updatedBy: 'admin-1' }),
    });
  });
});
