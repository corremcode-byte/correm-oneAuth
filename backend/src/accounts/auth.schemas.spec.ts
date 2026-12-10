import {
  inviteAcceptSchema,
  loginSchema,
  passwordChangeSchema,
  passwordForgotSchema,
  passwordResetSchema,
  recoveryUseSchema,
  refreshSchema,
  registerSchema,
  resendOtpSchema,
  verifyOtpSchema,
} from './auth.schemas.js';

const TOKEN = 'x'.repeat(43);

describe('auth request schemas', () => {
  describe('loginSchema', () => {
    it('accepts a valid body and normalises the email (trim + lower-case)', () => {
      expect(
        loginSchema.parse({ email: '  Alice@Example.COM ', password: 'pw' }),
      ).toEqual({ email: 'alice@example.com', password: 'pw' });
    });

    it('never trims or changes the password', () => {
      expect(
        loginSchema.parse({ email: 'a@example.com', password: '  Pass Word  ' })
          .password,
      ).toBe('  Pass Word  ');
    });

    it('rejects unknown fields (strict)', () => {
      expect(
        loginSchema.safeParse({
          email: 'a@example.com',
          password: 'pw',
          role: 'superadmin',
        }).success,
      ).toBe(false);
    });

    it.each([
      ['missing email', { password: 'pw' }],
      ['missing password', { email: 'a@example.com' }],
      ['empty password', { email: 'a@example.com', password: '' }],
      [
        'password over 1024 chars',
        { email: 'a@example.com', password: 'p'.repeat(1025) },
      ],
      ['non-string password', { email: 'a@example.com', password: 12345678 }],
      ['invalid email', { email: 'not-an-email', password: 'pw' }],
      ['empty email', { email: '   ', password: 'pw' }],
      [
        'email over 254 chars',
        { email: `${'a'.repeat(64)}@${'b'.repeat(186)}.com`, password: 'pw' },
      ],
      [
        'SQL injection in email',
        { email: "' OR 1=1 --@example.com", password: 'pw' },
      ],
      ['SQL injection as email', { email: "admin'--", password: 'pw' }],
      ['array email', { email: ['a@example.com'], password: 'pw' }],
    ])('rejects %s', (_label, body) => {
      expect(loginSchema.safeParse(body).success).toBe(false);
    });

    it('accepts a password of exactly 1024 chars', () => {
      expect(
        loginSchema.safeParse({
          email: 'a@example.com',
          password: 'p'.repeat(1024),
        }).success,
      ).toBe(true);
    });

    it('accepts SQL-injection-like text as opaque password content', () => {
      const password = "' OR '1'='1'; DROP TABLE users; --";
      expect(
        loginSchema.parse({ email: 'a@example.com', password }).password,
      ).toBe(password);
    });

    it('rejects null / non-object bodies', () => {
      expect(loginSchema.safeParse(null).success).toBe(false);
      expect(loginSchema.safeParse('email=a').success).toBe(false);
    });
  });

  describe('registerSchema', () => {
    it('name is optional and trimmed', () => {
      expect(registerSchema.parse({ email: 'A@B.co', password: 'pw' })).toEqual(
        { email: 'a@b.co', password: 'pw' },
      );
      expect(
        registerSchema.parse({
          email: 'a@b.co',
          password: 'pw',
          name: '  Alice  ',
        }).name,
      ).toBe('Alice');
    });

    it.each([
      ['blank name', { email: 'a@b.co', password: 'pw', name: '   ' }],
      [
        'name over 100 chars',
        { email: 'a@b.co', password: 'pw', name: 'n'.repeat(101) },
      ],
      ['unknown field', { email: 'a@b.co', password: 'pw', status: 'active' }],
    ])('rejects %s', (_label, body) => {
      expect(registerSchema.safeParse(body).success).toBe(false);
    });
  });

  describe('verifyOtpSchema / resendOtpSchema', () => {
    it('accepts an otpId and 6-digit code', () => {
      expect(
        verifyOtpSchema.parse({ otpId: 'A'.repeat(22), code: '012345' }),
      ).toEqual({ otpId: 'A'.repeat(22), code: '012345' });
    });

    it.each(['12345', '1234567', '12a456', ' 123456', '١٢٣٤٥٦', ''])(
      'rejects code %j',
      (code) => {
        expect(
          verifyOtpSchema.safeParse({ otpId: 'A'.repeat(22), code }).success,
        ).toBe(false);
      },
    );

    it('rejects too short / too long otpId and unknown fields', () => {
      expect(
        verifyOtpSchema.safeParse({ otpId: 'short', code: '123456' }).success,
      ).toBe(false);
      expect(
        verifyOtpSchema.safeParse({ otpId: 'A'.repeat(65), code: '123456' })
          .success,
      ).toBe(false);
      expect(
        verifyOtpSchema.safeParse({
          otpId: 'A'.repeat(22),
          code: '123456',
          extra: 1,
        }).success,
      ).toBe(false);
      expect(resendOtpSchema.safeParse({ otpId: 'A'.repeat(22) }).success).toBe(
        true,
      );
      expect(
        resendOtpSchema.safeParse({ otpId: 'A'.repeat(22), code: '123456' })
          .success,
      ).toBe(false);
    });
  });

  describe('refreshSchema', () => {
    it('length bounds 20..200 and strict', () => {
      expect(
        refreshSchema.safeParse({ refreshToken: 'r'.repeat(20) }).success,
      ).toBe(true);
      expect(
        refreshSchema.safeParse({ refreshToken: 'r'.repeat(19) }).success,
      ).toBe(false);
      expect(
        refreshSchema.safeParse({ refreshToken: 'r'.repeat(201) }).success,
      ).toBe(false);
      expect(
        refreshSchema.safeParse({ refreshToken: 'r'.repeat(43), deviceId: 'x' })
          .success,
      ).toBe(false);
    });
  });

  describe('password schemas', () => {
    it('passwordChangeSchema requires both passwords', () => {
      expect(
        passwordChangeSchema.safeParse({
          currentPassword: 'a',
          newPassword: 'b',
        }).success,
      ).toBe(true);
      expect(
        passwordChangeSchema.safeParse({ currentPassword: 'a' }).success,
      ).toBe(false);
      expect(
        passwordChangeSchema.safeParse({
          currentPassword: '',
          newPassword: 'b',
        }).success,
      ).toBe(false);
    });

    it('passwordForgotSchema normalises the email and is strict', () => {
      expect(passwordForgotSchema.parse({ email: ' BOB@Example.com' })).toEqual(
        { email: 'bob@example.com' },
      );
      expect(
        passwordForgotSchema.safeParse({
          email: 'bob@example.com',
          redirect: 'https://evil',
        }).success,
      ).toBe(false);
    });

    it('passwordResetSchema bounds the token and requires a password', () => {
      expect(
        passwordResetSchema.safeParse({ token: TOKEN, newPassword: 'x' })
          .success,
      ).toBe(true);
      expect(
        passwordResetSchema.safeParse({ token: 'short', newPassword: 'x' })
          .success,
      ).toBe(false);
      expect(
        passwordResetSchema.safeParse({
          token: 't'.repeat(201),
          newPassword: 'x',
        }).success,
      ).toBe(false);
      expect(passwordResetSchema.safeParse({ token: TOKEN }).success).toBe(
        false,
      );
    });

    it('inviteAcceptSchema: optional trimmed name, strict', () => {
      expect(
        inviteAcceptSchema.parse({
          token: TOKEN,
          password: 'pw',
          name: ' Bob ',
        }),
      ).toEqual({ token: TOKEN, password: 'pw', name: 'Bob' });
      expect(
        inviteAcceptSchema.safeParse({
          token: TOKEN,
          password: 'pw',
          email: 'x@y.co',
        }).success,
      ).toBe(false);
    });
  });

  describe('recoveryUseSchema', () => {
    it('trims the recovery code and normalises the email', () => {
      expect(
        recoveryUseSchema.parse({
          email: 'A@B.co',
          password: 'pw',
          recoveryCode: '  ABCDE-FGHIJ  ',
        }),
      ).toEqual({
        email: 'a@b.co',
        password: 'pw',
        recoveryCode: 'ABCDE-FGHIJ',
      });
    });

    it('Phase 5: accepts a recovery ticket instead of a code (trimmed)', () => {
      expect(
        recoveryUseSchema.parse({
          email: 'a@b.co',
          password: 'pw',
          recoveryTicket: ' ABCDE-FGHJK-MNPQR-STVWX ',
        }),
      ).toEqual({
        email: 'a@b.co',
        password: 'pw',
        recoveryTicket: 'ABCDE-FGHJK-MNPQR-STVWX',
      });
    });

    it('Phase 5: exactly one of recoveryCode / recoveryTicket', () => {
      expect(
        recoveryUseSchema.safeParse({ email: 'a@b.co', password: 'pw' })
          .success,
      ).toBe(false);
      expect(
        recoveryUseSchema.safeParse({
          email: 'a@b.co',
          password: 'pw',
          recoveryCode: 'ABCDE-FGHJK',
          recoveryTicket: 'ABCDE-FGHJK-MNPQR-STVWX',
        }).success,
      ).toBe(false);
      expect(
        recoveryUseSchema.safeParse({
          email: 'a@b.co',
          password: 'pw',
          recoveryTicket: 'TOO-SHORT',
        }).success,
      ).toBe(false);
    });

    it('rejects codes outside 10..20 chars', () => {
      expect(
        recoveryUseSchema.safeParse({
          email: 'a@b.co',
          password: 'pw',
          recoveryCode: 'ABC',
        }).success,
      ).toBe(false);
      expect(
        recoveryUseSchema.safeParse({
          email: 'a@b.co',
          password: 'pw',
          recoveryCode: 'A'.repeat(21),
        }).success,
      ).toBe(false);
    });
  });
});
