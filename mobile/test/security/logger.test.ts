import { configureLogger, logger, redact, redactString } from '../../src/security/logger';

describe('redacting logger', () => {
  afterEach(() => configureLogger({ sink: () => undefined, minLevel: 'debug' }));

  it('redacts sensitive keys at any depth', () => {
    expect(
      redact({
        email: 'a@b.co',
        password: 'hunter2-long-password',
        nested: { refreshToken: 'abc', otp: '123456', list: [{ signature: 'x' }] },
        Authorization: 'Bearer abc',
        recoveryCodes: ['AAAAA-BBBBB'],
      }),
    ).toEqual({
      email: 'a@b.co',
      password: '[REDACTED]',
      nested: { refreshToken: '[REDACTED]', otp: '[REDACTED]', list: [{ signature: '[REDACTED]' }] },
      Authorization: '[REDACTED]',
      recoveryCodes: '[REDACTED]',
    });
  });

  it('redacts JWTs, long base64 blobs, bearer tokens and 6-8 digit codes inside text', () => {
    const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
    const out = redactString(
      `token ${jwt} key ${'A'.repeat(43)} Bearer xyz code 482913 ok /devices/12`,
    );
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('A'.repeat(43));
    expect(out).not.toContain('482913');
    expect(out).not.toContain('xyz');
    expect(out).toContain('/devices/12');
  });

  it('errors are reduced to name + redacted message (no stack)', () => {
    const e = new Error('failed with code 123456');
    expect(redact(e)).toEqual({ name: 'Error', message: 'failed with code [REDACTED]' });
  });

  it('every log line goes through redaction and respects the level', () => {
    const lines: unknown[][] = [];
    configureLogger({ sink: (...args) => lines.push(args), minLevel: 'info' });
    logger.debug('hidden');
    logger.info('otp 654321 sent', { password: 'p' });
    expect(lines).toEqual([['info', 'otp [REDACTED] sent', { password: '[REDACTED]' }]]);
  });
});
