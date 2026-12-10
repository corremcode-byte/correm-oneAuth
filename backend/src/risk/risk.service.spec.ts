import { Logger } from '@nestjs/common';
import { AuditEvent } from '../audit/audit-events.js';
import { ErrorCode } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import {
  DEFAULT_POLICIES,
  type RiskPolicy,
} from '../policies/policy.schema.js';
import { networkPrefix, RiskService } from './risk.service.js';

/** In-memory subset of the Redis commands RiskService uses (with TTLs). */
class FakeRedis {
  private data = new Map<
    string,
    { value: string | Set<string>; expiresAt: number | null }
  >();
  now = 1_000_000;

  private live(key: string) {
    const entry = this.data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= this.now) {
      this.data.delete(key);
      return undefined;
    }
    return entry;
  }
  pttl(key: string): Promise<number> {
    const e = this.live(key);
    if (!e) return Promise.resolve(-2);
    return Promise.resolve(e.expiresAt === null ? -1 : e.expiresAt - this.now);
  }
  get(key: string): Promise<string | null> {
    const e = this.live(key);
    return Promise.resolve(typeof e?.value === 'string' ? e.value : null);
  }
  set(
    key: string,
    value: string,
    _ex: 'EX',
    seconds: number,
    nx?: 'NX',
  ): Promise<'OK' | null> {
    if (nx && this.live(key)) return Promise.resolve(null);
    this.data.set(key, { value, expiresAt: this.now + seconds * 1000 });
    return Promise.resolve('OK');
  }
  del(key: string): Promise<number> {
    return Promise.resolve(this.data.delete(key) ? 1 : 0);
  }
  private incrSync(key: string): number {
    const e = this.live(key);
    const next = Number(typeof e?.value === 'string' ? e.value : 0) + 1;
    this.data.set(key, {
      value: String(next),
      expiresAt: e?.expiresAt ?? null,
    });
    return next;
  }
  private expireSync(key: string, seconds: number, nx?: 'NX'): number {
    const e = this.live(key);
    if (!e || (nx && e.expiresAt !== null)) return 0;
    e.expiresAt = this.now + seconds * 1000;
    return 1;
  }
  private saddSync(key: string, member: string): number {
    const e = this.live(key);
    const set = e?.value instanceof Set ? e.value : new Set<string>();
    const had = set.has(member);
    set.add(member);
    this.data.set(key, { value: set, expiresAt: e?.expiresAt ?? null });
    return had ? 0 : 1;
  }
  private scardSync(key: string): number {
    const e = this.live(key);
    return e?.value instanceof Set ? e.value.size : 0;
  }
  multi() {
    const ops: (() => number)[] = [];
    const chain = {
      incr: (k: string) => (ops.push(() => this.incrSync(k)), chain),
      expire: (k: string, s: number, nx?: 'NX') => (
        ops.push(() => this.expireSync(k, s, nx)),
        chain
      ),
      sadd: (k: string, m: string) => (
        ops.push(() => this.saddSync(k, m)),
        chain
      ),
      scard: (k: string) => (ops.push(() => this.scardSync(k)), chain),
      exec: () =>
        Promise.resolve(ops.map((op) => [null, op()] as [null, number])),
    };
    return chain;
  }
}

const ctx = (ip: string | null): RequestContext => ({
  ip,
  requestId: 'req-1',
  userAgent: 'test',
});

function setup(risk: Partial<RiskPolicy> = {}) {
  const redis = new FakeRedis();
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    sendEmailBestEffort: vi.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    user: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { email: 'root@correm.com' },
          { email: 'sec@correm.com' },
        ]),
    },
  };
  const policies = {
    get: vi.fn().mockResolvedValue({
      ...DEFAULT_POLICIES,
      riskPolicy: { ...DEFAULT_POLICIES.riskPolicy, ...risk },
    }),
  };
  const service = new RiskService(
    prisma as never,
    policies as never,
    audit as never,
    notifications as never,
    redis as never,
  );
  const alerts = () =>
    audit.record.mock.calls
      .map(
        (c) => c[0] as { eventType: string; metadata: Record<string, unknown> },
      )
      .filter((r) => r.eventType === AuditEvent.RISK_ALERT);
  return { service, redis, audit, notifications, prisma, alerts };
}

describe('networkPrefix', () => {
  it.each([
    ['203.0.113.9', '203.0.0.0/16'],
    ['::ffff:198.51.100.7', '198.51.0.0/16'],
    ['2001:db8:abcd:12::1', '2001:db8:abcd::/48'],
    ['2001:0db8:0000::1', '2001:db8:0::/48'],
    ['::1', '0:0:0::/48'],
    ['not-an-ip', null],
    [null, null],
  ])('%s -> %s', (ip, expected) => {
    expect(networkPrefix(ip)).toBe(expected);
  });
});

describe('RiskService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  describe('credential stuffing', () => {
    it('locks an IP that fails on many distinct accounts, alerts once and emails admins once', async () => {
      const { service, alerts, notifications, audit } = setup({
        stuffingAccountsPerIp: 3,
      });
      for (const email of ['a@x.com', 'b@x.com', 'a@x.com']) {
        await service.recordLoginFailure(ctx('203.0.113.9'), email, null);
      }
      await expect(
        service.assertLoginAllowed(ctx('203.0.113.9'), 'z@x.com'),
      ).resolves.toBeUndefined();
      await service.recordLoginFailure(ctx('203.0.113.9'), 'c@x.com', null);
      const error = await service
        .assertLoginAllowed(ctx('203.0.113.9'), 'new@x.com')
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: ErrorCode.TOO_MANY_ATTEMPTS });
      // Another IP is not affected.
      await expect(
        service.assertLoginAllowed(ctx('198.51.100.1'), 'new@x.com'),
      ).resolves.toBeUndefined();
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]!.metadata).toMatchObject({
        rule: 'credential_stuffing',
        scope: 'ip',
        accounts: 3,
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: AuditEvent.RISK_LOCK_APPLIED }),
      );
      expect(notifications.sendEmailBestEffort).toHaveBeenCalledTimes(2);
      expect(notifications.sendEmailBestEffort).toHaveBeenCalledWith(
        'root@correm.com',
        'risk_alert_admin',
        expect.objectContaining({
          rule: 'credential_stuffing',
          ip: '203.0.113.9',
        }),
      );
    });

    it('locks an account (known or unknown email alike) failing from many IPs', async () => {
      const { service, alerts } = setup({ stuffingIpsPerAccount: 3 });
      for (const ip of ['203.0.113.1', '198.51.100.2', '192.0.2.3']) {
        await service.recordLoginFailure(ctx(ip), 'Victim@x.com', 'user-1');
      }
      const error = await service
        .assertLoginAllowed(ctx('192.0.2.200'), 'victim@x.com')
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: ErrorCode.TOO_MANY_ATTEMPTS });
      expect(alerts()[0]!.metadata).toMatchObject({ scope: 'account', ips: 3 });
      await expect(
        service.assertLoginAllowed(ctx('192.0.2.200'), 'other@x.com'),
      ).resolves.toBeUndefined();
    });

    it('expires the lock and the counting window', async () => {
      const { service, redis } = setup({
        stuffingAccountsPerIp: 3,
        stuffingLockMinutes: 1,
      });
      for (const email of ['a@x.com', 'b@x.com', 'c@x.com']) {
        await service.recordLoginFailure(ctx('203.0.113.9'), email, null);
      }
      await expect(
        service.assertLoginAllowed(ctx('203.0.113.9'), 'a@x.com'),
      ).rejects.toBeDefined();
      redis.now += 61_000;
      await expect(
        service.assertLoginAllowed(ctx('203.0.113.9'), 'a@x.com'),
      ).resolves.toBeUndefined();
    });

    it('does nothing when the rules are disabled, and fails open on Valkey errors', async () => {
      const { service, alerts } = setup({
        enabled: false,
        stuffingAccountsPerIp: 3,
      });
      for (const email of ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']) {
        await service.recordLoginFailure(ctx('203.0.113.9'), email, null);
      }
      await expect(
        service.assertLoginAllowed(ctx('203.0.113.9'), 'a@x.com'),
      ).resolves.toBeUndefined();
      expect(alerts()).toHaveLength(0);

      const broken = setup();
      vi.spyOn(broken.redis, 'pttl').mockRejectedValue(new Error('down'));
      vi.spyOn(broken.redis, 'multi').mockImplementation(() => {
        throw new Error('down');
      });
      await expect(
        broken.service.assertLoginAllowed(ctx('203.0.113.9'), 'a@x.com'),
      ).resolves.toBeUndefined();
      await expect(
        broken.service.recordLoginFailure(ctx('203.0.113.9'), 'a@x.com', null),
      ).resolves.toBeUndefined();
    });
  });

  it('alerts once when push denials reach the threshold', async () => {
    const { service, alerts } = setup({ denialAlertThreshold: 3 });
    for (let i = 0; i < 5; i += 1)
      await service.recordApprovalDenial('user-1', ctx('203.0.113.9'));
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.metadata).toMatchObject({
      rule: 'approval_denials',
      denials: 3,
    });
  });

  it('alerts once when many devices are registered within the window', async () => {
    const { service, alerts } = setup({ deviceBurstThreshold: 2 });
    await service.recordDeviceRegistered('user-1', 'dev-1', ctx('203.0.113.9'));
    expect(alerts()).toHaveLength(0);
    await service.recordDeviceRegistered('user-1', 'dev-2', ctx('203.0.113.9'));
    await service.recordDeviceRegistered('user-1', 'dev-3', ctx('203.0.113.9'));
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.metadata).toMatchObject({
      rule: 'device_burst',
      devices: 2,
      deviceId: 'dev-2',
    });
  });

  describe('impossible travel (best effort, no GeoIP)', () => {
    it('alerts on a /16 change within the window, once per network pair', async () => {
      const { service, alerts } = setup();
      await service.recordSignIn('user-1', ctx('203.0.113.9'), 'login');
      await service.recordSignIn('user-1', ctx('203.0.200.1'), 'refresh'); // same /16
      expect(alerts()).toHaveLength(0);
      await service.recordSignIn('user-1', ctx('198.51.100.7'), 'refresh');
      await service.recordSignIn('user-1', ctx('203.0.113.9'), 'refresh'); // same pair again
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]!.metadata).toMatchObject({
        rule: 'impossible_travel',
        previousNetwork: '203.0.0.0/16',
        network: '198.51.0.0/16',
        source: 'refresh',
      });
    });

    it('does not alert after the window, without an IP, or when switched off', async () => {
      const { service, redis, alerts } = setup({
        impossibleTravelWindowMinutes: 5,
      });
      await service.recordSignIn('user-1', ctx('203.0.113.9'), 'login');
      redis.now += 6 * 60_000;
      await service.recordSignIn('user-1', ctx('198.51.100.7'), 'login');
      await service.recordSignIn('user-1', ctx(null), 'login');
      expect(alerts()).toHaveLength(0);
      const off = setup({ impossibleTravelEnabled: false });
      await off.service.recordSignIn('user-1', ctx('203.0.113.9'), 'login');
      await off.service.recordSignIn('user-1', ctx('198.51.100.7'), 'login');
      expect(off.alerts()).toHaveLength(0);
    });
  });

  it('refresh-token reuse emails superadmins (rate-limited per rule), without a second audit row', async () => {
    const { service, notifications, audit } = setup();
    await service.recordRefreshReuse('user-1', ctx('203.0.113.9'), 'family-1');
    await service.recordRefreshReuse('user-2', ctx('203.0.113.9'), 'family-2');
    expect(notifications.sendEmailBestEffort).toHaveBeenCalledTimes(2); // 2 admins, once
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('does not email when alert emails are disabled (the audit alert remains)', async () => {
    const { service, notifications, alerts } = setup({
      alertEmailEnabled: false,
      denialAlertThreshold: 2,
    });
    await service.recordApprovalDenial('user-1', ctx('203.0.113.9'));
    await service.recordApprovalDenial('user-1', ctx('203.0.113.9'));
    expect(alerts()).toHaveLength(1);
    expect(notifications.sendEmailBestEffort).not.toHaveBeenCalled();
  });
});
