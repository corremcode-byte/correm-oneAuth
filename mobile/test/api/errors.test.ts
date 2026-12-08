import {
  ApiError,
  detailIssues,
  hasCode,
  isApiError,
  parseRetryAfter,
} from '../../src/api/errors';

describe('parseRetryAfter', () => {
  it.each([
    [null, null],
    ['', null],
    ['120', 120],
    [' 5 ', 5],
    ['abc', null],
  ])('%j -> %j', (input, expected) => {
    expect(parseRetryAfter(input)).toBe(expected);
  });

  it('accepts an HTTP date', () => {
    const now = Date.UTC(2026, 11, 7, 10, 0, 0);
    expect(parseRetryAfter('Mon, 07 Dec 2026 10:01:00 GMT', now)).toBe(60);
    expect(parseRetryAfter('Mon, 07 Dec 2026 09:00:00 GMT', now)).toBe(0);
  });
});

describe('ApiError helpers', () => {
  const err = new ApiError({
    kind: 'http',
    status: 400,
    code: 'PASSWORD_POLICY_VIOLATION',
    message: 'bad',
    details: [
      { rule: 'too_short', message: 'Use at least 12 characters.' },
      { rule: 'common_password', message: 'This password is too common.' },
    ],
  });

  it('identifies codes', () => {
    expect(isApiError(err)).toBe(true);
    expect(hasCode(err, 'PASSWORD_POLICY_VIOLATION')).toBe(true);
    expect(hasCode(new Error('x'), 'PASSWORD_POLICY_VIOLATION')).toBe(false);
    expect(err.is('INVALID_GRANT')).toBe(false);
  });

  it('reads issue details and ignores malformed ones', () => {
    expect(detailIssues(err).map((i) => i.rule)).toEqual(['too_short', 'common_password']);
    expect(detailIssues(new ApiError({ kind: 'http', message: 'x', details: { a: 1 } }))).toEqual([]);
    expect(detailIssues('nope')).toEqual([]);
  });
});
