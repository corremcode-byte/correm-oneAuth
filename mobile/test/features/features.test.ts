import { ApiError } from '../../src/api/errors';
import { formatWait, userMessage } from '../../src/features/errors/messages';
import {
  normaliseOtp,
  validateEmail,
  validateNewPassword,
  validateOtp,
  validatePasswordPresent,
  validateRecoveryCode,
} from '../../src/features/forms/validation';
import { parseActionLink, stripFragment } from '../../src/features/links/deepLinks';
import { hintsPass, passwordHints, policyViolationMessages } from '../../src/features/password/strength';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

describe('deep link parsing', () => {
  it.each([
    [`oneauth://invite#token=${TOKEN}`, { kind: 'invite', token: TOKEN }],
    [`oneauth:///invite#token=${TOKEN}`, { kind: 'invite', token: TOKEN }],
    [`oneauth://reset-password#token=${TOKEN}`, { kind: 'reset', token: TOKEN }],
    [`https://auth.correm.com/invite#token=${TOKEN}`, { kind: 'invite', token: TOKEN }],
    [`https://auth.correm.com/app/reset-password?x=1#token=${TOKEN}`, { kind: 'reset', token: TOKEN }],
  ])('accepts %s', (url, expected) => {
    expect(parseActionLink(url)).toEqual(expected);
  });

  it.each([
    'oneauth://invite',
    `oneauth://invite?token=${TOKEN}`, // token must be in the fragment
    'oneauth://invite#token=short',
    `oneauth://invite#token=${TOKEN}<script>`,
    `oneauth://unknown#token=${TOKEN}`,
    `http://auth.correm.com/invite#token=${TOKEN}`,
    `javascript://invite#token=${TOKEN}`,
    `https://invite#token=${TOKEN}`,
    'not a url',
    '',
  ])('rejects %s', (url) => {
    expect(parseActionLink(url)).toBeNull();
  });

  it('stripFragment removes the token part', () => {
    expect(stripFragment(`oneauth://invite#token=${TOKEN}`)).toBe('oneauth://invite');
    expect(stripFragment('/sign-in')).toBe('/sign-in');
  });
});

describe('form validation', () => {
  it('email', () => {
    expect(validateEmail('')).toMatch(/Enter your email/);
    expect(validateEmail('nope')).toMatch(/valid email/);
    expect(validateEmail('a b@c.de')).toMatch(/valid email/);
    expect(validateEmail('  alice@example.com ')).toBeNull();
  });

  it('password present (not trimmed, max 1024)', () => {
    expect(validatePasswordPresent('')).toMatch(/Enter your password/);
    expect(validatePasswordPresent(' ')).toBeNull();
    expect(validatePasswordPresent('x'.repeat(1025))).toMatch(/too long/);
  });

  it('OTP: digits only, 6 long', () => {
    expect(normaliseOtp(' 12-34 56 78')).toBe('123456');
    expect(validateOtp('')).toMatch(/6-digit/);
    expect(validateOtp('12345')).toMatch(/6 digits/);
    expect(validateOtp('123456')).toBeNull();
  });

  it('recovery code', () => {
    expect(validateRecoveryCode('')).toMatch(/Enter one/);
    expect(validateRecoveryCode('abc')).toMatch(/does not look/);
    expect(validateRecoveryCode('ABCDE-12345')).toBeNull();
    expect(validateRecoveryCode('abcde 12345')).toBeNull();
  });

  it('new password + confirm', () => {
    expect(validateNewPassword('', '')).toMatch(/Choose/);
    expect(validateNewPassword('a', 'b')).toMatch(/do not match/);
    expect(validateNewPassword('same', 'same')).toBeNull();
  });
});

describe('password hints', () => {
  const ids = (pw: string, ctx = {}) =>
    passwordHints(pw, ctx).filter((h) => !h.ok).map((h) => h.id);

  it('a long random phrase passes', () => {
    expect(hintsPass(passwordHints('violet-harbor-lantern-93'))).toBe(true);
  });

  it.each([
    ['short', ['length']],
    ['x'.repeat(129), ['max_length', 'pattern']],
    ['my-oneauth-password-x', ['personal']],
    ['aaaaaaaaaaaaaa', ['pattern']],
    ['abcdefgh-river-stone', ['pattern']],
  ])('%s fails %j', (pw, failing) => {
    expect(ids(pw)).toEqual(failing);
  });

  it('flags personal info from email / name', () => {
    expect(ids('alice-in-the-garden', { email: 'alice@example.com' })).toEqual(['personal']);
    expect(ids('river-stone-sharma', { name: 'Ravi Sharma' })).toEqual(['personal']);
  });

  it('shows the server policy messages', () => {
    const error = new ApiError({
      kind: 'http',
      status: 400,
      code: 'PASSWORD_POLICY_VIOLATION',
      message: 'x',
      details: [{ rule: 'common_password', message: 'This password is too common.' }],
    });
    expect(policyViolationMessages(error)).toEqual(['This password is too common.']);
  });
});

describe('user messages', () => {
  it.each([
    [5, '5 seconds'],
    [1, '1 second'],
    [60, '1 minute'],
    [61, '2 minutes'],
  ])('formatWait(%i)', (s, text) => {
    expect(formatWait(s)).toBe(text);
  });

  it('429 with Retry-After', () => {
    const e = new ApiError({ kind: 'http', status: 429, code: 'TOO_MANY_ATTEMPTS', message: 'x', retryAfterSeconds: 900 });
    expect(userMessage(e)).toBe('Too many attempts. Try again in 15 minutes.');
  });

  it('resend too soon', () => {
    const e = new ApiError({ kind: 'http', status: 429, code: 'OTP_RESEND_TOO_SOON', message: 'x', retryAfterSeconds: 20 });
    expect(userMessage(e)).toBe('Please wait before asking for a new code. Try again in 20 seconds.');
  });

  it('5xx is generic; server 4xx messages pass through; local kinds use their text', () => {
    expect(userMessage(new ApiError({ kind: 'http', status: 500, message: 'stack trace?' }))).toBe(
      'The server had a problem. Try again later.',
    );
    expect(userMessage(new ApiError({ kind: 'http', status: 401, code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' }))).toBe(
      'Email or password is incorrect.',
    );
    expect(userMessage(new ApiError({ kind: 'offline', message: 'You are offline.' }))).toBe('You are offline.');
    expect(userMessage(new DeviceKeyError('canceled', 'Confirmation cancelled.'))).toBe('Confirmation cancelled.');
    expect(userMessage(new Error('internal detail'))).toBe('Something went wrong. Try again.');
  });
});
