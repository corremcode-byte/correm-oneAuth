import {
  createEmailTransport,
  EMAIL_TRANSPORT,
  SmtpEmailTransport,
} from './email-transport.js';

const mocks = vi.hoisted(() => {
  const sendMail = vi.fn();
  const createTransport = vi.fn(() => ({ sendMail }));
  return { sendMail, createTransport };
});

vi.mock('nodemailer', () => ({
  default: { createTransport: mocks.createTransport },
  createTransport: mocks.createTransport,
}));

const BASE: Record<string, unknown> = {
  EMAIL_PROVIDER: 'smtp',
  EMAIL_SMTP_HOST: 'localhost',
  EMAIL_SMTP_PORT: 1125,
  EMAIL_SMTP_SECURE: false,
  EMAIL_FROM: 'OneAuth <no-reply@example.com>',
};

function config(values: Record<string, unknown>): never {
  return { get: (k: string) => values[k] } as never;
}

const message = {
  to: 'alice@example.com',
  subject: 'S',
  text: 'T',
  html: '<p>H</p>',
};

describe('email transport', () => {
  beforeEach(() => {
    mocks.sendMail.mockReset().mockResolvedValue({ messageId: '1' });
    mocks.createTransport.mockClear();
  });

  it('EMAIL_TRANSPORT is a unique injection token', () => {
    expect(typeof EMAIL_TRANSPORT).toBe('symbol');
  });

  it('createEmailTransport("smtp") returns an SMTP transport implementing send()', () => {
    const transport = createEmailTransport(config(BASE));
    expect(transport).toBeInstanceOf(SmtpEmailTransport);
    expect(typeof transport.send).toBe('function');
  });

  it('configures nodemailer with host/port/secure, timeouts and logging off, no auth without credentials', () => {
    createEmailTransport(config(BASE));
    expect(mocks.createTransport).toHaveBeenCalledTimes(1);
    const options = (
      mocks.createTransport.mock.calls[0] as unknown[]
    )[0] as Record<string, unknown>;
    expect(options).toMatchObject({
      host: 'localhost',
      port: 1125,
      secure: false,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      logger: false,
      debug: false,
    });
    expect(options).not.toHaveProperty('auth');
  });

  it('passes auth only when both user and password are set', () => {
    createEmailTransport(
      config({ ...BASE, EMAIL_SMTP_USER: 'u', EMAIL_SMTP_PASSWORD: 'p' }),
    );
    createEmailTransport(config({ ...BASE, EMAIL_SMTP_USER: 'u' }));
    const calls = mocks.createTransport.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >;
    expect(calls[0]?.[0].auth).toEqual({ user: 'u', pass: 'p' });
    expect(calls[1]?.[0]).not.toHaveProperty('auth');
  });

  it('send() calls sendMail with the configured from address', async () => {
    const transport = createEmailTransport(config(BASE));
    await expect(transport.send(message)).resolves.toBeUndefined();
    expect(mocks.sendMail).toHaveBeenCalledWith({
      from: 'OneAuth <no-reply@example.com>',
      ...message,
    });
  });

  it('send() propagates SMTP errors', async () => {
    mocks.sendMail.mockRejectedValue(new Error('ECONNREFUSED'));
    const transport = createEmailTransport(config(BASE));
    await expect(transport.send(message)).rejects.toThrow('ECONNREFUSED');
  });

  it('throws for an unsupported provider', () => {
    expect(() =>
      createEmailTransport(config({ ...BASE, EMAIL_PROVIDER: 'ses' })),
    ).toThrow('Unsupported EMAIL_PROVIDER: ses');
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });
});
