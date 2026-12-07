import { REDACTED, sanitizeMetadata, uuidOrNull } from './sanitize.js';

describe('sanitizeMetadata', () => {
  it.each([
    'password',
    'newPassword',
    'passphrase',
    'pass',
    'clientSecret',
    'token',
    'refreshToken',
    'otp',
    'otpCode',
    'code',
    'CODE',
    'pepper',
    'kek',
    'privateKey',
    'signature',
    'authorization',
    'Authorization',
    'cookie',
    'passwordHash',
    'nonce',
    'registrationTicket',
    'recoveryCode',
    'recovery_code',
  ])('redacts the secret-looking key %s', (key) => {
    expect(sanitizeMetadata({ [key]: 'hunter2' })).toEqual({ [key]: REDACTED });
  });

  // Regression (fixed): `^code$` only matches the exact key "code"; camelCase code keys such as
  // verificationCode / inviteCode / resetCode / authCode are NOT redacted (only otp* and recoveryCode are).
  it.each(['verificationCode', 'inviteCode', 'resetCode', 'authCode'])(
    'redacts the code-like key %s',
    (key) => {
      expect(sanitizeMetadata({ [key]: '482913' })).toEqual({
        [key]: REDACTED,
      });
    },
  );

  it('redacts whole values (objects too) under a secret key', () => {
    expect(
      sanitizeMetadata({ token: { value: 'abc', kind: 'refresh' } }),
    ).toEqual({ token: REDACTED });
  });

  it('keeps safe keys and values', () => {
    expect(
      sanitizeMetadata({
        reason: 'locked',
        attempts: 3,
        ok: true,
        deviceName: 'Pixel',
        countryCode: 'IN',
      }),
    ).toEqual({
      reason: 'locked',
      attempts: 3,
      ok: true,
      deviceName: 'Pixel',
      countryCode: 'IN',
    });
  });

  it('redacts at any nesting depth, including inside arrays', () => {
    const result = sanitizeMetadata({
      a: { b: { password: 'x', keep: 1 } },
      list: [{ otp: '123456', id: 'k' }],
    });
    expect(result).toEqual({
      a: { b: { password: REDACTED, keep: 1 } },
      list: [{ otp: REDACTED, id: 'k' }],
    });
    expect(JSON.stringify(result)).not.toContain('123456');
  });

  it('truncates long strings to 256 chars plus an ellipsis', () => {
    const result = sanitizeMetadata({ note: 'x'.repeat(1000) }) as {
      note: string;
    };
    expect(result.note).toBe(`${'x'.repeat(256)}...`);
    expect(sanitizeMetadata('y'.repeat(256))).toBe('y'.repeat(256));
  });

  it('limits depth with [TRUNCATED]', () => {
    const deep = { l1: { l2: { l3: { l4: { l5: 'deep' } } } } };
    expect(sanitizeMetadata(deep)).toEqual({
      l1: { l2: { l3: { l4: '[TRUNCATED]' } } },
    });
    expect(
      sanitizeMetadata({ l1: { l2: { l3: { leaf: 'string ok' } } } }),
    ).toEqual({
      l1: { l2: { l3: { leaf: 'string ok' } } },
    });
  });

  it('limits arrays and objects to 50 entries', () => {
    expect(
      sanitizeMetadata(Array.from({ length: 200 }, (_, i) => i)),
    ).toHaveLength(50);
    const big = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`k${i}`, i]),
    );
    expect(Object.keys(sanitizeMetadata(big) as object)).toHaveLength(50);
  });

  it('converts Date to ISO, bigint to string and null/undefined to null', () => {
    const at = new Date('2026-12-07T10:00:00.000Z');
    expect(
      sanitizeMetadata({
        at,
        big: 12345678901234567890n,
        none: undefined,
        nil: null,
      }),
    ).toEqual({
      at: '2026-12-07T10:00:00.000Z',
      big: '12345678901234567890',
      none: null,
      nil: null,
    });
  });

  it('replaces functions and symbols with [UNSUPPORTED]', () => {
    expect(sanitizeMetadata({ fn: () => 1, sym: Symbol('s') })).toEqual({
      fn: '[UNSUPPORTED]',
      sym: '[UNSUPPORTED]',
    });
  });

  it('does not mutate the input', () => {
    const input = { password: 'p', nested: { token: 't' } };
    sanitizeMetadata(input);
    expect(input).toEqual({ password: 'p', nested: { token: 't' } });
  });
});

describe('uuidOrNull', () => {
  it('accepts and lower-cases a valid uuid', () => {
    expect(uuidOrNull('01900000-0000-7000-8000-00000000ABCD')).toBe(
      '01900000-0000-7000-8000-00000000abcd',
    );
  });

  it('returns null for malformed, empty, null and undefined values', () => {
    expect(uuidOrNull('not-a-uuid')).toBeNull();
    expect(uuidOrNull('01900000-0000-7000-8000-00000000abcd ')).toBeNull();
    expect(
      uuidOrNull("01900000-0000-7000-8000-00000000abcd' OR 1=1"),
    ).toBeNull();
    expect(uuidOrNull('')).toBeNull();
    expect(uuidOrNull(null)).toBeNull();
    expect(uuidOrNull(undefined)).toBeNull();
  });
});
