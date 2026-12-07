import { AUTH_RATE_LIMITS, type RateLimitKey } from './auth-rate-limits.js';

const KEYS: RateLimitKey[] = ['ip', 'account', 'device', 'user'];

describe('AUTH_RATE_LIMITS', () => {
  it('every rule has valid keys and a positive limit and window', () => {
    for (const [name, rules] of Object.entries(AUTH_RATE_LIMITS)) {
      expect(rules.length, name).toBeGreaterThan(0);
      for (const rule of rules) {
        expect(rule.by.length, name).toBeGreaterThan(0);
        for (const key of rule.by) expect(KEYS, name).toContain(key);
        expect(Number.isInteger(rule.limit) && rule.limit > 0, name).toBe(true);
        expect(
          Number.isInteger(rule.windowSeconds) && rule.windowSeconds > 0,
          name,
        ).toBe(true);
      }
    }
  });

  it('login is limited per IP+account to 5 per minute, plus per IP and per account', () => {
    expect(AUTH_RATE_LIMITS.login).toContainEqual({
      by: ['ip', 'account'],
      limit: 5,
      windowSeconds: 60,
    });
    expect(AUTH_RATE_LIMITS.login).toContainEqual({
      by: ['ip'],
      limit: 30,
      windowSeconds: 60,
    });
    expect(AUTH_RATE_LIMITS.login).toContainEqual({
      by: ['account'],
      limit: 30,
      windowSeconds: 3_600,
    });
  });

  it('account-keyed rules exist for routes that take an email (register / forgot / recovery)', () => {
    for (const name of ['register', 'passwordForgot', 'recoveryUse'] as const) {
      expect(
        AUTH_RATE_LIMITS[name].some((r) =>
          (r.by as readonly string[]).includes('account'),
        ),
        name,
      ).toBe(true);
    }
  });

  it('every OTP / token entry point has at least an IP limit', () => {
    for (const name of [
      'verifyOtp',
      'resendOtp',
      'passwordReset',
      'inviteAccept',
      'deviceRegister',
      'refresh',
      'logout',
    ] as const) {
      expect(
        AUTH_RATE_LIMITS[name].some((r) =>
          (r.by as readonly string[]).includes('ip'),
        ),
        name,
      ).toBe(true);
    }
  });

  it('authenticated routes are limited per user or device', () => {
    expect(AUTH_RATE_LIMITS.passwordChange).toEqual([
      { by: ['user'], limit: 5, windowSeconds: 300 },
    ]);
    expect(AUTH_RATE_LIMITS.deviceSensitive).toEqual([
      { by: ['device'], limit: 30, windowSeconds: 60 },
    ]);
    expect(AUTH_RATE_LIMITS.refresh).toContainEqual({
      by: ['device'],
      limit: 20,
      windowSeconds: 60,
    });
  });
});
