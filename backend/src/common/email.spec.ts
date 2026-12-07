import { emailDomain, emailField, normalizeEmail } from './email.js';

describe('email helpers', () => {
  it('normalizeEmail trims and lower-cases', () => {
    expect(normalizeEmail('  Alice@Example.COM \n')).toBe('alice@example.com');
    expect(normalizeEmail('bob@x.io')).toBe('bob@x.io');
  });

  it('emailDomain returns the lower-cased part after the last @', () => {
    expect(emailDomain('alice@Example.COM')).toBe('example.com');
    expect(emailDomain('"a@b"@corp.io')).toBe('corp.io');
    expect(emailDomain('no-at-sign')).toBe('');
    expect(emailDomain('trailing@')).toBe('');
  });

  describe('emailField', () => {
    it('accepts a valid email and normalises it', () => {
      expect(emailField.parse('  Alice@Example.COM  ')).toBe(
        'alice@example.com',
      );
    });

    it.each(['', 'plain', 'a@', '@b.com', 'a b@c.com', 'a@b', 'a@@b.com'])(
      'rejects %j',
      (value) => {
        expect(emailField.safeParse(value).success).toBe(false);
      },
    );

    it('rejects non-strings', () => {
      expect(emailField.safeParse(42).success).toBe(false);
      expect(emailField.safeParse(null).success).toBe(false);
    });

    it('rejects emails longer than 254 chars, accepts exactly 254', () => {
      const domain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(60)}.com`;
      const ok = `${'x'.repeat(254 - domain.length - 1)}@${domain}`;
      expect(ok).toHaveLength(254);
      expect(emailField.safeParse(ok).success).toBe(true);
      expect(emailField.safeParse(`x${ok}`).success).toBe(false);
    });

    it('uses a readable error message', () => {
      const result = emailField.safeParse('nope');
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        'must be a valid email address',
      );
    });
  });
});
